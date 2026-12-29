#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import AgentDeck

final class NotchSessionTests: XCTestCase {
    func testWorkSummarySeparatesRequestFromReplyAndPreservesMissingValues() async {
        let source = IslandWorkSummary(request: "  **빌드**\n- [테스트](https://example.com) 실행  ", reply: " \n")
        XCTAssertEqual(source.request, "빌드 테스트 실행")
        XCTAssertNil(source.reply)
        let unchanged = await source.refined(fits: { _ in true }) { _, _ in XCTFail("Short or missing input"); return nil }
        XCTAssertEqual(unchanged, source)
    }

    func testWorkSummaryUsesTheCorrectRoleAndFallsBackOnUnavailableModel() async {
        let source = IslandWorkSummary(request: "Please help with the next steps. Check the release.",
                                       reply: "Settings changed. Tests failed. Retry later.")
        let summary = await source.refined(fits: { $0.count <= 18 }) { _, request in request ? "Check\nthe release." : "Settings failed." }
        XCTAssertEqual(summary.request, "Check the release.")
        XCTAssertEqual(summary.reply, "Tests failed.")
        let empty = await source.refined(fits: { $0.count <= 13 }) { _, _ in " ** ** " }
        XCTAssertEqual(empty.reply, "Tests failed.")
        XCTAssertFalse(empty.request?.contains("…") ?? true)
    }

    func testWorkSummaryPreservesMultipleSentencesThatFit() async {
        let work = IslandWorkSummary(request: "노치에 요청과 응답을 표시해 주세요. 공간이 충분하면 원문을 유지하세요.",
                                     reply: "Done. The macOS and iOS builds passed. No release was published.")
        let wide = await work.refined(fits: { _ in true }) { _, _ in
            XCTFail("An already readable line should not invoke the model")
            return "Done."
        }
        XCTAssertEqual(wide, work)
        let narrow = await work.refined(fits: { $0.count <= 38 }) { _, _ in "Done." }
        XCTAssertEqual(narrow.reply, "No release was published.")
    }

    func testWorkSummaryKeepsContextAroundTheChosenSentence() async {
        let work = IslandWorkSummary(request: nil, reply: "Build passed. Tests failed. Release is blocked until the tests pass.")
        let full = await work.refined(fits: { $0.count <= 27 }) { _, _ in "Tests failed." }
        XCTAssertEqual(full.reply, "Build passed. Tests failed.")
        let partial = await work.refined(fits: { $0.count <= 40 }) { _, _ in "Tests failed." }
        XCTAssertEqual(partial.reply, "Build passed. Tests failed.")
    }

    func testWorkSummaryParaphrasesLongSingleSentenceWithoutMarkup() async {
        let work = IslandWorkSummary(request: "### 요청\n1. [노치](https://example.com)에 표시되는 작업 요약을 간결한 문장 두 줄로 정리해 주세요.",
                                     reply: "**앱**과 `데몬` 연결은 복구했지만 서명 권한이 없어 스토어에 제출하지 않았습니다.")
        let summary = await work.refined(fits: { $0.count <= 24 }) { _, request in
            request ? "**노치 요약을 두 줄로 정리해 주세요.**" : "서명 문제로 제출하지 않았습니다."
        }
        XCTAssertEqual(summary.request, "노치 요약을 두 줄로 정리해 주세요.")
        XCTAssertEqual(summary.reply, "서명 문제로 제출하지 않았습니다.")
    }

    func testWorkSummaryRemovesCodeAndRejectsUnsupportedSuccess() async {
        let work = IslandWorkSummary(request: "> **Build**\n```sh\nsecret command\n```\n- _Check_ [CI](https://example.org)",
                                     reply: "The long deployment process ran yesterday. Signing failed.")
        XCTAssertEqual(work.request, "Build Check CI")
        let summary = await work.refined(fits: { $0.count <= 22 }) { _, _ in "Deployment passed." }
        XCTAssertEqual(summary.reply, "Signing failed.")
    }

    func testGlanceFitsWholeRowsAndExpandsWithinDisplayBudget() {
        for budget: CGFloat in [373, 510, 680] {
            for more in [false, true] {
                var metrics = NotchContentMetrics(sessionRows: 50, quotaWindows: 2)
                metrics.showsRecentWork = true
                metrics.hasOlderLine = true
                metrics.fitLists(bodyLimit: budget, workCount: 90, moreSessions: false,
                                 moreWork: more, detail: false)
                XCTAssertLessThanOrEqual(metrics.expandedBodyHeight, budget)
                XCTAssertGreaterThan(metrics.sessionLimit, 0)
                XCTAssertGreaterThan(metrics.workLimit, 0)
                XCTAssertEqual(metrics.workLimit == .max, more)
                XCTAssertLessThan(metrics.sessionLimit, 50)
            }
        }
    }

    func testEmptyHistoryReleasesSpaceForSessions() {
        var metrics = NotchContentMetrics(sessionRows: 9)
        metrics.showsRecentWork = true
        metrics.fitLists(bodyLimit: 500, workCount: 0, moreSessions: true, moreWork: false, detail: false)
        XCTAssertEqual(metrics.sessionLimit, .max)
        XCTAssertLessThan(metrics.workHeight, 62)
        XCTAssertLessThanOrEqual(metrics.expandedBodyHeight, 500)
    }

    @MainActor
    func testIslandProbeRequiresDirectSuccessAtTheRequestedURL() throws {
        let url = try XCTUnwrap(URL(string: "http://127.0.0.1:18789/chat"))
        func response(_ target: URL, _ status: Int) throws -> HTTPURLResponse {
            try XCTUnwrap(HTTPURLResponse(url: target, statusCode: status, httpVersion: nil, headerFields: nil))
        }
        XCTAssertTrue(WebReachability.accepts(try response(url, 200), for: url))
        XCTAssertFalse(WebReachability.accepts(try response(url, 302), for: url))
        XCTAssertFalse(WebReachability.accepts(try response(url.appendingPathComponent("other"), 200), for: url))
    }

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
        XCTAssertEqual(prefs.islandShortcut, .off)
        prefs.islandShortcut = .commandOptionI
        XCTAssertEqual(load().islandShortcut, .commandOptionI)
        XCTAssertFalse(prefs.islandPresentationMode)
        XCTAssertFalse(prefs.islandSummaryOnly)
        prefs.islandSummaryOnly = true
        prefs.islandPresentationMode = true
        XCTAssertTrue(load().islandPresentationMode)
        XCTAssertTrue(load().islandSummaryOnly)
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

    func testAgedSnapshotFootnoteAndLayoutOnlySummary() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        var state = DashboardState()
        state.codexRateLimits = CodexRateLimits(
            primary: CodexRateLimitWindow(usedPercent: 30, windowMinutes: 300, resetsAt: nil, stale: nil),
            secondary: CodexRateLimitWindow(usedPercent: 50, windowMinutes: 10080, resetsAt: nil, stale: nil))
        // Both stamp spellings parse with the shared, prebuilt styles.
        for stamp in ["2027-01-15T05:00:00.250Z", "2027-01-15T05:00:00Z"] {
            state.codexRateLimits?.capturedAt = stamp
            let captured = try? Date(stamp, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: stamp.contains(".")))
            let at = (captured ?? now).addingTimeInterval(3 * 3600 + 120)
            let windows = NotchQuotaSummary(state: state, now: at).providers.first?.windows ?? []
            XCTAssertEqual(windows.map(\.note), ["3h ago", "3h ago"], stamp)
            XCTAssertEqual(windows.map(\.dimmed), [true, true], stamp)
        }

        // Sizing needs only which windows exist, never their age.
        let layout = NotchQuotaSummary(layoutOf: state)
        XCTAssertEqual(layout.providers.map { $0.windows.map(\.label) }, [["5h", "7d"]])
        XCTAssertEqual(layout.providers.first?.windows.map(\.note), [nil, nil])
        XCTAssertEqual(NotchContentMetrics(roster: nil, quota: layout).quotaWindows, 2)
    }

    func testResetCountdownParsesBothStampSpellings() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let fractional = "2027-01-15T10:15:00.500Z", plain = "2027-01-15T10:15:00Z"
        let at = try? XCTUnwrap(parseISO8601Stamp(plain)).addingTimeInterval(-(2 * 3600 + 15 * 60))
        XCTAssertEqual(formatResetTime(plain, now: at ?? now), "2h 15m")
        XCTAssertEqual(formatResetTime(fractional, now: at ?? now), "2h 15m")
        XCTAssertEqual(formatResetTime(plain, now: (at ?? now).addingTimeInterval(2 * 3600 + 15 * 60 + 600)), "now",
                       "a reset that just passed reads as now inside the grace window")
        XCTAssertNil(formatResetTime(plain, now: (at ?? now).addingTimeInterval(3 * 86400)), "an old reset hides")
        XCTAssertNil(formatResetTime("not a date"))
        XCTAssertNil(formatResetTime(""))
    }

    func testCompactIslandTicksSlowerThanItsFreshnessLimit() {
        XCTAssertEqual(NotchIslandView.tick(.expanded), 1, "open modes print relative times")
        XCTAssertEqual(NotchIslandView.tick(.peek), 1)
        XCTAssertLessThan(NotchIslandView.tick(.compact) * 2, AttentionSessionSnapshot.maximumAge,
                          "a stale roster still drops promptly from the compact wings")
    }

    func testWingKeepsRunningAgentsAndShowsZaiFiveHourOverMCP() {
        var state = DashboardState()
        state.fiveHourPercent = 10
        state.codexRateLimits = CodexRateLimits(
            primary: CodexRateLimitWindow(usedPercent: 30, windowMinutes: 300, resetsAt: nil, stale: nil))
        state.zaiRateLimits = ZaiRateLimits(
            primary: ZaiWindow(usedPercent: 20, windowMinutes: 300),
            secondary: ZaiWindow(usedPercent: 80, windowMinutes: 43200, quantity: "mcp"))
        let summary = NotchQuotaSummary(state: state)

        let zai = summary.providers.first { $0.agentType == "zai" }
        XCTAssertEqual(zai?.windows.map(\.label), ["5h", "MCP"], "the expanded card still lists MCP")
        XCTAssertEqual(zai?.summaryWindow?.label, "5h", "the wing speaks z.ai's 5h window, not MCP")
        XCTAssertEqual(zai?.summaryWindow?.usedPercent, 20)
        XCTAssertNotEqual(summary.headline?.label, "MCP")

        XCTAssertEqual(summary.wingProviders().map(\.agentType), ["codex-cli", "zai"],
                       "with no session, the most used providers win")
        XCTAssertEqual(summary.wingProviders(activeAgentTypes: ["claude-code"]).map(\.agentType),
                       ["claude-code", "codex-cli"], "a running Claude keeps its row beside Codex")

        state.zaiRateLimits = ZaiRateLimits(primary: ZaiWindow(usedPercent: 55, windowMinutes: 43200, quantity: "mcp"))
        XCTAssertEqual(NotchQuotaSummary(state: state).providers.last?.summaryWindow?.label, "MCP",
                       "MCP speaks only when it is z.ai's only reading")
    }

    /// The OpenClaw row as a daemon sends it: managed, never the focused PTY.
    private func openClawApproval(_ command: String = "python3 -c 'x'", live: Bool? = true) -> SessionInfo {
        var row = SessionInfo(id: "openclaw-gateway", port: 18789, projectName: "OpenClaw", state: "awaiting_permission")
        row.controlMode = "managed"
        row.question = command
        row.questionSummary = "Run inline Python code in App?"
        row.options = [PromptOption(index: 0, label: "Allow once"), PromptOption(index: 1, label: "Deny")]
        row.liveAnswerable = live
        return row
    }

    func testEveryAgentSupportsInspectionWithoutRequiringControls() throws {
        let now = Date()
        let types = ["claude-code", "codex-cli", "codex-app", "openclaw", "opencode", "hermes",
                     "antigravity", "kiro-cli", "kiro-ide", "monitor"]
        let rows = types.map { type in
            SessionInfo(id: "session-" + type, port: 0, projectName: "Shared", agentType: type,
                        state: "awaiting_option", question: "Which file?", options: [PromptOption(index: 0, label: "First")],
                        controlMode: "observed", liveAnswerable: false, controllerInput: false)
        }
        let snapshot = AttentionSessionSnapshot(endpoint: "local", sessions: rows, receivedAt: now)
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now))
        XCTAssertEqual(roster.waiting, types.count)
        XCTAssertEqual(Set(rows.map(roster.distinctTitle)).count, types.count)
        for item in try snapshot.items(waitingOnly: true, at: now) {
            XCTAssertEqual(try snapshot.resolve(item.reference, at: now), "session-" + item.agentType)
        }
        for var row in rows {
            XCTAssertNil(IslandPrompt(row, in: roster))
            var tracker = NotchAlertTracker()
            XCTAssertNil(tracker.observe(notchRoster([row], at: now), at: now))
            row.question = "Which folder?"
            let next = notchRoster([row], at: now + 1)
            let alert = try XCTUnwrap(tracker.observe(next, at: now + 1))
            XCTAssertEqual(alert.detail, row.question)
            XCTAssertNil(alert.prompt)
            XCTAssertTrue(alert.stillHolds(in: next))
            XCTAssertFalse(alert.stillHolds(in: roster))
            XCTAssertNil(tracker.observe(next, at: now + 2))
        }
    }

    func testIdenticalQuestionsAndLateReceipts() throws {
        let now = Date()
        var row = openClawApproval()
        row.promptInstanceId = "group1"
        func snapshot(_ generation: UInt64 = 1) -> AttentionSessionSnapshot {
            .init(endpoint: "local", sessions: [row], receivedAt: now, generation: generation)
        }
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot(), at: now))
        let first = try XCTUnwrap(IslandPrompt(row, in: roster))
        var locks = IslandDecisions()
        XCTAssertNotNil(locks.begin(first, index: 0, snapshot: snapshot(), decisionID: "d", now: now))
        let result = PromptDecisionResult(sessionId: row.id, promptInstanceId: "group1", decisionId: "d", status: .recorded)
        locks.receive(result, in: NotchSessionRoster(snapshot: snapshot(2), at: now))
        XCTAssertTrue(locks.message(first, at: now).contains("Waiting"))
        locks.receive(result, in: roster)
        XCTAssertTrue(locks.message(first, at: now).contains("recorded"))
        row.promptInstanceId = "group2"
        let next = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot(), at: now))
        XCTAssertNil(first.resolve(in: next))
        let second = try XCTUnwrap(IslandPrompt(row, in: next))
        XCTAssertNotNil(locks.begin(second, index: 1, snapshot: snapshot(), decisionID: "e", now: now))
        locks.receive(result, in: next)
        XCTAssertTrue(locks.message(second, at: now.addingTimeInterval(6)).contains("unconfirmed"))
    }

    func testDecisionHistoryConsumesOnceAndRejectsRebinding() {
        var history = DaemonServer.DecisionHistory()
        XCTAssertEqual(history.decide(id: "a", binding: Data([1])) { .recorded }, .recorded)
        XCTAssertEqual(history.decide(id: "a", binding: Data([1])) { XCTFail(); return .expired }, .recorded)
        XCTAssertEqual(history.decide(id: "a", binding: Data([2])) { XCTFail(); return .recorded }, .rejected)
    }

    func testIslandDecisionRechecksTheExactQuestionAndConnection() throws {
        let now = Date()
        let row = openClawApproval()
        func snapshot(_ session: SessionInfo, generation: UInt64 = 1) -> AttentionSessionSnapshot {
            AttentionSessionSnapshot(endpoint: "local", sessions: [session], receivedAt: now, generation: generation)
        }
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot(row), at: now))
        let prompt = try XCTUnwrap(IslandPrompt(row, in: roster))
        var decisions = IslandDecisions()
        var changed = row
        changed.options?.reverse()
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(changed), now: now))
        changed = row
        changed.requestId = "new"
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(changed), now: now))
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(row, generation: 2), now: now))
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(openClawApproval("new")), now: now))
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(openClawApproval(live: false)), now: now))
        XCTAssertNil(decisions.begin(prompt, index: 9, snapshot: snapshot(row), now: now))
        XCTAssertNil(decisions.begin(prompt, index: 0, snapshot: snapshot(row), now: now.addingTimeInterval(20)))
        XCTAssertEqual(decisions.begin(prompt, index: 0, snapshot: snapshot(row), now: now)?.id, row.id)
        decisions.reconcile(nil)
        XCTAssertNil(decisions.begin(prompt, index: 1, snapshot: snapshot(row), now: now.addingTimeInterval(6)))
        XCTAssertEqual(decisions.sentAt(prompt), now)
        let newRoster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot(changed), at: now))
        decisions.reconcile(newRoster)
        let newPrompt = try XCTUnwrap(IslandPrompt(changed, in: newRoster))
        XCTAssertNotNil(decisions.begin(newPrompt, index: 1, snapshot: snapshot(changed), now: now))
    }

    func testSecondRequestKeepsTheFirstTargetAndUsesOneCard() throws {
        let now = Date()
        let first = openClawApproval()
        var other = SessionInfo(id: "other", port: 0, projectName: "A", state: "awaiting_option")
        other.liveAnswerable = true
        other.question = first.question
        other.options = first.options
        let snapshot = AttentionSessionSnapshot(endpoint: "local", sessions: [first, other], receivedAt: now)
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now))
        let selected = try XCTUnwrap(IslandPrompt(first, in: roster))
        XCTAssertEqual(roster.waiting, 2)
        XCTAssertEqual(roster.rows.first?.id, other.id)
        XCTAssertEqual(NotchContentMetrics(roster: roster, quota: NotchQuotaSummary(state: DashboardState())).answerRows, 1)
        var decisions = IslandDecisions()
        XCTAssertEqual(decisions.begin(selected, index: 0, snapshot: snapshot, now: now)?.id, first.id)
        XCTAssertNotNil(decisions.begin(try XCTUnwrap(IslandPrompt(other, in: roster)), index: 0, snapshot: snapshot, now: now))
    }

    func testPromptReplacementAnnouncesOnceAndHandoffIsABaseline() throws {
        let now = Date()
        func roster(_ command: String, generation: UInt64 = 0) throws -> NotchSessionRoster {
            try XCTUnwrap(NotchSessionRoster(snapshot: AttentionSessionSnapshot(
                endpoint: "local", sessions: [openClawApproval(command)], receivedAt: now,
                generation: generation), at: now))
        }
        var tracker = NotchAlertTracker()
        XCTAssertNil(tracker.observe(try roster("first")))
        let replacement = try XCTUnwrap(tracker.observe(try roster("second")))
        XCTAssertEqual(replacement.answers, "second")
        XCTAssertNil(tracker.observe(try roster("second")))
        XCTAssertNil(tracker.observe(try roster("third", generation: 1)))
        XCTAssertFalse(replacement.stillHolds(in: try roster("second", generation: 1)))
    }

    func testKeyboardRequiresAnExplicitChoiceAndTracksTheSessionAcrossReordering() throws {
        let now = Date()
        let row = openClawApproval()
        let first = SessionInfo(id: "a", port: 0, projectName: "A", state: "awaiting_option")
        func roster(_ rows: [SessionInfo]) throws -> NotchSessionRoster {
            try XCTUnwrap(NotchSessionRoster(snapshot: AttentionSessionSnapshot(
                endpoint: "local", sessions: rows, receivedAt: now), at: now))
        }
        let original = try roster([row])
        let reordered = try roster([first, row])
        let prompt = try XCTUnwrap(IslandPrompt(row, in: original))
        let decisions = IslandDecisions()
        var cursor = IslandKeyboard()
        XCTAssertEqual(cursor.handle(.number(1), roster: original, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.space, roster: original, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.tab(backward: false), roster: original, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.space, roster: reordered, decisions: decisions), .answer(prompt, 0))
        XCTAssertEqual(cursor.handle(.space, roster: reordered, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.tab(backward: true), roster: reordered, decisions: decisions), .none)
        XCTAssertEqual(cursor.choice, 1)
        XCTAssertEqual(cursor.handle(.move(-1), roster: reordered, decisions: decisions), .none)
        XCTAssertNil(cursor.choice)
        XCTAssertEqual(cursor.reference?.sessionID, first.id)
        XCTAssertEqual(cursor.handle(.space, roster: reordered, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.number(2), roster: reordered, decisions: decisions), .none)
        XCTAssertEqual(cursor.handle(.enter, roster: reordered, decisions: decisions), .open(prompt.reference))
        XCTAssertEqual(cursor.handle(.escape, roster: nil, decisions: decisions), .dismiss)
    }

    func testKeyboardCannotAnswerAfterReplacementHandoffOrTimeout() throws {
        let now = Date()
        let row = openClawApproval()
        let snapshot = AttentionSessionSnapshot(endpoint: "local", sessions: [row], receivedAt: now)
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now))
        let prompt = try XCTUnwrap(IslandPrompt(row, in: roster))
        var decisions = IslandDecisions()
        var armed = IslandKeyboard()
        armed.select(row, in: roster)
        XCTAssertEqual(armed.handle(.tab(backward: false), roster: roster, decisions: decisions), .none)
        let replaced = AttentionSessionSnapshot(endpoint: "local", sessions: [openClawApproval("different")], receivedAt: now)
        var handoff = snapshot
        handoff.generation += 1
        for changed in [NotchSessionRoster(snapshot: replaced, at: now), NotchSessionRoster(snapshot: handoff, at: now), nil] {
            var cursor = armed
            XCTAssertEqual(cursor.handle(.space, roster: changed, decisions: decisions), .none)
            XCTAssertNil(cursor.choice)
        }
        XCTAssertNotNil(decisions.begin(prompt, index: 1, snapshot: snapshot, now: now))
        XCTAssertEqual(armed.handle(.space, roster: roster, decisions: decisions), .none)
    }

    @MainActor
    func testIslandWindowOnlyAcceptsKeysOnExplicitRequest() throws {
        let window = NotchIslandWindow(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                       backing: .buffered, defer: true)
        XCTAssertFalse(window.canBecomeMain)
        XCTAssertFalse(window.canBecomeKey)
        window.allowsKey = true
        XCTAssertTrue(window.canBecomeKey)
        window.allowsKey = false
        XCTAssertFalse(window.canBecomeKey)

        func key(_ c: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags = []) throws -> IslandKeyboard.Key? {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                timestamp: 1, windowNumber: 0, context: nil, characters: c, charactersIgnoringModifiers: c,
                isARepeat: false, keyCode: code))
            return IslandKeyboard.Key(event: event)
        }
        XCTAssertNil(try key("y", 16))
        XCTAssertNil(try key("n", 45))
        XCTAssertNil(try key(" ", 49, .command))
        XCTAssertEqual(try key(" ", 49), .space)
        XCTAssertEqual(try key("\t", 48, .shift), .tab(backward: true))
        XCTAssertEqual(try key("3", 20), .number(3))
    }

    func testManagedGatewayApprovalOffersItsOwnButtons() {
        XCTAssertEqual(AttentionAnswer.rowOptions(openClawApproval())?.map(\.label), ["Allow once", "Deny"])
        XCTAssertEqual(AttentionAnswer.quickOptions(openClawApproval()).count, 2)
        XCTAssertNil(AttentionAnswer.rowOptions(openClawApproval(live: nil)), "unknown delivery is not a button")
        XCTAssertTrue(AttentionAnswer.quickOptions(openClawApproval(live: false)).isEmpty)
        XCTAssertTrue(AttentionAnswer.isDeny(PromptOption(index: 2, label: "Deny")))
        XCTAssertFalse(AttentionAnswer.isDeny(PromptOption(index: 1, label: "Always allow")))
    }

    func testIslandMakesRoomForAnAnswerAndDropsItWhenThePromptChanges() throws {
        let now = Date()
        func roster(_ row: SessionInfo) throws -> NotchSessionRoster {
            try XCTUnwrap(NotchSessionRoster(
                snapshot: AttentionSessionSnapshot(endpoint: "e", sessions: [row], receivedAt: now), at: now))
        }
        var working = openClawApproval()
        working.state = "processing"
        var tracker = NotchAlertTracker()
        XCTAssertNil(tracker.observe(try roster(working)))
        let alert = try XCTUnwrap(tracker.observe(try roster(openClawApproval())))
        XCTAssertEqual(alert.detail, "Run inline Python code in App?")
        XCTAssertEqual(alert.answers, "python3 -c 'x'", "the press echoes the command, not the headline")
        XCTAssertTrue(alert.stillHolds(in: try roster(openClawApproval())))
        XCTAssertFalse(alert.stillHolds(in: try roster(openClawApproval("rm -rf x"))))

        let geometry = NotchIslandGeometry(virtualOn: CGRect(x: 0, y: 0, width: 1512, height: 982), menuBarHeight: 24)
        let size = geometry.size(for: .alert(alert))
        XCTAssertEqual(size.height, 24 + 64 + NotchContentMetrics.answerHeight)
        XCTAssertTrue(geometry.windowFrame.contains(geometry.islandFrame(for: .alert(alert))))
        let metrics = NotchContentMetrics(roster: try roster(openClawApproval()), quota: NotchQuotaSummary(state: DashboardState()))
        XCTAssertEqual(metrics.answerRows, 1)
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

        func turn(_ from: TimeInterval, _ to: TimeInterval, _ raw: String = "Completed · 1s") -> [String: NotchTurnEvidence] {
            notchTurns([("b", .chatStart, "go", from, nil), ("b", .chatEnd, raw, to, from)], start)
        }
        let idle = ["a": "idle", "b": "idle"]
        XCTAssertNil(tracker.observe(roster(idle, at: 40), turns: turn(33, 40), at: start + 40),
                     "a short turn finishes quietly")
        XCTAssertNil(tracker.observe(roster(["a": "idle", "b": "processing"], at: 41), at: start + 41))
        XCTAssertNil(tracker.observe(roster(idle, at: 70), at: start + 70), "a row that only went quiet did not finish")
        XCTAssertNil(tracker.observe(roster(idle, at: 71), turns: turn(41, 71, "Interrupted · 30s"), at: start + 71))
        XCTAssertNil(tracker.observe(roster(idle, at: 72), turns: turn(42, 72, "Failed · 30s"), at: start + 72))
        let failure = turn(73, 74, "Execution failed · 1s")
        XCTAssertEqual(tracker.observe(roster(idle, at: 74), turns: failure, at: start + 74)?.kind, .failed)
        XCTAssertNil(tracker.observe(roster(idle, at: 75), turns: failure, at: start + 75))
        let partial = notchTurns([("b", .chatEnd, "Execution failed · 1s", 74, 73),
                                  ("b", .chatResponse, "partial", 74, 73)], start)
        XCTAssertEqual(partial["b"]?.failed, true)
        XCTAssertEqual(partial["b"]?.finished, false)
        let done = try XCTUnwrap(tracker.observe(roster(idle, at: 110), turns: turn(80, 110), at: start + 110))
        XCTAssertEqual(done.kind, .finished)
        XCTAssertEqual(done.title, "B")
        XCTAssertNil(tracker.observe(roster(idle, at: 111), turns: turn(80, 111), at: start + 111), "one turn is news once")
        XCTAssertEqual(tracker.unseen, ["b"])

        XCTAssertNil(tracker.observe(nil))
        XCTAssertNil(tracker.observe(roster(["a": "awaiting_permission"], at: 112), at: start + 112),
                     "a reconnect starts a new baseline")
    }

    func testCiReceiptRequiresMatchingTaskAndDoesNotSurviveMissingHistory() {
        let start = TimelineEntry(ts: 100, type: .taskStart, raw: "Build", sessionId: "a", taskId: "one")
        let receipt = TimelineEntry(ts: 110, type: .scheduled, raw: "Task CI · verified · abc · run 7/1", sessionId: "a", taskId: "one")
        let next = TimelineEntry(ts: 120, type: .chatStart, raw: "New task", sessionId: "a", taskId: "two")
        let late = TimelineEntry(ts: 130, type: .scheduled, raw: receipt.raw, sessionId: "a", taskId: "one")
        XCTAssertEqual(IslandCiReceipt.current([receipt, start])["a"]?.label, "CI verified")
        XCTAssertTrue(IslandCiReceipt.current([receipt]).isEmpty)
        XCTAssertTrue(IslandCiReceipt.current([start, next, late]).isEmpty)
        XCTAssertTrue(IslandCiReceipt.current([]).isEmpty)
        XCTAssertFalse(NotchTurnEvidence.bySession([start, receipt])["a"]?.finished == true)
    }

    private func notchTurns(_ rows: [(String, TimelineEntryType, String, TimeInterval, TimeInterval?)],
                            _ start: Date) -> [String: NotchTurnEvidence] {
        func ms(_ offset: TimeInterval) -> Double { start.addingTimeInterval(offset).timeIntervalSince1970 * 1000 }
        return NotchTurnEvidence.bySession(rows.map { id, type, raw, at, from in
            TimelineEntry(ts: ms(at), type: type, raw: raw, sessionId: id,
                          startedAt: from.map(ms), endedAt: from == nil ? nil : ms(at))
        })
    }

    private func notchRoster(_ sessions: [SessionInfo], _ attention: NotchAttention = .init(),
                             endpoint: String = "127.0.0.1:9120", at date: Date) -> NotchSessionRoster? {
        NotchSessionRoster(snapshot: AttentionSessionSnapshot(endpoint: endpoint, sessions: sessions, receivedAt: date),
                           attention: attention, at: date)
    }

    func testAnUnopenedResultSurvivesTheOtherDaemonTakingOver() throws {
        let start = Date()
        func rows(_ id: String, _ state: String) -> [SessionInfo] {
            [SessionInfo(id: id, port: 0, projectName: "P", agentType: "codex-cli", state: state)]
        }
        let turns = notchTurns([("codex:t", .chatStart, "go", 1, nil), ("codex:t", .chatResponse, "ok", 60, 1)], start)
        var tracker = NotchAlertTracker()
        _ = tracker.observe(notchRoster(rows("observed:codex:t", "processing"), at: start), at: start)
        XCTAssertNotNil(tracker.observe(notchRoster(rows("observed:codex:t", "idle"), at: start + 61), turns: turns, at: start + 61))

        // The app's own daemon comes up on another port with its own id form.
        XCTAssertNil(tracker.observe(nil, at: start + 62))
        let swift = notchRoster(rows("codex:t", "idle"), NotchAttention(unseen: tracker.unseen, turns: turns),
                                endpoint: "localhost:9121", at: start + 70)
        XCTAssertNil(tracker.observe(swift, turns: turns, at: start + 70), "taking over is not news")
        XCTAssertEqual(try XCTUnwrap(swift).finished, 1)
        XCTAssertEqual(tracker.unseen, ["t"])
        tracker.markSeen("codex:t")
        XCTAssertEqual(tracker.unseen, [])

        _ = tracker.observe(notchRoster(rows("codex:t", "idle"), endpoint: "192.0.2.4:9120", at: start + 80), at: start + 80)
        XCTAssertEqual(tracker.lastActive, [:], "another machine's sessions are not these")
    }

    func testAShorterHistoryErasesNoEvidence() {
        let start = Date()
        let before = notchTurns([("a", .chatStart, "fix it", 1, nil), ("a", .chatResponse, "ok", 60, 1)], start)
        XCTAssertEqual(NotchTurnEvidence.merge(before, with: [:]), before)
        let tail = notchTurns([("observed:claude:a", .chatEnd, "Completed", 90, 70)], start)
        let merged = NotchTurnEvidence.merge(before, with: tail)["a"]
        XCTAssertEqual(merged?.lastRequest, "fix it")
        XCTAssertEqual(merged?.finished, true)
    }

    func testWorkingProgressUsesLatestTimelineEvidenceAndDoesNotLabelWaits() throws {
        let start = Date()
        let session = SessionInfo(id: "observed:codex:t", port: 0, projectName: "ViewDisk",
                                  agentType: "codex-cli", state: "processing")
        let before = notchTurns([("codex:t", .chatStart, "go", 1, nil), ("codex:t", .toolExec, "build", 70, nil)], start)
        let partial = notchTurns([("codex:t", .chatStart, "go", 1, nil), ("codex:t", .modelCall, "model", 10, nil)], start)
        let turns = NotchTurnEvidence.merge(before, with: partial)
        let roster = try XCTUnwrap(notchRoster([session], .init(turns: turns), at: start + 140))
        XCTAssertEqual(roster.lastProgress(session)?.source, "Tool activity")
        XCTAssertEqual(roster.lastProgress(session)?.age, "1m")
        var waiting = session
        waiting.state = "awaiting_permission"
        let waitingRoster = try XCTUnwrap(notchRoster([waiting], .init(turns: turns), at: start + 140))
        XCTAssertNil(waitingRoster.lastProgress(waiting))
        var ci = session
        ci.waitingOn = CiWaitStatus(kind: "ci", provider: "github", phase: "running", agentWaiting: true,
                                    evidence: "fixture", openedAt: Int(start.timeIntervalSince1970 * 1000))
        let ciRoster = try XCTUnwrap(notchRoster([ci], .init(turns: turns), at: start + 140))
        XCTAssertNil(ciRoster.lastProgress(ci))
        let disconnected = NotchSessionRoster(snapshot: nil, attention: .init(turns: turns), at: start + 140)
        XCTAssertNil(disconnected)
    }

    func testQuietNoticeRequiresContinuousObservationAndClearsWhenWorkResumes() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let row = SessionInfo(id: "observed:codex:t", port: 0, projectName: "ViewDisk",
                              agentType: "codex-cli", state: "processing")
        let turns = notchTurns([("codex:t", .chatStart, "go", 0, nil)], start)
        var notices = NotchProgressNotices()
        func observe(_ row: SessionInfo, at elapsed: TimeInterval,
                     turns: [String: NotchTurnEvidence]) -> Set<String> {
            let now = start + elapsed
            return notices.observe(snapshot: .init(endpoint: "localhost:9120", sessions: [row], receivedAt: now),
                                   turns: turns, at: now)
        }
        let threshold = Int(NotchProgressNotices.quietInterval)
        for seconds in stride(from: 0, to: threshold, by: 10) {
            XCTAssertEqual(observe(row, at: Double(seconds), turns: turns), [])
        }
        XCTAssertEqual(observe(row, at: Double(threshold), turns: turns), ["t"])
        XCTAssertEqual(observe(row, at: Double(threshold + 1), turns: turns), ["t"],
                       "repeated snapshots show one notice for the open turn")

        let progress = notchTurns([("codex:t", .chatStart, "go", 0, nil),
                                   ("codex:t", .toolExec, "read", Double(threshold + 2), nil)], start)
        XCTAssertEqual(observe(row, at: Double(threshold + 2), turns: progress), [])
        XCTAssertEqual(notices.observe(snapshot: nil, turns: progress, at: start + Double(threshold + 3)), [])
        XCTAssertEqual(observe(row, at: Double(2 * threshold), turns: progress), [],
                       "an observation gap cannot count toward a notice")
    }

    func testQuietNoticeExcludesKnownWaitsAndLongWork() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let turns = notchTurns([("codex:t", .chatStart, "go", 0, nil)], start)
        let row = SessionInfo(id: "observed:codex:t", port: 0, projectName: "ViewDisk",
                              agentType: "codex-cli", state: "processing")
        var human = row
        human.state = "awaiting_permission"
        var ci = row
        ci.waitingOn = CiWaitStatus(kind: "ci", provider: "github", phase: "running", agentWaiting: true,
                                    evidence: "fixture", openedAt: 1_800_000_000_000)
        var build = row
        build.currentTool = "Build"
        var background = row
        background.backgroundTaskCount = 1
        let threshold = Int(NotchProgressNotices.quietInterval)
        for suppressed in [human, ci, build, background] {
            var notices = NotchProgressNotices()
            for seconds in stride(from: 0, through: threshold, by: 10) {
                let now = start + Double(seconds)
                let snapshot = AttentionSessionSnapshot(endpoint: "localhost:9120", sessions: [suppressed], receivedAt: now)
                XCTAssertEqual(notices.observe(snapshot: snapshot, turns: turns, at: now), [])
            }
        }
    }

    func testRosterPutsWhatNeedsHandlingFirstAndFoldsOldIdleRows() throws {
        let now = Date()
        func row(_ id: String, _ state: String, hoursAgo: Double? = nil) -> SessionInfo {
            SessionInfo(id: id, port: 0, projectName: "P", state: state,
                        startedAt: hoursAgo.map { now.addingTimeInterval(-$0 * 3600).ISO8601Format() })
        }
        let sessions = [row("i5", "idle", hoursAgo: 50), row("i2", "idle", hoursAgo: 2), row("work", "processing"),
                        row("i1", "idle", hoursAgo: 0.5), row("i3", "idle", hoursAgo: 3), row("i4", "idle", hoursAgo: 4),
                        row("done", "idle", hoursAgo: 1), row("wait", "awaiting_permission")]
        let roster = try XCTUnwrap(notchRoster(sessions, NotchAttention(unseen: ["done"]), at: now))
        XCTAssertEqual(roster.rows.map(\.id), ["wait", "done", "work", "i1", "i2", "i3", "i4", "i5"])
        XCTAssertEqual(roster.visibleRows(showingOlder: false).map(\.id), ["wait", "done", "work", "i1", "i2", "i3"])
        XCTAssertEqual(roster.visibleRows(showingOlder: true).count, 8)
        XCTAssertEqual(roster.age(sessions[3]), "30m")
        XCTAssertEqual(roster.age(sessions[0]), "2d")
        XCTAssertNil(roster.age(sessions[2]))
        XCTAssertEqual(notchRoster(Array(sessions.prefix(4)), at: now)?.olderCount, 0, "one fold saves nothing")
    }

    func testTitlesAreTheProjectUntilTwoRowsShareIt() throws {
        let now = Date()
        var named = SessionInfo(id: "observed:claude:aaaa1111", port: 0, projectName: "P")
        named.displayName = "feat/x"
        func title(_ rows: [SessionInfo], _ attention: NotchAttention = .init()) throws -> [String] {
            let roster = try XCTUnwrap(notchRoster(rows, attention, at: now))
            return rows.map(roster.distinctTitle)
        }
        XCTAssertEqual(try title([named]), ["P"], "one daemon's extra name does not change the title")
        let other = SessionInfo(id: "bbbb2222", port: 0, projectName: "P")
        XCTAssertEqual(try title([named, other]), ["P · feat/x", "P #2222"])
        let turns = notchTurns([("bbbb2222", .chatStart, "fix it", 1, nil)], now)
        XCTAssertEqual(try title([named, other], NotchAttention(turns: turns)), ["P · feat/x", "P"])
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
            var request = HTTPServer.parseHTTPRequest(Data((
                "POST /hooks/SessionStart HTTP/1.1\r\nHost: 127.0.0.1:9120\r\n"
                + "X-AgentDeck-Pid: 123\r\nX-AgentDeck-ITerm-Session: \(id)\r\n"
                + extraHeader + "\r\n").utf8), remoteIP: ip)
            request.peerOwnedByUser = ip == "127.0.0.1"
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
            var request = HTTPServer.HTTPRequest(method: "POST", path: "/hooks/" + event,
                headers: ["host": "127.0.0.1:19798", "x-agentdeck-pid": String(getpid()),
                          "x-agentdeck-iterm-session": terminal],
                body: try JSONSerialization.data(withJSONObject: ["session_id": id, "cwd": root.path]),
                queryParams: [:], remoteIP: "127.0.0.1")
            request.peerOwnedByUser = true
            let response = await http.route(request)
            XCTAssertEqual(response.status, 200)
            for _ in 0..<100 {
                if (await daemon.localOriginForSession(id) != nil) == (event == "SessionStart") { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            if event == "SessionStart" {
                guard case .host(let host, _) = await daemon.localOriginForSession(id) else {
                    return XCTFail("Missing local Swift origin")
                }
                XCTAssertEqual(host.identity.pid, getpid())
                XCTAssertEqual(host.iTermSessionID, terminal)
            } else {
                let origin = await daemon.localOriginForSession(id)
                XCTAssertNil(origin)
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

    /// The app builds web links from daemon facts, only for the rows that have one.
    func testWebOriginIsBuiltByTheAppForGatewayAndHermesRows() throws {
        func response(_ id: String, gateway: String? = nil, key: String? = nil, hermes: Bool? = nil) -> IslandOrigin? {
            var value = IslandOriginResponse(id: id, codexThread: nil, pid: nil, observedAt: nil,
                                             iTermSessionID: nil, claudeChat: nil)
            value.openClawGateway = gateway
            value.openClawSessionKey = key
            value.hermesDashboard = hermes
            return value.checked(for: id)
        }
        guard case .web(let gateway, let probe)? = response("openclaw-gateway", gateway: "ws://127.0.0.1:18789", key: "agent:main:main") else {
            return XCTFail("Gateway row should open its Control UI")
        }
        XCTAssertEqual(gateway.absoluteString, "http://127.0.0.1:18789/chat/main")
        // A session page needs the browser's login; the Control UI root is what must answer.
        XCTAssertEqual(probe.absoluteString, "http://127.0.0.1:18789/chat")
        let hermesRow = "observed:hermes:hermes-" + String(repeating: "a", count: 32)
        guard case .web(let dashboard, let dashboardProbe)? = response(hermesRow, hermes: true) else {
            return XCTFail("Hermes messaging row should open the dashboard")
        }
        XCTAssertEqual(dashboard.absoluteString, SessionWebLinkRules.hermesDashboardSessionsURL)
        XCTAssertEqual(dashboardProbe, dashboard)
        XCTAssertNil(response("observed:claude:" + UUID().uuidString, gateway: "ws://127.0.0.1:18789"))
        XCTAssertNil(response("observed:claude:" + UUID().uuidString, hermes: true))
        XCTAssertNil(response("openclaw-gateway", gateway: "http://127.0.0.1:18789"))
        XCTAssertNil(response("openclaw-gateway", gateway: "ws://user:pw@127.0.0.1:18789"))
        // A decoded wire answer reaches the same rule.
        let wire = try JSONDecoder().decode(IslandOriginResponse.self, from: Data(
            #"{"id":"openclaw-gateway","openClawGateway":"ws://127.0.0.1:18789","openClawSessionKey":"agent:main:telegram:1"}"#.utf8))
        guard case .web(let decoded, _)? = wire.checked(for: "openclaw-gateway") else { return XCTFail("wire answer") }
        XCTAssertEqual(decoded.absoluteString, "http://127.0.0.1:18789/chat/main/telegram/1")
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
    func testPersistentITermServerRequiresVersionedExecutableInCurrentHome() {
        let home = "/Users/example"
        let server = home + "/Library/Application Support/iTerm2/iTermServer-"
        XCTAssertTrue(NotchSessionDestination.isITermServer(path: server + "3.7.10", home: home))
        XCTAssertFalse(NotchSessionDestination.isITermServer(path: server + "3.7.10", home: "/Users/other"))
        for path in ["/tmp/iTermServer-3.7.10", server + "3.7.", server + "3.7.10/other", server + "3.7.10x"] {
            XCTAssertFalse(NotchSessionDestination.isITermServer(path: path, home: home))
        }
    }

    @MainActor
    func testITermPaneFromEnvironmentSkipsArgumentsAndRequiresCompleteField() {
        let id = "w0t1p0:" + UUID().uuidString
        let key = "ITERM_SESSION_ID="
        let argv = "/bin/claude\0\0claude\0" + key + "w0t0p0:" + UUID().uuidString + "\0"
        let header = withUnsafeBytes(of: Int32(2)) { Array($0) }
        func pane(_ env: String) -> String? {
            ProcessEnumerator.iTermSessionID(in: header + (argv + env).utf8)
        }
        XCTAssertEqual(pane("TERM=xterm\0" + key + id + "\0OTHER=1\0"), id)
        XCTAssertNil(pane("OTHER=" + key + id + "\0"))
        XCTAssertNil(pane(key + id))
        XCTAssertNil(pane(key + String(repeating: "a", count: 129) + "\0"))
        XCTAssertNil(ProcessEnumerator.iTermSessionID(in: []))
        XCTAssertNil(ProcessEnumerator.iTermSessionID(in: header + [0]))
    }

    @MainActor
    func testITermRouteOnlyRevealsAnExistingSessionID() {
        let id = "w2t1p0:4873DA91-3037-486A-965E-08060CD270CE"
        XCTAssertEqual(NotchSessionDestination.iTermRevealURL(sessionID: id)?.absoluteString,
                       "iterm2:reveal?sessionid=\(id)")
        XCTAssertNil(NotchSessionDestination.iTermRevealURL(sessionID: id + "&command=anything"))
        XCTAssertNil(NotchSessionDestination.iTermRevealURL(sessionID: "w0t0p0:invalid"))
    }

    @MainActor
    func testAntigravityBrandIconRendersOfficialColorAndPreservesOverrides() throws {
        let colorView = SessionCreatureIcon(
            agentType: "antigravity",
            tint: SessionBrand.color(for: "antigravity"),
            size: 120
        ).background(Color.black)
        let renderer = ImageRenderer(content: colorView)
        renderer.scale = 1
        let bitmap = try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(renderer.nsImage?.tiffRepresentation)))

        var hasWarmCrown = false
        var hasBlueBase = false
        for y in 8..<42 {
            for x in 36..<84 {
                guard let px = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if px.redComponent > 0.78 && (px.redComponent - px.blueComponent) > 0.35 {
                    hasWarmCrown = true
                }
            }
        }
        for y in 66..<108 {
            for x in 14..<106 {
                guard let px = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if px.blueComponent > 0.75 && (px.blueComponent - px.redComponent) > 0.40 {
                    hasBlueBase = true
                }
            }
        }
        XCTAssertTrue(hasWarmCrown, "Official Antigravity mark should render its warm orange/gold crown")
        XCTAssertTrue(hasBlueBase, "Official Antigravity mark should render its vivid blue base instead of #5F6368 greyscale")

        let monoView = SessionCreatureIcon(
            agentType: "antigravity",
            tint: .white,
            size: 120,
            monochrome: true
        ).background(Color.black)
        let monoRenderer = ImageRenderer(content: monoView)
        monoRenderer.scale = 1
        let monoBitmap = try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(monoRenderer.nsImage?.tiffRepresentation)))
        var sawMonochromeInk = false
        for y in 12..<104 {
            for x in 20..<100 {
                guard let px = monoBitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if px.redComponent > 0.8 {
                    sawMonochromeInk = true
                    XCTAssertEqual(px.redComponent, px.blueComponent, accuracy: 0.03)
                }
            }
        }
        XCTAssertTrue(sawMonochromeInk)
    }

    @MainActor
    func testPeekIslandKeepsBothWingsAndTheLeadTitleVisible() throws {
        let screen = CGRect(x: 0, y: 0, width: 2560, height: 1440)
        let virtual = NotchIslandGeometry(virtualOn: screen, menuBarHeight: 24)
        let physical = try physicalIsland(on: screen, wingWidth: 40)
        let peekSize = virtual.size(for: .peek)
        XCTAssertGreaterThanOrEqual(peekSize.width, 360)
        XCTAssertLessThan(peekSize.width, virtual.size(for: .expanded, content: .largest).width)

        for geometry in [virtual, physical] {
            let bitmap = try renderIsland(geometry, mode: .peek, leadTitle: "Release review")
            let renamed = try renderIsland(geometry, mode: .peek, leadTitle: "Build notes")
            let divider = bitmap.pixelsWide / 2
            let gap = Int(geometry.cutout.width)
            let top = 4..<Int((geometry.menuBarHeight - 2) * 2)
            let left = 0..<(divider - gap)
            let right = (divider + gap)..<bitmap.pixelsWide

            XCTAssertGreaterThan(islandPixels(bitmap, x: left, y: top, where: { $0.blueComponent > 0.45 }), 20)
            assertQuotaIcons(in: bitmap, x: right, y: top)
            XCTAssertEqual(islandPixels(bitmap, x: (divider - gap)..<(divider + gap), y: top) {
                max($0.redComponent, $0.greenComponent, $0.blueComponent) >= 0.02
            }, 0, "Wing content overlapped the center gap")

            // Only the lead title changes between the two renders. Sample the
            // start of its text, before the status label or quota summary.
            let titleRows = (Int(geometry.menuBarHeight) + 8) * 2..<(bitmap.pixelsHigh - 10)
            let titleColumns = 48..<130
            let titleInk = islandPixels(bitmap, x: titleColumns, y: titleRows) { $0.redComponent > 0.5 }
            let changedTitleInk = titleRows.reduce(into: 0) { count, y in
                for x in titleColumns {
                    let original = bitmap.colorAt(x: x, y: y)?.redComponent ?? 0
                    let replacement = renamed.colorAt(x: x, y: y)?.redComponent ?? 0
                    if abs(original - replacement) > 0.2 { count += 1 }
                }
            }
            XCTAssertGreaterThan(titleInk, 20, "Lead title has no visible pixels")
            XCTAssertGreaterThan(changedTitleInk, 20, "Renaming the lead session must change its visible title")
        }
    }

    func testCompactCountsCombineAppAndTerminalAndKeepPriority() throws {
        let now = Date()
        let sessions = [
            SessionInfo(id: "1", port: 0, projectName: "P", agentType: "codex-app", state: "idle"),
            SessionInfo(id: "2", port: 0, projectName: "P", agentType: "claude-code", state: "processing"),
            SessionInfo(id: "3", port: 0, projectName: "P", agentType: "codex-cli", state: "awaiting_option"),
            SessionInfo(id: "4", port: 0, projectName: "P", agentType: "claude-code", alive: false),
        ]
        let snapshot = AttentionSessionSnapshot(endpoint: "localhost", sessions: sessions, receivedAt: now)
        let groups = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now)).agentGroups
        XCTAssertEqual(groups.map(\.label), ["Codex", "Claude"])
        XCTAssertEqual(groups.map(\.count), [2, 1])
        XCTAssertEqual(groups.first?.lead.id, "3")
    }

    @MainActor
    func testCompactPairKeepsCountsOutsideTheOverlappingMarks() throws {
        let screen = CGRect(x: 0, y: 0, width: 1512, height: 982)
        let geometry = NotchIslandGeometry(virtualOn: screen, menuBarHeight: 24)
        let rows = (0..<12).map {
            SessionInfo(id: "a\($0)", port: 0, projectName: "P", agentType: "claude-code", state: "processing")
        } + [SessionInfo(id: "b", port: 0, projectName: "P", agentType: "codex-app", state: "processing")]
        let bitmap = try renderIsland(geometry, mode: .compact, sessions: rows)
        let middle = bitmap.pixelsHigh / 2
        let marks = 16..<60
        assertQuotaIcons(in: bitmap, x: marks, y: 0..<bitmap.pixelsHigh)
        for half in [0..<middle, middle..<bitmap.pixelsHigh] {
            XCTAssertGreaterThan(islandPixels(bitmap, x: 64..<92, y: half) {
                $0.greenComponent > 0.5 && $0.blueComponent > 0.5
            }, 8, "Each working agent retains its own count")
        }
    }

    @MainActor
    func testCompactIslandFitsFourAgentsAndFullQuota() throws {
        let screen = CGRect(x: 0, y: 0, width: 2560, height: 1440)
        let geometry = try physicalIsland(on: screen, wingWidth: 76)
        let bitmap = try renderIsland(geometry, mode: .compact, sessions: [
            SessionInfo(id: "a", port: 0, projectName: "P", agentType: "claude-code", state: "processing"),
            SessionInfo(id: "b", port: 0, projectName: "P", agentType: "codex-app", state: "processing"),
            SessionInfo(id: "c", port: 0, projectName: "P", agentType: "openclaw", state: "idle"),
            SessionInfo(id: "d", port: 0, projectName: "P", agentType: "antigravity", state: "idle"),
        ], claudeUsage: 100)
        XCTAssertEqual(geometry.wingWidth, 48)
        let wing = Int(geometry.wingWidth * 2)
        let y = 0..<(bitmap.pixelsHigh / 2)
        XCTAssertGreaterThan(islandPixels(bitmap, x: (bitmap.pixelsWide - 66)..<bitmap.pixelsWide, y: y) {
            $0.redComponent > 0.7 && $0.redComponent - $0.greenComponent > 0.25
        }, 20, "The full quota percentage must stay visible beside the icon")
        XCTAssertGreaterThan(islandPixels(bitmap, x: (wing / 2)..<wing, y: y.upperBound..<bitmap.pixelsHigh) {
            $0.redComponent > 0.25 && abs($0.redComponent - $0.blueComponent) < 0.12
        }, 10, "The fourth agent should fit in the second row")
        XCTAssertGreaterThan(islandPixels(bitmap, x: 0..<wing, y: y) {
            $0.redComponent > 0.52 && $0.redComponent - $0.blueComponent > 0.20
        }, 10)
        XCTAssertGreaterThan(islandPixels(bitmap, x: 0..<wing, y: y) {
            $0.blueComponent > 0.50 && $0.blueComponent - max($0.redComponent, $0.greenComponent) > 0.20
        }, 10)
    }

    @MainActor
    func testNarrowPhysicalCompactIslandKeepsBothQuotaIconsIntact() throws {
        let screen = CGRect(x: 0, y: 0, width: 2560, height: 1440)
        let narrow = try renderIsland(physicalIsland(on: screen, wingWidth: 40), mode: .compact)
        let regular = try renderIsland(physicalIsland(on: screen, wingWidth: 76), mode: .compact)
        let narrowIcons = assertQuotaIcons(in: narrow, x: (narrow.pixelsWide - 80)..<narrow.pixelsWide,
                                          y: 0..<narrow.pixelsHigh)
        let regularIcons = assertQuotaIcons(in: regular, x: (regular.pixelsWide - 96)..<regular.pixelsWide,
                                           y: 0..<regular.pixelsHigh)
        XCTAssertGreaterThanOrEqual(narrowIcons.claude, regularIcons.claude * 9 / 10)
        XCTAssertGreaterThanOrEqual(narrowIcons.codex, regularIcons.codex * 9 / 10)
    }

    private func physicalIsland(on screen: CGRect, wingWidth: CGFloat) throws -> NotchIslandGeometry {
        let left = CGRect(x: screen.midX - 100 - wingWidth, y: screen.maxY - 32, width: wingWidth, height: 32)
        let right = CGRect(x: screen.midX + 100, y: screen.maxY - 32, width: wingWidth, height: 32)
        return try XCTUnwrap(NotchIslandGeometry(screen: screen, inset: 32, left: left, right: right))
    }

    @MainActor
    private func renderIsland(_ geometry: NotchIslandGeometry, mode: NotchMode,
                              leadTitle: String = "Release review", sessions: [SessionInfo]? = nil,
                              claudeUsage: Double = 42) throws -> NSBitmapImageRep {
        let now = Date()
        let snapshot = AttentionSessionSnapshot(endpoint: "127.0.0.1:9120", sessions: sessions ?? [
            SessionInfo(id: "ag", port: 0, projectName: leadTitle, agentType: "antigravity", state: "processing"),
            SessionInfo(id: "oc", port: 0, projectName: "OpenClaw", agentType: "openclaw", state: "idle"),
            SessionInfo(id: "cx", port: 0, projectName: "Workspace", agentType: "codex-cli", state: "idle"),
        ], receivedAt: now)
        let roster = try XCTUnwrap(NotchSessionRoster(snapshot: snapshot, at: now))

        var dash = DashboardState()
        dash.fiveHourPercent = 2
        dash.sevenDayPercent = claudeUsage
        dash.sevenDayResetsAt = ISO8601DateFormatter().string(from: now.addingTimeInterval(2 * 86400 + 11 * 3600))
        dash.codexRateLimits = CodexRateLimits(
            primary: CodexRateLimitWindow(usedPercent: 29, windowMinutes: 10080, resetsAt: nil, stale: nil),
            secondary: nil
        )
        let quota = NotchQuotaSummary(state: dash, now: now)
        let metrics = NotchContentMetrics(roster: roster, quota: quota)

        let holder = AgentStateHolder(inertHost: true)
        let daemon = DaemonService(automaticallyStart: false)
        let panel = NotchSessionPanel()

        let island = NotchIsland(
            geometry: geometry,
            mode: mode,
            content: metrics,
            hovering: true,
            roster: roster,
            quota: quota,
            stateHolder: holder,
            daemonService: daemon,
            controller: panel
        )
        .background(Color.black)

        let renderer = ImageRenderer(content: island)
        renderer.scale = 2
        return try XCTUnwrap(NSBitmapImageRep(data: XCTUnwrap(renderer.nsImage?.tiffRepresentation)))
    }

    @discardableResult
    private func assertQuotaIcons(in bitmap: NSBitmapImageRep, x: Range<Int>, y: Range<Int>,
                                  file: StaticString = #filePath, line: UInt = #line) -> (claude: Int, codex: Int) {
        let rowDivider = (y.lowerBound + y.upperBound) / 2
        let claude = islandPixels(bitmap, x: x, y: y.lowerBound..<rowDivider) {
            $0.redComponent > 0.52 && $0.redComponent - $0.blueComponent > 0.20 && $0.greenComponent < 0.52
        }
        let codex = islandPixels(bitmap, x: x, y: rowDivider..<y.upperBound) {
            $0.blueComponent > 0.50 && $0.blueComponent - max($0.redComponent, $0.greenComponent) > 0.20
        }
        XCTAssertGreaterThan(claude, 10, "Claude quota icon is missing", file: file, line: line)
        XCTAssertGreaterThan(codex, 10, "Codex quota icon is missing", file: file, line: line)
        return (claude, codex)
    }

    private func islandPixels(_ bitmap: NSBitmapImageRep, x: Range<Int>, y: Range<Int>,
                              where matches: (NSColor) -> Bool) -> Int {
        var count = 0
        for row in y {
            for column in x {
                if let color = bitmap.colorAt(x: column, y: row)?.usingColorSpace(.sRGB), matches(color) {
                    count += 1
                }
            }
        }
        return count
    }
}

@MainActor
final class NotchIslandSettingsTests: XCTestCase {
    func testSettingsPageReplacesTheRosterAtOneHeightAndIntroductionAddsItsCard() {
        var metrics = NotchContentMetrics(sessionRows: 12, quotaWindows: 2)
        let roster = metrics.expandedBodyHeight
        metrics.introduction = true
        XCTAssertEqual(metrics.expandedBodyHeight, roster + NotchContentMetrics.introductionHeight + 10)
        metrics.settingsPage = true
        XCTAssertEqual(metrics.expandedBodyHeight, NotchContentMetrics.settingsBodyHeight,
                       "The settings page does not scroll and does not grow with the roster")
        XCTAssertLessThanOrEqual(NotchContentMetrics.settingsBodyHeight, NotchIslandGeometry.expandedBodyLimit)
    }

    func testBothSettingsSurfacesOfferTheSameDisplays() {
        let displays = [IslandDisplay(id: "a", name: "Studio Display", frame: .zero, menuBarHeight: 24, physical: nil)]
        XCTAssertEqual(SessionIslandCopy.displayChoices(displays, selected: "").map(\.id), ["", "a"])
        XCTAssertEqual(SessionIslandCopy.displayChoices(displays, selected: "gone").map(\.id), ["", "a", "gone"],
                       "A disconnected choice stays visible instead of silently switching")
        XCTAssertEqual(SessionIslandCopy.displayChoices(displays, selected: "gone").last?.title,
                       SessionIslandCopy.disconnectedDisplay)
        XCTAssertEqual(SessionIslandMode.allCases.map(\.title), ["Automatic", "Always Show", "Off"])
    }

    func testSettingsPageFitsWithEveryRowAndANote() async throws {
        let suite = "NotchIslandSettings.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let prefs = AppPreferences(defaults: defaults)
        prefs.islandMode = .always
        prefs.islandShortcutUnavailable = true
        let page = NotchIslandSettingsPage(preferences: prefs, controller: NotchSessionPanel())
            .padding(.horizontal, 23)
            .padding(.top, 6)
            .padding(.bottom, 12)
            .frame(width: 540)
            .background(IslandStyle.surface)
            .environment(\.colorScheme, .dark)
        let host = NSHostingView(rootView: page)
        host.appearance = NSAppearance(named: .darkAqua)
        let height = host.fittingSize.height
        XCTAssertLessThanOrEqual(height, NotchContentMetrics.settingsBodyHeight,
                                 "Six rows and the note must fit the fixed page without scrolling")
        host.frame = NSRect(x: 0, y: 0, width: 540, height: NotchContentMetrics.settingsBodyHeight)
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let attachment = XCTAttachment(data: try XCTUnwrap(bitmap.representation(using: .png, properties: [:])),
                                       uniformTypeIdentifier: "public.png")
        attachment.name = "island-settings-page"
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
#endif
