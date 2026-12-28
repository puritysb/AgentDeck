// PairingCredential.swift — how a discovered endpoint and a stored credential combine.
//
// Discovery may identify a host but cannot provide a credential. Legacy
// URL helpers remain for endpoint matching and local-profile migration.
// DashboardTransport is the sole authority for dialing and never takes a
// LAN credential from a query, a TXT record, or an unauthenticated response.

import Foundation

enum PairingCredential {

    /// Host+port identity of a `ws://host:port?...` URL, ignoring credentials
    /// and path. Nil when the string isn't a parseable endpoint.
    static func endpoint(of url: String?) -> String? {
        guard let url, let comps = URLComponents(string: url), let host = comps.host else { return nil }
        // Default to the daemon port so `ws://host` and `ws://host:9120`
        // are recognized as the same daemon rather than two rival bridges.
        let port = comps.port ?? 9120
        return "\(host.lowercased()):\(port)"
    }

    /// True when both URLs name the same daemon, regardless of credentials.
    static func sameEndpoint(_ a: String?, _ b: String?) -> Bool {
        guard let lhs = endpoint(of: a), let rhs = endpoint(of: b) else { return false }
        return lhs == rhs
    }

    /// The URL as a log line may show it. The pairing token is the credential
    /// every paired device carries, and these lines reach the Xcode console,
    /// test logs and diagnostic bundles, so its value is replaced; that one was
    /// present stays visible.
    static func redacted(_ url: String) -> String {
        guard var comps = URLComponents(string: url),
              let items = comps.queryItems, items.contains(where: { $0.name == "token" }) else { return url }
        comps.queryItems = items.map { $0.name == "token" ? URLQueryItem(name: "token", value: "redacted") : $0 }
        return comps.string ?? url
    }

    /// The `token` query item of a URL, if it carries one.
    static func token(in url: String?) -> String? {
        guard let url, let comps = URLComponents(string: url) else { return nil }
        let value = comps.queryItems?.first(where: { $0.name == "token" })?.value
        return (value?.isEmpty == false) ? value : nil
    }

    /// The URL to actually dial for `discoveredUrl`.
    ///
    /// When `savedUrl` holds a credential for the same endpoint, that credential
    /// is carried onto the discovered URL — discovery relocated the daemon, it
    /// did not un-pair the device. A different endpoint, or no stored
    /// credential, yields the discovered URL untouched (the client then needs a
    /// QR scan / manual URL, which is the intended pairing path).
    static func resolve(discoveredUrl: String, savedUrl: String?) -> String {
        guard token(in: discoveredUrl) == nil,
              sameEndpoint(discoveredUrl, savedUrl),
              let saved = savedUrl,
              token(in: saved) != nil
        else { return discoveredUrl }
        return saved
    }

    /// Keep credentials by endpoint; a tokenless success never erases a token.
    static func remembering(_ url: String?, in credentials: [String: String]) -> [String: String] {
        guard let key = endpoint(of: url), let url, token(in: url) != nil else { return credentials }
        var result = credentials
        result[key] = url
        return result
    }

    static func resolve(discoveredUrl: String, credentials: [String: String]) -> String {
        resolve(discoveredUrl: discoveredUrl, savedUrl: endpoint(of: discoveredUrl).flatMap { credentials[$0] })
    }

    /// Never turn a reconnect into a switch to a different computer.
    static func preferredURL(in urls: [String], selected: String?) -> String? {
        let endpoints = Array(Set(urls.compactMap { endpoint(of: $0) }))
        if let selected {
            return urls.first { sameEndpoint($0, selected) }
        }
        return endpoints.count == 1 ? urls.first : nil
    }

    static func approvalMessage(for url: String?) -> String {
        let host = endpoint(of: url) ?? "the selected host"
        return "Approval required for \(host). Open Devices › Pair Device on your Mac. Import its secure profile and enter the pairing code."
    }

}

import Security
import CryptoKit
import Network

/// Public trust material, transferred from the operator outside discovery.
/// The IP routes traffic. The configured DNS name, private CA and pinned
/// server certificate authenticate it before either code or bearer travels.
struct DashboardEnrollment: Codable, Sendable, Equatable {
    struct Trust: Codable, Sendable, Equatable {
        let version: Int
        let sha256: String
    }
    let version: Int
    let host: String
    let hostname: String
    let port: Int
    let ca_der: String
    let trust: Trust

    static func parse(_ data: Data) -> Self? {
        guard data.count <= DeviceSecurityRules.maxBytes,
              let profile = try? JSONDecoder().decode(Self.self, from: data),
              profile.valid,
              let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              raw["token"] == nil, raw["pfx"] == nil, raw["password"] == nil else { return nil }
        return profile
    }

    var valid: Bool {
        guard version == 1, trust.version == 1, DeviceCredentialRules.hex(trust.sha256, count: 64),
              (1024...65535).contains(port), !(9120...9139).contains(port),
              let ip = IPv4Address(host), ip.debugDescription == host, let first = ip.rawValue.first,
              first != 0, first < 224,
              hostname.utf8.count <= DeviceControlRules.maxHostname,
              hostname.split(separator: ".", omittingEmptySubsequences: false).allSatisfy({ label in
                  !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-"
                  && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }),
              let der = Data(base64Encoded: ca_der), der.count <= DeviceSecurityRules.maxCertificateBytes,
              SecCertificateCreateWithData(nil, der as CFData) != nil else { return false }
        return true
    }

    var controlURL: String { "wss://\(host):\(port)\(DeviceControlRules.path)" }

    func verify(_ server: SecTrust, address: String, serverPort: Int) -> Bool {
        guard valid, address == host, serverPort == port,
              let der = Data(base64Encoded: ca_der),
              let ca = SecCertificateCreateWithData(nil, der as CFData),
              SecTrustSetPolicies(server, SecPolicyCreateSSL(true, hostname as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(server, [ca] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(server, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(server, false) == errSecSuccess,
              SecTrustEvaluateWithError(server, nil),
              let chain = SecTrustCopyCertificateChain(server) as? [SecCertificate],
              let leaf = chain.first else { return false }
        let pin = SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
        return pin == trust.sha256
    }

    func redeem(code: String) async throws -> DashboardBinding {
        guard valid, PairingCodeRules.isPairingCode(code),
              let url = URL(string: "https://\(host):\(port)\(DeviceControlRules.pairPath)") else {
            throw URLError(.badURL)
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = try JSONEncoder().encode(["name": "Apple companion", "kind": "apple", "code": code])
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = Double(DeviceSnapshotRules.timeoutMs) / 1000
        config.timeoutIntervalForResource = config.timeoutIntervalForRequest
        let session = DashboardTransport.session(config, profile: self)
        defer { session.invalidateAndCancel() }
        // URLSession.AsyncBytes installs its own task delegate. Supply our
        // verifier explicitly so this task cannot bypass the pinned trust policy.
        let (bytes, response) = try await session.bytes(for: request, delegate: session.delegate as? DashboardTransport)
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url == url else {
            throw URLError(.userAuthenticationRequired)
        }
        var data = Data()
        for try await byte in bytes {
            guard data.count < DeviceControlRules.pairBytes else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        struct Reply: Decodable { let token: String; let port: Int }
        let reply = try JSONDecoder().decode(Reply.self, from: data)
        guard reply.port == port, DeviceCredentialRules.id(reply.token) != nil else { throw URLError(.badServerResponse) }
        return DashboardBinding(profile: self, token: reply.token)
    }
}

/// Keep the verified endpoint, certificate and its one credential in one
/// device-only Keychain item. User defaults contain only the public WSS URL.
struct DashboardBinding: Codable, Sendable {
    let profile: DashboardEnrollment
    let token: String

    private static func query(_ endpoint: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "bound.serendipity.agent.deck") + ".lan-dashboard",
         kSecAttrAccount as String: endpoint,
         kSecUseDataProtectionKeychain as String: true]
    }

    func save() throws {
        guard profile.valid, DeviceCredentialRules.id(token) != nil else { throw URLError(.badServerResponse) }
        let key = Self.query(profile.controlURL)
        let fields: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(self),
                                    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(key as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            guard SecItemAdd(key.merging(fields) { _, next in next } as CFDictionary, nil) == errSecSuccess else {
                throw URLError(.cannotWriteToFile)
            }
        } else if status != errSecSuccess { throw URLError(.cannotWriteToFile) }
    }

    static func load(_ endpoint: String) -> Self? {
        var key = query(endpoint)
        key[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(key as CFDictionary, &result) == errSecSuccess,
              let bytes = result as? Data, let binding = try? JSONDecoder().decode(Self.self, from: bytes),
              binding.profile.valid, binding.profile.controlURL == endpoint,
              DeviceCredentialRules.id(binding.token) != nil else { return nil }
        return binding
    }
}

final class DashboardTransport: NSObject, URLSessionTaskDelegate, Sendable {
    let profile: DashboardEnrollment?
    init(profile: DashboardEnrollment?) { self.profile = profile }

    static func session(_ config: URLSessionConfiguration, profile: DashboardEnrollment?) -> URLSession {
        config.tlsMinimumSupportedProtocolVersion = .TLSv12
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: DashboardTransport(profile: profile), delegateQueue: nil)
    }

    static func request(_ raw: String, load: (String) -> DashboardBinding? = DashboardBinding.load) -> (URLRequest, DashboardEnrollment?)? {
        guard let components = URLComponents(string: raw), components.user == nil, components.password == nil,
              components.fragment == nil, let port = components.port, (1...65535).contains(port),
              let host = components.host, let target = components.url else { return nil }
        if components.scheme == "ws", ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host),
           components.path.isEmpty || components.path == "/" {
            // Never resolve a name for a plaintext connection.
            var local = components
            local.query = nil
            if host == "localhost" { local.host = "127.0.0.1" }
            guard let url = local.url else { return nil }
            var request = URLRequest(url: url)
            if let token = PairingCredential.token(in: raw) {
                guard !DeviceCredentialRules.reserved(token), token.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            return (request, nil)
        }
        guard components.scheme == "wss", components.query == nil, components.path == DeviceControlRules.path,
              let binding = load(raw), binding.profile.valid, binding.profile.controlURL == raw,
              DeviceCredentialRules.id(binding.token) != nil else { return nil }
        var request = URLRequest(url: target)
        request.setValue("Bearer \(binding.token)", forHTTPHeaderField: "Authorization")
        return (request, binding.profile)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard let profile, space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let server = space.serverTrust, profile.verify(server, address: space.host, serverPort: space.port) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: server))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
