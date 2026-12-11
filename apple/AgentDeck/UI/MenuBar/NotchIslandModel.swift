#if os(macOS)
import CoreGraphics
import Foundation

// Pure state for the notch island. The view and the window controller only
// read these values, so placement, ranking, quota selection and transient
// alerts are testable without a display that has a camera housing.

// MARK: - Sessions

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

    var idle: Int { rows.count - working - waiting }

    /// The session the compact island speaks for: the one that needs you,
    /// else the one doing work, else the first live row.
    var lead: SessionInfo? { rows.first }

    static func state(_ row: SessionInfo) -> AgentConnectionState? {
        AgentConnectionState(rawValue: row.state ?? "")
    }

    /// Waiting on a prompt the island itself can answer.
    static func canAnswer(_ session: SessionInfo) -> Bool {
        state(session)?.isAwaiting == true && !AttentionAnswer.quickOptions(session).isEmpty
    }

    static func title(_ row: SessionInfo) -> String {
        if let name = row.displayName, !name.isEmpty { return name }
        if let name = row.projectName, !name.isEmpty { return name }
        return "Session"
    }

    private static func rank(_ row: SessionInfo) -> Int {
        let state = state(row)
        if state?.isAwaiting == true { return 0 }
        if state?.isActive == true { return 1 }
        return 2
    }
}

// MARK: - Quota

/// One quota window as the island draws it. `dimmed` carries both the hard
/// `stale` flag and an aged snapshot of a still-live window: neither is a
/// reading of now, and neither may be drawn as one. A missing window is
/// absent, never a zero.
struct NotchQuotaWindow: Equatable, Identifiable {
    let provider: String
    let label: String
    let usedPercent: Double
    let resetsAt: String?
    let dimmed: Bool
    let note: String?

    var id: String { "\(provider)/\(label)" }
    var fraction: Double { max(0, min(1, usedPercent / 100)) }
}

struct NotchQuotaProvider: Equatable, Identifiable {
    let agentType: String
    let title: String
    let windows: [NotchQuotaWindow]
    var id: String { agentType }

    /// The window that limits this provider first; a dimmed one only when
    /// the provider has no current reading.
    var binding: NotchQuotaWindow? {
        let live = windows.filter { !$0.dimmed }
        return (live.isEmpty ? windows : live).max { $0.usedPercent < $1.usedPercent }
    }

    /// The window a one-line summary shows. z.ai's monthly MCP allowance
    /// counts tool calls, not coding pace, so z.ai speaks with its 5h window
    /// (then any other timed window) and with MCP only when nothing else exists.
    var summaryWindow: NotchQuotaWindow? {
        summaryCandidates.isEmpty ? binding : NotchQuotaProvider(
            agentType: agentType, title: title, windows: summaryCandidates).binding
    }

    /// The windows a one-line summary may choose from.
    var summaryCandidates: [NotchQuotaWindow] {
        guard agentType == "zai" else { return windows }
        if let fiveHour = windows.first(where: { $0.label == "5h" }) { return [fiveHour] }
        let timed = windows.filter { $0.label != Self.mcpLabel }
        return timed.isEmpty ? windows : timed
    }

    static let mcpLabel = "MCP"

    /// The quota provider a session's agent spends against.
    static func providerID(forAgentType agentType: String?) -> String? {
        guard let agentType = agentType?.lowercased(), !agentType.isEmpty else { return nil }
        if agentType.hasPrefix("claude") { return "claude-code" }
        if agentType.hasPrefix("codex") { return "codex-cli" }
        if agentType == "zai" { return "zai" }
        return nil
    }
}

struct NotchQuotaSummary: Equatable {
    let providers: [NotchQuotaProvider]

    init(state: DashboardState, now: Date = Date()) {
        var providers: [NotchQuotaProvider] = []
        let isApi = state.costLimit.map { $0 > 0 } ?? false
        let claudeDimmed = state.usageStale == true
        var claude: [NotchQuotaWindow] = []
        if let percent = state.fiveHourPercent, percent.isFinite {
            claude.append(NotchQuotaWindow(provider: "claude-code", label: isApi ? "API" : "5h", usedPercent: percent,
                                           resetsAt: isApi ? nil : state.fiveHourResetsAt,
                                           dimmed: claudeDimmed, note: claudeDimmed ? "stale" : nil))
        }
        if !isApi, let percent = state.sevenDayPercent, percent.isFinite {
            claude.append(NotchQuotaWindow(provider: "claude-code", label: "7d", usedPercent: percent,
                                           resetsAt: state.sevenDayResetsAt,
                                           dimmed: claudeDimmed, note: claudeDimmed ? "stale" : nil))
        }
        if !claude.isEmpty {
            providers.append(NotchQuotaProvider(agentType: "claude-code", title: "Claude", windows: claude))
        }

        if let codex = state.codexRateLimits {
            var windows: [NotchQuotaWindow] = []
            for window in [codex.primary, codex.secondary].compactMap({ $0 }) {
                guard let percent = window.usedPercent, percent.isFinite else { continue }
                let note = CodexUsageFreshness.footnote(window: window, capturedAt: codex.capturedAt, now: now)
                windows.append(NotchQuotaWindow(
                    provider: "codex-cli", label: TopologyRail.windowLabel(window.windowMinutes),
                    usedPercent: percent, resetsAt: window.resetsAt,
                    dimmed: window.stale == true || note?.isEmpty == false, note: note))
            }
            if !windows.isEmpty {
                providers.append(NotchQuotaProvider(agentType: "codex-cli", title: "Codex", windows: windows))
            }
        }

        if let zai = state.zaiRateLimits, zai.authFailed != true {
            var windows: [NotchQuotaWindow] = []
            for window in [zai.primary, zai.secondary].compactMap({ $0 }) {
                guard let percent = window.usedPercent, percent.isFinite else { continue }
                let note = CodexUsageFreshness.footnote(stale: window.stale == true, capturedAt: zai.capturedAt, now: now)
                windows.append(NotchQuotaWindow(
                    provider: "zai",
                    label: window.quantity == "mcp" ? NotchQuotaProvider.mcpLabel : TopologyRail.windowLabel(window.windowMinutes),
                    usedPercent: percent, resetsAt: window.resetsAt,
                    dimmed: window.stale == true || note?.isEmpty == false, note: note))
            }
            if !windows.isEmpty {
                providers.append(NotchQuotaProvider(agentType: "zai", title: "z.ai", windows: windows))
            }
        }
        self.providers = providers
    }

    var isEmpty: Bool { providers.isEmpty }

    /// The providers the menu-bar wing has room for, in their canonical order
    /// (Claude above Codex). With more than `limit`, providers whose agent has
    /// a session in the roster stay first, then the most used; the rest drop out.
    func wingProviders(limit: Int = 2, activeAgentTypes: [String?] = []) -> [NotchQuotaProvider] {
        guard providers.count > limit else { return providers }
        let active = Set(activeAgentTypes.compactMap(NotchQuotaProvider.providerID(forAgentType:)))
        let kept = Set(providers.sorted { left, right in
            let leftActive = active.contains(left.id), rightActive = active.contains(right.id)
            if leftActive != rightActive { return leftActive }
            return (left.summaryWindow?.usedPercent ?? -1) > (right.summaryWindow?.usedPercent ?? -1)
        }.prefix(limit).map(\.id))
        return providers.filter { kept.contains($0.id) }
    }

    /// The window that binds first: the highest current reading. A dimmed
    /// window only speaks when nothing current exists, so an old 94% cannot
    /// outshout a live 40%. z.ai's MCP allowance yields to its 5h window.
    var headline: NotchQuotaWindow? {
        let all = providers.flatMap(\.summaryCandidates)
        let live = all.filter { !$0.dimmed }
        return (live.isEmpty ? all : live).max { $0.usedPercent < $1.usedPercent }
    }
}

// MARK: - Transient alerts

struct NotchAlert: Equatable, Identifiable {
    enum Kind: Equatable { case needsYou, finished }
    let id: UUID
    let kind: Kind
    let sessionID: String
    let endpoint: String
    let title: String
    let agentType: String?
    let state: AgentConnectionState?
    let detail: String?
    /// The prompt this alert can answer in place; nil when it only points at the session.
    var answers: String?

    var reference: AttentionSessionReference { AttentionSessionReference(endpoint: endpoint, sessionID: sessionID) }

    /// Whether the alert still describes the roster. A request for you ends
    /// when the session stops waiting; a finished turn only when the session goes.
    func stillHolds(in roster: NotchSessionRoster?) -> Bool {
        guard let roster, roster.endpoint == endpoint,
              let row = roster.rows.first(where: { $0.id == sessionID }) else { return false }
        if kind == .finished { return true }
        guard NotchSessionRoster.state(row)?.isAwaiting == true else { return false }
        // The card drew buttons for one prompt; another prompt needs its own.
        return answers == nil || answers == row.question
    }

    /// How long the island stays open by itself. A request for you stays
    /// longer; the compact island keeps its amber mark afterwards.
    /// One with buttons stays long enough to read a command.
    var lifetime: TimeInterval { answers != nil ? 20 : kind == .needsYou ? 6 : 3.5 }
}

/// Turns consecutive rosters into edge events. The first roster after a
/// (re)connect is a baseline, so reconnecting never replays every waiting
/// session as new.
struct NotchAlertTracker {
    /// A turn shorter than this finishes without opening the island: a quick
    /// reply is visible in the wings, and announcing every one is noise.
    static let minimumAnnouncedTurn: TimeInterval = 15

    private var previous: [String: AgentConnectionState]?
    private var endpoint: String?
    /// When each session was first seen working in its current turn.
    private var workingSince: [String: Date] = [:]

    mutating func observe(_ roster: NotchSessionRoster?, at time: Date = Date()) -> NotchAlert? {
        guard let roster else {
            previous = nil
            endpoint = nil
            workingSince = [:]
            return nil
        }
        let current = Dictionary(roster.rows.map { ($0.id, NotchSessionRoster.state($0) ?? .disconnected) },
                                 uniquingKeysWith: { first, _ in first })
        let started = workingSince
        workingSince = current.reduce(into: [:]) { result, entry in
            if entry.value == .processing { result[entry.key] = started[entry.key] ?? time }
        }
        defer { previous = current; endpoint = roster.endpoint }
        guard let previous, endpoint == roster.endpoint else {
            // Baseline: a turn already running when we connected has no known start.
            workingSince = [:]
            return nil
        }

        // Rows are ranked, so the first match is the most urgent one.
        for row in roster.rows {
            guard let now = current[row.id], let before = previous[row.id] else { continue }
            if now.isAwaiting, !before.isAwaiting {
                return alert(.needsYou, row, roster, now, detail: row.questionSummary ?? row.question)
            }
        }
        for row in roster.rows {
            guard let now = current[row.id], let before = previous[row.id] else { continue }
            if before == .processing, now == .idle,
               let start = started[row.id], time.timeIntervalSince(start) >= Self.minimumAnnouncedTurn {
                return alert(.finished, row, roster, now, detail: nil)
            }
        }
        return nil
    }

    private func alert(_ kind: NotchAlert.Kind, _ row: SessionInfo, _ roster: NotchSessionRoster,
                       _ state: AgentConnectionState, detail: String?) -> NotchAlert {
        NotchAlert(id: UUID(), kind: kind, sessionID: row.id, endpoint: roster.endpoint,
                   title: NotchSessionRoster.title(row), agentType: row.agentType, state: state,
                   detail: detail.flatMap { $0.isEmpty ? nil : $0 },
                   answers: kind == .needsYou && !AttentionAnswer.quickOptions(row).isEmpty ? row.question : nil)
    }
}

// MARK: - Presentation and geometry

enum NotchMode: Equatable {
    /// Wings beside the camera housing, the height of the menu bar.
    case compact
    /// Hover: the island grows a little and names what the wings mean.
    case peek
    /// A session changed in a way that matters; opens by itself, then closes.
    case alert(NotchAlert)
    /// Click: sessions and every quota window.
    case expanded

    var isExpanded: Bool { self == .expanded }
}

enum SessionIslandMode: String {
    case automatic, always, off
}

struct IslandDisplay: Identifiable, Equatable {
    let id: String
    let name: String
    let frame: CGRect
    let menuBarHeight: CGFloat
    let physical: NotchIslandGeometry?

    /// The first screen is the system main display. Never persist the fallback.
    static func placement(on displays: [Self], mode: SessionIslandMode,
                          preferredID: String) -> NotchIslandGeometry? {
        switch mode {
        case .off: return nil
        case .automatic: return displays.lazy.compactMap(\.physical).first
        case .always:
            guard let target = displays.first(where: { $0.id == preferredID }) ?? displays.first else { return nil }
            return target.physical ?? NotchIslandGeometry(virtualOn: target.frame, menuBarHeight: target.menuBarHeight)
        }
    }
}

struct NotchIslandGeometry: Equatable {
    /// Camera housing in screen coordinates.
    let cutout: CGRect
    /// Top edge of the screen the island hangs from.
    let screenTop: CGFloat
    /// Width of each wing beside the cutout in the compact island.
    let wingWidth: CGFloat
    /// Widest the island may grow while staying centred on the cutout.
    let maxWidth: CGFloat
    let maxHeight: CGFloat

    static let shadowPadding: CGFloat = 28

    init?(screen: CGRect, inset: CGFloat, left: CGRect?, right: CGRect?) {
        guard inset > 0, let left, let right, right.minX > left.maxX else { return nil }
        let wingWidth = min(76, left.width, right.width)
        guard wingWidth >= 40 else { return nil }
        let cutout = CGRect(x: left.maxX, y: screen.maxY - inset, width: right.minX - left.maxX, height: inset)
        self.init(cutout: cutout, screen: screen, wingWidth: wingWidth)
    }

    /// External displays need only a narrow gap between sessions and usage.
    init(virtualOn screen: CGRect, menuBarHeight: CGFloat) {
        let height = min(40, max(24, menuBarHeight))
        let gap = CGRect(x: screen.midX - 4, y: screen.maxY - height, width: 8, height: height)
        self.init(cutout: gap, screen: screen, wingWidth: 82)
    }

    /// A display without a camera housing, given a stand-in cutout. Used only by
    /// DEBUG capture builds so the island can be inspected on a desktop display.
    init(simulatedOn screen: CGRect, menuBarHeight: CGFloat) {
        let width: CGFloat = 186
        let cutout = CGRect(x: screen.midX - width / 2, y: screen.maxY - menuBarHeight,
                            width: width, height: menuBarHeight)
        self.init(cutout: cutout, screen: screen, wingWidth: 76)
    }

    private init(cutout: CGRect, screen: CGRect, wingWidth: CGFloat) {
        self.cutout = cutout
        self.wingWidth = wingWidth
        screenTop = screen.maxY
        maxWidth = 2 * min(cutout.midX - screen.minX, screen.maxX - cutout.midX)
        maxHeight = screen.height * 0.75
    }

    var menuBarHeight: CGFloat { cutout.height }

    /// Tallest the expanded island grows; longer lists scroll.
    static let expandedBodyLimit: CGFloat = 420

    func size(for mode: NotchMode, content: NotchContentMetrics = .init()) -> CGSize {
        let compact = cutout.width + 2 * wingWidth
        let wanted: CGSize = switch mode {
        case .compact: CGSize(width: compact, height: cutout.height)
        case .peek: CGSize(width: max(compact + 2 * 64, 360), height: cutout.height + 38)
        case .alert(let alert): CGSize(width: max(compact + 2 * 70, 420), height: cutout.height + 64
            + (alert.answers == nil ? 0 : NotchContentMetrics.answerHeight))
        case .expanded: CGSize(width: max(compact + 2 * 90, 540),
                               height: cutout.height + min(content.expandedBodyHeight, Self.expandedBodyLimit))
        }
        return CGSize(width: min(wanted.width, maxWidth), height: min(wanted.height, maxHeight))
    }

    /// The island's silhouette in screen coordinates, always hung from the
    /// screen's top edge and centred on the camera.
    func islandFrame(for mode: NotchMode, content: NotchContentMetrics = .init()) -> CGRect {
        let size = size(for: mode, content: content)
        return CGRect(x: cutout.midX - size.width / 2, y: screenTop - size.height,
                      width: size.width, height: size.height)
    }

    /// One fixed window large enough for every mode plus its shadow. The
    /// silhouette animates inside it, so no mode change resizes the window,
    /// and the transparent remainder lets clicks through to the menu bar.
    var windowFrame: CGRect {
        // Expanded at its height limit is the widest and tallest mode by construction.
        let largest = size(for: .expanded, content: .largest)
        let width = min(largest.width + 2 * Self.shadowPadding, maxWidth)
        let height = largest.height + Self.shadowPadding
        return CGRect(x: cutout.midX - width / 2, y: screenTop - height, width: width, height: height)
    }

    /// The part of the island that responds to the pointer. The compact island
    /// also answers just below the menu bar so it can be found by feel.
    func hitFrame(for mode: NotchMode, content: NotchContentMetrics = .init()) -> CGRect {
        let frame = islandFrame(for: mode, content: content)
        return mode == .compact ? frame.insetBy(dx: 0, dy: -3) : frame.insetBy(dx: -4, dy: -6)
    }
}

/// What the expanded island has to hold, so it opens only as far as its
/// content and grows or shrinks when sessions come and go.
struct NotchContentMetrics: Equatable {
    var sessionRows = 0
    /// Most windows any one provider card shows; zero hides the quota row.
    var quotaWindows = 0
    /// Rows that also hold a prompt and its buttons.
    var answerRows = 0

    static let largest = NotchContentMetrics(sessionRows: 99, quotaWindows: 2)

    static let rowHeight: CGFloat = 50
    static let rowSpacing: CGFloat = 4
    static let answerHeight: CGFloat = 128

    init(sessionRows: Int = 0, quotaWindows: Int = 0, answerRows: Int = 0) {
        self.answerRows = answerRows
        self.sessionRows = sessionRows
        self.quotaWindows = quotaWindows
    }

    init(roster: NotchSessionRoster?, quota: NotchQuotaSummary) {
        sessionRows = roster?.rows.count ?? 0
        answerRows = roster?.rows.filter { NotchSessionRoster.canAnswer($0) }.count ?? 0
        quotaWindows = quota.providers.map(\.windows.count).max() ?? 0
    }

    var expandedBodyHeight: CGFloat {
        let quota: CGFloat = quotaWindows > 0 ? 34 + 43 * CGFloat(quotaWindows) + 10 : 0
        let header: CGFloat = 24 + 10
        let list: CGFloat = sessionRows > 0
            ? CGFloat(sessionRows) * Self.rowHeight + CGFloat(answerRows) * Self.answerHeight + CGFloat(sessionRows - 1) * Self.rowSpacing
            : 72
        return 6 + quota + header + list + 14
    }
}
#endif
