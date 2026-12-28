// To parse the JSON, install Klaxon and do:
//
//   val pluginCommand = PluginCommand.fromJson(jsonString)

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
    .convert(Action::class,    { Action.fromValue(it.string!!) },    { "\"${it.value}\"" })
    .convert(Agent::class,     { Agent.fromValue(it.string!!) },     { "\"${it.value}\"" })
    .convert(ID::class,        { ID.fromValue(it.string!!) },        { "\"${it.value}\"" })
    .convert(Phase::class,     { Phase.fromValue(it.string!!) },     { "\"${it.value}\"" })
    .convert(Decision::class,  { Decision.fromValue(it.string!!) },  { "\"${it.value}\"" })
    .convert(Direction::class, { Direction.fromValue(it.string!!) }, { "\"${it.value}\"" })
    .convert(Key::class,       { Key.fromValue(it.string!!) },       { "\"${it.value}\"" })
    .convert(Mode::class,      { Mode.fromValue(it.string!!) },      { "\"${it.value}\"" })
    .convert(Type::class,      { Type.fromValue(it.string!!) },      { "\"${it.value}\"" })
    .convert(Verdict::class,   { Verdict.fromValue(it.string!!) },   { "\"${it.value}\"" })
    .convert(Value::class,     { Value.fromJson(it) },               { it.toJson() }, true)

/**
 * Durable checkpoint receipt from the local native client, scoped to this socket.
 *
 * Request a session's recent timeline. The daemon replies (to the requester only) with a
 * `timeline_history` carrying that session's entries. Lets a device that connects
 * mid-session fill its per-session Detail view.
 *
 * Session-scoped command — daemon forwards the inner command to the specified session's
 * bridge. Enables direct control of a specific session from any client (MenuBarExtra,
 * Dashboard, etc.)
 *
 * Self-announcement from a rich UI client (Elgato Stream Deck plugin, a future Android
 * companion app, etc.) so the daemon can surface the hardware under its rightful Downstream
 * row instead of treating every WS connection as an anonymous dashboard viewer. Sent once
 * per connect, immediately after the WebSocket opens. Daemon wipes the cached entry when
 * the WS connection closes.
 *
 * APME vibe check — user approves or rejects a completed run's output quality.
 *
 * Ask bridge/daemon for model recommendation given a task context.
 *
 * Device approval decision for a gated PreToolUse permission request (observed sessions).
 * The daemon holds the hook's HTTP response open keyed by `requestId`; this command
 * resolves it into a Claude Code permission decision. See
 * bridge/src/permission-resolver.ts.
 *
 * Trigger an independent on-demand review of a session's latest work (the REVIEW deck
 * button). Daemon-side eval with an independent judge model — no agent control involved, so
 * every session type qualifies. Results flow back as review_status / review_result events
 * plus SessionInfo badge fields.
 *
 * Scoped to the issuing daemon. Never route by focus or relay.
 *
 * Ask the daemon which settings this session can switch (→ `session_settings`).
 *
 * Switch a session setting to one of the agent-offered option ids. `null` clears the
 * override and returns to the agent's own default. Answered with a fresh `session_settings`
 * event (with `error` when the agent refused).
 */
data class PluginCommand (
    val type: Type,
    val value: Value? = null,
    val index: Double? = null,

    /**
     * Echo of the question text the device was DISPLAYING when pressed. A multi-group
     * AskUserQuestion advances to the next question as soon as one is answered, so an index
     * pressed against the previous question would otherwise select the wrong option in the new
     * one. The daemon drops a press whose echo no longer matches the active question and
     * re-broadcasts so the device re-syncs. Optional: omitted ⇒ no guard (older clients, ESP32
     * firmware) — never make this required.
     */
    val question: String? = null,

    /**
     * Target session for daemon-side host push-to-talk (deck surfaces have no session of their
     * own). Absent ⇒ the focused session, then the legacy session-bridge behavior when a bridge
     * handles it directly.
     */
    @Json(name = "sessionId")
    val sessionID: String? = null,

    val direction: Direction? = null,
    val text: String? = null,
    val mode: Mode? = null,
    val action: Action? = null,

    @Json(name = "checkpointId")
    val checkpointID: String? = null,

    val nonce: String? = null,
    val pid: Double? = null,
    val transfer: String? = null,

    /**
     * Optional epoch-ms lower bound; omit for the full retained history.
     */
    val since: Double? = null,

    val agent: Agent? = null,
    val command: Command? = null,

    /**
     * Private read-only advertisement from an authenticated local plugin.
     */
    val assistants: List<DeckAssistant>? = null,

    /**
     * Human-readable label for the surface (appears verbatim in diagnostics).
     */
    val clientLabel: String? = null,

    /**
     * Short stable id — "streamdeck-plugin", "android-companion", etc.
     */
    val clientType: String? = null,

    /**
     * Physical device roster this client is driving, if any.
     */
    val devices: List<Device>? = null,

    /**
     * Optional AgentDeck Surface Protocol offer. Its presence opts this socket into bounded
     * public negotiation; absence preserves the internal WS API.
     */
    val surface: Surface? = null,

    val note: String? = null,

    @Json(name = "runId")
    val runID: String? = null,

    val verdict: Verdict? = null,
    val budgetUsd: Double? = null,

    @Json(name = "latencyBudgetMs")
    val latencyBudgetMS: Double? = null,

    val preferLocal: Boolean? = null,
    val taskKind: String? = null,
    val decision: Decision? = null,

    @Json(name = "requestId")
    val requestID: String? = null,

    @Json(name = "decisionId")
    val decisionID: String? = null,

    @Json(name = "promptInstanceId")
    val promptInstanceID: String? = null,

    val key: Key? = null,

    /**
     * Echo the queried conversation. A changed active target refuses the write.
     */
    val targetSessionKey: String? = null,

    val offset: Double? = null,

    @Json(name = "otaId")
    val otaID: String? = null,

    val seq: Double? = null,
    val stage: String? = null,
    val written: Double? = null,
    val error: String? = null
) {
    public fun toJson() = klaxon.toJsonString(this)

    companion object {
        public fun fromJson(json: String) = klaxon.parse<PluginCommand>(json)
    }
}

enum class Action(val value: String) {
    AdjustBrightness("adjust_brightness"),
    AdjustVolume("adjust_volume"),
    Analyze("analyze"),
    Cancel("cancel"),
    Dump("dump"),
    MediaNext("media_next"),
    MediaPlayPause("media_play_pause"),
    MediaPrev("media_prev"),
    Start("start"),
    Stop("stop"),
    ToggleMute("toggle_mute");

    companion object {
        public fun fromValue(value: String): Action = when (value) {
            "adjust_brightness" -> AdjustBrightness
            "adjust_volume"     -> AdjustVolume
            "analyze"           -> Analyze
            "cancel"            -> Cancel
            "dump"              -> Dump
            "media_next"        -> MediaNext
            "media_play_pause"  -> MediaPlayPause
            "media_prev"        -> MediaPrev
            "start"             -> Start
            "stop"              -> Stop
            "toggle_mute"       -> ToggleMute
            else                -> throw IllegalArgumentException()
        }
    }
}

enum class Agent(val value: String) {
    ClaudeCode("claude-code"),
    Openclaw("openclaw");

    companion object {
        public fun fromValue(value: String): Agent = when (value) {
            "claude-code" -> ClaudeCode
            "openclaw"    -> Openclaw
            else          -> throw IllegalArgumentException()
        }
    }
}

data class DeckAssistant (
    val id: ID,
    val phase: Phase,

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

enum class Phase(val value: String) {
    Answered("answered"),
    Blocked("blocked"),
    Error("error"),
    Opening("opening"),
    Ready("ready"),
    Unknown("unknown"),
    Waiting("waiting");

    companion object {
        public fun fromValue(value: String): Phase = when (value) {
            "answered" -> Answered
            "blocked"  -> Blocked
            "error"    -> Error
            "opening"  -> Opening
            "ready"    -> Ready
            "unknown"  -> Unknown
            "waiting"  -> Waiting
            else       -> throw IllegalArgumentException()
        }
    }
}

data class Command (
    val type: String
)

enum class Decision(val value: String) {
    Allow("allow"),
    Deny("deny");

    companion object {
        public fun fromValue(value: String): Decision = when (value) {
            "allow" -> Allow
            "deny"  -> Deny
            else    -> throw IllegalArgumentException()
        }
    }
}

data class Device (
    val columns: Double? = null,

    /**
     * "streamdeck" | "streamdeckplus" | "streamdeckmini" | ... — free-form.
     */
    val family: String? = null,

    val id: String,
    val name: String,
    val rows: Double? = null
)

enum class Direction(val value: String) {
    Down("down"),
    Up("up");

    companion object {
        public fun fromValue(value: String): Direction = when (value) {
            "down" -> Down
            "up"   -> Up
            else   -> throw IllegalArgumentException()
        }
    }
}

enum class Key(val value: String) {
    Effort("effort"),
    Model("model");

    companion object {
        public fun fromValue(value: String): Key = when (value) {
            "effort" -> Effort
            "model"  -> Model
            else     -> throw IllegalArgumentException()
        }
    }
}

enum class Mode(val value: String) {
    AcceptEdits("acceptEdits"),
    Default("default"),
    Plan("plan");

    companion object {
        public fun fromValue(value: String): Mode = when (value) {
            "acceptEdits" -> AcceptEdits
            "default"     -> Default
            "plan"        -> Plan
            else          -> throw IllegalArgumentException()
        }
    }
}

/**
 * Optional AgentDeck Surface Protocol offer. Its presence opts this socket into bounded
 * public negotiation; absence preserves the internal WS API.
 */
data class Surface (
    @Json(name = "clientId")
    val clientID: String,

    val clientVersion: String,

    @Json(name = "productId")
    val productID: String,

    val profiles: List<Profile>,
    val protocol: Double
)

data class Profile (
    val capabilities: List<String>,
    val id: String
)

enum class Type(val value: String) {
    ApmeRecommend("apme_recommend"),
    ApmeVibe("apme_vibe"),
    ClearSessionFocus("clear_session_focus"),
    ClientRegister("client_register"),
    DaemonCheckpointACK("daemon_checkpoint_ack"),
    DeviceSecurityACK("device_security_ack"),
    DeviceSecurityRestore("device_security_restore"),
    Diag("diag"),
    Escape("escape"),
    Esp32OtaACK("esp32_ota_ack"),
    Esp32OtaError("esp32_ota_error"),
    FocusSession("focus_session"),
    Interrupt("interrupt"),
    NavigateOption("navigate_option"),
    PermissionDecision("permission_decision"),
    PromptDecision("prompt_decision"),
    QuerySessionSettings("query_session_settings"),
    QuerySessionTimeline("query_session_timeline"),
    QueryUsage("query_usage"),
    Respond("respond"),
    ReviewRun("review_run"),
    SelectOption("select_option"),
    SendPrompt("send_prompt"),
    SessionCommand("session_command"),
    SetSessionSetting("set_session_setting"),
    SwitchAgent("switch_agent"),
    SwitchMode("switch_mode"),
    Utility("utility"),
    Voice("voice");

    companion object {
        public fun fromValue(value: String): Type = when (value) {
            "apme_recommend"          -> ApmeRecommend
            "apme_vibe"               -> ApmeVibe
            "clear_session_focus"     -> ClearSessionFocus
            "client_register"         -> ClientRegister
            "daemon_checkpoint_ack"   -> DaemonCheckpointACK
            "device_security_ack"     -> DeviceSecurityACK
            "device_security_restore" -> DeviceSecurityRestore
            "diag"                    -> Diag
            "escape"                  -> Escape
            "esp32_ota_ack"           -> Esp32OtaACK
            "esp32_ota_error"         -> Esp32OtaError
            "focus_session"           -> FocusSession
            "interrupt"               -> Interrupt
            "navigate_option"         -> NavigateOption
            "permission_decision"     -> PermissionDecision
            "prompt_decision"         -> PromptDecision
            "query_session_settings"  -> QuerySessionSettings
            "query_session_timeline"  -> QuerySessionTimeline
            "query_usage"             -> QueryUsage
            "respond"                 -> Respond
            "review_run"              -> ReviewRun
            "select_option"           -> SelectOption
            "send_prompt"             -> SendPrompt
            "session_command"         -> SessionCommand
            "set_session_setting"     -> SetSessionSetting
            "switch_agent"            -> SwitchAgent
            "switch_mode"             -> SwitchMode
            "utility"                 -> Utility
            "voice"                   -> Voice
            else                      -> throw IllegalArgumentException()
        }
    }
}

sealed class Value {
    class DoubleValue(val value: Double) : Value()
    class StringValue(val value: String) : Value()
    class NullValue()                    : Value()

    public fun toJson(): String = klaxon.toJsonString(when (this) {
        is DoubleValue -> this.value
        is StringValue -> this.value
        is NullValue   -> "null"
    })

    companion object {
        public fun fromJson(jv: JsonValue): Value = when (jv.inside) {
            is Double -> DoubleValue(jv.double!!)
            is String -> StringValue(jv.string!!)
            null      -> NullValue()
            else      -> throw IllegalArgumentException()
        }
    }
}

enum class Verdict(val value: String) {
    Approve("approve"),
    Neutral("neutral"),
    Reject("reject");

    companion object {
        public fun fromValue(value: String): Verdict = when (value) {
            "approve" -> Approve
            "neutral" -> Neutral
            "reject"  -> Reject
            else      -> throw IllegalArgumentException()
        }
    }
}
