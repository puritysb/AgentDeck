// This file was generated from JSON Schema using quicktype, do not modify it directly.
// To parse the JSON, add this file to your project and do:
//
//   let aDPluginCommand = try ADPluginCommand(json)

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

import Foundation

/// Durable checkpoint receipt from the local native client, scoped to this socket.
///
/// Request a session's recent timeline. The daemon replies (to the requester only) with a
/// `timeline_history` carrying that session's entries. Lets a device that connects
/// mid-session fill its per-session Detail view.
///
/// Session-scoped command — daemon forwards the inner command to the specified session's
/// bridge. Enables direct control of a specific session from any client (MenuBarExtra,
/// Dashboard, etc.)
///
/// Self-announcement from a rich UI client (Elgato Stream Deck plugin, a future Android
/// companion app, etc.) so the daemon can surface the hardware under its rightful Downstream
/// row instead of treating every WS connection as an anonymous dashboard viewer. Sent once
/// per connect, immediately after the WebSocket opens. Daemon wipes the cached entry when
/// the WS connection closes.
///
/// APME vibe check — user approves or rejects a completed run's output quality.
///
/// Ask bridge/daemon for model recommendation given a task context.
///
/// Device approval decision for a gated PreToolUse permission request (observed sessions).
/// The daemon holds the hook's HTTP response open keyed by `requestId`; this command
/// resolves it into a Claude Code permission decision. See
/// bridge/src/permission-resolver.ts.
///
/// Trigger an independent on-demand review of a session's latest work (the REVIEW deck
/// button). Daemon-side eval with an independent judge model — no agent control involved, so
/// every session type qualifies. Results flow back as review_status / review_result events
/// plus SessionInfo badge fields.
///
/// Scoped to the issuing daemon. Never route by focus or relay.
///
/// Ask the daemon which settings this session can switch (→ `session_settings`).
///
/// Switch a session setting to one of the agent-offered option ids. `null` clears the
/// override and returns to the agent's own default. Answered with a fresh `session_settings`
/// event (with `error` when the agent refused).
// MARK: - ADPluginCommand
struct ADPluginCommand: Codable, Equatable {
    var type: ADType
    var value: ADValue?
    var index: Double?
    /// Echo of the question text the device was DISPLAYING when pressed. A multi-group
    /// AskUserQuestion advances to the next question as soon as one is answered, so an index
    /// pressed against the previous question would otherwise select the wrong option in the new
    /// one. The daemon drops a press whose echo no longer matches the active question and
    /// re-broadcasts so the device re-syncs. Optional: omitted ⇒ no guard (older clients, ESP32
    /// firmware) — never make this required.
    var question: String?
    /// Target session for daemon-side host push-to-talk (deck surfaces have no session of their
    /// own). Absent ⇒ the focused session, then the legacy session-bridge behavior when a bridge
    /// handles it directly.
    var sessionId: String?
    var direction: ADDirection?
    var text: String?
    var mode: ADMode?
    var action: ADAction?
    var checkpointId: String?
    var nonce: String?
    var pid: Double?
    var transfer: String?
    /// Optional epoch-ms lower bound; omit for the full retained history.
    var since: Double?
    var agent: ADAgent?
    var command: ADCommand?
    /// Private read-only advertisement from an authenticated local plugin.
    var assistants: [ADDeckAssistant]?
    /// Human-readable label for the surface (appears verbatim in diagnostics).
    var clientLabel: String?
    /// Short stable id — "streamdeck-plugin", "android-companion", etc.
    var clientType: String?
    /// Physical device roster this client is driving, if any.
    var devices: [ADDevice]?
    /// Optional AgentDeck Surface Protocol offer. Its presence opts this socket into bounded
    /// public negotiation; absence preserves the internal WS API.
    var surface: ADSurface?
    var note: String?
    var runId: String?
    var verdict: ADVerdict?
    var budgetUsd: Double?
    var latencyBudgetMs: Double?
    var preferLocal: Bool?
    var taskKind: String?
    var decision: ADDecision?
    var requestId: String?
    var decisionId: String?
    var promptInstanceId: String?
    var key: ADKey?
    /// Echo the queried conversation. A changed active target refuses the write.
    var targetSessionKey: String?
    var offset: Double?
    var otaId: String?
    var seq: Double?
    var stage: String?
    var written: Double?
    var error: String?

    enum CodingKeys: String, CodingKey {
        case type = "type"
        case value = "value"
        case index = "index"
        case question = "question"
        case sessionId = "sessionId"
        case direction = "direction"
        case text = "text"
        case mode = "mode"
        case action = "action"
        case checkpointId = "checkpointId"
        case nonce = "nonce"
        case pid = "pid"
        case transfer = "transfer"
        case since = "since"
        case agent = "agent"
        case command = "command"
        case assistants = "assistants"
        case clientLabel = "clientLabel"
        case clientType = "clientType"
        case devices = "devices"
        case surface = "surface"
        case note = "note"
        case runId = "runId"
        case verdict = "verdict"
        case budgetUsd = "budgetUsd"
        case latencyBudgetMs = "latencyBudgetMs"
        case preferLocal = "preferLocal"
        case taskKind = "taskKind"
        case decision = "decision"
        case requestId = "requestId"
        case decisionId = "decisionId"
        case promptInstanceId = "promptInstanceId"
        case key = "key"
        case targetSessionKey = "targetSessionKey"
        case offset = "offset"
        case otaId = "otaId"
        case seq = "seq"
        case stage = "stage"
        case written = "written"
        case error = "error"
    }
}

// MARK: ADPluginCommand convenience initializers and mutators

extension ADPluginCommand {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADPluginCommand.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        type: ADType? = nil,
        value: ADValue?? = nil,
        index: Double?? = nil,
        question: String?? = nil,
        sessionId: String?? = nil,
        direction: ADDirection?? = nil,
        text: String?? = nil,
        mode: ADMode?? = nil,
        action: ADAction?? = nil,
        checkpointId: String?? = nil,
        nonce: String?? = nil,
        pid: Double?? = nil,
        transfer: String?? = nil,
        since: Double?? = nil,
        agent: ADAgent?? = nil,
        command: ADCommand?? = nil,
        assistants: [ADDeckAssistant]?? = nil,
        clientLabel: String?? = nil,
        clientType: String?? = nil,
        devices: [ADDevice]?? = nil,
        surface: ADSurface?? = nil,
        note: String?? = nil,
        runId: String?? = nil,
        verdict: ADVerdict?? = nil,
        budgetUsd: Double?? = nil,
        latencyBudgetMs: Double?? = nil,
        preferLocal: Bool?? = nil,
        taskKind: String?? = nil,
        decision: ADDecision?? = nil,
        requestId: String?? = nil,
        decisionId: String?? = nil,
        promptInstanceId: String?? = nil,
        key: ADKey?? = nil,
        targetSessionKey: String?? = nil,
        offset: Double?? = nil,
        otaId: String?? = nil,
        seq: Double?? = nil,
        stage: String?? = nil,
        written: Double?? = nil,
        error: String?? = nil
    ) -> ADPluginCommand {
        return ADPluginCommand(
            type: type ?? self.type,
            value: value ?? self.value,
            index: index ?? self.index,
            question: question ?? self.question,
            sessionId: sessionId ?? self.sessionId,
            direction: direction ?? self.direction,
            text: text ?? self.text,
            mode: mode ?? self.mode,
            action: action ?? self.action,
            checkpointId: checkpointId ?? self.checkpointId,
            nonce: nonce ?? self.nonce,
            pid: pid ?? self.pid,
            transfer: transfer ?? self.transfer,
            since: since ?? self.since,
            agent: agent ?? self.agent,
            command: command ?? self.command,
            assistants: assistants ?? self.assistants,
            clientLabel: clientLabel ?? self.clientLabel,
            clientType: clientType ?? self.clientType,
            devices: devices ?? self.devices,
            surface: surface ?? self.surface,
            note: note ?? self.note,
            runId: runId ?? self.runId,
            verdict: verdict ?? self.verdict,
            budgetUsd: budgetUsd ?? self.budgetUsd,
            latencyBudgetMs: latencyBudgetMs ?? self.latencyBudgetMs,
            preferLocal: preferLocal ?? self.preferLocal,
            taskKind: taskKind ?? self.taskKind,
            decision: decision ?? self.decision,
            requestId: requestId ?? self.requestId,
            decisionId: decisionId ?? self.decisionId,
            promptInstanceId: promptInstanceId ?? self.promptInstanceId,
            key: key ?? self.key,
            targetSessionKey: targetSessionKey ?? self.targetSessionKey,
            offset: offset ?? self.offset,
            otaId: otaId ?? self.otaId,
            seq: seq ?? self.seq,
            stage: stage ?? self.stage,
            written: written ?? self.written,
            error: error ?? self.error
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

enum ADAction: String, Codable, Equatable {
    case start = "start"
    case stop = "stop"
    case cancel = "cancel"
    case dump = "dump"
    case analyze = "analyze"
    case adjustVolume = "adjust_volume"
    case toggleMute = "toggle_mute"
    case adjustBrightness = "adjust_brightness"
    case mediaPlayPause = "media_play_pause"
    case mediaNext = "media_next"
    case mediaPrev = "media_prev"
}

enum ADAgent: String, Codable, Equatable {
    case openclaw = "openclaw"
    case claudeCode = "claude-code"
}

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

// MARK: - ADDeckAssistant
struct ADDeckAssistant: Codable, Equatable {
    var id: ADId
    var phase: ADPhase
    /// 16 × 16 straight RGBA pixels. No URLs, executable content or file names.
    var portrait: String?
    /// Optional 32 × 32 straight RGBA on private dashboards. Omit on compact links.
    var portrait2X: String?
    /// 8 × 8 RGB332 for small displays. Zero is transparent.
    var tile: String?

    enum CodingKeys: String, CodingKey {
        case id = "id"
        case phase = "phase"
        case portrait = "portrait"
        case portrait2X = "portrait2x"
        case tile = "tile"
    }
}

// MARK: ADDeckAssistant convenience initializers and mutators

extension ADDeckAssistant {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADDeckAssistant.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        id: ADId? = nil,
        phase: ADPhase? = nil,
        portrait: String?? = nil,
        portrait2X: String?? = nil,
        tile: String?? = nil
    ) -> ADDeckAssistant {
        return ADDeckAssistant(
            id: id ?? self.id,
            phase: phase ?? self.phase,
            portrait: portrait ?? self.portrait,
            portrait2X: portrait2X ?? self.portrait2X,
            tile: tile ?? self.tile
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

enum ADId: String, Codable, Equatable {
    case muse = "muse"
    case pickle = "pickle"
}

enum ADPhase: String, Codable, Equatable {
    case ready = "ready"
    case opening = "opening"
    case waiting = "waiting"
    case answered = "answered"
    case blocked = "blocked"
    case unknown = "unknown"
    case error = "error"
}

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

// MARK: - ADCommand
struct ADCommand: Codable, Equatable {
    var type: String

    enum CodingKeys: String, CodingKey {
        case type = "type"
    }
}

// MARK: ADCommand convenience initializers and mutators

extension ADCommand {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADCommand.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        type: String? = nil
    ) -> ADCommand {
        return ADCommand(
            type: type ?? self.type
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

enum ADDecision: String, Codable, Equatable {
    case allow = "allow"
    case deny = "deny"
}

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

// MARK: - ADDevice
struct ADDevice: Codable, Equatable {
    var columns: Double?
    /// "streamdeck" | "streamdeckplus" | "streamdeckmini" | ... — free-form.
    var family: String?
    var id: String
    var name: String
    var rows: Double?

    enum CodingKeys: String, CodingKey {
        case columns = "columns"
        case family = "family"
        case id = "id"
        case name = "name"
        case rows = "rows"
    }
}

// MARK: ADDevice convenience initializers and mutators

extension ADDevice {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADDevice.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        columns: Double?? = nil,
        family: String?? = nil,
        id: String? = nil,
        name: String? = nil,
        rows: Double?? = nil
    ) -> ADDevice {
        return ADDevice(
            columns: columns ?? self.columns,
            family: family ?? self.family,
            id: id ?? self.id,
            name: name ?? self.name,
            rows: rows ?? self.rows
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

enum ADDirection: String, Codable, Equatable {
    case up = "up"
    case down = "down"
}

enum ADKey: String, Codable, Equatable {
    case model = "model"
    case effort = "effort"
}

enum ADMode: String, Codable, Equatable {
    case plan = "plan"
    case acceptEdits = "acceptEdits"
    case modeDefault = "default"
}

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

/// Optional AgentDeck Surface Protocol offer. Its presence opts this socket into bounded
/// public negotiation; absence preserves the internal WS API.
// MARK: - ADSurface
struct ADSurface: Codable, Equatable {
    var clientId: String
    var clientVersion: String
    var productId: String
    var profiles: [ADProfile]
    var surfaceProtocol: Double

    enum CodingKeys: String, CodingKey {
        case clientId = "clientId"
        case clientVersion = "clientVersion"
        case productId = "productId"
        case profiles = "profiles"
        case surfaceProtocol = "protocol"
    }
}

// MARK: ADSurface convenience initializers and mutators

extension ADSurface {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADSurface.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        clientId: String? = nil,
        clientVersion: String? = nil,
        productId: String? = nil,
        profiles: [ADProfile]? = nil,
        surfaceProtocol: Double? = nil
    ) -> ADSurface {
        return ADSurface(
            clientId: clientId ?? self.clientId,
            clientVersion: clientVersion ?? self.clientVersion,
            productId: productId ?? self.productId,
            profiles: profiles ?? self.profiles,
            surfaceProtocol: surfaceProtocol ?? self.surfaceProtocol
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

//
// Hashable or Equatable:
// The compiler will not be able to synthesize the implementation of Hashable or Equatable
// for types that require the use of JSONAny, nor will the implementation of Hashable be
// synthesized for types that have collections (such as arrays or dictionaries).

// MARK: - ADProfile
struct ADProfile: Codable, Equatable {
    var capabilities: [String]
    var id: String

    enum CodingKeys: String, CodingKey {
        case capabilities = "capabilities"
        case id = "id"
    }
}

// MARK: ADProfile convenience initializers and mutators

extension ADProfile {
    init(data: Data) throws {
        self = try newJSONDecoder().decode(ADProfile.self, from: data)
    }

    init(_ json: String, using encoding: String.Encoding = .utf8) throws {
        guard let data = json.data(using: encoding) else {
            throw NSError(domain: "JSONDecoding", code: 0, userInfo: nil)
        }
        try self.init(data: data)
    }

    init(fromURL url: URL) throws {
        try self.init(data: try Data(contentsOf: url))
    }

    func with(
        capabilities: [String]? = nil,
        id: String? = nil
    ) -> ADProfile {
        return ADProfile(
            capabilities: capabilities ?? self.capabilities,
            id: id ?? self.id
        )
    }

    func jsonData() throws -> Data {
        return try newJSONEncoder().encode(self)
    }

    func jsonString(encoding: String.Encoding = .utf8) throws -> String? {
        return String(data: try self.jsonData(), encoding: encoding)
    }
}

enum ADType: String, Codable, Equatable {
    case respond = "respond"
    case selectOption = "select_option"
    case navigateOption = "navigate_option"
    case sendPrompt = "send_prompt"
    case switchMode = "switch_mode"
    case interrupt = "interrupt"
    case escape = "escape"
    case voice = "voice"
    case queryUsage = "query_usage"
    case daemonCheckpointAck = "daemon_checkpoint_ack"
    case deviceSecurityAck = "device_security_ack"
    case deviceSecurityRestore = "device_security_restore"
    case querySessionTimeline = "query_session_timeline"
    case diag = "diag"
    case utility = "utility"
    case switchAgent = "switch_agent"
    case focusSession = "focus_session"
    case clearSessionFocus = "clear_session_focus"
    case sessionCommand = "session_command"
    case clientRegister = "client_register"
    case apmeVibe = "apme_vibe"
    case apmeRecommend = "apme_recommend"
    case permissionDecision = "permission_decision"
    case reviewRun = "review_run"
    case promptDecision = "prompt_decision"
    case querySessionSettings = "query_session_settings"
    case setSessionSetting = "set_session_setting"
    case esp32OtaAck = "esp32_ota_ack"
    case esp32OtaError = "esp32_ota_error"
}

enum ADValue: Codable, Equatable {
    case double(Double)
    case string(String)
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let x = try? container.decode(Double.self) {
            self = .double(x)
            return
        }
        if let x = try? container.decode(String.self) {
            self = .string(x)
            return
        }
        if container.decodeNil() {
            self = .null
            return
        }
        throw DecodingError.typeMismatch(ADValue.self, DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Wrong type for ADValue"))
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .double(let x):
            try container.encode(x)
        case .string(let x):
            try container.encode(x)
        case .null:
            try container.encodeNil()
        }
    }
}

enum ADVerdict: String, Codable, Equatable {
    case approve = "approve"
    case reject = "reject"
    case neutral = "neutral"
}

// MARK: - Helper functions for creating encoders and decoders

func newJSONDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    if #available(iOS 10.0, OSX 10.12, tvOS 10.0, watchOS 3.0, *) {
        decoder.dateDecodingStrategy = .iso8601
    }
    return decoder
}

func newJSONEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    if #available(iOS 10.0, OSX 10.12, tvOS 10.0, watchOS 3.0, *) {
        encoder.dateEncodingStrategy = .iso8601
    }
    return encoder
}
