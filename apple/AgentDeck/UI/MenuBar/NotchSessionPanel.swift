#if os(macOS)
import AppKit
import SwiftUI

struct NotchSessionRoster {
    let endpoint: String
    let rows: [SessionInfo]
    let working: Int
    let waiting: Int

    init?(snapshot: AttentionSessionSnapshot?, at date: Date) {
        guard let snapshot, snapshot.isFresh(at: date) else { return nil }
        endpoint = snapshot.endpoint
        rows = snapshot.sessions.filter(\.alive).sorted {
            let left = Self.rank($0)
            let right = Self.rank($1)
            if left != right { return left < right }
            let name = DashboardDataRules.naturalLabelCompare($0.projectName ?? "", $1.projectName ?? "")
            if name != .orderedSame { return name == .orderedAscending }
            return $0.id < $1.id
        }
        working = rows.count { Self.state($0)?.isActive == true }
        waiting = rows.count { Self.state($0)?.isAwaiting == true }
    }

    static func state(_ row: SessionInfo) -> AgentConnectionState? {
        AgentConnectionState(rawValue: row.state ?? "")
    }

    private static func rank(_ row: SessionInfo) -> Int {
        let state = state(row)
        if state?.isAwaiting == true { return 0 }
        if state?.isActive == true { return 1 }
        return 2
    }
}

@MainActor
final class NotchSessionPanel: ObservableObject {
    @Published private(set) var expanded = false
    private var panel: NSPanel?
    private var monitor: Any?
    private var enabled = false

    func update(enabled: Bool, stateHolder: AgentStateHolder, daemonService: DaemonService) {
        self.enabled = enabled
        guard enabled, let placement = frame(expanded: expanded) else {
            dismiss()
            panel?.orderOut(nil)
            panel?.contentView = nil
            panel = nil
            return
        }
        if let panel {
            panel.setFrame(placement, display: true)
            return
        }
        let panel = SessionPanelWindow(
            contentRect: placement, styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false)
        panel.identifier = NSUserInterfaceItemIdentifier("session-notch")
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenNone, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.isMovable = false
        panel.title = "AgentDeck Session Status"
        let host = NSHostingView(rootView:
            NotchSessionSummary(stateHolder: stateHolder, daemonService: daemonService, controller: self))
        host.sizingOptions = []
        panel.contentView = host
        panel.closeSummary = { [weak self] in self?.dismiss() }
        self.panel = panel
        panel.orderFrontRegardless()
    }

    func toggle() {
        guard !expanded else { dismiss(); return }
        guard enabled, let panel, let placement = frame(expanded: true) else { return }
        expanded = true
        panel.setFrame(placement, display: true)
        panel.makeKey()
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) {
            [weak self] _ in MainActor.assumeIsolated { self?.dismiss() }
        }
    }

    func dismiss() {
        guard expanded else { return }
        expanded = false
        if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
        guard let panel else { return }
        let wasKey = panel.isKeyWindow
        if wasKey { panel.orderOut(nil) }
        if let placement = frame(expanded: false) {
            panel.setFrame(placement, display: true)
            if wasKey { panel.orderFrontRegardless() }
        }
    }

    private func frame(expanded: Bool) -> CGRect? {
        let screen = NSScreen.screens.first {
            $0.safeAreaInsets.top > 0 && $0.auxiliaryTopLeftArea != nil && $0.auxiliaryTopRightArea != nil
        }
        guard let screen, let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea else { return nil }
        let visible = screen.visibleFrame
        let width = min(expanded ? 430 : 248, visible.width)
        let height: CGFloat = expanded ? 320 : 32
        let center = (left.maxX + right.minX) / 2
        let x = min(max(visible.minX, center - width / 2), visible.maxX - width)
        let top = min(visible.maxY, screen.frame.maxY - screen.safeAreaInsets.top)
        return CGRect(x: x, y: top - height - 4, width: width, height: height)
    }
}

private final class SessionPanelWindow: NSPanel {
    var closeSummary: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { closeSummary?() }
    override func resignKey() {
        super.resignKey()
        closeSummary?()
    }
}

private struct NotchSessionSummary: View {
    @ObservedObject var stateHolder: AgentStateHolder
    let daemonService: DaemonService
    @ObservedObject var controller: NotchSessionPanel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var navigation: Task<Void, Never>?
    @State private var pending: AttentionSessionReference?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { time in
            let roster = NotchSessionRoster(snapshot: stateHolder.attentionSessionSnapshot, at: time.date)
            VStack(spacing: 0) {
                Button(action: controller.toggle) {
                    summary(roster)
                        .frame(maxWidth: .infinity, minHeight: 32, maxHeight: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("AgentDeck session status")
                .accessibilityValue(summaryText(roster))
                .accessibilityHint(controller.expanded ? "Closes the session list" : "Opens the session list")
                if controller.expanded {
                    Divider()
                    sessionList(roster)
                }
            }
            .foregroundStyle(DesignTokens.Tide.s50)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .background(DesignTokens.Ink.s900, in: RoundedRectangle(cornerRadius: 14))
        }
        .preferredColorScheme(.dark)
        .onDisappear { navigation?.cancel() }
    }

    private func summary(_ roster: NotchSessionRoster?) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "water.waves").foregroundStyle(DesignTokens.Tide.s300)
            if let roster {
                Text("Working \(roster.working)").foregroundStyle(DesignTokens.UI.cyan)
                Text("Waiting \(roster.waiting)")
                    .foregroundStyle(roster.waiting > 0 ? DesignTokens.UI.attn : DesignTokens.Tide.s200)
            } else {
                Text("Sessions unavailable")
            }
            Image(systemName: controller.expanded ? "chevron.up" : "chevron.down").imageScale(.small)
        }
        .font(.callout)
        .monospacedDigit()
        .contentTransition(reduceMotion ? .identity : .numericText())
        .lineLimit(1)
    }

    private func summaryText(_ roster: NotchSessionRoster?) -> String {
        guard let roster else { return "Sessions unavailable" }
        return "Working \(roster.working), waiting \(roster.waiting)"
    }

    @ViewBuilder
    private func sessionList(_ roster: NotchSessionRoster?) -> some View {
        if let roster, !roster.rows.isEmpty {
            ScrollView {
                LazyVStack(spacing: 4) {
                    ForEach(roster.rows) { session in
                        let reference = AttentionSessionReference(endpoint: roster.endpoint, sessionID: session.id)
                        NotchSessionRow(session: session, reference: reference, daemonService: daemonService) {
                            navigate(to: reference)
                        } viewDashboard: {
                            navigate(to: reference, dashboardOnly: true)
                        }
                        .disabled(pending != nil)
                        .id(reference)
                    }
                }
                .padding(8)
            }
        } else {
            Text(roster == nil ? "Waiting for a current session list." : "No live sessions")
                .foregroundStyle(DesignTokens.Tide.s200)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func navigate(to reference: AttentionSessionReference, dashboardOnly: Bool = false) {
        pending = reference
        navigation = Task { @MainActor in
            defer { pending = nil }
            await NotchSessionDestination.navigate(
                reference, stateHolder: stateHolder, daemonService: daemonService,
                dashboardOnly: dashboardOnly, dismiss: controller.dismiss)
        }
    }
}

private struct NotchSessionRow: View {
    let session: SessionInfo
    let reference: AttentionSessionReference
    let daemonService: DaemonService
    let open: () -> Void
    let viewDashboard: () -> Void
    @State private var actionTitle = "Open session"

    var body: some View {
        let state = NotchSessionRoster.state(session)
        Button(action: open) {
            HStack(spacing: 10) {
                Circle()
                    .fill(StateColors.color(for: session.state))
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(session.displayName.flatMap { $0.isEmpty ? nil : $0 } ?? session.projectName ?? "Session")
                        .font(.callout.weight(.semibold))
                    Text([displayAgentLabel(session.agentType), state?.sessionWords.label].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Tide.s200)
                    if state?.isAwaiting == true, let question = session.question, !question.isEmpty {
                        Text(question).font(.caption).foregroundStyle(DesignTokens.Tide.s200)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 4)
                Text(actionTitle)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Tide.s200)
            }
            .padding(8)
            .frame(minHeight: 40)
            .background(DesignTokens.Ink.s800, in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { Button("View in Dashboard", action: viewDashboard) }
        .task(id: reference) {
            let destination = await NotchSessionDestination.resolve(reference, daemonService: daemonService)
            if !Task.isCancelled { actionTitle = destination?.title ?? "View in Dashboard" }
        }
    }
}
#endif
