#if os(macOS)
import XCTest
@testable import AgentDeck

final class ApmeActivityHistoryTests: XCTestCase {
    func testPeerReplyIsScopedToTheSelectedTurn() {
        let lines = [
            #"{"timestamp":"1970-01-01T00:00:02.000Z","type":"response_item","payload":{"role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"first"}]}}"#,
            #"{"timestamp":"1970-01-01T00:00:04.000Z","type":"response_item","payload":{"role":"assistant","phase":"commentary","content":[{"type":"output_text","text":"progress"}]}}"#,
            #"{"timestamp":"1970-01-01T00:00:05.000Z","type":"response_item","payload":{"role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"second"}]}}"#
        ]
        XCTAssertEqual(CodexRolloutResponseReader.finalAnswer(lines, start: 1000, end: 3000), "first")
        XCTAssertNil(CodexRolloutResponseReader.finalAnswer(lines, start: 3500, end: 4500))
        XCTAssertEqual(CodexRolloutResponseReader.finalAnswer(lines, start: 4500, end: 6000), "second")
    }

    func testRecoveryRequiresCodexActivityAcrossOwnershipChange() {
        let lines = [
            #"{"timestamp":"1970-01-01T00:00:01.000Z","type":"event_msg","payload":{"type":"task_started"}}"#,
            #"{"timestamp":"1970-01-01T00:00:02.000Z","type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"fix tests"}]}}"#,
            #"{"timestamp":"1970-01-01T00:00:04.000Z","type":"event_msg","payload":{"type":"token_count","info":{}}}"#
        ]
        XCTAssertEqual(CodexRolloutResponseReader.handoverPrompt(lines, boot: 3000)?.prompt, "fix tests")
        XCTAssertNil(CodexRolloutResponseReader.handoverPrompt(lines, boot: 5000))
        XCTAssertNil(CodexRolloutResponseReader.handoverPrompt(lines, boot: 500))
        XCTAssertNil(CodexRolloutResponseReader.handoverPrompt(Array(lines.dropFirst()), boot: 3000))
    }

    func testRoundTripUnionsWorkingIntervalsAndRetainsLatestReply() throws {
        var first = row(end: nil)
        first.request = "first"
        first.overallScore = 1
        first.evaluatedAt = 30000
        first.turnUsage = [[1000, 11000, 47106, 275]]
        first.inputTokens = 47106
        first.outputTokens = 275
        var second = row(key: "other", start: 402000, end: 403000, provenance: ["swift"])
        second.turnUsage = [[12000, 20000, 51730, 210]]
        second.inputTokens = 51730
        second.outputTokens = 210
        second.reply = "five passed"
        second.overallScore = 0.6
        let once = ApmeActivityHistory.merge(rows: [first, second])
        let rows = ApmeActivityHistory.merge(rows: once + [second, first] + once)
        XCTAssertEqual(rows.count, 1)
        let result = try XCTUnwrap(rows.first)
        XCTAssertEqual(result.inputTokens, 98836)
        XCTAssertEqual(result.outputTokens, 485)
        XCTAssertEqual(result.durationMs, 18000)
        XCTAssertEqual(result.measuredTurns, 2)
        XCTAssertEqual(result.request, "first")
        XCTAssertEqual(result.reply, "five passed")
        XCTAssertTrue(result.needsReview)
        XCTAssertTrue(result.islandEvaluation.contains("60"))
        second.overallScore = 0
        XCTAssertTrue(second.needsReview)
        XCTAssertTrue(second.islandEvaluation.contains("0"))
    }

    private func row(
        key: String = "activity:v1:a",
        agent: String = "codex-cli",
        session: String = "thread-1",
        start: Int = 1_000,
        end: Int? = 11_000,
        provenance: [String] = ["node"]
    ) -> ApmeActivityHistory.Row {
        ApmeActivityHistory.Row(
            originKey: key, agentType: agent, sessionId: session, taskIndex: 0,
            projectName: "AgentDeck", modelId: nil, task: "Fix the parser",
            startedAt: start, endedAt: end, durationMs: max(0, (end ?? start) - start),
            turnCount: 1, inputTokens: nil, outputTokens: nil, costUsd: nil,
            overallScore: nil, provenance: provenance
        )
    }

    func testRecentWorkUsesEndTimeAndCorrectedVerdict() {
        let now = MenuBarActivityGlance.windowMs * 2
        var earlier = row(start: 1, end: now)
        earlier.overallScore = 0.9
        earlier.evaluatedAt = now
        var correction = earlier
        correction.provenance = ["swift"]
        correction.evaluatedAt = now + 1
        correction.overallScore = 0.55
        correction.result = "Needs tests"
        let snapshot = ApmeActivityHistory.Snapshot(schema: ApmeActivityHistory.schema, capturedAt: now,
            rows: ApmeActivityHistory.merge(rows: [earlier, correction,
                row(key: "open", session: "b", end: nil), row(key: "expired", session: "c"),
                row(key: "future", session: "d", end: now + 10)]), agents: [])
        let recent = MenuBarActivityGlance.recentWork(from: snapshot)
        XCTAssertEqual(recent.count, 1)
        XCTAssertEqual(recent.first?.result, "Needs tests")
        XCTAssertEqual(recent.first?.needsReview, true)
    }

    func testActivityProjectionAndRetryWindow() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = ApmeStore(databaseURL: url)
        XCTAssertTrue(store.open())
        defer { store.close(); try? FileManager.default.removeItem(at: url) }
        store.insertRun(ApmeRun(id: "r", sessionId: "codex:s", agentType: "codex-cli", startedAt: 1))
        store.insertTask(ApmeTask(id: "t", runId: "r", taskIndex: 0, boundarySignal: "session_end", startedAt: 1, endedAt: 100_000))
        let now = Int(Date().timeIntervalSince1970 * 1000)
        store.updateTask(id: "t", fields: ["endedAt": now])
        for (i, start) in [1_000, 90_000].enumerated() {
            store.insertTurn(id: "u\(i)", runId: "r", turnIndex: i, prompt: "Fix the parser", startedAt: start, taskId: "t")
            store.updateTurn(id: "u\(i)", fields: ["endedAt": start + 2_000, "response": "result \(i)"])
        }
        XCTAssertNil(ApmeActivityHistory.localRows(store: store).first?.reply)
        let row = try XCTUnwrap(ApmeActivityHistory.localRows(store: store, includeReply: true).first)
        XCTAssertEqual(row.sessionId, "s")
        XCTAssertEqual(row.reply, "result 1")
        XCTAssertEqual(row.durationMs, 4_000)
        XCTAssertNil(row.inputTokens)
        XCTAssertEqual(store.nextLocalTaskRetry(now: now + 100_000), "t")
        store.noteTaskAttempt("t", status: "failed")
        XCTAssertNil(store.nextLocalTaskRetry(now: now + 100_000))
    }

    func testObservedUsageAndBlankInlineReply() {
        XCTAssertEqual(DaemonServer.inlineStopReply(["last_assistant_message": " ", "output": "fixed"]), "fixed")
        let start = #"{"timestamp":"2026-01-01T00:00:00.000Z","type":"event_msg","payload":{"type":"task_started"}}"#
        let model = #"{"timestamp":"2026-01-01T00:00:01.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":100},"last_token_usage":{"input_tokens":8,"output_tokens":2}}}}"#
        let usage = CodexRolloutResponseReader.usageFromTail([model, start, model, model], codex: true, startedAt: 0)
        XCTAssertEqual(usage?.input, 8)
        XCTAssertEqual(usage?.output, 2)
        XCTAssertNil(CodexRolloutResponseReader.usageFromTail([model], codex: true, startedAt: 0))
    }

    func testOriginKeyMatchesNodeContract() {
        XCTAssertEqual(
            ApmeActivityHistory.originKey(
                agentType: "codex-cli",
                sessionId: "codex:thread-1",
                taskIndex: 3,
                firstPrompt: "  Fix   the parser  "
            ),
            "activity:v1:da0d9af3fd0f247f1befac63"
        )
    }

    func testHandoverFragmentsMergeButDistantResumeDoesNot() {
        let near = row(key: "activity:v1:b", start: 12_000, end: 20_000, provenance: ["swift"])
        let distant = row(start: 8 * 60 * 60 * 1_000, end: nil, provenance: ["swift"])

        let merged = ApmeActivityHistory.merge(rows: [row(), near])
        XCTAssertEqual(merged.count, 1)
        XCTAssertEqual(merged[0].provenance, ["node", "swift"])
        XCTAssertEqual(merged[0].endedAt, 20_000)
        XCTAssertEqual(ApmeActivityHistory.merge(rows: [row(), distant]).count, 2)
    }
}
#endif
