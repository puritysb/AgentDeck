#if os(macOS)
import XCTest
@testable import AgentDeck

final class NotchSessionTests: XCTestCase {
    func testWaitingBeforeWorkingAndOnlyLiveRowsCount() throws {
        let now = Date()
        let snapshot = AttentionSessionSnapshot(endpoint: "localhost:9120", sessions: [
            SessionInfo(id: "idle", port: 0, projectName: "A", state: "idle"),
            SessionInfo(id: "working", port: 0, projectName: "B", state: "processing"),
            SessionInfo(id: "dead", port: 0, projectName: "C", alive: false, state: "awaiting_option"),
            SessionInfo(id: "waiting", port: 0, projectName: "D", state: "awaiting_permission"),
        ], receivedAt: now)

        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now))
        XCTAssertEqual(roster.rows.map(\.id), ["waiting", "working", "idle"])
        XCTAssertEqual(roster.waiting, 1)
        XCTAssertEqual(roster.working, 1)
        XCTAssertNil(NotchSessionRoster(snapshot: snapshot, at: now.addingTimeInterval(20)))
    }

    func testLocalProcessEvidenceIncludesPIDStartAndParent() throws {
        let process = try XCTUnwrap(ProcessEnumerator.localProcess(pid: Int(getpid())))
        XCTAssertEqual(process.identity.pid, getpid())
        XCTAssertEqual(process.parentPID, getppid())
        XCTAssertLessThanOrEqual(process.identity.startedAt, Date())
        XCTAssertNil(ProcessEnumerator.localProcess(pid: Int.max))
    }

    func testWorkspaceEvidenceOnlyComesFromALocalHook() {
        let id = "w2t1p0:4873DA91-3037-486A-965E-08060CD270CE"
        func workspace(from ip: String = "127.0.0.1", extraHeader: String = "") -> LocalWorkspaceHook? {
            let request = HTTPServer.parseHTTPRequest(Data((
                "POST /hooks/SessionStart HTTP/1.1\r\nHost: 127.0.0.1:9120\r\n"
                + "X-AgentDeck-Pid: 123\r\nX-AgentDeck-ITerm-Session: \(id)\r\n"
                + extraHeader + "\r\n").utf8), remoteIP: ip)
            return LocalWorkspaceHook(request: request, daemonPort: 9120)
        }
        XCTAssertEqual(workspace()?.pid, 123)
        XCTAssertEqual(workspace()?.iTermSessionID, id)
        XCTAssertNil(workspace(from: "192.0.2.20"))
        XCTAssertNil(workspace(extraHeader: "Origin: http://127.0.0.1:9120\r\n"))
    }

    @MainActor
    func testITermRouteOnlyRevealsAnExistingSessionID() {
        let id = "w2t1p0:4873DA91-3037-486A-965E-08060CD270CE"
        XCTAssertEqual(NotchSessionDestination.iTermRevealURL(sessionID: id)?.absoluteString,
                       "iterm2:reveal?sessionid=\(id)")
        XCTAssertNil(NotchSessionDestination.iTermRevealURL(sessionID: id + "&command=anything"))
        XCTAssertNil(NotchSessionDestination.iTermRevealURL(sessionID: "w0t0p0:invalid"))
    }
}
#endif
