// OpenClawAdapter.swift — OpenClaw Gateway WebSocket client
// Ported from bridge/src/adapters/openclaw.ts

import Foundation

enum OpenClawGatewayTokenParser {
    /// SSOT for pulling the gateway token out of an OpenClaw `openclaw.json`
    /// object. The token can sit at any of three paths depending on how
    /// OpenClaw was set up — walked in canonical-first order. Returns the
    /// first non-empty trimmed string, or nil.
    static func extractToken(from json: [String: Any]) -> String? {
        let candidates: [[String]] = [
            ["gateway", "auth", "token"],
            ["auth", "token"],
            ["gateway", "token"],
        ]
        for path in candidates {
            var node: Any = json
            for (i, key) in path.enumerated() {
                guard let dict = node as? [String: Any], let next = dict[key] else { break }
                if i == path.count - 1 {
                    if let str = next as? String {
                        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !trimmed.isEmpty { return trimmed }
                    }
                    break
                }
                node = next
            }
        }
        return nil
    }
}

#if os(macOS)
import CryptoKit
import Security

enum OpenClawGatewayTokenStore {
    private static let service = "bound.serendipity.agent.deck.openclaw.gateway-token"
    private static let account = "default"

    static func loadToken() -> String? {
        var query = keychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
    }

    static func saveToken(_ token: String) throws {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            try deleteToken()
            return
        }
        let data = Data(trimmed.utf8)
        let query = keychainQuery()
        SecItemDelete(query as CFDictionary)
        var attributes = query
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(attributes as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(addStatus), userInfo: nil)
        }
    }

    static func deleteToken() throws {
        let status = SecItemDelete(keychainQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: nil)
        }
    }

    private static func keychainQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func extractToken(from json: [String: Any]) -> String? {
        OpenClawGatewayTokenParser.extractToken(from: json)
    }

    /// Re-read the gateway token from the user-selected `openclaw.json`
    /// (if a security-scoped bookmark was granted during "Import token") and
    /// persist it to Keychain. Lets a rotated `gateway.auth.token` flow back
    /// in automatically on the next gateway (re)connect without the user
    /// re-running the import. No-op when no bookmark exists or the file can't
    /// be read/parsed — the previously-saved Keychain value stays in effect.
    /// App-Store-safe: access is via the existing security-scoped bookmark
    /// (`files.user-selected.read-write` + `files.bookmarks.app-scope`); no
    /// subprocess, no path outside the user's original selection.
    static func refreshFromConfigBookmark() {
        _ = AppPreferences.shared.withOpenClawConfigAccess { url -> Bool? in
            guard
                let data = try? Data(contentsOf: url),
                let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                let token = extractToken(from: json)
            else { return nil }
            // Only write when changed — avoids needless Keychain churn on every reconnect.
            if token != loadToken() {
                try? saveToken(token)
            }
            return true
        }
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

/// Manages the self-generated Ed25519 pairing identity stored in Keychain.
/// Exposed so Settings can offer a "reset pairing" action for users stuck on
/// `DEVICE_AUTH_SIGNATURE_INVALID` — wiping the identity forces the next
/// connect to generate a fresh key pair and re-enter the pairing flow.
enum OpenClawDeviceIdentityStore {
    private static let service = "bound.serendipity.agent.deck.openclaw.identity"
    private static let account = "default"

    static func hasIdentity() -> Bool {
        var query = keychainQuery()
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess
    }

    // A late reply and a user-initiated reset can race on different actors.
    // Serialize the identity read/modify/write with reset, not network I/O.
    fileprivate static let identityLock = NSLock()

    /// Removes the stored Ed25519 key pair + cached deviceToken. The next
    /// adapter start regenerates a fresh identity and re-runs pairing.
    static func deleteIdentity() throws {
        let status = identityLock.withLock { SecItemDelete(keychainQuery() as CFDictionary) }
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: nil)
        }
    }

    private static func keychainQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }
}

/// Connects to OpenClaw Gateway via WebSocket, handles Ed25519 auth handshake,
/// and relays events to the daemon.
actor OpenClawAdapter {
    private struct DeviceIdentity {
        let deviceId: String
        let publicKeyBase64Url: String
        let privateKey: Curve25519.Signing.PrivateKey
    }

    private struct DeviceAuthToken {
        let token: String
        let role: String
        let scopes: [String]
    }

    private struct DeckDictation {
        let id = UUID().uuidString
        let key: String
        let text: String
        let finished: @Sendable (Result<String, DeckVoiceError>) -> Void
    }

    enum DeckVoiceError: Error { case offline, sendFailed, timedOut, emptyReply, interrupted }
    private var deckVoiceQueue: [DeckDictation] = []
    private var deckVoiceRun: String?
    private struct VoiceChatSnapshot {
        var text = ""
        var terminal: String?
    }
    private var deckVoiceSnapshots: [String: VoiceChatSnapshot] = [:]
    private var deckVoiceTimeout: Task<Void, Never>?

    private var wsTask: URLSessionWebSocketTask?
    private var reconnectTask: Task<Void, Never>?
    private var sessionsPollTask: Task<Void, Never>?
    /// The Gateway WebSocket URL this adapter dials (Control UI links derive from it).
    nonisolated let gatewayUrl = OpenClawGatewayTrust.url.absoluteString
    private let gatewayTrust: OpenClawGatewayTrust?
    private var gatewaySession: URLSession?
    private var connectRequested = false
    private var isConnected = false
    private var isStopping = false
    /// Catalog retry — see `emitModelCatalog`. Cancelled on stop and on every
    /// fresh fetch so a reconnect never races a sleeping retry.
    private var catalogRetryTask: Task<Void, Never>?
    private var catalogAttempt = 0
    /// Bumped on every connect and disconnect: a fetch that started under an
    /// older generation belongs to a link that is gone and must not emit
    /// (actor reentrancy lets it resume after a fresh fetch already did).
    private var catalogGeneration = 0
    /// Quick at first (the Gateway is usually just busy right after connect),
    /// then every five minutes for as long as the adapter lives. Mirror of Node
    /// `CATALOG_RETRY_LADDER_MS` (bridge/src/openclaw-model-catalog.ts).
    static let catalogRetryLadderSeconds: [Double] = [10, 30, 60, 120, 300]
    private var pairingRequired = false
    /// Set after a `DEVICE_AUTH_INVALID` response with a shared token configured.
    /// Suppresses device-auth on the next connect so a Gateway running in
    /// shared-token-only mode (which rejects unknown Ed25519 keys) can succeed
    /// using the shared token alone. Reset on `start()` lifecycle.
    private var disableDeviceAuthForNextConnect = false
    /// Tagged with the specific `wsTask` whose close we initiated ourselves
    /// (e.g. fallback path after a `connect` RPC error). The cancel produces
    /// a `.failure` in receiveLoop, and the resulting `handleDisconnect`
    /// would otherwise re-classify the same failed handshake's close reason —
    /// re-blocking the very fallback we just scheduled. Storing the task
    /// reference (instead of a plain Bool) keeps the suppression scoped to
    /// the exact close it was set for: if a replacement socket's legitimate
    /// close arrives first, identity comparison rejects this flag and the
    /// reason is classified normally. Cleared on consume or on adapter
    /// stop/start.
    private var clientInitiatedCloseTask: URLSessionWebSocketTask?
    private var sessionsSubscribed = false
    private var reconnectDelay: TimeInterval = 1
    private let maxReconnectDelay: TimeInterval = 30
    private let protocolVersion = 4
    private let connectRPCResponseTimeoutNanoseconds: UInt64 = 10_000_000_000
    private let standardRPCResponseTimeoutNanoseconds: UInt64 = 20_000_000_000

    /// ACTIVITY key: whichever session spoke last (often a cron tick, a
    /// heartbeat or an eval run).
    private var currentSessionKey: String?
    /// Where the user's actions go — prompt, stop, settings. Only a
    /// conversation-shaped key takes it over (`OpenClawSessionKeyRules`).
    private var steeringSessionKey: String?
    /// Where the deck's prompts go: the session Session Island opens.
    func deckConversationKey() -> String? { steeringSessionKey }
    /// `hello-ok.snapshot.sessionDefaults.mainSessionKey` of this connection.
    private var gatewayMainSessionKey: String?
    /// Model configured on the canonical main session. Gateway `models.list`
    /// does not always expose the CLI's `default` tag, so this is the reliable
    /// fallback for the virtual OpenClaw session row.
    private var mainSessionModelKey: String?
    private var modelDisplayNameByKey: [String: String] = [:]
    private var explicitDefaultModelName: String?
    private var currentRunId: String?
    private var liveActivity = GatewayLiveActivity()
    private var liveTimelineEvent = false
    private var liveSubscriptions: [String] = []
    private var promptCapturedForRunId: String? // guard: emit prompt entry once per runId
    private var automatedRunId: String? // runId whose prompt was a scheduled (cron) turn — flagged automated
    /// Latest cumulative assistant text per run, harvested from `chat` delta
    /// events (the gateway sends cumulative content, so replace — never
    /// append). Fallback response source when the final event carries no
    /// extractable message; entries are dropped on final/aborted/error so
    /// the dictionary stays one-or-two runs deep.
    private var accumulatedResponseByRunId: [String: String] = [:]
    /// Raw log lines already replayed via `requestInitialLogTail` this
    /// adapter lifetime. Reconnects re-fetch the same tail, and
    /// `BridgeLogStream.parseLogLine` stamps entries with the PARSE time
    /// (not the line's original timestamp) — so a replayed line gets a fresh
    /// ts, sails past the store's 8s dedup window, and lands as a duplicate
    /// row on every reconnect. Dedup must therefore key on line content.
    private var replayedLogLines: Set<Int> = []
    /// The exec approval the Gateway is blocked on, normalized for display AND
    /// for answering. Replaced a bare id: the id alone let the daemon forward a
    /// device press with no `decision` on it (rejected by the Gateway), and left
    /// every surface with nothing to show but "PERMIT?".
    private var execInstance = UUID().uuidString
    private var pluginInstance = UUID().uuidString
    private var resolvingApprovals = Set<String>()
    private var pendingApproval: OpenClawApprovalPrompt?
    private var pendingApprovalId: String? { pendingApproval?.id }
    /// Polls `exec.approval.list` (and the record's own expiry) while a prompt
    /// is up. An approval carries TWO lifetimes and this daemon only ever saw
    /// the resolved event: the record's `expiresAtMs` is 30 minutes by default,
    /// while the agent run waiting on it gives up far sooner — measured
    /// 2026-09-09 at 15m 9s — after which the Gateway drops the record and
    /// emits NOTHING. Until this existed a dropped approval was a PERM the deck
    /// showed forever: nothing here cleared `pendingApproval` except a resolved
    /// event that, on that path, never comes.
    private var pendingApprovalWatch: Task<Void, Never>?
    /// The plugin approval (`plugin.approval.*`, issue #309) the Gateway is
    /// blocked on, when there is one — the parallel surface to `pendingApproval`
    /// above for a request that is not a shell command. Its own slot: an exec
    /// approval and a plugin approval can be pending at once, and only one is
    /// ever the ACTIVE prompt (`activeApproval()` below picks the older by
    /// `requestedAtMs`, mirroring the Node adapter). The other stays here with
    /// its own watch task still running and surfaces automatically once the
    /// shown one clears — never silently dropped.
    private var pendingPluginApproval: OpenClawPluginApprovalPrompt?
    private var pendingPluginApprovalWatch: Task<Void, Never>?
    private static let approvalReconcileNanoseconds: UInt64 = 30_000_000_000

    /// Which pending approval (if any) is the one every surface renders.
    private enum ActiveApproval {
        case exec(OpenClawApprovalPrompt)
        case plugin(OpenClawPluginApprovalPrompt)
    }

    /// The prompt still waiting after the one being closed, in the shape the
    /// daemon already renders (`gateway_approval`'s `prompt`).
    ///
    /// The two approval queues are independent and the deck shows one question
    /// at a time, so closing the shown one can leave a live, answerable prompt
    /// behind. Without this, `gateway_approval_resolved` / `_abandoned` set the
    /// row to processing/idle AND cleared `gatewayPendingApproval`, so the
    /// survivor lost both its state and its row — the user saw an idle deck
    /// while the Gateway stayed blocked. Mirrors Node's
    /// `settleApprovalActivity`.
    private func survivingApprovalPrompt() -> [String: Any]? {
        switch activeApproval() {
        case .exec(let prompt): return promptDict(prompt)
        case .plugin(let prompt): return pluginPromptDict(prompt)
        case nil: return nil
        }
    }

    private func activeApproval() -> ActiveApproval? {
        if let exec = pendingApproval, let plugin = pendingPluginApproval {
            return exec.requestedAtMs <= plugin.requestedAtMs ? .exec(exec) : .plugin(plugin)
        }
        if let exec = pendingApproval { return .exec(exec) }
        if let plugin = pendingPluginApproval { return .plugin(plugin) }
        return nil
    }
    private struct RPCResponse: @unchecked Sendable {
        let ok: Bool
        let payload: [String: Any]?
        let error: [String: Any]?
    }
    private struct PendingRPC {
        let method: String
        // Task this RPC was sent on. Used by handleResponse to detect a stale
        // response: if the current `wsTask` no longer matches `task`, the
        // socket was canceled and replaced (e.g. fallback path). Acting on
        // such a response would tag/cancel the live replacement.
        weak var task: URLSessionWebSocketTask?
        let continuation: CheckedContinuation<RPCResponse, Never>?
    }
    private var pendingMethods: [String: PendingRPC] = [:]
    private var deviceIdentity: DeviceIdentity?
    private var deviceAuthToken: DeviceAuthToken?
    private let clientId = "gateway-client"
    private let clientDisplayName = "AgentDeck Dashboard"
    private let clientMode = "backend"
    private let clientPlatform = "darwin"
    private let clientDeviceFamily = "mac"
    private let defaultRole = "operator"

    private var _onEvent: (@Sendable ([String: Any]) -> Void)?
    private var _onConnectionChanged: (@Sendable (Bool) -> Void)?

    func setOnEvent(_ handler: @escaping @Sendable ([String: Any]) -> Void) { _onEvent = handler }
    func setOnConnectionChanged(_ handler: @escaping @Sendable (Bool) -> Void) { _onConnectionChanged = handler }

    var isConnectedSnapshot: Bool { isConnected }

    /// Snapshot of the locally-generated Ed25519 public-key SHA-256 hex that
    /// identifies this Mac to the Gateway's pairing flow. Dashboard surfaces
    /// the first few hex chars when auth is stuck on "device signature
    /// invalid" so the user knows which deviceId to approve in the OpenClaw
    /// Web UI. Returns nil when the identity has not been loaded yet.
    func currentDeviceId() -> String? { deviceIdentity?.deviceId }

    init(trust: OpenClawGatewayTrust?) {
        gatewayTrust = trust
    }

    func start() {
        guard gatewayTrust?.isCurrent() == true else {
            emitAuthStatus("auth_failed", requestId: nil, message: OpenClawGatewayTrust.certificateRequired)
            return
        }
        isStopping = false
        pairingRequired = false
        disableDeviceAuthForNextConnect = false
        clientInitiatedCloseTask = nil
        mainSessionModelKey = nil
        modelDisplayNameByKey = [:]
        explicitDefaultModelName = nil
        // Make every fresh-cycle visible in the file log. Without this, an
        // observer inspecting daemon.log can't tell whether a new attempt is
        // running on a brand-new adapter instance (state reset to defaults)
        // or whether it's a reconnect on a stuck instance carrying stale
        // `pairingRequired` / `disableDeviceAuthForNextConnect` flags from a
        // prior cycle. Both cases produce identical "WebSocket opened…" lines.
        DaemonLogger.shared.error("OpenClaw adapter start: state reset (pairingRequired=false, disableDeviceAuthForNextConnect=false)")
        guard loadDeviceIdentity() else { return }
        connect()
    }

    func stop() {
        isStopping = true
        catalogGeneration += 1
        catalogRetryTask?.cancel()
        catalogRetryTask = nil
        reconnectTask?.cancel()
        reconnectTask = nil
        sessionsPollTask?.cancel()
        sessionsPollTask = nil
        pendingApprovalWatch?.cancel()
        pendingApprovalWatch = nil
        pendingPluginApprovalWatch?.cancel()
        pendingPluginApprovalWatch = nil
        if let task = wsTask {
            task.cancel(with: .goingAway, reason: nil)
            // Resolve any RPC continuations bound to this task before nil-ing.
            // Without this, an in-flight `await sendRPC(...)` from another
            // path (e.g. session shutdown) would dangle because the cancel
            // bypasses the receiveLoop's normal response handling.
            clearPendingRPCs(for: task, reason: "Adapter stopped")
        }
        wsTask = nil
        gatewaySession?.invalidateAndCancel()
        gatewaySession = nil
        let wasConnected = isConnected
        isConnected = false
        cancelDeckVoice()
        sessionsSubscribed = false
        liveActivity.reset()
        liveSubscriptions.removeAll()
        promptCapturedForRunId = nil
        automatedRunId = nil
        if wasConnected {
            self._onConnectionChanged?(false)
        }
    }

    // MARK: - Connection

    private func connect() {
        guard !isStopping, let gatewayTrust, gatewayTrust.isCurrent() else { return }
        reconnectTask?.cancel()
        reconnectTask = nil
        // Cancel any pre-existing wsTask before allocating a new one.
        // Without this guard, a concurrent reconnect path (handleDisconnect →
        // scheduleReconnect → connect()) overwrites the just-set-up wsTask
        // while the previous socket's pending sendConnectRequest is still in
        // flight — producing "Socket is not connected" Send failures and a
        // visible duplicate "WebSocket opened" line in the daemon log.
        if let existing = wsTask {
            existing.cancel(with: .goingAway, reason: nil)
            // Drain any RPC continuations bound to the about-to-die task so
            // their `await sendRPC(...)` callers don't dangle. The replacement
            // task hasn't been installed yet, so this catches every pending
            // RPC that the old socket would never get to answer.
            clearPendingRPCs(for: existing, reason: "Socket replaced before response")
            wsTask = nil
            // The replaced socket's catalog fetch (if any) belongs to it.
            catalogGeneration += 1
            catalogRetryTask?.cancel()
            catalogRetryTask = nil
        }
        gatewaySession?.invalidateAndCancel()
        let session = gatewayTrust.makeSession()
        gatewaySession = session
        connectRequested = false
        let task = session.webSocketTask(with: OpenClawGatewayTrust.url)
        self.wsTask = task
        task.resume()

        receiveLoop(task)

        // Wait a moment then attempt handshake
        Task {
            try? await Task.sleep(for: .milliseconds(500))
            performHandshake()
        }
    }

    private func receiveLoop(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task {
                guard let self else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        // Pass the receiving task so handleMessage can drop
                        // any payload that arrived on a socket we already
                        // replaced. Otherwise a stale event/response could
                        // re-enter handleResponse → fallback path and
                        // tag/cancel the live replacement task.
                        await self.handleMessage(text, source: task)
                    default:
                        break
                    }
                    await self.receiveLoop(task)
                case .failure:
                    // URLSessionWebSocketTask retains the close code + reason
                    // after the server closes the connection. Capture both so
                    // handleDisconnect can pivot on transport-level rejections
                    // (e.g. 1008 "device signature invalid" — never surfaces as
                    // an RPC response, so the RPC-error fallback can't see it).
                    let closeCode = task.closeCode
                    let closeReason = task.closeReason
                        .flatMap { String(data: $0, encoding: .utf8) }
                    // Pass the closing task so handleDisconnect can identity-
                    // check it against the current `wsTask`. A stale .failure
                    // (e.g. from a task we canceled in the fallback path)
                    // arriving after `connect()` already installed a fresh
                    // replacement socket would otherwise wipe `wsTask = nil`,
                    // leaving the live socket stranded with no receive loop
                    // hooked up.
                    await self.handleDisconnect(
                        closingTask: task,
                        closeCode: closeCode,
                        reason: closeReason
                    )
                }
            }
        }
    }

    private func handleMessage(_ text: String, source: URLSessionWebSocketTask) {
        // Parse the envelope first — even for stale messages, because we may
        // need to resolve a hanging RPC continuation before discarding.
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }

        // Stale-message gate. Once `wsTask` has been replaced (e.g. fallback
        // path canceled the prior socket and connect() installed a fresh
        // task), any in-flight `.success` from the prior receiveLoop must
        // not flow into handleEvent / sessions.list re-issue / fallback
        // tag/cancel of `wsTask` / status emits — those side effects would
        // hit the live replacement socket. handleDisconnect already gates
        // the close path; this gate covers the open path.
        //
        // Exception: an RPC `res` carrying a known pending id must be
        // resolved here, otherwise an `await sendRPC(...)` caller would
        // dangle forever and the continuation would leak. Resolve with a
        // synthetic STALE_TASK error so the caller can react if needed,
        // then discard without invoking the regular handleResponse path
        // (which would race the fallback/cancel branches against the live
        // task).
        if wsTask !== source {
            if let type = json["type"] as? String, type == "res",
               let responseId = json["id"] as? String,
               let pending = pendingMethods.removeValue(forKey: responseId) {
                DaemonLogger.shared.debug(
                    "OpenClaw",
                    "Resolving stale RPC response \(responseId) (method=\(pending.method)) before drop"
                )
                pending.continuation?.resume(returning: RPCResponse(
                    ok: false,
                    payload: nil,
                    error: [
                        "code": "STALE_TASK",
                        "message": "Response arrived after socket was replaced",
                    ]
                ))
            }
            DaemonLogger.shared.debug("OpenClaw", "Dropping stale message (task replaced)")
            return
        }

        guard OpenClawGatewayTrust.authenticated(gatewaySession) else {
            source.cancel(with: .policyViolation, reason: nil)
            return
        }

        // Envelope parse via generated ADGatewayFrame — this anchors the Swift
        // adapter to shared/src/gateway-protocol.ts. Field extraction still
        // reads the raw dict because quicktype flattens the payload union,
        // but `.type` / `.event` come from the generated enums so any rename
        // in the single source fails compilation here.
        let frame = try? JSONDecoder().decode(ADGatewayFrame.self, from: data)
        let rawType = json["type"] as? String

        switch (frame?.type, rawType) {
        case (.event, _), (_, "event"):
            handleGatewayEvent(frame?.event, rawEvent: json["event"] as? String,
                               payload: json["payload"] as? [String: Any] ?? [:])
        case (.res, _), (_, "res"):
            handleResponse(json)
        case (.req, _), (_, "req"), (.none, _):
            break
        }
    }

    private func handleGatewayEvent(_ event: ADGatewayEventName?, rawEvent: String?, payload: [String: Any]) {
        let eventName = rawEvent ?? event?.rawValue ?? ""

        let wasBusy = liveActivity.busy
        for update in liveActivity.ingest(eventName, payload, now: Date().timeIntervalSince1970 * 1000) {
            emitTimelineEntry(update.entry, extras: ["liveProjection": true, "upsert": update.upsert])
        }
        if wasBusy != liveActivity.busy {
            _onEvent?(["type": "gateway_activity", "busy": liveActivity.busy])
        }
        if eventName == "sessions.changed", let key = payload["sessionKey"] as? String,
           !liveSubscriptions.contains(key) {
            if liveSubscriptions.count >= GatewayLiveActivity.maxRuns {
                sendRPC(method: "sessions.messages.unsubscribe", params: ["key": liveSubscriptions.removeFirst()])
            }
            liveSubscriptions.append(key)
            Task { [weak self, weak socket = wsTask] in
                guard let socket else { return }
                await self?.subscribeLiveSession(key, socket: socket)
            }
        }
        liveTimelineEvent = payload["sessionKey"] as? String != nil
        defer { liveTimelineEvent = false }
        switch eventName {
        case ADGatewayEventName.connectChallenge.rawValue:
            guard let nonce = payload["nonce"] as? String, !nonce.isEmpty else {
                DaemonLogger.shared.debug("OpenClaw", "connect.challenge missing nonce")
                return
            }
            sendConnectRequest(nonce: nonce)
        case ADGatewayEventName.chat.rawValue:
            noteDeckVoice(payload)
            if let runId = payload["runId"] as? String, !runId.isEmpty {
                currentRunId = runId
            }
            if let sessionKey = payload["sessionKey"] as? String, !sessionKey.isEmpty {
                currentSessionKey = sessionKey
                steeringSessionKey = OpenClawSessionKeyRules.nextSteeringKey(
                    current: steeringSessionKey, eventKey: sessionKey, mainSessionKey: gatewayMainSessionKey)
            }
            let chatState = payload["state"] as? String

            // Gateway echoes the user's prompt in the first delta's `prompt` field.
            // Capture it here so timeline shows the actual text regardless of whether
            // sessions.messages.subscribe is working.
            if let prompt = payload["prompt"] as? String, !prompt.isEmpty,
               promptCapturedForRunId != currentRunId {
                promptCapturedForRunId = currentRunId
                // Scheduled (cron) turns echo the entire instruction prompt — often
                // a multi-KB blob whose text contains shell verbs like `ls -lt` /
                // `tail -50`. Dumping it verbatim made the timeline read as if
                // OpenClaw were running bash. Cap `detail` (mirrors the Node path's
                // ~1000-char cap) and flag cron turns `automated` so the dashboard
                // can dim/collapse them instead of surfacing the raw prompt.
                let isCron = prompt.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[cron:")
                if isCron { automatedRunId = currentRunId }
                let promptRaw = isCron ? DaemonTimelineStore.summarizeOpenClawCronPrompt(prompt) : String(prompt.prefix(200))
                let promptDetail = isCron ? nil : String(prompt.prefix(1000))
                let entry = DaemonTimelineEntry(
                    ts: Self.payloadTimestamp(payload),
                    type: "model_call",
                    raw: promptRaw,
                    detail: promptDetail,
                    approvalId: nil, status: nil,
                    agentType: "openclaw", repeatCount: nil, automated: isCron ? true : nil,
                    runId: currentRunId,
                    summaryKind: isCron ? "heuristic" : nil
                )
                emitTimelineEntry(entry)
            }

            // Track the cumulative assistant text from deltas so the final
            // handler has a response even when its own payload carries none.
            if chatState == "delta", let runId = currentRunId,
               let deltaText = Self.extractMessageText(payload) {
                accumulatedResponseByRunId[runId] = deltaText
            }

            // Capture full assembled response on final so timeline shows real
            // content. The gateway stopped shipping a flat `response` string —
            // the text now lives in the message structure
            // (`payload.message.content[].text`, mirrored from the Node
            // adapter's extractMessageText), which is why model_response rows
            // silently vanished and the dashboard showed prompts with no
            // answers. Probe message text → legacy `response` → accumulated
            // deltas.
            if chatState == "final" {
                // Unrolled from a `??` chain: the `??` autoclosure wrapping
                // `.flatMap { ... }` captures `payload`, and Xcode 26.3's
                // region analysis rejects that as a cross-actor send (26.6
                // accepts it; CI pins 26.3).
                var response = Self.extractMessageText(payload)
                if response == nil, let flat = payload["response"] as? String, !flat.isEmpty {
                    response = flat
                }
                if response == nil, let runId = currentRunId {
                    response = accumulatedResponseByRunId[runId]
                }
                if let runId = currentRunId { accumulatedResponseByRunId.removeValue(forKey: runId) }
                if let response, !response.isEmpty {
                    let isAutomated = automatedRunId == currentRunId
                    let entry = DaemonTimelineEntry(
                        ts: Self.payloadTimestamp(payload),
                        type: "model_response",
                        raw: String(response.prefix(200)),
                        detail: String(response.prefix(1000)),
                        approvalId: nil, status: nil,
                        agentType: "openclaw", repeatCount: nil, automated: isAutomated ? true : nil,
                        runId: currentRunId
                    )
                    emitTimelineEntry(entry)
                }
            } else if chatState == "aborted" || chatState == "error" {
                if let runId = currentRunId { accumulatedResponseByRunId.removeValue(forKey: runId) }
            }

            // Chat events (delta, final, aborted, error).
            // runId is promoted to the top level so DaemonServer can route it
            // to the APME collector without unwrapping the nested payload.
            var chatEvent: [String: Any] = ["type": "gateway_chat", "event": eventName, "payload": payload, "busy": liveActivity.busy]
            if let runId = currentRunId { chatEvent["runId"] = runId }
            self._onEvent?(chatEvent)
            // A turn ending may have taken its approval with it, or may be an
            // unrelated run. Only the Gateway knows, so ask now rather than
            // waiting for the next reconcile tick.
            if pendingApproval != nil, ["final", "aborted", "error"].contains(chatState ?? "") {
                Task { [weak self] in await self?.reconcilePendingApproval() }
            }
        case ADGatewayEventName.execApprovalRequested.rawValue:
            // Parse through the SSOT rather than reading fields off the payload
            // here: everything the user needs to see lives under `request`, and
            // reading it flat (`payload["tool"]`, which never exists) is what
            // shipped an approval with no command on it.
            guard let parsed = OpenClawApprovalRules.parse(payload, nowMs: Date().timeIntervalSince1970 * 1000)
            else { break }
            setPendingApproval(parsed)
            var approvalEvent: [String: Any] = ["type": "gateway_approval", "payload": payload]
            if let prompt = pendingApproval {
                approvalEvent["prompt"] = promptDict(prompt)
            }
            self._onEvent?(approvalEvent)
        case ADGatewayEventName.execApprovalResolved.rawValue:
            // Key off the payload's own id: a resolution can arrive for an
            // approval we already dropped, and clearing unconditionally would
            // discard a newer pending one.
            if let resolvedId = payload["id"] as? String, resolvedId != pendingApproval?.id {
                // Not ours — leave the pending prompt alone.
            } else {
                setPendingApproval(nil)
            }
            var resolved: [String: Any] = ["type": "gateway_approval_resolved", "payload": payload]
            if let survivor = survivingApprovalPrompt() { resolved["survivor"] = survivor }
            self._onEvent?(resolved)
        case ADGatewayEventName.pluginApprovalRequested.rawValue:
            // Same three-event surface as exec, mirrored field-for-field — the
            // Gateway nests everything under `request` here too
            // (`buildRequestedApprovalEvent(record, 'plugin')`).
            guard let prompt = OpenClawPluginApprovalRules.parse(
                payload, nowMs: Date().timeIntervalSince1970 * 1000)
            else { break }
            setPendingPluginApproval(prompt)
            // Only broadcast when this plugin approval is actually the ACTIVE
            // one — an exec approval already on screen must not be silently
            // replaced by a plugin one that arrived later.
            if case .plugin(let active) = activeApproval(), active.id == prompt.id {
                self._onEvent?([
                    "type": "gateway_approval", "payload": payload,
                    "prompt": pluginPromptDict(prompt),
                ])
            }
        case ADGatewayEventName.pluginApprovalResolved.rawValue:
            if let resolvedId = payload["id"] as? String, resolvedId != pendingPluginApproval?.id {
                // Not ours — leave the pending prompt alone.
            } else {
                setPendingPluginApproval(nil)
            }
            var resolved: [String: Any] = ["type": "gateway_approval_resolved", "payload": payload]
            if let survivor = survivingApprovalPrompt() { resolved["survivor"] = survivor }
            self._onEvent?(resolved)
        case ADGatewayEventName.pluginApprovalRemoved.rawValue:
            // NOT declared in any `.d.ts` the installed package ships — real
            // wire protocol confirmed only at the embedded/TUI-local approval
            // broker's string literal, a different runtime from the persisted
            // Gateway approval manager this adapter connects through. Payload
            // is just `{id}` — no decision, so this can only ABANDON, never
            // resolve.
            if let removedId = payload["id"] as? String, removedId == pendingPluginApproval?.id {
                abandonPendingPluginApproval(reason: "Removed by Gateway")
            }
        case ADGatewayEventName.presence.rawValue, ADGatewayEventName.systemPresence.rawValue:
            self._onEvent?(["type": "gateway_presence", "payload": payload])
        case ADGatewayEventName.health.rawValue:
            self._onEvent?(["type": "gateway_health", "payload": payload])
        case ADGatewayEventName.sessionsChanged.rawValue:
            requestSessionsList()
        case ADGatewayEventName.sessionMessage.rawValue:
            emitTimelineEntry(fromSessionMessage: payload)
        case ADGatewayEventName.sessionTool.rawValue:
            emitTimelineEntry(fromSessionTool: payload)
        case ADGatewayEventName.tick.rawValue:
            break // Heartbeat, ignore
        case ADGatewayEventName.shutdown.rawValue:
            handleDisconnect()
        default:
            break
        }
    }

    private func subscribeLiveSession(_ key: String, socket: URLSessionWebSocketTask) async {
        let response = await rpcRequest(method: "sessions.messages.subscribe", params: ["key": key])
        if !response.ok && wsTask === socket { liveSubscriptions.removeAll { $0 == key } }
    }

    private func handleResponse(_ json: [String: Any]) {
        let responseId = json["id"] as? String ?? "unknown"
        let pending = pendingMethods.removeValue(forKey: responseId)
        let method = pending?.method
        let ok = json["ok"] as? Bool ?? false
        let payload = json["payload"] as? [String: Any]
        let errorInfo = json["error"] as? [String: Any]
        pending?.continuation?.resume(returning: RPCResponse(ok: ok, payload: payload, error: errorInfo))

        DaemonLogger.shared.debug("OpenClaw", "Response: \(responseId) method=\(method ?? "?") ok=\(ok)")

        // Stale-response guard. If this RPC was sent on a task that no longer
        // matches the current `wsTask`, the socket was canceled and replaced
        // (e.g. fallback path racing with a new connect()). Acting on the
        // response now — especially in the failure branch below, which
        // tags + cancels `wsTask` — would tag/cancel the live replacement
        // instead of the dead originator. Drop the message after consuming
        // its continuation.
        if let pendingTask = pending?.task,
           let current = wsTask,
           pendingTask !== current {
            DaemonLogger.shared.debug("OpenClaw", "Dropping stale response \(responseId) (task replaced)")
            return
        }

        guard ok else {
            if method == "connect" {
                let errorCode = errorInfo?["code"] as? String
                    ?? (errorInfo?["details"] as? [String: Any])?["code"] as? String

                let authStatus = classifyAuthFailure(errorCode: errorCode, error: errorInfo)

                // Always log the classification + fallback decision inputs.
                // Without this line a stuck `gateway_reachable` is undebuggable
                // — past sessions hit a state where `Response ok=false` printed
                // but every subsequent ERROR line was missing from the file
                // logger. Forcing one line per decision covers all branches.
                DaemonLogger.shared.error(
                    "OpenClaw fallback decision: status=\(authStatus.status)" +
                    " disableDeviceAuthForNextConnect=\(disableDeviceAuthForNextConnect)"
                )

                // Auto-fallback on DEVICE_AUTH_INVALID: retry once with device
                // auth suppressed regardless of whether a shared token is set.
                //  - If a shared token is configured and the Gateway is in
                //    shared-token-only mode, the retry authenticates with token
                //    alone and succeeds.
                //  - If no shared token is set (or the token can't be loaded —
                //    e.g. Debug vs App Store builds use different keychain
                //    access groups so a token saved in one build is invisible
                //    to the other), the retry sends no auth at all. The Gateway
                //    will respond with an explicit "device identity required"
                //    or "unauthorized" status that surfaces correctly in the UI
                //    instead of looping on the same signature rejection.
                if authStatus.status == "device_auth_invalid"
                    && !disableDeviceAuthForNextConnect {
                    disableDeviceAuthForNextConnect = true
                    DaemonLogger.shared.info("OpenClaw: DEVICE_AUTH_INVALID — retrying without device auth")
                    // Keep amber "Connecting…" while we retry; don't surface
                    // device_auth_invalid red on a state we'll auto-recover from.
                    emitAuthStatus("gateway_reachable", requestId: nil, message: nil)
                    reconnectDelay = 1
                    // Mark the upcoming close as client-initiated, scoped to
                    // THIS specific wsTask, so handleDisconnect doesn't
                    // re-classify the server's "device signature invalid"
                    // reason that we already turned into a fallback retry.
                    // Task-scoping keeps this from leaking onto a replacement
                    // socket installed by a concurrent connect().
                    clientInitiatedCloseTask = wsTask
                    wsTask?.cancel(with: .goingAway, reason: nil)
                    wsTask = nil
                    return
                }

                // Block reconnect only for states that require action in the Gateway Web UI.
                // Token config errors (missing/mismatch) are fixable from Settings — let the
                // adapter keep reconnecting so saving the token takes effect automatically.
                let requiresWebUIAction = ["pairing_required", "device_auth_invalid",
                                           "approval_pending", "unsupported_protocol"]
                    .contains(authStatus.status)
                if requiresWebUIAction {
                    pairingRequired = true
                }
                emitAuthStatus(authStatus.status, requestId: authStatus.requestId, message: authStatus.message)
                DaemonLogger.shared.error("OpenClaw: auth status \(authStatus.status) — reconnect \(requiresWebUIAction ? "blocked" : "allowed")")
                // Same suppression applies here: we just emitted the canonical
                // status, so the post-cancel handleDisconnect must not double-
                // classify the same close. Tag this exact task so a stale
                // close from a prior cycle can't accidentally consume the flag.
                clientInitiatedCloseTask = wsTask
                wsTask?.cancel(with: .goingAway, reason: nil)
                wsTask = nil
            } else {
                let code = errorInfo?["code"] as? String
                let message = errorInfo?["message"] as? String
                let detail: String
                switch (code, message) {
                case let (c?, m?): detail = "\(c): \(m)"
                case let (c?, nil): detail = c
                case let (nil, m?): detail = m
                default: detail = "unknown"
                }
                DaemonLogger.shared.error("OpenClaw RPC '\(method ?? "?")' failed: \(detail)")
            }
            return
        }

        switch method {
        case "connect":
            guard let socket = wsTask, pending?.task === socket, !isStopping,
                  OpenClawGatewayTrust.authenticated(gatewaySession) else { return }
            guard validateHelloOk(payload) else {
                pairingRequired = true
                emitAuthStatus("unsupported_protocol", requestId: nil, message: "OpenClaw Gateway version not supported")
                clientInitiatedCloseTask = wsTask
                wsTask?.cancel(with: .goingAway, reason: nil)
                wsTask = nil
                return
            }
            persistHelloAuth(payload)
            // The Gateway's own main conversation (configurable `session.mainKey`);
            // the deck's target when a paged `sessions.list` shows none.
            gatewayMainSessionKey = OpenClawSessionKeyRules.mainSessionKey(fromHello: payload)
            disableDeviceAuthForNextConnect = false // Reset fallback flag on successful connect!
            markConnectedIfNeeded()
            emitAuthStatus("connected", requestId: nil, message: nil)
            requestBaselineState()
            requestSessionsList()
            catalogGeneration += 1
            Task { await self.emitModelCatalog() }
            // Catch up on approvals already waiting. `exec.approval.requested`
            // is a broadcast and is never replayed, so without this a daemon
            // restart leaves the agent blocked on an approval that exists on
            // exactly one side — idle deck, stalled agent, nothing to act on.
            Task { await self.adoptPendingApprovals() }
        case "sessions.subscribe":
            let subscribed = payload?["subscribed"] as? Bool ?? false
            sessionsSubscribed = subscribed
            DaemonLogger.shared.debug("OpenClaw", "sessions.subscribe: subscribed=\(subscribed)")
            if !subscribed {
                // Gateway didn't acknowledge subscription — fall back to periodic polling
                // so session changes are still detected (e.g., shared-token mode without
                // device auth may limit subscription access).
                startSessionsPolling()
            }
        case "sessions.list":
            if let payload {
                applySessionsPayload(payload)
            }
        case "health":
            if let payload {
                self._onEvent?(["type": "gateway_health", "payload": payload])
            }
        default:
            break
        }
    }

    private func handleDisconnect(
        closingTask: URLSessionWebSocketTask? = nil,
        closeCode: URLSessionWebSocketTask.CloseCode = .invalid,
        reason: String? = nil
    ) {
        // Stale-close guard. If the caller identifies the closing task and it
        // no longer matches `wsTask`, the .failure is for a socket we already
        // canceled and replaced (e.g. fallback path → cancel old → connect()
        // installed newTask → cancelled task's deferred .failure now arrives).
        // Without this guard the handler would clear `wsTask = nil`, stranding
        // the live replacement socket with no receive loop and no reconnect
        // ever firing — the daemon would silently lose the Gateway link.
        //
        // Also clear the task-scoped suppression flag IFF it was tagged for
        // this same stale task — leaves any flag set for a still-live task
        // alone.
        if let closingTask, let current = wsTask, closingTask !== current {
            if clientInitiatedCloseTask === closingTask {
                clientInitiatedCloseTask = nil
            }
            // Drain any RPCs still bound to the stale task. Otherwise their
            // `await sendRPC(...)` callers would dangle because no later code
            // path will see a response for a socket that's already gone.
            clearPendingRPCs(for: closingTask, reason: "Stale-close: socket already replaced")
            return
        }

        liveActivity.reset()
        liveSubscriptions.removeAll()
        let wasConnected = isConnected
        // Drain pending RPCs bound to the closing task before nilling wsTask.
        // Picks up any in-flight RPCs the server didn't get to answer.
        if let closingTask {
            clearPendingRPCs(for: closingTask, reason: "Socket disconnected")
        } else if let current = wsTask {
            // shutdown-event path doesn't supply closingTask; fall back to
            // current wsTask which is the one being torn down.
            clearPendingRPCs(for: current, reason: "Socket disconnected (shutdown event)")
        }
        isConnected = false
        cancelDeckVoice()
        wsTask = nil
        catalogGeneration += 1
        catalogRetryTask?.cancel()
        catalogRetryTask = nil
        sessionsSubscribed = false
        sessionsPollTask?.cancel()
        sessionsPollTask = nil
        // Pending approvals are Gateway-process state: a reconnect issues new
        // ids, so holding the old one offers buttons that resolve to "unknown
        // or expired approval id". The Node adapter has always done this; here
        // the prompt used to survive every reconnect. Unlike a chat turn ending
        // (which does NOT abandon a plugin approval — nothing guarantees one is
        // scoped to the turn that happens to be closing), a dropped link
        // invalidates every id regardless of kind.
        abandonPendingApproval(reason: "Gateway disconnected")
        abandonPendingPluginApproval(reason: "Gateway disconnected")

        if wasConnected {
            self._onConnectionChanged?(false)
        }

        guard !isStopping else { return }
        if !OpenClawGatewayTrust.authenticated(gatewaySession) {
            emitAuthStatus("auth_failed", requestId: nil, message: OpenClawGatewayTrust.certificateUnverified)
        }

        // Task-scoped suppression: this close suppresses reason classification
        // ONLY if `clientInitiatedCloseTask` was set to the same task we're
        // now disconnecting. A flag tagged for an older task that already
        // went stale (or for the still-live task — but that branch never
        // reaches here) won't accidentally swallow this close's classification.
        // Treat the absence of a closingTask param (e.g. the shutdown event
        // path that calls handleDisconnect()) as "no identity check", so the
        // flag still consumes if it was set for the current wsTask before
        // it was nilled above.
        let suppressReason: Bool
        if let closingTask {
            suppressReason = clientInitiatedCloseTask === closingTask
        } else {
            suppressReason = clientInitiatedCloseTask != nil
        }
        clientInitiatedCloseTask = nil

        // Map known transport-level close reasons to authStatus and decide on
        // auto-fallback. The server side closes the WebSocket with code 1008
        // ("policy violation") + a `reason` string for every authentication
        // outcome — these never surface as RPC responses, so the RPC-error
        // fallback in `handleResponse` can't see them.
        if !suppressReason, let reason, !reason.isEmpty {
            DaemonLogger.shared.error("OpenClaw ws closed: code=\(closeCode.rawValue) reason=\(reason)")
            let lc = reason.lowercased()

            if lc.contains("device signature invalid")
                && !disableDeviceAuthForNextConnect {
                // Crypto-level signature rejection: retry once without device
                // auth regardless of shared-token presence (same rationale as
                // the RPC fallback — see handleResponse). The retry will land
                // on a more specific status (connected, device identity
                // required, unauthorized) that the UI can act on.
                disableDeviceAuthForNextConnect = true
                emitAuthStatus("gateway_reachable", requestId: nil, message: nil)
                DaemonLogger.shared.info("OpenClaw: signature rejected — retrying without device auth")
                reconnectDelay = 1
            } else if lc.contains("device identity required") {
                emitAuthStatus("pairing_required", requestId: nil, message: reason)
                pairingRequired = true
            } else if lc.contains("gateway token missing") {
                emitAuthStatus("gateway_token_missing", requestId: nil, message: reason)
            } else if lc.contains("device signature invalid") {
                // No shared token (or fallback already exhausted) — surface as
                // device_auth_invalid so the UI directs the user to Web UI.
                emitAuthStatus("device_auth_invalid", requestId: nil, message: reason)
                pairingRequired = true
            } else if lc.contains("unauthorized") {
                emitAuthStatus("token_mismatch", requestId: nil, message: reason)
            } else if lc.contains("invalid handshake")
                || lc.contains("invalid connect params") {
                emitAuthStatus("unsupported_protocol", requestId: nil, message: reason)
                pairingRequired = true
            }
            // Any other reason: leave the existing reconnect logic to handle it.
        }

        guard !pairingRequired else {
            return
        }

        // Reconnect with exponential backoff
        let delay = reconnectDelay
        reconnectDelay = min(reconnectDelay * 2, maxReconnectDelay)
        reconnectTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await self?.connect()
        }
    }

    // MARK: - Ed25519 Handshake

    private func performHandshake() {
        // Handshake starts only when Gateway emits connect.challenge.
        // Keep this method to document that the connection is intentionally idle until challenged.
        DaemonLogger.shared.debug("OpenClaw", "WebSocket opened, awaiting connect.challenge")
    }

    private func markConnectedIfNeeded() {
        guard !isConnected else { return }
        isConnected = true
        reconnectDelay = 1
        self._onConnectionChanged?(true)
    }

    private struct StoredAppStoreIdentity: Codable {
        var privateKey: String
        var deviceId: String
        var deviceToken: String?
        var role: String?
        var scopes: [String]?
    }

    private static let appStoreIdentityService = "bound.serendipity.agent.deck.openclaw.identity"
    private static let appStoreIdentityAccount = "default"

    private func loadDeviceIdentity() -> Bool {
        do {
            let stored = try OpenClawDeviceIdentityStore.identityLock.withLock {
                try loadOrCreateStoredAppStoreIdentity()
            }
            guard let rawPrivateKey = Data(base64Encoded: stored.privateKey) else {
                throw NSError(domain: "OpenClawIdentityStore", code: 1, userInfo: [NSLocalizedDescriptionKey: "invalid stored private key"])
            }
            let privateKey = try Curve25519.Signing.PrivateKey(rawRepresentation: rawPrivateKey)
            let publicKeyRaw = privateKey.publicKey.rawRepresentation
            let deviceId = Data(SHA256.hash(data: publicKeyRaw)).hexString
            guard deviceId == stored.deviceId else {
                throw NSError(domain: "OpenClawIdentityStore", code: 2,
                              userInfo: [NSLocalizedDescriptionKey: "Stored identity mismatch. Reset pairing in Settings."])
            }
            deviceIdentity = DeviceIdentity(
                deviceId: deviceId,
                publicKeyBase64Url: publicKeyRaw.base64URLEncodedString(),
                privateKey: privateKey
            )
            if let token = stored.deviceToken, !token.isEmpty {
                deviceAuthToken = DeviceAuthToken(
                    token: token,
                    role: stored.role ?? defaultRole,
                    scopes: OpenClawApprovalRules.operatorScopes(granted: stored.scopes)
                )
            } else {
                deviceAuthToken = nil
            }
            DaemonLogger.shared.debug("OpenClaw", "App Store identity ready: \(String(deviceId.prefix(16)))...")
            return true
        } catch {
            deviceIdentity = nil
            deviceAuthToken = nil
            emitAuthStatus("auth_failed", requestId: nil, message: "OpenClaw identity unavailable")
            DaemonLogger.shared.error("OpenClaw App Store identity load failed: \(error)")
            return false
        }
    }

    private func loadOrCreateStoredAppStoreIdentity() throws -> StoredAppStoreIdentity {
        if let stored = try loadStoredAppStoreIdentity() {
            return stored
        }
        let privateKey = Curve25519.Signing.PrivateKey()
        let publicKeyRaw = privateKey.publicKey.rawRepresentation
        let stored = StoredAppStoreIdentity(
            privateKey: privateKey.rawRepresentation.base64EncodedString(),
            deviceId: Data(SHA256.hash(data: publicKeyRaw)).hexString,
            deviceToken: nil,
            role: defaultRole,
            scopes: OpenClawApprovalRules.defaultOperatorScopes
        )
        try saveStoredAppStoreIdentity(stored, creating: true)
        return stored
    }

    private func loadStoredAppStoreIdentity() throws -> StoredAppStoreIdentity? {
        var query = Self.appStoreKeychainQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: nil)
        }
        return try JSONDecoder().decode(StoredAppStoreIdentity.self, from: data)
    }

    private func saveStoredAppStoreIdentity(_ stored: StoredAppStoreIdentity, creating: Bool = false) throws {
        let data = try JSONEncoder().encode(stored)
        let query = Self.appStoreKeychainQuery()
        let status: OSStatus
        if creating {
            var attributes = query
            attributes[kSecValueData as String] = data
            attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(attributes as CFDictionary, nil)
        } else {
            status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        }
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: nil)
        }
    }

    private static func appStoreKeychainQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: appStoreIdentityService,
            kSecAttrAccount as String: appStoreIdentityAccount,
        ]
    }

    // MARK: - RPC

    func sendRPC(method: String, params: [String: Any]) {
        sendRPC(method: method, params: params, continuation: nil)
    }

    /// Capture the selected conversation before another Gateway event can change it.
    func enqueueDeckVoice(_ text: String, finished: @escaping @Sendable (Result<String, DeckVoiceError>) -> Void) {
        guard isConnected, let key = steeringSessionKey else { finished(.failure(.offline)); return }
        deckVoiceQueue.append(DeckDictation(key: key, text: text, finished: finished))
        if deckVoiceQueue.count == 1 { startDeckVoice() }
    }

    private func startDeckVoice() {
        guard let turn = deckVoiceQueue.first else { return }
        deckVoiceTimeout = Task {
            try? await Task.sleep(for: .seconds(600))
            guard !Task.isCancelled, deckVoiceQueue.first?.id == turn.id else { return }
            finishDeckVoice(.failure(.timedOut))
        }
        Task {
            guard deckVoiceQueue.first?.id == turn.id else { return }
            let ack = await rpcRequest(method: "chat.send", params: [
                "sessionKey": turn.key, "message": turn.text, "idempotencyKey": turn.id,
            ])
            guard deckVoiceQueue.first?.id == turn.id else { return }
            guard ack.ok, let run = ack.payload?["runId"] as? String, !run.isEmpty else {
                finishDeckVoice(.failure(.sendFailed))
                return
            }
            deckVoiceRun = run
            consumeDeckVoiceFinal()
        }
    }

    private func noteDeckVoice(_ payload: [String: Any]) {
        guard let turn = deckVoiceQueue.first, payload["sessionKey"] as? String == turn.key,
              let run = payload["runId"] as? String, !run.isEmpty,
              deckVoiceRun == nil || deckVoiceRun == run else { return }
        var snapshot = deckVoiceSnapshots[run] ?? VoiceChatSnapshot()
        if let text = Self.extractMessageText(payload) ?? (payload["response"] as? String), !text.isEmpty {
            snapshot.text = String(text.prefix(16000))
        }
        if let state = payload["state"] as? String, ["final", "error", "aborted"].contains(state) {
            snapshot.terminal = state
        }
        // An immediate final can precede the chat.send acknowledgement.
        if deckVoiceSnapshots.count >= 16, deckVoiceSnapshots[run] == nil, let old = deckVoiceSnapshots.keys.first {
            deckVoiceSnapshots.removeValue(forKey: old)
        }
        deckVoiceSnapshots[run] = snapshot
        consumeDeckVoiceFinal()
    }

    private func consumeDeckVoiceFinal() {
        guard let run = deckVoiceRun, let snapshot = deckVoiceSnapshots[run],
              let state = snapshot.terminal else { return }
        guard state == "final" else { finishDeckVoice(.failure(.interrupted)); return }
        if snapshot.text.isEmpty { finishDeckVoice(.failure(.emptyReply)) }
        else { finishDeckVoice(.success(snapshot.text)) }
    }

    private func finishDeckVoice(_ result: Result<String, DeckVoiceError>) {
        deckVoiceTimeout?.cancel()
        deckVoiceRun = nil
        deckVoiceSnapshots.removeAll()
        deckVoiceQueue.removeFirst().finished(result)
        startDeckVoice()
    }

    private func cancelDeckVoice() {
        deckVoiceTimeout?.cancel()
        deckVoiceRun = nil
        deckVoiceSnapshots.removeAll()
        let queued = deckVoiceQueue
        deckVoiceQueue.removeAll()
        for turn in queued { turn.finished(.failure(.offline)) }
    }

    // MARK: - Pending exec approval

    /// The approval the Gateway is blocked on, for the virtual
    /// `openclaw-gateway` session row. Without the question and options on that
    /// row, every deck falls back to "PERMIT? / answer in terminal" — and the
    /// Gateway session has no terminal to answer in. Whichever kind is ACTIVE
    /// (`activeApproval()` — the older of exec/plugin when both are pending).
    func currentPendingApproval() -> [String: Any]? {
        switch activeApproval() {
        case .exec(let prompt): return promptDict(prompt)
        case .plugin(let prompt): return pluginPromptDict(prompt)
        case nil: return nil
        }
    }

    /// Read the approvals the Gateway is already blocked on (both kinds) and
    /// surface the oldest of each. Called once per handshake.
    ///
    /// Only one of each kind is adopted: the Gateway blocks the agent (or the
    /// plugin caller) on each in turn, so the oldest is the one actually
    /// holding work up.
    private func adoptPendingApprovals() async {
        let response = await rpcRequest(method: "exec.approval.list", params: [:])
        if response.ok {
            let rows = Self.approvalListRows(response.payload) ?? []
            let sorted = rows.sorted {
                (($0["createdAtMs"] as? Double) ?? 0) < (($1["createdAtMs"] as? Double) ?? 0)
            }
            let nowMs = Date().timeIntervalSince1970 * 1000
            if let oldest = sorted.first(where: { OpenClawApprovalRules.parse($0, nowMs: nowMs) != nil }),
               let prompt = OpenClawApprovalRules.parse(oldest, nowMs: nowMs),
               prompt.id != pendingApproval?.id {
                setPendingApproval(prompt)
                DaemonLogger.shared.debug("OpenClaw", "adopted pending approval \(prompt.id) on connect")
                self._onEvent?([
                    "type": "gateway_approval",
                    "payload": oldest,
                    "prompt": promptDict(prompt),
                ])
            }
        }

        let pluginResponse = await rpcRequest(method: "plugin.approval.list", params: [:])
        if pluginResponse.ok {
            let rows = Self.approvalListRows(pluginResponse.payload) ?? []
            let sorted = rows.sorted {
                (($0["createdAtMs"] as? Double) ?? 0) < (($1["createdAtMs"] as? Double) ?? 0)
            }
            let nowMs = Date().timeIntervalSince1970 * 1000
            if let oldest = sorted.first(where: { OpenClawPluginApprovalRules.parse($0, nowMs: nowMs) != nil }),
               let prompt = OpenClawPluginApprovalRules.parse(oldest, nowMs: nowMs),
               prompt.id != pendingPluginApproval?.id {
                setPendingPluginApproval(prompt)
                DaemonLogger.shared.debug(
                    "OpenClaw", "adopted pending plugin approval \(prompt.id) on connect")
                self._onEvent?([
                    "type": "gateway_approval",
                    "payload": oldest,
                    "prompt": pluginPromptDict(prompt),
                ])
            }
        }
    }

    /// Install (or clear) the prompt every surface renders, and arm the watch
    /// that is the only thing able to close it when the Gateway says nothing.
    private func setPendingApproval(_ prompt: OpenClawApprovalPrompt?) {
        if pendingApproval?.id != prompt?.id { execInstance = UUID().uuidString }
        pendingApproval = prompt
        pendingApprovalWatch?.cancel()
        pendingApprovalWatch = nil
        guard prompt != nil else { return }
        pendingApprovalWatch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: Self.approvalReconcileNanoseconds)
                if Task.isCancelled { return }
                await self?.reconcilePendingApproval()
            }
        }
    }

    /// The approval went away without a decision — it expired, its run was
    /// cancelled, or the link dropped. The Gateway emits no
    /// `exec.approval.resolved` for any of those, so this is the only path that
    /// takes the prompt off the deck.
    private func abandonPendingApproval(reason: String) {
        guard let prompt = pendingApproval else { return }
        setPendingApproval(nil)
        DaemonLogger.shared.info(
            "OpenClaw: pending approval \(prompt.id) abandoned — \(reason)")
        var abandoned: [String: Any] = [
            "type": "gateway_approval_abandoned",
            "id": prompt.id,
            "reason": reason,
        ]
        if let survivor = survivingApprovalPrompt() { abandoned["survivor"] = survivor }
        _onEvent?(abandoned)
    }

    /// Ask the Gateway whether the displayed approval still exists.
    ///
    /// Only a READABLE answer that does not contain our id closes the prompt. A
    /// transport failure, a socket that is down, or a payload this cannot parse
    /// are all "no information" and leave it exactly where it is — a wrong
    /// "gone" discards a live approval the agent is still blocked on.
    ///
    /// The record's own expiry is checked on the same tick, because it is the
    /// one bound that still applies while the link is down.
    private func reconcilePendingApproval() async {
        guard let prompt = pendingApproval else { return }
        if let expiresAtMs = prompt.expiresAtMs,
           expiresAtMs <= Date().timeIntervalSince1970 * 1000 {
            abandonPendingApproval(reason: "Expired")
            return
        }
        guard isConnected, wsTask != nil else { return }
        let response = await rpcRequest(method: "exec.approval.list", params: [:])
        guard response.ok else { return }
        guard let rows = Self.approvalListRows(response.payload) else { return }
        if rows.contains(where: { ($0["id"] as? String) == prompt.id }) { return }
        // It may have been answered or replaced while we were asking.
        guard pendingApproval?.id == prompt.id else { return }
        abandonPendingApproval(reason: "No longer pending")
    }

    /// Rows of an `exec.approval.list` (or `plugin.approval.list`) answer, or
    /// nil when the payload cannot be read as one. Nil is not an empty list:
    /// "I could not read the answer" must never close a prompt.
    private static func approvalListRows(_ payload: Any?) -> [[String: Any]]? {
        if let list = payload as? [[String: Any]] { return list }
        if let dict = payload as? [String: Any], let list = dict["approvals"] as? [[String: Any]] {
            return list
        }
        return nil
    }

    // MARK: - Pending plugin approval (plugin.approval.*, issue #309)
    //
    // Mirrors the exec block above field-for-field: abandoned only by expiry,
    // reconcile-miss, resolve, or disconnect, never by a turn ending.

    /// Install (or clear) the plugin prompt every surface renders, and arm the
    /// watch that is the only thing able to close it when the Gateway says
    /// nothing.
    private func setPendingPluginApproval(_ prompt: OpenClawPluginApprovalPrompt?) {
        if pendingPluginApproval?.id != prompt?.id { pluginInstance = UUID().uuidString }
        pendingPluginApproval = prompt
        pendingPluginApprovalWatch?.cancel()
        pendingPluginApprovalWatch = nil
        guard prompt != nil else { return }
        pendingPluginApprovalWatch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: Self.approvalReconcileNanoseconds)
                if Task.isCancelled { return }
                await self?.reconcilePendingPluginApproval()
            }
        }
    }

    /// The plugin approval went away without a decision. The Gateway emits no
    /// `plugin.approval.resolved` for expiry/reconcile-miss, so this is the
    /// only path that takes the prompt off the deck for those.
    private func abandonPendingPluginApproval(reason: String) {
        guard let prompt = pendingPluginApproval else { return }
        setPendingPluginApproval(nil)
        DaemonLogger.shared.info(
            "OpenClaw: pending plugin approval \(prompt.id) abandoned — \(reason)")
        var abandoned: [String: Any] = [
            "type": "gateway_approval_abandoned",
            "id": prompt.id,
            "reason": reason,
        ]
        if let survivor = survivingApprovalPrompt() { abandoned["survivor"] = survivor }
        _onEvent?(abandoned)
    }

    /// Ask the Gateway whether the displayed plugin approval still exists.
    private func reconcilePendingPluginApproval() async {
        guard let prompt = pendingPluginApproval else { return }
        if let expiresAtMs = prompt.expiresAtMs,
           expiresAtMs <= Date().timeIntervalSince1970 * 1000 {
            abandonPendingPluginApproval(reason: "Expired")
            return
        }
        guard isConnected, wsTask != nil else { return }
        let response = await rpcRequest(method: "plugin.approval.list", params: [:])
        guard response.ok else { return }
        guard let rows = Self.approvalListRows(response.payload) else { return }
        if rows.contains(where: { ($0["id"] as? String) == prompt.id }) { return }
        guard pendingPluginApproval?.id == prompt.id else { return }
        abandonPendingPluginApproval(reason: "No longer pending")
    }

    /// Answer the pending approval from a device command (`select_option` /
    /// `respond`).
    ///
    /// This exists because the call sites used to forward the RAW device command
    /// as the RPC params — `{type:"select_option", index:0, sessionId:…}`, which
    /// carries no `decision` at all. The Gateway validates `decision` before it
    /// looks the id up, so every press came back INVALID_REQUEST and the
    /// approval stayed pending with nothing logged.
    ///
    /// Returns false when there is nothing pending or the press names no
    /// decision this request allows — an ambiguous press is dropped, never
    /// guessed into an approval.
    @discardableResult
    func submitApproval(instance: String, question: String, index: Int) -> Bool {
        guard let active = currentPendingApproval(),
              active["promptInstanceId"] as? String == instance,
              let live = active["question"] as? String, live.utf8.elementsEqual(question.utf8) else { return false }
        return resolvePendingApproval(command: ["type": "select_option", "index": index, "question": question])
    }

    @discardableResult
    func resolvePendingApproval(command: [String: Any]) -> Bool {
        // Route to whichever kind is ACTIVE — an exec approval and a plugin
        // approval can both be pending, and a press must land on the one the
        // device was actually DISPLAYING, never guessed at.
        switch activeApproval() {
        case .plugin(let prompt):
            return resolvePendingPluginApproval(prompt, command: command)
        case .exec(let prompt):
            return resolvePendingExecApproval(prompt, command: command)
        case nil:
            return false
        }
    }

    /// A device decision that names its approval (`permission_decision`).
    /// Resolves the ACTIVE approval only when `requestId` is that approval's own
    /// id; any other id resolves nothing. No surface puts an OpenClaw approval
    /// id on a row, so this is a defensive path, never the deck's.
    @discardableResult
    func resolvePendingApproval(requestId: String, decision: String) -> Bool {
        guard let activeId = activeApprovalId(), activeId == requestId else { return false }
        // Only the two params the resolve takes: the whole device command
        // dragged `type`/`requestId` along with a decision spelling the
        // Gateway does not accept.
        return resolvePendingApproval(command: ["type": "respond", "value": decision])
    }

    /// The id of the approval on display, exec or plugin.
    func activeApprovalId() -> String? {
        switch activeApproval() {
        case .exec(let prompt): return prompt.id
        case .plugin(let prompt): return prompt.id
        case nil: return nil
        }
    }

    /// Tests drive the event path a Gateway frame takes, without a socket.
    func receiveGatewayEventForTesting(_ rawEvent: String, payload: [String: Any]) {
        handleGatewayEvent(ADGatewayEventName(rawValue: rawEvent), rawEvent: rawEvent, payload: payload)
    }

    private func resolvePendingExecApproval(_ prompt: OpenClawApprovalPrompt, command: [String: Any]) -> Bool {
        let type = command["type"] as? String ?? ""
        let decision: ExecApprovalDecision?
        switch type {
        case "select_option":
            // A press must name the question it answers: a prompt the Gateway
            // has already moved past would otherwise apply this index to a
            // different command.
            if let echo = command["question"] as? String, !Self.approvalEchoMatches(prompt, echo) {
                DaemonLogger.shared.debug(
                    "OpenClaw", "select_option dropped: question echo does not match pending approval")
                return false
            }
            let index = command["index"] as? Int ?? -1
            decision = OpenClawApprovalRules.decision(forOptionIndex: index, in: prompt)
        case "respond":
            decision = OpenClawApprovalRules.decision(
                forRespondValue: command["value"] as? String ?? "", in: prompt)
        default:
            decision = nil
        }
        guard let decision else {
            DaemonLogger.shared.debug(
                "OpenClaw", "approval \(type) named no allowed decision — ignored")
            return false
        }
        // Await the answer rather than firing and forgetting. Two failures, two
        // outcomes: the Gateway naming this approval as unknown, expired or
        // already resolved IS the answer — the prompt is not answerable by
        // anyone and must come off the deck — while a transport failure tells us
        // nothing and leaves it up to press again.
        let instance = execInstance
        guard resolvingApprovals.insert(instance).inserted else { return false }
        Task {
            defer { resolvingApprovals.remove(instance) }
            guard execInstance == instance, pendingApproval?.id == prompt.id else { return }
            let response = await self.rpcRequest(
                method: "exec.approval.resolve",
                params: ["id": prompt.id, "decision": decision.rawValue])
            guard execInstance == instance else { return }
            self.handleApprovalResolveResponse(response, promptId: prompt.id, decision: decision.rawValue)
        }
        return true
    }

    private func resolvePendingPluginApproval(
        _ prompt: OpenClawPluginApprovalPrompt, command: [String: Any]
    ) -> Bool {
        let type = command["type"] as? String ?? ""
        let decision: ExecApprovalDecision?
        switch type {
        case "select_option":
            if let echo = command["question"] as? String, !Self.pluginApprovalEchoMatches(prompt, echo) {
                DaemonLogger.shared.debug(
                    "OpenClaw",
                    "select_option dropped: question echo does not match pending plugin approval")
                return false
            }
            let index = command["index"] as? Int ?? -1
            decision = OpenClawPluginApprovalRules.decision(forOptionIndex: index, in: prompt)
        case "respond":
            decision = OpenClawPluginApprovalRules.decision(
                forRespondValue: command["value"] as? String ?? "", in: prompt)
        default:
            decision = nil
        }
        guard let decision else {
            DaemonLogger.shared.debug(
                "OpenClaw", "plugin approval \(type) named no allowed decision — ignored")
            return false
        }
        let instance = pluginInstance
        guard resolvingApprovals.insert(instance).inserted else { return false }
        Task {
            defer { resolvingApprovals.remove(instance) }
            guard pluginInstance == instance, pendingPluginApproval?.id == prompt.id else { return }
            let response = await self.rpcRequest(
                method: "plugin.approval.resolve",
                params: ["id": prompt.id, "decision": decision.rawValue])
            guard pluginInstance == instance else { return }
            self.handlePluginApprovalResolveResponse(response, promptId: prompt.id, decision: decision.rawValue)
        }
        return true
    }

    private func handleApprovalResolveResponse(_ response: RPCResponse, promptId: String, decision: String) {
        if response.ok {
            // The RPC answer closes the wait even if the resolution push was lost.
            if pendingApproval?.id == promptId {
                handleGatewayEvent(.execApprovalResolved, rawEvent: nil, payload: ["id": promptId, "decision": decision])
            }
            return
        }
        DaemonLogger.shared.error(
            "OpenClaw: exec.approval.resolve failed: "
            + "\(response.error?["message"] as? String ?? "unknown")")
        guard pendingApproval?.id == promptId else { return }
        guard OpenClawApprovalRules.isApprovalGoneError(response.error) else { return }
        abandonPendingApproval(reason: "No longer pending")
    }

    private func handlePluginApprovalResolveResponse(_ response: RPCResponse, promptId: String, decision: String) {
        if response.ok {
            // The RPC answer closes the wait even if the resolution push was lost.
            if pendingPluginApproval?.id == promptId {
                handleGatewayEvent(.pluginApprovalResolved, rawEvent: nil, payload: ["id": promptId, "decision": decision])
            }
            return
        }
        DaemonLogger.shared.error(
            "OpenClaw: plugin.approval.resolve failed: "
            + "\(response.error?["message"] as? String ?? "unknown")")
        guard pendingPluginApproval?.id == promptId else { return }
        guard OpenClawApprovalRules.isApprovalGoneError(response.error) else { return }
        abandonPendingPluginApproval(reason: "No longer pending")
    }

    /// Truncation-tolerant echo compare. Devices cap the question they display,
    /// so an exact match would refuse every press from a small surface.
    /// Compares `.utf16` so the Swift and TS daemons cut at the same units.
    private static func approvalEchoMatches(_ prompt: OpenClawApprovalPrompt, _ echo: String) -> Bool {
        let a = Array(prompt.question.trimmingCharacters(in: .whitespacesAndNewlines).utf16)
        let b = Array(echo.trimmingCharacters(in: .whitespacesAndNewlines).utf16)
        if b.isEmpty { return true }
        let n = min(a.count, b.count)
        return Array(a.prefix(n)) == Array(b.prefix(n))
    }

    /// Compares against what was actually DISPLAYED (`[Plugin] <title>`), not
    /// the raw title — mirror of the Node adapter's fix for the same trap.
    private static func pluginApprovalEchoMatches(
        _ prompt: OpenClawPluginApprovalPrompt, _ echo: String
    ) -> Bool {
        let a = Array("[Plugin] \(prompt.question)".trimmingCharacters(in: .whitespacesAndNewlines).utf16)
        let b = Array(echo.trimmingCharacters(in: .whitespacesAndNewlines).utf16)
        if b.isEmpty { return true }
        let n = min(a.count, b.count)
        return Array(a.prefix(n)) == Array(b.prefix(n))
    }

    /// Wire form of a prompt — the same field names the Node daemon puts on the
    /// session row, so devices see one shape regardless of which daemon runs.
    private func promptDict(_ prompt: OpenClawApprovalPrompt) -> [String: Any] {
        var dict: [String: Any] = [
            "promptInstanceId": execInstance,
            "id": prompt.id,
            "question": prompt.question,
            "summary": prompt.summary,
            "command": prompt.command,
            "options": prompt.options.map {
                ["index": $0.index, "label": $0.label, "shortcut": $0.shortcut]
            },
        ]
        if let detail = prompt.detail { dict["detail"] = detail }
        if let cwd = prompt.cwd { dict["cwd"] = cwd }
        // Which OpenClaw session asked. `agent:main:main` (the chat on screen),
        // `agent:main:cron:<id>` and `agent:main:eval-…__r2` are wildly
        // different things to approve, and the row is pinned to the literal
        // "OpenClaw" for all three.
        if let sessionKey = prompt.sessionKey { dict["sessionKey"] = sessionKey }
        return dict
    }

    /// Wire form of a plugin prompt — same shape as `promptDict` (question /
    /// options / detail / sessionKey) so `DaemonServer`'s generic session-row
    /// builder needs no plugin-specific branch, but no `command` key (plugin
    /// approvals do not have one). The `[Plugin] ` prefix on `question` is
    /// what lets a user pressing Allow know WHICH kind of thing they are
    /// allowing — mirror of `bridge/src/openclaw-session.ts`'s label rule.
    private func pluginPromptDict(_ prompt: OpenClawPluginApprovalPrompt) -> [String: Any] {
        var dict: [String: Any] = [
            "promptInstanceId": pluginInstance,
            "id": prompt.id,
            "question": "[Plugin] \(prompt.question)",
            "options": prompt.options.map {
                ["index": $0.index, "label": $0.label, "shortcut": $0.shortcut]
            },
        ]
        if let detail = prompt.detail { dict["detail"] = detail }
        if let sessionKey = prompt.sessionKey { dict["sessionKey"] = sessionKey }
        return dict
    }

    /// Deck-switchable settings (#463) of the session the deck talks to — the
    /// `steeringSessionKey` that `chat.send` targets — read fresh from the
    /// Gateway row and `models.list`. Returns the wire `SessionSetting` list,
    /// or an error message when the Gateway could not be read.
    func querySessionSettings(targetSessionKey: String? = nil) async -> OpenClawSessionSettings.Read {
        // Snapshot before the first await. Post-write readback passes its fixed
        // target explicitly, so another session becoming newest cannot retarget it.
        let target = targetSessionKey ?? steeringSessionKey
        return await OpenClawSessionSettings.query(targetSessionKey: target) { request in
            await self.sessionSettingsRPC(request)
        }
    }

    /// `sessions.patch` on the deck's session; a nil value clears the override.
    /// Returns the Gateway's error message on refusal.
    func setSessionSetting(targetSessionKey: String, key: String, value: String?) async -> String? {
        return await OpenClawSessionSettings.set(targetSessionKey: targetSessionKey,
            activeSessionKey: steeringSessionKey, key: key, value: value) { request in
            await self.sessionSettingsRPC(request)
        }
    }

    private func sessionSettingsRPC(_ request: OpenClawSessionSettings.RPCRequest) async -> OpenClawSessionSettings.RPCReply {
        // Recheck on the actor immediately before sending. The injected
        // operation can resume on another executor after the initial guard.
        if request.method == "sessions.patch", request.params["key"] as? String != steeringSessionKey {
            return .init(ok: false, payload: nil, error: "OpenClaw session changed; query settings again")
        }
        let response = await rpcRequest(method: request.method, params: request.params,
            timeoutNanoseconds: UInt64(SessionSettingsRules.rpcTimeoutMs) * 1_000_000)
        return .init(ok: response.ok, payload: response.payload, error: Self.rpcErrorMessage(response.error))
    }

    private static func rpcErrorMessage(_ error: [String: Any]?) -> String? {
        (error?["message"] as? String) ?? (error?["code"] as? String)
    }

    private func rpcRequest(method: String, params: [String: Any], timeoutNanoseconds: UInt64? = nil) async -> RPCResponse {
        await withCheckedContinuation { continuation in
            sendRPC(method: method, params: params, continuation: continuation, timeoutNanoseconds: timeoutNanoseconds)
        }
    }

    private func sendRPC(
        method: String,
        params: [String: Any],
        continuation: CheckedContinuation<RPCResponse, Never>?,
        timeoutNanoseconds: UInt64? = nil
    ) {
        guard let wsTask, OpenClawGatewayTrust.authenticated(gatewaySession) else {
            DaemonLogger.shared.debug("OpenClaw", "Skipping RPC \(method): gateway socket is not connected")
            continuation?.resume(returning: RPCResponse(
                ok: false,
                payload: nil,
                error: ["code": "NOT_CONNECTED", "message": "gateway socket is not connected"]
            ))
            return
        }
        var resolvedParams = params
        switch method {
        case "chat.send":
            if resolvedParams["sessionKey"] == nil, let sessionKey = steeringSessionKey {
                resolvedParams["sessionKey"] = sessionKey
            }
            if resolvedParams["idempotencyKey"] == nil {
                resolvedParams["idempotencyKey"] = UUID().uuidString
            }
        case "chat.abort":
            if resolvedParams["sessionKey"] == nil, let sessionKey = steeringSessionKey {
                resolvedParams["sessionKey"] = sessionKey
            }
            // The running run id belongs to the activity key; scope the abort
            // to it only when that is the conversation the user is stopping.
            if resolvedParams["runId"] == nil, let runId = currentRunId,
               resolvedParams["sessionKey"] as? String == currentSessionKey {
                resolvedParams["runId"] = runId
            }
        case "exec.approval.resolve":
            // Direct callers (the held-gate `permission_decision` path) still
            // build their own params; only fill in what they left out. Device
            // presses go through `resolvePendingApproval(command:)` instead,
            // which is the only path that can map an index to a decision.
            if resolvedParams["id"] == nil, let pendingApprovalId {
                resolvedParams["id"] = pendingApprovalId
            }
            // A decision the Gateway does not recognize is rejected before the
            // id is even looked up, so normalize the legacy `allow`/`deny`
            // spellings through the SSOT instead of letting them leave as-is.
            // Never substitute a decision the user did not express: an
            // unmappable value is dropped and logged, not turned into a deny.
            let rawDecision = resolvedParams["decision"] as? String ?? ""
            if ExecApprovalDecision(rawValue: rawDecision) == nil {
                if let prompt = pendingApproval,
                   let mapped = OpenClawApprovalRules.decision(forRespondValue: rawDecision, in: prompt) {
                    resolvedParams["decision"] = mapped.rawValue
                } else {
                    DaemonLogger.shared.debug(
                        "OpenClaw",
                        "exec.approval.resolve dropped: '\(rawDecision)' is not a decision this approval allows")
                    continuation?.resume(returning: RPCResponse(
                        ok: false,
                        payload: nil,
                        error: ["code": "INVALID_DECISION", "message": "unsupported approval decision"]
                    ))
                    return
                }
            }
        default:
            break
        }

        if method == "sessions.messages.subscribe",
           resolvedParams["key"] == nil,
           let sessionKey = currentSessionKey {
            resolvedParams["key"] = sessionKey
        }

        let requestId = UUID().uuidString
        let frame: [String: Any] = [
            "type": "req",
            "id": requestId,
            "method": method,
            "params": resolvedParams,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: frame),
              let text = String(data: data, encoding: .utf8) else {
            DaemonLogger.shared.error("OpenClaw RPC \(method) serialization failed")
            continuation?.resume(returning: RPCResponse(
                ok: false,
                payload: nil,
                error: ["code": "SERIALIZATION_FAILED", "message": "Could not encode RPC frame"]
            ))
            return
        }
        pendingMethods[requestId] = PendingRPC(method: method, task: wsTask, continuation: continuation)
        let timeoutNanoseconds = timeoutNanoseconds ?? rpcResponseTimeoutNanoseconds(for: method)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: timeoutNanoseconds)
            guard !Task.isCancelled else { return }
            await self?.completeRPCTimeout(requestId: requestId)
        }
        wsTask.send(.string(text)) { error in
            if let error {
                DaemonLogger.shared.debug("OpenClaw", "RPC \(method) send failed: \(error)")
                Task { await self.completeRPCSendFailure(requestId: requestId, message: String(describing: error)) }
            }
        }
    }

    private func rpcResponseTimeoutNanoseconds(for method: String) -> UInt64 {
        method == "connect"
            ? connectRPCResponseTimeoutNanoseconds
            : standardRPCResponseTimeoutNanoseconds
    }

    private func completeRPCSendFailure(requestId: String, message: String) {
        guard let pending = pendingMethods.removeValue(forKey: requestId) else { return }
        pending.continuation?.resume(returning: RPCResponse(
            ok: false,
            payload: nil,
            error: ["code": "SEND_FAILED", "message": message]
        ))
    }

    private func completeRPCTimeout(requestId: String) {
        guard let pending = pendingMethods.removeValue(forKey: requestId) else { return }
        let code = pending.method == "connect" ? "CONNECT_TIMEOUT" : "RPC_TIMEOUT"
        DaemonLogger.shared.error("OpenClaw RPC '\(pending.method)' timed out waiting for response")
        pending.continuation?.resume(returning: RPCResponse(
            ok: false,
            payload: nil,
            error: ["code": code, "message": "Gateway did not answer before timeout"]
        ))
        if pending.method == "connect" {
            handleConnectTimeout(task: pending.task)
        }
    }

    private func handleConnectTimeout(task: URLSessionWebSocketTask?) {
        guard let task, let current = wsTask, task === current, !isStopping else { return }

        if disableDeviceAuthForNextConnect {
            DaemonLogger.shared.error("OpenClaw token-only connect timed out — reconnecting gateway adapter")
            emitAuthStatus(
                "connect_timeout",
                requestId: nil,
                message: "Gateway did not answer token-only connect before timeout"
            )
        } else {
            disableDeviceAuthForNextConnect = true
            reconnectDelay = 1
            DaemonLogger.shared.info("OpenClaw connect timed out — retrying without device auth")
            emitAuthStatus(
                "gateway_reachable",
                requestId: nil,
                message: "Gateway connect timed out; retrying without device auth"
            )
        }

        clientInitiatedCloseTask = task
        task.cancel(with: .goingAway, reason: nil)
    }

    /// Resolves and removes every pending RPC bound to `task`. Used at every
    /// task-replacement point so awaiting `sendRPC(...)` callers never dangle:
    /// (1) `connect()` cancelling the previous `wsTask` before installing a
    /// replacement, (2) `handleDisconnect` for the closing task whether it's
    /// the current `wsTask` or a stale one. Each continuation gets a synthetic
    /// `STALE_TASK` error so caller-side error handling treats the absence
    /// of a server response as an explicit failure rather than a hang.
    private func clearPendingRPCs(for task: URLSessionWebSocketTask, reason: String) {
        let toResolve = pendingMethods.filter { $0.value.task === task }
        guard !toResolve.isEmpty else { return }
        for (id, _) in toResolve {
            pendingMethods.removeValue(forKey: id)
        }
        DaemonLogger.shared.debug(
            "OpenClaw",
            "Clearing \(toResolve.count) pending RPC(s) for replaced/closed task: \(reason)"
        )
        for (_, pending) in toResolve {
            pending.continuation?.resume(returning: RPCResponse(
                ok: false,
                payload: nil,
                error: ["code": "STALE_TASK", "message": reason]
            ))
        }
    }

    private func sendConnectRequest(nonce: String) {
        guard !isStopping, wsTask != nil, !connectRequested,
              OpenClawGatewayTrust.authenticated(gatewaySession) else { return }
        connectRequested = true
        // Fallback suppresses device credentials, but the requested scopes
        // still retain the stored grant exactly, including an empty grant.
        // The shared default applies only when no device grant exists.
        let scopes = OpenClawApprovalRules.operatorScopes(granted: deviceAuthToken?.scopes)

        var params: [String: Any] = [
            "minProtocol": protocolVersion,
            "maxProtocol": protocolVersion,
            "client": [
                "id": clientId,
                "displayName": clientDisplayName,
                "version": AppMetadata.current.version,
                "platform": clientPlatform,
                "deviceFamily": clientDeviceFamily,
                "mode": clientMode,
            ],
            "role": defaultRole,
            "scopes": scopes,
            // `approvals` is not decorative: since openclaw 2026.9.x the
            // Gateway delivers `exec.approval.requested`/`resolved` (and the
            // plugin equivalents) only to connections whose handshake
            // advertises an approvals cap or a known approval-client id
            // (canDeliverApprovals). Without it the scopes above grant the
            // RPCs while the push events go only to the TUI/mobile apps, and
            // the daemon learns an approval exists solely through the
            // handshake catch-up — a PERM raised while the link stayed up
            // never reached any deck (measured 2026-09-19 against openclaw
            // 2026.9.4; mirrors the Node adapter).
            "caps": ["tool-events", "approvals"],
        ]

        // Pull in a rotated token from the bookmarked openclaw.json (if the
        // user granted file access during "Import token") before reading the
        // Keychain copy, so a changed gateway.auth.token reconnects cleanly.
        OpenClawGatewayTokenStore.refreshFromConfigBookmark()
        let sharedToken = OpenClawGatewayTokenStore.loadToken()

        // Default: attach device auth so dmPolicy=pairing Gateways can route to
        // the device-pair plugin (silent-drop otherwise). `buildDeviceAuth` signs
        // with `token=""` on first pairing.
        //
        // Exception: `disableDeviceAuthForNextConnect` is set when a previous
        // attempt got `DEVICE_AUTH_INVALID` while a shared token is configured —
        // i.e. Gateway is in shared-token-only mode and rejects unknown Ed25519
        // keys. Skip device auth on this attempt so the shared token alone
        // authenticates without forcing the user to manually pair in Web UI.
        // The flag is reset on adapter restart and on connected handshake.
        if !disableDeviceAuthForNextConnect,
           let device = buildDeviceAuth(nonce: nonce, requestScopes: scopes) {
            params["device"] = device
        }

        var auth: [String: Any] = [:]
        if let token = sharedToken, !token.isEmpty {
            auth["token"] = token
        }
        // Suppress deviceToken in fallback mode too. The Gateway just rejected
        // our device identity; re-sending any device-derived credential
        // (signature OR previously-issued deviceToken — same Ed25519 key behind
        // both) would earn another rejection. Token-only means the shared
        // token alone, with no device material in `params` or `auth`.
        if !disableDeviceAuthForNextConnect,
           let deviceToken = deviceAuthToken?.token, !deviceToken.isEmpty {
            auth["deviceToken"] = deviceToken
        }
        if !auth.isEmpty {
            params["auth"] = auth
        }

        // Wire-shape diagnostic — exact composition of every connect attempt.
        // Lets a single log tail prove which auth credentials were actually
        // attached, so a `gateway_reachable` stuck-state can be distinguished
        // between "fallback ran and Gateway silent-dropped token-only" vs
        // "fallback never ran and we kept resending device auth that the
        // Gateway already rejected." Token presence is logged as a boolean
        // only — never the value itself.
        let hasDeviceParam = params["device"] != nil
        let hasSharedToken = (auth["token"] as? String).map { !$0.isEmpty } ?? false
        let hasDeviceToken = (auth["deviceToken"] as? String).map { !$0.isEmpty } ?? false
        DaemonLogger.shared.error(
            "OpenClaw connect.RPC: fallback=\(disableDeviceAuthForNextConnect)" +
            " hasDevice=\(hasDeviceParam) hasSharedToken=\(hasSharedToken)" +
            " hasDeviceToken=\(hasDeviceToken) scopes=\(scopes.count)"
        )

        sendRPC(method: "connect", params: params)
    }

    private func requestSessionsList() {
        sendRPC(method: "sessions.list", params: [:])
    }

    private func startSessionsPolling() {
        sessionsPollTask?.cancel()
        sessionsPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(15))
                guard !Task.isCancelled else { break }
                await self?.requestSessionsList()
            }
        }
    }

    private func requestBaselineState() {
        sendRPC(method: "sessions.subscribe", params: [:])
        sendRPC(method: "health", params: [:])
        sendRPC(method: "system-presence", params: [:])
        Task { await requestInitialLogTail() }
    }

    private func applySessionsPayload(_ payload: [String: Any]) {
        guard let sessions = payload["sessions"] as? [[String: Any]], !sessions.isEmpty else {
            DaemonLogger.shared.debug("OpenClaw", "No sessions available")
            return
        }

        let sorted = sessions.sorted { lhs, rhs in
            let left = (lhs["updatedAt"] as? NSNumber)?.doubleValue ?? (lhs["updatedAt"] as? Double) ?? 0
            let right = (rhs["updatedAt"] as? NSNumber)?.doubleValue ?? (rhs["updatedAt"] as? Double) ?? 0
            return left > right
        }
        currentSessionKey = sorted.first?["key"] as? String
        // The newest key is often an eval run or a cron job; the deck talks to
        // the newest conversation (`agent:main:main` on a quiet day).
        steeringSessionKey = OpenClawSessionKeyRules.pickSteeringKey(
            sorted.compactMap { $0["key"] as? String }, mainSessionKey: gatewayMainSessionKey)
        DaemonLogger.shared.debug("OpenClaw", "Active session: \(currentSessionKey ?? "nil"); deck targets \(steeringSessionKey ?? "nil")")
        mainSessionModelKey = Self.mainSessionModelKey(from: sessions)
        emitResolvedModel()
        if let currentSessionKey {
            sendRPC(method: "sessions.messages.subscribe", params: ["key": currentSessionKey])
        }
    }

    private func buildDeviceAuth(nonce: String, requestScopes: [String]) -> [String: Any]? {
        guard let deviceIdentity else { return nil }
        let signedAt = Int(Date().timeIntervalSince1970 * 1000)
        let scopes = requestScopes.joined(separator: ",")

        let token = deviceAuthToken?.token ?? ""
        let payload = [
            "v3",
            deviceIdentity.deviceId,
            clientId,
            clientMode,
            defaultRole,
            scopes,
            String(signedAt),
            token,
            nonce,
            clientPlatform,
            clientDeviceFamily,
        ].joined(separator: "|")

        guard let signature = try? deviceIdentity.privateKey.signature(for: Data(payload.utf8)) else {
            DaemonLogger.shared.error("OpenClaw: device auth signing failed")
            return nil
        }

        return [
            "id": deviceIdentity.deviceId,
            "publicKey": deviceIdentity.publicKeyBase64Url,
            "signature": signature.base64URLEncodedString(),
            "signedAt": signedAt,
            "nonce": nonce,
        ]
    }

    private func validateHelloOk(_ payload: [String: Any]?) -> Bool {
        guard let payload else { return false }
        let protocolNumber = (payload["protocol"] as? NSNumber)?.intValue ?? payload["protocol"] as? Int
        if let kind = payload["type"] as? String, kind != "hello-ok" { return false }
        if payload["accepted"] as? Bool == false { return false }
        if let protocolNumber, protocolNumber != protocolVersion {
            return false
        }
        guard let features = payload["features"] as? [String: Any],
              let methods = features["methods"] as? [String] else {
            return true
        }
        let required = ["health", "models.list", "logs.tail", "sessions.list", "sessions.subscribe", "sessions.messages.subscribe"]
        return required.allSatisfy { methods.contains($0) }
    }

    private func persistHelloAuth(_ payload: [String: Any]?) {
        let requestedScopes = OpenClawApprovalRules.operatorScopes(granted: deviceAuthToken?.scopes)
        guard !disableDeviceAuthForNextConnect, let deviceIdentity,
              let grant = Self.deviceGrant(payload, requestedScopes: requestedScopes) else { return }

        do {
            try OpenClawDeviceIdentityStore.identityLock.withLock {
                guard var stored = try loadStoredAppStoreIdentity(),
                      stored.deviceId == deviceIdentity.deviceId,
                      stored.deviceToken == deviceAuthToken?.token,
                      OpenClawGatewayTrust.authenticated(gatewaySession) else { return }
                stored.deviceToken = grant.token
                stored.role = defaultRole
                stored.scopes = grant.scopes
                try saveStoredAppStoreIdentity(stored)
                deviceAuthToken = DeviceAuthToken(token: grant.token, role: defaultRole, scopes: grant.scopes)
            }
        } catch {
            DaemonLogger.shared.error("OpenClaw device token persist failed: \(error)")
        }
    }

    // Only a complete device grant can update the Keychain. Keep an explicitly
    // empty grant empty and never turn absent scopes into the default grant.
    nonisolated static func deviceGrant(
        _ payload: [String: Any]?, requestedScopes: [String]
    ) -> (token: String, scopes: [String])? {
        guard payload?["type"] as? String == "hello-ok",
              payload?["accepted"] as? Bool != false,
              let auth = payload?["auth"] as? [String: Any],
              let token = auth["deviceToken"] as? String, !token.isEmpty,
              auth["role"] as? String == "operator",
              let scopes = auth["scopes"] as? [String],
              Set(scopes).isSubset(of: Set(requestedScopes)) else { return nil }
        return (token, scopes)
    }

    private func classifyAuthFailure(
        errorCode: String?,
        error: [String: Any]?
    ) -> (status: String, requestId: String?, message: String?) {
        let details = error?["details"] as? [String: Any]
        let detailCode = (details?["code"] as? String ?? errorCode ?? "").uppercased()
        let requestId = details?["requestId"] as? String
            ?? details?["pendingRequestId"] as? String
            ?? details?["pairingRequestId"] as? String
        let message = error?["message"] as? String
        if detailCode.contains("PAIRING") || detailCode == "NOT_PAIRED" || detailCode == "DEVICE_IDENTITY_REQUIRED" {
            if let requestId, !requestId.isEmpty {
                return ("approval_pending", requestId, message)
            }
            return ("pairing_required", requestId, message)
        }
        if detailCode.contains("TOKEN_MISMATCH") {
            return ("token_mismatch", requestId, message)
        }
        if detailCode.contains("TOKEN_MISSING") || (message ?? "").localizedCaseInsensitiveContains("gateway token missing") {
            return ("gateway_token_missing", requestId, message)
        }
        if detailCode.contains("DEVICE_AUTH") {
            return ("device_auth_invalid", requestId, message)
        }
        if detailCode.contains("PROTOCOL") {
            return ("unsupported_protocol", requestId, message)
        }
        return ("auth_failed", requestId, message)
    }

    private func emitAuthStatus(_ status: String, requestId: String?, message: String?) {
        var event: [String: Any] = ["type": "gateway_auth", "status": status]
        if let requestId, !requestId.isEmpty { event["requestId"] = requestId }
        if let message, !message.isEmpty { event["message"] = message }
        _onEvent?(event)
    }

    /// Fetch the model catalog and emit it. A failure is never final while the
    /// adapter is alive: one retry ten seconds after connect (the previous
    /// shape) left the Gateway row without a model and every surface without a
    /// catalog for the connection's whole lifetime whenever both attempts
    /// landed under load (2026-09-11, Node daemon; same shape here).
    private func emitModelCatalog() async {
        catalogRetryTask?.cancel()
        catalogRetryTask = nil
        guard !isStopping else { return }
        let generation = catalogGeneration
        guard let (entries, defaultModel) = await fetchModelCatalog() else {
            guard !isStopping, generation == catalogGeneration else { return }
            let rung = min(catalogAttempt, Self.catalogRetryLadderSeconds.count - 1)
            let delay = Self.catalogRetryLadderSeconds[rung]
            catalogAttempt += 1
            // The first miss is routine; from the second on it earns a log line,
            // because until it succeeds no surface shows a model or a catalog.
            let line = "OpenClaw model catalog unavailable (models.list, attempt \(catalogAttempt)) — retrying in \(Int(delay))s"
            if catalogAttempt >= 2 { DaemonLogger.shared.info(line) } else { DaemonLogger.shared.debug("OpenClaw", line) }
            catalogRetryTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(delay))
                // `emitModelCatalog` re-checks `isStopping` on entry.
                guard !Task.isCancelled, let self else { return }
                await self.emitModelCatalog()
            }
            return
        }
        guard generation == catalogGeneration else { return }
        if catalogAttempt > 0 {
            DaemonLogger.shared.info("OpenClaw model catalog recovered after \(catalogAttempt) failed attempt(s): \(entries.count) models")
        }
        catalogAttempt = 0
        _onEvent?([
            "type": "model_catalog",
            "models": entries,
            "defaultModel": defaultModel as Any,
        ])
        modelDisplayNameByKey = entries.reduce(into: [:]) { names, entry in
            guard let key = entry["key"] as? String,
                  let name = entry["name"] as? String else { return }
            names[key] = name
        }
        explicitDefaultModelName = defaultModel
        emitResolvedModel()
    }

    private func fetchModelCatalog() async -> ([[String: Any]], String?)? {
        let response = await rpcRequest(method: "models.list", params: [:])
        guard response.ok, let payload = response.payload else {
            DaemonLogger.shared.debug("OpenClaw", "Model catalog RPC failed: \(response.error ?? [:])")
            return nil
        }
        return Self.projectModelCatalog(payload)
    }

    static func projectModelCatalog(_ payload: [String: Any]) -> ([[String: Any]], String?)? {
        guard let models = payload["models"] as? [[String: Any]] else { return nil }
        let entries = models.compactMap { model -> [String: Any]? in
            // Live Gateway shape: bare `id` + `provider`. Join them the way the
            // CLI `key` was (`zai/glm-5.3`, provider prefixed even when the id
            // carries a slash) — the form `mainSessionModelKey` is built in, so
            // the display-name lookup below actually matches. Node mirror:
            // bridge/src/openclaw-model-catalog.ts.
            let provider = Self.stringValue(model["provider"])
            let id = Self.stringValue(model["id"])
            let key = model["key"] as? String
                ?? (id.flatMap { id in provider.map { "\($0)/\(id)" } ?? id })
                ?? [model["provider"] as? String, model["name"] as? String].compactMap { $0 }.joined(separator: "/")
            let name = model["name"] as? String
                ?? model["title"] as? String
                ?? model["id"] as? String
                ?? key
            guard !key.isEmpty, !name.isEmpty else { return nil }
            let tags = model["tags"] as? [String] ?? []
            let missing = model["missing"] as? Bool ?? false
            let available = (model["available"] as? Bool ?? true) && !missing
            return [
                "key": key,
                "name": name,
                "role": Self.parseModelRole(tags: tags),
                "available": available,
            ]
        }
        // Never infer the configured model from catalog order. `models.list`
        // may omit the CLI-only default tag, and local models commonly sort
        // before the actual remote primary.
        let defaultModel = Self.explicitDefaultModelName(payload: payload, entries: entries)
        return (entries, defaultModel)
    }

    private func emitResolvedModel() {
        let sessionModel = mainSessionModelKey.map { modelDisplayNameByKey[$0] ?? $0 }
        let resolvedModel = explicitDefaultModelName ?? sessionModel
        _onEvent?([
            "type": "gateway_model",
            "modelName": resolvedModel.map { $0 as Any } ?? NSNull(),
        ])
    }

    static func mainSessionModelKey(from sessions: [[String: Any]]) -> String? {
        guard let main = sessions.first(where: {
            Self.stringValue($0["key"]) == "agent:main:main"
                || Self.stringValue($0["id"]) == "agent:main:main"
        }) else { return nil }

        let nested = main["model"] as? [String: Any]
        let model = Self.stringValue(main["model"])
            ?? Self.stringValue(main["modelId"])
            ?? Self.stringValue(nested?["id"])
            ?? Self.stringValue(nested?["name"])
        guard let model else { return nil }
        let provider = Self.stringValue(main["modelProvider"])
            ?? Self.stringValue(main["provider"])
            ?? Self.stringValue(nested?["provider"])
        if model.contains("/") { return model }
        guard let provider else { return model }
        return "\(provider)/\(model)"
    }

    static func explicitDefaultModelName(
        payload: [String: Any],
        entries: [[String: Any]]
    ) -> String? {
        let explicitDefaultKey = Self.stringValue(payload["defaultModel"])
            ?? Self.stringValue(payload["primaryModel"])
            ?? Self.stringValue(payload["default"])
        return explicitDefaultKey.flatMap { key in
            entries.first(where: { ($0["key"] as? String) == key })?["name"] as? String ?? key
        } ?? entries.first(where: { ($0["role"] as? String) == "default" })?["name"] as? String
    }

    private static func stringValue(_ value: Any?) -> String? {
        guard let text = value as? String else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func fetchHealthHasError() async -> Bool? {
        let response = await rpcRequest(method: "health", params: [:])
        guard response.ok, let payload = response.payload else {
            return nil
        }
        _onEvent?(["type": "gateway_health", "payload": payload])
        let verdict = GatewayHealthRules.resolve(payload)
        return verdict.known ? verdict.hasError : nil
    }

    private func requestInitialLogTail() async {
        let response = await rpcRequest(method: "logs.tail", params: ["limit": 80, "maxBytes": 64_000])
        guard response.ok,
              let payload = response.payload,
              let lines = payload["lines"] as? [String] else { return }
        // Backstop against unbounded growth under pathological reconnect
        // flapping — clearing risks one round of re-dupes, which the store's
        // 8s window then absorbs for lines replayed back-to-back.
        if replayedLogLines.count > 4096 { replayedLogLines.removeAll(keepingCapacity: true) }
        for line in lines {
            if replayedLogLines.contains(line.hashValue) { continue }
            replayedLogLines.insert(line.hashValue)
            guard let data = line.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: data),
                  let entry = BridgeLogStream.parseLogLine(json) else { continue }
            emitTimelineEntry(entry)
        }
    }

    /// Flatten a `session.message` `content` into display text.
    ///
    /// **`content` is a String for a user message and an ARRAY of typed blocks
    /// for anything else** (`{type:"text",text}`, `{type:"toolCall",…}`), so a
    /// lone `as? String` resolves user messages and silently yields nothing for
    /// every assistant one. Mirrors `messageText` in
    /// `bridge/src/apme/adapters/openclaw-hook.ts`.
    static func sessionMessageText(_ content: Any?) -> String {
        if let s = content as? String { return s }
        guard let blocks = content as? [[String: Any]] else { return "" }
        return blocks
            .filter { $0["type"] as? String == "text" }
            .compactMap { $0["text"] as? String }
            .joined()
    }

    private func emitTimelineEntry(fromSessionMessage payload: [String: Any]) {
        // The frame's top level is the session snapshot the Gateway spreads over
        // every `session.*` event — the message itself is nested. Reading
        // `payload["role"]`/`["text"]`/`["content"]` therefore never resolved
        // anything: `role` fell back to the literal "message" so the
        // `model_response` branch was unreachable, and the only text that ever
        // surfaced was a user message's plain-string `content`. Every assistant
        // frame flattened to "" and was dropped by the guard below, which read
        // as noise suppression while discarding 100% of real replies — the same
        // shape as the `session.tool` body bug this file fixed one function up.
        let message = payload["message"] as? [String: Any]
        var text = Self.sessionMessageText(message?["content"])
        if text.isEmpty { text = message?["text"] as? String ?? "" }
        let role = (message?["role"] as? String)?.lowercased() ?? "message"
        if role == "assistant" {
            var event: [String: Any] = [
                "type": "gateway_session_message", "role": role,
                "response": String(text.prefix(10_000)),
            ]
            if let model = message?["model"] as? String { event["model"] = model }
            if let provider = message?["provider"] as? String { event["provider"] = provider }
            if let usage = message?["usage"] as? [String: Any] { event["usage"] = usage }
            self._onEvent?(event)
        }
        guard !text.isEmpty else { return }
        // Mirror the chat-event path: cap `detail` (cron/instruction prompts can be
        // multi-KB blobs of shell-verb text) and flag scheduled turns `automated`
        // so the dashboard can dim/collapse the raw prompt instead of surfacing it.
        let isCron = role != "assistant"
            && text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("[cron:")
        let raw = isCron ? DaemonTimelineStore.summarizeOpenClawCronPrompt(text) : String(text.prefix(200))
        let detail = isCron ? nil : String(text.prefix(1000))
        // The message carries its own stamp; the frame does not (`payload["ts"]`
        // is absent — the parity fixture asserts it). Stamping from the frame
        // would date every row at DELIVERY time instead of when it happened.
        let stampedMs = (message?["timestamp"] as? NSNumber)?.doubleValue
        let entry = DaemonTimelineEntry(
            ts: stampedMs ?? Self.payloadTimestamp(payload),
            type: role == "assistant" ? "model_response" : "model_call",
            raw: raw,
            detail: detail,
            approvalId: nil,
            status: nil,
            agentType: "openclaw",
            repeatCount: nil,
            automated: isCron ? true : nil,
            runId: currentRunId,
            summaryKind: isCron ? "heuristic" : nil
        )
        emitTimelineEntry(entry)
    }

    /// Extract assistant text from the Gateway chat message structure:
    /// `payload.message = { role, content: [{ type: "text", text }] }`.
    /// Mirror of the Node adapter's `extractMessageText` — keep the two in
    /// sync when the Gateway message schema moves.
    static func extractMessageText(_ payload: [String: Any]) -> String? {
        guard let message = payload["message"] as? [String: Any],
              let content = message["content"] as? [[String: Any]] else { return nil }
        let texts = content.compactMap { part -> String? in
            guard part["type"] as? String == "text",
                  let text = part["text"] as? String, !text.isEmpty else { return nil }
            return text
        }
        return texts.isEmpty ? nil : texts.joined()
    }

    /// Resolve a session.tool payload's tool name, returning nil if every
    /// candidate (top-level + nested) is absent / NSNull. Exposed as a
    /// static helper so the placeholder-row drop predicate is testable
    /// without spinning up a full adapter actor.
    static func resolveToolName(_ payload: [String: Any]) -> String? {
        let nested = sessionToolBody(payload)
        return firstJSONValue([
            payload["name"], payload["tool"], payload["toolName"],
            nested?["name"], nested?["tool"],
        ]) as? String
    }

    /// The sub-object a `session.tool` frame actually carries its tool facts
    /// in.
    ///
    /// **`data` is the real one**, and it was missing here. The Gateway builds
    /// this frame as `{...agentEvent, sessionKey, …sessionSnapshot}` where the
    /// agent event is `{runId, stream:"tool", seq, ts, data}` and `data` is
    /// `{phase, name, toolCallId, args, result, isError}`
    /// (`openclaw/dist/server-chat-wgxNCdC3.js`). Looking only at
    /// `message`/`item`/`call` and the top level meant every real frame
    /// resolved no name, no input and no output — so
    /// `isPlaceholderOnlySessionTool` reported true and the row was dropped as
    /// noise. The adapter subscribed, received the frames, and discarded all of
    /// them; the drop even made the loss look deliberate. Measured 2026-08-23
    /// against a live Gateway. The legacy keys stay ahead of nothing and behind
    /// nothing — they simply never match a real frame.
    private static func sessionToolBody(_ payload: [String: Any]) -> [String: Any]? {
        payload["data"] as? [String: Any]
            ?? payload["message"] as? [String: Any]
            ?? payload["item"] as? [String: Any]
            ?? payload["call"] as? [String: Any]
    }

    /// The tool's own phase, which is NOT the frame's top-level `status`.
    /// That top-level field belongs to the session snapshot the Gateway
    /// spreads over every `session.*` frame — reading it labelled a finished
    /// tool with whatever the SESSION was doing.
    static func resolveToolStatus(_ payload: [String: Any]) -> String? {
        let nested = sessionToolBody(payload)
        if let phase = firstJSONValue([nested?["phase"]]) as? String, !phase.isEmpty {
            // `error` is a TERMINAL phase and must be classified with the other
            // two, not returned verbatim. Node treats all three as terminal
            // (`openclaw-hook.ts`), so leaving it out here made the identical
            // frame read `error` on this daemon and `success` on the other —
            // and the two take turns owning `timeline.json`.
            if phase == "result" || phase == "end" || phase == "error" {
                return (nested?["isError"] as? Bool) == true || phase == "error"
                    ? "error" : "success"
            }
            // Any other phase is still running. Never return the wire word
            // itself: `status` is a rendered field with its own vocabulary, and
            // a future Gateway phase would leak into the UI verbatim.
            return "running"
        }
        return firstJSONValue([
            payload["status"], payload["state"], nested?["status"],
        ]) as? String
    }

    /// True when a session.tool payload carries zero user-visible signal —
    /// no name (would fall back to the literal "tool" placeholder), no
    /// input, no output. The producer guard in
    /// `emitTimelineEntry(fromSessionTool:)` calls this to drop such rows
    /// at source so they never reach disk, broadcast, or APME hook
    /// routing.
    static func isPlaceholderOnlySessionTool(_ payload: [String: Any]) -> Bool {
        let name = resolveToolName(payload)
        return name == nil
            && resolveToolInput(payload) == nil
            && resolveToolOutput(payload) == nil
    }

    static func resolveToolInput(_ payload: [String: Any]) -> Any? {
        let nested = sessionToolBody(payload)
        return firstJSONValue([
            payload["input"], payload["arguments"], payload["args"],
            payload["tool_input"],
            nested?["args"], nested?["input"], nested?["arguments"],
        ])
    }

    static func resolveToolOutput(_ payload: [String: Any]) -> Any? {
        let nested = sessionToolBody(payload)
        return firstJSONValue([
            payload["output"], payload["result"], payload["error"],
            nested?["result"], nested?["output"], nested?["error"],
        ])
    }

    private func emitTimelineEntry(fromSessionTool payload: [String: Any]) {
        if Self.sessionToolBody(payload)?["phase"] as? String == "update" { return }
        // Resolve tool name and remember whether we hit the literal "tool"
        // fallback so the placeholder guard below can drop rows that carry
        // zero useful signal.
        let resolvedName = Self.resolveToolName(payload)
        let toolName = resolvedName ?? "tool"
        let status = Self.resolveToolStatus(payload)
        // Include tool input summary in detail so the timeline row shows what
        // the tool was actually called with, not just its name.
        //
        // `??` short-circuits on `Optional.some(NSNull())`, so a JSON
        // `"input": null` payload would still "succeed" the first
        // candidate and propagate NSNull downstream. `Self.firstJSONValue`
        // unwraps NSNull as absent, so the fallback chain skips past
        // explicit-null fields the way the field-not-present case does.
        let input = Self.resolveToolInput(payload)
        let output = Self.resolveToolOutput(payload)
        // Placeholder-only row drop. When OpenClaw upstream sends a
        // session.tool event with no usable name and no input/output, the
        // resulting timeline row is "tool · running" / "tool · complete"
        // with an empty detail — pure noise that pushes real chat/turn
        // rows off the visible window. Drop at source so the noise
        // never reaches disk, broadcast, or APME hook routing. Mirrors
        // `Self.isPlaceholderOnlySessionTool(_:)` (the testable predicate).
        //
        // Real tool calls (e.g. `name="shell"` + `input={command:...}`)
        // still pass through because either `resolvedName` is non-nil or
        // `input`/`output` carries content.
        if resolvedName == nil, input == nil, output == nil {
            return
        }
        var detailParts: [String] = []
        if let status { detailParts.append("status: \(status)") }
        if let inputSummary = Self.compactDebugValue(input, max: 600) {
            detailParts.append("input: \(inputSummary)")
        }
        if let outputSummary = Self.compactDebugValue(output, max: 600) {
            detailParts.append("output: \(outputSummary)")
        }
        let detail: String? = detailParts.joined(separator: "\n").nonEmpty
        let raw = [toolName, status].compactMap { $0 }.joined(separator: " · ")
        let entry = DaemonTimelineEntry(
            ts: Self.payloadTimestamp(payload),
            type: "tool_exec",
            raw: String(raw.prefix(200)),
            detail: detail,
            approvalId: nil,
            status: status,
            agentType: "openclaw",
            repeatCount: nil,
            automated: nil,
            runId: currentRunId
        )
        // Expose structured tool fields alongside the placeholder `raw` so
        // downstream consumers (DaemonServer → APME hook → steps table)
        // get the real tool name + input/output instead of parsing
        // "{name} · {status}" out of `raw`. Without these the steps table
        // was capturing tool_name="tool" placeholder and an empty payload,
        // making OpenClaw runs uneval­uable on the dashboard and in APME.
        //
        // `firstJSONValue` upstream already strips NSNull, so `input` /
        // `output` are guaranteed nil-or-value here — preventing an
        // `output: null` JSON payload from leaking through as a
        // non-nil `Optional.some(NSNull())` extras value that the router
        // would then mis-classify as "has output → tool_end".
        var extras: [String: Any] = ["toolName": toolName]
        if let input, JSONSerialization.isValidJSONObject(["v": input]) {
            extras["toolInput"] = input
        } else if let inputSummary = Self.compactDebugValue(input, max: 4000) {
            extras["toolInput"] = inputSummary
        }
        if let output, JSONSerialization.isValidJSONObject(["v": output]) {
            extras["toolOutput"] = output
        } else if let outputSummary = Self.compactDebugValue(output, max: 4000) {
            extras["toolOutput"] = outputSummary
        }
        emitTimelineEntry(entry, extras: extras)
    }

    /// Walk an ordered list of `Any?` candidates and return the first one
    /// that is genuinely present — neither Swift `nil` (key absent) nor a
    /// JSON-decoded `NSNull` placeholder (key present with explicit
    /// `null`). `??` alone treats `Optional.some(NSNull())` as "set" and
    /// short-circuits the fallback chain, which is exactly the bug Codex
    /// flagged for tool routing.
    private static func firstJSONValue(_ candidates: [Any?]) -> Any? {
        for c in candidates {
            guard let v = c else { continue }
            if v is NSNull { continue }
            return v
        }
        return nil
    }

    private func emitTimelineEntry(_ entry: DaemonTimelineEntry, extras: [String: Any] = [:]) {
        var entryDict: [String: Any] = [
            "ts": entry.ts,
            "type": entry.type,
            "raw": entry.raw,
        ]
        if let detail = entry.detail { entryDict["detail"] = detail }
        if let approvalId = entry.approvalId { entryDict["approvalId"] = approvalId }
        if let status = entry.status { entryDict["status"] = status }
        if let agentType = entry.agentType { entryDict["agentType"] = agentType }
        if let repeatCount = entry.repeatCount { entryDict["repeatCount"] = repeatCount }
        if let automated = entry.automated { entryDict["automated"] = automated }
        if let runId = entry.runId { entryDict["runId"] = runId }
        if let summaryKind = entry.summaryKind { entryDict["summaryKind"] = summaryKind }
        // Attribution parity with the Node daemon's enrichGatewayTimelineEntry:
        // this adapter is OpenClaw-only wiring, so rows may default their
        // projectName instead of shipping bare and degrading to the agent-tag
        // fallback prefix on every client.
        entryDict["projectName"] = entry.projectName ?? "OpenClaw"
        if let sessionId = entry.sessionId { entryDict["sessionId"] = sessionId }
        if let startedAt = entry.startedAt { entryDict["startedAt"] = startedAt }
        if let endedAt = entry.endedAt { entryDict["endedAt"] = endedAt }
        // Out-of-band keys (e.g. structured tool name/input/output) that
        // aren't part of the canonical `DaemonTimelineEntry` schema but
        // the immediate consumer (DaemonServer's gateway_timeline_entry
        // handler) needs for APME wiring. WS clients that don't recognize
        // these keys ignore them.
        for (k, v) in extras { entryDict[k] = v }
        if liveTimelineEvent && extras["liveProjection"] as? Bool != true
            && ["model_call", "model_response", "tool_exec", "chat_start", "chat_response", "chat_end", "error"].contains(entry.type) {
            entryDict["timelineHidden"] = true
        }
        _onEvent?([
            "type": "gateway_timeline_entry",
            "entry": entryDict,
        ])
    }

    private static func compactDebugValue(_ value: Any?, max: Int) -> String? {
        guard let value else { return nil }
        let text: String
        if JSONSerialization.isValidJSONObject(value),
           let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            text = json
        } else {
            text = String(describing: value)
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return trimmed.count > max ? String(trimmed.prefix(max - 1)) + "…" : trimmed
    }

    private static func payloadTimestamp(_ payload: [String: Any]) -> Double {
        if let ts = payload["ts"] as? NSNumber { return ts.doubleValue }
        if let ts = payload["ts"] as? Double { return ts }
        if let ts = payload["timestamp"] as? NSNumber { return ts.doubleValue }
        return Date().timeIntervalSince1970 * 1000
    }

    private static func parseModelRole(tags: [String]) -> String {
        if tags.contains("default") { return "default" }
        for tag in tags {
            if let suffix = tag.split(separator: "#").last, tag.hasPrefix("fallback#") {
                return "fallback-\(suffix)"
            }
        }
        return "configured"
    }
}

private extension Data {
    var hexString: String {
        map { String(format: "%02x", $0) }.joined()
    }

    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
#endif
