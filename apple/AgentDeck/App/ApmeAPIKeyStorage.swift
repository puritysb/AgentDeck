import Foundation
import Security
import LocalAuthentication
import Darwin

/// Noninteractive, device-local credential storage. An empty item is a tombstone:
/// clearing a key must never reactivate a stale plaintext copy after a restart.
struct ApmeAPIKeyStorage: Sendable {
    var load: @Sendable () throws -> String?
    var save: @Sendable (String) throws -> Void

    static var current: Self? {
        guard !AgentDeckApp.isHostedTest(environment: ProcessInfo.processInfo.environment) else { return nil }
        #if os(macOS)
        guard AgentDeckRuntime.isSandboxed else { return nil }
        #endif
        return keychain()
    }

    static func keychain() -> Self {
        let service = (Bundle.main.bundleIdentifier ?? "bound.serendipity.agent.deck") + ".apme-judge"
        let query: @Sendable () -> [String: Any] = {
            let context = LAContext()
            context.interactionNotAllowed = true
            return [kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: service, kSecAttrAccount as String: "api-key",
                    kSecAttrSynchronizable as String: false, kSecUseDataProtectionKeychain as String: true,
                    kSecUseAuthenticationContext as String: context]
        }
        @Sendable func check(_ status: OSStatus) throws {
            guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        }
        return Self(load: {
            var q = query()
            q[kSecReturnData as String] = true
            q[kSecMatchLimit as String] = kSecMatchLimitOne
            var item: CFTypeRef?
            let status = SecItemCopyMatching(q as CFDictionary, &item)
            if status == errSecItemNotFound { return nil }
            try check(status)
            guard let data = item as? Data, let key = String(data: data, encoding: .utf8) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return key
        }, save: { key in
            let data = Data(key.utf8)
            let status = SecItemUpdate(query() as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            if status == errSecItemNotFound {
                var q = query()
                q[kSecValueData as String] = data
                q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
                try check(SecItemAdd(q as CFDictionary, nil))
            } else { try check(status) }
        })
    }

    // Use the full normalized URL rather than a hostname: paths can select
    // different tenants on the same custom gateway.
    static func scope(backend: String, endpoint: String?) -> String? {
        if backend == "api" { return "anthropic" }
        guard backend == "openai", let endpoint else { return nil }
        let clean = endpoint.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var url = URLComponents(string: clean),
              let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
              let host = url.host?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil
        else { return nil }
        url.scheme = scheme
        url.host = host
        if (scheme == "https" && url.port == 443) || (scheme == "http" && url.port == 80) { url.port = nil }
        while url.percentEncodedPath.hasSuffix("/") { url.percentEncodedPath.removeLast() }
        return url.string.map { "openai:" + $0 }
    }

    static func isLoopback(_ endpoint: String) -> Bool {
        guard scope(backend: "openai", endpoint: endpoint) != nil,
              let host = URLComponents(string: endpoint.trimmingCharacters(in: .whitespacesAndNewlines))?.host?.lowercased()
        else { return false }
        return ["127.0.0.1", "localhost", "::1", "[::1]"].contains(host)
    }

    private struct BoundCredential: Codable {
        let scope: String
        let key: String
    }

    static func pack(_ key: String, scope: String?) throws -> String {
        guard !key.isEmpty, let scope else { return "" }
        return String(decoding: try JSONEncoder().encode(BoundCredential(scope: scope, key: key)), as: UTF8.self)
    }

    static func unpack(_ stored: String?, scope: String?) -> String? {
        guard let stored, let scope,
              let record = try? JSONDecoder().decode(BoundCredential.self, from: Data(stored.utf8)),
              record.scope == scope, !record.key.isEmpty
        else { return nil }
        return record.key
    }
}

/// Transaction order is credential acknowledgement, then legacy-copy removal.
/// Inject both storage and profile URL in tests; hosted XCTest never touches the
/// user's Keychain or AgentDeck profile through the default initializer.
final class ApmeCredentialProfile {
    static let legacyKey = "prefs.apmeJudgeApiKey"
    let storage: ApmeAPIKeyStorage?
    let url: URL?
    private let defaults: UserDefaults
    private var acknowledged = false
    private var savedScope: String?

    static var currentURL: URL? {
        guard !AgentDeckApp.isHostedTest(environment: ProcessInfo.processInfo.environment) else { return nil }
        #if os(macOS)
        return AgentDeckPaths.settingsJson
        #else
        return nil
        #endif
    }

    init(defaults: UserDefaults, storage: ApmeAPIKeyStorage?, url: URL?) {
        self.defaults = defaults
        self.storage = storage
        self.url = url
    }

    private func read() throws -> [String: Any] {
        guard let url else { return [:] }
        guard FileManager.default.fileExists(atPath: url.path) else { return [:] }
        guard let root = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return root
    }

    private func write(_ root: [String: Any]) throws {
        guard let url else { return }
        let directory = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        let temp = directory.appendingPathComponent(".apme-" + UUID().uuidString)
        let fd = open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close(); try? FileManager.default.removeItem(at: temp) }
        try handle.write(contentsOf: JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]))
        try handle.synchronize()
        guard rename(temp.path, url.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    func migrate() throws -> String {
        // An inert hosted-test profile must not inspect legacy user defaults.
        guard storage != nil || url != nil else { return "" }
        var root = try read()
        var apme = root["apme"] as? [String: Any] ?? [:]
        var judge = apme["judge"] as? [String: Any] ?? [:]
        let legacy = defaults.string(forKey: Self.legacyKey) ?? (judge["apiKey"] as? String) ?? ""
        let persistedScope = ApmeAPIKeyStorage.scope(backend: judge["backend"] as? String ?? "",
                                                       endpoint: judge["endpoint"] as? String)
        savedScope = persistedScope
        let key: String
        if let storage {
            if let existing = try storage.load() {
                // Never infer a destination for an unbound key carried from an old install.
                key = ApmeAPIKeyStorage.unpack(existing, scope: persistedScope) ?? ""
            } else {
                // A legacy plaintext credential from the same settings record
                // can be kept only if that record scopes it to a destination.
                let scoped = defaults.object(forKey: Self.legacyKey) == nil ? (judge["apiKey"] as? String ?? "") : ""
                try storage.save(persistedScope != nil && !scoped.isEmpty
                                 ? ApmeAPIKeyStorage.pack(scoped, scope: persistedScope) : legacy)
                key = persistedScope == nil ? "" : scoped
            }
            // Do not scrub the only copy until a secure write has succeeded.
            acknowledged = true
            if judge.removeValue(forKey: "apiKey") != nil {
                apme["judge"] = judge; root["apme"] = apme
                try write(root)
            }
        } else {
            // A defaults-only key has no trustworthy destination. Never copy
            // it into the CLI profile or replace a separately configured key.
            // Keep the legacy copy until an explicit save or clear succeeds.
            key = judge["apiKey"] as? String ?? ""
            acknowledged = true
        }
        if storage != nil { defaults.removeObject(forKey: Self.legacyKey) }
        return key
    }

    func keyForDisplay(_ key: String, backend: String, endpoint: String) -> String {
        guard let savedScope, savedScope == ApmeAPIKeyStorage.scope(backend: backend, endpoint: endpoint) else {
            return ""
        }
        return key
    }

    func save(_ key: String, backend: String, endpoint: String, model: String) throws {
        let scope = ApmeAPIKeyStorage.scope(backend: backend, endpoint: endpoint)
        guard key.isEmpty || scope != nil else { throw CocoaError(.fileWriteInvalidFileName) }
        if let storage { try storage.save(ApmeAPIKeyStorage.pack(key, scope: scope)) }
        savedScope = scope
        acknowledged = true
        try writeConfiguration(key: key, backend: backend, endpoint: endpoint, model: model)
        if storage != nil || url != nil { defaults.removeObject(forKey: Self.legacyKey) }
    }

    func writeConfiguration(key: String, backend: String, endpoint: String, model: String) throws {
        guard acknowledged else { return }
        var root = try read()
        var apme = root["apme"] as? [String: Any] ?? [:]
        var judge = apme["judge"] as? [String: Any] ?? [:]
        let scope = ApmeAPIKeyStorage.scope(backend: backend, endpoint: endpoint)
        let activeKey = scope != nil && scope == savedScope ? key : ""
        // A destination being edited in the UI is not ready to receive task
        // evidence until the user enters its key. Save no remote URL in the
        // runtime profile while pending (including the Node dev profile).
        let awaitingKey = backend == "openai" && !ApmeAPIKeyStorage.isLoopback(endpoint) && activeKey.isEmpty
        judge["backend"] = backend
        for (name, value) in [("endpoint", awaitingKey ? "" : endpoint), ("model", model)] {
            let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
            if clean.isEmpty { judge.removeValue(forKey: name) } else { judge[name] = clean }
        }
        if storage != nil || activeKey.isEmpty { judge.removeValue(forKey: "apiKey") }
        else { judge["apiKey"] = activeKey }
        apme["judge"] = judge; root["apme"] = apme
        try write(root)
    }
}
