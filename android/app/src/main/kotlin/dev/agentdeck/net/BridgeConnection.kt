package dev.agentdeck.net

import android.os.Build
import android.util.Log
import dev.agentdeck.util.DeviceProfile
import dev.agentdeck.util.DeviceProfileHolder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.Proxy
import java.util.concurrent.TimeUnit
import kotlin.math.min

private const val TAG = "BridgeConnection"
private const val VERBOSE_BRIDGE_LOGS = false

private inline fun bridgeDebug(tag: String = TAG, message: () -> String) {
    if (VERBOSE_BRIDGE_LOGS || Log.isLoggable(tag, Log.DEBUG)) {
        Log.d(tag, message())
    }
}

enum class ConnectionStatus {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
}

class BridgeConnection internal constructor(
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
    private val usbUrl: String = BridgeConstants.LOCALHOST_WS_URL,
    dispatcher: okhttp3.Dispatcher = okhttp3.Dispatcher(),
    private val nowMs: () -> Long = System::currentTimeMillis,
) {

    companion object {
        val instance: BridgeConnection by lazy { BridgeConnection() }
        private const val INITIAL_BACKOFF_MS = 1000L
        private const val MAX_BACKOFF_MS = 8_000L
        /** Max retries on a network URL before giving up and clearing it for mDNS fallback. */
        private const val MAX_ATTEMPTS = 5
        /**
         * Max retries on the loopback (adb reverse) URL.
         *
         * A loopback dial is answered by the kernel: with no reverse tunnel it
         * is refused in milliseconds, and with one it connects just as fast.
         * Retrying it five times with backoff spends ~15s claiming to be
         * "connecting over USB" on a device where nothing is listening, which
         * is what an unpaired e-ink reader shows on screen while it waits.
         * One retry covers a tunnel that is mid-setup; beyond that the answer
         * will not change, and the recovery ladder re-probes on its own clock.
         */
        private const val MAX_LOOPBACK_ATTEMPTS = 2
        /** Failed attempts on the primary (TXT-ip) URL before switching to the resolved-host fallback. */
        private const val PRIMARY_ATTEMPTS_BEFORE_FALLBACK = 2
        /** How many refused endpoints to remember; see [unauthorizedEndpoints]. */
        private const val MAX_REMEMBERED_REFUSALS = 8
    }

    // Liveness detection is pong-based, not data-based: OkHttp sends a ping every
    // pingInterval and fails the socket if no frame (pong or data) arrives within
    // readTimeout. We can't drive a data-silence "stale" timer off onMessage —
    // OkHttp never surfaces ping/pong to the listener, so an idle-but-alive
    // connection would look silent and false-positive. Instead we keep detection
    // tight (read 22s > ping 15s leaves a full ping cycle of margin) so a
    // silently-dead daemon surfaces as DISCONNECTED within ~22s — matching the
    // 20s stale window the TUI and macOS app use — rather than the old ~45s lag
    // where a dead daemon's sessions lingered on screen as if live.
    private val client = OkHttpClient.Builder()
        // Endpoint changes go through the pairing and recovery rules, never a handshake redirect.
        .followRedirects(false).followSslRedirects(false)
        .proxy(Proxy.NO_PROXY)
        .dispatcher(dispatcher)
        .readTimeout(22, TimeUnit.SECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .build()

    private var webSocket: WebSocket? = null
    private val generation = java.util.concurrent.atomic.AtomicLong()
    @Volatile var selectedUrl: String? = null
    @Volatile private var lanPairings: Map<String, LanPairing> = emptyMap()
    internal fun restorePairings(saved: Map<String, LanPairing>) {
        lanPairings = saved + lanPairings
    }

    internal fun selectPairing(pairing: LanPairing) {
        lanPairings = lanPairings + (pairing.wsUrl to pairing)
        pairedUrl = pairing.wsUrl
        connect(pairing.wsUrl)
    }

    /** Discovery is a hint only. Resolve it to the one operator-bound IPv4 address, if any. */
    internal fun discoveredPairing(bridge: DiscoveredBridge): String? =
        lanPairings.values.singleOrNull { it.trust.host == bridge.host }?.wsUrl

    private var backoffMs = INITIAL_BACKOFF_MS
    private var shouldReconnect = false
    private var allowUsbRecovery = false
    /** Only USB recovery may return to the selected endpoint. TLS never falls back. */
    private var fallbackUrl: String? = null
    /** Whether we've already switched to [fallbackUrl] this connect cycle. */
    private var triedFallback = false

    private val registrationCoordinator = AndroidDashboardRegistrationCoordinator { payload ->
        val socket = webSocket
        _status.value == ConnectionStatus.CONNECTED && socket != null && socket.send(payload)
    }
    private val profileListener: (DeviceProfile) -> Unit = { profile ->
        registrationCoordinator.profileChanged(androidDashboardIdentity(Build.MODEL, profile))
    }

    init {
        DeviceProfileHolder.addListener(profileListener)
    }

    private val _status = MutableStateFlow(ConnectionStatus.DISCONNECTED)
    val status: StateFlow<ConnectionStatus> = _status.asStateFlow()

    private val _userStopped = MutableStateFlow(false)
    val userStopped: StateFlow<Boolean> = _userStopped.asStateFlow()

    private val _url = MutableStateFlow<String?>(null)
    val url: StateFlow<String?> = _url.asStateFlow()

    /** Last connection error message (cleared on next connect attempt). */
    private val _lastError = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = _lastError.asStateFlow()

    /**
     * Endpoints (host:port) that closed us 4001, remembered as their own fact.
     *
     * Stopping the socket-level reconnect is not enough: the same handler
     * clears `_url`, and the auto-connect layer reads a null URL as "nothing
     * has been tried", so it redialled on every mDNS emission. A rejection has
     * to survive that clearing — see `PairingCredential.mayDialDiscovered`.
     *
     * Keyed per spelling, not a single value: a dual-homed daemon is offered
     * under two (TXT ip and NSD-resolved host) and the reconnect ladder fails
     * over between them, so one slot would let the two take turns looking new.
     * The value is WHEN the refusal happened, because the memory expires on
     * read (`PairingCredential.UNAUTHORIZED_REDIAL_HOLDOFF_MS`) — operator
     * approval grants access without minting a token, so a refusal remembered
     * without an age could never be retired by the one flow that makes the
     * endpoint dialable again. Bounded at [MAX_REMEMBERED_REFUSALS] — this is
     * a hint that stops a hammer, not an audit log.
     */
    private val _unauthorizedEndpoints = MutableStateFlow<Map<String, Long>>(emptyMap())
    val unauthorizedEndpoints: StateFlow<Map<String, Long>> = _unauthorizedEndpoints.asStateFlow()

    /** True when actively trying to reconnect to a known URL. */
    private val _isReconnecting = MutableStateFlow(false)
    val isReconnecting: StateFlow<Boolean> = _isReconnecting.asStateFlow()

    /** Current reconnect attempt number (reset on connect/disconnect). */
    private val _reconnectAttempt = MutableStateFlow(0)
    val reconnectAttempt: StateFlow<Int> = _reconnectAttempt.asStateFlow()

    var onEvent: ((BridgeEvent) -> Unit)? = null

    /** Last selected secure endpoint. The credential never enters a URL or StateFlow. */
    @Volatile
    var pairedUrl: String? = null

    private fun resolveUrl(requested: String): String? {
        if (UsbControl.accepts(requested) || requested in lanPairings) return requested
        // Manual entry only selects an existing pairing. No URL credentials, DNS or
        // defaults for a new host. Use the imported IP/port even for an exact name.
        return lanPairings.values.singleOrNull {
            val trust = it.trust
            val address = "${trust.host}:${trust.port}"
            val name = "${trust.hostname}:${trust.port}"
            requested == "ws://$address" || requested == "wss://$address" ||
                requested == "wss://$name" || requested == trust.controlUrl
        }?.wsUrl
    }

    fun connectDiscovered(bridge: DiscoveredBridge) {
        val paired = discoveredPairing(bridge)
        if (paired == null) {
            _lastError.value = "Import the trust file from this computer before connecting."
            return
        }
        connect(paired)
    }

    fun connect(requestedUrl: String, fallbackUrl: String? = null) =
        connect(requestedUrl, fallbackUrl, allowUsbRecovery = false)

    private fun connect(requestedUrl: String, fallbackUrl: String?, allowUsbRecovery: Boolean) {
        // Never let a legacy URL replace a working session. A TLS endpoint has
        // exactly one transport and cannot inherit a discovery/USB fallback.
        val wsUrl = resolveUrl(requestedUrl)
        if (wsUrl == null || (fallbackUrl != null &&
                (!UsbControl.accepts(requestedUrl) || resolveUrl(fallbackUrl) == null))) {
            _lastError.value = "Use USB or import the trust file from your AgentDeck computer."
            return
        }
        generation.incrementAndGet()
        _userStopped.value = false
        this.allowUsbRecovery = allowUsbRecovery
        if (!PairingCredential.isLoopback(wsUrl)) selectedUrl = wsUrl
        bridgeDebug { "connect — current status=${_status.value}" }
        // Cancel any existing connection/reconnect loop before starting fresh
        shouldReconnect = false
        webSocket?.close(1000, "New connection")
        webSocket = null
        registrationCoordinator.socketClosed()

        // Only keep a fallback that's actually distinct from the primary.
        this.fallbackUrl = fallbackUrl?.let(::resolveUrl)?.takeIf { it != wsUrl }
        triedFallback = false

        // A dial that carries a credential is new information about THIS
        // endpoint, so it retires that endpoint's earlier refusal — and only
        // that one. Dialling the loopback path says nothing about whether we
        // may now authenticate to a LAN daemon; clearing the whole memory there
        // is how the recovery ladder used to re-arm the hammer once a minute.
        PairingCredential.endpointOf(wsUrl)
            ?.takeIf { wsUrl in lanPairings }
            ?.let { endpoint -> _unauthorizedEndpoints.update { it - endpoint } }

        _url.value = wsUrl
        _status.value = ConnectionStatus.DISCONNECTED
        _lastError.value = null
        _reconnectAttempt.value = 0
        _isReconnecting.value = false
        shouldReconnect = true
        backoffMs = INITIAL_BACKOFF_MS
        doConnect(wsUrl)
    }

    fun disconnect() {
        generation.incrementAndGet()
        _userStopped.value = true
        selectedUrl = null
        shouldReconnect = false
        _isReconnecting.value = false
        _reconnectAttempt.value = 0
        _url.value = null
        _lastError.value = null
        webSocket?.close(1000, "User disconnect")
        webSocket = null
        registrationCoordinator.socketClosed()
        _status.value = ConnectionStatus.DISCONNECTED
        onEvent?.invoke(BridgeEvent.Disconnected)
    }

    private fun send(message: String, scoped: Boolean = false) {
        val socket = webSocket ?: return
        if (scoped || UsbControl.accepts(_url.value ?: return)) socket.send(message)
    }

    fun sendRespond(value: String) = send(PluginCommands.respond(value))
    fun sendSelectOption(index: Int, sessionId: String? = null, question: String? = null) =
        send(PluginCommands.selectOption(index, sessionId, question), scoped = !sessionId.isNullOrBlank())
    fun sendPermissionDecision(requestId: String, decision: String) {
        if (requestId.isNotBlank() && decision in setOf("allow", "deny")) {
            send(PluginCommands.permissionDecision(requestId, decision), scoped = true)
        }
    }
    fun sendFocusSession(sessionId: String) = send(PluginCommands.focusSession(sessionId))
    fun sendPrompt(text: String) = send(PluginCommands.sendPrompt(text))
    fun sendInterrupt() = send(PluginCommands.interrupt())
    fun sendEscape() = send(PluginCommands.escape())
    fun sendQueryUsage() = send(PluginCommands.queryUsage())
    /** Connect to a saved or discovered URL if not already connected. */
    fun autoConnect(url: String?, fallbackUrl: String? = null) {
        if (!_userStopped.value && url != null && _status.value == ConnectionStatus.DISCONNECTED) {
            connect(url, fallbackUrl, allowUsbRecovery = true)
        }
    }

    private fun isLocalhostUrl(url: String): Boolean {
        return PairingCredential.isLoopback(url)
    }

    private fun doConnect(wsUrl: String) {
        if (_status.value == ConnectionStatus.CONNECTING) {
            bridgeDebug { "doConnect — skipped, already CONNECTING" }
            return
        }
        bridgeDebug { "doConnect — opening WebSocket" }
        val transport: OkHttpClient
        val request: Request
        try {
            val pairing = lanPairings[wsUrl]
            transport = pairing?.trust?.client ?: client
            request = pairing?.request() ?: UsbControl.request(wsUrl)
        } catch (_: Exception) {
            shouldReconnect = false
            _isReconnecting.value = false
            _status.value = ConnectionStatus.DISCONNECTED
            _lastError.value = "Invalid AgentDeck address. Check the host and port (1-65535)."
            return
        }
        _status.value = ConnectionStatus.CONNECTING

        val attempt = generation.incrementAndGet()
        webSocket = transport.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (generation.get() != attempt) return
                bridgeDebug { "onOpen — WebSocket connected" }
                // Authentication is confirmed by the first parsed daemon frame.

            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (generation.get() != attempt) return
                val event = parseBridgeMessage(text)
                if (event != null) {
                    if (_status.value != ConnectionStatus.CONNECTED) {
                        _status.value = ConnectionStatus.CONNECTED
                        _isReconnecting.value = false
                        _reconnectAttempt.value = 0
                        backoffMs = INITIAL_BACKOFF_MS
                        // Volunteer this dashboard's identity so the daemon topology can
                        // show an Android row. Without it a WiFi-connected tablet is an
                        // anonymous consumer with no visibility anywhere in the UI.
                        // Some models already embed the brand ("Lenovo TB-J606F") —
                        // `DeviceProfile.displayName` is where that de-duplication lives.
                        registrationCoordinator.socketOpened(
                            androidDashboardIdentity(Build.MODEL, DeviceProfileHolder.current)
                        )
                        PairingCredential.endpointOf(wsUrl)?.let { endpoint ->
                            _unauthorizedEndpoints.update { it - endpoint }
                        }
                    }
                    if (event is BridgeEvent.State) {
                        bridgeDebug("Terrarium") {
                            "WS state_update: agentType=${event.data.agentType}, state=${event.data.state}, gwAvail=${event.data.gatewayAvailable}, gwErr=${event.data.gatewayHasError}"
                        }
                    }
                    onEvent?.invoke(event)
                } else {
                    Log.w(TAG, "Unparsed WS message")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                if (generation.get() != attempt) return
                bridgeDebug { "onClosing — code=$code" }
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (generation.get() != attempt) return
                bridgeDebug { "onClosed — code=$code" }
                registrationCoordinator.socketClosed()
                _status.value = ConnectionStatus.DISCONNECTED
                onEvent?.invoke(BridgeEvent.Disconnected)
                // Don't reconnect on auth rejection — token required
                if (code == 4001) {
                    authenticationRequired(wsUrl)
                } else {
                    scheduleReconnect()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (generation.get() != attempt) return
                // Exception text, HTTP reason phrases and WS close reasons can echo input.
                val msg = response?.let { "HTTP ${it.code}" } ?: t.javaClass.simpleName
                Log.w(TAG, "onFailure — $msg")
                if (response?.code == 401) {
                    authenticationRequired(wsUrl)
                    return
                }
                registrationCoordinator.socketClosed()
                _status.value = ConnectionStatus.DISCONNECTED
                _lastError.value = msg
                onEvent?.invoke(BridgeEvent.Disconnected)
                scheduleReconnect()
            }
        })
        // A peer may upgrade and then send nothing while answering pings.
        // Bound confirmation independently of WebSocket keepalive.
        scope.launch {
            delay(transport.readTimeoutMillis.toLong())
            if (generation.get() == attempt && _status.value == ConnectionStatus.CONNECTING) {
                generation.incrementAndGet()
                webSocket?.cancel()
                _status.value = ConnectionStatus.DISCONNECTED
                _lastError.value = "No response from ${PairingCredential.endpointOf(wsUrl)}"
                scheduleReconnect()
            }
        }
    }

    private fun authenticationRequired(wsUrl: String) {
        // Correlate a physical app/PID with the host's waiting-to-connect row.
        // The per-install id is public handshake metadata, never a credential.
        Log.w(TAG, "Authentication required for ${PairingCredential.endpointOf(wsUrl)}; device=${DeviceIdentity.current ?: "unknown"}")
        shouldReconnect = false
        _isReconnecting.value = false
        _reconnectAttempt.value = 0
        registrationCoordinator.socketClosed()
        if (wsUrl in lanPairings) {
            // Revoked credentials cannot be repaired by IP approval or a USB fallback.
            _lastError.value = "Device access refused. Pair again with a new code."
            _status.value = ConnectionStatus.DISCONNECTED
            onEvent?.invoke(BridgeEvent.Disconnected)
            return
        }
        PairingCredential.endpointOf(wsUrl)?.let { endpoint ->
            _unauthorizedEndpoints.update { current ->
                (current + (endpoint to nowMs())).entries
                    .sortedByDescending { it.value }.take(MAX_REMEMBERED_REFUSALS)
                    .associate { it.key to it.value }
            }
        }
        // Keep the selected URL: discovery must not treat a refusal as a fresh
        // opportunity to dial another host or hammer the same host.
        _lastError.value = PairingCredential.approvalMessage(wsUrl)
        _status.value = ConnectionStatus.DISCONNECTED
        onEvent?.invoke(BridgeEvent.Disconnected)
        val refusedGeneration = generation.get()
        scope.launch {
            delay(PairingCredential.UNAUTHORIZED_REDIAL_HOLDOFF_MS)
            // Operator approval must still work without touching an e-ink
            // reader. Recheck only this host, and never revive a replaced or
            // explicitly disconnected attempt. Expiry is checked on read.
            val endpoint = PairingCredential.endpointOf(wsUrl) ?: return@launch
            if (generation.get() == refusedGeneration && _url.value == wsUrl &&
                PairingCredential.mayDialDiscovered(
                    discoveredUrl = "ws://$endpoint", currentUrl = null,
                    loopbackTried = true, unauthorizedAt = _unauthorizedEndpoints.value,
                    savedUrl = null, nowMs = nowMs(),
                )
            ) {
                // An automatic LAN refusal keeps its URL selected throughout the
                // holdoff. Try USB before knocking again so a restored tunnel
                // can recover without an app restart.
                if (allowUsbRecovery && !isLocalhostUrl(wsUrl)) {
                    connect(usbUrl, wsUrl, allowUsbRecovery = true)
                } else {
                    connect(wsUrl, null, allowUsbRecovery)
                }
            }
        }
    }

    private fun scheduleReconnect() {
        if (!shouldReconnect) return
        val currentUrl = _url.value ?: return
        val retryGeneration = generation.get()

        _isReconnecting.value = true
        _reconnectAttempt.value++

        // A USB recovery probe may return to the previously selected endpoint.
        val fb = fallbackUrl
        if (fb != null && !triedFallback && fb != currentUrl &&
            _reconnectAttempt.value >= PRIMARY_ATTEMPTS_BEFORE_FALLBACK
        ) {
            Log.w(
                TAG,
                "Primary ${PairingCredential.endpointOf(currentUrl)} failing after ${_reconnectAttempt.value} attempts — returning to selected host ${PairingCredential.endpointOf(fb)}"
            )
            triedFallback = true
            _reconnectAttempt.value = 0
            backoffMs = INITIAL_BACKOFF_MS
            _url.value = fb
            _lastError.value = null
            scope.launch {
                delay(backoffMs)
                if (generation.get() == retryGeneration && shouldReconnect && _status.value == ConnectionStatus.DISCONNECTED) {
                    doConnect(fb)
                }
            }
            return
        }

        val isLocalhost = isLocalhostUrl(currentUrl)

        // Fast-fail: after a short burst of retries, give up and clear the URL
        // so the caller's LaunchedEffect can trigger mDNS discovery.
        // Continuing to hammer a stale/dead URL would block the discovery path indefinitely.
        val maxAttempts = if (isLocalhost) MAX_LOOPBACK_ATTEMPTS else MAX_ATTEMPTS
        if (_reconnectAttempt.value > maxAttempts) {
            Log.w(
                TAG,
                "Connection to ${PairingCredential.endpointOf(currentUrl)} still failing after ${_reconnectAttempt.value} attempts — giving up, clearing URL for mDNS fallback"
            )
            shouldReconnect = false
            _isReconnecting.value = false
            _reconnectAttempt.value = 0
            _url.value = null
            _lastError.value = if (isLocalhost) "USB bridge not found — try WiFi" else "Bridge not found — re-discovering"
            _status.value = ConnectionStatus.DISCONNECTED
            onEvent?.invoke(BridgeEvent.Disconnected)
            // Bonjour need not emit again when Node and Swift exchange the
            // same endpoint. Keep the chosen host and retry after a quiet
            // period, without falling through to an unrelated USB/LAN host.
            val selected = selectedUrl
            scope.launch {
                delay(PairingCodeRules.CLIENT_RECONNECT_COOLDOWN_MS)
                if (generation.get() == retryGeneration && selectedUrl == selected &&
                    _url.value == null && _status.value == ConnectionStatus.DISCONNECTED
                ) connect(selected ?: currentUrl, null, allowUsbRecovery)
            }
            return
        }

        val delayMs = backoffMs
        bridgeDebug { "scheduleReconnect — attempt=${_reconnectAttempt.value} backoff=${delayMs}ms" }
        scope.launch {
            delay(delayMs)
            backoffMs = min(backoffMs * 2, MAX_BACKOFF_MS)
            if (generation.get() == retryGeneration && shouldReconnect && _status.value == ConnectionStatus.DISCONNECTED) {
                doConnect(currentUrl)
            }
        }
    }
}
