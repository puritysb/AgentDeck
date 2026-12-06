#if os(macOS)
import XCTest
@testable import AgentDeck

final class NotchSessionTests: XCTestCase {
    @MainActor
    func testIslandSettingsMigrateAndRememberDisplay() throws {
        let suite = "island-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        func load() -> AppPreferences {
            AppPreferences(defaults: defaults, apmeKeyStorage: nil, apmeSettingsURL: nil)
        }
        XCTAssertEqual(load().islandMode, .automatic)
        defaults.set(false, forKey: "prefs.showNotchSummary")
        XCTAssertEqual(load().islandMode, .off)
        defaults.set(true, forKey: "prefs.showNotchSummary")
        let prefs = load()
        XCTAssertEqual(prefs.islandMode, .automatic)
        prefs.islandMode = .always
        prefs.islandDisplayID = "desk"
        XCTAssertEqual(load().islandMode, .always)
        XCTAssertEqual(load().islandDisplayID, "desk")
    }

    func testVirtualIslandMovesAndReturnsWithoutHidingThePhysicalNotch() throws {
        let main = IslandDisplay(id: "main", name: "Panel", frame: CGRect(x: 0, y: 0, width: 2560, height: 1440),
                                 menuBarHeight: 30, physical: nil)
        let small = IslandDisplay(id: "desk", name: "Panel", frame: CGRect(x: -960, y: -540, width: 960, height: 540),
                                  menuBarHeight: 0, physical: nil)
        let camera = try XCTUnwrap(NotchIslandGeometry(screen: main.frame, inset: 32,
            left: CGRect(x: 0, y: 1408, width: 1180, height: 32),
            right: CGRect(x: 1380, y: 1408, width: 1180, height: 32)))
        let laptop = IslandDisplay(id: "laptop", name: "Built-in", frame: main.frame,
                                   menuBarHeight: 32, physical: camera)
        func pick(_ displays: [IslandDisplay], _ mode: SessionIslandMode, _ id: String = "desk") -> NotchIslandGeometry? {
            IslandDisplay.placement(on: displays, mode: mode, preferredID: id)
        }
        XCTAssertNil(pick([], .always))
        XCTAssertNil(pick([main, small], .automatic))
        XCTAssertNil(pick([laptop], .off))
        XCTAssertEqual(pick([small, laptop], .automatic), camera)
        XCTAssertEqual(pick([small, laptop], .always, "laptop"), camera)
        XCTAssertEqual(pick([main], .always)?.cutout.midX, main.frame.midX)
        XCTAssertEqual(pick([small, main], .always, "")?.cutout.midX, small.frame.midX)
        let virtual = try XCTUnwrap(pick([main, small], .always))
        XCTAssertEqual(virtual.menuBarHeight, 24)
        for mode in [NotchMode.compact, .peek, .expanded] {
            let frame = virtual.islandFrame(for: mode, content: .largest)
            XCTAssertEqual(frame.midX, small.frame.midX)
            XCTAssertEqual(frame.maxY, small.frame.maxY)
            XCTAssertTrue(small.frame.contains(frame))
        }
    }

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

    func testIslandHangsFromTheTopEdgeAndGrowsAroundTheCamera() throws {
        let screen = CGRect(x: -1512, y: 120, width: 1512, height: 982)
        let left = CGRect(x: -1512, y: 1070, width: 650, height: 32)
        let right = CGRect(x: -660, y: 1070, width: 660, height: 32)
        let geometry = try XCTUnwrap(NotchIslandGeometry(screen: screen, inset: 32, left: left, right: right))
        XCTAssertEqual(geometry.cutout, CGRect(x: -862, y: 1070, width: 202, height: 32))

        let compact = geometry.islandFrame(for: .compact)
        XCTAssertEqual(compact.minX, left.maxX - geometry.wingWidth)
        XCTAssertEqual(compact.maxX, right.minX + geometry.wingWidth)
        XCTAssertEqual(compact.minY, left.minY, "the resting island is exactly the menu bar's height")
        XCTAssertEqual(compact.maxY, screen.maxY)

        var previous = compact
        let few = NotchContentMetrics(sessionRows: 2, quotaWindows: 2)
        for mode in [NotchMode.peek, .expanded] {
            let frame = geometry.islandFrame(for: mode, content: few)
            XCTAssertEqual(frame.maxY, screen.maxY, "\(mode) keeps its top edge")
            XCTAssertEqual(frame.midX, geometry.cutout.midX, accuracy: 0.001)
            XCTAssertGreaterThan(frame.width, previous.width)
            XCTAssertGreaterThan(frame.height, previous.height)
            XCTAssertTrue(geometry.windowFrame.contains(frame), "the fixed window holds \(mode)")
            previous = frame
        }
        XCTAssertNil(NotchIslandGeometry(screen: screen, inset: 0, left: nil, right: nil))
    }

    func testExpandedIslandOpensOnlyAsFarAsItsContent() throws {
        let screen = CGRect(x: 0, y: 0, width: 1512, height: 982)
        let geometry = try XCTUnwrap(NotchIslandGeometry(
            screen: screen, inset: 32, left: CGRect(x: 0, y: 950, width: 655, height: 32),
            right: CGRect(x: 857, y: 950, width: 655, height: 32)))
        let one = geometry.size(for: .expanded, content: NotchContentMetrics(sessionRows: 1))
        let five = geometry.size(for: .expanded, content: NotchContentMetrics(sessionRows: 5, quotaWindows: 2))
        let many = geometry.size(for: .expanded, content: NotchContentMetrics(sessionRows: 40, quotaWindows: 2))
        XCTAssertLessThan(one.height, five.height)
        XCTAssertEqual(many.height, 32 + NotchIslandGeometry.expandedBodyLimit, "long lists scroll instead")
        XCTAssertEqual(geometry.windowFrame.height, many.height + NotchIslandGeometry.shadowPadding)
    }

    func testQuotaHeadlineIsTheHighestCurrentWindowAndNeverInventsOne() {
        var state = DashboardState()
        XCTAssertTrue(NotchQuotaSummary(state: state).isEmpty, "no reading is not a zero reading")

        state.fiveHourPercent = 42
        state.sevenDayPercent = 18
        state.codexRateLimits = CodexRateLimits(
            primary: CodexRateLimitWindow(usedPercent: 94, windowMinutes: 300, resetsAt: nil, stale: true),
            secondary: CodexRateLimitWindow(usedPercent: 61, windowMinutes: 10080, resetsAt: nil, stale: nil))
        let summary = NotchQuotaSummary(state: state)
        XCTAssertEqual(summary.providers.map(\.agentType), ["claude-code", "codex-cli"])
        XCTAssertEqual(summary.providers.first?.windows.map(\.label), ["5h", "7d"])
        // The stale 94% is older than the live readings and must not outshout them.
        XCTAssertEqual(summary.headline?.usedPercent, 61)
        XCTAssertEqual(summary.headline?.provider, "codex-cli")

        state.zaiRateLimits = ZaiRateLimits(primary: ZaiWindow(usedPercent: 12, windowMinutes: 300))
        let three = NotchQuotaSummary(state: state)
        XCTAssertEqual(three.wingProviders().map(\.agentType), ["claude-code", "codex-cli"],
                       "the two-row wing keeps the most used providers, Claude above Codex")
        XCTAssertEqual(three.providers.first?.binding?.label, "5h")

        state.zaiRateLimits = nil
        state.usageStale = true
        state.codexRateLimits = nil
        let stale = NotchQuotaSummary(state: state)
        XCTAssertEqual(stale.headline?.usedPercent, 42, "a dimmed reading speaks only when nothing current exists")
        XCTAssertEqual(stale.headline?.dimmed, true)
    }

    func testAlertsAreEdgesAfterABaseline() throws {
        let start = Date()
        func roster(_ states: [String: String], at offset: TimeInterval = 0) -> NotchSessionRoster? {
            NotchSessionRoster(snapshot: AttentionSessionSnapshot(
                endpoint: "localhost:9120",
                sessions: states.sorted { $0.key < $1.key }.map {
                    SessionInfo(id: $0.key, port: 0, projectName: $0.key.uppercased(), state: $0.value)
                }, receivedAt: start.addingTimeInterval(offset)), at: start.addingTimeInterval(offset))
        }
        var tracker = NotchAlertTracker()
        XCTAssertNil(tracker.observe(roster(["a": "awaiting_permission", "b": "processing"]), at: start),
                     "a session already waiting when we connect is not news")
        XCTAssertNil(tracker.observe(roster(["a": "awaiting_permission", "b": "idle"], at: 30), at: start + 30),
                     "a turn running before the baseline has no known length")

        XCTAssertNil(tracker.observe(roster(["a": "idle", "b": "processing"], at: 31), at: start + 31))
        let ask = try XCTUnwrap(tracker.observe(roster(["a": "awaiting_option", "b": "processing"], at: 32), at: start + 32))
        XCTAssertEqual(ask.kind, .needsYou)
        XCTAssertEqual(ask.sessionID, "a")
        XCTAssertTrue(ask.stillHolds(in: roster(["a": "awaiting_option"], at: 33)))
        XCTAssertFalse(ask.stillHolds(in: roster(["a": "processing"], at: 33)), "answered elsewhere")

        XCTAssertNil(tracker.observe(roster(["a": "idle", "b": "idle"], at: 40), at: start + 40),
                     "a short turn finishes quietly")
        XCTAssertNil(tracker.observe(roster(["a": "idle", "b": "processing"], at: 41), at: start + 41))
        let done = try XCTUnwrap(tracker.observe(roster(["a": "idle", "b": "idle"], at: 70), at: start + 70))
        XCTAssertEqual(done.kind, .finished)
        XCTAssertEqual(done.title, "B")

        XCTAssertNil(tracker.observe(nil))
        XCTAssertNil(tracker.observe(roster(["a": "awaiting_permission"], at: 71), at: start + 71),
                     "a reconnect starts a new baseline")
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

    @DaemonActor
    func testSwiftOwnerResolvesLocalHookAndRetiresItOnEnd() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let prior = ProcessInfo.processInfo.environment["AGENTDECK_DATA_DIR"]
        setenv("AGENTDECK_DATA_DIR", root.path, 1)
        defer {
            if let prior { setenv("AGENTDECK_DATA_DIR", prior, 1) } else { unsetenv("AGENTDECK_DATA_DIR") }
            try? FileManager.default.removeItem(at: root)
        }
        let daemon = try await DaemonServer(port: 19798, debug: false,
            posture: DaemonPosture(loopbackOnly: true, noDeviceModules: true))
        let http = HTTPServer()
        await daemon.setupHTTPRoutes(using: http)
        let id = UUID().uuidString.lowercased()
        let terminal = "w0t0p1:" + UUID().uuidString
        for event in ["SessionStart", "SessionEnd"] {
            let request = HTTPServer.HTTPRequest(method: "POST", path: "/hooks/" + event,
                headers: ["host": "127.0.0.1:19798", "x-agentdeck-pid": String(getpid()),
                          "x-agentdeck-iterm-session": terminal],
                body: try JSONSerialization.data(withJSONObject: ["session_id": id, "cwd": root.path]),
                queryParams: [:], remoteIP: "127.0.0.1")
            let response = await http.route(request)
            XCTAssertEqual(response.status, 200)
            for _ in 0..<100 {
                if (daemon.localOriginForSession(id) != nil) == (event == "SessionStart") { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            if event == "SessionStart" {
                guard case .host(let host, _) = daemon.localOriginForSession(id) else {
                    return XCTFail("Missing local Swift origin")
                }
                XCTAssertEqual(host.identity.pid, getpid())
                XCTAssertEqual(host.iTermSessionID, terminal)
            } else {
                XCTAssertNil(daemon.localOriginForSession(id))
            }
        }
    }

    func testIslandUsesOnlyTheReadyOwnerAndDiscardsSamePortHandoffs() throws {
        func receiver(_ owner: DaemonOwnership, _ generation: UInt64, _ endpoint: String = "127.0.0.1:9120") -> IslandReceiver? {
            IslandReceiver(owner, ready: "ws://127.0.0.1:9120", generation: generation, endpoint: endpoint)
        }
        let swift = try XCTUnwrap(receiver(.selfOwned, 1))
        let node = try XCTUnwrap(receiver(.external, 2))
        XCTAssertEqual(swift.owner, .selfOwned)
        XCTAssertEqual(node.owner, .external)
        XCTAssertNotEqual(swift, node)
        XCTAssertNotEqual(node, receiver(.external, 3))
        XCTAssertNotEqual(node, receiver(.selfOwned, 2))
        XCTAssertNil(receiver(.none, 2))
        XCTAssertNil(receiver(.external, 2, "127.0.0.1:9238"))
        XCTAssertNil(IslandReceiver(.external, ready: "ws://example.org:9120", generation: 2, endpoint: "example.org:9120"))
    }

    func testExternalEvidenceMatchesTheRowAndPredatesNoProcess() throws {
        let id = "observed:claude:" + UUID().uuidString
        func response(_ time: Int64) -> IslandOriginResponse {
            IslandOriginResponse(id: id, codexThread: nil, pid: Int(getpid()), observedAt: time,
                                 iTermSessionID: nil, claudeChat: nil)
        }
        let current = response(Int64(Date().timeIntervalSince1970 * 1000))
        XCTAssertNotNil(current.checked(for: id))
        XCTAssertNil(current.checked(for: id + "x"))
        XCTAssertNil(response(1).checked(for: id))
        XCTAssertNil(response(Int64.max).checked(for: id))
    }

    @MainActor
    func testDesktopRoutesRequireTheRightRunningHostAndStrictIdentifiers() {
        let thread = UUID().uuidString
        let claude = "com.anthropic.claudefordesktop"
        let codex = "com.openai.codex"
        XCTAssertEqual(NotchSessionDestination.desktopURL(bundle: codex, thread: thread)?.absoluteString,
                       "codex://threads/" + thread)
        XCTAssertEqual(NotchSessionDestination.desktopURL(bundle: claude, chat: "local_a-1")?.absoluteString,
                       "claude://code/continue?session=local_a-1")
        XCTAssertNil(NotchSessionDestination.desktopURL(bundle: claude, thread: thread))
        XCTAssertNil(NotchSessionDestination.desktopURL(bundle: codex, thread: thread + "?prompt=test"))
        XCTAssertNil(NotchSessionDestination.desktopURL(bundle: claude, chat: "local_a&command=unsafe"))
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
