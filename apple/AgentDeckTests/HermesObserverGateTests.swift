#if os(macOS)
import XCTest
@testable import AgentDeck

/// Swift mirror of bridge/src/__tests__/hermes-sessions.test.ts: the same
/// admission rules and process-lifetime close for the native daemon.
final class HermesObserverGateTests: XCTestCase {
    func testALiveCliProcessDoesNotRenewUnconfirmedWork() {
        var gate = HermesObserverGate()
        let payload: [String: Any] = ["session_id": sid, "pid": 7, "platform": "cli"]
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: payload, now: t0)
        let later = t0.addingTimeInterval(HermesObserverGate.silenceTTL)
        XCTAssertTrue(gate.sweepDeparted(now: later) { _ in .alive }.refreshed.isEmpty)
        XCTAssertEqual(gate.admit(event: "hermes_stop", payload: payload, now: later), .reject)
    }

    /// Mirror of `HermesSessions.origin`: a CLI conversation opens its
    /// process, a messaging one has no local process.
    func testOriginSeparatesCliFromMessagingConversations() {
        var gate = HermesObserverGate()
        let other = "hermes-" + String(repeating: "b", count: 32)
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid, "pid": 7, "platform": "cli"], now: t0)
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": other, "platform": "telegram"], now: t0)
        let cli = gate.origin(rowId: HermesObserverGate.sessionPrefix + sid)
        XCTAssertEqual(cli?.pid, 7)
        XCTAssertEqual(cli?.cli, true)
        XCTAssertEqual(gate.origin(rowId: HermesObserverGate.sessionPrefix + other)?.cli, false)
        XCTAssertNil(gate.origin(rowId: sid))
    }

    func testLateToolCallbacksCannotReopenAStoppedTurn() {
        var gate = HermesObserverGate()
        let payload: [String: Any] = ["session_id": "hermes-" + String(repeating: "a", count: 32)]
        func at(_ seconds: Double) -> Date { Date(timeIntervalSince1970: seconds) }
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: payload, now: at(0))
        _ = gate.admit(event: "hermes_tool_start", payload: payload, now: at(1))
        _ = gate.admit(event: "hermes_stop", payload: payload, now: at(2))
        XCTAssertEqual(gate.admit(event: "hermes_tool_start", payload: payload, now: at(3)), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_tool_end", payload: payload, now: at(4)), .reject)
        guard case .accept = gate.admit(event: "hermes_user_prompt_submit", payload: payload, now: at(5)) else { return XCTFail("New turn must open") }
        guard case .accept = gate.admit(event: "hermes_tool_start", payload: payload, now: at(6)) else { return XCTFail("New work must be observed") }
    }

    @DaemonActor
    func testCapturedRealCiInvocationUsesNormalizedEvidenceAndExactEnd() async throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appendingPathComponent("bridge/src/__tests__/fixtures/hermes-live-ci.json"))
        let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let events = try XCTUnwrap(capture["events"] as? [[String: Any]])
        var gate = HermesObserverGate()
        let waits = CiWaitTracker()
        for row in events {
            let event = try XCTUnwrap(row["event"] as? String)
            let payload = try XCTUnwrap(row["payload"] as? [String: Any])
            let at = try XCTUnwrap(row["afterMs"] as? Int)
            guard case let .accept(boundary, sessionId) = gate.admit(event: event, payload: payload,
                now: Date(timeIntervalSince1970: Double(at) / 1000)) else { return XCTFail("Captured hook rejected") }
            let rawSid = ObservedAgentRules.rawSessionId(sessionId)
            waits.note(rawSid, event: boundary, json: payload, now: at)
            if event == "hermes_tool_start" {
                let wait = try XCTUnwrap(waits.snapshot(rawSid, now: at))
                XCTAssertEqual(wait["runId"] as? Int, 4242)
                XCTAssertEqual(wait["phase"] as? String, "unknown")
                XCTAssertNil(payload["tool_input"])
                let hook = try XCTUnwrap(DaemonServer.normalizeApmeObservedHook(event: event, json: payload, sessionId: sessionId))
                XCTAssertNotNil(hook.payload["ci_wait_intent"])
                XCTAssertEqual(hook.payload["tool_call_id"] as? String, payload["tool_call_id"] as? String)
            } else { XCTAssertNil(waits.snapshot(rawSid, now: at)) }
        }
    }

    private let sid = "hermes-" + String(repeating: "a", count: 32)
    private let other = "hermes-" + String(repeating: "b", count: 32)
    private let t0 = Date(timeIntervalSince1970: 1_000)

    private func at(_ seconds: TimeInterval) -> Date { t0.addingTimeInterval(seconds) }

    func testCapturedDelegatedTurnHasOneParentBoundaryAndNoChildRow() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("bridge/src/__tests__/fixtures/hermes-live-child.json")
        let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let events = try XCTUnwrap(capture["events"] as? [[String: Any]])
        var gate = HermesObserverGate()
        var keys = Set<String>(), stops = 0, finalized = 0
        for (index, row) in events.enumerated() {
            let event = try XCTUnwrap(row["event"] as? String)
            let payload = try XCTUnwrap(row["payload"] as? [String: Any])
            guard case let .accept(boundary, key) = gate.admit(event: event, payload: payload, now: at(Double(index))) else {
                XCTFail("Rejected captured callback: \(event)")
                continue
            }
            keys.insert(key)
            let normalized = try XCTUnwrap(DaemonServer.normalizeApmeObservedHook(event: event, json: payload, sessionId: key))
            XCTAssertEqual(normalized.event, boundary)
            if let model = payload["model"] as? String, !model.isEmpty {
                XCTAssertEqual(normalized.payload["model_name"] as? String, model)
            }
            if boundary == "stop" { stops += 1 }
            if boundary == "session_end" { finalized += 1 }
        }
        XCTAssertEqual(keys.count, 1)
        XCTAssertEqual(stops, 1)
        XCTAssertEqual(finalized, 1)
        XCTAssertTrue(gate.sweepDeparted(now: at(60)) { _ in .dead }.closed.isEmpty)
    }

    func testCapturedCliAndGatewayLifecycleKeepsInterruptionsAndFinalizeBoundaries() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("bridge/src/__tests__/fixtures/hermes-live-lifecycle.json")
        let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let events = try XCTUnwrap(capture["events"] as? [[String: Any]])
        var gate = HermesObserverGate()
        var stops = 0, interrupted = 0, finalized = 0
        for (index, row) in events.enumerated() {
            let event = try XCTUnwrap(row["event"] as? String)
            let payload = try XCTUnwrap(row["payload"] as? [String: Any])
            guard case let .accept(boundary, sessionKey) = gate.admit(event: event, payload: payload, now: at(Double(index))) else {
                XCTFail("Rejected captured callback: \(event)")
                continue
            }
            let normalized = try XCTUnwrap(DaemonServer.normalizeApmeObservedHook(event: event, json: payload, sessionId: sessionKey))
            XCTAssertEqual(normalized.event, boundary)
            if boundary == "stop" {
                stops += 1
                XCTAssertEqual(normalized.payload["interrupted"] as? Bool, payload["interrupted"] as? Bool)
                if normalized.payload["interrupted"] as? Bool == true { interrupted += 1 }
            }
            if boundary == "session_end" { finalized += 1 }
        }
        XCTAssertEqual(stops, 10)
        XCTAssertEqual(interrupted, 3)
        XCTAssertEqual(finalized, 4)
        // Only the two original Gateway conversations and the second profile
        // remain after callback replay. Their host exits close them, not Stop.
        XCTAssertEqual(gate.sweepDeparted(now: at(60)) { _ in .dead }.closed.count, 3)
    }

    func testOnlyObserverIdsAndKnownBoundariesAreAdmitted() {
        var gate = HermesObserverGate()
        XCTAssertEqual(gate.admit(event: "hermes_session_start", payload: ["session_id": "not-a-hermes-id"], now: t0), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_permission_request", payload: ["session_id": sid], now: t0), .reject)
        XCTAssertEqual(gate.admit(event: "codex_session_start", payload: ["session_id": sid], now: t0), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_session_start", payload: ["session_id": sid], now: t0),
                       .accept(boundary: "session_start", sessionKey: HermesObserverGate.sessionPrefix + sid))
    }

    func testAStrayStopNeverCreatesARowButToolProgressRecovers() {
        var gate = HermesObserverGate()
        XCTAssertEqual(gate.admit(event: "hermes_stop", payload: ["session_id": sid], now: t0), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_tool_end", payload: ["session_id": sid], now: t0), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_tool_start", payload: ["session_id": sid], now: t0),
                       .accept(boundary: "tool_start", sessionKey: HermesObserverGate.sessionPrefix + sid))
        XCTAssertEqual(gate.admit(event: "hermes_stop", payload: ["session_id": sid], now: at(1)),
                       .accept(boundary: "stop", sessionKey: HermesObserverGate.sessionPrefix + sid))
    }

    func testFinalizeIsFinalUntilANewOpeningEvent() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid], now: t0)
        XCTAssertEqual(gate.admit(event: "hermes_session_end", payload: ["session_id": sid], now: at(1)),
                       .accept(boundary: "session_end", sessionKey: HermesObserverGate.sessionPrefix + sid))
        XCTAssertEqual(gate.admit(event: "hermes_stop", payload: ["session_id": sid], now: at(2)), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_tool_start", payload: ["session_id": sid], now: at(2)), .reject)
        XCTAssertEqual(gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid], now: at(3)),
                       .accept(boundary: "user_prompt_submit", sessionKey: HermesObserverGate.sessionPrefix + sid))
    }

    // `hermes -z` hard-exits without on_session_finalize (Hermes main
    // 0a374d167, 2026-10-02): the process going away is the only end.
    func testADeadProcessClosesTheConversationAndBlocksLateCallbacks() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid, "pid": 4242], now: t0)
        XCTAssertEqual(gate.sweepDeparted(now: at(5)) { $0 == 4242 ? .dead : .alive }.closed, [HermesObserverGate.sessionPrefix + sid])
        XCTAssertEqual(gate.admit(event: "hermes_stop", payload: ["session_id": sid, "pid": 4242], now: at(6)), .reject)
    }

    func testAliveUnknownAndPidlessRowsAreKept() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid, "pid": 4242], now: t0)
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": other], now: t0)
        var probed: [Int32] = []
        XCTAssertEqual(gate.sweepDeparted(now: at(5)) { probed.append($0); return .alive }.closed, [])
        XCTAssertEqual(gate.sweepDeparted(now: at(6)) { probed.append($0); return .unknown }.closed, [])
        XCTAssertEqual(probed, [4242, 4242], "a row without a pid is never probed")
    }

    func testAGatewayPidIsProbedOnceForAllItsConversations() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid, "pid": 7], now: t0)
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": other, "pid": 7], now: t0)
        var probes = 0
        let closed = gate.sweepDeparted(now: at(5)) { _ in probes += 1; return .dead }.closed
        XCTAssertEqual(Set(closed), [HermesObserverGate.sessionPrefix + sid, HermesObserverGate.sessionPrefix + other])
        XCTAssertEqual(probes, 1)
    }

    func testALiveCliConversationStaysButAGatewayOneKeepsTheTTL() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": sid, "pid": 7, "platform": "cli"], now: t0)
        _ = gate.admit(event: "hermes_user_prompt_submit", payload: ["session_id": other, "pid": 8, "platform": "telegram"], now: t0)
        _ = gate.admit(event: "hermes_stop", payload: ["session_id": sid], now: at(1))
        let sweep = gate.sweepDeparted(now: at(5)) { _ in .alive }
        XCTAssertEqual(sweep.refreshed, [HermesObserverGate.sessionPrefix + sid])
        XCTAssertEqual(sweep.closed, [])
    }

    func testMalformedPidNeverProbesAnUnrelatedProcess() {
        for invalid in [7.5, 4_294_967_303.0, -4_294_967_289.0, Double.infinity, Double.nan] {
            var gate = HermesObserverGate()
            _ = gate.admit(event: "hermes_session_start", payload: ["session_id": sid, "pid": invalid], now: t0)
            let sweep = gate.sweepDeparted(now: at(5)) { _ in
                XCTFail("Malformed PID must not reach a process probe")
                return .dead
            }
            XCTAssertEqual(sweep.closed, [])
        }
    }

    func testMalformedPidUpdateRetainsTheLastValidIdentity() {
        var gate = HermesObserverGate()
        _ = gate.admit(event: "hermes_session_start", payload: ["session_id": sid, "pid": 7], now: t0)
        _ = gate.admit(event: "hermes_tool_start", payload: ["session_id": sid, "pid": 8.5], now: at(1))
        var probed: [Int32] = []
        _ = gate.sweepDeparted(now: at(5)) { probed.append($0); return .alive }
        XCTAssertEqual(probed, [7])
    }

    func testOnlyNoSuchProcessReadsAsDead() {
        XCTAssertEqual(HermesObserverGate.probe(ProcessInfo.processInfo.processIdentifier), .alive)
        XCTAssertEqual(HermesObserverGate.probe(Int32.max), .dead)
    }

    func testHermesHooksCrossTheAgentNeutralApmeBoundary() {
        let hook = DaemonServer.normalizeApmeObservedHook(
            event: "hermes_stop",
            json: ["session_id": sid, "interrupted": true],
            sessionId: HermesObserverGate.sessionPrefix + sid
        )
        XCTAssertEqual(hook?.event, "stop")
        XCTAssertEqual(hook?.payload["agent_type"] as? String, "hermes")
        XCTAssertEqual(hook?.payload["session_id"] as? String, HermesObserverGate.sessionPrefix + sid)
    }
}
#endif
