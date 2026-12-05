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

struct NotchSessionGeometry: Equatable {
    let cutout: CGRect
    let wingWidth: CGFloat
    let expandedSize: CGSize

    init?(screen: CGRect, inset: CGFloat, left: CGRect?, right: CGRect?) {
        guard inset > 0, let left, let right, right.minX > left.maxX else { return nil }
        let wingWidth = min(52, left.width, right.width)
        guard wingWidth >= 32 else { return nil }
        cutout = CGRect(x: left.maxX, y: screen.maxY - inset, width: right.minX - left.maxX, height: inset)
        self.wingWidth = wingWidth
        let availableWidth = 2 * min(cutout.midX - screen.minX, screen.maxX - cutout.midX)
        expandedSize = CGSize(width: min(max(430, cutout.width + 2 * wingWidth), availableWidth),
                              height: min(inset + 288, screen.height))
    }

    var compactSize: CGSize { CGSize(width: cutout.width + 2 * wingWidth, height: cutout.height) }

    func windowFrame(expanded: Bool) -> CGRect {
        let size = expanded ? expandedSize : compactSize
        return CGRect(x: cutout.midX - size.width / 2, y: cutout.maxY - size.height,
                      width: size.width, height: size.height)
    }
}

@MainActor
final class NotchSessionPanel: ObservableObject {
    @Published private(set) var expanded = false
    @Published private(set) var geometry: NotchSessionGeometry?
    private var panel: SessionPanelWindow?
    private var monitor: Any?
    private var closingID: UUID?

    func update(enabled: Bool, stateHolder: AgentStateHolder, daemonService: DaemonService) {
        let placement = enabled ? NSScreen.screens.lazy.compactMap {
            NotchSessionGeometry(screen: $0.frame, inset: $0.safeAreaInsets.top,
                                 left: $0.auxiliaryTopLeftArea, right: $0.auxiliaryTopRightArea)
        }.first : nil
        guard let placement else {
            stopMonitoring()
            closingID = nil
            expanded = false
            geometry = nil
            panel?.orderOut(nil)
            panel?.contentView = nil
            panel = nil
            return
        }
        guard placement != geometry || panel == nil else { return }
        geometry = placement
        if let panel {
            panel.setFrame(placement.windowFrame(expanded: expanded), display: true)
            return
        }
        let panel = SessionPanelWindow(
            contentRect: placement.windowFrame(expanded: false), styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false)
        panel.identifier = NSUserInterfaceItemIdentifier("session-notch")
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenNone, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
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
        guard let panel, let geometry else { return }
        closingID = nil
        // Allocate space first. SwiftUI animates the silhouette inside it, anchored at the same top edge.
        panel.setFrame(geometry.windowFrame(expanded: true), display: true)
        withAnimation(animation) { expanded = true }
        panel.makeKey()
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) {
            [weak self] _ in MainActor.assumeIsolated { self?.dismiss() }
        }
    }

    func dismiss() {
        guard expanded else { return }
        stopMonitoring()
        let closingID = UUID()
        self.closingID = closingID
        withAnimation(animation, completionCriteria: .removed) {
            expanded = false
        } completion: { [weak self, weak panel] in
            guard let self, let panel, self.closingID == closingID, let geometry = self.geometry else { return }
            self.closingID = nil
            // Release the unused window area only after the closing silhouette reaches its compact size.
            let wasKey = panel.isKeyWindow
            if wasKey { panel.orderOut(nil) }
            panel.setFrame(geometry.windowFrame(expanded: false), display: true)
            if wasKey { panel.orderFrontRegardless() }
        }
    }

    private var animation: Animation? {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? nil : .timingCurve(0.2, 0.6, 0.2, 1, duration: 0.32)
    }

    private func stopMonitoring() {
        if let monitor { NSEvent.removeMonitor(monitor); self.monitor = nil }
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

private struct NotchSilhouette: Shape {
    var shoulder: CGFloat
    var bottomRadius: CGFloat

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(shoulder, bottomRadius) }
        set { (shoulder, bottomRadius) = (newValue.first, newValue.second) }
    }

    func path(in rect: CGRect) -> Path {
        let left = rect.minX
        let right = rect.maxX
        let top = rect.minY
        let bottom = rect.maxY
        let shoulder = min(shoulder, rect.height / 3, rect.width / 4)
        let radius = min(bottomRadius, rect.height / 3, (rect.width - 2 * shoulder) / 2)

        var path = Path()
        path.move(to: CGPoint(x: left, y: top))
        path.addLine(to: CGPoint(x: right, y: top))
        path.addQuadCurve(to: CGPoint(x: right - shoulder, y: top + shoulder),
                          control: CGPoint(x: right - shoulder, y: top))
        path.addLine(to: CGPoint(x: right - shoulder, y: bottom - radius))
        path.addQuadCurve(to: CGPoint(x: right - shoulder - radius, y: bottom),
                          control: CGPoint(x: right - shoulder, y: bottom))
        path.addLine(to: CGPoint(x: left + shoulder + radius, y: bottom))
        path.addQuadCurve(to: CGPoint(x: left + shoulder, y: bottom - radius),
                          control: CGPoint(x: left + shoulder, y: bottom))
        path.addLine(to: CGPoint(x: left + shoulder, y: top + shoulder))
        path.addQuadCurve(to: CGPoint(x: left, y: top),
                          control: CGPoint(x: left + shoulder, y: top))
        path.closeSubpath()
        return path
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
            if let geometry = controller.geometry {
                let roster = NotchSessionRoster(snapshot: stateHolder.attentionSessionSnapshot, at: time.date)
                let expanded = controller.expanded
                let size = expanded ? geometry.expandedSize : geometry.compactSize
                let silhouette = NotchSilhouette(shoulder: expanded ? 15 : 7, bottomRadius: expanded ? 23 : 9)
                VStack(spacing: 0) {
                    summaryButton(roster, geometry: geometry)
                    sessionList(roster)
                        .frame(width: geometry.expandedSize.width - 2 * 15 - 16,
                               height: max(0, geometry.expandedSize.height - geometry.compactSize.height - 8))
                        .opacity(expanded ? 1 : 0)
                        .allowsHitTesting(expanded)
                        .accessibilityHidden(!expanded)
                }
                .frame(width: size.width, height: size.height, alignment: .top)
                .background(silhouette.fill(.black))
                .clipShape(silhouette)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .foregroundStyle(DesignTokens.Tide.s50)
            }
        }
        .preferredColorScheme(.dark)
        .onDisappear { navigation?.cancel() }
    }

    private func summaryButton(_ roster: NotchSessionRoster?, geometry: NotchSessionGeometry) -> some View {
        Button(action: controller.toggle) {
            HStack(spacing: 0) {
                Image(systemName: (roster?.waiting ?? 0) > 0 ? "bell.badge.fill" : "water.waves")
                    .foregroundStyle((roster?.waiting ?? 0) > 0 ? StateColors.color(for: "awaiting_permission") : DesignTokens.Tide.s300)
                    .frame(width: geometry.wingWidth)
                Color.clear.frame(width: geometry.cutout.width)
                Group {
                    if let roster {
                        Text(roster.waiting, format: .number.notation(.compactName))
                            .foregroundStyle(roster.waiting > 0 ? StateColors.color(for: "awaiting_permission") : DesignTokens.Tide.s200)
                    } else {
                        Image(systemName: "ellipsis").foregroundStyle(DesignTokens.Tide.s200)
                    }
                }
                .frame(width: geometry.wingWidth)
                .contentTransition(reduceMotion ? .identity : .numericText())
            }
            .font(.system(size: 12, weight: .semibold))
            .monospacedDigit()
            .lineLimit(1)
            .frame(height: geometry.compactSize.height)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("AgentDeck session status")
        .accessibilityValue(summaryText(roster))
        .accessibilityHint(controller.expanded ? "Closes the session list" : "Opens the session list")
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
