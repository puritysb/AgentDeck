#if os(macOS)
// PairingWindowStoreTests.swift — the Swift daemon's half of the pairing-code
// path, mirroring bridge/src/__tests__/pairing-window.test.ts.
//
// The verdict rules are generated from the TS SSOT, so what is tested here is
// what a pure function cannot express: that the window actually closes, that a
// refused redemption never touches the credential, and that expiry is decided on
// read rather than by a timer that may fire late.

import XCTest
@testable import AgentDeck

@DaemonActor
final class PairingWindowStoreTests: XCTestCase {

    private let peerIP = "192.0.2.55"
    private let token = "the-pairing-token"

    private func freshStore() -> PairingWindowStore {
        let store = PairingWindowStore.shared
        store.resetForTests()
        return store
    }

    func testCodeCannotOutliveItsCredentialGeneration() async {
        let store = freshStore(), phase = PairingGenerationProbe()
        store.setCredentialGeneration { phase.read() }
        _ = store.open()
        let first = store.isOpen(); XCTAssertTrue(first)
        phase.set("1:first")
        let retired = store.isOpen(); XCTAssertFalse(retired)
        _ = store.open()
        let second = store.isOpen(); XCTAssertTrue(second)
        phase.set("2:second")
        let retiredAgain = store.isOpen(); XCTAssertFalse(retiredAgain)
        store.resetForTests()
    }

    func testIdentityPickerReadsOnlyBoundedPrivateRegularFiles() async throws {
        let files = FileManager.default
        let directory = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: directory) }
        let file = directory.appendingPathComponent("identity.json")
        let link = directory.appendingPathComponent("linked.json")
        let bytes = Data("{}".utf8)
        try bytes.write(to: file)
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertEqual(try PairingCodeController.readIdentity(file), bytes)
        try files.createSymbolicLink(at: link, withDestinationURL: file)
        XCTAssertThrowsError(try PairingCodeController.readIdentity(link))
        XCTAssertThrowsError(try PairingCodeController.readIdentity(directory))
        try files.setAttributes([.posixPermissions: 0o640], ofItemAtPath: file.path)
        XCTAssertThrowsError(try PairingCodeController.readIdentity(file))
        try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        try Data(repeating: 32, count: DeviceSecurityRules.maxBytes + 1).write(to: file)
        XCTAssertThrowsError(try PairingCodeController.readIdentity(file))
    }

    func testIdentityImportRejectsReplicasAndPreservesExistingOwner() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = DeviceSecurityManager(directory: directory, loopbackOnly: true, snapshot: { ([], [], nil) })
        var config = DeviceSecurityRules.Configuration(version: 1, role: .replica, hostname: "first.example",
            port: 9443, pfx: "AQ==", password: "test", caDER: "AQ==")
        do {
            try await manager.install(JSONEncoder().encode(config))
            XCTFail("A replica must never be imported as a new owner")
        } catch DeviceSecurityRules.Failure.invalidConfiguration {}
        XCTAssertNil(try manager.store.read())
        config.role = .owner
        try manager.store.install(config)
        var replacement = config
        replacement.hostname = "second.example"
        XCTAssertThrowsError(try manager.store.install(replacement)) { error in
            guard case DeviceSecurityRules.Failure.alreadyConfigured = error else {
                return XCTFail("Expected a refusal to replace the existing identity")
            }
        }
        XCTAssertEqual(try manager.store.read(), config)
    }

    func testSecureEnrollmentIssuesAnIndependentRevocableDeviceOnlyOnce() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let credentials = DeviceCredentialStore(directory: directory)
        let window = freshStore()
        defer {
            try? FileManager.default.removeItem(at: directory)
            window.resetForTests()
        }
        let code = window.open().code
        let body = try JSONEncoder().encode(["name": "Test", "kind": "apple", "code": code])
        let headers = ["content-type": "application/json"]
        let browser = DeviceHTTPSRequest(method: "POST", target: "/pair",
            headers: headers.merging(["origin": "https://example.org"]) { _, b in b }, body: body)
        let denied = DeviceSecurityManager.redeem(browser, ip: peerIP, port: 9443, credentials: credentials)
        XCTAssertNotEqual(denied.status, 200)
        XCTAssertNil(try credentials.snapshot())

        let request = DeviceHTTPSRequest(method: "POST", target: "/pair", headers: headers, body: body)
        let result = DeviceSecurityManager.redeem(request, ip: peerIP, port: 9443, credentials: credentials)
        XCTAssertEqual(result.status, 200)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: result.body) as? [String: Any])
        let first = try XCTUnwrap(json["token"] as? String)
        XCTAssertEqual(json["port"] as? Int, 9443)
        let grant = try XCTUnwrap(credentials.authenticate(first))
        XCTAssertEqual(grant.scopes, ["dashboard.control", "display-state.read", "sessions.read", "usage.read"])
        let replay = DeviceSecurityManager.redeem(request, ip: peerIP, port: 9443, credentials: credentials)
        XCTAssertNotEqual(replay.status, 200)
        XCTAssertEqual(try credentials.snapshot()?.devices.count, 1)
        let other = try credentials.issue(name: "Worker", scopes: ["worker.attach", "worker.relay"])
        XCTAssertTrue(try credentials.revoke(grant.id))
        XCTAssertNil(try credentials.authenticate(first))
        XCTAssertNotNil(try credentials.authenticate(other.token))
    }

    func testFailedIssuanceDoesNotConsumeCode() async throws {
        let store = freshStore()
        defer { store.resetForTests() }
        let code = store.open().code
        XCTAssertThrowsError(try store.redeem(submitted: code, ip: peerIP, name: "Test", kind: "apple",
                                              mintToken: { throw DeviceCredentialStore.Failure.unavailable }))
        XCTAssertTrue(store.isOpen())
        let receipt = store.redeem(submitted: code, ip: peerIP, name: "Test", kind: "apple", mintToken: { self.token })
        XCTAssertEqual(receipt.status, 200)
    }

    func testSecureTransportRejectsAmbiguousRequestsAndUnscopedCommands() async {
        let headers = "POST /pair HTTP/1.1\r\nHost: server\r\nContent-Length: 2\r\n"
        for packet in [headers + "content-length: 2\r\n\r\n{}", headers + "\r\n{}extra",
                       headers + "Transfer-Encoding: chunked\r\n\r\n{}"] {
            guard case .invalid = DeviceTLSServer.parse(Data(packet.utf8)) else { return XCTFail("Ambiguous request") }
        }
        let valid: [String: Any] = ["type": "select_option", "sessionId": "s", "index": 5, "question": "Pick"]
        XCTAssertEqual(DeviceControlRules.command(valid)?["type"] as? String, "session_command")
        for bad in [true, 256, -1, 0.25, "1"] as [Any] {
            var candidate = valid
            candidate["index"] = bad
            XCTAssertNil(DeviceControlRules.command(candidate))
        }
        XCTAssertNil(DeviceControlRules.command(["type": "session_command", "sessionId": "s",
                                                  "command": ["type": "interrupt", "sessionId": "other"]]))
        XCTAssertNil(DeviceControlRules.command(["type": "session_command", "sessionId": "s",
                                                  "command": ["type": "send_input", "text": "text"]]))
        XCTAssertNil(DeviceControlRules.command(["type": "permission_decision", "requestId": "r", "decision": "always"]))
        XCTAssertNotNil(DeviceControlRules.command(["type": "permission_decision", "requestId": "r", "decision": "deny"]))
    }

    func testControlFrameBoundsAreCheckedBeforeBufferingThePayload() async {
        let parser = WebSocketFrameParser()
        parser.requireDeviceControlFrames()
        XCTAssertEqual(parser.feed(Data([0x81, 0x00])).first?.0, 8)
        XCTAssertEqual(parser.feed(Data([0x81, 0xff] + Array(repeating: 0xff, count: 8))).first?.0, 8)
        XCTAssertEqual(parser.feed(Data([0x81, 0xfe, 0x20, 0x01])).first?.0, 8)
        XCTAssertEqual(parser.feed(Data([0x81, 0x82, 1, 2, 3, 4, 0x7a, 0x7f])).first?.1, Data("{}".utf8))
    }

    func testPromptProjectionRequiresControlAndValidCompleteOptions() async throws {
        let scopes = ["sessions.read", "dashboard.control", "worker.attach"]
        var session: [String: Any] = ["id": "s", "state": "awaiting_option", "alive": true, "private": "hidden",
                                      "question": "Pick", "requestId": "r", "liveAnswerable": true,
                                      "options": [["label": "Allow", "index": 0, "internal": "hidden"]]]
        func events(_ control: Bool) throws -> [[String: Any]] {
            try XCTUnwrap(DeviceSnapshotRules.build(scopes: scopes, sessions: [session], usage: [:],
                                                     control: control)["events"] as? [[String: Any]])
        }
        let read = try events(false)
        XCTAssertEqual(read.first?["capabilities"] as? [String], ["sessions.read"])
        XCTAssertNil((read.last?["sessions"] as? [[String: Any]])?.first?["question"])
        let valid = try XCTUnwrap((events(true).last?["sessions"] as? [[String: Any]])?.first)
        XCTAssertEqual(valid["port"] as? Int, 0)
        XCTAssertEqual(valid["question"] as? String, "Pick")
        XCTAssertNil(valid["private"])
        XCTAssertNil((valid["options"] as? [[String: Any]])?.first?["internal"])
        session["options"] = Array(repeating: ["label": "Too many"], count: DeviceControlRules.maxOptions + 1)
        let invalid = try XCTUnwrap((events(true).last?["sessions"] as? [[String: Any]])?.first)
        XCTAssertEqual(invalid["liveAnswerable"] as? Bool, false)
        for key in ["question", "requestId", "options"] { XCTAssertNil(invalid[key]) }
    }

    // MARK: - Shape rules (parity with the TS SSOT)

    func testCodeShapeMatchesTheSharedRules() async {
            XCTAssertEqual(PairingCodeRules.normalize("482913"), "482913")
            // The CLI prints `482 913`; refusing what the operator is looking at
            // would spend one of their five attempts on a formatting choice.
            XCTAssertEqual(PairingCodeRules.normalize("482 913"), "482913")
            XCTAssertEqual(PairingCodeRules.normalize("482-913"), "482913")
            XCTAssertNil(PairingCodeRules.normalize("48291"))
            XCTAssertNil(PairingCodeRules.normalize("abcdef"))
            XCTAssertNil(PairingCodeRules.normalize(nil))
            XCTAssertEqual(PairingCodeRules.format("482913"), "482 913")
    }

    func testStatusPerOutcomeMatchesTheSharedContract() async {
            let now = 1_700_000_000_000
            let open = PairingCodeRules.WindowSnapshot(
                code: "482913", expiresAt: now + PairingCodeRules.windowMs)

            XCTAssertEqual(PairingCodeRules.evaluate(window: open, submitted: "482913", now: now).status, 200)
            XCTAssertEqual(PairingCodeRules.evaluate(window: nil, submitted: "482913", now: now).status, 401)
            XCTAssertEqual(PairingCodeRules.evaluate(window: open, submitted: "000000", now: now).status, 401)
            XCTAssertEqual(PairingCodeRules.evaluate(window: open, submitted: "nope", now: now).status, 400)

            var expired = open
            expired.expiresAt = now
            XCTAssertEqual(PairingCodeRules.evaluate(window: expired, submitted: "482913", now: now).status, 410)

            var spent = open
            spent.redemptionsRemaining = 0
            XCTAssertEqual(PairingCodeRules.evaluate(window: spent, submitted: "482913", now: now).status, 429)
    }

    func testExpiryIsDecidedBeforeTheCodeIsRead() async {
            let now = 1_700_000_000_000
            var expired = PairingCodeRules.WindowSnapshot(code: "482913", expiresAt: now)
            expired.failedAttempts = 0
            // The RIGHT code against an expired window is `expired`, not `mismatch`:
            // a stale window must not be probeable for free.
            XCTAssertEqual(PairingCodeRules.evaluate(window: expired, submitted: "482913", now: now).outcome, .expired)
    }

    // MARK: - Window lifecycle

    func testWindowIsClosedUntilTheOperatorOpensOne() async {
        let store = freshStore()
        XCTAssertFalse(store.isOpen())
        XCTAssertEqual(store.status().value["open"] as? Bool, false)
    }

    func testOpenMintsACodeOfTheDocumentedShape() async {
        let store = freshStore()
        let opened = store.open()
        XCTAssertEqual(opened.code.count, PairingCodeRules.digits)
        XCTAssertTrue(PairingCodeRules.isPairingCode(opened.code))
        XCTAssertTrue(store.isOpen())
    }

    func testCodesAreActuallyRandom() async {
        let store = freshStore()
        var codes = Set<String>()
        for _ in 0..<200 { codes.insert(store.open().code) }
        // 200 draws from 10^6; a constant or a low-entropy source collapses this.
        XCTAssertGreaterThan(codes.count, 190)
    }

    func testOpeningTwiceReplacesRatherThanLeavingTwoValidSecrets() async {
        let store = freshStore()
        let first = store.open()
        let second = store.open()
        XCTAssertNotEqual(first.code, second.code)
        // The code the operator has stopped looking at must not still work.
        let result = store.redeem(submitted: first.code, ip: peerIP, name: nil, kind: nil,
                                  mintToken: { token })
        XCTAssertEqual(result.outcome, .mismatch)
    }

    func testWindowLengthAndDeviceCountAreClamped() async {
        let store = freshStore()
        let long = store.open(ttl: 86_400)
        XCTAssertLessThanOrEqual(long.expiresAt.timeIntervalSinceNow, 601)
        // A `--ttl 0` typo must not open a window that is already over.
        let zero = store.open(ttl: 0)
        XCTAssertGreaterThan(zero.expiresAt.timeIntervalSinceNow, 1)
        XCTAssertEqual(store.open(redemptions: 0).redemptions, 1)
        XCTAssertEqual(store.open(redemptions: 999).redemptions, 16)
    }

    // MARK: - Redemption

    func testRightCodeHandsOverTheTokenAndClosesAOneDeviceWindow() async {
        let store = freshStore()
        let opened = store.open()
        let result = store.redeem(submitted: opened.code, ip: peerIP,
                                  name: "Crema S", kind: "android-eink",
                                  mintToken: { token })
        XCTAssertEqual(result.outcome, .accepted)
        XCTAssertEqual(result.token, token)
        XCTAssertFalse(store.isOpen())
    }

    func testARefusedRedemptionNeverMintsAToken() async {
        let store = freshStore()
        let opened = store.open()
        var minted = 0
        let mint: () -> String = { [token] in minted += 1; return token }

        _ = store.redeem(submitted: "000000", ip: peerIP, name: nil, kind: nil, mintToken: mint)
        _ = store.redeem(submitted: "nope", ip: peerIP, name: nil, kind: nil, mintToken: mint)
        _ = store.redeem(submitted: nil, ip: peerIP, name: nil, kind: nil, mintToken: mint)
        XCTAssertEqual(minted, 0)

        _ = store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil, mintToken: mint)
        XCTAssertEqual(minted, 1)
    }

    func testTokenIsReadLiveSoAHandoverReachesADevicePairingNow() async {
        let store = freshStore()
        var current = "first-token"
        var opened = store.open()
        XCTAssertEqual(
            store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                         mintToken: { current }).token,
            "first-token")

        current = "adopted-token"
        opened = store.open()
        XCTAssertEqual(
            store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                         mintToken: { current }).token,
            "adopted-token")
    }

    func testMultiDeviceWindowPairsSeveralThenCloses() async {
        let store = freshStore()
        let opened = store.open(redemptions: 3)
        for i in 0..<3 {
            let result = store.redeem(submitted: opened.code, ip: "192.0.2.\(i)",
                                      name: nil, kind: nil, mintToken: { token })
            XCTAssertEqual(result.outcome, .accepted)
    }
    XCTAssertFalse(store.isOpen())
    XCTAssertEqual(
        store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                     mintToken: { token }).outcome,
        .noWindow)
    }

    func testAttemptBudgetIsGlobalAcrossPeers() async {
        let store = freshStore()
        let opened = store.open()
        // Global on purpose: an attacker picks their source address, so a
        // per-IP budget would be a budget per attempt.
        for i in 0..<PairingCodeRules.maxFailedAttempts {
            let result = store.redeem(submitted: "000000", ip: "192.0.2.\(i)",
                                      name: nil, kind: nil, mintToken: { token })
            XCTAssertEqual(result.outcome, .mismatch)
    }
    XCTAssertFalse(store.isOpen())
    XCTAssertEqual(
        store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                     mintToken: { token }).outcome,
        .noWindow)
    }

    func testMalformedSubmissionsSpendNoBudget() async {
        let store = freshStore()
        let opened = store.open()
        for _ in 0..<50 {
            _ = store.redeem(submitted: "nope", ip: peerIP, name: nil, kind: nil,
                             mintToken: { token })
    }
    XCTAssertEqual(store.status().value["attemptsRemaining"] as? Int,
                   PairingCodeRules.maxFailedAttempts)
    XCTAssertEqual(
        store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                     mintToken: { token }).outcome,
        .accepted)
    }

    // MARK: - Expiry enforced on read

    func testAWindowPastItsDeadlineIsClosedEvenIfNoTimerRan() async {
        let store = freshStore()
        let opened = store.open(ttl: 20)
        // A sleeping laptop or a saturated executor is exactly this: the
        // deadline passes, no callback has run. Reading must already refuse.
        let afterDeadline = Date().addingTimeInterval(21)
        XCTAssertFalse(store.isOpen(now: afterDeadline))
        XCTAssertEqual(
            store.redeem(submitted: opened.code, ip: peerIP, name: nil, kind: nil,
                         now: afterDeadline, mintToken: { token }).outcome,
            .noWindow)
    }

    // MARK: - Operator status

    func testStatusNeverCarriesTheCodeOrTheToken() async {
        let store = freshStore()
        let opened = store.open()
        _ = store.redeem(submitted: opened.code, ip: peerIP, name: "Crema S",
                         kind: "android-eink", mintToken: { token })
        let flat = String(describing: store.status().value)
        XCTAssertFalse(flat.contains(opened.code))
        XCTAssertFalse(flat.contains(token))
    }

    func testStatusStillReportsThePairingAfterTheWindowClosedOnIt() async {
        let store = freshStore()
        let opened = store.open()
        _ = store.redeem(submitted: opened.code, ip: "192.0.2.50", name: "Crema S",
                         kind: "android-eink", mintToken: { token })
        // A one-device window closes the instant it succeeds and the operator
        // learns the outcome by polling — without a receipt, a pairing that
        // worked reads as "closed with nothing paired".
        let status = store.status().value
        XCTAssertEqual(status["open"] as? Bool, false)
        let redemptions = status["redemptions"] as? [[String: Any]] ?? []
        XCTAssertEqual(redemptions.count, 1)
        XCTAssertEqual(redemptions.first?["name"] as? String, "Crema S")
    }

    func testANewWindowDoesNotInheritThePreviousRunsPairings() async {
        let store = freshStore()
        let first = store.open()
        _ = store.redeem(submitted: first.code, ip: "192.0.2.50", name: "Crema S",
                         kind: nil, mintToken: { token })
        XCTAssertEqual((store.status().value["redemptions"] as? [[String: Any]])?.count, 1)

        _ = store.open()
        XCTAssertEqual((store.status().value["redemptions"] as? [[String: Any]])?.count, 0)
    }

    func testDeviceLabelIsSanitizedBecauseItComesFromAnUnpairedPeer() async {
        let store = freshStore()
        let opened = store.open()
        // The name lands in a log line, which is a terminal, and the peer
        // that chose it has not authenticated.
        let hostile = "evil\u{001b}[2Jname\nsecond line"
        _ = store.redeem(submitted: opened.code, ip: peerIP, name: hostile,
                         kind: String(repeating: "x", count: 200), mintToken: { token })

        let redemption = (store.status().value["redemptions"] as? [[String: Any]])?.first
        let name = redemption?["name"] as? String ?? ""
        XCTAssertFalse(name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7f })
        XCTAssertEqual(name, "evil [2Jname second line")
        XCTAssertLessThanOrEqual((redemption?["kind"] as? String ?? "").count, 24)
    }

    func testEmptyOrMissingLabelsFallBackRatherThanRenderBlank() async {
        let store = freshStore()
        let opened = store.open()
        _ = store.redeem(submitted: opened.code, ip: peerIP, name: "   ", kind: nil,
                         mintToken: { token })
        let redemption = (store.status().value["redemptions"] as? [[String: Any]])?.first
        XCTAssertEqual(redemption?["name"] as? String, "unnamed device")
        XCTAssertEqual(redemption?["kind"] as? String, "unknown")
    }
}
private final class PairingGenerationProbe: @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?
    func read() -> String? { lock.lock(); defer { lock.unlock() }; return value }
    func set(_ next: String) { lock.lock(); value = next; lock.unlock() }
}
#endif
