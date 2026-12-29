#if os(macOS)
import Foundation
import Network
import CryptoKit

@DaemonActor
final class DeviceSecurityManager {
    let store: DeviceSecurityStore
    private var listener: DeviceTLSServer?
    private var state = "disabled"
    private var closed = false
    private var busy = false
    private let loopbackOnly: Bool
    private let control: (@DaemonActor @Sendable ([String: Any]) -> Void)?
    private struct Peer {
        let deviceID: String
        let ws: WebSocketConnection
        let timer: Task<Void, Never>
    }
    private var peers: [UUID: Peer] = [:]
    private var leafPin: String?
    private let snapshot: @DaemonActor @Sendable () -> (sessions: Any, usage: Any, display: [String: Any]?)
    init(directory: URL = AgentDeckPaths.baseDirectory, loopbackOnly: Bool,
         control: (@DaemonActor @Sendable ([String: Any]) -> Void)? = nil,
         snapshot: @escaping @DaemonActor @Sendable () -> (sessions: Any, usage: Any, display: [String: Any]?)) {
        store = DeviceSecurityStore(directory: directory); self.loopbackOnly = loopbackOnly; self.snapshot = snapshot
        self.control = control
    }
    var status: [String: Any] { ["version": 1, "state": state] }
    func start() async throws {
        guard !closed, !busy else { throw DeviceSecurityRules.Failure.unavailable }
        busy = true; defer { busy = false }
        listener?.stop(); listener = nil
        do {
            guard let config = try store.read() else { state = "disabled"; return }
            guard config.role == .owner else { state = "replica"; return }
            let identity = try DeviceTLSIdentity.load(pfx: Data(base64Encoded: config.pfx)!, password: config.password,
                caDER: Data(base64Encoded: config.caDER)!, hostname: config.hostname)
            var leaf: SecCertificate?
            guard SecIdentityCopyCertificate(identity, &leaf) == errSecSuccess, let leaf else {
                throw DeviceSecurityRules.Failure.unavailable
            }
            leafPin = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
            state = "starting"
            let deadline = ContinuousClock.now.advanced(by: .milliseconds(DeviceSecurityRules.bindTimeoutMs))
            while ContinuousClock.now < deadline {
                guard !closed else { throw DeviceSecurityRules.Failure.unavailable }
                let candidate = DeviceTLSServer(); listener = candidate
                if control != nil {
                    candidate.redeem = { [weak self] request, endpoint in
                        guard let self, self.activeOwner else { return .init(status: 503) }
                        return Self.redeem(request, ip: WebSocketServer.remoteIPString(endpoint),
                                           port: config.port, credentials: self.store.credentials)
                    }
                    candidate.acceptControl = { [weak self, weak candidate] id, connection, token in
                        guard let self, self.listener === candidate else { connection.cancel(); return }
                        self.attach(id, connection: connection, token: token)
                    }
                    candidate.endControl = { [weak self] id in self?.peers.removeValue(forKey: id)?.timer.cancel() }
                }
                try candidate.start(identity: identity, port: UInt16(config.port), loopbackOnly: loopbackOnly, credentials: store.credentials, snapshot: snapshot)
                while !candidate.isReady && candidate.startupFailure == nil && ContinuousClock.now < deadline {
                    guard !closed else { candidate.stop(); throw DeviceSecurityRules.Failure.unavailable }
                    try await Task.sleep(for: .milliseconds(50))
                }
                if !closed, candidate.isReady { state = "listening"; return }
                let failure = candidate.startupFailure; candidate.stop()
                guard failure == NWError.posix(.EADDRINUSE) else { throw DeviceSecurityRules.Failure.unavailable }
                try await Task.sleep(for: .milliseconds(DeviceSecurityRules.bindRetryMs))
            }
            throw DeviceSecurityRules.Failure.unavailable
        } catch { listener?.stop(); listener = nil; state = "unavailable"; throw error }
    }
    private var activeOwner: Bool {
        !closed && !busy && state == "listening" && listener?.isReady == true && (try? store.read()?.role) == .owner
    }

    static func redeem(_ request: DeviceHTTPSRequest, ip: String, port: Int, credentials: DeviceCredentialStore) -> DeviceHTTPSResponse {
        guard PairingWindowStore.shared.isOpen() else { return .init(status: 401) }
        guard request.method == "POST", request.target == DeviceControlRules.pairPath,
              request.headers["origin"] == nil, request.headers["authorization"] == nil,
              request.headers["content-type"]?.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "application/json",
              !request.body.isEmpty, request.body.count <= DeviceControlRules.pairBytes,
              let body = try? JSONSerialization.jsonObject(with: request.body) as? [String: Any] else { return .init(status: 400) }
        do {
            let name = PairingWindowStore.sanitize(body["name"] as? String, fallback: "unnamed device")
            let verdict = try PairingWindowStore.shared.redeem(
                submitted: body["code"] as? String, ip: ip, name: name, kind: body["kind"] as? String,
                mintToken: {
                    try credentials.issue(name: name, scopes: ["sessions.read", "usage.read", "display-state.read", DeviceControlRules.scope]).token
                })
            if let token = verdict.token { return .json(["token": token, "port": port]) }
            return .json(["error": verdict.outcome.rawValue, "attemptsRemaining": verdict.attemptsRemaining], status: verdict.status)
        } catch { return .init(status: 503) }
    }

    /// Never insert these connections in the local hub's client set. Neither
    /// registration messages nor control scope grant raw daemon state access.
    private func attach(_ id: UUID, connection: NWConnection, token: String) {
        guard activeOwner, let grant = try? store.credentials.authenticate(token),
              grant.scopes.contains(DeviceControlRules.scope) else { listener?.finish(id); return }
        let ws = WebSocketConnection.deviceControl(connection: connection)
        ws.onClose = { [weak self] in
            Task { @DaemonActor in self?.listener?.finish(id, closingWS: true) }
        }
        ws.onMessage = { [weak self] data in
            Task { @DaemonActor in self?.receive(id, data: data, token: token) }
        }
        let timer = Task { @DaemonActor [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(DeviceControlRules.refreshMs)) } catch { return }
                guard let self, self.peers[id] != nil else { return }
                self.refresh(id, token: token)
            }
        }
        peers[id] = Peer(deviceID: grant.id, ws: ws, timer: timer)
        ws.startReceiveLoop()
        refresh(id, token: token, initial: true)
    }

    private func authorized(_ id: UUID, token: String) -> DeviceCredentialRules.Device? {
        guard let peer = peers[id], !peer.ws.isDisconnected else { return nil }
        guard activeOwner, let grant = try? store.credentials.authenticate(token),
              grant.id == peer.deviceID, grant.scopes.contains(DeviceControlRules.scope) else {
            reject(peer)
            return nil
        }
        return grant
    }

    private func reject(_ peer: Peer) {
        let status = UInt16(BridgeConnection.unauthorizedCloseCode)
        peer.ws.close(payload: Data([UInt8(status >> 8), UInt8(truncatingIfNeeded: status)]))
    }

    private func receive(_ id: UUID, data: Data, token: String) {
        guard data.count <= DeviceControlRules.frameBytes,
              let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            peers[id]?.ws.close(payload: Data([0x03, 0xEF]))
            return
        }
        guard let command = DeviceControlRules.command(raw), authorized(id, token: token) != nil else { return }
        control?(command)
    }

    private func refresh(_ id: UUID, token: String, initial: Bool = false) {
        guard let peer = peers[id], let grant = authorized(id, token: token) else { return }
        let value = snapshot()
        let result = DeviceSnapshotRules.build(scopes: grant.scopes, sessions: value.sessions, usage: value.usage, display: value.display, control: true)
        guard var events = result["events"] as? [[String: Any]] else { peer.ws.close(force: true); return }
        if initial { events.insert(["type": "connection", "status": "connected"], at: 0) }
        for event in events where event["type"] as? String != "surface_welcome" {
            guard authorized(id, token: token) != nil else { return }
            guard let bytes = DeviceSnapshotRules.controlData(event),
                  bytes.count <= DeviceControlRules.frameBytes else { continue }
            peer.ws.send(bytes)
        }
    }

    func stop() { closed = true; listener?.stop(); listener = nil; state = "disabled" }
    private func response(_ value: Any, status: Int = 200) -> HTTPServer.HTTPResponse {
        guard JSONSerialization.isValidJSONObject(value), let body = try? JSONSerialization.data(withJSONObject: value) else {
            return .json(["error": "device-security-response-failed"], status: 503)
        }
        return .init(status: status, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"], body: body)
    }
    enum InstallationError: Error { case savedButUnavailable }

    /// Shared by the owner-verified management endpoint and the in-process
    /// Mac file picker. The store checks for an existing identity under lock.
    func install(_ data: Data) async throws {
        guard !closed, !busy else { throw DeviceSecurityRules.Failure.unavailable }
        let config = try DeviceSecurityRules.configuration(data)
        guard config.role == .owner, let pfx = Data(base64Encoded: config.pfx),
              let ca = Data(base64Encoded: config.caDER) else { throw DeviceSecurityRules.Failure.invalidConfiguration }
        _ = try DeviceTLSIdentity.load(pfx: pfx, password: config.password, caDER: ca, hostname: config.hostname)
        try store.install(config)
        do { try await start() }
        catch { throw InstallationError.savedButUnavailable }
    }

    func handle(_ request: HTTPServer.HTTPRequest, trustedLocalOwner: Bool) async -> HTTPServer.HTTPResponse {
        guard trustedLocalOwner else { return response(["error": "local-owner-required"], status: 403) }
        guard request.queryParams.isEmpty else { return response(["error": "invalid-target"], status: 400) }
        if request.method == "GET", request.path == "/device-security/status" { return response(status) }
        if request.method == "GET", request.path == "/device-security/identity" {
            do {
                guard let config = try store.read() else { return response(["error": "not-configured"], status: 404) }
                var identity: [String: Any] = ["hostname": config.hostname, "port": config.port, "caDER": config.caDER]
                if activeOwner, !loopbackOnly, let leafPin { identity["sha256"] = leafPin }
                return response(identity)
            } catch { return response(["error": "device-security-unavailable"], status: 503) }
        }
        if request.method == "GET", request.path == "/device-security/devices" {
            do {
                let devices: [[String: Any]] = try (store.credentials.snapshot()?.devices ?? []).map {
                    ["id": $0.id, "name": $0.name, "scopes": $0.scopes, "createdAt": $0.createdAt, "revokedAt": $0.revokedAt.map { $0 as Any } ?? NSNull()]
                }
                return response(["devices": devices])
            } catch { return response(["error": "device-security-unavailable"], status: 503) }
        }
        guard request.method == "POST", !closed, !busy else { return response(["error": "device-security-busy"], status: 409) }
        guard let data = request.body, data.count <= DeviceSecurityRules.maxBytes,
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return response(["error": "invalid-body"], status: 400) }
        do {
            if request.path == "/device-security/install" {
                try await install(data)
                return response(status)
            }
            if request.path == "/device-security/start" { try await start(); return response(status) }
            guard state == "listening", try store.read()?.role == .owner else { return response(["error": "device-security-not-active-owner"], status: 409) }
            if request.path == "/device-security/issue" {
                guard let name = body["name"] as? String, let scopes = body["scopes"] as? [String] else { return response(["error": "invalid-device"], status: 400) }
                let issued = try store.credentials.issue(name: name, scopes: scopes)
                return response(["token": issued.token, "id": issued.device.id, "scopes": issued.device.scopes])
            }
            if request.path == "/device-security/revoke" {
                guard let id = body["id"] as? String else { return response(["error": "invalid-device"], status: 400) }
                let revoked = try store.credentials.revoke(id)
                if revoked { for peer in peers.values where peer.deviceID == id { reject(peer) } }
                return response(["revoked": revoked])
            }
            if request.path == "/device-security/seal" {
                guard let nonce = body["nonce"] as? String, DeviceCredentialRules.hex(nonce, count: 32) else { return response(["error": "invalid-nonce"], status: 400) }
                listener?.stop(); listener = nil
                let transfer = try store.seal(nonce: nonce); state = "replica"
                let transferObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(transfer), options: [.fragmentsAllowed])
                let encoded = try JSONSerialization.data(withJSONObject: ["pid": ProcessInfo.processInfo.processIdentifier, "transfer": transferObject])
                return .init(status: 200, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"], body: encoded)
            }
            return response(["error": "not-found"], status: 404)
        } catch { return response(["error": "device-security-operation-failed"], status: 503) }
    }
}
#endif
