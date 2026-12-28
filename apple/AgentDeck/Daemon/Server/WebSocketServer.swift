#if os(macOS)
// WebSocketServer.swift — Unified HTTP + WebSocket server on a single port
// Raw TCP listener with protocol detection: WS upgrade or plain HTTP

import Foundation
import Network
import CryptoKit

/// A unified server handling both HTTP requests and WebSocket connections on one port.
/// Also advertises Bonjour service for mDNS discovery.
actor WebSocketServer {
    /// All NW I/O (accept, receive, send completions, pong replies, frame
    /// parsing) runs here — NOT on .main. The daemon shares its process with
    /// the SwiftUI dashboard, and a busy layout pass on the main queue starved
    /// send completions and pong replies (clients timed out → reconnect churn;
    /// `_inFlightSends` pinned at the cap because completions never drained).
    /// Serial, so the listener ResumeGate and per-connection frame parsers
    /// stay race-free exactly as they did under .main.
    static let ioQueue = DispatchQueue(label: "dev.agentdeck.ws.io", qos: .userInitiated)

    private var listener: NWListener?
    /// The port `listener` was started on: a page this daemon serves carries it
    /// in its `Origin`, which is how its upgrade is told from another page's.
    private var listeningPort: UInt16 = 0
    private var connections = Set<WebSocketConnection>()
    private var broadcastHooks: [@Sendable (Data) -> Void] = []

    var onCommand: (@Sendable ([String: Any], WebSocketConnection) -> Void)?
    var onClientConnect: (@Sendable (WebSocketConnection) -> Void)?
    var onClientDisconnect: (@Sendable (WebSocketConnection) -> Void)?
    var onListenerFailed: (@Sendable (Error) -> Void)?

    var clientCount: Int { connections.count }
    private var externalClientCountProvider: (@Sendable () async -> Int)?

    func setExternalClientCountProvider(_ provider: @escaping @Sendable () async -> Int) {
        externalClientCountProvider = provider
    }

    /// Total client count including external connections (ESP32 serial)
    func hasClients() async -> Bool {
        if !connections.isEmpty { return true }
        if let provider = externalClientCountProvider {
            return await provider() > 0
        }
        return false
    }

    // HTTP handler delegation
    private var httpHandler: HTTPServer?

    // Bonjour service
    private var bonjourService: NWListener.Service?

    func setCommandHandler(_ handler: @escaping @Sendable ([String: Any], WebSocketConnection) -> Void) {
        onCommand = handler
    }
    func setConnectHandler(_ handler: @escaping @Sendable (WebSocketConnection) -> Void) {
        onClientConnect = handler
    }
    func setDisconnectHandler(_ handler: @escaping @Sendable (WebSocketConnection) -> Void) {
        onClientDisconnect = handler
    }
    func setListenerFailedHandler(_ handler: @escaping @Sendable (Error) -> Void) {
        onListenerFailed = handler
    }

    /// Set the HTTP server to delegate plain HTTP requests to
    func setHTTPHandler(_ handler: HTTPServer) {
        self.httpHandler = handler
    }

    /// Set Bonjour service for mDNS advertisement (call before start)
    func setBonjourService(_ service: NWListener.Service) {
        self.bonjourService = service
    }

    /// Re-advertise Bonjour service after system wake (mDNSResponder may have stale state)
    func republishBonjour() {
        guard let listener, let service = bonjourService else { return }
        DaemonLogger.shared.info("Re-publishing Bonjour service after wake")
        listener.service = nil
        // Brief delay then re-set with retry logic
        Task {
            try? await Task.sleep(for: .milliseconds(500))
            self.listener?.service = service

            // Verify and retry with exponential backoff (1s, 2s, 4s)
            let retryDelays: [UInt64] = [1, 2, 4]
            for (attempt, delaySec) in retryDelays.enumerated() {
                try? await Task.sleep(for: .seconds(1))
                if self.listener?.service != nil {
                    DaemonLogger.shared.debug("mDNS", "Bonjour service re-registered")
                    return
                }
                DaemonLogger.shared.debug("mDNS", "Bonjour re-publish retry \(attempt + 1)/\(retryDelays.count)")
                try? await Task.sleep(for: .seconds(delaySec))
                self.listener?.service = service
            }

            // Final check
            try? await Task.sleep(for: .seconds(1))
            if self.listener?.service != nil {
                DaemonLogger.shared.debug("mDNS", "Bonjour service re-registered after retry")
            } else {
                DaemonLogger.shared.error("Bonjour service re-publish failed after \(retryDelays.count) retries")
            }
        }
    }

    // MARK: - Lifecycle

    /// Start the listener and wait until it reaches `.ready` (success) or `.failed`/`.cancelled` (throws).
    /// The `stateUpdateHandler` stays installed so post-bind failures still route to `onListenerFailed`.
    /// - Parameter loopbackOnly: bind `127.0.0.1` instead of all interfaces
    ///   (enterprise posture — see `DaemonPosture`). The caller is responsible
    ///   for not attaching a Bonjour service to a loopback-bound listener.
    func start(port: UInt16, loopbackOnly: Bool = false, startupTimeout: TimeInterval = 10) async throws {
        try Task.checkCancellation()
        let params = NWParameters.tcp  // Raw TCP — no WebSocket protocol layer
        params.allowLocalEndpointReuse = true  // SO_REUSEADDR — allows rebind after TIME_WAIT/crash
        guard let nwPort = NWEndpoint.Port(rawValue: port) else {
            throw NSError(domain: "WebSocketServer", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid port \(port)"])
        }
        let listener: NWListener
        if loopbackOnly {
            // The port rides requiredLocalEndpoint; passing `on:` as well would
            // hand NWListener two port sources to disagree about.
            params.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: nwPort)
            listener = try NWListener(using: params)
        } else {
            listener = try NWListener(using: params, on: nwPort)
        }
        // An assignment must not orphan a live listener. A STARTED NWListener is
        // retained by Network.framework until it is cancelled, and its
        // `newConnectionHandler` holds this server weakly — so a replaced
        // listener keeps its port bound for the life of the process and accepts
        // connections that then reach a nil `self` and are answered for nobody
        // (#306, observed on a different path: `*:9121 (LISTEN)` with six
        // `CLOSE_WAIT` sockets in a client-mode app, inside the session-bridge
        // range 9121-9139). `stop()` only ever cancels the CURRENT one.
        self.listener?.cancel()
        self.listener = listener
        self.listeningPort = port

        // Attach Bonjour service for mDNS discovery
        if let service = bonjourService {
            listener.service = service
        }

        let failedHandler = onListenerFailed
        // stateUpdateHandler fires on ioQueue (serial); ResumeGate is only touched there.
        let gate = ResumeGate()
        // An unsuccessful attempt must leave no listener assigned, including
        // cancellation racing with `.ready`. Clean up only this attempt's
        // listener so a replacement's assignment remains intact.
        do {
            try await withTaskCancellationHandler {
                try Task.checkCancellation()
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                    // Network.framework can remain in .waiting indefinitely.
                    // A deadline must release the failed listener too, so the
                    // caller can finish its bounded startup/fallback decision.
                    let deadline = DispatchWorkItem {
                        guard gate.tryResume() else { return }
                        listener.stateUpdateHandler = nil
                        listener.cancel()
                        cont.resume(throwing: WebSocketServerError.listenerTimedOut)
                    }
                    listener.stateUpdateHandler = { state in
                        switch state {
                        case .ready:
                            if gate.tryResume() {
                                DaemonLogger.shared.info("Server listening on port \(port) (HTTP + WebSocket + mDNS)")
                                cont.resume()
                            }
                        case .failed(let error):
                            DaemonLogger.shared.error("Server listener failed: \(error)")
                            if gate.tryResume() {
                                cont.resume(throwing: error)
                            } else {
                                // Post-bind failure — route to external handler for teardown/retry.
                                failedHandler?(error)
                            }
                        case .cancelled:
                            if gate.tryResume() {
                                cont.resume(throwing: WebSocketServerError.listenerCancelled)
                            }
                        default:
                            break
                        }
                    }

                    listener.newConnectionHandler = { [weak self, weak listener] nwConn in
                        guard let self, let listener else {
                            nwConn.forceCancel()
                            return
                        }
                        Task { await self.handleNewConnection(nwConn, from: listener) }
                    }

                    gate.armDeadline(deadline)
                    Self.ioQueue.asyncAfter(deadline: .now() + max(0, startupTimeout), execute: deadline)
                    listener.start(queue: Self.ioQueue)
                }
                // Cancellation can race with `.ready`; do not report that bind as a
                // successful startup after the caller has already stopped the attempt.
                try Task.checkCancellation()
            } onCancel: {
                // NWListener cancellation drives `.cancelled`, which resumes the
                // continuation even when the listener never reached `.ready`.
                listener.cancel()
            }
        } catch {
            listener.cancel()
            if self.listener === listener { self.listener = nil }
            throw error
        }
    }

    func reauthenticateClients(includeHTTP: Bool = false) {
        for conn in Array(connections) { conn.close(force: true) }
        connections.removeAll()
        if includeHTTP {
            for conn in acceptedConnections.values { conn.forceCancel() }
            acceptedConnections.removeAll()
        }
    }

    func stop() {
        let listener = self.listener
        self.listener = nil
        listener?.cancel()
        connections.removeAll()
        // Covers upgraded WebSockets and all HTTP/SSE sockets, including
        // connections already closing that are no longer in the broadcast set.
        for conn in acceptedConnections.values { conn.forceCancel() }
        acceptedConnections.removeAll()
    }

    /// Every socket this listener has accepted, WebSocket or not.
    ///
    /// `connections` above holds only UPGRADED WebSockets — right for
    /// broadcasting, wrong for teardown. This one listener also serves plain
    /// HTTP on the same port (hook POSTs, dashboard polls, and the long-lived
    /// SSE stream routes), and those sockets were tracked nowhere at all: they
    /// outlived `stop()` and, because a socket's local port stays reserved while
    /// it is open, they kept port 9120 bound for as long as the app ran.
    ///
    /// That is what made the stand-down handover unwinnable — `agentdeck daemon
    /// start` waited, saw EADDRINUSE with `lsof` showing only ESTABLISHED
    /// sockets owned by the app, gave up, and the app took its own port back
    /// (2026-08-06, three consecutive runs).
    private var acceptedConnections: [ObjectIdentifier: NWConnection] = [:]

    private func trackAccepted(_ conn: NWConnection) {
        let key = ObjectIdentifier(conn)
        acceptedConnections[key] = conn
        // Self-eviction, so the map tracks live sockets rather than growing for
        // the daemon's lifetime — these are cancelled from a dozen places
        // (upgrade failures, malformed requests, client hang-ups) and none of
        // them can be expected to remember to deregister.
        conn.stateUpdateHandler = { [weak self] state in
            switch state {
            case .cancelled, .failed:
                Task { await self?.untrackAccepted(key) }
            default:
                break
            }
        }
    }

    private func untrackAccepted(_ key: ObjectIdentifier) {
        acceptedConnections.removeValue(forKey: key)
    }

    // MARK: - Connection Detection

    private func handleNewConnection(_ nwConn: NWConnection, from listener: NWListener) {
        guard self.listener === listener else {
            nwConn.forceCancel()
            return
        }
        accept(nwConn, ownerSocket: false)
    }

    func handleOwnerConnection(_ connection: NWConnection) {
        guard listener != nil else { connection.forceCancel(); return }
        accept(connection, ownerSocket: true)
    }

    private func accept(_ nwConn: NWConnection, ownerSocket: Bool) {
        trackAccepted(nwConn)
        nwConn.start(queue: Self.ioQueue)

        // Read the first bytes, then finish the HTTP request framing before
        // protocol detection. Codex OTel POSTs can be hundreds of KB; handing
        // only the first 65 KB to HTTPServer truncates JSON bodies. WebSocket
        // upgrades are still HTTP requests with no body, so this also handles
        // split upgrade headers correctly.
        nwConn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, error in
            guard let data, error == nil else {
                nwConn.cancel()
                return
            }
            HTTPServer.receiveFullRequest(on: nwConn, accumulated: data) { [weak self] requestData in
                guard let requestData else {
                    nwConn.cancel()
                    return
                }
                Task { await self?.handleAcceptedRequest(nwConn, data: requestData, ownerSocket: ownerSocket) }
            }
        }
    }

    private func handleAcceptedRequest(_ connection: NWConnection, data: Data, ownerSocket: Bool) async {
        guard acceptedConnections[ObjectIdentifier(connection)] != nil else { return }
        if Self.isWebSocketUpgrade(data) {
            await handleWebSocketUpgrade(connection, requestData: data, ownerSocket: ownerSocket)
        } else {
            await handleHTTPRequest(connection, data: data, ownerSocket: ownerSocket)
        }
    }

    /// Whether the request's HEADERS ask for an upgrade. The body is not
    /// looked at: a hook POST whose JSON quotes "upgrade: websocket" was sent
    /// down the upgrade path and dropped.
    static func isWebSocketUpgrade(_ data: Data) -> Bool {
        let headerEnd = data.range(of: Data("\r\n\r\n".utf8))?.lowerBound ?? data.endIndex
        guard let head = String(data: data[data.startIndex..<headerEnd], encoding: .utf8) else { return false }
        return head.range(of: "upgrade: websocket", options: .caseInsensitive) != nil
    }

    /// Answer an upgrade that did not authenticate with a 401 and close.
    private static func refuseUpgrade(_ nwConn: NWConnection) {
        let body = Data("{\"error\":\"Unauthorized — pairing token required\"}".utf8)
        let response = "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        nwConn.send(content: Data(response.utf8) + body, completion: .contentProcessed({ _ in nwConn.cancel() }))
    }

    /// Bare remote address (no port, no IPv6 scope) for auth decisions —
    /// the form `AuthManager.isLocalConnection` compares against.
    static func remoteIPString(_ endpoint: NWEndpoint) -> String {
        switch endpoint {
        case .hostPort(let host, _):
            switch host {
            case .ipv4(let addr): return "\(addr)"
            case .ipv6(let addr):
                let s = "\(addr)"
                // Strip "%en0"-style scope so link-local peers compare cleanly.
                return s.split(separator: "%", maxSplits: 1).first.map(String.init) ?? s
            case .name(let name, _): return name
            @unknown default: return "\(host)"
            }
        default:
            return "\(endpoint)"
        }
    }

    /// Format an NWEndpoint as "host:port" for logging. Distinguishes local (127.0.0.1/::1)
    /// from LAN clients so we can tell at a glance whether iPad/iPhone is actually connecting.
    private static func describeRemote(_ endpoint: NWEndpoint) -> String {
        switch endpoint {
        case .hostPort(let host, let port):
            switch host {
            case .ipv4(let addr): return "\(addr):\(port.rawValue)"
            case .ipv6(let addr): return "[\(addr)]:\(port.rawValue)"
            case .name(let name, _): return "\(name):\(port.rawValue)"
            @unknown default: return "\(host):\(port.rawValue)"
            }
        default:
            return "\(endpoint)"
        }
    }

    // MARK: - WebSocket Upgrade

    private func handleWebSocketUpgrade(_ nwConn: NWConnection, requestData: Data, ownerSocket: Bool) async {
        guard let text = String(data: requestData, encoding: .utf8) else {
            nwConn.cancel()
            return
        }

        // Auth before upgrade (issue #145, Node ws-server.ts parity): a peer
        // that is neither same-machine nor token-bearing never gets a socket.
        // Rejecting at the handshake (401) rather than post-upgrade keeps the
        // unauthenticated surface at zero frames.
        let credentialGeneration = AuthManager.shared.credentialGeneration
        let remoteIP = ownerSocket ? "127.0.0.1" : Self.remoteIPString(nwConn.endpoint)
        let sameMachine = AuthManager.shared.isLocalConnection(remoteIP)
        let parsed = HTTPServer.parseHTTPRequest(requestData, remoteIP: remoteIP)
        if DeviceCredentialRules.reserved(parsed.queryParams["token"] ?? "") ||
            DeviceCredentialRules.reserved((parsed.headers["authorization"] ?? "").replacingOccurrences(of: "Bearer ", with: "", options: .anchored)) {
            Self.refuseUpgrade(nwConn)
            return
        }
        // A web page in a browser here connects from this machine too, and a
        // WebSocket has no CORS to keep it from reading what the daemon sends.
        // Its Host and Origin tell it from a local program (LocalTrust).
        let localTrust = sameMachine
            ? LocalTrust.verdict(for: parsed, upgrade: true, port: Int(listeningPort)) : nil
        let token = parsed.queryParams["token"] ?? ""
        let bearer = parsed.headers["authorization"].flatMap { value in
            value.hasPrefix("Bearer ") ? String(value.dropFirst("Bearer ".count)) : nil
        }
        let paired = AuthManager.shared.validateToken(token) || bearer.map(AuthManager.shared.validateToken) == true
        let isLocalOwner: Bool
        if sameMachine {
            let sameAccount: Bool
            if ownerSocket { sameAccount = true }
            else if let httpHandler { sameAccount = await httpHandler.verifiedLocalAccount(parsed, on: nwConn) }
            else { sameAccount = LocalTCPPeer.sameUser(on: nwConn) }
            guard acceptedConnections[ObjectIdentifier(nwConn)] != nil,
                  credentialGeneration == AuthManager.shared.credentialGeneration else {
                nwConn.cancel()
                return
            }
            isLocalOwner = sameAccount && localTrust == .trusted
            guard paired || isLocalOwner else {
                if let localTrust, localTrust != .trusted {
                    LocalTrust.logRefusal(surface: "WebSocket", verdict: localTrust, headers: parsed.headers)
                }
                Self.refuseUpgrade(nwConn)
                return
            }
        } else {
            isLocalOwner = false
            // A peer the operator approved in the app authenticates by address.
            // That is the same grant a pairing code would have minted, made
            // without asking the device to type anything — which is the only
            // form a camera-less reader can actually complete. See
            // PairingKnockStore for why the IP is the identity here: this
            // decision happens at the handshake, and `client_register` (where a
            // device says what it is) cannot arrive until after a socket exists.
            // Sent by clients that know how to identify themselves; absent from
            // every device that predates the header, which then falls back to
            // being approved by address.
            let deviceId = parsed.headers[PairingCodeRules.DEVICE_ID_HEADER]
            let approvedPeer = PairingKnockStore.shared.isApproved(ip: remoteIP, deviceId: deviceId, credentialGeneration: credentialGeneration)
            guard approvedPeer || paired else {
                // Record before refusing: the refusal is the only moment the
                // daemon learns this device wants in, and until it was surfaced
                // a device with no credential retried forever into a log.
                PairingKnockStore.shared.record(ip: remoteIP, deviceId: deviceId, staleToken: !token.isEmpty, credentialGeneration: credentialGeneration)
                // The two cases read very differently to an operator: a peer
                // that presented nothing is usually an unpaired client, while a
                // peer presenting a token we do not accept is a provisioned
                // device whose credential went stale — which USB serial can
                // re-arm and nothing else can.
                DaemonLogger.shared.info(token.isEmpty
                    ? "WS: rejected \(remoteIP) — no pairing token"
                    : "WS: rejected \(remoteIP) — pairing token not accepted; a looping device needs re-arming over USB serial")
                Self.refuseUpgrade(nwConn)
                return
            }
        }

        // Extract Sec-WebSocket-Key
        var wsKey: String?
        for line in text.components(separatedBy: "\r\n") {
            if line.lowercased().hasPrefix("sec-websocket-key:") {
                wsKey = String(line.dropFirst("sec-websocket-key:".count)).trimmingCharacters(in: .whitespaces)
                break
            }
        }

        guard let key = wsKey else {
            nwConn.cancel()
            return
        }

        // ESP32 boards self-identify in the upgrade URL (firmware ws_client:
        // "/?token=…&clientType=esp32") — Node parity (ws-server.ts tags
        // esp32Clients from the same query). Knowing this BEFORE any frame is
        // exchanged closes the race where the connect burst fired ahead of
        // the board's device_info and blasted an unshaped full-state frame.
        let requestLine = text.components(separatedBy: "\r\n").first ?? ""
        let isEsp32 = requestLine.contains("clientType=esp32") || requestLine.contains("esp32=1")

        // Compute accept key (RFC 6455)
        let magic = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        let hash = Insecure.SHA1.hash(data: Data(magic.utf8))
        let acceptKey = Data(hash).base64EncodedString()

        // Send 101 Switching Protocols
        let response = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(acceptKey)\r\n\r\n"

        nwConn.send(content: Data(response.utf8), isComplete: false, completion: .contentProcessed({ [weak self] error in
            guard error == nil else {
                nwConn.cancel()
                return
            }
            Task { await self?.setupWebSocketConnection(nwConn, isEsp32: isEsp32, isLocalOwner: isLocalOwner, credentialGeneration: credentialGeneration) }
        }))
    }

    private func setupWebSocketConnection(_ nwConn: NWConnection, isEsp32: Bool, isLocalOwner: Bool, credentialGeneration: String?) {
        guard acceptedConnections[ObjectIdentifier(nwConn)] != nil else { return }
        let conn = WebSocketConnection(connection: nwConn, isEsp32: isEsp32, isLocalOwner: isLocalOwner,
                                       authorityIsCurrent: { AuthManager.shared.credentialGeneration == credentialGeneration })
        connections.insert(conn)
        let remote = Self.describeRemote(nwConn.endpoint)
        DaemonLogger.shared.info("WS: Client connected from \(remote) (\(connections.count) total)")

        conn.onMessage = { [weak self] data in
            let c = conn
            Task { await self?.handleMessage(data, from: c) }
        }

        conn.onClose = { [weak self] in
            let c = conn
            Task { await self?.handleDisconnect(c) }
        }

        conn.startReceiveLoop()
        onClientConnect?(conn)
    }

    // MARK: - HTTP Request Handling

    private func handleHTTPRequest(_ nwConn: NWConnection, data: Data, ownerSocket: Bool) async {
        guard let httpHandler else {
            // No HTTP handler — send 503
            let body = Data("{\"error\":\"no http handler\"}".utf8)
            let response = "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
            nwConn.send(content: Data(response.utf8) + body, completion: .contentProcessed({ _ in nwConn.cancel() }))
            return
        }

        // Bare IP (not endpoint.debugDescription) so the access policy's
        // isLocalConnection check sees a comparable address string.
        let remoteIP = ownerSocket ? "127.0.0.1" : Self.remoteIPString(nwConn.endpoint)
        let request = HTTPServer.parseHTTPRequest(data, remoteIP: remoteIP)
        _ = await httpHandler.handle(request, on: nwConn, ownerSocket: ownerSocket)
    }

    // MARK: - WebSocket Message Handling

    private func handleMessage(_ data: Data, from conn: WebSocketConnection) {
        guard !conn.isDisconnected else { conn.close(force: true); return }
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        DaemonLogger.shared.debug("WS", "recv cmd: \(json["type"] as? String ?? "unknown")")
        onCommand?(json, conn)
    }

    private func handleDisconnect(_ conn: WebSocketConnection) {
        connections.remove(conn)
        DaemonLogger.shared.debug("WS", "Client disconnected (\(connections.count) remaining)")
        onClientDisconnect?(conn)
    }

    // MARK: - Broadcast

    func broadcast(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
        for conn in connections {
            conn.send(data)
        }
        for hook in broadcastHooks {
            hook(data)
        }
    }

    /// Full-state fanout. WiFi-WS ESP32 boards (ids in `esp32ConnIds`) are
    /// display clients, not dashboards — they must NEVER receive the full
    /// dashboard payload. It overran their buffer over 2.4 GHz and they dropped
    /// the socket, re-announcing every few seconds (self-reinforcing flap
    /// storm). Each esp32 board instead gets its own whitelisted +
    /// `prepareForSerial`-shrunk payload via `esp32Payloads`; an event absent
    /// from the map for that id (not display-forwardable) is dropped for it.
    /// Serial-relay `broadcastHooks` always get the full frame — the serial
    /// module runs its own per-connection shaping. Mirrors Node's ws-server
    /// `eventTransformer` + `esp32Clients` split.
    func broadcastRaw(
        _ data: Data,
        esp32Payloads: [UUID: Data] = [:],
        esp32ConnIds: Set<UUID> = [],
        taskReaders: Set<UUID> = [],
        publicData: Data? = nil,
        remoteData: Data? = nil,
        blockedConnIds: Set<UUID> = []
    ) {
        for conn in connections {
            if blockedConnIds.contains(conn.id) { continue }
            if esp32ConnIds.contains(conn.id) {
                if let shaped = esp32Payloads[conn.id] { conn.send(shaped) }
            } else if conn.isEsp32 {
                // Tagged ESP32 (upgrade query `clientType=esp32`) whose
                // device_info hasn't registered yet. The full dashboard frame
                // used to go out here and overrun the board's 4 KB line
                // buffer — the chronic connect→choke→reconnect flap. Drop it;
                // the shaped stream starts as soon as the board registers.
                continue
            } else {
                conn.send(conn.dashboardFrame(data, taskReaders: taskReaders, publicData: publicData, remoteData: remoteData))
            }
        }
        for hook in broadcastHooks {
            hook(data)
        }
    }

    func sendTo(_ conn: WebSocketConnection, event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
        conn.send(data)
    }

    func onBroadcast(_ hook: @escaping @Sendable (Data) -> Void) {
        broadcastHooks.append(hook)
    }
}

// MARK: - WebSocketConnection (manual frame handling)

final class WebSocketConnection: Hashable, Sendable {
    let id = UUID()
    /// A board may identify on upgrade or in its first device_info. Its
    /// registration can expire, but the socket must stay display-only.
    nonisolated(unsafe) private var _isEsp32: Bool
    var isEsp32: Bool { stateLock.withLock { _isEsp32 } }
    func markEsp32() { stateLock.withLock { _isEsp32 = true } }

    // A newer connection can supersede a relay worker before this one
    // closes. Its role still excludes it from the private task channel.
    private enum TaskRestriction { case display, relay }
    nonisolated(unsafe) private var taskRestriction: TaskRestriction?
    func markTaskDisplay() {
        stateLock.withLock { if taskRestriction == nil { taskRestriction = .display } }
    }
    func markTaskRelay() { stateLock.withLock { taskRestriction = .relay } }
    var isTaskRelay: Bool { stateLock.withLock { taskRestriction == .relay } }

    func dashboardFrame(_ data: Data, taskReaders: Set<UUID>, publicData: Data?, remoteData: Data?) -> Data {
        if let publicData, isTaskRelay || !taskReaders.contains(id) { return publicData }
        return localIntegrationClient ? data : (remoteData ?? data)
    }

    var localIntegrationClient: Bool {
        isLocalOwner && !isDisconnected && stateLock.withLock { !_isEsp32 && taskRestriction == nil }
    }

    /// Measured at upgrade. A valid pairing token alone does not grant owner access.
    let isLocalOwner: Bool
    private let connection: NWConnection
    private let authorityIsCurrent: @Sendable () -> Bool
    private let frameParser = WebSocketFrameParser()

    nonisolated(unsafe) var onMessage: (@Sendable (Data) -> Void)?
    nonisolated(unsafe) var onClose: (@Sendable () -> Void)?

    /// Lock-protected "this connection is gone" flag. Set synchronously
    /// inside the receive callback (before scheduling any onMessage /
    /// onClose Tasks) the moment we detect close. Read by the daemon's
    /// `handleClientRegister` to refuse a registration whose
    /// originating WS has already FINned — without this, Swift
    /// concurrency does not guarantee that `onMessage` Tasks (queued
    /// before the close) run before `onClose` Tasks on MainActor, so a
    /// `client_register` bundled with FIN can land on `cachedStreamDeck`
    /// after `handleClientDisconnect` already swept past, leaving the
    /// row stuck until the 120 s TTL.
    private let stateLock = NSLock()
    nonisolated(unsafe) private var _disconnected = false

    /// Backpressure: frames handed to NWConnection whose `contentProcessed`
    /// completion hasn't fired yet. A slow-but-alive peer (suspended iOS
    /// app, flaky WiFi) never surfaces a send error, so without a cap every
    /// broadcast would pile into NWConnection's internal buffer unbounded.
    /// Dropping data frames at the cap is safe for this protocol: every
    /// broadcast (sessions_list / state_update / usage / timeline upsert
    /// follow-ups) is a full snapshot, so the next delivered frame restores
    /// consistency. Close/pong frames bypass `send` and are never dropped.
    private let sendLock = NSLock()
    nonisolated(unsafe) private var _inFlightSends = 0
    private static let maxInFlightSends = 64
    /// A peer that stays saturated this long is dead or suspended, not slow —
    /// cancel it so it reconnects cleanly instead of dropping frames forever.
    private static let saturationEvictAfterSec: TimeInterval = 30
    nonisolated(unsafe) private var _saturatedSince: Date?

    var isDisconnected: Bool {
        if !authorityIsCurrent() { return true }
        return stateLock.withLock { _disconnected }
    }

    @discardableResult
    private func notifyDisconnected() -> Bool {
        let wasConnected = stateLock.withLock {
            let wasConnected = !_disconnected
            _disconnected = true
            return wasConnected
        }
        if wasConnected { onClose?() }
        return wasConnected
    }

    init(connection: NWConnection, isEsp32: Bool = false, isLocalOwner: Bool = false,
         authorityIsCurrent: @escaping @Sendable () -> Bool = { true }) {
        self.connection = connection
        self.isLocalOwner = isLocalOwner
        self.authorityIsCurrent = authorityIsCurrent
        self._isEsp32 = isEsp32
    }

    func startReceiveLoop() {
        receiveLoop()
    }

    private func receiveLoop() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] content, _, isComplete, error in
            guard let self else { return }
            guard self.authorityIsCurrent() else { self.close(force: true); return }
            if let error {
                DaemonLogger.shared.debug("WS", "Receive error: \(error)")
                // Mark before scheduling onClose Task so any already-
                // queued onMessage Task (e.g. a client_register frame
                // that arrived with the same packet) sees the closed
                // state when it eventually runs on MainActor — even if
                // Swift schedules the disconnect Task after it.
                self.close(force: true)
                return
            }

            if let content {
                let frames = self.frameParser.feed(content)
                for (opcode, payload) in frames {
                    switch opcode {
                    case 0x1, 0x2: // text, binary
                        self.onMessage?(payload)
                    case 0x8: // close
                        self.close(payload: Data(payload.prefix(2)))
                        return
                    case 0x9: // ping → pong
                        let pongFrame = Self.buildFrame(opcode: 0xA, payload: payload)
                        self.connection.send(content: pongFrame, isComplete: false, completion: .contentProcessed({ _ in }))
                    default:
                        break // pong, continuation, etc.
                    }
                }
            }

            // Peer FINned the TCP stream (kill -9, ws.terminate(),
            // process crash, machine sleep) without sending a 0x8 WS
            // close frame. Without this branch the loop would recurse
            // forever on (nil, _, true, nil) and onClose would never
            // fire — leaving cachedStreamDeck stuck until the 120 s
            // TTL. Checked AFTER frame processing so a final FIN
            // bundled with data (Network.framework can present both in
            // one callback) doesn't drop the trailing payload, and
            // the disconnected flag is set BEFORE firing onClose so a
            // `client_register` Task queued earlier in this same
            // callback observes the closed state when it lands on
            // MainActor.
            if isComplete {
                DaemonLogger.shared.debug("WS", "Receive: peer FIN (no close frame)")
                self.close(force: true)
                return
            }

            self.receiveLoop()
        }
    }

    func send(_ data: Data) {
        guard authorityIsCurrent() else { close(force: true); return }
        guard !isDisconnected else { return }
        sendLock.lock()
        if _inFlightSends >= Self.maxInFlightSends {
            let now = Date()
            let since = _saturatedSince ?? now
            _saturatedSince = since
            sendLock.unlock()
            if now.timeIntervalSince(since) > Self.saturationEvictAfterSec {
                DaemonLogger.shared.info("WS: Client \(id) saturated for >\(Int(Self.saturationEvictAfterSec))s — evicting")
                close(force: true)
            } else {
                DaemonLogger.shared.debug("WS", "Send queue saturated (\(Self.maxInFlightSends) in flight) — dropping frame for slow client \(id)")
            }
            return
        }
        _inFlightSends += 1
        _saturatedSince = nil
        sendLock.unlock()

        let frame = Self.buildFrame(opcode: 0x1, payload: data)
        // isComplete: false — on NWConnection/TCP, isComplete: true signals
        // end-of-stream (FIN). Setting it per-frame half-closes the send side
        // after the first outbound WS message, which races with the client's
        // ping/receive timers and manifests as a ~15s reconnect loop.
        connection.send(content: frame, isComplete: false, completion: .contentProcessed({ [weak self] error in
            guard let self else { return }
            self.sendLock.lock()
            self._inFlightSends -= 1
            self.sendLock.unlock()
            if let error = error {
                DaemonLogger.shared.debug("WS", "Send error: \(error)")
                self.close(force: true)
            }
        }))
    }

    /// Offer a WebSocket close frame, then reset the TCP socket after a short
    /// grace period. A graceful NWConnection.cancel() can leave queued bytes
    /// and an unacknowledged FIN in the kernel even after the connection is
    /// removed from the listener's tracking. A sleeping peer then prevents
    /// rebinding the daemon port. Stand-down and failed links reset immediately.
    func close(force: Bool = false, payload: Data = Data()) {
        if force {
            notifyDisconnected()
            connection.forceCancel()
            return
        }
        guard notifyDisconnected() else { return }
        let closeFrame = Self.buildFrame(opcode: 0x8, payload: payload)
        connection.send(content: closeFrame, isComplete: false, completion: .contentProcessed { _ in })
        // Sending can stall before contentProcessed. Arm the deadline
        // independently and leave the connection tracked until cancellation.
        DispatchQueue.global().asyncAfter(deadline: .now() + .seconds(1)) { [connection] in
            connection.forceCancel()
        }
    }

    // MARK: - Frame Building (server → client: no mask)

    static func buildFrame(opcode: UInt8, payload: Data) -> Data {
        var frame = Data()
        frame.append(0x80 | opcode) // FIN + opcode

        if payload.count < 126 {
            frame.append(UInt8(payload.count))
        } else if payload.count < 65536 {
            frame.append(126)
            frame.append(UInt8((payload.count >> 8) & 0xFF))
            frame.append(UInt8(payload.count & 0xFF))
        } else {
            frame.append(127)
            for i in (0..<8).reversed() {
                frame.append(UInt8((payload.count >> (i * 8)) & 0xFF))
            }
        }

        frame.append(payload)
        return frame
    }

    // Hashable
    static func == (lhs: WebSocketConnection, rhs: WebSocketConnection) -> Bool { lhs.id == rhs.id }
    func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

// MARK: - WebSocket Frame Parser (client → server: masked)

final class WebSocketFrameParser: @unchecked Sendable {
    private let lock = NSLock()
    private var buffer = Data()

    /// Feed raw TCP data, returns parsed frames as (opcode, payload)
    func feed(_ data: Data) -> [(UInt8, Data)] {
        lock.lock()
        defer { lock.unlock() }

        buffer.append(data)
        var frames: [(UInt8, Data)] = []

        while true {
            guard buffer.count >= 2 else { break }

            let byte0 = buffer[buffer.startIndex]
            let byte1 = buffer[buffer.startIndex + 1]
            let opcode = byte0 & 0x0F
            let masked = (byte1 & 0x80) != 0
            var payloadLen = UInt64(byte1 & 0x7F)
            var headerLen = 2

            if payloadLen == 126 {
                guard buffer.count >= 4 else { break }
                payloadLen = UInt64(buffer[buffer.startIndex + 2]) << 8
                    | UInt64(buffer[buffer.startIndex + 3])
                headerLen = 4
            } else if payloadLen == 127 {
                guard buffer.count >= 10 else { break }
                payloadLen = 0
                for i in 0..<8 {
                    payloadLen = (payloadLen << 8) | UInt64(buffer[buffer.startIndex + 2 + i])
                }
                headerLen = 10
            }

            let maskLen = masked ? 4 : 0
            let totalLen = headerLen + maskLen + Int(payloadLen)
            guard buffer.count >= totalLen else { break }

            let maskStart = buffer.startIndex + headerLen
            let payloadStart = maskStart + maskLen
            var payload = Data(buffer[payloadStart..<(payloadStart + Int(payloadLen))])

            if masked {
                let maskKey = buffer[maskStart..<(maskStart + 4)]
                for i in 0..<payload.count {
                    payload[payload.startIndex + i] ^= maskKey[maskKey.startIndex + (i % 4)]
                }
            }

            frames.append((opcode, payload))
            buffer.removeFirst(totalLen)
        }

        return frames
    }
}

enum WebSocketServerError: Error {
    case listenerCancelled
    case listenerTimedOut
}

/// Single-use gate used from the listener's stateUpdateHandler to ensure the
/// bind continuation is resumed at most once. Class-typed so it can be captured
/// by the @Sendable state closure without triggering capture-of-mutable-var errors.
final class ResumeGate: @unchecked Sendable {
    private var done = false
    private var deadline: DispatchWorkItem?
    /// Armed before the listener starts; all subsequent accesses, including
    /// timeout completion, occur on WebSocketServer.ioQueue.
    func armDeadline(_ deadline: DispatchWorkItem) { self.deadline = deadline }
    func tryResume() -> Bool {
        if done { return false }
        done = true
        deadline?.cancel()
        deadline = nil
        return true
    }
}
#endif
