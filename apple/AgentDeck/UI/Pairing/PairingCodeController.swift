#if os(macOS)
// The owner opens a code window over loopback. The code is redeemed
// separately on the configured TLS listener and is never embedded in a QR.
import Foundation
import Darwin

@MainActor
final class PairingCodeController: ObservableObject {

    struct Device: Identifiable, Equatable {
        let id: String
        let name: String
    }

    struct Redemption: Identifiable, Equatable {
        let id: Int          // epoch ms — unique per redemption within a window
        let name: String
        let kind: String
        let ip: String

        var label: String {
            let who = name.isEmpty ? (kind.isEmpty ? "device" : kind) : name
            return ip.isEmpty ? who : "\(who) · \(ip)"
        }
    }

    @Published private(set) var code: String?
    @Published private(set) var isOpen = false
    @Published private(set) var secondsRemaining = 0
    @Published private(set) var attemptsRemaining = 0
    @Published private(set) var redemptions: [Redemption] = []
    @Published private(set) var failureCount = 0
    @Published private(set) var busy = false

    @Published private(set) var devices: [Device] = []
    @Published private(set) var enrollment: DashboardEnrollment?
    @Published private(set) var tlsReady = false
    @Published private(set) var identityImportPort: Int?
    @Published private(set) var identityImportError: String?
    @Published private(set) var importingIdentity = false
    @Published private(set) var error: String?

    /// Resolved per call rather than stored: the daemon can move ports under
    /// us (fallback, restart), and a window opened against a stale port would
    /// report "nothing paired" forever.
    private var portProvider: () -> Int = { 9120 }

    func bind(portProvider: @escaping () -> Int) {
        self.portProvider = portProvider
    }

    // MARK: - Operations

    func open(ttlSeconds: Double, devices: Int) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            let body: [String: Any] = ["ttlMs": ttlSeconds * 1000, "redemptions": devices]
            let json = try await post("/pair/open", body: body)
            code = json["code"] as? String
            isOpen = code != nil
            redemptions = []
            failureCount = 0
            await refresh()
        } catch {
            self.error = Self.describe(error)
        }
    }

    func close() async {
        busy = true
        defer { busy = false }
        _ = try? await post("/pair/close", body: [:])
        code = nil
        isOpen = false
        secondsRemaining = 0
        // Redemptions deliberately survive the close: the window closes ITSELF
        // on the last redemption, so clearing here would erase the receipt in
        // exactly the successful case the operator is waiting to see.
        await refresh()
    }

    /// One poll of `/pair/status`. Errors are swallowed on purpose — a poll
    /// that failed says nothing about the window, and overwriting a live
    /// `error` (from `open`) with a transient socket blip hides the real one.
    func refresh() async {
        guard let json = try? await get("/pair/status") else { return }
        let open = json["open"] as? Bool ?? false
        isOpen = open
        secondsRemaining = (json["secondsRemaining"] as? NSNumber)?.intValue ?? 0
        attemptsRemaining = (json["attemptsRemaining"] as? NSNumber)?.intValue ?? 0
        if !open { code = nil }
        let rows = json["redemptions"] as? [[String: Any]] ?? []
        redemptions = rows.map {
            Redemption(
                id: ($0["at"] as? NSNumber)?.intValue ?? 0,
                name: $0["name"] as? String ?? "",
                kind: $0["kind"] as? String ?? "",
                ip: $0["ip"] as? String ?? ""
            )
        }
        failureCount = (json["failures"] as? [[String: Any]] ?? []).count
        await refreshDevices()
    }

    func refreshIdentity() async {
        let currentPort = portProvider()
        enrollment = nil
        tlsReady = false
        identityImportPort = nil
        identityImportError = nil
        guard let status = try? await get("/device-security/status"), !Task.isCancelled,
              currentPort == portProvider(), let state = status["state"] as? String else { return }
        if state == "disabled" { identityImportPort = currentPort }
        guard state == "listening", let identity = try? await get("/device-security/identity"),
              !Task.isCancelled, currentPort == portProvider() else { return }
        tlsReady = true
        guard let host = AuthManager.getLanIP(), let hostname = identity["hostname"] as? String,
              let port = identity["port"] as? Int, let ca = identity["caDER"] as? String,
              let pin = identity["sha256"] as? String else { return }
        let profile = DashboardEnrollment(version: 1, host: host, hostname: hostname, port: port,
                                          ca_der: ca, trust: .init(version: 1, sha256: pin))
        if profile.valid { enrollment = profile }
    }

    /// The picker grants temporary access to a single file. Inspect the same
    /// descriptor we read and cap the read even if the file grows after fstat.
    nonisolated static func readIdentity(_ url: URL) throws -> Data {
        guard url.isFileURL else { throw DeviceSecurityRules.Failure.invalidConfiguration }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let fd = Darwin.open(url.path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW)
        guard fd >= 0 else { throw DeviceSecurityRules.Failure.invalidConfiguration }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == getuid(), info.st_mode & 0o077 == 0,
              info.st_size > 0, info.st_size <= DeviceSecurityRules.maxBytes,
              let data = try file.read(upToCount: DeviceSecurityRules.maxBytes + 1),
              data.count == info.st_size else { throw DeviceSecurityRules.Failure.invalidConfiguration }
        return data
    }

    func importIdentity(from selection: Result<URL, Error>, service: DaemonService) async {
        guard !importingIdentity, !busy else { return }
        guard let expectedPort = identityImportPort, expectedPort == portProvider(),
              service.isSelfDaemon, Int(service.port) == expectedPort else {
            identityImportError = "The active host changed. Refresh the profile before importing."
            return
        }
        importingIdentity = true
        identityImportError = nil
        defer { importingIdentity = false }
        let data: Data
        do {
            let url = try selection.get()
            data = try await Task.detached(priority: .userInitiated) { try Self.readIdentity(url) }.value
        } catch {
            if (error as? CocoaError)?.code != .userCancelled {
                identityImportError = "Choose an identity JSON file only your account can read."
            }
            return
        }
        guard !Task.isCancelled else { return }
        do {
            try await service.installDeviceIdentity(data, expectedPort: expectedPort)
            await refreshIdentity()
        } catch {
            // Never surface a file path, JSON decoder detail or PKCS#12 error.
            await refreshIdentity()
            switch error {
            case DeviceSecurityManager.InstallationError.savedButUnavailable:
                identityImportError = "Identity saved. The secure listener could not start. Check the TLS port and restart the host."
            case DeviceSecurityRules.Failure.alreadyConfigured:
                identityImportError = "This Mac already has a TLS identity. It was left unchanged."
            default:
                identityImportError = "Could not import the identity. Check the private JSON file, certificate and host."
            }
        }
    }

    private func refreshDevices() async {
        guard let json = try? await get("/device-security/devices"),
              let rows = json["devices"] as? [[String: Any]] else { return }
        devices = rows.compactMap { row in
            guard row["revokedAt"] is NSNull, let id = row["id"] as? String,
                  let name = row["name"] as? String else { return nil }
            return Device(id: id, name: name)
        }
    }

    func revoke(_ id: String) async {
        busy = true
        defer { busy = false }
        do {
            let result = try await post("/device-security/revoke", body: ["id": id])
            guard result["revoked"] as? Bool == true else { throw PairingError.badPayload }
            await refreshDevices()
        } catch { self.error = Self.describe(error) }
    }

    @Published private(set) var renewalBusy = false
    @Published private(set) var renewalStatus: String?

    func renewPairingToken() async {
        guard !renewalBusy else { return }
        renewalBusy = true; renewalStatus = nil
        defer { renewalBusy = false }
        do {
            guard AuthManager.shared.rotationAvailable else { throw PairingError.badPayload }
            let health = try await get("/health")
            guard let pid = health["pid"] as? Int, LocalPeerOwnership.of(pid: pid) == .sameUser,
                  let supported = health["pairingRotation"] as? NSNumber,
                  CFGetTypeID(supported) == CFBooleanGetTypeID(), supported.boolValue else { throw PairingError.badPayload }
            let floor = try PairingCredentialRules.metadata(health["pairingRetirement"]).revision
            let response = try await post("/pair/rotate", body: ["confirm": true, "minimumRevision": floor])
            guard response["scope"] as? String == PairingCredentialRules.rotationScope,
                  response["globalRevocation"] as? String == PairingCredentialRules.globalRevocation,
                  let confirmed = response["rotated"] as? NSNumber,
                  CFGetTypeID(confirmed) == CFBooleanGetTypeID(), confirmed.boolValue else { throw PairingError.badPayload }
            let receipt = try PairingCredentialRules.metadata(response["pairingRetirement"])
            guard receipt.revision > floor else { throw PairingError.badPayload }
            let current = try await get("/health")
            let observed = try PairingCredentialRules.metadata(current["pairingRetirement"])
            guard current["pid"] as? Int == pid, observed.revision >= receipt.revision,
                  observed.revision != receipt.revision || observed.eventId == receipt.eventId else { throw PairingError.badPayload }
            renewalStatus = "Active host token renewed. Global revocation is incomplete because offline or older hosts may still accept previous tokens. Revoke secure devices individually."
        } catch {
            renewalStatus = "Renewal could not be confirmed. Check the active host before trying again."
        }
    }

    // MARK: - Transport

    private func url(_ path: String) -> URL? {
        var comps = URLComponents()
        comps.scheme = "http"
        comps.host = "127.0.0.1"   // never "localhost": the daemon binds IPv4
        comps.port = portProvider()
        comps.path = path
        return comps.url
    }

    private func post(_ path: String, body: [String: Any]) async throws -> [String: Any] {
        guard let url = url(path) else { throw PairingError.badURL }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 5
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await send(req)
    }

    private func get(_ path: String) async throws -> [String: Any] {
        guard let url = url(path) else { throw PairingError.badURL }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 5
        return try await send(req)
    }

    private func send(_ req: URLRequest) async throws -> [String: Any] {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 5
        let session = DashboardTransport.session(config, profile: nil)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw PairingError.http(status) }
        guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw PairingError.badPayload
        }
        return json
    }

    enum PairingError: Error {
        case badURL
        case badPayload
        case http(Int)
    }

    private static func describe(_ error: Error) -> String {
        switch error {
        case PairingError.http(401), PairingError.http(403):
            return "The daemon refused this request. Try reconnecting first."
        case PairingError.http(let code):
            return "The daemon answered \(code)."
        case PairingError.badURL, PairingError.badPayload:
            return "The daemon's reply could not be read."
        default:
            return "Could not reach the daemon on this Mac."
        }
    }
}
#endif
