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
    .convert(Action::class,    { Action.fromValue(it.string!!) },    { Klaxon().toJsonString(it.value) })
    .convert(Agent::class,     { Agent.fromValue(it.string!!) },     { Klaxon().toJsonString(it.value) })
    .convert(ID::class,        { ID.fromValue(it.string!!) },        { Klaxon().toJsonString(it.value) })
    .convert(Phase::class,     { Phase.fromValue(it.string!!) },     { Klaxon().toJsonString(it.value) })
    .convert(Decision::class,  { Decision.fromValue(it.string!!) },  { Klaxon().toJsonString(it.value) })
    .convert(Direction::class, { Direction.fromValue(it.string!!) }, { Klaxon().toJsonString(it.value) })
    .convert(Key::class,       { Key.fromValue(it.string!!) },       { Klaxon().toJsonString(it.value) })
    .convert(Mode::class,      { Mode.fromValue(it.string!!) },      { Klaxon().toJsonString(it.value) })
    .convert(Type::class,      { Type.fromValue(it.string!!) },      { Klaxon().toJsonString(it.value) })
    .convert(Verdict::class,   { Verdict.fromValue(it.string!!) },   { Klaxon().toJsonString(it.value) })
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
    Start("start"),
    Stop("stop"),
    Cancel("cancel"),
    Dump("dump"),
    Analyze("analyze"),
    AdjustVolume("adjust_volume"),
    ToggleMute("toggle_mute"),
    AdjustBrightness("adjust_brightness"),
    MediaPlayPause("media_play_pause"),
    MediaNext("media_next"),
    MediaPrev("media_prev");

    companion object {
        public fun fromValue(value: String): Action = when (value) {
            "start"             -> Start
            "stop"              -> Stop
            "cancel"            -> Cancel
            "dump"              -> Dump
            "analyze"           -> Analyze
            "adjust_volume"     -> AdjustVolume
            "toggle_mute"       -> ToggleMute
            "adjust_brightness" -> AdjustBrightness
            "media_play_pause"  -> MediaPlayPause
            "media_next"        -> MediaNext
            "media_prev"        -> MediaPrev
            else                -> throw IllegalArgumentException()
        }
    }
}

enum class Agent(val value: String) {
    Openclaw("openclaw"),
    ClaudeCode("claude-code");

    companion object {
        public fun fromValue(value: String): Agent = when (value) {
            "openclaw"    -> Openclaw
            "claude-code" -> ClaudeCode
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
    Ready("ready"),
    Opening("opening"),
    Waiting("waiting"),
    Answered("answered"),
    Blocked("blocked"),
    Unknown("unknown"),
    Error("error");

    companion object {
        public fun fromValue(value: String): Phase = when (value) {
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
    Up("up"),
    Down("down");

    companion object {
        public fun fromValue(value: String): Direction = when (value) {
            "up"   -> Up
            "down" -> Down
            else   -> throw IllegalArgumentException()
        }
    }
}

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

enum class Mode(val value: String) {
    Plan("plan"),
    AcceptEdits("acceptEdits"),
    Default("default");

    companion object {
        public fun fromValue(value: String): Mode = when (value) {
            "plan"        -> Plan
            "acceptEdits" -> AcceptEdits
            "default"     -> Default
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
    Respond("respond"),
    SelectOption("select_option"),
    NavigateOption("navigate_option"),
    SendPrompt("send_prompt"),
    SwitchMode("switch_mode"),
    Interrupt("interrupt"),
    Escape("escape"),
    Voice("voice"),
    QueryUsage("query_usage"),
    DaemonCheckpointACK("daemon_checkpoint_ack"),
    DeviceSecurityACK("device_security_ack"),
    DeviceSecurityRestore("device_security_restore"),
    QuerySessionTimeline("query_session_timeline"),
    Diag("diag"),
    Utility("utility"),
    SwitchAgent("switch_agent"),
    FocusSession("focus_session"),
    ClearSessionFocus("clear_session_focus"),
    SessionCommand("session_command"),
    ClientRegister("client_register"),
    ApmeVibe("apme_vibe"),
    ApmeRecommend("apme_recommend"),
    PermissionDecision("permission_decision"),
    ReviewRun("review_run"),
    PromptDecision("prompt_decision"),
    QuerySessionSettings("query_session_settings"),
    SetSessionSetting("set_session_setting"),
    Esp32OtaACK("esp32_ota_ack"),
    Esp32OtaError("esp32_ota_error");

    companion object {
        public fun fromValue(value: String): Type = when (value) {
            "respond"                 -> Respond
            "select_option"           -> SelectOption
            "navigate_option"         -> NavigateOption
            "send_prompt"             -> SendPrompt
            "switch_mode"             -> SwitchMode
            "interrupt"               -> Interrupt
            "escape"                  -> Escape
            "voice"                   -> Voice
            "query_usage"             -> QueryUsage
            "daemon_checkpoint_ack"   -> DaemonCheckpointACK
            "device_security_ack"     -> DeviceSecurityACK
            "device_security_restore" -> DeviceSecurityRestore
            "query_session_timeline"  -> QuerySessionTimeline
            "diag"                    -> Diag
            "utility"                 -> Utility
            "switch_agent"            -> SwitchAgent
            "focus_session"           -> FocusSession
            "clear_session_focus"     -> ClearSessionFocus
            "session_command"         -> SessionCommand
            "client_register"         -> ClientRegister
            "apme_vibe"               -> ApmeVibe
            "apme_recommend"          -> ApmeRecommend
            "permission_decision"     -> PermissionDecision
            "review_run"              -> ReviewRun
            "prompt_decision"         -> PromptDecision
            "query_session_settings"  -> QuerySessionSettings
            "set_session_setting"     -> SetSessionSetting
            "esp32_ota_ack"           -> Esp32OtaACK
            "esp32_ota_error"         -> Esp32OtaError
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
            is Double, is Int, is Long -> DoubleValue(jv.double ?: jv.int?.toDouble() ?: jv.longValue?.toDouble()!!)
            is String                  -> StringValue(jv.string!!)
            null                       -> NullValue()
            else                       -> throw IllegalArgumentException()
        }
    }
}

enum class Verdict(val value: String) {
    Approve("approve"),
    Reject("reject"),
    Neutral("neutral");

    companion object {
        public fun fromValue(value: String): Verdict = when (value) {
            "approve" -> Approve
            "reject"  -> Reject
            "neutral" -> Neutral
            else      -> throw IllegalArgumentException()
        }
    }
}
