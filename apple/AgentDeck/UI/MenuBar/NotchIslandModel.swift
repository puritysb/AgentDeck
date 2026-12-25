#if os(macOS)
import CoreGraphics
import Foundation

// Pure state for the notch island. The view and the window controller only
// read these values, so placement, ranking, quota selection and transient
// alerts are testable without a display that has a camera housing.

// MARK: - Sessions

/// Names for one thing that each local daemon spells its own way, so what the
/// island remembers survives the app's daemon and the CLI's replacing each other.
enum NotchIdentity {
    static func session(_ id: String) -> String {
        let raw = ObservedAgentRules.rawSessionId(id)
        for prefix in ["opencode:", "hermes:"] where raw.hasPrefix(prefix) { return String(raw.dropFirst(prefix.count)) }
        return raw
    }

    /// Every daemon on this Mac is the same machine, whatever its port.
    static func machine(_ endpoint: String) -> String {
        for host in ["127.0.0.1", "localhost", "[::1]", "::1"] where endpoint.hasPrefix(host + ":") { return "local" }
        return endpoint
    }
}

/// What the timeline proves about one session's turns. A row that merely
/// stopped reporting also turns idle, so state alone cannot say a turn ended.
struct NotchTurnEvidence: Equatable {
    /// Latest prompt, epoch ms.
    private(set) var openedAt: Double?
    /// Latest turn close, epoch ms, and when that turn began if the row says.
    private(set) var closedAt: Double?
    private(set) var closedTurnStart: Double?
    private var closeCompleted = false
    private var closeFailed = false
    var failed: Bool {
        guard closeFailed, let closedAt else { return false }
        return closedAt >= (openedAt ?? 0)
    }
    private(set) var lastRequest: String?
    struct Progress: Equatable {
        enum Source: String {
            case prompt = "Prompt received"
            case tool = "Tool activity"
            case model = "Model activity"
            case response = "Response received"
        }

        let at: Double
        let source: Source
    }
    private(set) var lastProgress: Progress?
    var lastActivityAt: Double? { lastProgress?.at }

    /// The latest turn ended by itself; false while a newer prompt is open and
    /// for a turn that was interrupted or failed.
    var finished: Bool {
        guard closeCompleted, let closedAt else { return false }
        return closedAt >= (openedAt ?? 0)
    }

    /// When the finished turn began.
    var turnStart: Double? { closedTurnStart ?? openedAt }

    /// Names one turn, so its response row and its close row count once.
    var turnKey: Double? { turnStart ?? closedAt }

    /// Keyed by the bare session id, the form timeline rows and roster rows share.
    static func bySession(_ entries: [TimelineEntry]) -> [String: NotchTurnEvidence] {
        var result: [String: NotchTurnEvidence] = [:]
        for entry in entries {
            guard let id = entry.sessionId, !id.isEmpty else { continue }
            result[NotchIdentity.session(id), default: .init()].add(entry)
        }
        return result
    }

    /// A new history may be shorter than the last one, so absence erases nothing.
    static func merge(_ old: [String: Self], with new: [String: Self]) -> [String: Self] {
        old.merging(new) { before, after in
            let (older, newer) = (before.latest ?? 0) > (after.latest ?? 0) ? (after, before) : (before, after)
            var merged = newer
            merged.openedAt = newer.openedAt ?? older.openedAt
            merged.lastRequest = newer.lastRequest ?? older.lastRequest
            merged.lastProgress = [older.lastProgress, newer.lastProgress].compactMap { $0 }.max { $0.at < $1.at }
            return merged
        }
    }

    private var latest: Double? { [openedAt, closedAt].compactMap { $0 }.max() }

    private mutating func add(_ entry: TimelineEntry) {
        let at = entry.endedAt ?? entry.ts
        switch entry.type {
        case .chatStart:
            guard entry.ts >= openedAt ?? 0 else { return }
            openedAt = entry.ts
            let text = entry.raw.split(whereSeparator: \.isNewline).first?
                .trimmingCharacters(in: .whitespaces) ?? ""
            lastRequest = text.isEmpty ? nil : text
            noteProgress(entry.ts, source: .prompt)
        case .chatResponse, .chatEnd:
            let completed = entry.type == .chatResponse || entry.raw.hasPrefix("Completed")
            // A synthesized close is stamped when it was noticed, not when work stopped.
            if completed { noteProgress(at, source: .response) }
            guard at >= closedAt ?? 0 else { return }
            // OpenCode may send partial output alongside its terminal failure.
            // Only the dedicated close row can override that response.
            let failure = entry.type == .chatEnd &&
                (entry.raw == "Execution failed" || entry.raw.hasPrefix("Execution failed · "))
            closeFailed = failure || (at == closedAt && closeFailed)
            closeCompleted = !closeFailed && (completed || (at == closedAt && closeCompleted))
            closedAt = at
            closedTurnStart = entry.startedAt
        case .toolRequest, .toolResolved, .toolExec:
            noteProgress(at, source: .tool)
        case .modelCall, .modelResponse:
            noteProgress(at, source: .model)
        default:
            break
        }
    }

    private mutating func noteProgress(_ at: Double, source: Progress.Source) {
        guard at.isFinite, at > 0, at >= (lastProgress?.at ?? 0) else { return }
        lastProgress = Progress(at: at, source: source)
    }
}

/// A receipt describes a past check, never a live CI status. Rebuild from
/// the current history on each change so reconnects cannot retain a verdict.
struct IslandCiReceipt: Equatable {
    let timestamp: Double
    let label: String

    static func current(_ entries: [TimelineEntry]) -> [String: Self] {
        var tasks: [String: TimelineEntry] = [:]
        var receipts: [String: Self] = [:]
        for entry in entries where entry.type == .taskStart || entry.type == .chatStart {
            guard let session = entry.sessionId, !session.isEmpty else { continue }
            let key = NotchIdentity.session(session)
            if entry.ts >= (tasks[key]?.ts ?? 0) { tasks[key] = entry }
        }
        for entry in entries where entry.type == .scheduled && entry.raw.hasPrefix("Task CI · ") {
            guard let session = entry.sessionId, let task = entry.taskId, !task.isEmpty else { continue }
            let key = NotchIdentity.session(session)
            guard let anchor = tasks[key], anchor.taskId == task, entry.ts >= anchor.ts,
                  entry.ts >= (receipts[key]?.timestamp ?? 0) else { continue }
            let fields = entry.raw.components(separatedBy: " · ")
            guard fields.count >= 4, ["verified", "unverified", "not met", "pending"].contains(fields[1]) else { continue }
            receipts[key] = Self(timestamp: entry.ts, label: "CI \(fields[1])")
        }
        return receipts
    }
}

/// What the island remembers beside the daemon's roster.
struct NotchAttention: Equatable {
    // All keyed by `NotchIdentity.session`.
    /// Sessions whose finished turn has not been opened yet.
    var unseen: Set<String> = []
    /// When this app last saw each session at work.
    var lastActive: [String: Date] = [:]
    var turns: [String: NotchTurnEvidence] = [:]
    var noProgress: Set<String> = []
    var ciReceipts: [String: IslandCiReceipt] = [:]
}

/// Only continuous observation counts toward a quiet-turn notice. Fresh
/// snapshots after a gap or wake establish a new baseline.
struct NotchProgressNotices {
    static let quietInterval: TimeInterval = 15 * 60

    private var lastSnapshot: Date?
    private var endpoint: String?
    private var eligibleSince: [String: Date] = [:]

    mutating func observe(snapshot: AttentionSessionSnapshot?, turns: [String: NotchTurnEvidence],
                          at now: Date) -> Set<String> {
        guard let snapshot, snapshot.isFresh(at: now) else {
            self = Self()
            return []
        }
        if endpoint != snapshot.endpoint || lastSnapshot.map({
            snapshot.receivedAt < $0 || snapshot.receivedAt.timeIntervalSince($0) >= AttentionSessionSnapshot.maximumAge
        }) == true {
            eligibleSince.removeAll()
        }
        lastSnapshot = snapshot.receivedAt
        endpoint = snapshot.endpoint

        var eligible: [String: Date] = [:]
        var notices: Set<String> = []
        for row in snapshot.sessions where row.alive && NotchSessionRoster.state(row)?.isActive == true {
            guard row.waitingOn?.agentWaiting != true, row.currentTool?.isEmpty != false,
                  (row.backgroundTaskCount ?? 0) == 0, (row.subagents?.active ?? 0) == 0 else { continue }
            let id = NotchIdentity.session(row.id)
            guard let evidence = turns[id], let opened = evidence.openedAt, opened > (evidence.closedAt ?? 0),
                  let activity = evidence.lastActivityAt else { continue }
            let lastObserved = Date(timeIntervalSince1970: max(opened, activity) / 1000)
            guard lastObserved <= now else { continue }
            let baseline = max(eligibleSince[id] ?? now, lastObserved)
            eligible[id] = baseline
            if now.timeIntervalSince(baseline) >= Self.quietInterval { notices.insert(id) }
        }
        eligibleSince = eligible
        return notices
    }
}

/// What to handle now, then what to pick up again: waiting sessions, finished
/// ones not opened yet, working ones, and idle ones with the latest first.
struct NotchSessionRoster {
    let generation: UInt64
    let endpoint: String
    let rows: [SessionInfo]
    let working: Int
    let waiting: Int
    let finished: Int
    let failed: Int
    /// How many trailing idle rows the open list folds away.
    let olderCount: Int
    private let date: Date
    private let attention: NotchAttention
    private let activity: [String: Date]
    private let sharedTitles: Set<String>
    private let sharedNames: Set<String>

    /// An idle session this recent is never folded.
    static let recentWindow: TimeInterval = 60 * 60
    /// Someone who keeps a few sessions open all day always sees them.
    static let minimumIdleRows = 3

    init?(snapshot: AttentionSessionSnapshot?, attention: NotchAttention = .init(), at date: Date) {
        guard let snapshot, snapshot.isFresh(at: date) else { return nil }
        generation = snapshot.generation
        endpoint = snapshot.endpoint
        self.date = date
        self.attention = attention
        let live = snapshot.sessions.filter(\.alive)
        let activity = live.reduce(into: [String: Date]()) { result, row in
            result[row.id] = Self.lastActivity(row, attention)
        }
        self.activity = activity
        rows = live.sorted {
            let left = Self.rank($0, attention)
            let right = Self.rank($1, attention)
            if left != right { return left < right }
            // Rows in use keep their place; resting rows follow recency.
            if left == .finished || left == .idle {
                let leftAt = activity[$0.id] ?? .distantPast
                let rightAt = activity[$1.id] ?? .distantPast
                if leftAt != rightAt { return leftAt > rightAt }
            }
            let name = DashboardDataRules.naturalLabelCompare($0.projectName ?? "", $1.projectName ?? "")
            if name != .orderedSame { return name == .orderedAscending }
            return $0.id < $1.id
        }
        let ranks = rows.map { Self.rank($0, attention) }
        waiting = ranks.count { $0 == .waiting }
        failed = ranks.count { $0 == .failed }
        finished = ranks.count { $0 == .finished }
        working = ranks.count { $0 == .working }
        let idleRows = rows.filter { Self.rank($0, attention) == .idle }
        let recent = idleRows.count { row in
            activity[row.id].map { date.timeIntervalSince($0) < Self.recentWindow } ?? false
        }
        let older = idleRows.count - max(recent, Self.minimumIdleRows)
        // Folding one row would only replace it with another.
        olderCount = older > 1 ? older : 0
        sharedTitles = Set(Dictionary(grouping: rows, by: Self.title).filter { $0.value.count > 1 }.keys)
        sharedNames = Set(Dictionary(grouping: rows, by: { $0.displayName ?? "" }).filter { $0.value.count > 1 }.keys)
    }

    var idle: Int { rows.count - working - waiting - finished - failed }

    struct AgentGroup: Identifiable {
        let id: String?
        let lead: SessionInfo
        var count: Int

        var label: String {
            switch id {
            case "codex": return "Codex"
            case "kiro": return "Kiro"
            default: return displayAgentLabel(id)
            }
        }
    }

    /// Keep the roster's priority order and count even folded idle sessions.
    var agentGroups: [AgentGroup] {
        var groups: [AgentGroup] = []
        for row in rows {
            let key: String? = switch row.agentType {
            case "codex-app", "codex-cli": "codex"
            case "kiro-ide", "kiro-cli": "kiro"
            default: row.agentType
            }
            if let index = groups.firstIndex(where: { $0.id == key }) {
                groups[index].count += 1
            } else {
                groups.append(AgentGroup(id: key, lead: row, count: 1))
            }
        }
        return groups
    }

    /// The first session to handle in the peek and expanded views.
    var lead: SessionInfo? { rows.first }

    func visibleRows(showingOlder: Bool) -> [SessionInfo] {
        showingOlder ? rows : Array(rows.dropLast(olderCount))
    }

    func isFailed(_ row: SessionInfo) -> Bool { Self.rank(row, attention) == .failed }
    func isFinished(_ row: SessionInfo) -> Bool { Self.rank(row, attention) == .finished }

    func ciReceipt(_ row: SessionInfo) -> String? {
        guard let receipt = attention.ciReceipts[NotchIdentity.session(row.id)] else { return nil }
        let stamp = Date(timeIntervalSince1970: receipt.timestamp / 1000)
        guard stamp <= date, date.timeIntervalSince(stamp) < 300 else { return nil }
        return "\(receipt.label) · \(ageLabel(since: stamp))"
    }

    func reportsNoProgress(_ row: SessionInfo) -> Bool { attention.noProgress.contains(NotchIdentity.session(row.id)) }

    private func turn(_ row: SessionInfo) -> NotchTurnEvidence? { attention.turns[NotchIdentity.session(row.id)] }

    /// The user's latest request, which tells apart sessions in one project.
    func request(_ row: SessionInfo) -> String? {
        turn(row)?.lastRequest
    }

    /// Only a timeline event from the current turn can timestamp work.
    func lastProgress(_ row: SessionInfo) -> (source: String, age: String)? {
        guard Self.state(row)?.isActive == true, row.waitingOn?.agentWaiting != true,
              let evidence = turn(row), let progress = evidence.lastProgress,
              progress.at >= (evidence.openedAt ?? 0),
              progress.at > (evidence.closedAt ?? 0) else { return nil }
        let occurredAt = Date(timeIntervalSince1970: progress.at / 1000)
        guard occurredAt <= date else { return nil }
        return (progress.source.rawValue, ageLabel(since: occurredAt))
    }

    /// The project, plus whatever tells apart two sessions in it. Only the CLI
    /// daemon can name a session, so the name is never the title by itself.
    func distinctTitle(_ row: SessionInfo) -> String {
        let title = Self.title(row)
        guard sharedTitles.contains(title) else { return title }
        if let name = row.displayName, !name.isEmpty, name != title, !sharedNames.contains(name) {
            return "\(title) · \(name)"
        }
        if let agent = row.agentType, !agent.isEmpty,
           !rows.contains(where: { $0.id != row.id && Self.title($0) == title && $0.agentType == agent }) {
            return "\(title) · \(displayAgentLabel(agent))"
        }
        return request(row) == nil ? "\(title) #\(row.id.suffix(4))" : title
    }

    /// Time since a resting session last did something; nil when unknown.
    func age(_ row: SessionInfo) -> String? {
        let rank = Self.rank(row, attention)
        guard rank == .finished || rank == .idle, let at = activity[row.id] else { return nil }
        return ageLabel(since: at)
    }

    private func ageLabel(since at: Date) -> String {
        let minutes = Int(max(0, date.timeIntervalSince(at)) / 60)
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\(minutes)m" }
        if minutes < 24 * 60 { return "\(minutes / 60)h" }
        return "\(minutes / (24 * 60))d"
    }

    static func state(_ row: SessionInfo) -> AgentConnectionState? {
        AgentConnectionState(rawValue: row.state ?? "")
    }

    /// Waiting on a prompt the island itself can answer.
    static func canAnswer(_ session: SessionInfo) -> Bool {
        let choices = AttentionAnswer.quickOptions(session)
        return session.alive && session.controllerInput != false && state(session)?.isAwaiting == true
            && !choices.isEmpty && Set(choices.map(\.index)).count == choices.count
    }

    static func title(_ row: SessionInfo) -> String {
        if let name = row.projectName, !name.isEmpty { return name }
        if let name = row.displayName, !name.isEmpty { return name }
        if let agent = row.agentType, !agent.isEmpty { return displayAgentLabel(agent) }
        return "Session"
    }

    private enum Rank: Int, Comparable {
        case waiting, failed, finished, working, idle
        static func < (left: Self, right: Self) -> Bool { left.rawValue < right.rawValue }
    }

    private static func rank(_ row: SessionInfo, _ attention: NotchAttention) -> Rank {
        let state = state(row)
        if state?.isAwaiting == true { return .waiting }
        if state?.isActive == true { return .working }
        let id = NotchIdentity.session(row.id)
        guard state == .idle, attention.unseen.contains(id) else { return .idle }
        return attention.turns[id]?.failed == true ? .failed : .finished
    }

    /// Starting or resuming a session counts; an unknown time stays unknown.
    private static func lastActivity(_ row: SessionInfo, _ attention: NotchAttention) -> Date? {
        let timeline = attention.turns[NotchIdentity.session(row.id)]?.lastActivityAt
            .map { Date(timeIntervalSince1970: $0 / 1000) }
        let started = row.startedAt.flatMap(parseISO8601Stamp)
        return [timeline, started, attention.lastActive[NotchIdentity.session(row.id)]].compactMap { $0 }.max()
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
        self.init(state: state, freshnessAt: now)
    }

    /// The same windows without their freshness footnotes, for callers that only
    /// size the island: which windows exist never depends on the clock.
    init(layoutOf state: DashboardState) {
        self.init(state: state, freshnessAt: nil)
    }

    private init(state: DashboardState, freshnessAt now: Date?) {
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
                let note = now.flatMap { CodexUsageFreshness.footnote(window: window, capturedAt: codex.capturedAt, now: $0) }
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
                let note = now.flatMap {
                    CodexUsageFreshness.footnote(stale: window.stale == true, capturedAt: zai.capturedAt, now: $0)
                }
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

/// Immutable identity of the decision the user actually read.
struct IslandPrompt: Hashable {
    struct Choice: Hashable {
        let index: Int
        let label: String
        let kind: String?
    }

    let reference: AttentionSessionReference
    let generation: UInt64
    let requestID: String?
    let instanceID: String?
    let startedAt: String?
    let question: String
    let detail: String?
    let type: String?
    let choices: [Choice]

    init?(_ row: SessionInfo, in roster: NotchSessionRoster) {
        guard NotchSessionRoster.canAnswer(row), let question = row.question else { return nil }
        reference = AttentionSessionReference(endpoint: roster.endpoint, sessionID: row.id)
        generation = roster.generation
        requestID = row.requestId
        instanceID = row.promptInstanceId
        startedAt = row.startedAt
        self.question = question
        detail = row.questionDetail
        type = row.promptType?.rawValue
        choices = AttentionAnswer.quickOptions(row).map { Choice(index: $0.index, label: $0.label, kind: $0.kind) }
    }

    func resolve(in roster: NotchSessionRoster?) -> SessionInfo? {
        guard let roster, let row = roster.rows.first(where: { $0.id == reference.sessionID }),
              IslandPrompt(row, in: roster) == self else { return nil }
        return row
    }
}

/// A timeout changes the explanation, never permission to send again.
struct IslandDecisions: Equatable {
    private struct Attempt: Equatable {
        let question: String
        let requestID: String?
        let instanceID: String?
        let generation: UInt64
        let decisionID: String
        var result: PromptDecisionResult.Status?
        let time: Date
    }

    private var attempts: [AttentionSessionReference: Attempt] = [:]

    func sentAt(_ prompt: IslandPrompt) -> Date? {
        guard let previous = attempts[prompt.reference] else { return nil }
        // Reconnecting alone cannot prove the old decision failed.
        return previous.question == prompt.question && previous.requestID == prompt.requestID
            && previous.instanceID == prompt.instanceID
            ? previous.time : nil
    }

    mutating func receive(_ result: PromptDecisionResult, in roster: NotchSessionRoster?) {
        guard let roster else { return }
        let ref = AttentionSessionReference(endpoint: roster.endpoint, sessionID: result.sessionId)
        guard let attempt = attempts[ref], attempt.generation == roster.generation,
              attempt.instanceID == result.promptInstanceId, attempt.decisionID == result.decisionId,
              attempt.result == nil else { return }
        attempts[ref]?.result = result.status
    }

    func message(_ prompt: IslandPrompt, at now: Date) -> String {
        guard let attempt = attempts[prompt.reference], sentAt(prompt) != nil else { return "" }
        switch attempt.result {
        case .recorded: return "Choice recorded by AgentDeck."
        case .submitted: return now.timeIntervalSince(attempt.time) < 5
            ? "Submitted. Waiting for the agent…" : "Response unconfirmed. Open the session to check."
        case .expired: return "Question expired. Check the session."
        case .rejected: return "Choice declined. Open the session to answer."
        case nil: return now.timeIntervalSince(attempt.time) < 5
            ? "Waiting for an update…" : "Response unconfirmed. Open the session to check."
        }
    }

    mutating func reconcile(_ roster: NotchSessionRoster?) {
        guard let roster else { return }
        attempts = attempts.filter { ref, attempt in
            guard ref.endpoint == roster.endpoint else { return false }
            guard let row = roster.rows.first(where: { $0.id == ref.sessionID }) else { return false }
            guard let state = NotchSessionRoster.state(row) else { return true }
            return state.isAwaiting && (row.question == nil || row.question == attempt.question)
                && (row.requestId == nil || row.requestId == attempt.requestID)
                && row.promptInstanceId == attempt.instanceID
        }
    }

    mutating func begin(_ prompt: IslandPrompt, index: Int, snapshot: AttentionSessionSnapshot?,
                        decisionID: String = UUID().uuidString, now: Date = Date()) -> SessionInfo? {
        guard sentAt(prompt) == nil, prompt.choices.contains(where: { $0.index == index }),
              let row = prompt.resolve(in: NotchSessionRoster(snapshot: snapshot, at: now)) else { return nil }
        attempts[prompt.reference] = Attempt(question: prompt.question, requestID: prompt.requestID,
            instanceID: prompt.instanceID, generation: prompt.generation, decisionID: decisionID, time: now)
        return row
    }
}

/// A waiting row can change even when its agent offers no remote answer channel.
struct IslandWait: Equatable {
    let sessionID: String
    let requestID: String?
    let question: String?
    let prompt: IslandPrompt?

    init(_ row: SessionInfo, in roster: NotchSessionRoster) {
        sessionID = row.id
        requestID = row.requestId
        question = row.question ?? row.questionSummary
        prompt = IslandPrompt(row, in: roster)
    }
}

struct NotchAlert: Equatable, Identifiable {
    enum Kind: Equatable { case needsYou, finished, failed }
    let id: UUID
    let kind: Kind
    let sessionID: String
    let endpoint: String
    let title: String
    let agentType: String?
    let state: AgentConnectionState?
    let detail: String?
    /// The prompt this alert can answer in place; nil when it only points at the session.
    let wait: IslandWait?
    var prompt: IslandPrompt? { wait?.prompt }
    var answers: String? { prompt?.question }

    var reference: AttentionSessionReference { AttentionSessionReference(endpoint: endpoint, sessionID: sessionID) }

    /// Whether the alert still describes the roster. A request for you ends
    /// when the session stops waiting; a finished turn only when the session goes.
    func stillHolds(in roster: NotchSessionRoster?) -> Bool {
        guard let roster, roster.endpoint == endpoint,
              let row = roster.rows.first(where: { $0.id == sessionID }) else { return false }
        if kind == .finished { return true }
        if kind == .failed { return roster.isFailed(row) }
        guard NotchSessionRoster.state(row)?.isAwaiting == true else { return false }
        // The card drew buttons for one prompt; another prompt needs its own.
        return wait == IslandWait(row, in: roster)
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

    /// Antigravity has no turn rows in the timeline. Its transcript states idle
    /// outright, and a silent turn leaves the roster instead of turning idle.
    private static let explicitIdleAgents: Set<String> = ["antigravity"]

    private(set) var unseen: Set<String> = []
    private(set) var lastActive: [String: Date] = [:]
    private var previous: [String: AgentConnectionState]?
    private var previousPrompts: [String: IslandWait] = [:]
    private var generation: UInt64?
    private var endpoint: String?
    private var baseline = Date.distantPast
    /// When each session was first seen working in its current turn.
    private var workingSince: [String: Date] = [:]
    private var handledTurns: [String: Double] = [:]

    mutating func markSeen(_ sessionID: String) { unseen.remove(NotchIdentity.session(sessionID)) }

    mutating func observe(_ roster: NotchSessionRoster?, turns: [String: NotchTurnEvidence] = [:],
                          at time: Date = Date()) -> NotchAlert? {
        guard let roster else {
            // A lost roster is not an answer about the sessions in it, so
            // unopened results survive until the same daemon lists them again.
            previous = nil
            workingSince = [:]
            return nil
        }
        if generation != roster.generation {
            previous = nil
            workingSince = [:]
            generation = roster.generation
        }
        let machine = NotchIdentity.machine(roster.endpoint)
        if endpoint != machine {
            previous = nil
            workingSince = [:]
            unseen = []
            lastActive = [:]
            handledTurns = [:]
        }
        endpoint = machine
        let current = Dictionary(roster.rows.map { (NotchIdentity.session($0.id), NotchSessionRoster.state($0) ?? .disconnected) },
                                 uniquingKeysWith: { first, _ in first })
        // A session that went back to work, or left, has nothing left to open.
        unseen = unseen.filter { current[$0] == .idle }
        lastActive = lastActive.filter { current[$0.key] != nil }
        handledTurns = handledTurns.filter { current[$0.key] != nil }
        workingSince = workingSince.filter { current[$0.key] != nil }
        for (id, state) in current where state.isActive { lastActive[id] = time }

        var prompts: [String: IslandWait] = [:]
        for row in roster.rows where NotchSessionRoster.state(row)?.isAwaiting == true {
            prompts[row.id] = IslandWait(row, in: roster)
        }
        defer {
            previous = current
            previousPrompts = prompts
        }
        guard let previous else {
            baseline = time
            return nil
        }
        for (id, state) in current where state.isActive {
            // Waiting for an answer is part of the turn that asked.
            guard let before = previous[id], !before.isActive, !before.isAwaiting else { continue }
            workingSince[id] = time
        }

        // Record every finished turn before choosing the one to announce.
        var failed: [SessionInfo] = []
        var done: [SessionInfo] = []
        for row in roster.rows {
            let key = NotchIdentity.session(row.id)
            if current[key] == .idle, let turn = turns[key], turn.failed,
               let closedAt = turn.closedAt, let turnKey = turn.turnKey,
               handledTurns[key] != turnKey, Date(timeIntervalSince1970: closedAt / 1000) > baseline {
                handledTurns[key] = turnKey
                unseen.insert(key)
                failed.append(row)
                continue
            }
            guard current[key] == .idle,
                  let seconds = finishedTurn(row, key: key, before: previous[key], turns: turns, at: time),
                  seconds >= Self.minimumAnnouncedTurn else { continue }
            unseen.insert(key)
            done.append(row)
        }

        // Rows are ranked, so the first match is the most urgent one.
        for row in roster.rows {
            let key = NotchIdentity.session(row.id)
            guard let now = current[key], let before = previous[key] else { continue }
            let replaced = prompts[row.id] != nil && previousPrompts[row.id] != prompts[row.id]
                && (prompts[row.id]?.prompt != nil || previousPrompts[row.id]?.question != prompts[row.id]?.question
                    || previousPrompts[row.id]?.requestID != prompts[row.id]?.requestID)
            if now.isAwaiting, !before.isAwaiting || replaced {
                return alert(.needsYou, row, roster, now, detail: row.questionSummary ?? row.question)
            }
        }
        if let row = failed.first { return alert(.failed, row, roster, .idle, detail: "Execution failed") }
        return done.first.map { alert(.finished, $0, roster, .idle, detail: nil) }
    }

    /// How long a turn ran, the first time it is known to have finished.
    private mutating func finishedTurn(_ row: SessionInfo, key id: String, before: AgentConnectionState?,
                                       turns: [String: NotchTurnEvidence], at time: Date) -> TimeInterval? {
        if Self.explicitIdleAgents.contains(row.agentType ?? "") {
            guard let before, before.isActive || before.isAwaiting, let start = workingSince[id] else { return nil }
            return time.timeIntervalSince(start)
        }
        guard let turn = turns[id], turn.finished,
              let closedAt = turn.closedAt, let key = turn.turnKey, handledTurns[id] != key else { return nil }
        handledTurns[id] = key
        let end = Date(timeIntervalSince1970: closedAt / 1000)
        // Finished before we were watching: history, not news.
        guard end > baseline else { return nil }
        let start = turn.turnStart.map { Date(timeIntervalSince1970: $0 / 1000) } ?? workingSince[id]
        return start.map { end.timeIntervalSince($0) }
    }

    private func alert(_ kind: NotchAlert.Kind, _ row: SessionInfo, _ roster: NotchSessionRoster,
                       _ state: AgentConnectionState, detail: String?) -> NotchAlert {
        NotchAlert(id: UUID(), kind: kind, sessionID: row.id, endpoint: roster.endpoint,
                   title: roster.distinctTitle(row), agentType: row.agentType, state: state,
                   detail: detail.flatMap { $0.isEmpty ? nil : $0 },
                   wait: kind == .needsYou ? IslandWait(row, in: roster) : nil)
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

enum IslandShortcut: String, CaseIterable {
    case off, controlOptionSpace, commandOptionI, controlOptionI

    var title: String {
        switch self {
        case .off: String(localized: "Off")
        case .controlOptionSpace: "⌃⌥Space"
        case .commandOptionI: "⌘⌥I"
        case .controlOptionI: "⌃⌥I"
        }
    }
}

/// Selection follows an address, never a row number. Only Tab arms a specific
/// choice. A changed question must be read again before Space can send.
struct IslandKeyboard: Equatable {
    enum Key: Equatable {
        case move(Int), number(Int), tab(backward: Bool), space, enter, escape
    }
    enum Action: Equatable {
        case none, dismiss, open(AttentionSessionReference), answer(IslandPrompt, Int)
    }
    private(set) var reference: AttentionSessionReference?
    private(set) var generation: UInt64?
    private(set) var prompt: IslandPrompt?
    private(set) var choice: Int?

    mutating func select(_ row: SessionInfo, in roster: NotchSessionRoster) {
        reference = AttentionSessionReference(endpoint: roster.endpoint, sessionID: row.id)
        generation = roster.generation
        prompt = IslandPrompt(row, in: roster)
        choice = nil
    }

    mutating func reconcile(_ roster: NotchSessionRoster?) {
        guard let roster, generation == roster.generation, reference?.endpoint == roster.endpoint,
              roster.rows.contains(where: { $0.id == reference?.sessionID }) else {
            self = Self()
            return
        }
        if prompt?.resolve(in: roster) == nil { choice = nil }
    }

    mutating func handle(_ key: Key, roster: NotchSessionRoster?, decisions: IslandDecisions) -> Action {
        if key == .escape { return .dismiss }
        reconcile(roster)
        guard let roster, !roster.rows.isEmpty else { return .none }
        let rows = roster.rows
        let current = rows.firstIndex { $0.id == reference?.sessionID }
        switch key {
        case .move(let step):
            let next = current.map { min(rows.count - 1, max(0, $0 + step)) } ?? 0
            select(rows[next], in: roster)
        case .number(let number):
            if (1...5).contains(number), number <= rows.count { select(rows[number - 1], in: roster) }
        case .enter:
            if let reference { return .open(reference) }
        case .tab(let backward):
            guard let current else { return .none }
            guard let prompt, prompt.resolve(in: roster) != nil else {
                select(rows[current], in: roster)
                return .none
            }
            guard decisions.sentAt(prompt) == nil else { return .none }
            let indices = prompt.choices.map(\.index)
            let next = (indices.firstIndex(of: choice ?? -1) ?? (backward ? indices.count : -1)) + (backward ? -1 : 1)
            choice = indices.indices.contains(next) ? indices[next] : nil
        case .space:
            if let prompt, let choice, prompt.resolve(in: roster) != nil, decisions.sentAt(prompt) == nil {
                self.choice = nil
                return .answer(prompt, choice)
            }
        case .escape: break
        }
        return .none
    }
}

enum SessionIslandMode: String, CaseIterable {
    case automatic, always, off

    var title: String {
        switch self {
        case .automatic: String(localized: "Automatic")
        case .always: String(localized: "Always Show")
        case .off: String(localized: "Off")
        }
    }
}

/// The island's own settings, worded once for both places that show them:
/// Settings → Dashboard and the settings page inside the expanded island.
enum SessionIslandCopy {
    static let mode = String(localized: "Session island")
    static let display = String(localized: "Island display")
    static let mainDisplay = String(localized: "Main Display")
    static let disconnectedDisplay = String(localized: "Disconnected display")
    static let shortcut = String(localized: "Global island shortcut")
    static let shortcutUnavailable = String(localized: "Shortcut unavailable. Choose a different combination.")
    static let shortcutHint = String(localized: "The shortcut works while the island is visible. Use ↑↓ to select a session and Esc to return.")
    static let summaryOnly = String(localized: "Hide project and question details until expanded")
    static let progressNotices = String(localized: "Show when no progress is reported")
    static let presentation = String(localized: "Presentation mode")
    static let presentationHint = String(localized: "Hides the island and its menu details. Other windows and notifications remain visible.")
    /// Shown next to the controls that make the island disappear from under the pointer.
    static let comeBack = String(localized: "Off and Presentation mode hide the island. Turn it back on from the AgentDeck menu bar icon.")

    /// Every display the island may be pinned to; "" follows the main display.
    static func displayChoices(_ displays: [IslandDisplay], selected: String) -> [(id: String, title: String)] {
        var choices = [(id: "", title: mainDisplay)] + displays.map { (id: $0.id, title: $0.name) }
        if !selected.isEmpty, !displays.contains(where: { $0.id == selected }) {
            choices.append((id: selected, title: disconnectedDisplay))
        }
        return choices
    }

    static func detail(mode: SessionIslandMode, displays: [IslandDisplay], selected: String) -> String {
        let missing = !selected.isEmpty && !displays.contains { $0.id == selected }
        switch mode {
        case .off: return String(localized: "Use the menu bar icon to open Control Tower.")
        case .automatic:
            return displays.contains { $0.physical != nil }
                ? String(localized: "Sessions and usage appear beside the camera. Choose Always Show to use another display.")
                : String(localized: "No camera notch detected. Choose Always Show to see sessions and usage on this Mac.")
        case .always:
            return missing
                ? String(localized: "Using the main display until the selected display reconnects.")
                : String(localized: "Click the island at the top of the display to see sessions. Right-click for Control Tower.")
        }
    }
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

    static let compactWing: CGFloat = 48
    static let shadowPadding: CGFloat = 28

    init?(screen: CGRect, inset: CGFloat, left: CGRect?, right: CGRect?) {
        guard inset > 0, let left, let right, right.minX > left.maxX else { return nil }
        let wingWidth = min(Self.compactWing, left.width, right.width)
        guard wingWidth >= 40 else { return nil }
        let cutout = CGRect(x: left.maxX, y: screen.maxY - inset, width: right.minX - left.maxX, height: inset)
        self.init(cutout: cutout, screen: screen, wingWidth: wingWidth)
    }

    /// External displays need only a narrow gap between sessions and usage.
    init(virtualOn screen: CGRect, menuBarHeight: CGFloat) {
        let height = min(40, max(24, menuBarHeight))
        let gap = CGRect(x: screen.midX - 4, y: screen.maxY - height, width: 8, height: height)
        self.init(cutout: gap, screen: screen, wingWidth: Self.compactWing)
    }

    /// A display without a camera housing, given a stand-in cutout. Used only by
    /// DEBUG capture builds so the island can be inspected on a desktop display.
    init(simulatedOn screen: CGRect, menuBarHeight: CGFloat) {
        let width: CGFloat = 186
        let cutout = CGRect(x: screen.midX - width / 2, y: screen.maxY - menuBarHeight,
                            width: width, height: menuBarHeight)
        self.init(cutout: cutout, screen: screen, wingWidth: Self.compactWing)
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
    static let expandedBodyLimit: CGFloat = 680

    func size(for mode: NotchMode, content: NotchContentMetrics = .init()) -> CGSize {
        // Retain space for the headline and full quota gauges when opened.
        let openBase = cutout.width + 2 * min(76, (maxWidth - cutout.width) / 2)
        let wanted: CGSize = switch mode {
        case .compact: CGSize(width: cutout.width + 2 * wingWidth, height: cutout.height)
        case .peek: CGSize(width: max(openBase + 2 * 64, 360), height: cutout.height + 38)
        case .alert(let alert): CGSize(width: max(openBase + 2 * 70, 420), height: cutout.height + 64
            + (alert.answers == nil ? 0 : NotchContentMetrics.answerHeight))
        case .expanded: CGSize(width: max(openBase + 2 * 90, 660),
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

/// A recorded reply is distinct from the evaluator's result.
struct IslandWorkSummary: Equatable {
    let request: String?
    let reply: String?

    init(request: String?, reply: String?) {
        self.request = Self.clean(request)
        self.reply = Self.clean(reply)
    }

    private static func clean(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let text = String(raw.prefix(4000))
            .replacingOccurrences(of: #"(?ms)^\s*(?:```|~~~).*?(?:^(?:```|~~~)|\z)"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"!?(?:\[([^\]]*)\])\((?:[^()\n]|\([^()]*\))*\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"(?m)^\s*(?:[| :\-]+$|(?:#{1,6}|[-+•*>]|\d+[.)])\s+|\[[ xX]\]\s+)"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?i)https?://\S+|<[^>\n]+>|\s*\|\s*|\\(?=\s)|~~"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\*\*|__|`+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"(?<!\w)[*_]([^*_\n]+)[*_](?!\w)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\s+([.,!?。])"#, with: "$1", options: .regularExpression)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return text.isEmpty ? nil : text
    }

    private static func caution(_ text: String) -> Bool {
        text.range(of: #"실패|못했|미확인|보류|차단|하지 않|안 됐|않았|필요|失敗|未確認|\b(fail(ed|ure)?|blocked|unverified|could not|not|never|pending|unable|cannot|no)\b"#,
                   options: [.regularExpression, .caseInsensitive]) != nil
    }

    // Always render a width-safe local sentence, including while a model is
    // loading, during capture, and when on-device summarization is disabled.
    static func compact(_ source: String, request: Bool, fits: (String) -> Bool) -> String {
        if fits(source), !source.contains("…"), !source.contains("...") { return source }
        var sentences = [String]()
        source.enumerateSubstrings(in: source.startIndex..<source.endIndex, options: .bySentences) { part, _, _, _ in
            if let sentence = part?.trimmingCharacters(in: .whitespacesAndNewlines), !sentence.isEmpty { sentences.append(sentence) }
        }
        let warning = !request && sentences.contains(where: caution)
        let options = sentences.filter { !warning || caution($0) }
        if let best = options.first(where: { fits($0) && !$0.contains("…") && !$0.contains("...") && $0.count >= 8 }) {
            if let i = sentences.firstIndex(of: best), i > 0 {
                let context = sentences[i - 1] + " " + best
                if fits(context), !context.contains("…"), !context.contains("...") { return context }
            }
            return best
        }
        let focus = options.first ?? source
        let clauses = focus.components(separatedBy: CharacterSet(charactersIn: ",;，。"))
            .map { $0.trimmingCharacters(in: .whitespaces) }
        for clause in clauses.reversed() where clause.count >= 8 && (!warning || caution(clause)) {
            let line = clause.hasSuffix(".") ? clause : clause + "."
            if fits(line), !line.contains("…"), !line.contains("...") { return line }
        }
        // Prefer a complete trailing clause over joining unrelated fragments.
        let parts = focus.replacingOccurrences(
            of: #"(지만|는데|되며|했고|하고|해서|하여|하니|그러나|하지만|때문에|으므로|\bbut|\bhowever)\s+"#,
            with: "$1\n", options: [.regularExpression, .caseInsensitive]).split(separator: "\n")
        for start in parts.indices.dropFirst() {
            let clause = parts[start...].joined(separator: " ")
            if fits(clause), clause.count >= 8, !clause.contains("…"), !clause.contains("..."),
               !warning || caution(clause) { return clause }
        }
        let words = focus.split(separator: " ")
        let korean = focus.range(of: #"[가-힣]"#, options: .regularExpression) != nil
        if korean {
            for count in stride(from: min(12, words.count), through: 3, by: -1) {
                let ending = words.suffix(count).joined(separator: " ")
                if fits(ending), !ending.contains("…"), !ending.contains("..."),
                   !warning || caution(ending) { return ending }
            }
        }
        let label = request ? String(localized: "Review request") : String(localized: "Review reply")
        for count in stride(from: min(6, words.count), through: 1, by: -1) {
            let topic = words.prefix(count).joined(separator: " ")
            let hint = label + " · " + topic
            if fits(hint), !hint.contains("…"), !hint.contains("...") { return hint }
        }
        return label
    }

    private static func grounded(_ sentence: String, in source: String) -> Bool {
        guard !sentence.contains("\n"), !sentence.contains("…"), !sentence.contains("..."),
              !sentence.contains(". "), !sentence.contains("요약은 다음") else { return false }
        let original = source.lowercased()
        let terms = sentence.lowercased().split { !$0.isLetter && !$0.isNumber }
        guard !terms.contains(where: { $0.contains(where: \.isNumber) && !original.contains($0) }) else { return false }
        let significant = terms.filter { $0.count >= 2 }
        let matches = significant.filter { original.contains($0.prefix(2)) }
        return !matches.isEmpty && matches.count * 2 >= significant.count
    }

    func refined(fits: @Sendable (String) -> Bool, using summarize: @Sendable (String, Bool) async -> String?) async -> Self {
        func line(_ source: String?, request: Bool) async -> String? {
            guard let source else { return nil }
            let fallback = Self.compact(source, request: request, fits: fits)
            guard fallback != source, !Task.isCancelled,
                  let sentence = Self.clean(await summarize(source, request)),
                  sentence.count >= 8, fits(sentence), Self.grounded(sentence, in: source),
                  sentence.last.map({ ".!?。！？".contains($0) }) == true,
                  Self.caution(source) == Self.caution(sentence) else { return fallback }
            if source.contains(fallback), fallback.contains(sentence) || (Self.caution(fallback) && fits(fallback) && fallback.count < sentence.count) { return fallback }
            return sentence
        }
        let first = await line(request, request: true)
        let second = await line(reply, request: false)
        return Self(request: first, reply: second)
    }
}

extension ApmeActivityHistory.Row {
    var islandID: String { "\(originKey)-\(startedAt)" }
    var needsReview: Bool {
        guard let score = overallScore else { return false }
        return ApmeRunner.deriveTaskOutcome(score) != "success"
    }
    var islandEvaluation: String {
        if let score = overallScore {
            let verdict = switch ApmeRunner.deriveTaskOutcome(score) {
            case "success": String(localized: "Met")
            case "partial": String(localized: "Partial")
            default: String(localized: "Missed")
            }
            return "AI \(score.formatted(.percent.precision(.fractionLength(0)))) · \(verdict)"
        }
        switch evaluation {
        case "failed": return String(localized: "Eval failed")
        case "excluded", "blocked": return String(localized: "Not evaluated")
        case "running": return String(localized: "Eval requested")
        default: return String(localized: "No evaluation")
        }
    }
    func islandTokens(detail: Bool) -> String {
        guard let inputTokens, let outputTokens, inputTokens >= 0, outputTokens >= 0,
              inputTokens <= Int.max - outputTokens else { return String(localized: "Tokens —") }
        let prefix = (measuredTurns ?? 0) < turnCount ? "≥ " : ""
        if detail { return "\(prefix)\(inputTokens) in · \(outputTokens) out" }
        return prefix + (inputTokens + outputTokens).formatted(.number.notation(.compactName)) + " tokens"
    }
}

/// What the expanded island has to hold, so it opens only as far as its
/// content and grows or shrinks when sessions come and go.
struct NotchContentMetrics: Equatable {
    var sessionRows = 0
    /// Most windows any one provider card shows; zero hides the quota row.
    var quotaWindows = 0
    /// The line that folds or unfolds older idle sessions.
    var hasOlderLine = false
    /// At most one card is pinned above the scrolling roster.
    var keyboardMode = false
    var answerRows = 0
    /// The island's own settings replace the roster at one fixed height.
    var settingsPage = false
    /// The one-time card that greets the island after onboarding.
    var introduction = false

    static let largest = NotchContentMetrics(sessionRows: 99, quotaWindows: 2)

    static let rowHeight: CGFloat = 50
    static let rowSpacing: CGFloat = 4
    static let olderLineHeight: CGFloat = 26
    static let answerHeight: CGFloat = 128
    // Title and Open action, with spacing above and below the pinned card.
    static let pinnedHeaderHeight: CGFloat = 44
    /// Header, six setting rows and a two-line note; no scrolling.
    static let settingsBodyHeight: CGFloat = 336
    var showsRecentWork = false
    var workHeight: CGFloat = 148
    var sessionLimit = Int.max
    var workLimit = Int.max

    /// Split the available body between complete rows. Only expanded lists
    /// scroll, except on screens too short to fit even one row per section.
    mutating func fitLists(bodyLimit: CGFloat, workCount: Int, moreSessions: Bool,
                           moreWork: Bool, detail: Bool) {
        guard showsRecentWork else { return }
        let step = Self.rowHeight + Self.rowSpacing
        let workStep: CGFloat = 62
        let count = sessionRows
        sessionRows = min(1, count)
        workHeight = workCount == 0 ? 54 : 24 + workStep
        var space = bodyLimit - expandedBodyHeight
        var shown = min(1, workCount)
        while true {
            let sessionFits = sessionRows < min(count, moreSessions ? count : 5) && space >= step
            let workFits = shown < min(workCount, moreWork ? workCount : 4) && space >= workStep
            if workFits && (!sessionFits || (moreWork != moreSessions ? moreWork : shown < max(1, sessionRows))) {
                shown += 1
                workHeight += workStep
                space -= workStep
            } else if sessionFits {
                sessionRows += 1
                space -= step
            } else { break }
        }
        // Preserve the tapped row even if its detail needs extra space.
        if detail {
            while sessionRows > 1 && space < 28 {
                sessionRows -= 1
                space += step
            }
            workHeight += min(28, max(0, space))
        }
        sessionLimit = moreSessions ? Int.max : sessionRows
        workLimit = moreWork ? Int.max : shown
    }
    static let introductionHeight: CGFloat = 74

    init(sessionRows: Int = 0, quotaWindows: Int = 0, answerRows: Int = 0) {
        self.answerRows = answerRows
        self.sessionRows = sessionRows
        self.quotaWindows = quotaWindows
    }

    init(roster: NotchSessionRoster?, quota: NotchQuotaSummary, showingOlder: Bool = false) {
        let visible = roster?.visibleRows(showingOlder: showingOlder) ?? []
        sessionRows = visible.count
        answerRows = visible.contains(where: NotchSessionRoster.canAnswer) ? 1 : 0
        hasOlderLine = (roster?.olderCount ?? 0) > 0
        quotaWindows = quota.providers.map(\.windows.count).max() ?? 0
    }

    var expandedBodyHeight: CGFloat {
        if settingsPage { return Self.settingsBodyHeight }
        let quota: CGFloat = quotaWindows > 0 ? 34 + 43 * CGFloat(quotaWindows) + 10 : 0
        let header: CGFloat = 24 + 10
        let list: CGFloat = sessionRows > 0
            ? CGFloat(sessionRows) * Self.rowHeight + CGFloat(answerRows) * (Self.answerHeight + Self.pinnedHeaderHeight) + CGFloat(sessionRows - 1) * Self.rowSpacing
            : 72
        let older: CGFloat = hasOlderLine ? Self.olderLineHeight + Self.rowSpacing : 0
        let intro: CGFloat = introduction ? Self.introductionHeight + 10 : 0
        let work: CGFloat = showsRecentWork ? workHeight + 10 : 0
        return 6 + work + intro + quota + header + list + older + 14 + (keyboardMode ? 24 : 0)
    }
}
#endif
