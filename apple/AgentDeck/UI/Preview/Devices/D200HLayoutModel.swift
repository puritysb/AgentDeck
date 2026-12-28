// D200HLayoutModel.swift — hand-maintained Swift port of the shared D200H /
// Ulanzi deck layout engine (`shared/src/d200h-layout.ts`, `buildSessionDeck`
// + its slot/command model, plus the ordering helpers from
// `shared/src/session-utils.ts` it depends on).
//
// WHY THIS EXISTS
// The Ulanzi Studio plugin (plugin-ulanzi) drives the physical D200H Deck Dock
// by calling `buildSessionDeck` from `@agentdeck/shared`. The Apple app's
// Device Preview screen used to hand-draw a schematic that did NOT match what
// the hardware shows. This file reproduces the *layout semantics* of
// `buildSessionDeck` so the preview renders the same slot grid the firmware
// actually produces: the session-centric two-level UX (list ↔ detail), the
// same session ordering + independent Codex identities, the same fixed utility keys
// (BACK / STOP / ESC / MORE), the same usage-tile reservation, and the OFFLINE
// AgentDeck brand-mark hero.
//
// ─────────────────────────────────────────────────────────────────────────────
// KEEP IN SYNC: this is a hand port. When `buildSessionDeck` (or the
// `sortSessions` / `foldCodexSessionsForDisplay` / `USAGE_PREFERRED_POS` logic
// it relies on) changes in the TS engine, re-port the corresponding code here.
// The visual/layout semantics must stay complete.
//
// The SYNC-HASH lines below pin the exact origin blobs this port was reconciled
// against; `scripts/check-preview-mirror-sync.mjs` verifies they match the
// current `git hash-object` of each file and fails CI when the origin drifts
// ahead of this mirror. Update them whenever you re-port.
// Pin moved 2026-10-06 with NO port (#463): the detail INFO now passes the row's
// `permissionMode` / `effortLevel` to `renderDetailInfo`; this preview's INFO slot
// draws neither the model line nor a mode line, so nothing visible changes here.
// Re-ported 2026-10-06 (#463 phase 2): OpenClaw idle MODEL / THINKING picker
// entry tiles; the picker sub-view itself is listed under INTENTIONALLY OMITTED.
// Pin moved 2026-10-14 with NO port (#273 phase 0): the dead legacy direct-HID
// grid (`computeLayout` / `buildLayoutMap` / `buildButtonCommandMap`) was
// deleted from the TS engine; this mirror never ported it.
// Re-ported 2026-10-15 (#544): same-project session labels (`sessionDeckLabels`
// / `sessionLabelText`, shared/src/session-labels.ts) on list keys and the
// detail INFO tile — pinned below so a change to that rule fails the gate.
// Known difference: Swift counts grapheme clusters where TS counts code points.
// Re-ported 2026-10-19 (Ulanzi QA): a position listed twice lays out once
// (`sortPositions` dedupes), and BACK carries the open session's deck label.
// Not ported, by scope: `DeckView.sessionOrder` (the plugin's sticky list order
// is per-plugin state the preview does not have) and hiding the no-data Codex
// credits tile (the preview only draws credits for a known balance).
// 2026-11-03: Node peer-receipt subtitles affect detail VOICE tiles only; the
// Swift device previews consume list mode, whose geometry/content is unchanged.
// The preview omits deck-local shortcuts. A daemon report cannot identify the configured keys.
// SYNC-HASH shared/src/d200h-layout.ts c0b7047ebe5356f54ae05c26ced2255d6c11f1f6
// SYNC-HASH shared/src/session-utils.ts b0274ff249f2705cc7fce39752d74a46b25f6b87
// SYNC-HASH shared/src/deck-prompts.ts ca080f679220510c8e59e5c19917234f3f57070a
// SYNC-HASH shared/src/session-labels.ts 1ded82007f125237d79393428adb101f9a62e93f
//
// INTENTIONALLY OMITTED (not needed by a read-only preview):
//   • Actual SVG rasterization. The TS engine emits per-key SVG strings via the
//     `svg-renderers/*` module; here each key carries a semantic `Kind` +
//     derived `label`/`subtitle` and the preview view draws its own SwiftUI
//     representation. Label-derivation rules (truncation lengths, state labels,
//     model aliasing) ARE ported so text matches.
//   • Runtime command dispatch. `DeckAction` mirrors the TS `DeckAction` union
//     so the preview can show what a key *would* do, but nothing is executed.
//   • The setting picker sub-view (`DeckView.picker`, #463). Its cells are the
//     agent's live `session_settings` answer, which a static preview never has;
//     the MODEL / THINKING entry tiles that open it ARE ported.
//   • The NOW card (#463: `activity` / `goal` / `subagents` / `contextPercent`).
//     `D200HSession` carries none of those row facts, and the observed idle
//     branch uses an inert IDLE card when no row facts are available.
//   • Animation frames (`animFrame`/`animated`) — the preview is a static frame.
//   • resvg text sanitization (ANSI/control-char stripping) — irrelevant to a
//     native SwiftUI text surface.
//   • The focused-session `state_update` merge. In TS, a focused session's live
//     state/options/tool come from the top-level `state_update` (matched by
//     `focusedSessionId`/`sessionId`); a non-focused `SessionInfo` rarely
//     carries options. Here each `D200HSession` descriptor carries its own
//     state/options/tool/model and `D200HDeckInput.navigable` applies when the
//     session is the focused one — a faithful-enough visual reproduction.

import Foundation

// MARK: - Inputs (lightweight session descriptors)

/// A permission/multi-select option a session is awaiting on. Mirrors the
/// shared `PromptOption` (label + optional shortcut).
public struct D200HOption: Equatable, Sendable {
    public var label: String
    public var shortcut: String?
    /// Server-assigned option index — what a press sends back. Not always the
    /// array position: the PTY parser can drop entries. Mirrors PromptOption.
    public var index: Int?

    public init(label: String, shortcut: String? = nil, index: Int? = nil) {
        self.label = label
        self.shortcut = shortcut
        self.index = index
    }
}

/// Lightweight session descriptor consumed by the layout. Only the fields the
/// layout/label logic reads are modeled.
public struct D200HSession: Equatable, Sendable {
    public var id: String
    /// e.g. "claude-code", "codex-cli", "codex-app", "opencode", "openclaw".
    public var agentType: String
    /// e.g. "idle", "processing", "awaiting_permission", "awaiting_option", "awaiting_diff".
    public var state: String
    public var displayName: String?
    public var controllerInput: Bool?
    public var projectName: String
    public var modelName: String?
    public var currentTool: String?
    /// ISO-8601 start instant — used only as a stable secondary sort key.
    public var startedAt: String?
    /// Explicit deck/tab sort override (`--weight`, default 0); the PRIMARY
    /// sort key. Mirrors shared SessionInfo.weight.
    public var weight: Int?
    public var options: [D200HOption]
    /// "observed" for hook-only sessions — they have no PTY, so whether their
    /// options are pressable depends on `liveAnswerable`.
    public var controlMode: String?
    /// Will a press on `options` reach the agent? True when the daemon can type
    /// into the session's terminal, or is holding its AskUserQuestion open to
    /// answer with the device's choice. Absent ⇒ display-only.
    public var liveAnswerable: Bool?
    /// Held PreToolUse permission gate — renders device-native Allow/Deny.
    public var requestId: String?
    /// Awaiting prompt question, echoed back on a press.
    public var question: String?
    /// Supporting lines under `question` — the reason approval was demanded, the
    /// cwd, the originating session key. Most-decisive-first; the hero cell
    /// renders the head.
    public var questionDetail: String?
    /// Explicit legacy display-group metadata, retained for older producers.
    public var groupSize: Int?
    public var foldedSessionIds: [String]?

    public init(
        id: String,
        agentType: String,
        state: String,
        projectName: String,
        displayName: String? = nil,
        controllerInput: Bool? = nil,
        modelName: String? = nil,
        currentTool: String? = nil,
        startedAt: String? = nil,
        weight: Int? = nil,
        options: [D200HOption] = [],
        controlMode: String? = nil,
        liveAnswerable: Bool? = nil,
        requestId: String? = nil,
        question: String? = nil,
        questionDetail: String? = nil,
        groupSize: Int? = nil,
        foldedSessionIds: [String]? = nil
    ) {
        self.id = id
        self.agentType = agentType
        self.state = state
        self.projectName = projectName
        self.displayName = displayName
        self.controllerInput = controllerInput
        self.modelName = modelName
        self.currentTool = currentTool
        self.startedAt = startedAt
        self.weight = weight
        self.options = options
        self.controlMode = controlMode
        self.liveAnswerable = liveAnswerable
        self.requestId = requestId
        self.question = question
        self.questionDetail = questionDetail
        self.groupSize = groupSize
        self.foldedSessionIds = foldedSessionIds
    }
}

/// Global subscription/usage snapshot, surfaced as the pinned 5H/7D gauge tiles
/// when `D200HDeckView.showUsage` is on. Mirrors the subset of `DashState`
/// `buildUsageTiles` reads. All four windows are hide-if-absent (nil → no tile),
/// matching the TS engine since 208b1afc — an unlinked/partial usage state frees
/// the reserved keys for session tiles instead of leaving "—" ghost gauges.
/// One per-model scoped weekly cap (e.g. "Fable"). Mirrors the subset of the TS
/// `ScopedUsageLimit` that `buildUsageTiles` reads — an inactive cap renders muted.
public struct D200HScopedLimit: Equatable, Sendable {
    public var label: String
    public var percent: Double
    public var active: Bool
    public init(label: String, percent: Double, active: Bool) {
        self.label = label
        self.percent = percent
        self.active = active
    }
}

/// Luna-only reserve window (`CodexLunaReserve` on the wire), returned as an
/// additional Codex rate-limit pool. When present it REPLACES the Codex 5H/7D
/// gauge tiles with a single Luna tile — mirroring `buildUsageTiles` in
/// d200h-layout.ts. Mirrors the subset `renderLunaReserveTile` reads.
public struct D200HLunaReserve: Equatable, Sendable {
    /// Percent of the reserve already consumed (0–100).
    public var usedPercent: Double
    /// The reserve's own reset, when supplied.
    public var resetsAt: String?
    /// When the regular advanced-model allowance becomes available again.
    public var regularResetsAt: String?
    /// Whether the reserve is currently usable.
    public var available: Bool?
    public init(usedPercent: Double, resetsAt: String? = nil, regularResetsAt: String? = nil, available: Bool? = nil) {
        self.usedPercent = usedPercent
        self.resetsAt = resetsAt
        self.regularResetsAt = regularResetsAt
        self.available = available
    }
}

public struct D200HUsage: Equatable, Sendable {
    /// Claude 5h window used%. nil → tile omitted.
    public var fiveHourPercent: Double?
    /// Claude 7d window used%. nil → tile omitted.
    public var sevenDayPercent: Double?
    /// False → suppress the Claude tiles entirely (usage state not trusted).
    public var known: Bool
    /// Per-model scoped weekly caps, sharing the 7D tile even with spare capacity.
    public var scopedLimits: [D200HScopedLimit]
    /// Optional Codex primary window used%. Labelled by `codexPrimaryWindowMinutes`,
    /// NOT by slot — Codex now sometimes reports the weekly (10080-min) window as
    /// `primary` with `secondary` null.
    public var codexPrimaryPercent: Double?
    public var codexPrimaryWindowMinutes: Int?
    public var codexPrimaryStale: Bool
    /// Optional Codex secondary window used%. Labelled by its own length.
    public var codexSecondaryPercent: Double?
    public var codexSecondaryWindowMinutes: Int?
    public var codexSecondaryStale: Bool
    /// ISO-8601 instant the Codex snapshot behind both windows was written
    /// (`CodexRateLimits.capturedAt`). Freshness is derived per build against the
    /// current clock — a still-live window whose snapshot went cold renders dimmed
    /// with a "3h ago" footnote instead of passing for a live reading.
    public var codexCapturedAt: String?
    /// z.ai GLM Coding Plan primary (5h credits) window used%, labelled by its
    /// own length (#348). nil → tile omitted.
    public var zaiPrimaryPercent: Double?
    public var zaiPrimaryWindowMinutes: Int?
    public var zaiPrimaryStale: Bool
    public var zaiPrimaryIsMcp: Bool
    /// z.ai long window (weekly credits or the monthly MCP quota — the wire's
    /// `quantity` says which; an MCP window labels "MCP", never its length).
    /// nil → tile omitted.
    public var zaiSecondaryPercent: Double?
    public var zaiSecondaryWindowMinutes: Int?
    public var zaiSecondaryStale: Bool
    public var zaiSecondaryIsMcp: Bool
    /// ISO-8601 instant the z.ai reading was fetched (`ZaiRateLimits.capturedAt`).
    public var zaiCapturedAt: String?
    /// Luna-only reserve pool. Non-nil → the Codex 5H/7D tiles are replaced by
    /// one LUNA tile (the reserve is the quota that binds while it lasts).
    public var lunaReserve: D200HLunaReserve?
    /// Purchased-credit balance in `codexCreditBalance` terms (TS
    /// usage-presentation.ts): -1 unknown/absent, 0 none, +infinity unlimited.
    /// Shown as a CREDITS tile in place of the Codex windows only while a live
    /// Codex window is exhausted (`UsagePresentation.creditsActive`).
    public var codexCreditBalance: Double

    public init(
        fiveHourPercent: Double? = nil,
        sevenDayPercent: Double? = nil,
        known: Bool = true,
        scopedLimits: [D200HScopedLimit] = [],
        codexPrimaryPercent: Double? = nil,
        codexPrimaryWindowMinutes: Int? = nil,
        codexPrimaryStale: Bool = false,
        codexSecondaryPercent: Double? = nil,
        codexSecondaryWindowMinutes: Int? = nil,
        codexSecondaryStale: Bool = false,
        codexCapturedAt: String? = nil,
        zaiPrimaryPercent: Double? = nil,
        zaiPrimaryWindowMinutes: Int? = nil,
        zaiPrimaryStale: Bool = false,
        zaiPrimaryIsMcp: Bool = false,
        zaiSecondaryPercent: Double? = nil,
        zaiSecondaryWindowMinutes: Int? = nil,
        zaiSecondaryStale: Bool = false,
        zaiSecondaryIsMcp: Bool = false,
        zaiCapturedAt: String? = nil,
        lunaReserve: D200HLunaReserve? = nil,
        codexCreditBalance: Double = -1
    ) {
        self.fiveHourPercent = fiveHourPercent
        self.sevenDayPercent = sevenDayPercent
        self.known = known
        self.scopedLimits = scopedLimits
        self.codexPrimaryPercent = codexPrimaryPercent
        self.codexPrimaryWindowMinutes = codexPrimaryWindowMinutes
        self.codexPrimaryStale = codexPrimaryStale
        self.codexSecondaryPercent = codexSecondaryPercent
        self.codexSecondaryWindowMinutes = codexSecondaryWindowMinutes
        self.codexSecondaryStale = codexSecondaryStale
        self.codexCapturedAt = codexCapturedAt
        self.zaiPrimaryPercent = zaiPrimaryPercent
        self.zaiPrimaryWindowMinutes = zaiPrimaryWindowMinutes
        self.zaiPrimaryStale = zaiPrimaryStale
        self.zaiPrimaryIsMcp = zaiPrimaryIsMcp
        self.zaiSecondaryPercent = zaiSecondaryPercent
        self.zaiSecondaryWindowMinutes = zaiSecondaryWindowMinutes
        self.zaiSecondaryStale = zaiSecondaryStale
        self.zaiSecondaryIsMcp = zaiSecondaryIsMcp
        self.zaiCapturedAt = zaiCapturedAt
        self.lunaReserve = lunaReserve
        self.codexCreditBalance = codexCreditBalance
    }
}

/// The layout input bundle. `state` is the top-level daemon state (drives the
/// OFFLINE gate); `sessions` is the raw (unsorted, unfolded) list.
public struct D200HDeckInput: Sendable {
    public var state: String
    public var sessions: [D200HSession]
    /// Linked tasks from a live, connected dashboard. Legacy launcher preferences
    /// remain on the physical deck and are never inferred from app presence.
    var linkedTasks: [DeckAssistant] = []
    public var usage: D200HUsage?
    /// When set and equal to the open session id, that session's options are
    /// treated as navigable (TUI ❯ cursor) → `select_option`; otherwise a
    /// non-navigable inline prompt → `respond`.
    public var focusedSessionId: String?
    /// Question the focused session's live options belong to, echoed on a press.
    public var question: String?
    public var navigable: Bool

    public init(
        state: String,
        sessions: [D200HSession],
        usage: D200HUsage? = nil,
        focusedSessionId: String? = nil,
        question: String? = nil,
        navigable: Bool = false
    ) {
        self.state = state
        self.sessions = sessions
        self.usage = usage
        self.focusedSessionId = focusedSessionId
        self.question = question
        self.navigable = navigable
    }
}

/// Which of the two levels to compute. Mirrors the shared `DeckView`.
public struct D200HDeckView: Sendable {
    public enum Mode: Sendable { case list, detail }
    public var mode: Mode
    public var openSessionId: String?
    public var page: Int
    /// Pin trailing/preferred keys to the global 5H/7D usage gauges.
    public var showUsage: Bool
    /// Host push-to-talk capture state (daemon `voice_state`). Drives the
    /// detail-view VOICE tile. HOLD to talk: the Ulanzi plugin runs the capture
    /// off the key's own keydown/keyUp, so the tile is cosmetic here and a tile
    /// that has not caught up cannot strand a recording.
    public var voiceState: VoiceState

    public enum VoiceState: String, Sendable { case idle, recording, transcribing, error }

    public init(
        mode: Mode = .list, openSessionId: String? = nil, page: Int = 0,
        showUsage: Bool = true, voiceState: VoiceState = .idle
    ) {
        self.mode = mode
        self.openSessionId = openSessionId
        self.page = page
        self.showUsage = showUsage
        self.voiceState = voiceState
    }
}

// MARK: - Outputs (slots + actions)

/// What pressing a key would do. Mirrors the shared `DeckAction` union. Inert
/// here — the preview shows it but never dispatches.
public enum D200HDeckAction: Equatable, Sendable {
    case none
    case open(sessionId: String)
    case back
    case page(delta: Int)
    /// A daemon command like `interrupt` / `escape` / `select_option` /
    /// `respond` / `send_prompt` / `query_usage`. `payload` carries the small
    /// scalar args the TS command object would.
    case command(type: String, payload: [String: String])
    /// Daemon down → open the companion app locally.
    case launch
    case openGateway
    /// Open an agent-native setting picker (#463); `key` is "model" | "effort".
    case pickerOpen(key: String)
    /// Leave the picker, stay on the session.
    case pickerClose
}

/// Semantic kind of a rendered key. Each mirrors a shared `svg-renderers`
/// function; the preview view maps a `Kind` to its SwiftUI drawing.
public enum D200HSlotKind: Equatable, Sendable {
    case externalTask(provider: String)
    /// A session tile (renderSessionSlot). `stateLabel` is RUNNING/PERMIT?/IDLE.
    case session(agentType: String, state: String, stateLabel: String)
    /// Quiet/empty tile (renderEmptySlot).
    case empty
    /// One viewport of the deck-spanning OFFLINE card. Coordinates mirror
    /// `renderOpenAppGrid` in the shared TypeScript renderer.
    case offlineGrid(col: Int, row: Int, cols: Int, rows: Int)
    /// A status/info card (renderInfoSlot / renderStatusCard).
    case info(icon: String, tone: String)
    /// BACK to session list (renderBackButton).
    case back
    /// Focused-session detail header (renderDetailInfo).
    ///
    /// `question`/`why` are the pending prompt and the reason it was demanded.
    /// This cell is the ONLY place the detail view can say what the option keys
    /// below apply to — they carry labels ("Allow once"), never a subject — and
    /// it used to render project + state alone, so the view offered three live
    /// buttons over zero pixels of subject.
    case detailInfo(agentType: String, state: String, question: String?, why: String?)
    /// STOP tile (renderStopButton); `active` = an interruptible run.
    case stop(active: Bool)
    /// ESC tile (renderEscButton); `active` = an awaiting prompt to cancel.
    case esc(active: Bool)
    /// A permission/option button (renderOptionButton). `index` is 0-based.
    case option(index: Int)
    /// Explicit controller input or native session setting.
    case actionPreset
    /// Pagination MORE tile (renderNextPageButton).
    case nextPage
    /// A usage gauge tile (renderUsageGauge). `agent` = "claude"|"codex".
    case usageGauge(agent: String, window: String, percent: Double, known: Bool, stale: Bool, inactive: Bool, footnote: String?)
    /// Two same-provider windows compacted into one physical usage key.
    case usagePair(agent: String, windows: [D200HUsagePairWindow])
    /// Luna reserve tile (renderLunaReserveTile): the reserve replaces the
    /// Codex 5H/7D gauges while it lasts. `remainingPercent` is what is left,
    /// `active` = the moon still has mass (not EMPTY).
    case lunaReserve(remainingPercent: Double, active: Bool)
    /// Purchased-credit tile (renderCodexCreditsTile): the balance being spent
    /// once a Codex plan window is exhausted. A count, never a percentage.
    case codexCredits(balance: Double)
}

public struct D200HUsagePairWindow: Equatable, Sendable {
    public let label: String
    public let percent: Double
    public let stale: Bool
    public let footnote: String?
    /// Scoped per-model cap that isn't the binding one. A pair row can carry the
    /// cap now that 7D + cap share a key, and the firmware-side renderer ramps
    /// each row on its OWN `inactive` — so the mirror has to as well, or an idle
    /// cap draws on the critical ramp here and informational cyan on the device.
    public var inactive: Bool = false
}

/// One key of the deck, addressed by `col`/`row` (index == row*GRID_COLS+col).
public struct D200HKeySlot: Equatable, Sendable {
    public let position: String        // "col_row"
    public let col: Int
    public let row: Int
    public let kind: D200HSlotKind
    public let label: String
    public let subtitle: String?
    public let action: D200HDeckAction
    // Preview-only copy of the displayed tab. A preview never gains an action.
    var task: ExternalTaskObservation? = nil
    var taskTag: String? = nil
}

// MARK: - Layout engine

public enum D200HLayoutModel {
    /// 5 columns × 3 rows. Physical key index == row * GRID_COLS + col.
    public static let gridCols = 5
    public static let gridRows = 3

    /// D200H usage placement — the three bottom-row keys immediately left of the
    /// wide bottom-right clock widget, filled from the RIGHT end so a missing
    /// tile frees the leftmost key instead of holing the strip. When more than
    /// three logical limits exist, same-provider pairs compact so none drop.
    /// Mirrors the shared `USAGE_PREFERRED_POS`.
    static let usagePreferredPositions = ["0_2", "1_2", "2_2"]

    static let offlineLabel = "OFFLINE"
    static let openAgentDeckLabel = "Open AgentDeck"

    /// The full D200H 5×3 grid positions ("0_0" … "4_2"), row-major.
    public static var d200hPositions: [String] {
        var out: [String] = []
        for row in 0..<gridRows {
            for col in 0..<gridCols {
                out.append("\(col)_\(row)")
            }
        }
        return out
    }

    /// Compute the deck for `input` at `view` over `positions` (default = full
    /// 5×3 D200H grid). Faithful port of `buildSessionDeck`. Returns slots in
    /// row-major position order.
    public static func buildSessionDeck(
        _ input: D200HDeckInput,
        view: D200HDeckView,
        positions: [String]? = nil
    ) -> [D200HKeySlot] {
        let slots = sortPositions(positions ?? d200hPositions)
        if slots.isEmpty { return [] }

        // OFFLINE gate: the daemon reports `disconnected` whenever no managed /
        // focused session is active — but observed sessions still arrive via
        // sessions_list. So OFFLINE is reserved for a genuinely EMPTY list.
        if isDisconnected(input.state) && input.sessions.isEmpty && input.linkedTasks.isEmpty {
            let parsed = slots.map { pos -> (String, Int, Int) in
                let (col, row) = parse(pos)
                return (pos, col, row)
            }
            let cols = max(1, (parsed.map { $0.1 }.max() ?? 0) + 1)
            let rows = max(1, (parsed.map { $0.2 }.max() ?? 0) + 1)
            return parsed.map { pos, col, row in
                D200HKeySlot(
                    position: pos, col: col, row: row,
                    kind: .offlineGrid(col: col, row: row, cols: cols, rows: rows),
                    label: offlineLabel, subtitle: openAgentDeckLabel,
                    action: .launch
                )
            }
        }

        if view.mode == .detail, let sid = view.openSessionId {
            return buildDetail(input, view: view, openSessionId: sid, slots: slots)
        }
        return buildList(input, view: view, slots: slots)
    }

    // MARK: List view

    private static func buildList(_ input: D200HDeckInput, view: D200HDeckView, slots: [String]) -> [D200HKeySlot] {
        let sessions = sortSessions(foldCodexSessionsForDisplay(input.sessions))
        let labels = sessionDeckLabels(sessions)

        // Reserve the session and MORE keys before positioning usage gauges.
        let room = max(0, slots.count - min(2, sessions.count))
        var out: [D200HKeySlot] = []
        let visible = DeckAssistant.stableTabPositions(Array(input.linkedTasks.prefix(room)))
        for (position, app) in zip(slots, visible) {
            guard let task = app.task, task.valid else { continue }
            let (col, row) = parse(position)
            out.append(D200HKeySlot(position: position, col: col, row: row,
                                    kind: .externalTask(provider: task.provider),
                                    label: app.name, subtitle: app.label, action: .none, task: task,
                                    taskTag: app.taskTag(in: input.linkedTasks)))
        }
        let slots = Array(slots.dropFirst(out.count))
        if slots.isEmpty { return out }

        // Reserve keys for the global usage gauges (opt-in) on the bottom-row
        // strip left of the clock widget, filled from its right end; fall back to
        // trailing positions for strip keys the user didn't place. Never reserve
        // more than the strip is wide, nor more than slots.count - 1 so at least
        // one key stays for sessions. Same-provider pairs compact before reserve.
        // When the roster leaves keys free, the budget grows into them (#349):
        // one window per key instead of compacted pairs — the growth never takes
        // a key from a session (`spare` is computed after the roster).
        var usageHere: [String: (D200HSlotKind, String, String)] = [:]
        if view.showUsage, let usage = input.usage {
            let stripTiles = buildUsageTiles(usage)
            let sessionFloor = sessions.count > 1 ? 2 : 1
            let maxReserve = max(0, slots.count - sessionFloor)
            let preferred = sortPositions(usagePreferredPositions.filter { slots.contains($0) })
            let stripCount = min(stripTiles.count, usagePreferredPositions.count, maxReserve)
            let afterStrip = slots.count - stripCount
            let spare = sessions.count > afterStrip ? 0 : afterStrip - sessions.count
            let budget = spare > 0 ? min(stripTiles.count + spare, maxReserve) : usagePreferredPositions.count
            let usageTiles = spare > 0 ? buildUsageTiles(usage, budget: budget) : stripTiles
            let reserveCount = min(usageTiles.count, budget, maxReserve)
            let pinned = Array(preferred.suffix(min(reserveCount, preferred.count)))
            let rest = slots.filter { !pinned.contains($0) }
            let fallbackCount = max(0, reserveCount - pinned.count)
            let fallback = Array(rest.suffix(fallbackCount))
            let reserved = Array(sortPositions(pinned + fallback).prefix(reserveCount))
            for (i, pos) in reserved.enumerated() where i < usageTiles.count {
                usageHere[pos] = usageTiles[i]
            }
        }

        let freeSlots = slots.filter { usageHere[$0] == nil }
        func appendUsage() {
            for pos in slots where usageHere[pos] != nil {
                let (kind, label, subtitle) = usageHere[pos]!
                let (col, row) = parse(pos)
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: kind, label: label, subtitle: subtitle, action: .command(type: "query_usage", payload: [:])))
            }
        }

        if sessions.isEmpty {
            for (i, pos) in freeSlots.enumerated() {
                let (col, row) = parse(pos)
                if i == 0 {
                    out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .info(icon: "hub", tone: "ready"), label: "HUB READY", subtitle: "NO SESSION", action: .none))
                } else {
                    out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .info(icon: "no-session", tone: "muted"), label: "OPEN SLOT", subtitle: "next session", action: .none))
                }
            }
            appendUsage()
            return sortSlots(out)
        }

        let overflow = sessions.count > freeSlots.count
        let cycle = overflow && freeSlots.count == 1
        let sessionSlots = overflow && !cycle ? freeSlots.count - 1 : freeSlots.count
        let pages = max(1, Int(ceil(Double(sessions.count) / Double(max(1, sessionSlots)))))
        let page = ((view.page % pages) + pages) % pages
        let pageStart = page * sessionSlots
        let pageSessions = Array(sessions[min(pageStart, sessions.count)..<min(pageStart + sessionSlots, sessions.count)])

        for (i, pos) in freeSlots.enumerated() {
            let (col, row) = parse(pos)
            if overflow && !cycle && i == freeSlots.count - 1 {
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .nextPage, label: "MORE", subtitle: "\(page + 1)/\(pages)", action: .page(delta: 1)))
                continue
            }
            if i < pageSessions.count {
                let sess = pageSessions[i]
                let name = deckLabel(labels[sess.id], projectName: sess.projectName, max: cycle ? 18 : 13)
                out.append(D200HKeySlot(
                    position: pos, col: col, row: row,
                    kind: .session(agentType: sess.agentType, state: sess.state, stateLabel: sessionStateLabel(sess.state)),
                    label: cycle ? "NEXT \(page + 1)/\(pages) · \(name)" : name, subtitle: sessionSubtitle(sess),
                    action: cycle ? .page(delta: 1) : .open(sessionId: sess.id)
                ))
            } else {
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .info(icon: "no-session", tone: "muted"), label: "OPEN SLOT", subtitle: "next session", action: .none))
            }
        }
        appendUsage()
        return sortSlots(out)
    }

    // MARK: Detail view

    private static func buildDetail(_ input: D200HDeckInput, view: D200HDeckView, openSessionId sid: String, slots: [String]) -> [D200HKeySlot] {
        let sess = input.sessions.first { $0.id == sid }
        let focused = input.focusedSessionId == sid
        let sState = (sess?.state ?? "idle").lowercased()
        let options = sess?.options ?? []
        let tool = sess?.currentTool
        // A selected session with no model is UNKNOWN (empty) — it must NOT borrow
        // a daemon-global model from another agent. TS resolves this as
        //   focused ? (state.modelName || sess?.modelName || '') : (sess?.modelName || '')
        // This mirror deliberately does not model the top-level daemon `state.modelName`
        // (see "focused-session state_update merge" in INTENTIONALLY OMITTED), so
        // `sess?.modelName` alone is the faithful reproduction: it matches the
        // non-focused branch exactly and never fabricates a borrowed model.
        let model = sess?.modelName ?? ""
        let agentType = sess?.agentType ?? "claude-code"

        var out: [D200HKeySlot] = []
        let first = slots[0]
        let last = slots[slots.count - 1]

        // BACK — names the open session (TS `renderBackButton(backTitle)`,
        // held to the status card's 18-character subtitle).
        let (fc, fr) = parse(first)
        let backTitle = deckLabel(
            sessionDeckLabels(foldCodexSessionsForDisplay(input.sessions))[sid],
            projectName: sess?.projectName ?? "", max: 18
        )
        out.append(D200HKeySlot(position: first, col: fc, row: fr, kind: .back, label: "BACK", subtitle: backTitle.isEmpty ? "sessions" : backTitle, action: .back))

        guard slots.count > 1 else { return out }
        let infoPos = slots[1]
        let (ic, ir) = parse(infoPos)
        out.append(D200HKeySlot(
            position: infoPos, col: ic, row: ir,
            kind: .detailInfo(
                agentType: agentType,
                state: sState,
                // Only an awaiting session has a prompt to state; `question` is
                // resolved above (focused state_update › row) and the supporting
                // lines come off the row, which is the SSOT for an
                // observed/virtual session's prompt.
                question: isAwaiting(sState) ? (input.question ?? sess?.question) : nil,
                why: isAwaiting(sState) ? approvalReasonHead(sess?.questionDetail) : nil
            ),
            label: deckLabel(
                sessionDeckLabels(foldCodexSessionsForDisplay(input.sessions))[sid],
                projectName: sess?.projectName ?? "", max: 10
            ),
            subtitle: detailInfoSubtitle(state: sState, tool: tool, model: model),
            action: .none
        ))

        guard slots.count > 2 else { return out }
        // Preview the same delivery boundary as the physical controller.
        let observed = sess?.controlMode == "observed"
        let inputAvailable = sess?.controllerInput != false && (sess?.controlMode == "managed" || agentType == "openclaw"
            || (observed && DeviceControllerRules.observedInputAgents.contains(agentType)))
        let (lc, lr) = parse(last)
        if isProcessing(sState) && inputAvailable {
            out.append(D200HKeySlot(position: last, col: lc, row: lr, kind: .stop(active: true), label: "STOP", subtitle: "interrupt", action: .command(type: "interrupt", payload: [:])))
        } else if isAwaiting(sState) && !observed && agentType != "openclaw" {
            out.append(D200HKeySlot(position: last, col: lc, row: lr, kind: .esc(active: true), label: "ESC", subtitle: "cancel", action: .command(type: "escape", payload: [:])))
        } else {
            out.append(D200HKeySlot(position: last, col: lc, row: lr, kind: .stop(active: false), label: "", subtitle: nil, action: .none))
        }

        // Content slots between INFO and STOP.
        var content = Array(slots[2..<(slots.count - 1)])
        let handoff = Cell(kind: .info(icon: "status", tone: "warning"),
                           label: sState == "awaiting_option" ? "QUESTION" : "PERMIT?",
                           subtitle: agentType == "hermes" ? "answer in Hermes" : agentType == "openclaw" ? "check Gateway" : "answer in terminal",
                           action: .none)

        // Build the content cells (kind + label + subtitle + action).
        var cells: [Cell] = []

        if isAwaiting(sState) {
            let navigable = focused ? input.navigable : false
            let isObserved = sess?.controlMode == "observed"
            // Options are pressable only when the daemon can deliver the answer
            // — by typing into that session's terminal, by holding its
            // AskUserQuestion open to resolve with the choice, or (the OpenClaw
            // Gateway row) by resolving the approval over the Gateway RPC.
            // `liveAnswerable` covers all three and is NOT observed-only: the
            // Gateway row is `managed` and has no terminal to fall back to, so
            // gating on `isObserved` rendered its decisions as a dead mirror.
            // Without the flag the cells mirror the terminal rather than pretend
            // a press will work.
            let answerable = sess?.liveAnswerable == true
            if let gate = sess?.requestId, !gate.isEmpty {
                let canReply = !gate.hasPrefix("ocperm:") || answerable
                for choice in ObservedAgentRules.openCodePermissionChoices {
                    cells.append(Cell(kind: .option(index: choice.index), label: choice.label, subtitle: nil,
                        action: canReply ? .command(type: "permission_decision", payload: ["requestId": gate, "decision": choice.decision, "sessionId": sid]) : .none))
                }
            } else             if !options.isEmpty {
                for (i, opt) in options.enumerated() {
                    // The server-assigned index is what a press must send back;
                    // the array position only happens to match when nothing was
                    // dropped. Mirrors `opt.index ?? i` in the TS engine.
                    var payload = ["index": "\(opt.index ?? i)", "sessionId": sid]
                    // Echo whichever question these options belong to — the
                    // focused live state first, then the roster row.
                    let q = (focused ? (input.question ?? sess?.question) : sess?.question) ?? ""
                    if !q.isEmpty { payload["question"] = q }
                    let action: D200HDeckAction = (navigable || answerable)
                        ? .command(type: "select_option", payload: payload)
                        : .command(type: "respond", payload: ["value": respondValue(opt, index: i)])
                    cells.append(Cell(
                        kind: .option(index: i),
                        label: optionLabel(opt, index: i),
                        subtitle: nil,
                        action: ((isObserved || agentType == "openclaw") && !answerable) ? .none : action))
                }
            } else {
                // Awaiting but no real options — don't fabricate Allow/Deny.
                cells.append(handoff)
            }
        } else {
            if agentType == "openclaw" && !observed {
                cells.append(Cell(kind: .actionPreset, label: "MODEL",
                                  subtitle: model.isEmpty ? "choose" : formatModel(model, maxLen: 16),
                                  action: .pickerOpen(key: "model")))
                cells.append(Cell(kind: .actionPreset, label: "GATEWAY", subtitle: nil, action: .openGateway))
                cells.append(Cell(kind: .actionPreset, label: "THINKING", subtitle: "choose", action: .pickerOpen(key: "effort")))
            }
            if inputAvailable && (!isProcessing(sState) || agentType == "openclaw") {
                cells.append(voiceCell(view: view, sid: sid))
            }
            if isProcessing(sState) {
                if agentType != "openclaw" || observed {
                    cells.append(Cell(kind: .info(icon: "activity", tone: "info"), label: "RUNNING",
                                      subtitle: (tool?.isEmpty == false ? tool : "working"), action: .none))
                }
            } else {
                cells.append(Cell(kind: .info(icon: "status", tone: "info"), label: "IDLE", subtitle: "no pending request", action: .none))
            }
        }

        if slots.count == 3 && isAwaiting(sState) {
            let cell = cells.count == 1 ? cells[0] : handoff
            out.removeLast()
            out.append(D200HKeySlot(position: last, col: lc, row: lr, kind: cell.kind,
                                   label: cell.label, subtitle: cell.subtitle, action: cell.action))
            return sortSlots(out)
        }
        if slots.count == 3 || (slots.count == 4 && cells.count > 1) {
            let tail = out.removeLast()
            if tail.action != .none {
                let control = Cell(kind: tail.kind, label: tail.label, subtitle: tail.subtitle, action: tail.action)
                cells.insert(control, at: isProcessing(sState) ? 0 : cells.count)
            }
            if slots.count == 3 { out.removeLast() }
            content = Array(slots.suffix(2))
        }

        // Paginate cells into content slots; reserve last content slot for MORE.
        let cap = content.count
        let overflow = cells.count > cap
        let perPage = overflow ? cap - 1 : cap
        let pages = max(1, Int(ceil(Double(cells.count) / Double(max(1, perPage)))))
        let page = ((view.page % pages) + pages) % pages
        let pageStart = page * perPage
        let pageCells = perPage > 0 ? Array(cells[min(pageStart, cells.count)..<min(pageStart + perPage, cells.count)]) : []

        for (i, pos) in content.enumerated() {
            let (col, row) = parse(pos)
            if overflow && i == content.count - 1 {
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .nextPage, label: "MORE", subtitle: "\(page + 1)/\(pages)", action: .page(delta: 1)))
                continue
            }
            if i < pageCells.count {
                let c = pageCells[i]
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: c.kind, label: c.label, subtitle: c.subtitle, action: c.action))
            } else {
                out.append(D200HKeySlot(position: pos, col: col, row: row, kind: .empty, label: "", subtitle: nil, action: .none))
            }
        }
        return sortSlots(out)
    }

    // MARK: Usage tiles (port of buildUsageTiles)

    /// One detail-view content cell before it is paginated into a key slot.
    private struct Cell {
        let kind: D200HSlotKind
        let label: String
        let subtitle: String?
        let action: D200HDeckAction
    }

    /// Host push-to-talk tile — mirrors `voiceTile` in d200h-layout.ts. The
    /// deck contributes only the button: the daemon owns the microphone,
    /// on-device transcription, and delivery through the same ladder the
    /// device-voice path uses. `transcribing` is deliberately inert, so a
    /// second press cannot restart capture mid-transcription.
    private static func voiceCell(view: D200HDeckView, sid: String) -> Cell {
        switch view.voiceState {
        case .recording:
            return Cell(kind: .actionPreset, label: "VOICE", subtitle: "● listening",
                        action: .command(type: "voice", payload: ["action": "stop", "sessionId": sid]))
        case .transcribing:
            return Cell(kind: .actionPreset, label: "VOICE", subtitle: "transcribing…", action: .none)
        case .error:
            return Cell(kind: .actionPreset, label: "VOICE", subtitle: "no speech",
                        action: .command(type: "voice", payload: ["action": "start", "sessionId": sid]))
        case .idle:
            return Cell(kind: .actionPreset, label: "VOICE", subtitle: "hold to talk",
                        action: .command(type: "voice", payload: ["action": "start", "sessionId": sid]))
        }
    }

    /// Every tile is hide-if-absent (TS 208b1afc): Claude 5H/7D appear only
    /// when that window's quota is actually known, so fewer (or zero) tiles are
    /// reserved and the freed slots flow to session tiles.
    private static func buildUsageTiles(
        _ usage: D200HUsage,
        budget: Int = usagePreferredPositions.count
    ) -> [(D200HSlotKind, String, String)] {
        var claudeTiles: [(D200HSlotKind, String, String)] = []
        var claudePair: [D200HUsagePairWindow] = []
        if usage.known, let p = usage.fiveHourPercent {
            claudeTiles.append((.usageGauge(agent: "claude", window: "5h", percent: p, known: true, stale: false, inactive: false, footnote: nil), "5H", "claude"))
            claudePair.append(.init(label: "5H", percent: p, stale: false, footnote: nil))
        }
        if usage.known, let p = usage.sevenDayPercent {
            claudeTiles.append((.usageGauge(agent: "claude", window: "7d", percent: p, known: true, stale: false, inactive: false, footnote: nil), "7D", "claude"))
            claudePair.append(.init(label: "7D", percent: p, stale: false, footnote: nil))
        }
        // The worst per-model scoped weekly cap (e.g. "Fable") claims one logical
        // usage tile. It is a CLAUDE limit, so it always sits with the Claude
        // readings ahead of Codex — `active` drives the ramp (muted informational
        // cyan vs the critical ramp), never the seat. The fixed three-key strip
        // retains every known reading by pairing two of them onto one key when
        // the logical tile count exceeds the physical budget: the Codex 5H+7D
        // pair first, then 7D + the cap (both weekly), which leaves the
        // fast-moving 5H gauge whole. Only cap[0] can reach the usage region,
        // matching TS `buildUsageTiles`.
        // Codex windows are labelled by their own length, never by slot: Codex now
        // sometimes reports the weekly (10080-min) window as `primary` with
        // `secondary` null, so a slot-based "7D = secondary" would drop the gauge.
        // While a Luna reserve is reported it replaces BOTH Codex windows — the
        // reserve is the quota that binds (TS: `cx?.lunaReserve ? [] : …`).
        var codexTiles: [(D200HSlotKind, String, String)] = []
        var codexPair: [D200HUsagePairWindow] = []
        let livePrimary = usage.codexPrimaryStale ? -1 : (usage.codexPrimaryPercent ?? -1)
        let liveSecondary = usage.codexSecondaryStale ? -1 : (usage.codexSecondaryPercent ?? -1)
        let selectedLuna = UsagePresentation.lunaActive(
            livePrimary, liveSecondary,
            usage.lunaReserve?.usedPercent ?? -1) ? usage.lunaReserve : nil
        // Purchased credits being spent once a plan window is exhausted (TS
        // `selectedCodexCredits`). Like the reserve it replaces the windows.
        let spending = UsagePresentation.creditsActive(livePrimary, liveSecondary, usage.codexCreditBalance)
        if selectedLuna == nil && !spending {
            if let p = usage.codexPrimaryPercent {
                let label = usageWindowLabel(usage.codexPrimaryWindowMinutes)
                let footnote = codexFootnote(stale: usage.codexPrimaryStale, capturedAt: usage.codexCapturedAt)
                codexTiles.append((.usageGauge(agent: "codex", window: usageWindowKind(usage.codexPrimaryWindowMinutes), percent: p, known: true, stale: usage.codexPrimaryStale, inactive: false, footnote: footnote), label, "codex"))
                codexPair.append(.init(label: label, percent: p, stale: usage.codexPrimaryStale, footnote: footnote))
            }
            if let s = usage.codexSecondaryPercent {
                let label = usageWindowLabel(usage.codexSecondaryWindowMinutes)
                let footnote = codexFootnote(stale: usage.codexSecondaryStale, capturedAt: usage.codexCapturedAt)
                codexTiles.append((.usageGauge(agent: "codex", window: usageWindowKind(usage.codexSecondaryWindowMinutes), percent: s, known: true, stale: usage.codexSecondaryStale, inactive: false, footnote: footnote), label, "codex"))
                codexPair.append(.init(label: label, percent: s, stale: usage.codexSecondaryStale, footnote: footnote))
            }
        }
        let worstScoped = usage.known ? usage.scopedLimits.first : nil
        let scopedClaims = worstScoped != nil
        let scopedLabel: String? = {
            guard scopedClaims, let s = worstScoped else { return nil }
            let label = s.label
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .uppercased()
            let capped = String(label.prefix(6))
            return capped.isEmpty ? "MODEL" : capped
        }()
        let scopedTile: (D200HSlotKind, String, String)? = {
            guard let scopedLabel, let s = worstScoped else { return nil }
            return (.usageGauge(agent: "claude", window: "7d", percent: s.percent, known: true, stale: false, inactive: !s.active, footnote: nil), scopedLabel, "claude")
        }()
        // The cap as pair-row DATA too: under strip pressure it shares the 7D key.
        let scopedPair: D200HUsagePairWindow? = {
            guard let scopedLabel, let s = worstScoped else { return nil }
            return .init(label: scopedLabel, percent: s.percent, stale: false, footnote: nil, inactive: !s.active)
        }()
        // z.ai windows ride the same tank grammar (TS #348): labels from each
        // window's own length, so the monthly MCP window reads "30D".
        var zaiTiles: [(D200HSlotKind, String, String)] = []
        var zaiPair: [D200HUsagePairWindow] = []
        // MCP windows label by their QUANTITY ("MCP"), never their length —
        // they meter tool calls, not tokens (TS #348).
        if let p = usage.zaiPrimaryPercent {
            let label = usage.zaiPrimaryIsMcp ? "MCP" : usageWindowLabel(usage.zaiPrimaryWindowMinutes)
            let footnote = codexFootnote(stale: usage.zaiPrimaryStale, capturedAt: usage.zaiCapturedAt)
            zaiTiles.append((.usageGauge(agent: "zai", window: usageWindowKind(usage.zaiPrimaryWindowMinutes), percent: p, known: true, stale: usage.zaiPrimaryStale, inactive: false, footnote: footnote), label, "zai"))
            zaiPair.append(.init(label: label, percent: p, stale: usage.zaiPrimaryStale, footnote: footnote))
        }
        if let s = usage.zaiSecondaryPercent {
            let label = usage.zaiSecondaryIsMcp ? "MCP" : usageWindowLabel(usage.zaiSecondaryWindowMinutes)
            let footnote = codexFootnote(stale: usage.zaiSecondaryStale, capturedAt: usage.zaiCapturedAt)
            zaiTiles.append((.usageGauge(agent: "zai", window: usageWindowKind(usage.zaiSecondaryWindowMinutes), percent: s, known: true, stale: usage.zaiSecondaryStale, inactive: false, footnote: footnote), label, "zai"))
            zaiPair.append(.init(label: label, percent: s, stale: usage.zaiSecondaryStale, footnote: footnote))
        }
        // The Luna tile is its own logical reading — it counts toward strip
        // pressure exactly like a Codex window would (TS: `+ (lunaTile ? 1 : 0)`).
        var lunaTile: (D200HSlotKind, String, String)? = selectedLuna.map { luna in
            let used = min(100, max(0, luna.usedPercent))
            let remaining = (100 - used).rounded()
            let active = luna.available != false && remaining > 0
            return (.lunaReserve(remainingPercent: remaining, active: active), "LUNA", "codex")
        }
        let spendingTile: (D200HSlotKind, String, String)? = spending
            ? (.codexCredits(balance: usage.codexCreditBalance), "CREDITS", "codex") : nil
        let pairedWeekly = scopedPair != nil && claudePair.contains { $0.label == "7D" }
        let baseCount = claudeTiles.count + codexTiles.count + zaiTiles.count
            + (scopedTile == nil ? 0 : 1) - (pairedWeekly ? 1 : 0) + (spendingTile == nil ? 0 : 1)
        // Credits outrank the reserve: they are what the account is spending
        // (TS: `if (spendingTile && lunaTile && baseCount + 1 > budget)`).
        if spendingTile != nil && lunaTile != nil && baseCount + 1 > budget { lunaTile = nil }
        let logicalCount = baseCount + (lunaTile == nil ? 0 : 1)
        let compactCodex = logicalCount > budget && codexPair.count == 2
        let afterCodex = logicalCount - (compactCodex ? 1 : 0)
        // z.ai folds next, ahead of Claude (TS: Claude's 5H is the reading a
        // user glances at; the folded z.ai key cycles 5H + MCP / 5H / MCP on
        // the device — the preview shows its default "both" view).
        let compactZai = afterCodex > budget && zaiPair.count == 2
        let afterZai = afterCodex - (compactZai ? 1 : 0)
        let pairScopedWith7D = pairedWeekly
        let compactClaude = afterZai > budget && !pairScopedWith7D && claudePair.count == 2
        let afterClaude = afterZai - (compactClaude ? 1 : 0)
        let compactAllClaude = scopedPair != nil && !claudePair.isEmpty
            && afterClaude > budget
        func cells(_ agent: String, _ tiles: [(D200HSlotKind, String, String)], _ pair: [D200HUsagePairWindow], compact: Bool) -> [(D200HSlotKind, String, String)] {
            compact ? [(.usagePair(agent: agent, windows: pair), pair.map(\.label).joined(separator: " · "), agent)] : tiles
        }

        var tiles: [(D200HSlotKind, String, String)]
        if compactAllClaude, let scopedPair {
            let windows = claudePair + [scopedPair]
            tiles = [(.usagePair(agent: "claude", windows: windows), windows.map(\.label).joined(separator: " · "), "claude")]
        } else if pairScopedWith7D, let scopedPair {
            let paired = [claudePair.last!, scopedPair]
            tiles = claudePair.count == 2 ? [claudeTiles[0]] : []
            tiles.append((.usagePair(agent: "claude", windows: paired),
                          paired.map(\.label).joined(separator: " · "), "claude"))
        } else {
            tiles = cells("claude", claudeTiles, claudePair, compact: compactClaude)
            if let scopedTile { tiles.append(scopedTile) }
        }
        tiles.append(contentsOf: cells("codex", codexTiles, codexPair, compact: compactCodex))
        tiles.append(contentsOf: cells("zai", zaiTiles, zaiPair, compact: compactZai))
        if let spendingTile { tiles.append(spendingTile) }
        if let lunaTile { tiles.append(lunaTile) }
        return tiles
    }

    /// Codex freshness footnote for a usage tile. Unlike the weight-range
    /// literals this preview deliberately re-states, freshness is delegated to
    /// the GENERATED `CodexUsageFreshness` — a threshold that differs between
    /// the preview and the device it previews would be a lie, not a port.
    static func codexFootnote(stale: Bool, capturedAt: String?, now: Date = Date()) -> String? {
        CodexUsageFreshness.footnote(stale: stale, capturedAt: capturedAt, now: now)
    }

    /// Compact window label from a length in minutes, mirroring the TS
    /// `usageWindowLabel`: whole days → "ND" (10080 → "7D"), whole hours → "NH"
    /// (300 → "5H"), else "NM". Falls back to "5H" when unknown.
    static func usageWindowLabel(_ minutes: Int?) -> String {
        guard let m = minutes, m > 0 else { return "5H" }
        if m % 1440 == 0 { return "\(m / 1440)D" }
        if m % 60 == 0 { return "\(m / 60)H" }
        return "\(m)M"
    }

    /// Gauge bucket ("5h" short vs "7d" long) from a window length, so the clip
    /// id / styling is right regardless of the primary/secondary slot.
    static func usageWindowKind(_ minutes: Int?) -> String {
        (minutes ?? 0) >= 1440 ? "7d" : "5h"
    }

    // MARK: Label derivation

    /// Session-tile state label (renderSessionSlot): RUNNING / PERMIT? / IDLE.
    static func sessionStateLabel(_ state: String) -> String {
        if isProcessing(state) { return "RUNNING" }
        if state == "awaiting_option" { return "QUESTION" }
        if isAwaiting(state) { return "PERMIT?" }
        return "IDLE"
    }

    /// Session-tile third line: "Running task" while processing, else the aliased
    /// model string (renderSessionSlot `toolStr`).
    static func sessionSubtitle(_ sess: D200HSession) -> String? {
        if isProcessing(sess.state) { return "Running task" }
        guard let m = sess.modelName, !m.isEmpty else { return nil }
        return formatModel(m, maxLen: 15)
    }

    /// Detail header lower line (renderDetailInfo `toolDisplay`): "▶ <tool>" when
    /// a tool is active, else the human state label.
    /// The one supporting line a narrow surface has room for, off
    /// `questionDetail` (ordered most-decisive-first, so the head is the reason
    /// approval was demanded). Mirror of the TS `approvalReasonHead`.
    ///
    /// The leading `Warning:` / `Error:` label is stripped because the surface
    /// already says that — these lines land on an amber card whose detail slot
    /// is 22 characters, so the label spent 9 of them restating the colour.
    static func approvalReasonHead(_ detail: String?) -> String? {
        guard let head = detail?
            .split(separator: "\n")
            .map({ $0.trimmingCharacters(in: CharacterSet.whitespaces) })
            .first(where: { !$0.isEmpty })
        else { return nil }
        let stripped = head.replacingOccurrences(
            of: "^(warning|error|note)\\s*:\\s*",
            with: "",
            options: [.regularExpression, .caseInsensitive])
        return stripped.isEmpty ? nil : stripped
    }

    static func detailInfoSubtitle(state: String, tool: String?, model: String) -> String? {
        if let t = tool, !t.isEmpty { return "▶ " + truncate(t, 18) }
        return stateLabelHuman(state)
    }

    /// Human state label used by renderDetailInfo / stateLabel().
    static func stateLabelHuman(_ state: String) -> String {
        switch state {
        case "idle": return "IDLE"
        case "processing": return "WORKING"
        case "awaiting_option", "awaiting_permission", "awaiting_diff": return "AWAITING"
        default: return state.uppercased()
        }
    }

    static func optionLabel(_ opt: D200HOption, index: Int) -> String {
        opt.label.isEmpty ? "Option \(index + 1)" : opt.label
    }

    /// Non-navigable inline `respond` value: option shortcut, else first char of
    /// the label lowercased, else the 1-based index (port of buildDetail).
    static func respondValue(_ opt: D200HOption, index: Int) -> String {
        if let s = opt.shortcut, !s.isEmpty { return s }
        if let first = opt.label.first { return String(first).lowercased() }
        return "\(index + 1)"
    }

    /// Compact model string (aliasModelName + truncate): claude-sonnet-4-6 →
    /// "sonnet 4.6"; date suffix dropped; others truncated to maxLen.
    static func formatModel(_ name: String, maxLen: Int) -> String {
        truncate(aliasModelName(name), maxLen)
    }

    static func aliasModelName(_ name: String) -> String {
        // ^claude-([a-z]+)-(\d+)-(\d+)(?:-\d+)?$  → "$1 $2.$3"
        let parts = name.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 3, parts[0].lowercased() == "claude" else { return name }
        let family = parts[1]
        guard family.allSatisfy({ $0.isLetter }) else { return name }
        let major = parts[2]
        guard parts.count >= 4 else { return name }
        let minor = parts[3]
        guard major.allSatisfy(\.isNumber), minor.allSatisfy(\.isNumber) else { return name }
        // A 5th component, if present, must be all digits (the dropped date suffix).
        if parts.count >= 5, !parts[4].allSatisfy(\.isNumber) { return name }
        return "\(family.lowercased()) \(major).\(minor)"
    }

    /// truncate(s, max): keep ≤max chars, else max-1 chars + ellipsis.
    static func truncate(_ s: String, _ max: Int) -> String {
        s.count <= max ? s : String(s.prefix(max - 1)) + "\u{2026}"
    }

    // MARK: Same-project labels (port of session-labels.ts, #544)

    struct SessionDeckLabel: Equatable {
        var name: String
        var tag: String?
    }

    /// Alphanumeric body of a session id, transport prefixes removed.
    static func sessionIdBody(_ id: String) -> String {
        let bare = ObservedAgentRules.rawSessionId(id)
        var body = bare.split(separator: ":", omittingEmptySubsequences: false).last.map(String.init) ?? bare
        // A leading type word (`ses_`, `hermes-`): lowercase letters with at
        // least one non-hex letter, so `deadbeef-…` stays a uuid.
        let word = body.prefix { $0 >= "a" && $0 <= "z" }
        if !word.isEmpty, word.contains(where: { $0 >= "g" }),
           let sep = body.dropFirst(word.count).first, sep == "-" || sep == "_" {
            body = String(body.dropFirst(word.count + 1))
        }
        return String(body.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }).lowercased()
    }

    /// Shortest length in [4, 12] at which `cut(body)` no sibling shares.
    private static func uniqueTagLength(_ bodies: [String], _ i: Int, _ cut: (String, Int) -> String) -> Int? {
        let body = bodies[i]
        let cap = min(12, body.count)
        var len = min(4, body.count)
        while len <= cap {
            let mine = cut(body, len)
            if !bodies.enumerated().contains(where: { j, other in j != i && cut(other, len) == mine }) { return len }
            len += 1
        }
        return nil
    }

    /// Port of `tagFor`: prefix while ≤ 6 chars, else the shorter unique tail.
    static func sessionTag(_ bodies: [String], _ i: Int) -> String {
        let body = bodies[i]
        let prefix = uniqueTagLength(bodies, i) { String($0.prefix($1)) }
        if let p = prefix, p <= 6 { return String(body.prefix(p)) }
        let suffix = uniqueTagLength(bodies, i) { String($0.suffix($1)) }
        if let q = suffix, prefix == nil || q < prefix! { return "\u{2026}" + String(body.suffix(q)) }
        return String(body.prefix(prefix ?? min(12, body.count)))
    }

    /// Mirror of normalizeSessionDisplayName in session-labels.ts (code points).
    static func normalizedDisplayName(_ raw: String?) -> String {
        guard let raw else { return "" }
        let clean = raw.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: "\\x1b\\[[0-?]*[ -/]*[@-~]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "[\\t\\r\\n ]+", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "[\\x00-\\x1f\\x7f-\\x9f\\u202a-\\u202e\\u2066-\\u2069]", with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(String.UnicodeScalarView(clean.unicodeScalars.prefix(64)))
    }

    /// Rows sharing projectName AND agentType get a short unique id tag
    /// (`sessionTag`); every other row is left untagged.
    /// Mirrors `siblingName` (shared/src/session-labels.ts): Claude Code's
    /// automatic `<project>-<n>` name adds nothing beside the id tag.
    static func siblingName(_ displayName: String?, _ projectName: String) -> String {
        let hint = normalizedDisplayName(displayName)
        guard !hint.isEmpty else { return projectName }
        let prefix = projectName + "-"
        guard !projectName.isEmpty, hint.hasPrefix(prefix) else { return hint }
        let rest = hint.dropFirst(prefix.count)
        return !rest.isEmpty && rest.allSatisfy({ $0.isASCII && $0.isNumber }) ? projectName : hint
    }
    static func sessionDeckLabels(_ sessions: [D200HSession]) -> [String: SessionDeckLabel] {
        var order: [String] = []
        var groups: [String: [D200HSession]] = [:]
        for s in sessions {
            let key = s.projectName + "\u{0}" + s.agentType
            if groups[key] == nil { order.append(key) }
            if groups[key]?.contains(where: { $0.id == s.id }) == true { continue }
            groups[key, default: []].append(s)
        }
        var labels: [String: SessionDeckLabel] = [:]
        for key in order {
            let members = groups[key] ?? []
            if members.count < 2 {
                for s in members { labels[s.id] = SessionDeckLabel(name: s.projectName) }
                continue
            }
            let bodies: [String] = members.map { m in
                let b = sessionIdBody(m.id)
                return b.isEmpty ? m.id.lowercased() : b
            }
            for (i, s) in members.enumerated() {
                labels[s.id] = SessionDeckLabel(name: siblingName(s.displayName, s.projectName), tag: sessionTag(bodies, i))
            }
        }
        return labels
    }

    /// `sessionLabelText` (tag kept whole, name shortened first); an untagged
    /// row keeps this preview's own truncation.
    static func deckLabel(_ label: SessionDeckLabel?, projectName: String, max: Int) -> String {
        guard let label, let tag = label.tag else { return truncate(projectName, max) }
        let suffix = " #" + tag
        let full = label.name + suffix
        if full.count <= max { return full }
        // Keep the surface of a `<workspace> / <surface>` cmux title (sessionLabelText).
        var specific = label.name
        if let sep = label.name.range(of: " / ", options: .backwards),
           sep.lowerBound > label.name.startIndex, sep.upperBound < label.name.endIndex {
            specific = String(label.name[sep.upperBound...])
        }
        if specific.count + suffix.count <= max { return specific + suffix }
        let room = max - suffix.count
        if room <= 1 { return String(("#" + tag).prefix(Swift.max(1, max))) }
        var head = String(specific.prefix(room - 1))
        while head.last?.isWhitespace == true { head.removeLast() }
        return head + "\u{2026}" + suffix
    }

    // MARK: Session ordering (port of session-utils.ts)

    /// agentType rank: openclaw=0, claude-code=1, codex-cli=2, codex-app=3,
    /// opencode=4, antigravity=5, kiro-cli=6, kiro-ide=7, others=8; hermes=0 with openclaw.
    static func agentTypeRank(_ agentType: String) -> Int {
        switch agentType {
        case "openclaw": return 0
        case "hermes": return 0
        case "claude-code": return 1
        case "codex-cli": return 2
        case "codex-app": return 3
        case "opencode": return 4
        case "antigravity": return 5
        case "kiro-cli": return 6
        case "kiro-ide": return 7
        default: return 8
        }
    }

    /// state rank: processing=0, awaiting_*=1, idle=2, disconnected=3, else=4.
    static func stateRank(_ state: String?) -> Int {
        switch state {
        case "processing": return 0
        case "awaiting_permission", "awaiting_option", "awaiting_diff": return 1
        case "idle": return 2
        case "disconnected": return 3
        default: return 4
        }
    }

    /// numeric+case-insensitive compare (mirrors naturalLabelCompare's
    /// localeCompare(..., {numeric:true, sensitivity:'base'})).
    static func naturalLabelCompare(_ a: String?, _ b: String?) -> Int {
        let r = (a ?? "").localizedStandardCompare(b ?? "")
        return r == .orderedAscending ? -1 : (r == .orderedDescending ? 1 : 0)
    }

    /// Documented `--weight` bounds — self-contained copy (this file deliberately
    /// imports nothing from the app target). Mirrors shared SESSION_WEIGHT_MIN/
    /// MAX; drift-gated by shared/src/__tests__/session-weight-rules.test.ts.
    static let sessionWeightMin = -9999
    static let sessionWeightMax = 9999

    /// Mirrors shared `sessionWeight`: nil → 0, clamp into the documented range.
    static func sessionWeight(_ weight: Int?) -> Int {
        let w = weight ?? 0
        if w < sessionWeightMin { return sessionWeightMin }
        if w > sessionWeightMax { return sessionWeightMax }
        return w
    }

    static func sortSessions(_ sessions: [D200HSession]) -> [D200HSession] {
        sessions.enumerated().sorted { lhs, rhs in
            let a = lhs.element, b = rhs.element
            // Weight first (three-way compare, never subtraction) — mirrors
            // the shared sortSessions key order.
            let wa = sessionWeight(a.weight), wb = sessionWeight(b.weight)
            if wa != wb { return wa < wb }
            let tr = agentTypeRank(a.agentType) - agentTypeRank(b.agentType)
            if tr != 0 { return tr < 0 }
            let nc = naturalLabelCompare(a.projectName, b.projectName)
            if nc != 0 { return nc < 0 }
            if let sa = parseDate(a.startedAt), let sb = parseDate(b.startedAt), sa != sb {
                return sa < sb
            }
            let ic = naturalLabelCompare(a.id, b.id)
            if ic != 0 { return ic < 0 }
            return lhs.offset < rhs.offset   // stable
        }.map(\.element)
    }

    // MARK: Codex display folding (port of foldCodexSessionsForDisplay)

    // Same identity-preserving projection as the daemon and shared TS helper.
    static func foldCodexSessionsForDisplay(_ sessions: [D200HSession]) -> [D200HSession] {
        sessions
    }

    // MARK: Position helpers

    /// Row-major order ("0_0","1_0",…,"4_2").
    /// One key, one cell: a position listed twice is laid out once (TS
    /// `sortPositions` de-duplicates for the same reason — two Studio contexts on
    /// one key blanked a row on the device).
    static func sortPositions(_ positions: [String]) -> [String] {
        var seen = Set<String>()
        return positions.filter { seen.insert($0).inserted }.sorted { a, b in
            let (ac, ar) = parse(a)
            let (bc, br) = parse(b)
            return ar != br ? ar < br : ac < bc
        }
    }

    private static func sortSlots(_ slots: [D200HKeySlot]) -> [D200HKeySlot] {
        slots.sorted { a, b in a.row != b.row ? a.row < b.row : a.col < b.col }
    }

    static func parse(_ pos: String) -> (col: Int, row: Int) {
        let comps = pos.split(separator: "_").map { Int($0) ?? 0 }
        let col = comps.count > 0 ? comps[0] : 0
        let row = comps.count > 1 ? comps[1] : 0
        return (col, row)
    }

    // MARK: State predicates

    static func isDisconnected(_ state: String) -> Bool {
        let s = state.lowercased()
        return s == "disconnected"
    }

    static func isAwaiting(_ state: String) -> Bool {
        state.lowercased().hasPrefix("awaiting")
    }

    static func isProcessing(_ state: String) -> Bool {
        state.lowercased() == "processing"
    }

    // MARK: Date parsing (ISO-8601, for stable sort only)

    // ISO8601DateFormatter is not Sendable; parseDate is called rarely (sort
    // key only), so fresh formatters per call keep this concurrency-safe.
    static func parseDate(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFraction.date(from: iso) { return d }
        return ISO8601DateFormatter().date(from: iso)
    }
}
