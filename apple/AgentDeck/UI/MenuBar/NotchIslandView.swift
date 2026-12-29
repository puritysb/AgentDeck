#if os(macOS)
import AppKit
import SwiftUI

// The island is drawn in the camera housing's own black so the compact
// silhouette reads as the hardware growing, not as a window beside it — the
// one sanctioned pure black in the product (DESIGN.md §5.15).
// Colour inside it only ever means something: cyan activity, amber needs-you
// (the only brightness pulse), the quota severity ramp, and brand marks.

enum IslandStyle {
    static let surface = DesignTokens.UI.hardwareBlack
    static let text = DesignTokens.Tide.s50
    static let subtext = DesignTokens.Tide.s50.opacity(0.62)
    static let faint = DesignTokens.Tide.s50.opacity(0.38)
    static let card = DesignTokens.Tide.s50.opacity(0.06)
    static let cardHover = DesignTokens.Tide.s50.opacity(0.11)
    static let hairline = DesignTokens.Tide.s50.opacity(0.08)
    static let track = DesignTokens.Tide.s50.opacity(0.14)
    static let working = DesignTokens.Session.working
    static let awaiting = DesignTokens.Session.awaiting
    static let idle = DesignTokens.Session.idle
    static let replied = DesignTokens.UI.ok
    // An unread turn can still have a pending check or an unmet goal.
    static let replyLabel = "Replied"

    static func color(_ state: AgentConnectionState?) -> Color {
        guard let state else { return DesignTokens.Session.offline }
        return StateColors.color(for: state)
    }

    /// DESIGN.md §5.3 kicker, at island scale: platform mono, uppercase, tracked.
    static func kicker(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.system(size: 9.5, weight: .bold, design: .monospaced))
            .kerning(9.5 * DesignTokens.Tracking.badge)
            .foregroundStyle(subtext)
    }

    /// Island motion, DESIGN.md §5.15. Durations come from the shared motion
    /// tokens; the springs are the island's own and are named here once.
    enum Motion {
        static let fast = Double(DesignTokens.Motion.fast) / 1000
        static let base = Double(DesignTokens.Motion.base) / 1000
        /// One full brightness cycle of the awaiting pulse (`mbPulse`).
        static let pulse = Double(DesignTokens.Motion.pulse) / 1000
        static let open = Animation.spring(response: 0.42, dampingFraction: 0.74)
        static let close = Animation.spring(response: 0.34, dampingFraction: 0.9)
        /// Content fills in just after the silhouette starts to grow.
        static let fill = Animation.spring(response: 0.38, dampingFraction: 0.86).delay(0.07)
        static let reorder = Animation.spring(response: 0.35, dampingFraction: 0.8)
        static let rowArrival = Animation.spring(response: 0.4, dampingFraction: 0.85)
        static let gauge = Animation.spring(response: 0.6, dampingFraction: 0.85)

        /// `mbPulse` brightness: 1 → 0.55 → 1, eased, once per `pulse`.
        static func pulseOpacity(at date: Date) -> Double {
            let phase = date.timeIntervalSinceReferenceDate * 2 * .pi / pulse
            return 0.55 + 0.45 * (0.5 + 0.5 * cos(phase))
        }
    }

    /// The camera housing's own corner radii, grown with the island. These sit
    /// outside the §4.3 radius scale on purpose: they continue the hardware's
    /// silhouette rather than a card's (DESIGN.md §5.15).
    static func radii(_ mode: NotchMode) -> (top: CGFloat, bottom: CGFloat) {
        switch mode {
        case .compact: (6, 10)
        case .peek: (9, 16)
        case .alert: (11, 22)
        case .expanded: (13, 28)
        }
    }
}

// MARK: - Silhouette

/// The camera housing's outline, extended: a full-width top edge, concave
/// "shoulders" that melt into the menu bar, and rounded bottom corners.
struct NotchIslandShape: Shape {
    var topRadius: CGFloat
    var bottomRadius: CGFloat

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(topRadius, bottomRadius) }
        set { (topRadius, bottomRadius) = (newValue.first, newValue.second) }
    }

    func path(in rect: CGRect) -> Path {
        let top = min(topRadius, rect.height / 2, rect.width / 4)
        let bottom = min(bottomRadius, (rect.height - top) / 1.5, (rect.width - 2 * top) / 2)
        let l = rect.minX, r = rect.maxX, t = rect.minY, b = rect.maxY
        var p = Path()
        p.move(to: CGPoint(x: l, y: t))
        p.addLine(to: CGPoint(x: r, y: t))
        // Right shoulder: concave, tangent to the top edge and the side.
        p.addCurve(to: CGPoint(x: r - top, y: t + top),
                   control1: CGPoint(x: r - top * 0.55, y: t),
                   control2: CGPoint(x: r - top, y: t + top * 0.45))
        p.addLine(to: CGPoint(x: r - top, y: b - bottom))
        // Continuous (squircle-like) bottom corners.
        p.addCurve(to: CGPoint(x: r - top - bottom, y: b),
                   control1: CGPoint(x: r - top, y: b - bottom * 0.35),
                   control2: CGPoint(x: r - top - bottom * 0.35, y: b))
        p.addLine(to: CGPoint(x: l + top + bottom, y: b))
        p.addCurve(to: CGPoint(x: l + top, y: b - bottom),
                   control1: CGPoint(x: l + top + bottom * 0.35, y: b),
                   control2: CGPoint(x: l + top, y: b - bottom * 0.35))
        p.addLine(to: CGPoint(x: l + top, y: t + top))
        p.addCurve(to: CGPoint(x: l, y: t),
                   control1: CGPoint(x: l + top, y: t + top * 0.45),
                   control2: CGPoint(x: l + top * 0.55, y: t))
        p.closeSubpath()
        return p
    }
}

// MARK: - Root

struct NotchIslandView: View {
    @ObservedObject var stateHolder: AgentStateHolder
    let daemonService: DaemonService
    @ObservedObject var controller: NotchSessionPanel

    var body: some View {
        // State changes repaint through the observed objects; the clock only
        // ages what is already shown. Open modes print relative times, so they
        // tick every second. The compact wings print no time, and the coarser
        // tick still drops a snapshot within seconds of its 20-second limit.
        TimelineView(.periodic(from: .now, by: Self.tick(controller.mode))) { _ in
            // Read the clock at paint time, not the tick's date: a snapshot
            // received after the last tick would otherwise look as if it came
            // from the future and fail its freshness check.
            let now = Date()
            if let geometry = controller.geometry {
                NotchIsland(
                    geometry: geometry,
                    mode: controller.mode,
                    content: controller.content,
                    hovering: controller.hovering,
                    roster: NotchSessionRoster(snapshot: stateHolder.attentionSessionSnapshot,
                                               attention: controller.attention, at: now),
                    quota: NotchQuotaSummary(state: stateHolder.state, now: now),
                    stateHolder: stateHolder,
                    daemonService: daemonService,
                    controller: controller)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            }
        }
        .preferredColorScheme(.dark)
    }

    nonisolated static func tick(_ mode: NotchMode) -> TimeInterval {
        mode == .compact ? 5 : 1
    }
}

struct NotchIsland: View {
    let geometry: NotchIslandGeometry
    let mode: NotchMode
    let content: NotchContentMetrics
    let hovering: Bool
    let roster: NotchSessionRoster?
    let quota: NotchQuotaSummary
    let stateHolder: AgentStateHolder
    let daemonService: DaemonService
    @ObservedObject var controller: NotchSessionPanel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let size = geometry.size(for: mode, content: content)
        let radii = IslandStyle.radii(mode)
        let shape = NotchIslandShape(topRadius: radii.top, bottomRadius: radii.bottom)
        let open = mode != .compact

        VStack(spacing: 0) {
            topRow(width: size.width, inset: radii.top)
            modeBody(size: size, inset: radii.top)
        }
        .frame(width: size.width, height: size.height, alignment: .top)
        .clipShape(shape)
        .background {
            // Drawn outside the clip so the shadow can fall onto the desktop.
            shape.fill(IslandStyle.surface)
                .overlay {
                    // A hairline rim only once the island is wider than the hardware,
                    // so the open surface has an edge against a black wallpaper.
                    shape.stroke(IslandStyle.hairline, lineWidth: 1).opacity(open ? 1 : 0)
                }
                .shadow(color: IslandStyle.surface.opacity(open ? 0.55 : 0), radius: open ? 18 : 0, y: open ? 8 : 0)
        }
        .contentShape(shape)
        .foregroundStyle(IslandStyle.text)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("AgentDeck session status")
    }

    // MARK: Top row: wings either side of the camera

    private func topRow(width: CGFloat, inset: CGFloat) -> some View {
        let wing = max(0, (width - geometry.cutout.width) / 2)
        let wide = mode != .compact
        let outerPad = inset + (wide ? 10 : 2)
        let innerPad: CGFloat = wide ? 6 : 2
        let available = max(0, wing - outerPad - innerPad)
        // A tap gesture, not a Button: a Button re-delivers its action when the
        // silhouette re-lays out under a click that is still being tracked.
        return HStack(spacing: 0) {
            NotchLeftWing(roster: roster, wide: wide, availableWidth: available, reduceMotion: reduceMotion)
                .padding(.leading, outerPad)
                .padding(.trailing, innerPad)
                .frame(width: wing, alignment: .leading)
                .clipped()
            Color.clear.frame(width: geometry.cutout.width)
            NotchRightWing(quota: quota, roster: roster, wide: wide,
                           availableWidth: available, menuBarHeight: geometry.menuBarHeight)
                .padding(.trailing, outerPad)
                .padding(.leading, innerPad)
                .frame(width: wing, alignment: .trailing)
                .clipped()
        }
        .frame(height: geometry.menuBarHeight)
        .contentShape(Rectangle())
        .onTapGesture(perform: topRowAction)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, topRowAction)
        .accessibilityLabel(summaryText)
        .accessibilityHint(mode.isExpanded ? "Closes the session list" : "Opens the session list")
        .accessibilityAction(named: Text("Browse Sessions with Keyboard")) { controller.toggleKeyboard() }
        .accessibilityAction(named: Text("Control Tower")) { controller.showControlTower() }
        .accessibilityAction(named: Text("Open Dashboard")) { controller.openDashboard() }
        .accessibilityAction(named: Text("Island Settings")) { controller.showIslandSettings() }
        .accessibilityAction(named: Text("Settings…")) { controller.openSettings() }
        .accessibilityAction(named: Text("Hide Session Island")) { controller.hideIsland() }
    }

    /// The wings always open or close the list; an alert's own card opens its session.
    private func topRowAction() {
        controller.toggle()
    }

    private var summaryText: String {
        var parts: [String] = []
        if let roster {
            if mode == .compact {
                parts += roster.agentGroups.map { "\($0.label) \($0.count)" }
            }
            if roster.failed > 0 { parts.append("\(roster.failed) failed") }
            parts.append("\(roster.waiting) waiting, \(roster.finished) \(IslandStyle.replyLabel.lowercased()), \(roster.working) working")
        } else {
            parts.append("Sessions unavailable")
        }
        if !controller.summaryOnly, let headline = quota.headline {
            parts.append("\(headline.label) quota \(Int(headline.usedPercent.rounded())) percent used")
        }
        return parts.joined(separator: ". ")
    }

    // MARK: Body below the menu bar

    @ViewBuilder
    private func modeBody(size: CGSize, inset: CGFloat) -> some View {
        let horizontal = inset + 14
        switch mode {
        case .compact:
            EmptyView()
        case .peek:
            preview
                .padding(.horizontal, horizontal)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
                .onTapGesture(perform: topRowAction)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(.default, topRowAction)
                .transition(Self.bodyTransition)
        case .alert(let alert):
            VStack(spacing: 0) {
                NotchAlertCard(alert: alert, reduceMotion: reduceMotion)
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { open(alert.reference) }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction(.default) { open(alert.reference) }
                if let prompt = alert.prompt, let session = prompt.resolve(in: roster) {
                    NotchAnswerBlock(session: session, prompt: prompt, controller: controller)
                        .id(prompt)
                        .frame(height: NotchContentMetrics.answerHeight)
                }
            }
            .padding(.horizontal, horizontal)
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .id(alert.id)
            .transition(Self.bodyTransition)
        case .expanded:
            Group {
                if controller.page == .settings, let preferences = controller.islandPreferences {
                    NotchIslandSettingsPage(preferences: preferences, controller: controller)
                        .transition(Self.pageTransition)
                } else {
                    NotchExpandedBody(roster: roster, quota: quota, stateHolder: stateHolder,
                                      daemonService: daemonService, controller: controller)
                        .transition(Self.pageTransition)
                }
            }
            .padding(.horizontal, horizontal - 4)
            .padding(.top, 6)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .transition(Self.bodyTransition)
        }
    }

    /// Content arrives just after the silhouette starts growing, so the island
    /// opens first and then fills; it leaves faster than the shape closes.
    private static var bodyTransition: AnyTransition {
        .asymmetric(
            insertion: .opacity.combined(with: .scale(scale: 0.94, anchor: .top))
                .combined(with: .offset(y: -6))
                .animation(IslandStyle.Motion.fill),
            removal: .opacity.animation(.easeOut(duration: IslandStyle.Motion.fast)))
    }

    /// Between the roster and the settings page the island keeps its shape;
    /// only the content crossfades.
    private static var pageTransition: AnyTransition {
        .opacity.animation(.easeInOut(duration: IslandStyle.Motion.base))
    }

    @ViewBuilder
    private var preview: some View {
        if controller.summaryOnly {
            Text(summaryText)
                .font(.system(size: 11, weight: .medium))
                .lineLimit(2)
        } else {
            NotchPeekRow(roster: roster, quota: quota)
        }
    }

    private func open(_ reference: AttentionSessionReference) {
        controller.markSeen(reference)
        Task { @MainActor in
            await NotchSessionDestination.navigate(
                reference, stateHolder: stateHolder, daemonService: daemonService, dismiss: controller.dismiss)
        }
    }
}

// MARK: - Wings

/// Keep each count beside its mark. Wider numbers can use a whole row.
private struct CompactAgentCounts: View {
    let roster: NotchSessionRoster
    let reduceMotion: Bool

    var body: some View {
        let groups = roster.agentGroups
        ViewThatFits(in: .horizontal) {
            if groups.count == 2 {
                VStack(alignment: .trailing, spacing: 0) {
                    ForEach(groups) { group in
                        let front = group.id == groups.first?.id
                        cell(group, front: front)
                            .zIndex(front ? 1 : 0)
                    }
                }
                .fixedSize()
            }
            if groups.count > 2 {
                Grid(alignment: .leading, horizontalSpacing: 3, verticalSpacing: 0) {
                    GridRow {
                        cell(groups[0])
                        cell(groups[1])
                    }
                    GridRow {
                        cell(groups[2])
                        if groups.count == 4 {
                            cell(groups[3])
                        } else if groups.count > 4 {
                            overflow(groups.count - 3)
                        }
                    }
                }
                .fixedSize()
            }
            HStack(spacing: 2) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(groups.prefix(2)) { group in cell(group) }
                }
                if groups.count > 2 { overflow(groups.count - 2) }
            }
            .fixedSize()
            if let first = groups.first {
                VStack(spacing: 0) {
                    cell(first)
                    if groups.count > 1 { overflow(groups.count - 1) }
                }
                .minimumScaleFactor(0.7)
            }
        }
        .font(.system(size: 9.5, weight: .bold, design: .monospaced))
        .lineLimit(1)
    }

    private func overflow(_ count: Int) -> some View {
        Text(verbatim: "+\(count)").foregroundStyle(IslandStyle.subtext)
    }

    /// The two transparent marks lean toward each other. Keep their counts still.
    @ViewBuilder
    private func cell(_ group: NotchSessionRoster.AgentGroup, front: Bool? = nil) -> some View {
        if NotchSessionRoster.state(group.lead)?.isAwaiting == true && !reduceMotion {
            TimelineView(.animation(minimumInterval: 1 / 30)) { context in
                row(group, front: front, pulse: IslandStyle.Motion.pulseOpacity(at: context.date))
            }
        } else {
            row(group, front: front, pulse: 1)
        }
    }

    private func row(_ group: NotchSessionRoster.AgentGroup, front: Bool?, pulse: Double) -> some View {
        let row = group.lead
        let state = NotchSessionRoster.state(row)
        let color = roster.isFailed(row) ? DesignTokens.UI.error
            : roster.isFinished(row) ? IslandStyle.replied
            : state == .idle ? IslandStyle.subtext : IslandStyle.color(state)
        return HStack(spacing: front == nil ? 1 : 2) {
            if let front {
                let mark = SessionCreatureIcon(agentType: row.agentType, tint: SessionBrand.color(for: row.agentType),
                                               size: 13)
                Group {
                    if reduceMotion {
                        Self.pose(mark, front: front, pulse: 1, bounce: 0)
                    } else {
                        mark.keyframeAnimator(initialValue: CGFloat.zero, trigger: state?.isActive == true) { content, bounce in
                            Self.pose(content, front: front, pulse: pulse, bounce: state?.isActive == true ? bounce : 0)
                        } keyframes: { _ in
                            CubicKeyframe(-0.4, duration: IslandStyle.Motion.fast * 0.6)
                            CubicKeyframe(1, duration: IslandStyle.Motion.fast)
                            CubicKeyframe(-0.15, duration: IslandStyle.Motion.fast)
                            CubicKeyframe(0, duration: IslandStyle.Motion.fast)
                        }
                    }
                }
                .frame(width: 23, height: 12, alignment: front ? .leading : .trailing)
            } else {
                SessionCreatureIcon(agentType: row.agentType, tint: SessionBrand.color(for: row.agentType), size: 10)
            }
            Text(verbatim: String(group.count))
                .frame(width: front == nil ? nil : 12)
                .foregroundStyle(color)
                .opacity(pulse)
                .contentTransition(reduceMotion ? .identity : .numericText(value: Double(group.count)))
                .animation(reduceMotion ? nil : .easeOut(duration: IslandStyle.Motion.fast), value: group.count)
        }
    }

    nonisolated private static func pose(_ mark: some View, front: Bool, pulse: Double, bounce: CGFloat) -> some View {
        let lean = 5 - 24 * (1 - pulse) - 4 * Double(bounce)
        return mark
            .scaleEffect(x: 1 - 0.04 * bounce, y: 1 + 0.04 * bounce, anchor: .bottom)
            .rotationEffect(.degrees(front ? lean : -lean))
            .offset(y: (front ? 1.5 : -1.5) - 0.8 * bounce)
    }
}

private struct NotchLeftWing: View {
    let roster: NotchSessionRoster?
    let wide: Bool
    let availableWidth: CGFloat
    let reduceMotion: Bool

    var body: some View {
        let showHeadline = wide && availableWidth >= 108
        let dotLimit = Self.dotLimit(availableWidth: availableWidth, showHeadline: showHeadline,
                                     totalRows: roster?.rows.count ?? 0)
        HStack(spacing: 7) {
            if let roster, !wide, !roster.rows.isEmpty {
                CompactAgentCounts(roster: roster, reduceMotion: reduceMotion)
            } else if let roster, let lead = roster.lead {
                NotchAgentBadge(agentType: lead.agentType, state: NotchSessionRoster.state(lead),
                                size: 18, reduceMotion: reduceMotion)
                if dotLimit > 0 {
                    NotchSessionDots(roster: roster, limit: dotLimit, reduceMotion: reduceMotion)
                } else {
                    let (value, color) = roster.waiting > 0 ? (roster.waiting, IslandStyle.awaiting)
                        : roster.failed > 0 ? (roster.failed, DesignTokens.UI.error)
                        : roster.finished > 0 ? (roster.finished, IslandStyle.replied)
                        : roster.working > 0 ? (roster.working, IslandStyle.working) : (roster.rows.count, IslandStyle.subtext)
                    Text("\(value)")
                        .font(.system(size: 12, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(color)
                        .contentTransition(.numericText(value: Double(value)))
                }
                if showHeadline {
                    Text(headline(roster))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(roster.waiting > 0 ? IslandStyle.awaiting
                            : roster.failed > 0 ? DesignTokens.UI.error
                            : roster.finished > 0 ? IslandStyle.replied : IslandStyle.subtext)
                        .lineLimit(1)
                        .layoutPriority(1)
                        .transition(.opacity.combined(with: .move(edge: .leading)))
                }
            } else if roster != nil {
                // The open island explains an empty roster in its body.
                Image(systemName: "water.waves")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(IslandStyle.faint)
            } else {
                Image(systemName: "antenna.radiowaves.left.and.right.slash")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(IslandStyle.faint)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func headline(_ roster: NotchSessionRoster) -> String {
        if roster.waiting > 0 { return roster.waiting == 1 ? "Needs you" : "\(roster.waiting) need you" }
        if roster.failed > 0 { return "\(roster.failed) failed" }
        if roster.finished > 0 { return "\(roster.finished) \(IslandStyle.replyLabel.lowercased())" }
        if roster.working > 0 { return "\(roster.working) working" }
        return roster.rows.count == 1 ? "Idle" : "\(roster.rows.count) idle"
    }

    private static func dotLimit(availableWidth: CGFloat, showHeadline: Bool, totalRows: Int) -> Int {
        guard totalRows > 0 else { return 0 }
        if !showHeadline {
            return totalRows <= 3 ? 3 : 0
        }
        // Badge (18) + spacing (7) + spacing before headline (7) + headline (~62) = 94 pt.
        let dotBudget = availableWidth - 94
        if totalRows <= 3 && dotBudget >= 20 {
            return min(3, max(1, Int((dotBudget + 3.5) / 12.5)))
        }
        // Reserve ~14 pt for the "+N" overflow counter when truncating the dot strip.
        let fitWithOverflow = Int((dotBudget - 14 + 3.5) / 12.5)
        if fitWithOverflow >= totalRows { return min(6, totalRows) }
        return max(0, min(6, fitWithOverflow))
    }
}

/// Compact rows keep the mark and percentage. Wider modes add the gauge.
private struct NotchRightWing: View {
    let quota: NotchQuotaSummary
    let roster: NotchSessionRoster?
    let wide: Bool
    let availableWidth: CGFloat
    let menuBarHeight: CGFloat

    var body: some View {
        let providers = quota.wingProviders(activeAgentTypes: roster?.rows.map(\.agentType) ?? [])
        let wideQuota = wide && availableWidth >= 112
        let tightVertical = providers.count > 1 && menuBarHeight <= 26
        Group {
            if !wide, let roster, roster.waiting > 0, roster.finished > 0 {
                Label("\(roster.finished)", systemImage: "bubble.left.fill")
                    .font(.system(size: 11, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(IslandStyle.replied)
            } else if !providers.isEmpty {
                VStack(alignment: .trailing, spacing: tightVertical ? 0.5 : 2) {
                    ForEach(providers) { provider in
                        if let window = provider.summaryWindow {
                            NotchQuotaLine(provider: provider.agentType, window: window,
                                           wide: wideQuota, tightVertical: tightVertical, compact: !wide)
                        }
                    }
                }
                .transition(.opacity)
            } else if let roster, !roster.rows.isEmpty {
                HStack(spacing: 4) {
                    Text("\(roster.rows.count)")
                        .font(.system(size: 12, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(IslandStyle.subtext)
                        .contentTransition(.numericText(value: Double(roster.rows.count)))
                    Image(systemName: "square.stack")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(IslandStyle.faint)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText(providers))
    }

    private func accessibilityText(_ providers: [NotchQuotaProvider]) -> String {
        providers.compactMap { provider in
            provider.summaryWindow.map { "\(provider.title) \($0.label) \(Int($0.usedPercent.rounded())) percent used" }
        }.joined(separator: ", ")
    }
}

/// One half-height quota row: creature, bar, percentage.
private struct NotchQuotaLine: View {
    let provider: String
    let window: NotchQuotaWindow
    let wide: Bool
    let tightVertical: Bool
    let compact: Bool

    var body: some View {
        if compact {
            HStack(spacing: 2) {
                icon.fixedSize()
                NotchPercent(window: window, size: 9, compact: true)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        } else {
            ViewThatFits(in: .horizontal) {
                line(showBar: true)
                line(showBar: false)
                icon
            }
        }
    }

    private var icon: some View {
        let size: CGFloat = compact || tightVertical ? 10 : (wide ? 11.5 : 10.5)
        return SessionCreatureIcon(agentType: provider, tint: SessionBrand.color(for: provider),
                                   size: size, contentInset: 0)
    }

    private func line(showBar: Bool) -> some View {
        let percentSize: CGFloat = tightVertical ? 9 : (wide ? 10.5 : 9.5)
        return HStack(spacing: wide ? 5 : 3.5) {
            icon
            if showBar && wide {
                Text(window.label)
                    .font(.system(size: tightVertical ? 8 : 8.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(IslandStyle.subtext)
                    .frame(width: 20, alignment: .leading)
            }
            if showBar {
                NotchQuotaBar(window: window, height: wide && !tightVertical ? 4 : 3.5)
                    .frame(width: wide ? 34 : 18)
            }
            NotchPercent(window: window, size: percentSize)
                .frame(minWidth: wide ? 30 : 24, alignment: .trailing)
        }
    }
}

private struct NotchPercent: View {
    let window: NotchQuotaWindow
    let size: CGFloat
    var compact = false

    var body: some View {
        Text("\(Int(window.usedPercent.rounded()))%")
            .font(.system(size: size, weight: .bold))
            .monospacedDigit()
            .foregroundStyle(window.dimmed ? IslandStyle.subtext : UsageSeverity.color(window.usedPercent))
            .contentTransition(.numericText(value: window.usedPercent))
            .lineLimit(1)
            .minimumScaleFactor(compact ? 0.65 : 1)
            .fixedSize(horizontal: !compact, vertical: true)
    }
}

// MARK: - Building blocks

/// An agent mark inside a ring that carries its state: a cyan arc that
/// travels while working, an amber ring that breathes while it needs you.
struct NotchAgentBadge: View {
    let agentType: String?
    let state: AgentConnectionState?
    let size: CGFloat
    let reduceMotion: Bool

    var body: some View {
        ZStack {
            Circle().stroke(IslandStyle.hairline, lineWidth: 1.5)
            ring
            SessionCreatureIcon(agentType: agentType, tint: SessionBrand.color(for: agentType),
                                size: size * 0.62, contentInset: 0.5)
        }
        .frame(width: size, height: size)
    }

    /// Only amber moves (DESIGN.md §2.7, §10). Working is a static cyan arc: a
    /// spinner would animate for as long as any agent works, which is most of
    /// the day, and would compete with the one signal that should.
    @ViewBuilder
    private var ring: some View {
        if state?.isAwaiting == true {
            if reduceMotion {
                Circle().stroke(IslandStyle.awaiting, lineWidth: 1.8)
            } else {
                TimelineView(.animation(minimumInterval: 1 / 30)) { context in
                    Circle().stroke(IslandStyle.awaiting, lineWidth: 1.8)
                        .opacity(IslandStyle.Motion.pulseOpacity(at: context.date))
                }
            }
        } else if state?.isActive == true {
            Circle()
                .trim(from: 0, to: 0.7)
                .stroke(IslandStyle.working, style: .init(lineWidth: 1.8, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
    }
}

/// One dot per live session, ranked like the list. Only waiting dots pulse.
private struct NotchSessionDots: View {
    let roster: NotchSessionRoster
    let limit: Int
    let reduceMotion: Bool

    var body: some View {
        let shown = roster.rows.prefix(limit)
        HStack(spacing: 3.5) {
            ForEach(Array(shown), id: \.id) { row in
                dot(NotchSessionRoster.state(row), finished: roster.isFinished(row), failed: roster.isFailed(row))
                    .transition(.scale.combined(with: .opacity))
            }
            if roster.rows.count > limit {
                Text("+\(roster.rows.count - limit)")
                    .font(.system(size: 9, weight: .bold))
                    .monospacedDigit()
                    .foregroundStyle(IslandStyle.subtext)
                    .fixedSize()
            }
        }
        .animation(IslandStyle.Motion.reorder, value: roster.rows.map(\.id))
    }

    @ViewBuilder
    private func dot(_ state: AgentConnectionState?, finished: Bool, failed: Bool) -> some View {
        let color = failed ? DesignTokens.UI.error : finished ? IslandStyle.replied : IslandStyle.color(state)
        if state?.isAwaiting == true, !reduceMotion {
            TimelineView(.animation(minimumInterval: 1 / 30)) { context in
                Capsule().fill(color).opacity(IslandStyle.Motion.pulseOpacity(at: context.date)).frame(width: 5, height: 5)
            }
            .frame(width: 5, height: 5)
        } else if state?.isActive == true {
            // Working sessions read as a short bar so they stand out from idle dots
            // without using brightness.
            Capsule().fill(color).frame(width: 9, height: 5)
        } else {
            Capsule().fill(color.opacity(0.7)).frame(width: 5, height: 5)
        }
    }
}

private struct NotchQuotaBar: View {
    let window: NotchQuotaWindow
    var height: CGFloat = 5

    var body: some View {
        let color = window.dimmed ? IslandStyle.faint : UsageSeverity.color(window.usedPercent)
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(IslandStyle.card)
                Capsule()
                    .fill(LinearGradient(colors: [color.opacity(0.65), color], startPoint: .leading, endPoint: .trailing))
                    .frame(width: max(height, proxy.size.width * window.fraction))
                    .animation(IslandStyle.Motion.gauge, value: window.fraction)
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

// MARK: - Peek

private struct NotchPeekRow: View {
    let roster: NotchSessionRoster?
    let quota: NotchQuotaSummary

    var body: some View {
        HStack(spacing: 12) {
            if let roster, let lead = roster.lead {
                let state = NotchSessionRoster.state(lead)
                HStack(spacing: 6) {
                    Text(roster.distinctTitle(lead))
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(1)
                    Text(roster.isFailed(lead) ? "Failed" : roster.isFinished(lead) ? IslandStyle.replyLabel : state?.sessionWords.label ?? "Offline")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(roster.isFailed(lead) ? DesignTokens.UI.error : roster.isFinished(lead) ? IslandStyle.replied : IslandStyle.color(state))
                        .lineLimit(1)
                        .fixedSize()
                }
                .layoutPriority(1)
            } else {
                Text(roster == nil ? "Waiting for the session list" : "No live sessions")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(IslandStyle.subtext)
            }
            Spacer(minLength: 4)
            if let window = quota.headline {
                SessionCreatureIcon(agentType: window.provider, tint: SessionBrand.color(for: window.provider),
                                    size: 11, contentInset: 0)
                Group {
                    if let note = window.note {
                        Text("\(window.label) · \(note)")
                    } else if let reset = formatResetTime(window.resetsAt) {
                        Text("\(window.label) resets in \(reset)")
                    }
                }
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(IslandStyle.subtext)
                .lineLimit(1)
            }
            Image(systemName: "chevron.down")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(IslandStyle.faint)
        }
    }
}

// MARK: - Alert

private struct NotchAlertCard: View {
    let alert: NotchAlert
    let reduceMotion: Bool

    var body: some View {
        let needsYou = alert.kind == .needsYou
        let failed = alert.kind == .failed
        let resultColor = failed ? DesignTokens.UI.error : DesignTokens.UI.ok
        HStack(spacing: 11) {
            NotchAgentBadge(agentType: alert.agentType, state: needsYou ? alert.state : nil,
                            size: 30, reduceMotion: reduceMotion)
                .overlay(alignment: .bottomTrailing) {
                    if !needsYou {
                        Image(systemName: failed ? "exclamationmark.circle.fill" : "bubble.left.circle.fill")
                            .font(.system(size: 11, weight: .bold))
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(IslandStyle.surface, resultColor)
                            .offset(x: 3, y: 3)
                            .transition(.scale)
                    }
                }
            VStack(alignment: .leading, spacing: 2) {
                Text(alert.title)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                Text(alert.detail ?? (needsYou ? alert.state?.sessionWords.label ?? "Needs you" : "Finished its turn"))
                    .font(.system(size: 11))
                    .foregroundStyle(IslandStyle.subtext)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            Text(needsYou ? (alert.state?.sessionWords.short ?? "RESPOND") : failed ? "FAILED" : IslandStyle.replyLabel.uppercased())
                .font(.system(size: 10, weight: .bold))
                .kerning(0.4)
                .foregroundStyle(needsYou ? IslandStyle.awaiting : resultColor)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Capsule().fill((needsYou ? IslandStyle.awaiting : resultColor).opacity(0.16)))
                .fixedSize()
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the session")
    }
}

/// What is being asked and the buttons that answer it, inside the island.
private struct NotchAnswerBlock: View {
    let session: SessionInfo
    let prompt: IslandPrompt
    @ObservedObject var controller: NotchSessionPanel

    var body: some View {
        let question = session.question ?? ""
        VStack(alignment: .leading, spacing: 6) {
            // Scrolls rather than truncates: the whole command is what a press approves.
            ScrollView(.vertical) {
                Text(question)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(IslandStyle.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(6)
            }
            .frame(height: 62)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(IslandStyle.card))
            Text(session.questionDetail?.split(separator: "\n").first.map(String.init) ?? " ")
                .font(.system(size: 9.5))
                .foregroundStyle(IslandStyle.subtext)
                .lineLimit(1)
                .help(session.questionDetail ?? "")
            if let sent = controller.decisions.sentAt(prompt) {
                TimelineView(.explicit([sent, sent.addingTimeInterval(5)])) { _ in
                    Text(controller.decisions.message(prompt, at: Date()))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(IslandStyle.subtext)
                        .frame(height: 26)
                }
            } else {
                HStack(spacing: 6) {
                    ForEach(AttentionAnswer.quickOptions(session)) { option in
                        Button {
                            controller.answer(prompt, index: option.index)
                        } label: {
                            let color = AttentionAnswer.isDeny(option) ? DesignTokens.UI.error : DesignTokens.UI.ok
                            Text(option.label)
                                .font(.system(size: 11.5, weight: .semibold))
                                .lineLimit(1)
                                .foregroundStyle(color)
                                .frame(maxWidth: .infinity)
                                .frame(height: 26)
                                .background(Capsule().fill(color.opacity(0.18)))
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .overlay {
                            if controller.keyboard?.choice == option.index {
                                Capsule().strokeBorder(IslandStyle.text, lineWidth: 2)
                            }
                        }
                        .accessibilityAddTraits(controller.keyboard?.choice == option.index ? .isSelected : [])
                    }
                }
            }
        }
    }
}

// MARK: - Recent work

private struct IslandMore: View {
    let remaining: Int
    let showing: Bool
    let action: () -> Void

    var body: some View {
        if showing || remaining > 0 {
            Button(action: action) {
                HStack(spacing: 3) {
                    Text(showing ? "Less" : "+\(remaining) more")
                    Image(systemName: showing ? "chevron.up" : "chevron.down")
                }
                .font(.system(size: 10, weight: .medium))
                .padding(.horizontal, 6)
                .frame(height: 20)
                .background(IslandStyle.card, in: Capsule())
            }
            .buttonStyle(.plain)
            .fixedSize()
        }
    }
}

private struct IslandWorkText: View {
    let value: String
    let request: Bool
    var weight: NSFont.Weight = .regular
    @State private var width: CGFloat = 0

    var body: some View {
        let font = NSFont.systemFont(ofSize: 12, weight: weight)
        let text = width > 0 ? IslandWorkSummary.compact(value, request: request) {
            ($0 as NSString).size(withAttributes: [.font: font]).width <= width - 2
        } : " "
        Text(verbatim: text)
            .font(Font(font))
            .lineLimit(1)
            .minimumScaleFactor(0.9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded(.down) } action: { width = $0 }
    }
}

private struct IslandWorkLines: View {
    let source: IslandWorkSummary
    let capture: Bool
    private struct Layout: Equatable {
        let source: IslandWorkSummary
        let width: CGFloat
        let capture: Bool
    }
    @State private var textWidth: CGFloat = 0
    @State private var refined: (layout: Layout, lines: IslandWorkSummary)?
    nonisolated private static let pointSize: CGFloat = 12

    var body: some View {
        let layout = Layout(source: source, width: textWidth, capture: capture)
        let lines = refined.flatMap { $0.layout == layout ? $0.lines : nil } ?? source
        VStack(alignment: .leading, spacing: 4) {
            line("Request", request: true, lines.request ?? String(localized: "Request unavailable"), IslandStyle.working)
                .help(source.request ?? "")
            line("Reply", request: false, lines.reply ?? String(localized: "No recorded reply"), IslandStyle.subtext)
                .help(source.reply ?? "")
        }
        .task(id: layout) {
            refined = nil
            guard layout.width > 0, !capture,
                  ["auto", "appleIntelligence"].contains(AppPreferences.shared.timelineSummaryProvider) else { return }
            let summary = await source.refined(fits: { text in
                let font = NSFont.systemFont(ofSize: Self.pointSize)
                return (text as NSString).size(withAttributes: [.font: font]).width <= layout.width - 2
            }) { text, request in
                await TimelineSummarizer.islandLine(text, request: request)
            }
            guard !Task.isCancelled else { return }
            refined = (layout, summary)
        }
    }

    private func line(_ title: LocalizedStringKey, request: Bool, _ value: String, _ tint: Color) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 11, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 50, alignment: .leading)
            IslandWorkText(value: value, request: request)
                .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded(.down) } action: { textWidth = $0 }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct NotchRecentWork: View {
    @ObservedObject var controller: NotchSessionPanel
    @ObservedObject var daemonService: DaemonService
    /// A pinned capture feed's port. Recent Work fetches over HTTP rather than
    /// from the feed, so without this a launch recording read this machine's
    /// own daemon and put real task titles on camera.
    var captureFeedPort: Int?
    @State private var rows: [ApmeActivityHistory.Row]?
    @State private var unavailable = false
    @State private var expanded: String?
    @State private var reviewOnly = false
    @State private var recoveredReply: (id: String, text: String)?

    private struct Owner: Equatable {
        let port: Int
        let generation: UInt64
        let capture: Bool
    }

    private var owner: Owner {
        Owner(port: captureFeedPort ?? Int(daemonService.port), generation: daemonService.islandReceiverGeneration,
              capture: captureFeedPort != nil)
    }

    var body: some View {
        let work = rows ?? []
        let review = work.filter(\.needsReview)
        let filtered = reviewOnly && !review.isEmpty ? review : work
        let limit = controller.content.workLimit
        VStack(spacing: 4) {
            HStack(spacing: 8) {
                IslandStyle.kicker(String(localized: "Recent Work"))
                Text("24h · \(work.count)\(work.count >= 500 ? "+" : "")")
                    .foregroundStyle(IslandStyle.subtext)
                Spacer()
                if !review.isEmpty {
                    Button {
                        reviewOnly.toggle()
                        expanded = nil
                    } label: {
                        Text(reviewOnly ? "Show all" : "\(review.count) to review")
                            .foregroundStyle(IslandStyle.awaiting)
                    }.buttonStyle(.plain)
                }
                IslandMore(remaining: filtered.count - limit, showing: controller.moreWork) {
                    expanded = nil
                    controller.toggleWork()
                }
            }
            .font(.system(size: 11, weight: .medium))
            .padding(.horizontal, 5)
            .frame(height: 20)
            if work.isEmpty {
                Text(unavailable ? "Work history unavailable" : rows == nil ? "Loading work…" : "No tasks closed in the last 24 hours")
                    .font(.system(size: 12))
                    .foregroundStyle(IslandStyle.subtext)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(filtered.prefix(limit), id: \.islandID) { row in
                            workRow(row)
                        }
                    }
                }
            }
        }
        .onChange(of: filtered.count, initial: true) { _, count in
            controller.updateWorkLayout(count: count, detail: expanded != nil)
        }
        .onChange(of: expanded) { _, id in
            controller.updateWorkLayout(count: filtered.count, detail: id != nil)
        }
        .task(id: owner) {
            let source = owner
            rows = nil
            expanded = nil
            reviewOnly = false
            while !Task.isCancelled {
                let snapshot = source.port > 0 ? await ApmeActivityHistory.fetchSnapshot(
                    port: source.port, token: source.capture ? "" : AuthManager.shared.token, recent: true) : nil
                guard !Task.isCancelled, source == owner else { return }
                unavailable = snapshot == nil
                // Keep the capture feed independent of the real handover cache in both directions.
                rows = snapshot.map {
                    source.capture ? MenuBarActivityGlance.recentWork(from: $0) : daemonService.recentIslandWork($0)
                }
                if rows?.contains(where: \.needsReview) != true { reviewOnly = false }
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
        .task(id: expanded) {
            recoveredReply = nil
            guard !owner.capture, let id = expanded, let row = rows?.first(where: { $0.islandID == id }),
                  row.reply == nil, row.agentType == "codex-cli",
                  let turn = row.turnUsage?.last, turn.count == 4,
                  let text = await CodexRolloutResponseReader.islandReply(session: row.sessionId, start: turn[0], end: turn[1]),
                  !Task.isCancelled, expanded == id else { return }
            recoveredReply = (id, text)
        }
    }

    private func workRow(_ row: ApmeActivityHistory.Row) -> some View {
        let open = expanded == row.islandID
        let reply = row.reply ?? (recoveredReply?.id == row.islandID ? recoveredReply?.text : nil)
        return Button {
            expanded = open ? nil : row.islandID
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                let request = row.request ?? (row.result == nil ? row.task : nil)
                let summary = IslandWorkSummary(request: request, reply: reply)
                HStack(spacing: 6) {
                    if open {
                        Text(row.projectName ?? row.agentType)
                            .font(.system(size: 12, weight: .semibold))
                            .lineLimit(1)
                    } else {
                        IslandWorkText(value: summary.request ?? String(localized: "Request unavailable"),
                                       request: true, weight: .semibold)
                    }
                    Spacer(minLength: 2)
                    Text(row.islandEvaluation)
                        .foregroundStyle(row.needsReview ? IslandStyle.awaiting : IslandStyle.subtext)
                        .fixedSize()
                    Image(systemName: open ? "chevron.up" : "chevron.down")
                }
                if open {
                    IslandWorkLines(source: summary, capture: owner.capture)
                } else {
                    IslandWorkText(value: summary.reply ?? IslandWorkSummary(request: nil, reply: row.result).reply
                                   ?? String(localized: "No recorded result"), request: false)
                        .foregroundStyle(IslandStyle.subtext)
                }
                HStack(spacing: 6) {
                    Text([open ? nil : row.projectName, row.agentType, open ? row.modelId : nil].compactMap { $0 }.joined(separator: " · "))
                        .lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 2)
                    Text(row.islandTokens(detail: open)).fixedSize()
                    if let end = row.endedAt {
                        Text(Date(timeIntervalSince1970: Double(end) / 1000), style: .relative)
                    }
                }
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(IslandStyle.subtext)
            }
            .font(.system(size: 11))
            .foregroundStyle(IslandStyle.text)
            .padding(.horizontal, 9).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
            .background(IslandStyle.card, in: RoundedRectangle(cornerRadius: 9))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Expanded

private struct NotchExpandedBody: View {
    let roster: NotchSessionRoster?
    let quota: NotchQuotaSummary
    let stateHolder: AgentStateHolder
    let daemonService: DaemonService
    @ObservedObject var controller: NotchSessionPanel
    @State private var pending: AttentionSessionReference?

    private var recentWorkCapturePort: Int? {
        #if DEBUG
        // A malformed pin must not fall back to the local daemon.
        return stateHolder.isCaptureFeedPinned ? (stateHolder.captureFeedPort ?? 0) : nil
        #else
        return nil
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let prompt = controller.selectedPrompt {
                if let roster, let row = prompt.resolve(in: roster) {
                    HStack {
                        NotchAgentBadge(agentType: row.agentType, state: NotchSessionRoster.state(row),
                                        size: 18, reduceMotion: true)
                        Text(roster.distinctTitle(row))
                            .font(.system(size: 12, weight: .semibold))
                            .lineLimit(1)
                        Spacer()
                        NotchPillButton(title: "Open", systemImage: "arrow.up.right") {
                            navigate(to: prompt.reference)
                        }
                        .disabled(pending != nil)
                    }
                    NotchAnswerBlock(session: row, prompt: prompt, controller: controller)
                        .id(prompt)
                        .frame(height: NotchContentMetrics.answerHeight)
                } else {
                    Text(roster == nil ? "Waiting for a current session list" : "Request changed or ended. Choose another request below.")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(IslandStyle.subtext)
                }
            } else {
                if controller.introducing { NotchIntroductionCard(controller: controller) }
                quotaCards
            }
            HStack(spacing: 8) {
                IslandStyle.kicker(String(localized: "Sessions"))
                if let roster {
                    counts(roster).lineLimit(1)
                    if controller.content.showsRecentWork && !controller.showingOlder {
                        IslandMore(remaining: roster.visibleRows(showingOlder: false).count - controller.content.sessionLimit,
                                   showing: controller.moreSessions, action: controller.toggleSessions)
                    }
                }
                Spacer()
                NotchPillButton(title: "Dashboard", systemImage: "macwindow", action: controller.openDashboard)
                NotchPillButton(title: nil, systemImage: "slider.horizontal.3", action: controller.showControlTower)
                    .help("Control Tower")
                    .accessibilityLabel("Control Tower")
                NotchPillButton(title: nil, systemImage: "gearshape", action: controller.showIslandSettings)
                    .help("Island Settings")
                    .accessibilityLabel("Island Settings")
            }
            .padding(.horizontal, 4)
            ScrollViewReader { proxy in
                sessionList
                    .onChange(of: controller.keyboard?.reference, initial: true) { _, ref in
                        if let ref { proxy.scrollTo(ref, anchor: .center) }
                    }
            }
            if controller.content.showsRecentWork {
                NotchRecentWork(controller: controller, daemonService: daemonService,
                                captureFeedPort: recentWorkCapturePort)
                    .frame(height: controller.content.workHeight)
            }
            if controller.keyboard != nil {
                Text("↑↓ or 1–5 Select    ↩ Open    Tab Choices    Space Answer    Esc Close")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(IslandStyle.subtext)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                    .frame(height: 14)
            }
        }
    }

    private func counts(_ roster: NotchSessionRoster) -> some View {
        HStack(spacing: 8) {
            if roster.waiting > 0 { count(roster.waiting, "waiting", IslandStyle.awaiting) }
            if roster.failed > 0 { count(roster.failed, "failed", DesignTokens.UI.error) }
            if roster.finished > 0 { count(roster.finished, IslandStyle.replyLabel.lowercased(), IslandStyle.replied) }
            if roster.working > 0 { count(roster.working, "working", IslandStyle.working) }
            if roster.idle > 0 { count(roster.idle, "idle", IslandStyle.idle) }
        }
    }

    private func count(_ value: Int, _ label: String, _ color: Color) -> some View {
        HStack(spacing: 3) {
            Circle().fill(color).frame(width: 5, height: 5)
            Text("\(value) \(label)")
        }
        .font(.system(size: 10, weight: .medium))
        .foregroundStyle(IslandStyle.subtext)
    }

    @ViewBuilder
    private var quotaCards: some View {
        if !quota.isEmpty {
            HStack(alignment: .top, spacing: 8) {
                ForEach(quota.providers.prefix(3)) { provider in
                    NotchQuotaCard(provider: provider)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var sessionList: some View {
        if let roster, !roster.rows.isEmpty {
            ScrollView {
                LazyVStack(spacing: NotchContentMetrics.rowSpacing) {
                    ForEach(Array(roster.visibleRows(showingOlder: controller.showingOlder).prefix(controller.content.sessionLimit).enumerated()),
                            id: \.element.id) { index, session in
                        let reference = AttentionSessionReference(endpoint: roster.endpoint, sessionID: session.id)
                        HStack(spacing: 6) {
                            NotchSessionRow(session: session, roster: roster, reference: reference,
                                            daemonService: daemonService, busy: pending == reference) {
                                navigate(to: reference)
                            } viewDashboard: {
                                navigate(to: reference, dashboardOnly: true)
                            } markSeen: {
                                controller.markSeen(reference)
                            }
                            .disabled(pending != nil)
                            if let prompt = IslandPrompt(session, in: roster), prompt != controller.selectedPrompt {
                                NotchPillButton(title: "Review", systemImage: "text.bubble") {
                                    controller.select(prompt)
                                }
                                .disabled(pending != nil)
                            }
                        }
                        .id(reference)
                        .overlay {
                            if controller.keyboard?.reference == reference {
                                RoundedRectangle(cornerRadius: 10)
                                    .strokeBorder(IslandStyle.text, lineWidth: 2)
                                    .allowsHitTesting(false)
                            }
                        }
                        .accessibilityAddTraits(controller.keyboard?.reference == reference ? .isSelected : [])
                        .transition(.opacity.combined(with: .offset(y: 8)))
                        .animation(IslandStyle.Motion.rowArrival.delay(0.03 * Double(min(index, 6))),
                                   value: roster.rows.count)
                    }
                    if roster.olderCount > 0 && controller.keyboard == nil {
                        olderLine(roster.olderCount)
                    }
                    if controller.selectedPrompt != nil { quotaCards }
                }
            }
            .scrollIndicators(.never)
            .scrollContentBackground(.hidden)
        } else {
            VStack(spacing: 6) {
                Image(systemName: roster == nil ? "antenna.radiowaves.left.and.right.slash" : "water.waves")
                    .font(.system(size: 18, weight: .medium))
                Text(roster == nil ? "Waiting for a current session list" : "No live sessions")
                    .font(.system(size: 11.5, weight: .medium))
            }
            .foregroundStyle(IslandStyle.subtext)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func olderLine(_ count: Int) -> some View {
        Button(action: controller.toggleOlder) {
            HStack(spacing: 4) {
                Text(controller.showingOlder ? "Hide older idle sessions" : "\(count) older idle sessions")
                Image(systemName: controller.showingOlder ? "chevron.up" : "chevron.down")
                    .font(.system(size: 8, weight: .bold))
            }
            .font(.system(size: 10.5, weight: .medium))
            .foregroundStyle(IslandStyle.subtext)
            .frame(maxWidth: .infinity)
            .frame(height: NotchContentMetrics.olderLineHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func navigate(to reference: AttentionSessionReference, dashboardOnly: Bool = false) {
        guard pending == nil else { return }
        controller.markSeen(reference)
        pending = reference
        // Opening a window can close the island before the route reaches the Dashboard.
        Task { @MainActor in
            defer { pending = nil }
            if dashboardOnly {
                await NotchSessionDestination.showInDashboard(reference, dismiss: controller.dismiss)
            } else {
                await NotchSessionDestination.navigate(
                    reference, stateHolder: stateHolder, daemonService: daemonService, dismiss: controller.dismiss)
            }
        }
    }
}

struct NotchPillButton: View {
    let title: String?
    let systemImage: String
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: systemImage)
                if let title { Text(title) }
            }
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(hovered ? IslandStyle.text : IslandStyle.subtext)
            .padding(.horizontal, title == nil ? 6 : 8)
            .frame(height: 20)
            .background(Capsule().fill(hovered ? IslandStyle.cardHover : IslandStyle.card))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
    }
}

private struct NotchQuotaCard: View {
    let provider: NotchQuotaProvider

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 5) {
                SessionCreatureIcon(agentType: provider.agentType, tint: SessionBrand.color(for: provider.agentType),
                                    size: 13, contentInset: 0.5)
                Text(provider.title).font(.system(size: 11, weight: .semibold))
                Spacer(minLength: 0)
            }
            ForEach(provider.windows) { window in
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 4) {
                        Text(window.label)
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                            .foregroundStyle(IslandStyle.subtext)
                        Spacer(minLength: 2)
                        Text("\(Int(window.usedPercent.rounded()))%")
                            .font(.system(size: 11, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(window.dimmed ? IslandStyle.subtext : UsageSeverity.color(window.usedPercent))
                            .contentTransition(.numericText(value: window.usedPercent))
                    }
                    NotchQuotaBar(window: window)
                    if let note = window.note ?? (window.dimmed ? nil : formatResetTime(window.resetsAt).map { "resets in \($0)" }) {
                        Text(note)
                            .font(.system(size: 9))
                            .foregroundStyle(IslandStyle.subtext)
                            .lineLimit(1)
                    }
                }
            }
        }
        .padding(9)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(IslandStyle.card))
        .accessibilityElement(children: .combine)
    }
}

private struct NotchSessionRow: View {
    let session: SessionInfo
    let roster: NotchSessionRoster
    let reference: AttentionSessionReference
    @ObservedObject var daemonService: DaemonService
    let busy: Bool
    let open: () -> Void
    let viewDashboard: () -> Void
    let markSeen: () -> Void
    /// nil until resolved; `.some(nil)` when the session has nowhere to open.
    @State private var destinationTitle: String??
    @State private var hovered = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let state = NotchSessionRoster.state(session)
        let finished = roster.isFinished(session)
        let failed = roster.isFailed(session)
        let chip = failed ? DesignTokens.UI.error : finished ? IslandStyle.replied : IslandStyle.color(state)
        let linked = destinationTitle.flatMap { $0 } != nil
        // A click can beat the label lookup. Navigation verifies the live
        // destination itself. A resolved row with no destination stays inert.
        Button(action: { if linked || destinationTitle == nil { open() } }) {
            HStack(spacing: 10) {
                NotchAgentBadge(agentType: session.agentType, state: state, size: 26, reduceMotion: reduceMotion)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(roster.distinctTitle(session))
                            .font(.system(size: 12.5, weight: .semibold))
                            .lineLimit(1)
                        Text(failed ? "FAILED" : finished ? IslandStyle.replyLabel.uppercased() : state?.sessionWords.short ?? "OFFLINE")
                            .font(.system(size: 8.5, weight: .bold))
                            .kerning(0.4)
                            .foregroundStyle(chip)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(Capsule().fill(chip.opacity(0.15)))
                            .fixedSize()
                        if let age = roster.age(session) {
                            Text(age)
                                .font(.system(size: 10))
                                .monospacedDigit()
                                .foregroundStyle(IslandStyle.subtext)
                                .fixedSize()
                                .accessibilityLabel("Last active \(age)")
                        } else if let progress = roster.lastProgress(session) {
                            Text(progress.age)
                                .font(.system(size: 10))
                                .monospacedDigit()
                                .foregroundStyle(IslandStyle.subtext)
                                .fixedSize()
                                .help("\(progress.source) · \(progress.age)")
                                .accessibilityLabel("\(progress.source) · \(progress.age)")
                        }
                    }
                    Text(roster.reportsNoProgress(session) ? "No progress signal" :
                         (state?.isAwaiting == true ? subtitle(state) : roster.ciReceipt(session) ?? subtitle(state)))
                        .font(.system(size: 10.5))
                        .foregroundStyle(state?.isAwaiting == true ? IslandStyle.text.opacity(0.85) : IslandStyle.subtext)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if busy {
                    ProgressView().controlSize(.mini)
                } else if let title = destinationTitle.flatMap({ $0 }) {
                    HStack(spacing: 3) {
                        Text(title)
                        Image(systemName: "chevron.right")
                    }
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(hovered ? IslandStyle.text : IslandStyle.faint)
                }
            }
            .padding(.horizontal, 8)
            .frame(height: NotchContentMetrics.rowHeight)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(hovered && linked ? IslandStyle.cardHover : IslandStyle.card)
                    .overlay {
                        if state?.isAwaiting == true {
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .stroke(IslandStyle.awaiting.opacity(0.35), lineWidth: 1)
                        }
                    })
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { inside in withAnimation(.easeOut(duration: IslandStyle.Motion.fast)) { hovered = inside } }
        .contextMenu {
            Button("View in Dashboard", action: viewDashboard)
            if finished { Button("Mark as Read", action: markSeen) }
        }
        .accessibilityHint(destinationTitle.flatMap { $0 } ?? "")
        .task(id: RowLookup(reference: reference, generation: daemonService.islandReceiverGeneration)) {
            destinationTitle = nil
            let destination = await NotchSessionDestination.resolve(reference, daemonService: daemonService)
            if !Task.isCancelled { destinationTitle = .some(destination?.title) }
        }
    }

    private struct RowLookup: Equatable {
        let reference: AttentionSessionReference
        let generation: UInt64
    }

    private func subtitle(_ state: AgentConnectionState?) -> String {
        if state?.isAwaiting == true, let question = session.questionSummary ?? session.question, !question.isEmpty { return question }
        if let request = roster.request(session) {
            guard state?.isActive == true, let tool = session.currentTool, !tool.isEmpty else { return request }
            return "\(tool) · \(request)"
        }
        var parts = [displayAgentLabel(session.agentType)]
        if let model = session.modelName, !model.isEmpty { parts.append(displayShortModelName(model, maxLength: 18)) }
        if state?.isActive == true, let tool = session.currentTool, !tool.isEmpty { parts.append(tool) }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Local practice

struct IslandPracticeButton: View {
    @ObservedObject var preferences: AppPreferences
    @State private var practicing = false

    var body: some View {
        Button("Try Session Island…", systemImage: "rectangle.topthird.inset.filled") {
            practicing = true
        }
        .sheet(isPresented: $practicing) {
            IslandPractice(initialDisplay: preferences.islandDisplayID) { display in
                preferences.islandDisplayID = display.id
                preferences.islandMode = .always
            }
        }
        .disabled(preferences.islandPresentationMode)
    }
}

/// No state holder, daemon or session destination. The only output is an
/// explicit request to use a display after inspecting the sample.
private struct IslandPractice: View {
    let initialDisplay: String
    let useDisplay: (IslandDisplay) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var displays = IslandDisplay.connected
    @State private var displayID = ""
    @State private var round = 0

    private var display: IslandDisplay? { displays.first { $0.id == displayID } }

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s4) {
            Text("Try Session Island").font(.title2.bold())
            Text("Practice with two sample sessions. Your agents won’t receive any commands.")
                .foregroundStyle(.secondary)
            Picker("Preview on", selection: $displayID) {
                ForEach(displays) { display in Text(verbatim: display.name).tag(display.id) }
            }
            IslandPracticeStage(notched: display?.physical != nil).id(round)
            HStack {
                Button("Start over") { round += 1 }
                Spacer()
                Button("Close") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Always show on this display") {
                    guard let display else { return }
                    useDisplay(display)
                    dismiss()
                }
                .buttonStyle(.borderedProminent)
                .disabled(display == nil)
            }
        }
        .frame(width: 480, alignment: .leading)
        .padding(DesignTokens.Spacing.s6)
        .onAppear { displayID = displays.first { $0.id == initialDisplay }?.id ?? displays.first?.id ?? "" }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            displays = IslandDisplay.connected
            if display == nil { displayID = displays.first?.id ?? "" }
        }
    }
}

/// The sample island on its own, for the practice sheet and onboarding: the
/// same silhouette, badges and colours as the live island, with two invented
/// sessions that never reach an agent.
struct IslandPracticeStage: View {
    /// Leaves room for the camera housing when the target display has one.
    let notched: Bool
    @State private var expanded = false
    @State private var answer: Bool?

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s3) {
            VStack(spacing: 0) {
                Button {
                    expanded.toggle()
                } label: {
                    HStack(spacing: 10) {
                        NotchAgentBadge(agentType: "claude-code", state: answer == nil ? .awaitingPermission : .processing,
                                        size: 18, reduceMotion: true)
                        Text(answer == nil ? "1 waiting" : "2 working")
                        Color.clear.frame(width: notched ? 116 : 8)
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                    }
                    .font(.system(size: 12, weight: .semibold))
                    .padding(.horizontal, 20)
                    .frame(height: 34)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Open or close the sample session list")
                if expanded {
                    VStack(alignment: .leading, spacing: 10) {
                        sampleRow("API · Claude Code", agent: "claude-code", waiting: answer == nil)
                        if let answer {
                            Text(answer ? "Allowed once. Claude Code is working." : "Declined. Claude Code is revising its plan.")
                                .foregroundStyle(IslandStyle.subtext)
                        } else {
                            Text("Update the API documentation?")
                            HStack {
                                Button("Allow once") { answer = true }
                                Button("Deny") { answer = false }
                            }
                            .buttonStyle(.bordered)
                        }
                        Divider()
                        sampleRow("Website · Codex", agent: "codex-cli", waiting: false)
                    }
                    .padding(DesignTokens.Spacing.s4)
                    .frame(width: 414)
                }
            }
            .foregroundStyle(IslandStyle.text)
            .background(IslandStyle.surface, in: NotchIslandShape(topRadius: 10, bottomRadius: 18))
            .environment(\.colorScheme, .dark)
            // The backdrop stands for the top of a screen, so the island
            // hangs from its edge the way the live one does.
            .frame(maxWidth: .infinity, minHeight: 224, alignment: .top)
            .background(.quaternary, in: UnevenRoundedRectangle(
                bottomLeadingRadius: DesignTokens.Radius.xl, bottomTrailingRadius: DesignTokens.Radius.xl,
                style: .continuous))
            .overlay(alignment: .top) { Rectangle().fill(.tertiary).frame(height: 1) }
            Text(answer != nil ? "The live island shows sessions connected to your Dashboard. Right-click it for keyboard navigation."
                 : expanded ? "Choose an answer for API. Website keeps working." : "Click the island above to review the waiting session.")
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func sampleRow(_ title: String, agent: String, waiting: Bool) -> some View {
        HStack {
            NotchAgentBadge(agentType: agent, state: waiting ? .awaitingPermission : .processing,
                            size: 20, reduceMotion: true)
            Text(title).fontWeight(.semibold)
            Spacer()
            Text(waiting ? "Needs you" : "Working")
                .foregroundStyle(waiting ? IslandStyle.awaiting : IslandStyle.working)
        }
    }
}
#endif
