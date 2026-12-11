// HookIdleTTLTests.swift — precedence coverage for the hook-observed session
// eviction ladder (`DaemonServer.hookIdleTTL`).
//
// The ladder decides how long a quiet row may live before
// evictStaleHookSessions reaps it — and eviction is destructive: it
// force-closes any open turn with a synthetic chat_end and drops the row from
// every surface, so a session that is merely quiet reads as finished. The
// per-agent constants are self-documenting; the ORDER is what breaks silently,
// which is why the ladder is a pure function and why these tests exist.
// macOS-only (daemon path).

#if os(macOS)
import XCTest
@testable import AgentDeck

// Exercises daemon-actor types (ApmeCollector, DaemonServer statics).
@DaemonActor
final class HookIdleTTLTests: XCTestCase {

    private func entry(
        id: String = "s1",
        agentType: String?,
        state: String? = nil,
        currentTool: String? = nil
    ) -> DaemonSessionEntry {
        var e = DaemonSessionEntry(
            id: id,
            port: 9120,
            pid: 0,
            projectName: "AgentDeck",
            agentType: agentType,
            tmuxSession: nil,
            tty: nil,
            parentTty: nil,
            startedAt: nil
        )
        e.state = state
        e.currentTool = currentTool
        e.controlMode = "observed"
        return e
    }

    private func ttl(
        _ sid: String,
        _ e: DaemonSessionEntry
    ) -> TimeInterval {
        DaemonServer.hookIdleTTL(sessionId: sid, entry: e)
    }

    // MARK: - claude-code

    /// The regression this branch exists for: Claude Code emits no hook
    /// between PreToolUse and PostToolUse, so one >3 min tool call (a build, a
    /// subagent fan-out) went silent and the 180 s ghost TTL reaped the live
    /// turn mid-flight.
    func testProcessingClaudeTurnOutlivesTheGhostTTL() async {
        let t = ttl("a690b039", entry(agentType: "claude-code", state: "processing", currentTool: "Bash"))
        XCTAssertEqual(t, 30 * 60)
        XCTAssertGreaterThan(t, 180)
    }

    /// Idling between turns is not a ghost either — under the 180 s window the
    /// row vanished from the deck while the user was typing the next prompt.
    func testIdleClaudeKeepsInteractiveTTLBetweenTurns() async {
        XCTAssertEqual(ttl("s1", entry(agentType: "claude-code", state: "idle")), 30 * 60)
    }

    /// Precedence: awaiting must outrank the claude branch. A permission
    /// prompt can sit for hours; 30 min would evict it mid-decision, which is
    /// a reported bug.
    func testAwaitingClaudeOutranksInteractiveTTL() async {
        XCTAssertEqual(
            ttl("s1", entry(agentType: "claude-code", state: "awaiting_permission")),
            6 * 60 * 60
        )
    }

    // MARK: - codex

    func testCodexInteractiveThreadGetsLongTTL() async {
        XCTAssertEqual(
            ttl("codex:t1", entry(agentType: "codex-cli", state: "processing")),
            30 * 60
        )
    }

    /// The desktop app's process hosts every thread, so only its idle rows age fast.
    func testIdleDesktopThreadAgesOutQuickly() async {
        XCTAssertEqual(ttl("codex:t1", entry(agentType: "codex-app", state: "idle")), 90)
        XCTAssertEqual(ttl("codex:t1", entry(agentType: "codex-app", state: "processing")), 30 * 60)
    }

    /// An unanswered prompt outlasts every agent's silence window.
    func testAwaitingOutranksEveryAgent() async {
        for (sid, agent) in [("codex:t1", "codex-cli"), ("opencode:ses_1", "opencode"), ("hermes:h", "hermes")] {
            XCTAssertEqual(ttl(sid, entry(agentType: agent, state: "awaiting_permission")), 6 * 60 * 60)
        }
    }

    // MARK: - Process presence

    func testARunningProcessHoldsItsLatestSession() async {
        let now = Date()
        let held = DaemonServer.sessionsHeldByProcess(
            pids: ["old": 7, "new": 7, "gone": 8, "unseen": 9],
            lastHookAt: ["old": now.addingTimeInterval(-60), "new": now, "gone": now],
            hostsSession: { pid, _ in pid != 8 })
        XCTAssertEqual(held, ["new"])
    }

    func testAServerProcessHoldsNothing() async {
        XCTAssertTrue(DaemonServer.hostsOneSession(arguments: ["codex", "resume"]))
        XCTAssertFalse(DaemonServer.hostsOneSession(arguments: ["codex", "app-server"]))
        XCTAssertFalse(DaemonServer.hostsOneSession(arguments: ["opencode", "serve", "--service"]))
        XCTAssertFalse(DaemonServer.hostsOneSession(arguments: []), "unreadable is not proof")
    }

    func testCarryoverKeepsOnlyTheSameLiveProcessUnderThisDaemonsIDs() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".json")
        defer { try? FileManager.default.removeItem(at: file) }
        var listed = SessionInfo(id: "observed:claude:abc", port: 0, projectName: "P", agentType: "claude-code", state: "idle")
        listed.controlMode = "observed"
        listed.pid = Int(getpid())
        let row = try XCTUnwrap(ObservedSessionCarryover.Row(listed: listed))
        XCTAssertEqual(row.id, "abc")
        ObservedSessionCarryover.save([row], to: file)
        XCTAssertEqual(ObservedSessionCarryover.load(from: file), [row])

        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [[String: Any]])
        json[0]["processStartedAt"] = 1
        try JSONSerialization.data(withJSONObject: json).write(to: file)
        XCTAssertEqual(ObservedSessionCarryover.load(from: file), [], "a reused process number is not the session")

        func local(_ id: String, _ agent: String) -> String? {
            ObservedSessionCarryover.Row.localID(SessionInfo(id: id, port: 0, projectName: nil, agentType: agent))
        }
        XCTAssertEqual(local("observed:codex:t", "codex-cli"), "codex:t")
        XCTAssertEqual(local("observed:opencode:ses_1", "opencode"), "opencode:ses_1")
        XCTAssertNil(local("observed:opencode:123", "opencode"))
        XCTAssertNil(local("observed:codex:t", "codex-app"))
    }

    /// Codex is matched by prefix OR agentType — a row keyed without the
    /// `codex:` prefix must not fall through to the claude branch.
    func testCodexMatchedByAgentTypeWithoutPrefix() async {
        XCTAssertEqual(
            ttl("t1", entry(agentType: "codex-cli", state: "processing")),
            30 * 60
        )
    }

    // MARK: - opencode

    func testOpenCodeGetsInteractiveTTL() async {
        XCTAssertEqual(
            ttl("opencode:ses_1", entry(agentType: "opencode", state: "processing")),
            30 * 60
        )
    }

    // MARK: - default

    /// The 180 s ghost default now only catches an agent the ladder does not
    /// model yet. If a new agent starts pushing hooks, it lands here and will
    /// flap exactly as claude/codex/opencode each did — give it a branch.
    func testUnmodelledAgentKeepsGhostTTL() async {
        XCTAssertEqual(ttl("s1", entry(agentType: "some-future-agent", state: "processing")), 180)
        XCTAssertEqual(ttl("s1", entry(agentType: nil, state: "processing")), 180)
    }
}
#endif
