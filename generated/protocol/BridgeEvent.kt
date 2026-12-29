// To parse the JSON, install Klaxon and do:
//
//   val bridgeEvent = BridgeEvent.fromJson(jsonString)

package dev.agentdeck.generated

import com.beust.klaxon.*

private fun <T> Klaxon.convert(k: kotlin.reflect.KClass<*>, fromJson: (JsonValue) -> T, toJson: (T) -> String, isUnion: Boolean = false) =
    this.converter(object: Converter {
        @Suppress("UNCHECKED_CAST")
        override fun toJson(value: Any)        = toJson(value as T)
        override fun fromJson(jv: JsonValue)   = fromJson(jv) as Any
        override fun canConvert(cls: Class<*>) = cls == k.java || (isUnion && cls.superclass == k.java)
    })

private val klaxon = Klaxon()
    .convert(AgentType::class,                  { AgentType.fromValue(it.string!!) },                  { Klaxon().toJsonString(it.value) })
    .convert(ID::class,                         { ID.fromValue(it.string!!) },                         { Klaxon().toJsonString(it.value) })
    .convert(AssistantPhase::class,             { AssistantPhase.fromValue(it.string!!) },             { Klaxon().toJsonString(it.value) })
    .convert(BillingType::class,                { BillingType.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(VoiceDeliveryStatus::class,        { VoiceDeliveryStatus.fromValue(it.string!!) },        { Klaxon().toJsonString(it.value) })
    .convert(Mode::class,                       { Mode.fromValue(it.string!!) },                       { Klaxon().toJsonString(it.value) })
    .convert(DotSurfaceRelationEvidence::class, { DotSurfaceRelationEvidence.fromValue(it.string!!) }, { Klaxon().toJsonString(it.value) })
    .convert(EncoderType::class,                { EncoderType.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(VoiceState::class,                 { VoiceState.fromValue(it.string!!) },                 { Klaxon().toJsonString(it.value) })
    .convert(EntryStatus::class,                { EntryStatus.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(SummaryKind::class,                { SummaryKind.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(TimelineEntryType::class,          { TimelineEntryType.fromValue(it.string!!) },          { Klaxon().toJsonString(it.value) })
    .convert(ItemProvider::class,               { ItemProvider.fromValue(it.string!!) },               { Klaxon().toJsonString(it.value) })
    .convert(ItemState::class,                  { ItemState.fromValue(it.string!!) },                  { Klaxon().toJsonString(it.value) })
    .convert(GatewayAuthStatus::class,          { GatewayAuthStatus.fromValue(it.string!!) },          { Klaxon().toJsonString(it.value) })
    .convert(Layout::class,                     { Layout.fromValue(it.string!!) },                     { Klaxon().toJsonString(it.value) })
    .convert(OptionKind::class,                 { OptionKind.fromValue(it.string!!) },                 { Klaxon().toJsonString(it.value) })
    .convert(PermissionMode::class,             { PermissionMode.fromValue(it.string!!) },             { Klaxon().toJsonString(it.value) })
    .convert(PromptType::class,                 { PromptType.fromValue(it.string!!) },                 { Klaxon().toJsonString(it.value) })
    .convert(Risk::class,                       { Risk.fromValue(it.string!!) },                       { Klaxon().toJsonString(it.value) })
    .convert(Layer::class,                      { Layer.fromValue(it.string!!) },                      { Klaxon().toJsonString(it.value) })
    .convert(Outcome::class,                    { Outcome.fromValue(it.string!!) },                    { Klaxon().toJsonString(it.value) })
    .convert(ControlMode::class,                { ControlMode.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(ReviewStatus::class,               { ReviewStatus.fromValue(it.string!!) },               { Klaxon().toJsonString(it.value) })
    .convert(VoiceInputRoute::class,            { VoiceInputRoute.fromValue(it.string!!) },            { Klaxon().toJsonString(it.value) })
    .convert(CiWaitStatusEvidence::class,       { CiWaitStatusEvidence.fromValue(it.string!!) },       { Klaxon().toJsonString(it.value) })
    .convert(CiWaitStatusKind::class,           { CiWaitStatusKind.fromValue(it.string!!) },           { Klaxon().toJsonString(it.value) })
    .convert(CiWaitStatusPhase::class,          { CiWaitStatusPhase.fromValue(it.string!!) },          { Klaxon().toJsonString(it.value) })
    .convert(CiWaitStatusProvider::class,       { CiWaitStatusProvider.fromValue(it.string!!) },       { Klaxon().toJsonString(it.value) })
    .convert(Key::class,                        { Key.fromValue(it.string!!) },                        { Klaxon().toJsonString(it.value) })
    .convert(BridgeEventState::class,           { BridgeEventState.fromValue(it.string!!) },           { Klaxon().toJsonString(it.value) })
    .convert(BridgeEventStatus::class,          { BridgeEventStatus.fromValue(it.string!!) },          { Klaxon().toJsonString(it.value) })
    .convert(TokenStatus::class,                { TokenStatus.fromValue(it.string!!) },                { Klaxon().toJsonString(it.value) })
    .convert(Type::class,                       { Type.fromValue(it.string!!) },                       { Klaxon().toJsonString(it.value) })
    .convert(VoiceAssistantState::class,        { VoiceAssistantState.fromValue(it.string!!) },        { Klaxon().toJsonString(it.value) })
    .convert(Quantity::class,                   { Quantity.fromValue(it.string!!) },                   { Klaxon().toJsonString(it.value) })

/**
 * Bridge → clients — fires when a run completes evaluation (layer 1 or 2).
 *
 * Bridge → clients — scorecard refresh (broadcast after eval completes or on demand).
 *
 * Bridge → clients — model recommendation for the next task (on-demand / context-aware).
 *
 * Answer to `query_session_settings` / `set_session_setting`. Kept off `sessions_list` on
 * purpose: option lists are large and every board receives that frame. `error` carries the
 * agent's rejection (e.g. a level the model no longer accepts); `settings` is then the
 * freshest known state, possibly empty.
 *
 * Additive public-protocol acknowledgement. Legacy WS clients never receive or need this
 * event.
 *
 * Persisted ESP32 layout switch (Daemon → ESP32). `layout` is understood by the
 * T-Display-S3-Pro, which stores it and restarts into portrait Pocket or the landscape
 * Focus Strip (`auto` = portrait with a camera shield, else landscape). `landscape` is the
 * legacy bool other LCD boards read.
 */
data class BridgeEvent (
    val agentCapabilities: AgentCapabilities? = null,
    val agentType: AgentType? = null,

    /**
     * Local Antigravity IDE quota summary, when available
     */
    val antigravityStatus: AntigravityStatusInfo? = null,

    val billingType: BillingType? = null,
    val currentTool: String? = null,
    val cursorIndex: Double? = null,

    /**
     * Same-machine daemon handover only: bounded aggregate/opaque-receipt JSON. Never contains
     * card copy, prompt text, source credentials or executable data.
     */
    val daemonCheckpoint: String? = null,

    /**
     * Private fresh challenge to recover custody from the local native client after a
     * supervisor restart.
     */
    val deviceSecurityRecovery: String? = null,

    /**
     * Private custody packet, unicast only to an admitted same-user native successor. Never
     * broadcast to devices or relays.
     */
    val deviceSecurityTransfer: String? = null,

    val effortLevel: String? = null,

    /**
     * Session explicitly focused by the user; visual selection should use this.
     *
     * Session explicitly focused when the daemon relayed this event.
     */
    @Json(name = "focusedSessionId")
    val focusedSessionID: String? = null,

    /**
     * Human-readable OpenClaw auth/pairing diagnostic
     */
    val gatewayAuthMessage: String? = null,

    /**
     * OpenClaw device pairing request id, when Gateway requires approval
     */
    @Json(name = "gatewayAuthRequestId")
    val gatewayAuthRequestID: String? = null,

    /**
     * OpenClaw Gateway auth/pairing state
     */
    val gatewayAuthStatus: GatewayAuthStatus? = null,

    /**
     * OpenClaw Gateway reachability (port 18789)
     */
    val gatewayAvailable: Boolean? = null,

    /**
     * OpenClaw Gateway authenticated adapter connection
     */
    val gatewayConnected: Boolean? = null,

    /**
     * OpenClaw Gateway has doctor warnings/errors
     */
    val gatewayHasError: Boolean? = null,

    /**
     * MLX local server model list
     */
    val mlxModels: List<String>? = null,

    val mlxResidency: ModelResidency? = null,
    val modelCatalog: List<ModelCatalogEntry>? = null,
    val modelName: String? = null,

    /**
     * Daemon-owned hardware/module health, intentionally loose for cross-version clients
     */
    val moduleHealth: Map<String, Any?>? = null,

    val navigable: Boolean? = null,

    /**
     * Ollama process status + running models
     */
    val ollamaStatus: OllamaStatus? = null,

    val options: List<PromptOption>? = null,

    /**
     * Legacy field for decoding only. Never emit a credential or enroll from a discovered URL.
     */
    @Json(name = "pairingUrl")
    val pairingURL: String? = null,

    val permissionMode: PermissionMode? = null,
    val projectName: String? = null,
    val promptType: PromptType? = null,
    val question: String? = null,

    @Json(name = "remoteUrl")
    val remoteURL: String? = null,

    /**
     * Set when the focused session has a gated PreToolUse permission pending device approval —
     * clients reply with `permission_decision { requestId }` instead of `select_option`. See
     * bridge/src/permission-resolver.ts.
     *
     * Echoed request identity; clients ignore stale/uncorrelated responses.
     */
    @Json(name = "requestId")
    val requestID: String? = null,

    /**
     * Session ID associated with this state payload; may move with hook activity.
     *
     * Session that produced these options. Required for safe device actions.
     *
     * Which session the capture targets, for daemon host push-to-talk. Absent on the legacy
     * session-bridge voice path (implicitly that bridge's own session).
     *
     * Set when this history is a reply to `query_session_timeline` — scopes the entries to one
     * session so reconnecting glance devices (XTeink X3) can fill a per-session Detail view on
     * demand instead of waiting for live events.
     */
    @Json(name = "sessionId")
    val sessionID: String? = null,

    val sessionStatus: OcSessionStatus? = null,
    val state: BridgeEventState? = null,

    /**
     * Subscription-backed authenticated services
     */
    val subscriptions: List<SubscriptionInfo>? = null,

    val suggestedPrompt: String? = null,
    val toolInput: String? = null,
    val toolProgress: String? = null,
    val type: Type,

    /**
     * LLM response text (speaking)
     */
    val voiceAssistantResponseText: String? = null,

    /**
     * Voice assistant pipeline state (wake word → STT → LLM → TTS)
     */
    val voiceAssistantState: VoiceAssistantState? = null,

    /**
     * Transcribed user speech (processing/speaking)
     */
    val voiceAssistantText: String? = null,

    /**
     * Number of OpenClaw backend worker sessions (multi-agent)
     */
    val workerSessionCount: Double? = null,

    /**
     * True: replaces Claude windows, scoped caps and extra usage; omissions clear. Absent/false
     * preserves legacy partial-frame semantics.
     */
    val claudeUsageSnapshot: Boolean? = null,

    @Json(name = "codexAccountId")
    val codexAccountID: String? = null,

    val codexAuthMode: String? = null,
    val codexLastRefreshAt: String? = null,
    val codexPlanType: String? = null,
    val codexRateLimits: CodexRateLimits? = null,
    val codexSubscriptionActiveUntil: String? = null,
    val codexWebAuthConnected: Boolean? = null,
    val costLimit: Double? = null,
    val costSpent: Double? = null,
    val estimatedCostUsd: Double? = null,
    val extraUsageEnabled: Boolean? = null,
    val extraUsageMonthlyLimit: Double? = null,
    val extraUsageUsedCredits: Double? = null,
    val extraUsageUtilization: Double? = null,
    val fiveHourPercent: Double? = null,
    val fiveHourResetsAt: String? = null,
    val inputTokens: Double? = null,
    val oauthConnected: Boolean? = null,
    val outputTokens: Double? = null,
    val resetDate: String? = null,
    val resetTime: String? = null,
    val scopedLimits: List<ScopedUsageLimit>? = null,

    @Json(name = "sessionDurationSec")
    val sessionDurationSEC: Double? = null,

    val sessionPercent: Double? = null,
    val sevenDayPercent: Double? = null,
    val sevenDayResetsAt: String? = null,
    val tokenStatus: TokenStatus? = null,
    val toolCalls: Double? = null,
    val usageStale: Boolean? = null,
    val zaiRateLimits: ZaiRateLimits? = null,

    /**
     * Recorded locally or submitted for asynchronous delivery. Neither confirms agent success.
     */
    val status: BridgeEventStatus? = null,

    /**
     * Transcribed user speech
     */
    val text: String? = null,

    val deliveryReason: String? = null,

    /**
     * Capture and peer delivery are separate axes. Null clears an older receipt.
     */
    val deliveryStatus: VoiceDeliveryStatus? = null,

    val error: String? = null,

    @Json(name = "deviceId")
    val deviceID: String? = null,

    /**
     * LLM response text
     */
    val responseText: String? = null,

    val timestamp: Double? = null,

    /**
     * Three ASCII indices into the shared phase, season and portable weather tables. Optional
     * on older hosts. Never carries a location or Apple Weather.
     */
    val aquariumSky: String? = null,

    /**
     * How to dim on sleep. Absent ⇒ legacy full-off.
     */
    val dim: DisplayDimInstruction? = null,

    val displayOn: Boolean? = null,

    /**
     * Daemon host-local "HH:MM" at send time (same convention as timeline `localHm`).
     * display_state is re-sent every 5 s over serial and 15 s over WebSocket, so this is the
     * wall clock for boards that never reach NTP — a serial-primary board parks its radio — and
     * for every board that only knows UTC. E-ink panels print it as their "as of HH:MM"
     * freshness band. Absent ⇒ no information; a client keeps its last estimate.
     */
    val hostHm: String? = null,

    val assistants: List<DeckAssistant>? = null,

    /**
     * Full snapshot: null clears Dot; absent from older daemons also clears it.
     */
    val dot: DotDeckSnapshot? = null,

    val externalTasks: ExternalTaskSnapshot? = null,
    val sessions: List<SessionInfo>? = null,
    val encoders: List<EncoderSlotState>? = null,
    val takeoverActive: Boolean? = null,
    val buttons: List<DeckSlotConfig>? = null,
    val entry: TimelineEntry? = null,
    val upsert: Boolean? = null,
    val entries: List<TimelineEntry>? = null,
    val run: ApmeRunSummary? = null,
    val scorecards: List<ApmeModelScorecard>? = null,
    val candidates: List<ApmeRecommendation>? = null,
    val taskKind: String? = null,
    val message: String? = null,
    val findings: Double? = null,

    /**
     * Local HTML report path (Node daemon writes + opens it in a browser).
     */
    val reportPath: String? = null,

    val risk: Risk? = null,
    val summary: String? = null,

    @Json(name = "decisionId")
    val decisionID: String? = null,

    @Json(name = "promptInstanceId")
    val promptInstanceID: String? = null,

    val settings: List<SessionSetting>? = null,

    /**
     * Concrete Gateway conversation read or patched, never the virtual row id.
     */
    val targetSessionKey: String? = null,

    val capabilities: List<String>? = null,
    val profile: String? = null,

    /**
     * Negotiated major. Runtime v1 emits exactly `1`; modeled as a number here so the
     * cross-language generator does not collapse it into a Swift enum.
     */
    val protocol: Double? = null,

    val serverVersion: String? = null,
    val md5: String? = null,

    @Json(name = "otaId")
    val otaID: String? = null,

    val size: Double? = null,
    val data: String? = null,
    val offset: Double? = null,
    val seq: Double? = null,
    val landscape: Boolean? = null,
    val layout: Layout? = null
) {
    public fun toJson() = klaxon.toJsonString(this)

    companion object {
        public fun fromJson(json: String) = klaxon.parse<BridgeEvent>(json)
    }
}

data class AgentCapabilities (
    val displayName: String,

    /**
     * OAuth-based API usage tracking
     */
    @Json(name = "hasApiUsage")
    val hasAPIUsage: Boolean,

    /**
     * Diff review UI (view/apply/deny)
     */
    val hasDiffReview: Boolean,

    /**
     * CLI-based model catalog (openclaw models list)
     */
    val hasModelCatalog: Boolean,

    /**
     * Plan/AcceptEdits/Default mode switching
     */
    val hasModeSwitching: Boolean,

    /**
     * Arrow-key navigable prompts
     */
    val hasNavigablePrompts: Boolean,

    /**
     * Numbered option lists with arrow navigation
     */
    val hasOptionLists: Boolean,

    /**
     * Ghost text suggested prompts
     */
    val hasSuggestedPrompts: Boolean,

    /**
     * PTY terminal attachment (stdin/stdout proxy)
     */
    val hasTerminal: Boolean,

    val type: AgentType
)

enum class AgentType(val value: String) {
    ClaudeCode("claude-code"),
    Openclaw("openclaw"),
    Hermes("hermes"),
    CodexCLI("codex-cli"),
    CodexApp("codex-app"),
    Opencode("opencode"),
    Antigravity("antigravity"),
    KiroCLI("kiro-cli"),
    KiroIDE("kiro-ide"),
    Monitor("monitor");

    companion object {
        public fun fromValue(value: String): AgentType = when (value) {
            "claude-code" -> ClaudeCode
            "openclaw"    -> Openclaw
            "hermes"      -> Hermes
            "codex-cli"   -> CodexCLI
            "codex-app"   -> CodexApp
            "opencode"    -> Opencode
            "antigravity" -> Antigravity
            "kiro-cli"    -> KiroCLI
            "kiro-ide"    -> KiroIDE
            "monitor"     -> Monitor
            else          -> throw IllegalArgumentException()
        }
    }
}

/**
 * Local Antigravity IDE quota summary, when available
 */
data class AntigravityStatusInfo (
    val availableCredits: Double? = null,
    val minimumCreditAmountForUsage: Double? = null,
    val planName: String? = null,
    val subscriptionActiveUntil: String? = null
)

data class DeckAssistant (
    val id: ID,
    val phase: AssistantPhase,

    /**
     * 16 × 16 straight RGBA pixels. No URLs, executable content or file names.
     */
    val portrait: String? = null,

    /**
     * Optional 32 × 32 straight RGBA on private dashboards. Omit on compact links.
     */
    @Json(name = "portrait2x")
    val portrait2X: String? = null,

    /**
     * 8 × 8 RGB332 for small displays. Zero is transparent.
     */
    val tile: String? = null
)

enum class ID(val value: String) {
    Muse("muse"),
    Pickle("pickle");

    companion object {
        public fun fromValue(value: String): ID = when (value) {
            "muse"   -> Muse
            "pickle" -> Pickle
            else     -> throw IllegalArgumentException()
        }
    }
}

enum class AssistantPhase(val value: String) {
    Ready("ready"),
    Opening("opening"),
    Waiting("waiting"),
    Answered("answered"),
    Blocked("blocked"),
    Unknown("unknown"),
    Error("error");

    companion object {
        public fun fromValue(value: String): AssistantPhase = when (value) {
            "ready"    -> Ready
            "opening"  -> Opening
            "waiting"  -> Waiting
            "answered" -> Answered
            "blocked"  -> Blocked
            "unknown"  -> Unknown
            "error"    -> Error
            else       -> throw IllegalArgumentException()
        }
    }
}

enum class BillingType(val value: String) {
    Subscription("subscription"),
    API("api"),
    Unknown("unknown");

    companion object {
        public fun fromValue(value: String): BillingType = when (value) {
            "subscription" -> Subscription
            "api"          -> API
            "unknown"      -> Unknown
            else           -> throw IllegalArgumentException()
        }
    }
}

data class DeckSlotConfig (
    val actionType: String? = null,
    val settings: Map<String, Any?>? = null,
    val slot: Double,
    val action: String? = null,
    val badge: String? = null,
    val bgColor: String? = null,
    val dim: Boolean? = null,
    val enabled: Boolean? = null,
    val icon: String? = null,
    val subtitle: String? = null,
    val textColor: String? = null,
    val title: String? = null
)

data class ApmeRecommendation (
    val agentType: AgentType,
    val confidence: Double,

    /**
     * Explicit null when the model has no trustworthy price source.
     */
    val expectedCostUsd: Double? = null,

    val expectedScore: Double,

    @Json(name = "modelId")
    val modelID: String,

    /**
     * Normalized endpoint provider, explicit null when unattributed.
     */
    val provider: String? = null,

    val rationale: String
)

/**
 * Codex usage limits parsed from local rollout files. `primary` is the short (5h-style)
 * window, `secondary` the long (weekly) window — same idea as the Claude 5h/7d gauges.
 * Credit-based plans report `primary`/`secondary` as null and convey usage via `credits` +
 * `limitId` instead.
 */
data class CodexRateLimits (
    /**
     * ISO-8601 instant this snapshot was WRITTEN by Codex (the rate-limit line's own timestamp,
     * falling back to the rollout file's mtime).
     *
     * Required to tell "94% now" from "94% four hours ago": Codex usage is read passively from
     * rollout files, so the numbers freeze the moment Codex stops being used, and the window's
     * `resetsAt` cannot expose that — a weekly window stays in the future for up to 7 days.
     * Consumers derive freshness from this against their own clock (`isCodexSnapshotAged` /
     * `codexUsageFootnote` in shared/format-utils) and dim the gauge; they must NOT be given a
     * producer- computed boolean, which would itself freeze between pushes. Distinct from the
     * per-window `stale` flag, which means the window has ENDED.
     */
    val capturedAt: String? = null,

    /**
     * Credit balance for credit-based plans (present when windows are null).
     */
    val credits: CodexCredits? = null,

    /**
     * Limit identifier reported by Codex (e.g. "premium" for credit-based plans).
     */
    @Json(name = "limitId")
    val limitID: String? = null,

    /**
     * Additional Luna-only pool, separate from the account 5h/7d windows.
     */
    val lunaReserve: CodexLunaReserve? = null,

    /**
     * Plan tier reported alongside the limits (e.g. "plus", "pro").
     */
    val planType: String? = null,

    val primary: CodexRateLimitWindow? = null,
    val secondary: CodexRateLimitWindow? = null
)

/**
 * Credit balance for credit-based plans (present when windows are null).
 *
 * Codex credits balance, the metering Codex reports for credit-based plans (e.g. `limit_id:
 * "premium"`) where the rolling 5h/7d windows are null. Mirrors the rollout's
 * `rate_limits.credits` block.
 */
data class CodexCredits (
    /**
     * Remaining balance — Codex reports this as a string (e.g. "0").
     */
    val balance: String? = null,

    /**
     * Whether the plan has any credit allowance configured.
     */
    val hasCredits: Boolean,

    /**
     * Unlimited credits (no balance ceiling).
     */
    val unlimited: Boolean
)

/**
 * Additional Luna-only pool, separate from the account 5h/7d windows.
 *
 * Luna-only reserve window returned as an additional Codex rate-limit pool.
 */
data class CodexLunaReserve (
    /**
     * Whether the reserve is currently usable.
     */
    val available: Boolean? = null,

    /**
     * When the regular advanced-model allowance becomes available again.
     */
    val regularResetsAt: String? = null,

    /**
     * The reserve's own reset, when supplied.
     */
    val resetsAt: String? = null,

    /**
     * Percent of the reserve already consumed (0–100).
     */
    val usedPercent: Double
)

/**
 * One Codex (ChatGPT) rate-limit window, mirroring the Claude 5h/7d shape. Sourced from the
 * user's own local Codex session rollout files — Codex CLI writes these snapshots itself,
 * so this is local-file data, not an API call.
 */
data class CodexRateLimitWindow (
    /**
     * ISO-8601 reset instant (converted from the rollout's unix `resets_at`).
     */
    val resetsAt: String? = null,

    /**
     * True when this window's snapshot has expired (its `resets_at` slid into the past with no
     * fresher Codex activity). The passive rollout read is frozen, so the percent is
     * last-known-only — renderers should dim the gauge and show a "stale" marker instead of a
     * misleading "now" countdown. Set centrally in `buildUsageEvent`; `resetsAt` is cleared at
     * the same time so no formatter prints "now".
     *
     * This is the HARD signal — slot-based consumers (Pixoo renderers, ESP32 firmware) drop the
     * gauge entirely on it. A merely OLD snapshot of a still- live window must therefore never
     * set it; that rides `capturedAt` instead.
     */
    val stale: Boolean? = null,

    val usedPercent: Double,

    /**
     * Rolling window length in minutes (primary ≈ 300 = 5h, secondary ≈ 10080 = 7d).
     */
    val windowMinutes: Double
)

enum class VoiceDeliveryStatus(val value: String) {
    Delivered("delivered"),
    Held("held"),
    Refused("refused"),
    Denied("denied"),
    Expired("expired"),
    Dropped("dropped"),
    Submitted("submitted"),
    Unavailable("unavailable");

    companion object {
        public fun fromValue(value: String): VoiceDeliveryStatus = when (value) {
            "delivered"   -> Delivered
            "held"        -> Held
            "refused"     -> Refused
            "denied"      -> Denied
            "expired"     -> Expired
            "dropped"     -> Dropped
            "submitted"   -> Submitted
            "unavailable" -> Unavailable
            else          -> throw IllegalArgumentException()
        }
    }
}

/**
 * How to dim on sleep. Absent ⇒ legacy full-off.
 *
 * Per-broadcast instruction telling downstream devices HOW to dim when the host display
 * sleeps. Resolved by the daemon from the `displaySleepDim` settings.json key and embedded
 * in every `display_state` event so that Pixoo / D200H / ESP32 dumb-apply a single
 * consistent snapshot. Absent ⇒ legacy behavior (full-off when displayOn=false).
 */
data class DisplayDimInstruction (
    /**
     * Master toggle. false ⇒ leave devices at their normal brightness.
     */
    val enabled: Boolean,

    /**
     * Minimum-brightness percent (1-100). Ignored when mode='off'.
     *
     * This is the requested level, not a promise. Consumers clamp it up to their own hardware
     * floor (Pixoo 1, iDotMatrix 5, Timebox 0 because brightness is baked into the frame), so
     * the same `level` legitimately renders differently across panels. Do not "fix" that
     * divergence by forcing a shared floor — it would push devices below what their firmware
     * accepts.
     */
    val level: Double,

    /**
     * 'off' ⇒ the panel must read as dark; 'min' ⇒ dim to `level` but stay readable.
     *
     * Consumers must branch on this rather than inferring intent from the resulting brightness
     * number: a device whose hardware floor is 5 cannot distinguish "off" from "min at level 5"
     * by value alone. Where a floor makes brightness unable to express dark — the iDotMatrix
     * firmware accepts 5-100, and there is no screen-off command — 'off' means pushing black
     * pixels, not the lowest brightness.
     */
    val mode: Mode
)

/**
 * 'off' ⇒ the panel must read as dark; 'min' ⇒ dim to `level` but stay readable.
 *
 * Consumers must branch on this rather than inferring intent from the resulting brightness
 * number: a device whose hardware floor is 5 cannot distinguish "off" from "min at level 5"
 * by value alone. Where a floor makes brightness unable to express dark — the iDotMatrix
 * firmware accepts 5-100, and there is no screen-off command — 'off' means pushing black
 * pixels, not the lowest brightness.
 */
enum class Mode(val value: String) {
    Off("off"),
    Min("min");

    companion object {
        public fun fromValue(value: String): Mode = when (value) {
            "off" -> Off
            "min" -> Min
            else  -> throw IllegalArgumentException()
        }
    }
}

/**
 * Separate integration presence; never a coding session or authority to execute.
 */
data class DotDeckSnapshot (
    val appearance: DotAppearance? = null,

    /**
     * Active scoped MCP grant, not proof of Dot identity or global activity. Absent means
     * unknown.
     */
    val authorized: Boolean? = null,

    val code: Double? = null,
    val configured: Boolean,
    val expiresAt: Double? = null,
    val hosting: Boolean,
    val relation: DotSurfaceRelation? = null,
    val reportedAt: Double? = null,
    val reportState: String? = null,

    @Json(name = "validForMs")
    val validForMS: Double? = null
)

data class DotAppearance (
    val id: String,

    /**
     * Canonical static PNG, authored by the importing host; optional on compact transport.
     */
    val png: String? = null,

    /**
     * Exactly 16×16 row-major, straight-alpha RGBA8, base64 encoded.
     */
    val rgba: String,

    val version: Double
)

data class DotSurfaceRelation (
    val direction: String,
    val evidence: DotSurfaceRelationEvidence,
    val kind: String,
    val receivedAt: Double,
    val stage: String,
    val target: String? = null
)

enum class DotSurfaceRelationEvidence(val value: String) {
    DotReport("dot_report");

    companion object {
        public fun fromValue(value: String): DotSurfaceRelationEvidence = when (value) {
            "dot_report" -> DotReport
            else         -> throw IllegalArgumentException()
        }
    }
}

data class EncoderSlotState (
    val accentColor: String? = null,
    val counter: String? = null,
    val detail: String? = null,
    val encoderType: EncoderType? = null,
    val header: String? = null,
    val icon: String? = null,
    val progress: Double? = null,

    @Json(name = "recordingMs")
    val recordingMS: Double? = null,

    val slot: Double,
    val transcription: String? = null,
    val value: String? = null,
    val voiceState: VoiceState? = null,
    val actionType: String? = null,
    val settings: Map<String, Any?>? = null
)

enum class EncoderType(val value: String) {
    Utility("utility"),
    Action("action"),
    Usage("usage"),
    Voice("voice");

    companion object {
        public fun fromValue(value: String): EncoderType = when (value) {
            "utility" -> Utility
            "action"  -> Action
            "usage"   -> Usage
            "voice"   -> Voice
            else      -> throw IllegalArgumentException()
        }
    }
}

enum class VoiceState(val value: String) {
    Idle("idle"),
    Recording("recording"),
    Transcribing("transcribing"),
    Error("error"),
    Review("review");

    companion object {
        public fun fromValue(value: String): VoiceState = when (value) {
            "idle"         -> Idle
            "recording"    -> Recording
            "transcribing" -> Transcribing
            "error"        -> Error
            "review"       -> Review
            else           -> throw IllegalArgumentException()
        }
    }
}

data class TimelineEntry (
    val agentType: String? = null,

    @Json(name = "approvalId")
    val approvalID: String? = null,

    val automated: Boolean? = null,

    /**
     * Only on task_end. Why the task closed.
     */
    val boundarySignal: String? = null,

    val detail: String? = null,
    val endedAt: Double? = null,
    val projectName: String? = null,
    val raw: String,
    val repeatCount: Double? = null,

    @Json(name = "runId")
    val runID: String? = null,

    @Json(name = "sessionId")
    val sessionID: String? = null,

    val startedAt: Double? = null,

    /**
     * Approval lifecycle. `'abandoned'` is a NON-decision and is deliberately not folded into
     * `'denied'`: an approval that went away because its run was cancelled, its turn ended, the
     * Gateway link dropped, or it expired was never refused by anyone. Both closures used to
     * write `'denied'`, so a row reading "the user said no" was byte-identical to "nobody was
     * ever asked" — and the measured traffic is overwhelmingly the second (7 of 8 OpenClaw
     * approvals on 2026-08-23 closed as `run cancelled`, waits of 75s–402s, while the deck was
     * showing a question nobody could read). The reason itself rides `raw` ("Not approved · run
     * cancelled"); this field is what a renderer branches on.
     */
    val status: EntryStatus? = null,

    /**
     * Child-agent identity for subagent rows — the dispatch burst id on the `tool_exec` row,
     * the child's own id on its `tool_resolved` row.
     *
     * It exists because these rows are *structural*, not content: a fan-out of eight children
     * of the same `agent_type` produces eight byte-identical raw strings in the same instant,
     * and the 8-second exact-dedup below then keeps one and drops seven. Parallelism was
     * therefore unrepresentable — measured on a real workflow session, 66 children with a peak
     * of 8 concurrent left zero start rows in the buffer. Keying off an id (as task rows
     * already do) is what lets identical-looking siblings coexist.
     */
    @Json(name = "subagentId")
    val subagentID: String? = null,

    /**
     * How the row's `raw` summary was produced. Lets clients decide whether the detail pane is
     * worth showing — when `'none'`, detail is just the unfiltered response that the heuristic
     * couldn't summarize, and showing it duplicates content rather than adding value.   -
     * `'llm'`     : LLM-summarized (clean, short, distinct from detail)   - `'heuristic'`:
     * topic-hint extracted from response or prompt   - `'none'`    : last-resort fallback
     * (literal "Completed", bare tool name, etc.)   - `'progress'`: non-terminal assistant
     * status update (work still running)
     */
    val summaryKind: SummaryKind? = null,

    val taskCategory: String? = null,

    /**
     * APME task id. Set on task_start/task_end and on every turn entry inside the task scope.
     */
    @Json(name = "taskId")
    val taskID: String? = null,

    val taskOutcome: String? = null,

    /**
     * Per-task evaluation result, attached when the task_judge resolves (always AFTER the
     * initial task_end emit — clients upsert the existing row by (type='task_end', taskId) and
     * merge these four fields).
     *
     * - `taskScore`   : 0..1 composite (matches `tasks.composite_score`)   - `taskOutcome` :
     * terminal outcome string from `bridge/src/apme/outcome.ts`     (`'committed' | 'abandoned'
     * | 'iterated' | 'ab_winner' | 'ab_loser'     | 'interrupted' | 'exploratory' |
     * 'pending'`). UIs collapse into     three visual classes — success / fail / partial /
     * pending — and pick     the badge color via design-system status tokens.   -
     * `taskCategory`: task_rollup category ('general' | 'conversation' | …)   - `taskSummary` :
     * one-line judge summary
     */
    val taskScore: Double? = null,

    val taskSummary: String? = null,

    /**
     * True for bounded per-tool rows produced from Claude Code hooks.
     */
    val toolEvent: Boolean? = null,

    /**
     * Claude hook tool invocation identity (distinct from an approval id).
     */
    @Json(name = "toolUseId")
    val toolUseID: String? = null,

    val ts: Double,
    val type: TimelineEntryType
)

/**
 * Approval lifecycle. `'abandoned'` is a NON-decision and is deliberately not folded into
 * `'denied'`: an approval that went away because its run was cancelled, its turn ended, the
 * Gateway link dropped, or it expired was never refused by anyone. Both closures used to
 * write `'denied'`, so a row reading "the user said no" was byte-identical to "nobody was
 * ever asked" — and the measured traffic is overwhelmingly the second (7 of 8 OpenClaw
 * approvals on 2026-08-23 closed as `run cancelled`, waits of 75s–402s, while the deck was
 * showing a question nobody could read). The reason itself rides `raw` ("Not approved · run
 * cancelled"); this field is what a renderer branches on.
 */
enum class EntryStatus(val value: String) {
    Pending("pending"),
    Approved("approved"),
    Denied("denied"),
    Abandoned("abandoned");

    companion object {
        public fun fromValue(value: String): EntryStatus = when (value) {
            "pending"   -> Pending
            "approved"  -> Approved
            "denied"    -> Denied
            "abandoned" -> Abandoned
            else        -> throw IllegalArgumentException()
        }
    }
}

/**
 * How the row's `raw` summary was produced. Lets clients decide whether the detail pane is
 * worth showing — when `'none'`, detail is just the unfiltered response that the heuristic
 * couldn't summarize, and showing it duplicates content rather than adding value.   -
 * `'llm'`     : LLM-summarized (clean, short, distinct from detail)   - `'heuristic'`:
 * topic-hint extracted from response or prompt   - `'none'`    : last-resort fallback
 * (literal "Completed", bare tool name, etc.)   - `'progress'`: non-terminal assistant
 * status update (work still running)
 */
enum class SummaryKind(val value: String) {
    Llm("llm"),
    Heuristic("heuristic"),
    None("none"),
    Progress("progress");

    companion object {
        public fun fromValue(value: String): SummaryKind = when (value) {
            "llm"       -> Llm
            "heuristic" -> Heuristic
            "none"      -> None
            "progress"  -> Progress
            else        -> throw IllegalArgumentException()
        }
    }
}

/**
 * Shared timeline types and log parser for OpenClaw mode. Used by both bridge
 * (BridgeLogStream) and plugin (LogStream).
 */
enum class TimelineEntryType(val value: String) {
    ToolRequest("tool_request"),
    ToolResolved("tool_resolved"),
    ChatStart("chat_start"),
    ChatEnd("chat_end"),
    ChatResponse("chat_response"),
    Error("error"),
    Scheduled("scheduled"),
    UserAction("user_action"),
    ModelCall("model_call"),
    ModelResponse("model_response"),
    MemoryRecall("memory_recall"),
    ToolExec("tool_exec"),
    EvalResult("eval_result"),
    TaskStart("task_start"),
    TaskEnd("task_end"),
    TaskMilestone("task_milestone");

    companion object {
        public fun fromValue(value: String): TimelineEntryType = when (value) {
            "tool_request"   -> ToolRequest
            "tool_resolved"  -> ToolResolved
            "chat_start"     -> ChatStart
            "chat_end"       -> ChatEnd
            "chat_response"  -> ChatResponse
            "error"          -> Error
            "scheduled"      -> Scheduled
            "user_action"    -> UserAction
            "model_call"     -> ModelCall
            "model_response" -> ModelResponse
            "memory_recall"  -> MemoryRecall
            "tool_exec"      -> ToolExec
            "eval_result"    -> EvalResult
            "task_start"     -> TaskStart
            "task_end"       -> TaskEnd
            "task_milestone" -> TaskMilestone
            else             -> throw IllegalArgumentException()
        }
    }
}

data class ExternalTaskSnapshot (
    val items: List<ExternalTask>,
    val version: Double
)

/**
 * Private, bounded observations. No titles, provider IDs, prompts, destinations or
 * authority to answer. The pair (id, revision) binds a key to one observation. Consumers
 * replace the entire snapshot on each sessions_list, including omission.
 */
data class ExternalTask (
    /**
     * May open the extension's local command editor. Carries no send authority.
     */
    val canCompose: Boolean? = null,

    val canFocus: Boolean,
    val id: String,
    val provider: ItemProvider,

    /**
     * Milliseconds since the Unix epoch, increasing per id.
     */
    val revision: Double,

    val state: ItemState
)

enum class ItemProvider(val value: String) {
    Gemini("gemini"),
    ClaudeDuet("claude-duet"),
    CopilotCLI("copilot-cli");

    companion object {
        public fun fromValue(value: String): ItemProvider = when (value) {
            "gemini"      -> Gemini
            "claude-duet" -> ClaudeDuet
            "copilot-cli" -> CopilotCLI
            else          -> throw IllegalArgumentException()
        }
    }
}

enum class ItemState(val value: String) {
    Watching("watching"),
    Working("working"),
    InputRequested("input_requested"),
    Ended("ended"),
    Failed("failed"),
    Unknown("unknown");

    companion object {
        public fun fromValue(value: String): ItemState = when (value) {
            "watching"        -> Watching
            "working"         -> Working
            "input_requested" -> InputRequested
            "ended"           -> Ended
            "failed"          -> Failed
            "unknown"         -> Unknown
            else              -> throw IllegalArgumentException()
        }
    }
}

/**
 * OpenClaw Gateway auth/pairing state
 */
enum class GatewayAuthStatus(val value: String) {
    GatewayNotFound("gateway_not_found"),
    GatewayReachable("gateway_reachable"),
    GatewayTokenMissing("gateway_token_missing"),
    PairingRequired("pairing_required"),
    ApprovalPending("approval_pending"),
    Connected("connected"),
    AuthFailed("auth_failed"),
    TokenMismatch("token_mismatch"),
    DeviceAuthInvalid("device_auth_invalid"),
    UnsupportedProtocol("unsupported_protocol");

    companion object {
        public fun fromValue(value: String): GatewayAuthStatus = when (value) {
            "gateway_not_found"     -> GatewayNotFound
            "gateway_reachable"     -> GatewayReachable
            "gateway_token_missing" -> GatewayTokenMissing
            "pairing_required"      -> PairingRequired
            "approval_pending"      -> ApprovalPending
            "connected"             -> Connected
            "auth_failed"           -> AuthFailed
            "token_mismatch"        -> TokenMismatch
            "device_auth_invalid"   -> DeviceAuthInvalid
            "unsupported_protocol"  -> UnsupportedProtocol
            else                    -> throw IllegalArgumentException()
        }
    }
}

enum class Layout(val value: String) {
    Auto("auto"),
    Portrait("portrait"),
    Landscape("landscape");

    companion object {
        public fun fromValue(value: String): Layout = when (value) {
            "auto"      -> Auto
            "portrait"  -> Portrait
            "landscape" -> Landscape
            else        -> throw IllegalArgumentException()
        }
    }
}

/**
 * A completed residency observation. Unknown is explicit; [] with known=true means none.
 *
 * Optional additive metadata; old producers cannot prove non-residency.
 */
data class ModelResidency (
    val known: Boolean,
    val models: List<String>
)

data class ModelCatalogEntry (
    val available: Boolean,
    val key: String,
    val name: String,
    val role: String
)

/**
 * Ollama process status + running models
 */
data class OllamaStatus (
    val available: Boolean,
    val installedModelsKnown: Boolean? = null,
    val models: List<OllamaModel>,

    /**
     * Optional additive metadata; old producers cannot prove non-residency.
     */
    val residency: ModelResidency? = null
)

data class OllamaModel (
    val name: String,
    val size: Double,

    @Json(name = "sizeVram")
    val sizeVRAM: Double
)

data class PromptOption (
    val index: Double,
    val kind: OptionKind? = null,
    val label: String,
    val recommended: Boolean? = null,
    val selected: Boolean? = null,
    val shortcut: String? = null
)

enum class OptionKind(val value: String) {
    Choice("choice"),
    FreeformInput("freeform_input");

    companion object {
        public fun fromValue(value: String): OptionKind = when (value) {
            "choice"         -> Choice
            "freeform_input" -> FreeformInput
            else             -> throw IllegalArgumentException()
        }
    }
}

enum class PermissionMode(val value: String) {
    Default("default"),
    Plan("plan"),
    AcceptEdits("acceptEdits"),
    DontAsk("dontAsk"),
    BypassPermissions("bypassPermissions");

    companion object {
        public fun fromValue(value: String): PermissionMode = when (value) {
            "default"           -> Default
            "plan"              -> Plan
            "acceptEdits"       -> AcceptEdits
            "dontAsk"           -> DontAsk
            "bypassPermissions" -> BypassPermissions
            else                -> throw IllegalArgumentException()
        }
    }
}

enum class PromptType(val value: String) {
    YesNo("yes_no"),
    YesNoAlways("yes_no_always"),
    MultiSelect("multi_select"),
    DiffReview("diff_review");

    companion object {
        public fun fromValue(value: String): PromptType = when (value) {
            "yes_no"        -> YesNo
            "yes_no_always" -> YesNoAlways
            "multi_select"  -> MultiSelect
            "diff_review"   -> DiffReview
            else            -> throw IllegalArgumentException()
        }
    }
}

/**
 * Last review verdict (with reviewFindings) — devices render "risk: low · 2" on the REVIEW
 * tile.
 */
enum class Risk(val value: String) {
    Low("low"),
    Medium("medium"),
    High("high");

    companion object {
        public fun fromValue(value: String): Risk = when (value) {
            "low"    -> Low
            "medium" -> Medium
            "high"   -> High
            else     -> throw IllegalArgumentException()
        }
    }
}

/**
 * A run that has finished evaluation.
 */
data class ApmeRunSummary (
    val agentType: AgentType,
    val compositeScore: Double? = null,
    val costUsd: Double? = null,
    val endedAt: Double? = null,
    val evals: List<ApmeEvalRow>,
    val exitCode: Double? = null,
    val inputTokens: Double? = null,

    @Json(name = "modelId")
    val modelID: String? = null,

    val outcome: Outcome? = null,
    val outputTokens: Double? = null,
    val overallScore: Double? = null,
    val projectName: String? = null,

    @Json(name = "runId")
    val runID: String,

    @Json(name = "sessionId")
    val sessionID: String,

    val startedAt: Double,
    val taskCategory: String? = null,
    val taskPrompt: String? = null
)

/**
 * A single evaluation score on a completed run.
 */
data class ApmeEvalRow (
    val createdAt: Double,
    val judgeModel: String? = null,
    val layer: Layer,
    val metric: String,
    val rubricVer: Double? = null,
    val score: Double
)

enum class Layer(val value: String) {
    Deterministic("deterministic"),
    LlmJudge("llm_judge"),
    Vibe("vibe"),
    TurnJudge("turn_judge"),
    TaskJudge("task_judge"),
    Trajectory("trajectory"),
    ManualReview("manual_review");

    companion object {
        public fun fromValue(value: String): Layer = when (value) {
            "deterministic" -> Deterministic
            "llm_judge"     -> LlmJudge
            "vibe"          -> Vibe
            "turn_judge"    -> TurnJudge
            "task_judge"    -> TaskJudge
            "trajectory"    -> Trajectory
            "manual_review" -> ManualReview
            else            -> throw IllegalArgumentException()
        }
    }
}

enum class Outcome(val value: String) {
    Committed("committed"),
    Abandoned("abandoned"),
    Iterated("iterated"),
    AbWinner("ab_winner"),
    AbLoser("ab_loser"),
    Interrupted("interrupted"),
    Exploratory("exploratory"),
    Pending("pending");

    companion object {
        public fun fromValue(value: String): Outcome = when (value) {
            "committed"   -> Committed
            "abandoned"   -> Abandoned
            "iterated"    -> Iterated
            "ab_winner"   -> AbWinner
            "ab_loser"    -> AbLoser
            "interrupted" -> Interrupted
            "exploratory" -> Exploratory
            "pending"     -> Pending
            else          -> throw IllegalArgumentException()
        }
    }
}

/**
 * A per-model scoped usage limit (e.g. the Claude weekly cap for a specific model like
 * "Fable"). These come from the usage API's `limits[]` array and are distinct from the
 * account-wide 5h/7d windows: a scoped model can be the ACTIVE binding constraint (`active:
 * true`) while the 5h/7d numbers still read low.
 */
data class ScopedUsageLimit (
    /**
     * True when this limit is the currently active/binding constraint.
     */
    val active: Boolean? = null,

    /**
     * Raw API kind, e.g. "weekly_scoped". Forwarded for display grouping.
     */
    val kind: String? = null,

    /**
     * Human label — the scoped model display name (e.g. "Fable"), else the kind.
     */
    val label: String,

    /**
     * Percent of this limit already CONSUMED (0–100).
     */
    val percent: Double,

    /**
     * ISO-8601 reset instant for this limit's window.
     */
    val resetsAt: String? = null,

    /**
     * API severity: "normal" | "warning" | "critical" (forwarded as-is).
     */
    val severity: String? = null
)

data class ApmeModelScorecard (
    val agentType: AgentType,
    val avgOverall: Double? = null,
    val avgTestsPass: Double? = null,
    val costKnown: Boolean,
    val costPerQuality: Double? = null,

    @Json(name = "modelId")
    val modelID: String,

    /**
     * Normalized endpoint provider, explicit null when unattributed.
     */
    val provider: String? = null,

    val runs: Double,
    val totalCost: Double? = null
)

data class OcSessionStatus (
    val contextTokens: Double? = null,
    val messageCount: Double? = null,
    val model: String? = null,

    @Json(name = "sessionId")
    val sessionID: String? = null,

    val uptime: String? = null
)

data class SessionInfo (
    /**
     * Daemon-synthesized "what is this agent doing right now" one-liner — a shared source so
     * glance surfaces (XTeink X3 rows, TRMNL list) render the same text.
     */
    val activity: String? = null,

    val agentType: AgentType? = null,
    val alive: Boolean,
    val askGroupCount: Double? = null,

    /**
     * A single AskUserQuestion call may carry up to four question groups. The daemon presents
     * them ONE AT A TIME (`question`/`options` above are the active group's projection) and
     * advances as each is answered, so a device never has to flatten unrelated groups into one
     * unsafe index space. These are present only while a multi-group prompt is pending, and let
     * a surface render "Q 2/3". Absent ⇒ a single-question prompt.
     */
    val askGroupIndex: Double? = null,

    /**
     * Background work that is still there but no longer counted as active: a long-running
     * process (dev server, monitor, idle teammate) past
     * `BACKGROUND_WORK_POLICY.standbyAfterMs`. Same emission rule as `backgroundTaskCount`; an
     * idle row with standby work stays idle.
     */
    val backgroundStandbyCount: Double? = null,

    /**
     * Active background work (shared/src/background-work.ts), separate from the child-agent
     * census. Explicit zero clears prior work; absent means the producer has no snapshot.
     */
    val backgroundTaskCount: Double? = null,

    val contextPercent: Double? = null,

    /**
     * Producer-verified compact-display delivery; false also covers truncated context.
     */
    val controllerAnswerable: Boolean? = null,

    /**
     * User input/interrupt delivery exists for this compact session row.
     */
    val controllerInput: Boolean? = null,

    val controlMode: ControlMode? = null,

    /**
     * Cross-session coordination census — see CoordinationSummary. Same emission rule as
     * `subagents`: present with zeros once observed, absent only when this session has never
     * had a relation.
     */
    val coordination: CoordinationSummary? = null,

    val currentTask: String? = null,
    val currentTool: String? = null,
    val cwd: String? = null,

    /**
     * Optional presentation hint; never identity, folding or command routing. Absent retains
     * the prior hint; explicit empty clears. Decks use it only for same-project/agent
     * collisions, preserving a short ID tag. Serial compact projections may supply a complete
     * device label instead (not a source hint).
     */
    val displayName: String? = null,

    /**
     * The agent's own reasoning-effort word, verbatim (Claude `effort.level`, Codex
     * `turn_context.effort`). An open set: each agent and model has its own levels, so surfaces
     * render it as-is and never assume which one is the default. Absent means the agent has not
     * reported one.
     */
    val effortLevel: String? = null,

    @Json(name = "elapsedSec")
    val elapsedSEC: Double? = null,

    @Json(name = "foldedSessionIds")
    val foldedSessionIDS: List<String>? = null,

    val goal: String? = null,
    val groupSize: Double? = null,
    val id: String,

    /**
     * Observed sessions: a device press on this session's `options` will reach the agent, so a
     * deck may render them pressable instead of inert. True for either delivery rung — the
     * daemon can type into the session's terminal/app host (`observed-inject.ts`, CLI daemon
     * only), OR it is holding this session's AskUserQuestion PreToolUse open and will answer it
     * with the device's choice (the ask-gate, available to both daemons including the sandboxed
     * App Store one). Absent/false means neither: the prompt is display-only and the user must
     * answer in their terminal. Emitted explicitly in BOTH polarities: a flag only ever sent
     * when true latches one-way under retain-on-absent merging.
     *
     * Note the ask-gate deliberately does NOT surface a `requestId` — that field makes devices
     * render a binary Allow/Deny, which would collapse a 4-option question into a permission
     * decision. Answers ride `select_option`.
     */
    val liveAnswerable: Boolean? = null,

    val modelName: String? = null,
    val options: List<PromptOption>? = null,

    /**
     * The agent's own permission-mode word, verbatim — Claude `permission_mode` (default /
     * acceptEdits / plan / auto / …), Codex `plan` or its `sandbox_policy.type`. Open set,
     * rendered as-is; absent = not reported.
     */
    val permissionMode: String? = null,

    val pid: Double? = null,
    val port: Double,
    val projectName: String,

    /**
     * Opaque, per actionable question or approval. Presence opts this row into prompt_decision.
     */
    @Json(name = "promptInstanceId")
    val promptInstanceID: String? = null,

    val promptType: PromptType? = null,
    val question: String? = null,

    /**
     * Supporting lines under `question` — the cwd it runs in, the policy warning that says WHY
     * approval is required, the originating session key. Newline separated, ordered
     * most-decisive-first, and additive: a surface with no room ignores it.
     *
     * It exists because `question` alone is not a decision. An OpenClaw exec approval arrives
     * with the reason attached ("strict inline-eval mode requires reviewer or explicit approval
     * for sed inline program") and the daemon dropped it at the session-row boundary — so every
     * deck asked the user to approve a benign-looking `sed -n` with no statement of what was
     * being asked or why, and 7 of 8 real approvals on 2026-08-23 timed out unanswered. The
     * text was never missing; it just had no field to ride in.
     */
    val questionDetail: String? = null,

    /**
     * Plain-language headline for a command approval ("Run inline Python code in BabelForge?").
     * Display only: `question` stays the echo a press must carry, because two different
     * commands can share one summary.
     */
    val questionSummary: String? = null,

    /**
     * Observed sessions: deck prompts queued for delivery at the current turn's end (Stop-hook
     * directive queue).
     */
    val queuedDirectives: Double? = null,

    @Json(name = "requestId")
    val requestID: String? = null,

    val reviewFindings: Double? = null,

    /**
     * Last review verdict (with reviewFindings) — devices render "risk: low · 2" on the REVIEW
     * tile.
     */
    val reviewRisk: Risk? = null,

    /**
     * On-demand review lifecycle for the REVIEW badge tile ('running' while the judge works).
     */
    val reviewStatus: ReviewStatus? = null,

    val startedAt: String? = null,
    val state: String? = null,

    /**
     * Observed sessions: a device requested a soft STOP (deny at the next tool call) — render
     * "stopping…" instead of an active STOP.
     */
    val stopRequested: Boolean? = null,

    /**
     * Live child-agent census — see SubagentSummary.
     *
     * Emitted for every session that has EVER had a child, including once they all finish
     * (`active: 0`). Absent means "no child was ever seen here", not "zero right now": clients
     * merge retain-on-absent, so dropping the field when the last child exits would pin `8
     * running` on the row forever — the same one-way latch that `usageStale` hit twice.
     */
    val subagents: SubagentSummary? = null,

    val totalTokens: Double? = null,

    /**
     * Planned dictation route for a hook-observed Claude session.
     */
    val voiceInputRoute: VoiceInputRoute? = null,

    /**
     * CI is a separate axis from agent state. Explicit null clears a prior wait.
     */
    val waitingOn: CiWaitStatus? = null,

    val weight: Double? = null
)

enum class ControlMode(val value: String) {
    Managed("managed"),
    Observed("observed");

    companion object {
        public fun fromValue(value: String): ControlMode = when (value) {
            "managed"  -> Managed
            "observed" -> Observed
            else       -> throw IllegalArgumentException()
        }
    }
}

/**
 * Cross-session coordination census — see CoordinationSummary. Same emission rule as
 * `subagents`: present with zeros once observed, absent only when this session has never
 * had a relation.
 *
 * Live cross-session coordination census for one session — the second axis beside
 * `subagents`, for work divided WITHOUT a SubagentStart: `claude -p` workers spawned from a
 * background Bash, peer sessions messaged over SendMessage, and background processes the
 * session is waiting on. Measured 2026-09-06: a parent whose turn had closed read `idle` on
 * every surface while six spawned workers ran and a 22-minute background job it would be
 * re-invoked by was still going. Observed only — never inferred from shared project
 * membership. Emitted with explicit zeros once a session has ever had a relation
 * (retain-on-absent clients would otherwise latch the last count).
 */
data class CoordinationSummary (
    /**
     * Background processes started by this session still running (argv names its scratchpad).
     */
    val backgroundJobs: Double,

    /**
     * Name of the most recent peer messaged with, if the evidence carried one.
     */
    val lastPeerName: String? = null,

    /**
     * Epoch ms of the most recent relation observation.
     */
    val lastRelationAt: Double? = null,

    /**
     * Cross-session messages received / sent in this session.
     */
    val messagesIn: Double,

    val messagesOut: Double,

    /**
     * Peer sessions spawned by this session whose process is still alive.
     */
    val spawnedActive: Double,

    /**
     * Peer sessions spawned by this session that have ended.
     */
    val spawnedCompleted: Double
)

/**
 * On-demand review lifecycle for the REVIEW badge tile ('running' while the judge works).
 */
enum class ReviewStatus(val value: String) {
    Running("running"),
    Done("done"),
    Error("error");

    companion object {
        public fun fromValue(value: String): ReviewStatus = when (value) {
            "running" -> Running
            "done"    -> Done
            "error"   -> Error
            else      -> throw IllegalArgumentException()
        }
    }
}

/**
 * Live child-agent census — see SubagentSummary.
 *
 * Emitted for every session that has EVER had a child, including once they all finish
 * (`active: 0`). Absent means "no child was ever seen here", not "zero right now": clients
 * merge retain-on-absent, so dropping the field when the last child exits would pin `8
 * running` on the row forever — the same one-way latch that `usageStale` hit twice.
 *
 * Live child-agent census for one session.
 *
 * A parent's `state` describes its OWN turn: when Claude Code dispatches eight subagents
 * and its turn then closes, the parent is genuinely `idle` while the children keep working.
 * That is a second axis, not a correction to the first, and without it the deck says "idle"
 * for half an hour of real work.
 *
 * The daemon's `SubagentTimelineTracker` is the source — it counts the
 * `SubagentStart`/`SubagentStop` hook pairs directly. It is deliberately NOT derived from
 * timeline rows: those are dropped by dedup and shed first by eviction, so a
 * timeline-derived count reads zero in exactly the fan-out case it exists to describe.
 *
 * Children never become `SessionInfo` entries of their own. They are not separately
 * steerable, they would flood a deck sized for sessions, and a device pressing one has
 * nothing to press it with.
 */
data class SubagentSummary (
    /**
     * Children currently running (started, no stop seen).
     */
    val active: Double,

    /**
     * Children finished in this wave (reset with `peak` when `active` hits 0).
     */
    val completed: Double,

    /**
     * Epoch ms of the most recent child stop, if any.
     */
    val lastCompletedAt: Double? = null,

    /**
     * Highest concurrent `active` since the last time it reached zero — the width of the
     * current fan-out, which `active` alone loses as children drain one by one.
     */
    val peak: Double
)

/**
 * Planned dictation route for a hook-observed Claude session.
 */
enum class VoiceInputRoute(val value: String) {
    PeerFirst("peer-first"),
    Terminal("terminal"),
    TurnEnd("turn-end");

    companion object {
        public fun fromValue(value: String): VoiceInputRoute = when (value) {
            "peer-first" -> PeerFirst
            "terminal"   -> Terminal
            "turn-end"   -> TurnEnd
            else         -> throw IllegalArgumentException()
        }
    }
}

data class CiWaitStatus (
    val agentWaiting: Boolean,
    val checks: Checks? = null,
    val evidence: CiWaitStatusEvidence,
    val kind: CiWaitStatusKind,
    val openedAt: Double,
    val phase: CiWaitStatusPhase,
    val pr: Double? = null,
    val provider: CiWaitStatusProvider,
    val ref: String? = null,
    val repo: String? = null,

    @Json(name = "runId")
    val runID: Double? = null,

    @Json(name = "runUrl")
    val runURL: String? = null
)

data class Checks (
    val failed: Double,
    val passed: Double,
    val pending: Double,
    val total: Double
)

enum class CiWaitStatusEvidence(val value: String) {
    ToolInput("tool_input"),
    Github("github");

    companion object {
        public fun fromValue(value: String): CiWaitStatusEvidence = when (value) {
            "tool_input" -> ToolInput
            "github"     -> Github
            else         -> throw IllegalArgumentException()
        }
    }
}

enum class CiWaitStatusKind(val value: String) {
    Ci("ci");

    companion object {
        public fun fromValue(value: String): CiWaitStatusKind = when (value) {
            "ci" -> Ci
            else -> throw IllegalArgumentException()
        }
    }
}

enum class CiWaitStatusPhase(val value: String) {
    Unknown("unknown"),
    Queued("queued"),
    Running("running"),
    Passed("passed"),
    Failed("failed");

    companion object {
        public fun fromValue(value: String): CiWaitStatusPhase = when (value) {
            "unknown" -> Unknown
            "queued"  -> Queued
            "running" -> Running
            "passed"  -> Passed
            "failed"  -> Failed
            else      -> throw IllegalArgumentException()
        }
    }
}

enum class CiWaitStatusProvider(val value: String) {
    GithubActions("github-actions");

    companion object {
        public fun fromValue(value: String): CiWaitStatusProvider = when (value) {
            "github-actions" -> GithubActions
            else             -> throw IllegalArgumentException()
        }
    }
}

/**
 * A session setting the deck can switch, as the agent itself describes it (#463). Every
 * value comes from the agent at request time — the deck never invents a level, a list or a
 * default, so an agent update cannot drift away from it.
 */
data class SessionSetting (
    /**
     * The value in effect now (an override or the inherited one).
     */
    val current: String? = null,

    /**
     * The agent's own default for this session/model; absent when it gives none.
     */
    val default: String? = null,

    val key: Key,
    val options: List<SessionSettingOption>,

    /**
     * True when `current` is an explicit session override (clearing returns to `default`).
     */
    val overridden: Boolean? = null
)

enum class Key(val value: String) {
    Model("model"),
    Effort("effort");

    companion object {
        public fun fromValue(value: String): Key = when (value) {
            "model"  -> Model
            "effort" -> Effort
            else     -> throw IllegalArgumentException()
        }
    }
}

/**
 * One value an agent offers for a session setting, in the agent's own words.
 */
data class SessionSettingOption (
    /**
     * The id the agent accepts back (OpenClaw thinking id, `provider/model`).
     */
    val id: String,

    /**
     * The agent's own display label when it gives one; render `id` otherwise.
     */
    val label: String? = null
)

/**
 * Voice assistant pipeline state (wake word → STT → LLM → TTS)
 */
enum class BridgeEventState(val value: String) {
    Disconnected("disconnected"),
    Idle("idle"),
    Processing("processing"),
    AwaitingPermission("awaiting_permission"),
    AwaitingOption("awaiting_option"),
    AwaitingDiff("awaiting_diff"),
    Recording("recording"),
    Transcribing("transcribing"),
    Error("error"),
    Listening("listening"),
    Speaking("speaking"),
    Disabled("disabled");

    companion object {
        public fun fromValue(value: String): BridgeEventState = when (value) {
            "disconnected"        -> Disconnected
            "idle"                -> Idle
            "processing"          -> Processing
            "awaiting_permission" -> AwaitingPermission
            "awaiting_option"     -> AwaitingOption
            "awaiting_diff"       -> AwaitingDiff
            "recording"           -> Recording
            "transcribing"        -> Transcribing
            "error"               -> Error
            "listening"           -> Listening
            "speaking"            -> Speaking
            "disabled"            -> Disabled
            else                  -> throw IllegalArgumentException()
        }
    }
}

/**
 * Recorded locally or submitted for asynchronous delivery. Neither confirms agent success.
 */
enum class BridgeEventStatus(val value: String) {
    Connected("connected"),
    Reconnecting("reconnecting"),
    Disconnected("disconnected"),
    Running("running"),
    Error("error"),
    Recorded("recorded"),
    Submitted("submitted"),
    Expired("expired"),
    Rejected("rejected");

    companion object {
        public fun fromValue(value: String): BridgeEventStatus = when (value) {
            "connected"    -> Connected
            "reconnecting" -> Reconnecting
            "disconnected" -> Disconnected
            "running"      -> Running
            "error"        -> Error
            "recorded"     -> Recorded
            "submitted"    -> Submitted
            "expired"      -> Expired
            "rejected"     -> Rejected
            else           -> throw IllegalArgumentException()
        }
    }
}

data class SubscriptionInfo (
    val name: String,
    val until: String? = null
)

enum class TokenStatus(val value: String) {
    Valid("valid"),
    Expired("expired"),
    Missing("missing"),
    Unknown("unknown");

    companion object {
        public fun fromValue(value: String): TokenStatus = when (value) {
            "valid"   -> Valid
            "expired" -> Expired
            "missing" -> Missing
            "unknown" -> Unknown
            else      -> throw IllegalArgumentException()
        }
    }
}

enum class Type(val value: String) {
    StateUpdate("state_update"),
    PromptOptions("prompt_options"),
    UsageUpdate("usage_update"),
    Connection("connection"),
    UserPrompt("user_prompt"),
    VoiceState("voice_state"),
    VoiceAssistantState("voice_assistant_state"),
    WakeWordDetected("wake_word_detected"),
    DisplayState("display_state"),
    SessionsList("sessions_list"),
    EncoderState("encoder_state"),
    DeckSlotMap("deck_slot_map"),
    ButtonState("button_state"),
    TimelineEvent("timeline_event"),
    TimelineHistory("timeline_history"),
    ApmeEval("apme_eval"),
    ApmeScorecard("apme_scorecard"),
    ApmeRecommendation("apme_recommendation"),
    ReviewStatus("review_status"),
    ReviewResult("review_result"),
    PromptDecisionResult("prompt_decision_result"),
    SessionSettings("session_settings"),
    SurfaceWelcome("surface_welcome"),
    Esp32OtaBegin("esp32_ota_begin"),
    Esp32OtaChunk("esp32_ota_chunk"),
    Esp32OtaEnd("esp32_ota_end"),
    Esp32OtaAbort("esp32_ota_abort"),
    SetOrientation("set_orientation");

    companion object {
        public fun fromValue(value: String): Type = when (value) {
            "state_update"           -> StateUpdate
            "prompt_options"         -> PromptOptions
            "usage_update"           -> UsageUpdate
            "connection"             -> Connection
            "user_prompt"            -> UserPrompt
            "voice_state"            -> VoiceState
            "voice_assistant_state"  -> VoiceAssistantState
            "wake_word_detected"     -> WakeWordDetected
            "display_state"          -> DisplayState
            "sessions_list"          -> SessionsList
            "encoder_state"          -> EncoderState
            "deck_slot_map"          -> DeckSlotMap
            "button_state"           -> ButtonState
            "timeline_event"         -> TimelineEvent
            "timeline_history"       -> TimelineHistory
            "apme_eval"              -> ApmeEval
            "apme_scorecard"         -> ApmeScorecard
            "apme_recommendation"    -> ApmeRecommendation
            "review_status"          -> ReviewStatus
            "review_result"          -> ReviewResult
            "prompt_decision_result" -> PromptDecisionResult
            "session_settings"       -> SessionSettings
            "surface_welcome"        -> SurfaceWelcome
            "esp32_ota_begin"        -> Esp32OtaBegin
            "esp32_ota_chunk"        -> Esp32OtaChunk
            "esp32_ota_end"          -> Esp32OtaEnd
            "esp32_ota_abort"        -> Esp32OtaAbort
            "set_orientation"        -> SetOrientation
            else                     -> throw IllegalArgumentException()
        }
    }
}

/**
 * Voice assistant pipeline state (wake word → STT → LLM → TTS)
 */
enum class VoiceAssistantState(val value: String) {
    Idle("idle"),
    Listening("listening"),
    Processing("processing"),
    Speaking("speaking"),
    Disabled("disabled");

    companion object {
        public fun fromValue(value: String): VoiceAssistantState = when (value) {
            "idle"       -> Idle
            "listening"  -> Listening
            "processing" -> Processing
            "speaking"   -> Speaking
            "disabled"   -> Disabled
            else         -> throw IllegalArgumentException()
        }
    }
}

/**
 * Z.ai (GLM Coding Plan) usage limits, fetched directly from the provider's monitor
 * endpoint with the account's coding-plan key — an active account query like the Claude
 * OAuth usage read, not a passive local-file snapshot. Same slot grammar as
 * `CodexRateLimits`: `primary` is the 5-hour credits window, `secondary` the long window
 * when the plan reports one (weekly credits on the credit schema, or the monthly MCP tool
 * quota on the standard schema — `limitId` says which quantity the number belongs to, the
 * same "which limit" axis Codex carries).
 */
data class ZaiRateLimits (
    /**
     * Explicit provider credential rejection; false clears a prior failure.
     */
    val authFailed: Boolean? = null,

    /**
     * ISO-8601 instant this reading was fetched. Consumers derive age from it against their own
     * clock — same contract as `CodexRateLimits.capturedAt`: an active poll re-fetches
     * regularly, so an aged stamp means the poll is failing, and the reading dims rather than
     * reading as live.
     */
    val capturedAt: String? = null,

    /**
     * Schema family the windows were read from: "standard" (TOKENS_LIMIT + TIME_LIMIT items) or
     * "credit" (credit-only schema, lite-tier plans).
     */
    @Json(name = "limitId")
    val limitID: String? = null,

    /**
     * Plan tier stamped into every snapshot ("lite" | "pro" | "max").
     */
    val planType: String? = null,

    val primary: ZaiWindow? = null,
    val secondary: ZaiWindow? = null
)

/**
 * A z.ai quota window — the shared window shape plus WHICH QUANTITY it meters:
 * token/credits windows (`tokens`) or the MCP tool-call quota (`mcp`). They are different
 * kinds of usage rendered side by side, and a surface must never present an MCP gauge as
 * token usage (or vice versa); the label follows the quantity ("5h" vs "MCP").
 */
data class ZaiWindow (
    val quantity: Quantity? = null,

    /**
     * ISO-8601 reset instant (converted from the rollout's unix `resets_at`).
     */
    val resetsAt: String? = null,

    /**
     * True when this window's snapshot has expired (its `resets_at` slid into the past with no
     * fresher Codex activity). The passive rollout read is frozen, so the percent is
     * last-known-only — renderers should dim the gauge and show a "stale" marker instead of a
     * misleading "now" countdown. Set centrally in `buildUsageEvent`; `resetsAt` is cleared at
     * the same time so no formatter prints "now".
     *
     * This is the HARD signal — slot-based consumers (Pixoo renderers, ESP32 firmware) drop the
     * gauge entirely on it. A merely OLD snapshot of a still- live window must therefore never
     * set it; that rides `capturedAt` instead.
     */
    val stale: Boolean? = null,

    val usedPercent: Double,

    /**
     * Rolling window length in minutes (primary ≈ 300 = 5h, secondary ≈ 10080 = 7d).
     */
    val windowMinutes: Double
)

enum class Quantity(val value: String) {
    Tokens("tokens"),
    MCP("mcp");

    companion object {
        public fun fromValue(value: String): Quantity = when (value) {
            "tokens" -> Tokens
            "mcp"    -> MCP
            else     -> throw IllegalArgumentException()
        }
    }
}
