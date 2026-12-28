import XCTest
@testable import AgentDeck

@MainActor
final class MonitorAttentionSelectionTests: XCTestCase {
    func testPrivateDashboardPortraitRequiresVisibleBoundedRGBA() {
        XCTAssertNil(dashboardPortrait(Data(repeating: 1, count: 1023)))
        XCTAssertNil(dashboardPortrait(Data(repeating: 0, count: 1024)))
        let portrait = dashboardPortrait(Data(repeating: 255, count: 1024))
        XCTAssertEqual(portrait?.width, 16)
        XCTAssertEqual(portrait?.height, 16)
    }

    func testInspectingSecondWaitingSessionShowsItsQuestionWithoutMovingControlFocus() throws {
        let first = waitingSession("first", question: "Approve first task?")
        let second = waitingSession("second", question: "Approve second task?")
        var state = DashboardState()
        state.siblingSessions = [first, second]
        state.focusedSessionId = first.id
        let inspection = DashboardInspection()

        inspection.select(second.id, state: state)
        let featured = try XCTUnwrap(MonitorAttentionSelection.featuredSession(
            in: state.siblingSessions,
            inspectedSessionID: inspection.sessionId,
            controlFocusedSessionID: state.focusedSessionId))

        XCTAssertEqual(featured.id, second.id)
        XCTAssertEqual(featured.question, "Approve second task?")
        XCTAssertEqual(state.focusedSessionId, first.id)
        XCTAssertNotEqual(featured.id, state.focusedSessionId,
                          "The inspected card must not qualify for another session's aggregate prompt options")

        inspection.select(nil, state: state)
        XCTAssertEqual(MonitorAttentionSelection.featuredSession(
            in: state.siblingSessions,
            inspectedSessionID: inspection.sessionId,
            controlFocusedSessionID: state.focusedSessionId)?.id, first.id)
    }

    func testInspectionOutsideAwaitingRosterPreservesControlAndSortedFallbacks() {
        let first = waitingSession("first", question: "First question")
        let focused = waitingSession("focused", question: "Focused question")
        let waiting = [first, focused]

        XCTAssertEqual(MonitorAttentionSelection.featuredSession(
            in: waiting, inspectedSessionID: "answered", controlFocusedSessionID: focused.id)?.id, focused.id)
        XCTAssertEqual(MonitorAttentionSelection.featuredSession(
            in: waiting, inspectedSessionID: "answered", controlFocusedSessionID: "working")?.id, first.id)
        XCTAssertNil(MonitorAttentionSelection.featuredSession(
            in: [], inspectedSessionID: first.id, controlFocusedSessionID: focused.id))
    }

    func testInspectionFollowsDeclaredFoldMembershipWhenRepresentativeChanges() throws {
        let hardware = waitingSession("hardware", question: "Hardware question")
        var original = waitingSession("group-first", question: "First group question")
        original.foldedSessionIds = ["group-first", "group-next"]
        var state = DashboardState()
        state.siblingSessions = [hardware, original]
        state.focusedSessionId = hardware.id
        let inspection = DashboardInspection()
        inspection.select(original.id, state: state)

        var replacement = waitingSession("group-next", question: "Next group question")
        replacement.foldedSessionIds = original.foldedSessionIds
        state.siblingSessions = [hardware, replacement]
        let featured = try XCTUnwrap(MonitorAttentionSelection.featuredSession(
            in: state.siblingSessions,
            inspectedSessionID: inspection.sessionId,
            controlFocusedSessionID: state.focusedSessionId))

        XCTAssertEqual(inspection.sessionId, original.id, "The existing local selection survives roster updates")
        XCTAssertEqual(featured.id, replacement.id)
        XCTAssertEqual(featured.question, "Next group question")
        XCTAssertEqual(state.focusedSessionId, hardware.id)
    }

    func testExactInspectionWinsOverAliasesAndControlFocusNeverFollowsAliases() {
        let fallback = waitingSession("fallback", question: "First sorted question")
        let exact = waitingSession("member", question: "Exact question")
        var folded = waitingSession("representative", question: "Folded question")
        folded.foldedSessionIds = [folded.id, exact.id]

        XCTAssertEqual(MonitorAttentionSelection.featuredSession(
            in: [fallback, folded, exact], inspectedSessionID: exact.id,
            controlFocusedSessionID: fallback.id)?.id, exact.id)
        XCTAssertEqual(MonitorAttentionSelection.featuredSession(
            in: [fallback, folded], inspectedSessionID: nil,
            controlFocusedSessionID: exact.id)?.id, fallback.id,
                       "A folded display alias cannot make another session the control-focused card")
    }

    #if os(macOS)
    func testKeyboardCannotRedirectAnInspectedWaitOrStopToOpenClaw() throws {
        var state = DashboardState()
        state.bridgeConnected = true
        state.gatewayConnected = true
        let gateway = SessionInfo(id: "openclaw-gateway", port: 18789, projectName: "Gateway",
                                  agentType: "openclaw", state: "processing")
        var observed = SessionInfo(id: "observed:hermes:1", port: 0, projectName: "Chat",
                                   agentType: "hermes", state: "processing", controlMode: "observed")
        state.siblingSessions = [gateway, observed]
        state.sessionId = gateway.id
        XCTAssertNil(MonitorShortcut.command(".", state: state, inspectedID: nil))
        state.focusedSessionId = gateway.id
        XCTAssertNil(MonitorShortcut.command(".", state: state, inspectedID: observed.id))
        XCTAssertNil(MonitorShortcut.command(".", state: state, inspectedID: "gone"))
        let stop = try XCTUnwrap(MonitorShortcut.command(".", state: state, inspectedID: gateway.id))
        let frame = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(stop)) as? [String: Any])
        XCTAssertEqual(frame["type"] as? String, "session_command")
        XCTAssertEqual(frame["sessionId"] as? String, gateway.id)
        XCTAssertEqual((frame["command"] as? [String: String])?["type"], "interrupt")
        observed.state = "awaiting_option"
        observed.liveAnswerable = false
        state.siblingSessions = [gateway, observed]
        state.state = .awaitingPermission
        state.options = [PromptOption(index: 0, label: "Yes", shortcut: "y")]
        XCTAssertNil(MonitorShortcut.command("y", state: state, inspectedID: observed.id))
        XCTAssertTrue(AttentionAnswer.responseHint(observed).contains("Hermes"))
    }

    func testKeyboardAnswersOnlyDisplayedChoicesForTheSpecificQuestion() throws {
        var state = DashboardState()
        state.bridgeConnected = true
        var row = waitingSession("openclaw-gateway", question: "Allow this task?")
        row.agentType = "openclaw"
        row.promptInstanceId = "instance"
        row.liveAnswerable = true
        state.siblingSessions = [row]
        XCTAssertNil(MonitorShortcut.command("y", state: state, inspectedID: row.id))
        row.options = [PromptOption(index: 0, label: "Yes", shortcut: "y")]
        state.siblingSessions = [row]
        for key in ["1", "y"] {
            let answer = try XCTUnwrap(MonitorShortcut.command(key, state: state, inspectedID: row.id))
            guard case let .promptDecision(session, instance, _, question, index) = answer else {
                return XCTFail("An instance-bound choice must keep its identity")
            }
            XCTAssertEqual(session, row.id)
            XCTAssertEqual(instance, "instance")
            XCTAssertEqual(question, row.question)
            XCTAssertEqual(index, 0)
        }
        XCTAssertNil(MonitorShortcut.command("n", state: state, inspectedID: row.id))
        state.siblingSessions[0].controllerInput = false
        XCTAssertNil(MonitorShortcut.command("y", state: state, inspectedID: row.id))
        state.bridgeConnected = false
        state.siblingSessions = [row]
        XCTAssertNil(MonitorShortcut.command("1", state: state, inspectedID: row.id))
    }
    #endif

    private func waitingSession(_ id: String, question: String) -> SessionInfo {
        var session = SessionInfo(id: id, port: 9120, projectName: "Same project")
        session.alive = true
        session.state = "awaiting_permission"
        session.question = question
        return session
    }
}
