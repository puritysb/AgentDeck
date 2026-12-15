import XCTest
@testable import AgentDeck

final class ApmeCredentialProfileTests: XCTestCase {
    private final class Store: @unchecked Sendable {
        private let lock = NSLock()
        private var value: String?
        var failSave = false
        init(_ value: String? = nil) { self.value = value }
        var storage: ApmeAPIKeyStorage {
            .init(load: { self.lock.lock(); defer { self.lock.unlock() }; return self.value },
                  save: { key in
                self.lock.lock(); defer { self.lock.unlock() }
                if self.failSave { throw CocoaError(.fileWriteNoPermission) }
                self.value = key
            })
        }
    }

    private func fixture(_ body: (UserDefaults, URL) throws -> Void) throws {
        let name = "ApmeCredentialProfileTests." + UUID().uuidString
        let defaults = UserDefaults(suiteName: name)!
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { defaults.removePersistentDomain(forName: name); try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("settings.json")
        try Data(#"{"unrelated":7,"apme":{"judge":{"backend":"openai","endpoint":"https://first.invalid/v1","apiKey":"legacy-file","model":"model"}}}"#.utf8).write(to: url)
        try body(defaults, url)
    }

    func testMigratesOnlyAfterSecureAcknowledgementAndPreservesOtherSettings() throws {
        try fixture { defaults, url in
            let store = Store()
            let profile = ApmeCredentialProfile(defaults: defaults, storage: store.storage, url: url)
            XCTAssertEqual(try profile.migrate(), "legacy-file")
            XCTAssertEqual(ApmeAPIKeyStorage.unpack(try store.storage.load(), scope: ApmeAPIKeyStorage.scope(backend: "openai", endpoint: "https://first.invalid/v1")), "legacy-file")
            XCTAssertNil(defaults.object(forKey: ApmeCredentialProfile.legacyKey))
            let root = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
            XCTAssertEqual(root["unrelated"] as? Int, 7)
            let judge = (root["apme"] as! [String: Any])["judge"] as! [String: Any]
            XCTAssertNil(judge["apiKey"])
            XCTAssertEqual(judge["model"] as? String, "model")
            let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
            XCTAssertEqual((attrs[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        }
    }

    func testFailedSecureWriteRetainsBothLegacyCopies() throws {
        try fixture { defaults, url in
            defaults.set("legacy-defaults", forKey: ApmeCredentialProfile.legacyKey)
            let original = try Data(contentsOf: url)
            let store = Store(); store.failSave = true
            let profile = ApmeCredentialProfile(defaults: defaults, storage: store.storage, url: url)
            XCTAssertThrowsError(try profile.migrate())
            XCTAssertEqual(defaults.string(forKey: ApmeCredentialProfile.legacyKey), "legacy-defaults")
            XCTAssertEqual(try Data(contentsOf: url), original)
            // Editing non-secret settings must not scrub a credential whose
            // migration was refused, or create a new plaintext credential.
            try profile.writeConfiguration(key: "", backend: "openai", endpoint: "", model: "")
            XCTAssertEqual(try Data(contentsOf: url), original)
        }
    }

    func testSecureClearSurvivesRestartAndDoesNotReviveStaleFile() throws {
        try fixture { defaults, url in
            let store = Store("secure-key")
            let profile = ApmeCredentialProfile(defaults: defaults, storage: store.storage, url: url)
            XCTAssertEqual(try profile.migrate(), "")
            try profile.save("", backend: "openai", endpoint: "https://example.invalid", model: "model")
            // Simulate a legacy profile restored after clear.
            try Data(#"{"apme":{"judge":{"apiKey":"stale-restored"}}}"#.utf8).write(to: url)
            let restarted = ApmeCredentialProfile(defaults: defaults, storage: store.storage, url: url)
            XCTAssertEqual(try restarted.migrate(), "")
            XCTAssertNil(ApmeAPIKeyStorage.unpack(try store.storage.load(), scope: "openai:https://example.invalid"))
            XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains("stale-restored"))
        }
    }

    #if os(macOS)
    func testSecureReadFailureDoesNotFallBackToPlaintext() throws {
        try fixture { _, url in
            let environment = ["AGENTDECK_DATA_DIR": url.deletingLastPathComponent().path]
            let unavailable = ApmeAPIKeyStorage(load: { throw CocoaError(.fileReadNoPermission) }, save: { _ in })
            XCTAssertNil(ApmeSettings.load(environment: environment, keyStorage: unavailable).judge.apiKey)
            XCTAssertNil(ApmeSettings.load(environment: environment, keyStorage: Store().storage).judge.apiKey)
            XCTAssertEqual(ApmeSettings.load(environment: environment, keyStorage: nil).judge.apiKey, "legacy-file")
        }
    }
    #endif

    func testDeveloperProfileRetainsCLIContractWithPrivatePermissions() throws {
        try fixture { defaults, url in
            defaults.set("dev-key", forKey: ApmeCredentialProfile.legacyKey)
            let profile = ApmeCredentialProfile(defaults: defaults, storage: nil, url: url)
            let original = try Data(contentsOf: url)
            XCTAssertEqual(try profile.migrate(), "legacy-file")
            XCTAssertEqual(try Data(contentsOf: url), original)
            XCTAssertEqual(defaults.string(forKey: ApmeCredentialProfile.legacyKey), "dev-key")
            try profile.save("explicit-key", backend: "openai", endpoint: "https://first.invalid/v1", model: "model")
            XCTAssertNil(defaults.object(forKey: ApmeCredentialProfile.legacyKey))
            XCTAssertTrue(try String(contentsOf: url, encoding: .utf8).contains("explicit-key"))
            let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
            XCTAssertEqual((attrs[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        }
    }

    func testPreferencesSaveThroughSecureStoreWithoutDefaultsMirrorAndReportFailure() throws {
        try fixture { defaults, url in
            let store = Store()
            let preferences = AppPreferences(defaults: defaults, apmeKeyStorage: store.storage, apmeSettingsURL: url)
            preferences.apmeJudgeBackend = "openai"
            preferences.apmeJudgeEndpoint = "https://first.invalid/v1"
            preferences.apmeJudgeApiKey = "new-secure-key"
            XCTAssertEqual(ApmeAPIKeyStorage.unpack(try store.storage.load(), scope: "openai:https://first.invalid/v1"), "new-secure-key")
            XCTAssertNil(defaults.object(forKey: ApmeCredentialProfile.legacyKey))
            XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains("new-secure-key"))
            store.failSave = true
            preferences.apmeJudgeApiKey = "refused-key"
            XCTAssertFalse(preferences.apmeJudgeCredentialNotice.isEmpty)
            XCTAssertEqual(ApmeAPIKeyStorage.unpack(try store.storage.load(), scope: "openai:https://first.invalid/v1"), "new-secure-key")
            XCTAssertFalse(try String(contentsOf: url, encoding: .utf8).contains("refused-key"))
        }
    }

    #if os(macOS)
    func testProviderSwitchQuarantinesCredentialsAndModelUntilExplicitSave() throws {
        for store in [Store().storage, nil] {
            try fixture { defaults, url in
                let environment = ["AGENTDECK_DATA_DIR": url.deletingLastPathComponent().path]
                let prefs = AppPreferences(defaults: defaults, apmeKeyStorage: store, apmeSettingsURL: url)
                prefs.apmeJudgeBackend = "openai"
                prefs.apmeJudgeEndpoint = "https://first.invalid/v1"
                prefs.apmeJudgeModel = "first-model"
                prefs.apmeJudgeApiKey = "test-key-a"
                let prior = ApmeSettings.load(environment: environment, keyStorage: store).judge
                XCTAssertEqual(prior.apiKey, "test-key-a")
                prefs.apmeJudgeEndpoint = "https://first.invalid/v1/"
                XCTAssertEqual(prefs.apmeJudgeApiKey, "test-key-a")
                prefs.apmeJudgeEndpoint = "https://first.invalid/other-tenant/v1"
                let pending = ApmeSettings.load(environment: environment, keyStorage: store).judge
                XCTAssertNil(pending.endpoint)
                XCTAssertNil(pending.apiKey)
                XCTAssertEqual(prefs.apmeJudgeApiKey, "")
                XCTAssertEqual(prefs.apmeJudgeModel, "")
                let restarted = AppPreferences(defaults: defaults, apmeKeyStorage: store, apmeSettingsURL: url)
                XCTAssertEqual(restarted.apmeJudgeApiKey, "")
                XCTAssertEqual(restarted.apmeJudgeEndpoint, "https://first.invalid/other-tenant/v1")
                restarted.apmeJudgeModel = "second-model"
                restarted.apmeJudgeApiKey = "test-key-b"
                let configured = ApmeSettings.load(environment: environment, keyStorage: store).judge
                XCTAssertEqual(configured.endpoint, "https://first.invalid/other-tenant/v1")
                XCTAssertEqual(configured.apiKey, "test-key-b")
                XCTAssertEqual(configured.model, "second-model")
                XCTAssertEqual(prior.apiKey, "test-key-a")
                restarted.apmeJudgeEndpoint = "http://127.0.0.1:11434/v1"
                let loopback = ApmeSettings.load(environment: environment, keyStorage: store).judge
                XCTAssertEqual(loopback.endpoint, "http://127.0.0.1:11434/v1")
                XCTAssertNil(loopback.apiKey)
            }
        }
    }

    func testBoundKeyDoesNotResolveForUnmatchedRuntimeConfiguration() throws {
        try fixture { _, url in
            let storage = Store(try ApmeAPIKeyStorage.pack("test-key", scope: "openai:https://other.invalid/v1")).storage
            let environment = ["AGENTDECK_DATA_DIR": url.deletingLastPathComponent().path]
            let config = ApmeSettings.load(environment: environment, keyStorage: storage).judge
            XCTAssertNil(config.endpoint)
            XCTAssertNil(config.apiKey)
        }
    }
    func testPendingCloudDoesNotReachJudgeTransport() async throws {
        var pending = ApmeJudgeConfig()
        try fixture { defaults, url in
            let storage = Store().storage
            let prefs = AppPreferences(defaults: defaults, apmeKeyStorage: storage, apmeSettingsURL: url)
            prefs.apmeJudgeBackend = "openai"
            prefs.apmeJudgeEndpoint = "https://first.invalid/v1"
            prefs.apmeJudgeApiKey = "synthetic-key"
            prefs.apmeJudgeEndpoint = "https://second.invalid/v1"
            pending = ApmeSettings.load(environment: ["AGENTDECK_DATA_DIR": url.deletingLastPathComponent().path],
                                        keyStorage: storage).judge
        }
        do {
            _ = try await ApmeJudgeOpenAI.withTransportForTests({ _ in
                XCTFail("Pending configuration must not send a request")
                throw CancellationError()
            }) {
                try await ApmeJudgeOpenAI.judgeThrowing(prompt: "synthetic evaluation", config: pending)
            }
            XCTFail("Expected a safe refusal")
        } catch ApmeJudgeOpenAI.JudgeError.noEndpoint {
            // The guard runs before either model discovery or evaluation.
        }
    }
    #endif

    func testInertProfileDoesNotReturnLegacyDefaultsCredential() throws {
        try fixture { defaults, _ in
            defaults.set("unrelated-user-key", forKey: ApmeCredentialProfile.legacyKey)
            let inert = ApmeCredentialProfile(defaults: defaults, storage: nil, url: nil)
            XCTAssertEqual(try inert.migrate(), "")
            XCTAssertEqual(defaults.string(forKey: ApmeCredentialProfile.legacyKey), "unrelated-user-key")
        }
    }

    #if os(macOS)
    func testHostedProviderReadsOnlyExplicitFixtureAndIgnoresInheritedEnvironmentKey() throws {
        try fixture { _, url in
            let hosted = ["XCTestBundlePath": "synthetic-test-host", "ANTHROPIC_API_KEY": "inherited-key"]
            XCTAssertNil(ApmeSettings.resolvedSettingsPath(environment: hosted))
            XCTAssertNil(ApmeSettings.load(environment: hosted).judge.apiKey)
            XCTAssertNil(ApmeJudgeApi.loadApiKey(environment: hosted))
            var explicit = hosted
            explicit["AGENTDECK_DATA_DIR"] = url.deletingLastPathComponent().path
            XCTAssertEqual(ApmeSettings.load(environment: explicit).judge.apiKey, "legacy-file")
            XCTAssertNil(ApmeJudgeApi.loadApiKey(environment: explicit))
            try Data(#"{"apme":{"judge":{"backend":"api","apiKey":"explicit-anthropic"}}}"#.utf8).write(to: url)
            XCTAssertEqual(ApmeJudgeApi.loadApiKey(environment: explicit), "explicit-anthropic")
        }
    }
    #endif

    func testMalformedProfileIsPreservedOnMigrationFailure() throws {
        try fixture { defaults, url in
            let corrupt = Data("not json".utf8); try corrupt.write(to: url)
            let store = Store()
            let profile = ApmeCredentialProfile(defaults: defaults, storage: store.storage, url: url)
            XCTAssertThrowsError(try profile.migrate())
            XCTAssertEqual(try Data(contentsOf: url), corrupt)
            XCTAssertNil(try store.storage.load())
        }
    }
}
