// Protocol.swift — Bridge ↔ Client communication types
// Ported from shared/src/protocol.ts

import Foundation

// MARK: - Constants

enum BridgeConstants {
    static let wsPort = 9120
    static let httpPort = 9120
    static let reconnectIntervalMs = 3000
    static let stuckTimeoutMs = 5 * 60 * 1000
    static let wsPingIntervalMs = 15000
    static let wsActivityTimeoutMs = 30000
}

// MARK: - Enums

enum BillingType: String, Codable, Sendable {
    case subscription
    case api
    case unknown
}

// MARK: - Model / Session

struct ModelCatalogEntry: Codable, Sendable {
    let key: String
    let name: String
    let role: String  // "default" | "fallback-{n}" | "configured"
    let available: Bool

    init(key: String, name: String, role: String, available: Bool) {
        self.key = key
        self.name = name
        self.role = role
        self.available = available
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = try container.decodeIfPresent(String.self, forKey: .key) ?? ""
        name = try container.decode(String.self, forKey: .name)
        role = try container.decode(String.self, forKey: .role)
        available = try container.decode(Bool.self, forKey: .available)
    }
}

enum DashboardDataRules {
    // OpenClaw / Gateway visibility SSOT — hand-mirrored from
    // shared/src/session-utils.ts (isOpenClawSessionActive / hasOpenClawSession).
    // Keep all three (TS / Swift / Kotlin) in lockstep.
    //
    // "Active" = authenticated / can-route (gatewayConnected). Reachability and
    // health are topology hints only and MUST NOT materialize a session — that
    // is what kept a phantom OpenClaw alive on devices after it was off.
    static func isOpenClawSessionActive(gatewayConnected: Bool) -> Bool {
        gatewayConnected
    }

    static func hasOpenClawSession(_ sessions: [[String: Any]]) -> Bool {
        sessions.contains { ($0["agentType"] as? String) == "openclaw" }
    }

    static func hasOpenClawSession(_ sessions: [SessionInfo]) -> Bool {
        sessions.contains { $0.agentType == "openclaw" }
    }

    static func agentTypeRank(_ agentType: String?) -> Int {
        switch agentType {
        case "openclaw": 0
        case "hermes": 0     // general-purpose assistant, pinned with OpenClaw
        case "claude-code": 1
        case "codex-cli": 2
        case "codex-app": 3
        case "opencode": 4
        case "antigravity": 5
        // Kiro's own slots, and `others` moved off 6 to make room. This mirror
        // had gone stale against shared/src/session-utils.ts (and against the
        // D200H mirror, which was updated): every unknown agent shared rank 6
        // with kiro-cli, so the dashboard and the D200H preview ordered the
        // same session list differently.
        case "kiro-cli": 6
        case "kiro-ide": 7
        default: 8
        }
    }

    static func stateRank(_ state: String?) -> Int {
        switch state {
        case "processing": return 0
        case "awaiting_permission", "awaiting_option", "awaiting_diff": return 1
        case "idle": return 2
        case "disconnected": return 3
        default: return 4
        }
    }

    static func naturalLabelCompare(_ lhs: String, _ rhs: String) -> ComparisonResult {
        let standard = lhs.localizedStandardCompare(rhs)
        if standard != .orderedSame { return standard }
        return lhs.localizedCaseInsensitiveCompare(rhs)
    }

    /// Normalize a session weight to an integer inside the documented range.
    /// A missing weight collapses to 0, so unweighted sessions share the same
    /// neutral band; out-of-range values clamp so every platform computes the
    /// identical band. Mirrors shared `sessionWeight`.
    static func sessionWeight(_ weight: Int?) -> Int {
        SessionWeightRules.clamp(weight ?? 0)
    }

    static func sortSessions(_ sessions: [SessionInfo]) -> [SessionInfo] {
        sessions.sorted { lhs, rhs in
            // Three-way comparison, never subtraction — weights are
            // user-controlled and Int subtraction can trap on overflow.
            let lhsWeight = sessionWeight(lhs.weight)
            let rhsWeight = sessionWeight(rhs.weight)
            if lhsWeight != rhsWeight { return lhsWeight < rhsWeight }

            let typeRank = agentTypeRank(lhs.agentType) - agentTypeRank(rhs.agentType)
            if typeRank != 0 { return typeRank < 0 }

            let projectCompare = naturalLabelCompare(lhs.projectName ?? "", rhs.projectName ?? "")
            if projectCompare != .orderedSame { return projectCompare == .orderedAscending }

            let startDiff = startedAtTime(lhs.startedAt) - startedAtTime(rhs.startedAt)
            if startDiff != 0 { return startDiff < 0 }

            return naturalLabelCompare(lhs.id, rhs.id) == .orderedAscending
        }
    }

    #if os(macOS)
    static func sortSessions(_ sessions: [DaemonSessionEntry]) -> [DaemonSessionEntry] {
        sessions.sorted { lhs, rhs in
            let lhsWeight = sessionWeight(lhs.weight)
            let rhsWeight = sessionWeight(rhs.weight)
            if lhsWeight != rhsWeight { return lhsWeight < rhsWeight }

            let typeRank = agentTypeRank(lhs.agentType) - agentTypeRank(rhs.agentType)
            if typeRank != 0 { return typeRank < 0 }

            let projectCompare = naturalLabelCompare(lhs.projectName, rhs.projectName)
            if projectCompare != .orderedSame { return projectCompare == .orderedAscending }

            let startDiff = startedAtTime(lhs.startedAt) - startedAtTime(rhs.startedAt)
            if startDiff != 0 { return startDiff < 0 }

            return naturalLabelCompare(lhs.id, rhs.id) == .orderedAscending
        }
    }
    #endif

    static func sortSessionPayloads(_ sessions: [[String: Any]]) -> [[String: Any]] {
        sessions.sorted { lhs, rhs in
            let lhsWeight = sessionWeight((lhs["weight"] as? NSNumber)?.intValue ?? lhs["weight"] as? Int)
            let rhsWeight = sessionWeight((rhs["weight"] as? NSNumber)?.intValue ?? rhs["weight"] as? Int)
            if lhsWeight != rhsWeight { return lhsWeight < rhsWeight }

            let lhsType = lhs["agentType"] as? String
            let rhsType = rhs["agentType"] as? String
            let typeRank = agentTypeRank(lhsType) - agentTypeRank(rhsType)
            if typeRank != 0 { return typeRank < 0 }

            let lhsProject = (lhs["projectName"] as? String) ?? ""
            let rhsProject = (rhs["projectName"] as? String) ?? ""
            let projectCompare = naturalLabelCompare(lhsProject, rhsProject)
            if projectCompare != .orderedSame { return projectCompare == .orderedAscending }

            let lhsStartedAt = lhs["startedAt"] as? String
            let rhsStartedAt = rhs["startedAt"] as? String
            let startDiff = startedAtTime(lhsStartedAt) - startedAtTime(rhsStartedAt)
            if startDiff != 0 { return startDiff < 0 }

            let lhsId = (lhs["id"] as? String) ?? ""
            let rhsId = (rhs["id"] as? String) ?? ""
            return naturalLabelCompare(lhsId, rhsId) == .orderedAscending
        }
    }

    // Mirrors shared/src/session-utils.ts: top-level identity is authoritative.
    // Project names and activity are never evidence of a parent/child relation.
    static func foldCodexSessionPayloadsForDisplay(_ sessions: [[String: Any]]) -> [[String: Any]] {
        sessions
    }

    static func sortedModelCatalog(_ entries: [ModelCatalogEntry]) -> [ModelCatalogEntry] {
        entries.sorted(by: compareModelEntries)
    }

    static func canonicalizeModelCatalog(_ rows: [[String: Any]]) -> [[String: Any]] {
        var byKey: [String: [String: Any]] = [:]
        for row in rows {
            guard let key = row["key"] as? String, !key.isEmpty else { continue }
            byKey[key] = row
        }
        return byKey.values.sorted(by: compareModelRows)
    }

    static func mergedModelCatalog(existing: [[String: Any]], incoming: [[String: Any]]) -> [[String: Any]] {
        var byKey: [String: [String: Any]] = [:]
        for row in existing {
            guard let key = row["key"] as? String, !key.isEmpty else { continue }
            byKey[key] = row
        }
        for row in incoming {
            guard let key = row["key"] as? String, !key.isEmpty else { continue }
            byKey[key] = row
        }
        return byKey.values.sorted(by: compareModelRows)
    }

    /// Subtitle shown under the OpenClaw row in the HUD upstream rail. We
    /// only surface the model the user has marked as primary in OpenClaw
    /// (`role == "default"`); fallback tiers and user-configured extras stay
    /// hidden so the row reads as "what OpenClaw is routing to right now"
    /// instead of dumping the entire catalog. If no model carries the
    /// default role the row collapses to empty — promoting a non-default
    /// entry would silently override the explicit "primary only" rule.
    static func openClawDisplayLines(_ modelCatalog: [ModelCatalogEntry]) -> [String] {
        let primary = sortedModelCatalog(modelCatalog).first { $0.available && $0.role == "default" }
        guard let primary else { return [] }
        return [normalizedModelName(primary.name)]
    }

    private static func compareModelEntries(_ lhs: ModelCatalogEntry, _ rhs: ModelCatalogEntry) -> Bool {
        compareModelFields(
            lhsRole: lhs.role,
            lhsName: lhs.name,
            lhsKey: lhs.key,
            lhsAvailable: lhs.available,
            rhsRole: rhs.role,
            rhsName: rhs.name,
            rhsKey: rhs.key,
            rhsAvailable: rhs.available
        )
    }

    private static func compareModelRows(_ lhs: [String: Any], _ rhs: [String: Any]) -> Bool {
        compareModelFields(
            lhsRole: lhs["role"] as? String ?? "configured",
            lhsName: lhs["name"] as? String ?? "",
            lhsKey: lhs["key"] as? String ?? "",
            lhsAvailable: lhs["available"] as? Bool ?? true,
            rhsRole: rhs["role"] as? String ?? "configured",
            rhsName: rhs["name"] as? String ?? "",
            rhsKey: rhs["key"] as? String ?? "",
            rhsAvailable: rhs["available"] as? Bool ?? true
        )
    }

    private static func compareModelFields(
        lhsRole: String,
        lhsName: String,
        lhsKey: String,
        lhsAvailable: Bool,
        rhsRole: String,
        rhsName: String,
        rhsKey: String,
        rhsAvailable: Bool
    ) -> Bool {
        let roleRankDiff = modelRoleRank(lhsRole) - modelRoleRank(rhsRole)
        if roleRankDiff != 0 { return roleRankDiff < 0 }

        if lhsAvailable != rhsAvailable { return lhsAvailable && !rhsAvailable }

        let nameCompare = normalizedModelName(lhsName).localizedCaseInsensitiveCompare(normalizedModelName(rhsName))
        if nameCompare != .orderedSame { return nameCompare == .orderedAscending }

        return lhsKey.localizedCaseInsensitiveCompare(rhsKey) == .orderedAscending
    }

    static func startedAtTime(_ startedAt: String?) -> TimeInterval {
        guard let startedAt,
              let date = ISO8601DateFormatter().date(from: startedAt) else {
            return .greatestFiniteMagnitude
        }
        return date.timeIntervalSince1970
    }

    private static func modelRoleRank(_ role: String) -> Int {
        if role == "default" { return 0 }
        if role.hasPrefix("fallback-"),
           let suffix = role.split(separator: "-").last,
           let number = Int(suffix) {
            return 100 + number
        }
        return 10_000
    }

    private static func normalizedModelName(_ name: String) -> String {
        name
            .replacingOccurrences(of: "DeepSeek: DeepSeek ", with: "DeepSeek ")
            .replacingOccurrences(of: "DeepSeek:", with: "DeepSeek")
            .replacingOccurrences(of: "GPT: GPT ", with: "GPT ")
            .replacingOccurrences(of: "GLM: GLM ", with: "GLM ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

}

struct OcSessionStatus: Codable, Sendable {
    var model: String?
    var contextTokens: Int?
    var messageCount: Int?
    var uptime: String?
    var sessionId: String?
}

// MARK: - Ollama

struct OllamaModel: Codable, Sendable {
    let name: String
    let size: Int
    let sizeVram: Int
    /// Optional catalog classification; independent of runtime residency.
    var kind: String? = nil
}

struct ModelResidency: Codable, Sendable, Equatable {
    var known: Bool
    var models: [String]
}

struct OllamaStatus: Codable, Sendable {
    let available: Bool
    let models: [OllamaModel]
    var residency: ModelResidency? = nil
    var installedModelsKnown: Bool? = nil
}

struct SubscriptionInfo: Codable, Sendable {
    let name: String
    var until: String?
}

struct AntigravityStatusInfo: Codable, Sendable {
    var planName: String?
    var availableCredits: Int?
    var minimumCreditAmountForUsage: Int?
    var subscriptionActiveUntil: String?
}

/// One Codex (ChatGPT) rate-limit window, mirroring the Claude 5h/7d shape.
/// Sourced from the user's own local Codex session rollout files.
struct CodexRateLimitWindow: Codable, Sendable {
    var usedPercent: Double?
    var windowMinutes: Int?
    var resetsAt: String?
    /// True when this window's snapshot has expired (set centrally by the daemon).
    /// Renderers dim the gauge and show a "stale" marker instead of "now".
    ///
    /// The HARD signal — some consumers drop the gauge entirely on it. A merely
    /// OLD snapshot of a still-live window must never set it; that rides
    /// `CodexRateLimits.capturedAt`.
    var stale: Bool?
}

/// Codex credit balance — the metering credit-based plans report (e.g.
/// `limit_id: "premium"`) when the 5h/7d windows are null.
struct CodexCredits: Codable, Sendable {
    var hasCredits: Bool?
    var unlimited: Bool?
    var balance: String?
}

/// Codex usage limits parsed from local rollout files. `primary` ≈ 5h window,
/// `secondary` ≈ weekly window — same idea as the Claude 5h/7d gauges. Credit-
/// based plans report null windows and convey usage via `credits` + `limitId`.
struct CodexRateLimits: Codable, Sendable {
    var primary: CodexRateLimitWindow?
    var secondary: CodexRateLimitWindow?
    var planType: String?
    var limitId: String?
    var credits: CodexCredits?
    /// ISO-8601 instant this snapshot was WRITTEN by Codex (the rate-limit line's
    /// own timestamp, else the rollout file's mtime).
    ///
    /// The only field that separates "94% right now" from "94% four hours ago":
    /// Codex usage is read passively from rollout files, so the numbers freeze
    /// when Codex stops being used, and `stale` cannot expose that — it fires only
    /// once the window has ENDED, which for the weekly window is up to 7 days out.
    var capturedAt: String?
    /// Additional Luna-only pool, separate from the account 5h/7d windows.
    /// Reported by the Node daemon's live Codex reading.
    var lunaReserve: CodexLunaReserve?
}

/// Luna-only reserve returned as an additional Codex rate-limit pool.
struct CodexLunaReserve: Codable, Sendable {
    var usedPercent: Double
    var resetsAt: String?
    var regularResetsAt: String?
    var available: Bool?
}

extension CodexRateLimits {
    /// The Luna reserve while it replaces the account windows — mirror of
    /// `selectedLunaReserve` in shared/src/usage-presentation.ts, with the
    /// numeric predicate from the generated `UsagePresentation.lunaActive`.
    /// A reported reserve alone is not exhaustion: only a live account window
    /// at 100% hands the Codex gauges to the reserve, and the next snapshot
    /// with no exhausted window restores them.
    func activeLunaReserve(now: Date = Date()) -> CodexLunaReserve? {
        guard let reserve = lunaReserve else { return nil }
        func instant(_ iso: String?) -> Date? {
            guard let iso else { return nil }
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        }
        if let reset = instant(reserve.resetsAt), reset <= now { return nil }
        func live(_ window: CodexRateLimitWindow?) -> Double {
            guard let window, window.stale != true, let used = window.usedPercent else { return -1 }
            if let reset = instant(window.resetsAt), reset <= now { return -1 }
            return used
        }
        return UsagePresentation.lunaActive(live(primary), live(secondary), reserve.usedPercent) ? reserve : nil
    }

    /// Mirror of `codexCreditBalance` (shared/src/usage-presentation.ts): the
    /// numeric balance `UsagePresentation.creditsActive` reads. Absent → -1,
    /// unlimited → +infinity, `hasCredits == false` is an explicit zero, and an
    /// unparseable balance is unknown (-1).
    var creditBalance: Double {
        guard let credits else { return -1 }
        if credits.unlimited == true { return .infinity }
        if credits.hasCredits == false { return 0 }
        guard let raw = credits.balance?.trimmingCharacters(in: .whitespaces), !raw.isEmpty,
              let value = Double(raw), value.isFinite else { return -1 }
        return value
    }

    /// Purchased credits while they replace an exhausted plan window — mirror
    /// of `selectedCodexCredits` in shared/src/usage-presentation.ts, gated by
    /// the generated `UsagePresentation.creditsActive`. Only a live window at
    /// 100% with a positive balance qualifies: a zero balance is not being
    /// spent, and a windowless credit plan keeps its own "N credits" readout.
    /// Where a surface fits one Codex reading only, this outranks the Luna
    /// reserve — credits are what the account is actually spending.
    func activeCodexCredits(now: Date = Date()) -> ActiveCodexCredits? {
        func instant(_ iso: String?) -> Date? {
            guard let iso else { return nil }
            let fractional = ISO8601DateFormatter()
            fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        }
        func live(_ window: CodexRateLimitWindow?) -> Double {
            guard let window, window.stale != true, let used = window.usedPercent else { return -1 }
            if let reset = instant(window.resetsAt), reset <= now { return -1 }
            return used
        }
        let balance = creditBalance
        guard UsagePresentation.creditsActive(live(primary), live(secondary), balance) else { return nil }
        // The LATEST exhausted reset: credits are spent until every exhausted
        // window is back, so the earlier reset would promise relief too soon.
        let latest = [primary, secondary]
            .compactMap { window -> (String, Date)? in
                guard live(window) >= 100, let iso = window?.resetsAt, let at = instant(iso) else { return nil }
                return (iso, at)
            }
            .max { $0.1 < $1.1 }
        return ActiveCodexCredits(balance: balance, regularResetsAt: latest?.0)
    }
}

/// Remaining purchased credits while they replace an exhausted plan window
/// (`SelectedCodexCredits` in shared/src/usage-presentation.ts).
struct ActiveCodexCredits: Equatable, Sendable {
    /// Remaining balance; +infinity when unlimited.
    var balance: Double
    /// When the exhausted plan window resets and credits stop being spent.
    var regularResetsAt: String?

    /// "62.5K" — the generated `UsagePresentation.formatCreditBalance`.
    var formatted: String { UsagePresentation.formatCreditBalance(balance) }
}

/// A z.ai quota window — the shared window shape plus WHICH QUANTITY it
/// meters: token/credits windows (`tokens`) or the MCP tool-call quota
/// (`mcp`). A surface must never present one as the other; the label follows
/// the quantity ("5h" vs "MCP").
struct ZaiWindow: Codable, Sendable {
    var usedPercent: Double? = nil
    var windowMinutes: Int? = nil
    var resetsAt: String? = nil
    var stale: Bool? = nil
    var quantity: String? = nil
}

/// Z.ai (GLM Coding Plan) usage limits — a direct provider-account reading,
/// not a passive local snapshot. Same slot grammar as `CodexRateLimits`;
/// `limitId` carries which quantity the secondary window is (weekly credits
/// vs the monthly MCP quota). Parsed by the generated `ZaiQuotaRules`.
struct ZaiRateLimits: Codable, Sendable {
    var authFailed: Bool? = nil
    var primary: ZaiWindow?
    var secondary: ZaiWindow?
    var planType: String?
    var limitId: String?
    /// ISO-8601 instant this reading was fetched. Consumers derive age from it
    /// against their own clock — same contract as `CodexRateLimits.capturedAt`.
    var capturedAt: String?
}

/// Convenience over the generated `CodexUsageFreshness` (see
/// `CodexFreshnessRules.generated.swift`, SSOT `shared/src/format-utils.ts`):
/// unwraps the window's `stale` flag so call sites can pass the window itself.
extension CodexUsageFreshness {
    static func footnote(
        window: CodexRateLimitWindow?,
        capturedAt: String?,
        now: Date = Date()
    ) -> String? {
        guard let window else { return nil }
        return footnote(stale: window.stale == true, capturedAt: capturedAt, now: now)
    }
}

// MARK: - Button / Encoder State (Bridge → Client)

struct ButtonSlotState: Codable, Sendable {
    let slot: Int
    let title: String
    var subtitle: String?
    let bgColor: String
    let textColor: String
    let enabled: Bool
    var icon: String?
    var badge: String?
    var action: String?
    var dim: Bool?
}

struct EncoderSlotState: Codable, Sendable {
    let slot: Int
    let encoderType: String  // utility | action | terminal | voice
    let header: String
    var value: String?
    var icon: String?
    let accentColor: String
    var progress: Double?
    var counter: String?
    var detail: String?
    var voiceState: String?  // idle | recording | transcribing | error | review
    var recordingMs: Int?
    var transcription: String?
}

struct DeckSlotConfig: Codable, Sendable {
    let slot: Int
    let actionType: String
    var settings: [String: AnyCodable]?
}

// MARK: - Session Info

struct SessionInfo: Codable, Sendable, Identifiable {
    /// Presentation only. Nil retains a prior hint; empty explicitly clears it.
    var displayName: String? = nil
    let id: String
    let port: Int
    let projectName: String?
    var agentType: String?
    var alive: Bool = true
    var state: String?
    var modelName: String?
    var effortLevel: String?
    var startedAt: String?
    /// Explicit deck/tab sort override (default 0); lower sorts first. Set via
    /// `agentdeck <agent> --weight <n>`. Mirrors shared SessionInfo.weight.
    var weight: Int?
    var currentTool: String?
    var groupSize: Int?
    var foldedSessionIds: [String]?
    /// Awaiting prompt question text (managed PTY or observed hook overlay).
    var question: String?
    /// Supporting lines under `question` — the reason approval was demanded, the
    /// cwd, the originating session key. Newline separated, most-decisive-first,
    /// and additive: a surface with no room ignores it. Without it a deck asks
    /// the user to approve a command with no statement of what is being asked
    /// or why, which is how 7 of 8 real OpenClaw approvals went unanswered.
    var questionDetail: String?
    /// Plain-language headline for a command approval. Display only: `question`
    /// stays the echo a press carries, since two commands can share a summary.
    var questionSummary: String?
    /// Per-session prompt choices. For an observed session these are pressable
    /// only when `liveAnswerable` is true — otherwise the daemon has no way to
    /// deliver the answer and the UI must point the user at their terminal.
    var options: [PromptOption]?
    var promptType: PromptType?
    var navigable: Bool?
    var controlMode: String?
    /// Set while a daemon holds a PreToolUse permission gate for this session:
    /// devices render Allow/Deny and reply with `permission_decision`. Never set
    /// for an AskUserQuestion — a binary control would collapse a
    /// multiple-choice question (those ride `liveAnswerable` + `select_option`).
    var requestId: String?
    var promptInstanceId: String?
    /// Will a press on `options` reach the agent? True when the daemon can type
    /// into the session's terminal (CLI daemon only) OR is holding the
    /// session's AskUserQuestion open to answer it with the choice. Sent in
    /// both polarities, so decode absence as "unknown", never as true.
    var liveAnswerable: Bool?
    /// Explicit false from an observation-only producer withdraws input controls.
    var controllerInput: Bool?
    /// Observed sessions: a soft STOP is pending (deny at the next tool call).
    var stopRequested: Bool?
    /// Observed sessions: prompts queued for delivery at the turn's end.
    var queuedDirectives: Int?
    /// One AskUserQuestion call may hold several question groups, presented one
    /// at a time (`question`/`options` are the active one). Present only for a
    /// multi-group prompt, so a surface can render "Q 2/3".
    var askGroupIndex: Int?
    var askGroupCount: Int?
    /// Shared per-session "what is this agent doing" one-liner, computed by the
    /// bridge (session-activity.ts heuristic → Foundation Models upgrade).
    /// SSOT for the session summary line — render this instead of hand-rolling
    /// model/state strings so all surfaces (TRMNL 7.5"/Android/Apple) agree.
    var activity: String?
    /// Observed CI wait. Nil clears the optional display axis.
    var waitingOn: CiWaitStatus?
    /// Live child-agent census. A SECOND axis to `state`, not a correction to
    /// it: a parent whose turn closed is genuinely `idle` while its subagents
    /// keep working, and the row said "idle" through a half-hour fan-out.
    ///
    /// Absent means "no child was ever seen here", never "zero right now" — the
    /// daemon keeps emitting an explicit zero once a session has had children,
    /// because a field that vanishes when the last child exits latches its last
    /// count forever under retain-on-absent merging.
    var subagents: SubagentSummary?
    /// Active background work; explicit zero clears, nil is unknown.
    /// Includes shell jobs and is not an additional child-agent count.
    var backgroundTaskCount: Int?
    /// Background work still alive but no longer active (a long-running server,
    /// monitor or idle teammate). Same emission rule; the row stays idle.
    var backgroundStandbyCount: Int?
    /// Cross-session coordination census — see `CoordinationSummary`. Same
    /// emission rule as `subagents`: zeros once observed, absent only when the
    /// session has never had a relation.
    var coordination: CoordinationSummary?
    /// The process that hosts the session, when the daemon knows it.
    var pid: Int?
}

/// Live child-agent census for one session. See `SessionInfo.subagents`.
///
/// Children never appear as `SessionInfo` rows of their own: they are not
/// separately steerable, and they would flood a deck sized for sessions.
struct SubagentSummary: Codable, Sendable, Equatable {
    /// Children currently running (started, no stop seen).
    var active: Int
    /// Highest concurrent `active` since it last reached zero — the width of
    /// the current fan-out, which `active` alone loses as children drain.
    var peak: Int
    /// Children finished in this wave.
    var completed: Int
    /// Epoch ms of the most recent child stop.
    var lastCompletedAt: Double?
}

/// Live cross-session coordination census — the second axis beside
/// `subagents`, for work divided WITHOUT a SubagentStart: `claude -p` workers
/// spawned from a background Bash, peer sessions messaged over SendMessage,
/// and background processes the session is waiting on. Observed only, never
/// inferred from shared project membership. Mirrors shared CoordinationSummary.
struct CoordinationSummary: Codable, Sendable, Equatable {
    /// Background processes started by this session still running.
    var backgroundJobs: Int
    /// Peer sessions spawned by this session whose process is still alive.
    var spawnedActive: Int
    /// Peer sessions spawned by this session that have ended.
    var spawnedCompleted: Int
    /// Cross-session messages received / sent in this session.
    var messagesIn: Int
    var messagesOut: Int
    /// Name of the most recent peer messaged with, if the evidence carried one.
    var lastPeerName: String?
    /// Epoch ms of the most recent relation observation.
    var lastRelationAt: Double?
}

// MARK: - Bridge Events (Bridge → Client)

struct StateUpdateEvent: Codable, Sendable {
    let type: String  // "state_update"
    let state: String

    // CodingKeys excludes moduleHealth (parsed manually from raw JSON)
    private enum CodingKeys: String, CodingKey {
        case type, state, permissionMode, agentType, sessionId, focusedSessionId, agentCapabilities, daemonCheckpoint, deviceSecurityTransfer, deviceSecurityRecovery
        case currentTool, toolInput, toolProgress, projectName, modelName, effortLevel
        case billingType, options, promptType, question, navigable, cursorIndex
        case suggestedPrompt, modelCatalog, sessionStatus, remoteUrl, pairingUrl
        case workerSessionCount, ollamaStatus, mlxModels, subscriptions
        case codexAuthMode, codexWebAuthConnected, codexPlanType
        case codexAccountId, codexSubscriptionActiveUntil, codexLastRefreshAt
        case antigravityStatus, gatewayAvailable, gatewayConnected, gatewayHasError
        case gatewayAuthStatus, gatewayAuthRequestId, gatewayAuthMessage, gatewayDeviceId
        case daemonPort, mlxModelCatalog, mlxResidency
        case voiceAssistantState, voiceAssistantText, voiceAssistantResponseText
    }
    var permissionMode: String?
    var daemonCheckpoint: String?
    var deviceSecurityTransfer: String?
    var deviceSecurityRecovery: String?
    var deliveryToken: BridgeDeliveryToken?
    var agentType: String?
    /// Session ID associated with this state payload. In daemon mode this is
    /// the latest hook-attributed session, not necessarily the user's focus.
    var sessionId: String?
    /// Session explicitly focused by the user. Daemons keep this separate from
    /// `sessionId` so active sessions can change without moving selection UI.
    var focusedSessionId: String?
    var agentCapabilities: AgentCapabilities?
    var currentTool: String?
    var toolInput: String?
    var toolProgress: String?
    var projectName: String?
    var modelName: String?
    var effortLevel: String?
    var billingType: String?
    var options: [PromptOption]?
    var promptType: String?
    var question: String?
    var navigable: Bool?
    var cursorIndex: Int?
    var suggestedPrompt: String?
    var modelCatalog: [ModelCatalogEntry]?
    var sessionStatus: OcSessionStatus?
    var remoteUrl: String?
    var pairingUrl: String?
    var workerSessionCount: Int?
    var ollamaStatus: OllamaStatus?
    var mlxResidency: ModelResidency?
    var mlxModels: [String]?
    var subscriptions: [SubscriptionInfo]?
    var codexAuthMode: String?
    var codexWebAuthConnected: Bool?
    var codexPlanType: String?
    var codexAccountId: String?
    var codexSubscriptionActiveUntil: String?
    var codexLastRefreshAt: String?
    var antigravityStatus: AntigravityStatusInfo?
    var gatewayAvailable: Bool?
    var gatewayConnected: Bool?
    var gatewayHasError: Bool?
    var gatewayAuthStatus: String?
    var gatewayAuthRequestId: String?
    var gatewayAuthMessage: String?
    var gatewayDeviceId: String?
    var daemonPort: Int?
    var mlxModelCatalog: [String]?
    var voiceAssistantState: String?  // idle | listening | processing | speaking | disabled
    var voiceAssistantText: String?
    var voiceAssistantResponseText: String?

    // Module health — parsed manually from raw JSON (not Codable)
    var moduleHealth: ModuleHealthState?
}

/// A per-model scoped usage limit (e.g. the Claude weekly cap for a specific
/// model). Distinct from the account-wide 5h/7d windows: a scoped model can be
/// the ACTIVE binding constraint while 5h/7d still read low. Mirrors the TS
/// `ScopedUsageLimit` in shared/src/protocol.ts.
struct ScopedUsageLimit: Codable, Sendable {
    var kind: String?
    var label: String
    var percent: Double
    var severity: String?
    var resetsAt: String?
    var active: Bool?

    /// Sanitized + truncated label for a compact surface (topology rail chip,
    /// menubar gauge row). The `limits[]` payload is undocumented, so drop control
    /// characters and collapse whitespace before truncating — a raw `.prefix(n)`
    /// would let a stray newline break the row layout. Swift counterpart of the
    /// shared `formatScopedLabel`, minus the uppercasing (these surfaces render
    /// the model name in its natural case).
    func compactLabel(_ max: Int) -> String {
        let collapsed = label
            .components(separatedBy: CharacterSet.controlCharacters.union(.whitespacesAndNewlines))
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return collapsed.isEmpty ? "MODEL" : String(collapsed.prefix(max))
    }
}

// `ChatGPTPlan.displayName` lives in CodexFreshnessRules.generated.swift — the
// tier table is generated from the TS SSOT (CHATGPT_PLAN_DISPLAY_NAMES) so the
// two daemons cannot name the same account differently.

struct UsageEvent: Codable, Sendable {
    let type: String  // "usage_update"
    var sessionDurationSec: Int?
    var inputTokens: Int?
    var outputTokens: Int?
    var toolCalls: Int?
    var estimatedCostUsd: Double?
    var sessionPercent: Double?
    var costSpent: Double?
    var costLimit: Double?
    var resetTime: String?
    var resetDate: String?
    /// Full Claude window snapshot; missing windows explicitly retire prior values.
    var claudeUsageSnapshot: Bool?
    var fiveHourPercent: Double?
    var fiveHourResetsAt: String?
    var sevenDayPercent: Double?
    var sevenDayResetsAt: String?
    var scopedLimits: [ScopedUsageLimit]?
    var extraUsageEnabled: Bool?
    var extraUsageMonthlyLimit: Double?
    var extraUsageUsedCredits: Double?
    var extraUsageUtilization: Double?
    var oauthConnected: Bool?
    var ollamaStatus: OllamaStatus?
    var usageStale: Bool?
    var tokenStatus: String?  // "valid" | "expired" | "missing" | "unknown"
    var codexAuthMode: String?
    var codexWebAuthConnected: Bool?
    var codexPlanType: String?
    var codexAccountId: String?
    var codexSubscriptionActiveUntil: String?
    var codexLastRefreshAt: String?
    var codexRateLimits: CodexRateLimits?
    var zaiRateLimits: ZaiRateLimits?
    var modelCatalog: [ModelCatalogEntry]?
    var mlxResidency: ModelResidency?
    var mlxModels: [String]?
    var mlxModelCatalog: [String]?
    var subscriptions: [SubscriptionInfo]?
    var antigravityStatus: AntigravityStatusInfo?

    // Anthropic Admin API usage (when user has pasted a Console Admin
    // API key in Settings). Independent from Pro/Max subscription
    // quota above — these fields are for API spend tracking.
    var adminApiKeyPresent: Bool?
    var adminApiTodayInputTokens: Int?
    var adminApiTodayOutputTokens: Int?
    var adminApiTodayCacheReadTokens: Int?
    var adminApiTodayCacheCreationTokens: Int?
    var adminApiMonthInputTokens: Int?
    var adminApiMonthOutputTokens: Int?
    var adminApiMonthCacheReadTokens: Int?
    var adminApiMonthCacheCreationTokens: Int?
    var adminApiTopModels: [AdminApiModelUsage]?
    var adminApiFetchedAt: Double?
    var adminApiStale: Bool?
}

struct ConnectionEvent: Codable, Sendable {
    let type: String  // "connection"
    let status: String  // connected | reconnecting | disconnected
    var sessionId: String?
}

struct VoiceStateEvent: Codable, Sendable {
    let type: String  // "voice_state"
    let state: String  // idle | recording | transcribing | error
    var text: String?
    var error: String?
}

struct DisplayDimInstruction: Codable, Sendable {
    let enabled: Bool
    let mode: String   // "off" | "min"
    let level: Int     // 1-100 percent
}

struct DisplayStateEvent: Codable, Sendable {
    let type: String  // "display_state"
    let displayOn: Bool
    /// How to dim on sleep. Absent ⇒ legacy full-off (see DisplayDimInstruction).
    var dim: DisplayDimInstruction?
}

struct SessionsListEvent: Codable, Sendable {
    let type: String  // "sessions_list"
    let sessions: [SessionInfo]
    var assistants: [DeckAssistant] = []
    var externalTasks: ExternalTaskSnapshot? = nil
    var displayAssistants: [DeckAssistant] {
        assistants + (externalTasks?.observations.compactMap(\.display) ?? [])
    }
    #if AGENTDECK_DOT_PREVIEW
    var dot: DotSurfaceSnapshot? = nil
    #endif
}

extension SessionsListEvent {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        type = try values.decode(String.self, forKey: .type)
        sessions = try values.decode([SessionInfo].self, forKey: .sessions)
        // An invalid optional display signal must never hide a session or a pending question.
        assistants = DeckAssistant.validated((try? values.decode([DeckAssistant].self, forKey: .assistants)) ?? [])
        externalTasks = try? values.decode(ExternalTaskSnapshot.self, forKey: .externalTasks)
        #if AGENTDECK_DOT_PREVIEW
        dot = try values.decodeIfPresent(DotSurfaceSnapshot.self, forKey: .dot)
        #endif
    }
}

struct PromptOptionsEvent: Codable, Sendable {
    let type: String  // "prompt_options"
    var sessionId: String?
    var focusedSessionId: String?
    let promptType: String
    var question: String?
    let options: [PromptOption]
}

struct ButtonStateEvent: Codable, Sendable {
    let type: String  // "button_state"
    let buttons: [ButtonSlotState]
}

struct EncoderStateEvent: Codable, Sendable {
    let type: String  // "encoder_state"
    let encoders: [EncoderSlotState]
    var takeoverActive: Bool?
}

struct DeckSlotMapEvent: Codable, Sendable {
    let type: String  // "deck_slot_map"
    var buttons: [DeckSlotConfig]?
    var encoders: [DeckSlotConfig]?
}

struct UserPromptEvent: Codable, Sendable {
    let type: String  // "user_prompt"
    let text: String
}

// MARK: - Timeline Events

struct TimelineEventMsg: Codable, Sendable {
    let type: String  // "timeline_event"
    let entry: TimelineEntry
    var upsert: Bool?
}

struct TimelineHistoryMsg: Codable, Sendable {
    let type: String  // "timeline_history"
    let entries: [TimelineEntry]
}

// MARK: - Bridge Event Union

struct PromptDecisionResult: Codable, Sendable {
    enum Status: String, Codable, Sendable { case recorded, submitted, expired, rejected }
    let sessionId: String
    let promptInstanceId: String
    let decisionId: String
    let status: Status
}

enum BridgeEvent: Sendable {
    case promptDecisionResult(PromptDecisionResult)
    case stateUpdate(StateUpdateEvent)
    case usageUpdate(UsageEvent)
    case connection(ConnectionEvent)
    case voiceState(VoiceStateEvent)
    case displayState(DisplayStateEvent)
    case sessionsList(SessionsListEvent)
    case promptOptions(PromptOptionsEvent)
    case buttonState(ButtonStateEvent)
    case encoderState(EncoderStateEvent)
    case deckSlotMap(DeckSlotMapEvent)
    case userPrompt(UserPromptEvent)
    case timelineEvent(TimelineEventMsg)
    case timelineHistory(TimelineHistoryMsg)
}

// MARK: - Plugin Commands (Client → Bridge)

enum PluginCommand: Encodable, Sendable {
    case registerDashboard
    case promptDecision(sessionId: String, promptInstanceId: String, decisionId: String, question: String, index: Int)
    case respond(value: String)
    /// Answer an awaiting prompt. `sessionId` addresses the session directly
    /// instead of relying on a preceding `focus_session` relay; `question`
    /// echoes what was on screen so the daemon can drop a press that answers a
    /// question the prompt has already moved past (multi-group
    /// AskUserQuestion). Both optional — older daemons ignore them.
    case selectOption(index: Int, sessionId: String? = nil, question: String? = nil)
    case sendPrompt(text: String)
    case switchMode(mode: String?)
    case interrupt
    case interruptSession(sessionId: String)
    case escape
    case voice(action: String)
    case queryUsage
    case daemonCheckpointAck(checkpointId: String)
    case deviceSecurityAck(pid: Int, nonce: String)
    case deviceSecurityRestore(pid: Int, nonce: String, transfer: String)
    case diag(action: String)
    case utility(action: String, value: Int?)
    case focusSession(sessionId: String)
    case focusExternalTask(id: String, revision: Int64, compose: Bool = false)
    case clearSessionFocus
    case permissionDecision(requestId: String, decision: String)

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DynamicCodingKey.self)
        switch self {
        case .registerDashboard:
            try container.encode("client_register", forKey: .init("type"))
            #if os(macOS)
            try container.encode("mac-dashboard", forKey: .init("clientType"))
            #else
            try container.encode("ios-dashboard", forKey: .init("clientType"))
            #endif
        case .respond(let value):
            try container.encode("respond", forKey: .init("type"))
            try container.encode(value, forKey: .init("value"))
        case let .promptDecision(session, instance, decision, question, index):
            try container.encode("prompt_decision", forKey: .init("type"))
            try container.encode(session, forKey: .init("sessionId"))
            try container.encode(instance, forKey: .init("promptInstanceId"))
            try container.encode(decision, forKey: .init("decisionId"))
            try container.encode(question, forKey: .init("question"))
            try container.encode(index, forKey: .init("index"))
        case .selectOption(let index, let sessionId, let question):
            try container.encode("select_option", forKey: .init("type"))
            try container.encode(index, forKey: .init("index"))
            if let sessionId { try container.encode(sessionId, forKey: .init("sessionId")) }
            if let question { try container.encode(question, forKey: .init("question")) }
        case .sendPrompt(let text):
            try container.encode("send_prompt", forKey: .init("type"))
            try container.encode(text, forKey: .init("text"))
        case .switchMode(let mode):
            try container.encode("switch_mode", forKey: .init("type"))
            if let mode { try container.encode(mode, forKey: .init("mode")) }
        case .interruptSession(let sessionId):
            try container.encode("session_command", forKey: .init("type"))
            try container.encode(sessionId, forKey: .init("sessionId"))
            try container.encode(["type": "interrupt"], forKey: .init("command"))
        case .interrupt:
            try container.encode("interrupt", forKey: .init("type"))
        case .escape:
            try container.encode("escape", forKey: .init("type"))
        case .voice(let action):
            try container.encode("voice", forKey: .init("type"))
            try container.encode(action, forKey: .init("action"))
        case .queryUsage:
            try container.encode("query_usage", forKey: .init("type"))
        case .deviceSecurityAck(let pid, let nonce):
            try container.encode("device_security_ack", forKey: .init("type"))
            try container.encode(pid, forKey: .init("pid"))
            try container.encode(nonce, forKey: .init("nonce"))
        case .deviceSecurityRestore(let pid, let nonce, let transfer):
            try container.encode("device_security_restore", forKey: .init("type"))
            try container.encode(pid, forKey: .init("pid"))
            try container.encode(nonce, forKey: .init("nonce"))
            try container.encode(transfer, forKey: .init("transfer"))
        case .daemonCheckpointAck(let id):
            try container.encode("daemon_checkpoint_ack", forKey: .init("type"))
            try container.encode(id, forKey: .init("checkpointId"))
        case .diag(let action):
            try container.encode("diag", forKey: .init("type"))
            try container.encode(action, forKey: .init("action"))
        case .utility(let action, let value):
            try container.encode("utility", forKey: .init("type"))
            try container.encode(action, forKey: .init("action"))
            if let value { try container.encode(value, forKey: .init("value")) }
        case .focusExternalTask(let id, let revision, let compose):
            if compose { try container.encode("compose", forKey: .init("intent")) }
            try container.encode("external_task_focus", forKey: .init("type"))
            try container.encode(1, forKey: .init("version"))
            try container.encode(id, forKey: .init("id"))
            try container.encode(revision, forKey: .init("revision"))
        case .focusSession(let sessionId):
            try container.encode("focus_session", forKey: .init("type"))
            try container.encode(sessionId, forKey: .init("sessionId"))
        case .clearSessionFocus:
            try container.encode("clear_session_focus", forKey: .init("type"))
        case .permissionDecision(let requestId, let decision):
            try container.encode("permission_decision", forKey: .init("type"))
            try container.encode(requestId, forKey: .init("requestId"))
            try container.encode(decision, forKey: .init("decision"))
        }
    }
}

// MARK: - Helpers

struct DynamicCodingKey: CodingKey {
    var stringValue: String
    var intValue: Int?
    init(_ string: String) { self.stringValue = string; self.intValue = nil }
    init?(stringValue: String) { self.stringValue = stringValue; self.intValue = nil }
    init?(intValue: Int) { self.stringValue = "\(intValue)"; self.intValue = intValue }
}

/// Type-erased Codable wrapper for heterogeneous dictionaries
struct AnyCodable: Codable, @unchecked Sendable {
    let value: Any

    init(_ value: Any) { self.value = value }

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let b = try? container.decode(Bool.self) { value = b }
        else if let i = try? container.decode(Int.self) { value = i }
        else if let d = try? container.decode(Double.self) { value = d }
        else if let s = try? container.decode(String.self) { value = s }
        else if let a = try? container.decode([AnyCodable].self) { value = a.map(\.value) }
        else if let o = try? container.decode([String: AnyCodable].self) { value = o.mapValues(\.value) }
        else { value = NSNull() }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch value {
        case let b as Bool: try container.encode(b)
        case let i as Int: try container.encode(i)
        case let d as Double: try container.encode(d)
        case let s as String: try container.encode(s)
        default: try container.encodeNil()
        }
    }
}

/// CI evidence is independent of agent state; a full session row clears nil.
struct CiWaitStatus: Codable, Equatable, Sendable {
    var kind: String
    var provider: String
    var phase: String
    var agentWaiting: Bool
    var evidence: String
    var openedAt: Int
    var checks: CiWaitChecks?
    var runUrl: String?
    var repo: String?
    var ref: String?
    var pr: Int?
    var runId: Int?
}

struct CiWaitChecks: Codable, Equatable, Sendable {
    var total: Int
    var passed: Int
    var failed: Int
    var pending: Int
}
