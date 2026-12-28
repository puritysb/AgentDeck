import XCTest
#if os(macOS)
import Network
import SwiftUI
#endif
@testable import AgentDeck

final class ExternalTaskTests: XCTestCase {
    private let now: Int64 = 1_800_000_000_000
    private let id = "0123456789abcdef"

    @MainActor
    func testDashboardUsesTwoScalePortraitAndKeepsSmallLinksUnchanged() throws {
        let small = Data(repeating: 192, count: 1024).base64EncodedString()
        let full = Data(repeating: 128, count: 4096).base64EncodedString()
        let tile = Data(repeating: 64, count: 64).base64EncodedString()
        let row = ["id":"muse", "phase":"ready", "portrait":small, "portrait2x":full, "tile":tile]
        let item = try XCTUnwrap(DeckAssistant.fromWire([row]).first)
        XCTAssertEqual(item.wire(), row)
        XCTAssertEqual(try JSONDecoder().decode(DeckAssistant.self, from: JSONEncoder().encode(item)), item)
        XCTAssertEqual(DashboardTaskMarks.portrait(for: item)?.width, 32)
        XCTAssertEqual(item.wire(compact: true), ["id":"muse", "phase":"ready", "tile":tile])
        for detail in [nil, small, "", "https://example.org", String(full.dropLast(3)) + "B==",
                       Data(repeating: 0, count: 4096).base64EncodedString()] {
            var legacy = row
            legacy["portrait2x"] = detail
            let fallback = try XCTUnwrap(DeckAssistant.fromWire([legacy]).first)
            XCTAssertEqual(DashboardTaskMarks.portrait(for: fallback)?.width, 16)
        }
    }

    func testWorkingMarksStayInTheirSlotsAndReturnToRest() throws {
        let motions = ExternalTaskArt.motion
        XCTAssertEqual(Set(motions.keys), ["gemini", "claude-duet", "openclaw", "hermes", "muse", "pickle", "dot"])
        for (id, path) in motions {
            XCTAssertEqual(path.pose(at: -0.01), .rest, id)
            XCTAssertEqual(path.pose(at: 1), .rest, id)
            for n in 0..<256 {
                let pose = path.pose(at: Double(n) / 256)
                XCTAssertLessThan(abs(pose.x), 3.25, id)
                XCTAssertLessThan(abs(pose.y), 3.25, id)
                XCTAssertLessThan(abs(pose.tilt), 14, id)
                XCTAssertTrue((0.95...1.11).contains(pose.scale), id)
            }
        }
        let hops = try XCTUnwrap(motions["pickle"])
        XCTAssertLessThan(hops.pose(at: 0.25).y, hops.pose(at: 0.5).y)
        XCTAssertEqual(hops.pose(at: 0.375).y, 0)
        XCTAssertEqual(try XCTUnwrap(motions["gemini"]).pose(at: 0.25).scale, 1.10)
        XCTAssertEqual(try XCTUnwrap(motions["claude-duet"]).pose(at: 0.375).tilt, 13)
    }

    @MainActor
    func testSessionsReturnWhenAnAgentOnlyDashboardGetsARealRow() throws {
        var state = DashboardState()
        state.bridgeConnected = true
        state.agentType = "daemon"
        state.state = .idle
        var tablet = DevicePreviewSelection(agent: .claudeCode, state: .idle, sessionCount: 0, device: .d200hDeck)
        XCTAssertEqual(tablet.tabletSessionCount, 0)
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: state.hasAgentSummary))

        state.assistants = [try XCTUnwrap(ExternalTaskObservation(id: id, provider: "gemini",
            revision: now, state: "working", canFocus: true).display)]
        tablet.live = .from(state)
        XCTAssertNil(tablet.tabletSessionCount)
        XCTAssertFalse(state.shouldShowSessionList(besideAgents: state.hasAgentSummary))
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: false))

        state.agentType = "openclaw"
        XCTAssertFalse(state.shouldShowSessionList(besideAgents: true))
        state.siblingSessions = [SessionInfo(id: "oc", port: 1, projectName: nil, agentType: "openclaw")]
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: true))
        tablet.live = .from(state)
        XCTAssertEqual(tablet.tabletSessionCount, 1)
        state.siblingSessions += [
            SessionInfo(id: "code", port: 2, projectName: "Repo", agentType: "codex-cli"),
            SessionInfo(id: "h", port: 3, projectName: nil, agentType: "hermes"),
        ]
        tablet.sessionCount = 2
        tablet.live = .from(state)
        XCTAssertEqual(tablet.tabletSessionCount, 3)

        state.siblingSessions = [SessionInfo(id: "daemon", port: 4, projectName: nil, agentType: "daemon")]
        XCTAssertFalse(state.shouldShowSessionList(besideAgents: true))
        state.workerSessionCount = 1
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: true))
        state.workerSessionCount = nil
        state.agentType = "claude-code"
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: true))
        state.agentType = nil
        XCTAssertFalse(state.shouldShowSessionList(besideAgents: true))
        state.state = .processing
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: true))
        state.state = .disconnected
        state.sessionId = "legacy"
        XCTAssertTrue(state.shouldShowSessionList(besideAgents: true))
    }

    @MainActor
    func testPersonalAgentSummariesRequireRealSessionsAndKeepCodingToolsSeparate() throws {
        var state = DashboardState()
        state.gatewayConnected = true
        state.agentType = "openclaw"
        XCTAssertFalse(state.hasAgentSummary)
        let oc = SessionInfo(id: "oc", port: 1, projectName: nil, agentType: "openclaw", state: "processing")
        let h = SessionInfo(id: "h", port: 2, projectName: "Hermes", agentType: "hermes", state: "idle")
        state.siblingSessions = [
            SessionInfo(id: "c", port: 3, projectName: "Claude", agentType: "claude-code", state: "processing"),
            SessionInfo(id: "x", port: 4, projectName: "Codex", agentType: "codex", state: "processing"),
            SessionInfo(id: "gone", port: 5, projectName: nil, agentType: "hermes", alive: false),
        ]
        XCTAssertFalse(state.hasAgentSummary)
        state.siblingSessions += [h, oc, oc]
        let rows = PersonalAgentSummary.make(state.siblingSessions)
        XCTAssertEqual(rows.map(\.name), ["OpenClaw", "Hermes"])
        XCTAssertEqual(rows.map(\.sessionID), ["oc", "h"])
        XCTAssertEqual(rows.map(\.label), ["Working", "Idle"])
        for row in rows {
            XCTAssertNotNil(DashboardTaskMarks.sessionImage(for: row.id))
            XCTAssertNil(ExternalTaskArt.providers[row.id])
        }
        state.siblingSessions.append(SessionInfo(id: "h2", port: 6, projectName: nil, agentType: "hermes", state: "awaiting_option"))
        let summary = try XCTUnwrap(PersonalAgentSummary.make(state.siblingSessions).last)
        XCTAssertEqual(summary.name, "Hermes ×2")
        XCTAssertEqual(summary.label, "Needs you")
        XCTAssertNil(summary.sessionID)
        XCTAssertTrue(state.assistants.isEmpty)
        XCTAssertNil(state.focusedSessionId)
        let hook = try XCTUnwrap(ExternalTaskObservation(
            id: "000000000000cafe", provider: "copilot-cli", revision: now, state: "input_requested", canFocus: false).display)
        XCTAssertFalse(hook.personal)
        XCTAssertTrue(DeckAssistant(id: "muse", phase: "ready").personal)
    }

    @MainActor
    func testDuetPaperPreviewKeepsTheTwoLoops() throws {
        let duet = try XCTUnwrap(ExternalTaskObservation(id: id, provider: "claude-duet",
                                                       revision: now, state: "working", canFocus: true).display)
        let color = try XCTUnwrap(DashboardTaskMarks.portrait(for: duet))
        let paper = try XCTUnwrap(DashboardTaskMarks.portrait(for: duet, paper: true))
        XCTAssertEqual(color.width, 96)
        XCTAssertEqual(paper.width, 32)
        XCTAssertEqual(paper.height, 32)
        let context = try XCTUnwrap(CGContext(data: nil, width: 32, height: 32, bitsPerComponent: 8,
                                              bytesPerRow: 128, space: CGColorSpaceCreateDeviceRGB(),
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue |
                                                CGBitmapInfo.byteOrder32Big.rawValue))
        context.draw(paper, in: CGRect(x: 0, y: 0, width: 32, height: 32))
        let rgba = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        // Outer field, stroke, centre, stroke, gap, stroke, centre, stroke, outer field.
        let samples = [6, 8, 9, 11, 13, 15, 18, 21, 24]
        let alpha = samples.map { x in rgba[4 * (15 * 32 + x) + 3] }
        XCTAssertEqual(alpha, [255, 0, 255, 0, 255, 0, 255, 0, 255])
    }

    func testPaperAssistantMarkMatchesTheFirmwareMask() {
        var pixels = Data(repeating: 255, count: 64)
        pixels[0] = 0
        pixels[28] = 1
        let mask = PaperAssistantMark.mask(pixels.base64EncodedString())
        XCTAssertEqual(mask & 1, 0)
        XCTAssertEqual(mask >> 63, 1)
        XCTAssertEqual((mask >> 28) & 3, 1)
        XCTAssertEqual(PaperAssistantMark.mask("bad"), 0)
    }

    func testOnlyConcurrentSiblingsNeedATagAndTheNameStaysUnchanged() throws {
        func row(_ id: String, _ provider: String = "gemini") throws -> DeckAssistant {
            try XCTUnwrap(ExternalTaskObservation(id: id, provider: provider, revision: 1,
                                                  state: "working", canFocus: true).display)
        }
        let gemini = try row("000000000000a40a")
        let duet = try row("000000000000c9ca", "claude-duet")
        let other = try row("000000000000babc")
        let collision = try row("111100000000a40a")
        let all = [duet, other, gemini]
        XCTAssertEqual(all.map(\.name), ["Claude Duet", "Gemini", "Gemini"])
        XCTAssertEqual(all.map { $0.status(in: all) }, ["Working", "Working · BABC", "Working · A40A"])
        XCTAssertEqual(gemini.taskTag(in: [collision, gemini]), "A40A-1")
        XCTAssertEqual(collision.taskTag(in: [collision, gemini]), "A40A-2")
        XCTAssertEqual(gemini.status(in: [gemini, duet]), "Working")
        XCTAssertEqual(duet.status(in: [gemini, duet]), "Working")
    }

    func testOverlappingTabRepliesStayInPlaceWithoutHidingUrgentWork() throws {
        let g = try XCTUnwrap(ExternalTaskObservation(
            id: "000000000000e166", provider: "gemini", revision: now, state: "working", canFocus: true).display)
        let d = try XCTUnwrap(ExternalTaskObservation(
            id: "0000000000005496", provider: "claude-duet", revision: now, state: "watching", canFocus: true).display)
        let other = try XCTUnwrap(ExternalTaskObservation(
            id: "0000000000000001", provider: "gemini", revision: now, state: "ended", canFocus: false).display)
        let legacy = [DeckAssistant(id: "pickle", phase: "waiting"), DeckAssistant(id: "muse", phase: "ready")]
        let hook = try XCTUnwrap(ExternalTaskObservation(
            id: "000000000000cafe", provider: "copilot-cli", revision: now, state: "input_requested", canFocus: false).display)
        XCTAssertEqual(DeckAssistant.stableTabPositions([g, hook, d]), [d, hook, g])
        for apps in [[g, d], [d, g]] {
            XCTAssertEqual(DeckAssistant.stableTabPositions(legacy + apps + [other]),
                           legacy + [d, other, g])
            var input = D200HDeckInput(state: "idle", sessions: [])
            input.linkedTasks = apps
            let keys = D200HLayoutModel.buildSessionDeck(input, view: .init(), positions: ["0_0", "1_0"])
            XCTAssertEqual(keys.map(\.label), ["Claude Duet", "Gemini"])
            let one = D200HLayoutModel.buildSessionDeck(input, view: .init(), positions: ["0_0"])
            XCTAssertEqual(one.first?.label, apps.first?.name)
        }
    }

    #if os(macOS)
    func testComposeOpensOnlyTheCurrentLocalTabWithoutCarryingText() throws {
        var registry = ExternalTaskRegistry()
        let owner = UUID()
        var event: [String: Any] = ["type": "external_task_update", "version": 1, "id": id,
                                    "revision": now, "state": "watching", "provider": "gemini", "canCompose": true]
        XCTAssertTrue(registry.update(event, owner: owner, now: now))
        let item = try XCTUnwrap(registry.snapshot.first)
        XCTAssertTrue(item.offersComposer)
        XCTAssertNil(item.wire(readOnly: true)["canCompose"])
        XCTAssertEqual(item.wire()["canCompose"] as? Bool, true)
        let data = try JSONEncoder().encode(PluginCommand.focusExternalTask(id: id, revision: now, compose: true))
        var cmd = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        cmd["text"] = "private"
        let target = try XCTUnwrap(registry.target(cmd))
        XCTAssertEqual(target.owner, owner)
        XCTAssertEqual(target.frame["intent"] as? String, "compose")
        XCTAssertNil(target.frame["text"])
        cmd["intent"] = "send"
        XCTAssertNil(registry.target(cmd))
        cmd["intent"] = "compose"
        event["state"] = "working"
        event["revision"] = now + 1
        XCTAssertTrue(registry.update(event, owner: owner, now: now))
        XCTAssertNil(registry.target(cmd))
        cmd["revision"] = now + 1
        XCTAssertNil(registry.target(cmd))
        cmd.removeValue(forKey: "intent")
        XCTAssertEqual(registry.target(cmd)?.owner, owner)
        event["state"] = "ended"
        event["revision"] = now + 2
        event["canCompose"] = 1
        XCTAssertTrue(registry.update(event, owner: owner, now: now))
        XCTAssertFalse(try XCTUnwrap(registry.snapshot.first).offersComposer)
    }
    #endif

    func testDashboardRegistrationUsesThePlatformRole() throws {
        let data = try JSONEncoder().encode(PluginCommand.registerDashboard)
        let command = try JSONDecoder().decode([String: String].self, from: data)
        #if os(macOS)
        let client = "mac-dashboard"
        #else
        let client = "ios-dashboard"
        #endif
        XCTAssertEqual(command, ["type": "client_register", "clientType": client])
    }

    @MainActor
    func testReportStripStaysBetweenControlsAndOffTheCrease() throws {
        func frame(_ size: CGSize, fold: DashboardFoldFrames? = nil) -> CGRect {
            DashboardHUDLayout.assistantFrame(size: size, fold: fold, height: 98,
                                               sessions: true, system: true, hiddenHUD: false)
        }
        let size = CGSize(width: 920, height: 620)
        let row = frame(size)
        XCTAssertGreaterThan(row.minX, DashboardHUDLayout.sessionPanelWidth(availableWidth: size.width))
        XCTAssertLessThan(row.maxX, size.width - DashboardHUDLayout.rightRailWidth(availableWidth: size.width))
        #if os(iOS)
        let phone = frame(CGSize(width: 390, height: 844))
        XCTAssertEqual(phone.minY, 0)
        XCTAssertGreaterThan(phone.width, 350)
        #endif
        let left = CGRect(x: 0, y: 0, width: 450, height: 620)
        let right = CGRect(x: 470, y: 0, width: 450, height: 620)
        let book = try XCTUnwrap(DashboardFoldLayout.frames(
            posture: .sideBySide(leading: left, trailing: right), bounds: size, sandFraction: 0.35,
            attentionHeight: 98, showsSessions: true, showsSystem: true))
        let leading = frame(size, fold: book)
        XCTAssertTrue(left.contains(leading))
        let roster = try XCTUnwrap(book.sessions)
        XCTAssertFalse(leading.intersects(roster))
        let upper = CGRect(x: 0, y: 0, width: 920, height: 300)
        let lower = CGRect(x: 0, y: 320, width: 920, height: 300)
        let desk = try XCTUnwrap(DashboardFoldLayout.frames(
            posture: .stacked(upper: upper, lower: lower), bounds: size, sandFraction: 0.35,
            attentionHeight: 0, showsSessions: true, showsSystem: true))
        XCTAssertTrue(upper.contains(frame(size, fold: desk)))
    }

    func testMixedTasksStaySeparateAndRejectAmbiguousActions() throws {
        let tab = ExternalTaskObservation(id: id, provider: "claude-duet", revision: now, state: "watching", canFocus: true)
        let hook = ExternalTaskObservation(id: "2222222222222222", provider: "copilot-cli", revision: now, state: "ended", canFocus: false)
        let legacy = [["id": "muse", "phase": "ready"], ["id": "pickle", "phase": "waiting"]]
        func event(_ rows: [Any], version: Int = 1) throws -> SessionsListEvent {
            let value: [String: Any] = ["type": "sessions_list", "sessions": [], "assistants": legacy,
                "externalTasks": ["version": version, "items": rows] as [String: Any]]
            return try JSONDecoder().decode(SessionsListEvent.self, from: JSONSerialization.data(withJSONObject: value))
        }
        let tasks = try event([tab.wire(),hook.wire()])
        XCTAssertEqual(tasks.assistants.count, 2)
        XCTAssertTrue(tasks.sessions.isEmpty)
        XCTAssertEqual(tasks.displayAssistants.map(\.label), ["Ready", "Awaiting reply", "Tab linked", "Turn ended"])
        XCTAssertEqual(tasks.displayAssistants[2].name, "Claude Duet")
        XCTAssertEqual(tasks.displayAssistants[2].portrait?.count, 1368)
        XCTAssertEqual(tasks.displayAssistants[3].tile?.count, 88)
        XCTAssertEqual(try event([tab.wire(),tab.wire()]).displayAssistants.count, 2)
        XCTAssertEqual(try event([tab.wire()], version: 2).displayAssistants.count, 2)
        XCTAssertEqual(try event([["broken": true]]).displayAssistants.count, 2)
        var invalid = tab.wire()
        invalid["canFocus"] = "true"
        let mixed: [Any] = [NSNull(), tab.wire(), invalid, hook.wire()]
        XCTAssertEqual(try event(mixed).displayAssistants.map(\.id), ["muse", "pickle", tab.id, hook.id])
        let snapshot: [String: Any] = ["version": 1, "items": mixed]
        XCTAssertEqual(ExternalTaskSnapshot.fromWire(snapshot), [tab, hook])
        let overflow = Array<Any>(repeating: NSNull(), count: 8) + [tab.wire()]
        XCTAssertEqual(try event(overflow).displayAssistants.count, 2)
        var requested = hook
        requested.state = "input_requested"
        XCTAssertEqual(requested.display?.label, "Input request")
        var unsupported = tab
        unsupported.state = "input_requested"
        XCTAssertNil(unsupported.display)
        var hostile = hook.wire()
        hostile["canFocus"] = true
        XCTAssertEqual(try event([hostile]).displayAssistants.count, 2)
        let data = try JSONEncoder().encode(PluginCommand.focusExternalTask(id: id, revision: now))
        let frame = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(frame["type"] as? String, "external_task_focus")
        XCTAssertEqual(Set(frame.keys), ["type", "id", "revision", "version"])
    }

    func testCompactPreviewPreservesWaitingReceiptAndFailureOverIdleAndRepeatedTabs() throws {
        let tabs = try ["watching", "working"].enumerated().map { index, state in
            try XCTUnwrap(ExternalTaskObservation(id: String(repeating: String(index), count: 16),
                provider: "gemini", revision: now, state: state, canFocus: false).display)
        }
        let grouped = CompactAssistantPreview(tabs)
        XCTAssertEqual(grouped.rows.map(\.phase), ["working"])
        XCTAssertEqual(grouped.hidden, 1)
        let hook = try XCTUnwrap(ExternalTaskObservation(id:id,provider:"copilot-cli",revision:now,
            state:"failed",canFocus:false).display)
        let display = CompactAssistantPreview([DeckAssistant(id: "muse", phase: "ready"),
            DeckAssistant(id: "pickle", phase: "waiting")] + tabs + [hook])
        XCTAssertEqual(display.rows.map(CompactAssistantPreview.name), ["Copilot CLI", "Pickle"])
        XCTAssertEqual(display.hidden, 3)
    }

    @MainActor
    func testDevicePreviewsKeepBothTabSlotsWhileRepliesOverlap() throws {
        let frames = [
            ("watching", "watching", true), ("working", "watching", false),
            ("working", "working", true), ("working", "ended", false), ("ended", "ended", false),
        ]
        for (duet, gemini, newestGemini) in frames {
            func item(_ provider: String, _ state: String) throws -> DeckAssistant {
                try XCTUnwrap(ExternalTaskObservation(id: provider == "gemini" ? id : "0000000000000004",
                    provider: provider, revision: now, state: state, canFocus: false).display)
            }
            let d = try item("claude-duet", duet)
            let g = try item("gemini", gemini)
            var source = DashboardState()
            source.bridgeConnected = true
            source.assistants = newestGemini ? [g, d] : [d, g]
            var selection = DevicePreviewSelection(agent: .claudeCode, state: .idle, sessionCount: 0, device: .d200hDeck)
            selection.live = LivePreviewData.from(source)
            XCTAssertEqual(selection.boardReports.rows.map(\.id), [d.id, g.id])
            XCTAssertEqual(selection.boardReports.rows.map(\.phase), [duet, gemini])
            XCTAssertEqual(selection.liveServiceNames, ["Claude Duet", "Gemini"])
            XCTAssertNil(selection.tabletSessionCount)
            let matrix = UlanziMatrixPreview.visibleReports(source.assistants, beside: [])
            XCTAssertEqual(matrix.map(\.id), [d.id, g.id])
        }
        let idle = try XCTUnwrap(ExternalTaskObservation(id: id, provider: "claude-duet", revision: now,
            state: "watching", canFocus: false).display)
        let active = try XCTUnwrap(ExternalTaskObservation(id: "0123456789abcdee", provider: "gemini",
            revision: now, state: "working", canFocus: false).display)
        for order in [[active, idle], [idle, active]] {
            XCTAssertEqual(CompactAssistantPreview(order, limit: 1).rows.map(\.id), [active.id])
            XCTAssertEqual(CompactAssistantPreview(order, limit: 0).hidden, 2)
        }
    }

    #if os(macOS)
    @MainActor
    func testKeyPreviewShowsLastLetterOfTheWriteHint() throws {
        // A trailing ellipsis would give both labels the same pixels. The
        // accented glyph has the same advance, so no font metrics are pinned.
        for size: CGFloat in [58, 72, 116, 144] {
            func render(_ detail: String) throws -> Data {
                let face = AgentKeyFace(provider: "claude-duet", status: "Tab linked", detail: detail,
                                        tint: .white, size: size)
                let renderer = ImageRenderer(content: face)
                renderer.scale = 3
                let image = try XCTUnwrap(renderer.cgImage)
                return try XCTUnwrap(image.dataProvider?.data) as Data
            }
            let full = try render("OPEN · HOLD TO WRITE")
            XCTAssertNotEqual(full, try render("OPEN · HOLD TO WRITÉ"), "Truncated at \(size) pt")
        }
    }
    #endif

    @MainActor
    func testTC001CaptionFollowsOnlyVisibleReports() throws {
        let services = try ["claude-duet", "gemini"].enumerated().map { index, provider in
            try XCTUnwrap(ExternalTaskObservation(id: String(repeating: String(index), count: 16),
                provider: provider, revision: now, state: "working", canFocus: false).display)
        }
        func labels(_ agents: [PixooPreviewAgent]) -> [String] {
            let residents = agents.enumerated().map { i, agent in
                PreviewDisplaySession(id: "slot-\(i)", agent: agent, projectName: "Test", state: .idle)
            }
            return UlanziMatrixPreview.visibleReports(services, beside: residents).map(\.name)
        }
        XCTAssertEqual(labels([]), ["Claude Duet", "Gemini"])
        XCTAssertEqual(labels([.openclaw, .openclaw, .hermes]), ["Claude Duet", "Gemini"])
        XCTAssertEqual(labels([.openclaw, .hermes, .claudeCode]), ["Claude Duet"])
        XCTAssertEqual(labels([.openclaw, .hermes, .claudeCode, .claudeCode]), [])
        XCTAssertEqual(labels(Array(repeating: .claudeCode, count: 6)), [])
    }

    @MainActor
    func testOnlyBundledImagesCanUseTheLargeTaskMark() throws {
        for id in ["gemini", "claude-duet", "copilot-cli"] {
            let image = try XCTUnwrap(DashboardTaskMarks.image(for: id))
            XCTAssertEqual(image.width, 96)
            XCTAssertEqual(image.height, 96)
        }
        XCTAssertNil(DashboardTaskMarks.image(for: "other"))
    }

    @MainActor
    func testLiveKeyPreviewDistinguishesTaskOnlyFromOfflineAndKeepsNext() throws {
        let task = ExternalTaskObservation(id: id, provider: "gemini", revision: now, state: "working", canFocus: true)
        var source = DashboardState()
        source.bridgeConnected = true
        source.assistants = [try XCTUnwrap(task.display)]
        var selection = DevicePreviewSelection(agent: .claudeCode, state: .idle, sessionCount: 0, device: .d200hDeck)
        selection.live = LivePreviewData.from(source)
        XCTAssertEqual(selection.boardReports.rows.first?.name, "Gemini")
        var input = try XCTUnwrap(liveD200HInput(for: selection))
        source.bridgeConnected = false
        selection.live = LivePreviewData.from(source)
        XCTAssertTrue(selection.boardReports.rows.isEmpty)
        XCTAssertTrue(try XCTUnwrap(liveD200HInput(for: selection)).linkedTasks.isEmpty)
        input.state = "disconnected" // No focused coding session.
        func layout(_ positions: [String]) -> [D200HKeySlot] {
            D200HLayoutModel.buildSessionDeck(input, view: .init(), positions: positions)
        }
        let only = try XCTUnwrap(layout(["0_0"]).first)
        XCTAssertEqual(only.label, "Gemini")
        XCTAssertEqual(only.action, .none)
        input.sessions = ["a", "b", "c"].map {
            D200HSession(id: $0, agentType: "hermes", state: "idle", projectName: $0)
        }
        let compact = layout(["0_0","1_0"])
        XCTAssertEqual(compact.last?.kind, .nextPage)
        XCTAssertFalse(compact.contains { $0.label == only.label })
        let large = layout(["0_0","1_0","2_0"])
        XCTAssertEqual(large.first?.label, only.label)
        XCTAssertEqual(large.last?.kind, .nextPage)
        input.sessions = []
        input.linkedTasks = []
        XCTAssertEqual(layout(["0_0"]).first?.action, .launch)
    }

    func testMatrixPreviewUsesNativePagesAndYieldsToSessions() throws {
        let rows = [
            ExternalTaskObservation(id: id, provider: "gemini", revision: now, state: "working", canFocus: true),
            ExternalTaskObservation(id: "2222222222222222", provider: "claude-duet", revision: now, state: "ended", canFocus: true),
            ExternalTaskObservation(id: "3333333333333333", provider: "copilot-cli", revision: now, state: "input_requested", canFocus: false),
        ]
        var state = DashboardState()
        state.bridgeConnected = true
        state.state = .idle
        state.assistants = rows.compactMap(\.display)
        let tabs = ["version": 1, "items": rows.map { $0.wire() }] as [String: Any]
        var reference = MatrixExpression()
        reference.ingest(["type": "sessions_list", "sessions": [], "externalTasks": tabs], now: 0)
        func preview(_ side: Int, _ ms: Double) -> Data {
            let config = PixooPreviewConfig(agent: .claudeCode, state: .idle, sessionCount: 0, liveState: state)
            return PixooPreview.matrixRGB(config, size: side, now: ms)
        }
        for time in [0.0, 3999, 4000, 8000] {
            XCTAssertEqual(preview(11, time), reference.render(size: 11, now: time))
            XCTAssertEqual(preview(32, time), MatrixExpression.panel32(reference.render(size: 32, now: time)))
        }
        XCTAssertNotEqual(preview(11, 0), preview(11, 4000))
        XCTAssertNotEqual(preview(32, 0), preview(32, 4000))
        state.siblingSessions = [SessionInfo(id: "local", port: 9120, projectName: nil,
            agentType: "claude-code", alive: true, state: "awaiting_permission")]
        let permitted = [preview(11, 0), preview(32, 0)]
        state.assistants = []
        XCTAssertEqual(permitted, [preview(11, 0), preview(32, 0)])
    }

    #if os(macOS)
    private func update(_ provider: String, _ state: String, delta: Int64 = 0) -> [String: Any] {
        ["type": "external_task_update", "version": 1, "id": id, "provider": provider,
         "state": state, "revision": now + delta, "url": "private", "text": "private"]
    }

    func testFirstBurstAndLateJoinersNeverInheritPrivateRoster() {
        func peer(local: Bool = true) -> WebSocketConnection {
            WebSocketConnection(connection: NWConnection(host: "127.0.0.1", port: 9, using: .tcp),
                                isLocalOwner: local)
        }
        let desktop = peer(), mobile = peer(), remote = peer(local: false), pending = peer()
        let full = Data([1]), readOnly = Data([2]), hidden = Data([3])
        var readers = Set<UUID>()
        func frame(_ socket: WebSocketConnection) -> Data {
            socket.dashboardFrame(full, taskReaders: readers, publicData: hidden, remoteData: readOnly)
        }
        XCTAssertEqual(frame(desktop), hidden)
        XCTAssertEqual(frame(mobile), hidden)
        XCTAssertFalse(pending.noteTaskClientType(nil))
        XCTAssertFalse(pending.noteTaskClientType("unknown"))
        for (client, role) in [(desktop, "mac-dashboard"), (mobile, "ios-dashboard"), (remote, "mac-dashboard")] {
            if client.noteTaskClientType(role) { readers.insert(client.id) }
        }
        XCTAssertEqual(frame(pending), hidden)
        XCTAssertEqual(frame(peer()), hidden)
        XCTAssertEqual(frame(desktop), full)
        XCTAssertEqual(frame(mobile), readOnly)
        XCTAssertEqual(frame(remote), readOnly)
        // Also test an in-flight broadcast to a newly restricted socket.
        desktop.markTaskRelay()
        XCTAssertEqual(frame(desktop), hidden)
        XCTAssertFalse(desktop.noteTaskClientType("streamdeck-plugin"))
        desktop.markTaskDisplay()
        XCTAssertFalse(desktop.noteTaskClientType("ios-dashboard"))
        XCTAssertFalse(desktop.localIntegrationClient)
        readers.remove(desktop.id)
        XCTAssertEqual(frame(desktop), hidden)
    }

    func testDisplayRoleRemainsReadOnlyAfterLateIdentification() {
        let socket = WebSocketConnection(connection: NWConnection(host: "127.0.0.1", port: 9, using: .tcp),
                                         isLocalOwner: true)
        XCTAssertTrue(socket.localIntegrationClient)
        socket.markEsp32()
        socket.markEsp32()
        XCTAssertTrue(socket.isEsp32)
        XCTAssertFalse(socket.localIntegrationClient)
        let tagged = WebSocketConnection(connection: NWConnection(host: "127.0.0.1", port: 9, using: .tcp),
                                         isEsp32: true, isLocalOwner: true)
        XCTAssertFalse(tagged.localIntegrationClient)
        for role in ["ios-dashboard", "android-dashboard", "eink-device", "tui"] {
            let display = WebSocketConnection(connection: NWConnection(host: "127.0.0.1", port: 9, using: .tcp),
                                              isLocalOwner: true)
            display.noteTaskClientType("streamdeck-plugin")
            XCTAssertTrue(display.localIntegrationClient)
            display.noteTaskClientType(role)
            display.noteTaskClientType("ulanzi-plugin")
            XCTAssertFalse(display.isEsp32)
            XCTAssertFalse(display.localIntegrationClient)
        }
    }

    func testTiedReceiptsEvictTheSameHandleInEitherDeliveryOrder() {
        let ids = (0..<8).map { String(repeating: String($0), count: 16) }
        for order in [ids, Array(ids.reversed())] {
            var tasks = ExternalTaskRegistry()
            for key in order {
                var receipt = update("copilot-cli", "ended")
                receipt["id"] = key
                XCTAssertTrue(tasks.update(receipt, owner: UUID(), now: now))
            }
            XCTAssertTrue(tasks.update(update("gemini", "working", delta: 1), owner: UUID(), now: now))
            XCTAssertEqual(tasks.snapshot.map(\.id), [id] + Array(ids.prefix(7)))
        }
    }

    func testEvictingAnOlderTurnReceiptKeepsTheLaterSessionClose() {
        for close in ["closed", "complete"] {
            var tasks = ExternalTaskRegistry()
            func submit(_ state: String, delta: Int64, key: String? = nil) -> Bool {
                var message = update("copilot-cli", state, delta: delta)
                message["id"] = key ?? id
                return tasks.update(message, owner: UUID(), now: now)
            }
            XCTAssertTrue(submit("ended", delta: -800))
            XCTAssertTrue(submit(close, delta: -100))
            for n in 0..<8 {
                XCTAssertTrue(submit("ended", delta: -500 + Int64(n), key: String(repeating: String(n), count: 16)))
            }
            let before = tasks.snapshot
            XCTAssertFalse(before.contains { $0.id == id })
            XCTAssertFalse(submit("working", delta: -300))
            XCTAssertEqual(tasks.snapshot, before)
            XCTAssertTrue(submit("working", delta: 0))
            XCTAssertEqual(tasks.snapshot.first?.id, id)
            XCTAssertEqual(tasks.snapshot.first?.state, "working")
        }
    }

    func testFullCloseHistoryRejectsLateHooksAndKeepsExistingTabs() {
        func hook(_ n: Int, _ state: String, _ delta: Int64) -> [String: Any] {
            var message = update("copilot-cli", state, delta: delta)
            message["id"] = String(format: "%016x", n)
            return message
        }
        var tasks = ExternalTaskRegistry()
        let owner = UUID()
        XCTAssertTrue(tasks.update(update("gemini", "working", delta: -90), owner: owner, now: now))
        for n in 0..<65 {
            XCTAssertTrue(tasks.update(hook(n, "closed", -Int64(n)), owner: UUID(), now: now))
        }
        XCTAssertFalse(tasks.update(hook(0, "working", -1), owner: UUID(), now: now))
        XCTAssertFalse(tasks.update(hook(64, "working", -65), owner: UUID(), now: now))
        XCTAssertTrue(tasks.update(update("gemini", "working", delta: -80), owner: owner, now: now))
        XCTAssertTrue(tasks.update(hook(64, "working", 1), owner: UUID(), now: now))
        XCTAssertEqual(tasks.snapshot.count, 2)
    }

    func testOneReceiptWhenStopIsLateOrMissingAtNormalClose() throws {
        let messages = ["working", "ended", "complete"]
        for (order, offset) in [([0, 1, 2], 1), ([0, 2], 2), ([0, 2, 1], 2), ([2, 1, 0], 2)] {
            var tasks = ExternalTaskRegistry()
            for n in order {
                _ = tasks.update(update("copilot-cli", messages[n], delta: Int64(n)), owner: UUID(), now: now + 3)
            }
            XCTAssertEqual(tasks.snapshot.count, 1)
            let row = try XCTUnwrap(tasks.snapshot.first)
            XCTAssertEqual(row.state, "ended")
            XCTAssertFalse(row.canFocus)
            XCTAssertEqual(row.revision, now + Int64(offset))
            XCTAssertFalse(tasks.update(update("copilot-cli", "working", delta: 2), owner: UUID(), now: now + 4))
            XCTAssertTrue(tasks.update(update("copilot-cli", "working", delta: 4), owner: UUID(), now: now + 4))
        }
        var tasks = ExternalTaskRegistry()
        XCTAssertFalse(tasks.update(update("gemini", "complete"), owner: UUID(), now: now))
        XCTAssertTrue(tasks.update(update("copilot-cli", "failed"), owner: UUID(), now: now))
        XCTAssertTrue(tasks.update(update("copilot-cli", "complete", delta: 1), owner: UUID(), now: now + 1))
        XCTAssertEqual(tasks.snapshot.first?.state, "failed")
    }

    func testNativeRegistryBindsAndExpiresOnlyCorrectRows() throws {
        var book = ExternalTaskRegistry()
        let a = UUID(), b = UUID()
        var tab = update("gemini", "working")
        XCTAssertTrue(book.update(tab, owner: a, now: now))
        XCTAssertFalse(book.update(update("gemini", "ended", delta: 1), owner: b, now: now))
        XCTAssertFalse(book.update(update("gemini", "ended", delta: -1), owner: a, now: now))
        tab["id"] = "2222222222222222"
        XCTAssertFalse(book.update(tab, owner: a, now: now))
        XCTAssertTrue(book.update(tab, owner: b, now: now))
        XCTAssertEqual(book.snapshot.count, 2)
        let command: [String: Any] = ["type":"external_task_focus","version":1,"id":id,"revision":now,"url":"private"]
        XCTAssertEqual(book.target(command)?.owner, a)
        XCTAssertNil(book.target(command)?.frame["url"])
        XCTAssertTrue(book.update(update("gemini", "ended", delta: 1), owner: a, now: now))
        XCTAssertNil(book.target(command))
        XCTAssertTrue(book.remove(a))
        XCTAssertTrue(book.remove(b))
        XCTAssertTrue(book.update(update("copilot-cli","working",delta: 2),owner: b,now: now))
        XCTAssertFalse(book.remove(b))
        XCTAssertFalse(book.snapshot[0].canFocus)
        XCTAssertTrue(book.sweep(now: now + 1_800_002))
        XCTAssertEqual(book.snapshot.first?.state, "unknown")
        XCTAssertTrue(book.sweep(now: now + 1_980_002))
        XCTAssertTrue(book.snapshot.isEmpty)
    }

    func testOversizedAdvertisementCannotWipeExistingPairAndSurfacesArePrivate() throws {
        var registry = DeckAssistantRegistry()
        let owner = UUID()
        let pair = [["id":"muse","phase":"ready"],["id":"pickle","phase":"answered"]]
        var command: [String: Any] = ["clientType":"streamdeck-plugin","assistants":pair]
        XCTAssertTrue(registry.register(command,connection:owner,localOwner:true,surface:false))
        command["assistants"] = pair + [["id":"gemini","phase":"ready"]]
        XCTAssertFalse(registry.register(command,connection:owner,localOwner:true,surface:false))
        XCTAssertEqual(registry.snapshot.count, 2)
        let row = ExternalTaskObservation(id:id,provider:"gemini",revision:now,state:"working",canFocus:true)
        let event: [String: Any] = ["type":"sessions_list","sessions":[],"assistants":pair,
                                   "externalTasks":["version":1,"items":[row.wire()]] as [String:Any]]
        XCTAssertNil(DeckAssistantRegistry.forSurface(event)["externalTasks"])
        let usb = ESP32Serial.prepareForSerial(event, deviceInfo: nil)
        let wifi = try XCTUnwrap(ESP32Serial.wifiEsp32Forward(event, deviceInfo: nil))
        for frame in [usb, wifi, DeckAssistantRegistry.forRemoteDashboard(event)] {
            let task = try XCTUnwrap(ExternalTaskSnapshot.fromWire(frame["externalTasks"]).first)
            XCTAssertEqual(task.provider, "gemini")
            XCTAssertFalse(task.canFocus)
        }
    }

    func testPixooUploadKeepsItsCapturedPageAndSignsOnlyVisibleTiles() throws {
        let rows = [
            ExternalTaskObservation(id: id, provider: "gemini", revision: now, state: "working", canFocus: true),
            ExternalTaskObservation(id: "2222222222222222", provider: "claude-duet", revision: now, state: "ended", canFocus: true),
            ExternalTaskObservation(id: "3333333333333333", provider: "copilot-cli", revision: now, state: "input_requested", canFocus: false),
        ]
        var state = DashboardState()
        state.state = .idle
        state.assistants = rows.compactMap(\.display)
        let renderer = PixooRenderer()
        let first = AssistantMatrixTiles.pixooSignature(state, nowMs: 3999)
        let second = AssistantMatrixTiles.pixooSignature(state, nowMs: 4000)
        XCTAssertFalse(first.isEmpty)
        XCTAssertNotEqual(first, second)
        XCTAssertEqual(first, AssistantMatrixTiles.pixooSignature(state, nowMs: 8000))
        var empty = state
        empty.assistants = []
        let tiles = AssistantMatrixTiles.decode(state.assistants.map { $0.wire(compact: true) })
        for ms in [3999.0, 4000, 8000] {
            let loop = renderer.renderTideLoop(dashboardState: state, marks: .init(), nowMs: ms)
            XCTAssertEqual(loop.count, PixooTide.frames)
            for (tick, frame) in loop.enumerated() {
                let base = renderer.renderTideFrame(dashboardState: empty, marks: .init(), nowMs: ms, tick: tick)
                XCTAssertEqual(frame, AssistantMatrixTiles.paint(tiles, size: 64, now: ms, background: base))
            }
        }
        state.assistants.removeLast()
        XCTAssertEqual(first, AssistantMatrixTiles.pixooSignature(state, nowMs: 3999))
        state.state = .awaitingPermission
        XCTAssertEqual("", AssistantMatrixTiles.pixooSignature(state, nowMs: 3999))
    }

    func testThreeMatrixTilesUseTwoPagesInBounds() throws {
        let tiles = [("gemini", "working"), ("claude-duet", "ended"), ("copilot-cli", "unknown")].map { provider, phase in
            ["tile": ExternalTaskArt.providers[provider]!.tile, "phase": phase]
        }
        let all = AssistantMatrixTiles.decode(tiles)
        XCTAssertEqual(all.count, 3)
        for size in [11,32,64] {
            let first = try XCTUnwrap(AssistantMatrixTiles.paint(all,size:size,now:0))
            let next = try XCTUnwrap(AssistantMatrixTiles.paint(all,size:size,now:4000))
            XCTAssertEqual(next.count, size * size * 3)
            XCTAssertNotEqual(first, next)
        }
    }
    #endif
}
