package dev.agentdeck.net

import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import dev.agentdeck.data.DisplayPreferences
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.collectLatest

private const val TAG = "BridgeAutoConnect"
private const val VERBOSE_AUTOCONNECT_LOGS = false

private inline fun autoConnectDebug(message: () -> String) {
    if (VERBOSE_AUTOCONNECT_LOGS || Log.isLoggable(TAG, Log.DEBUG)) {
        Log.d(TAG, message())
    }
}

/** Probe the ADB tunnel first. A saved, authenticated WSS endpoint is the only
 * LAN fallback. Discovery may select a profile but never grants trust. */
@Composable
fun BridgeAutoConnect(
    connection: BridgeConnection,
    displayPrefs: DisplayPreferences,
    onDiscoveredBridges: (List<DiscoveredBridge>) -> Unit = {},
) {
    val context = LocalContext.current
    val discovery = remember { BridgeDiscovery(context) }
    val status by connection.status.collectAsState()
    val url by connection.url.collectAsState()
    val userStopped by connection.userStopped.collectAsState()

    var restored by remember { mutableStateOf(false) }
    var loopbackMisses by remember { mutableStateOf(0) }
    var savedUrl by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        if (AutoConnectRules.shouldProbeOnEntry(connection.status.value, connection.selectedUrl, connection.userStopped.value)) {
            connection.connect(BridgeConstants.LOCALHOST_WS_URL)
        }
        val pairings = displayPrefs.lanPairings.load()
        connection.restorePairings(pairings)
        val saved = displayPrefs.lastBridgeUrlFlow.first()?.takeIf { it in pairings }
        if (connection.pairedUrl == null) connection.pairedUrl = saved
        savedUrl = connection.pairedUrl
        delay(AutoConnectRules.LOOPBACK_SETTLE_MS)
        restored = true
    }

    LaunchedEffect(status, url, userStopped, restored) {
        if (!restored || userStopped || status != ConnectionStatus.DISCONNECTED ||
            connection.selectedUrl != null || (url != null && !PairingCredential.isLoopback(url))) return@LaunchedEffect
        connection.autoConnect(savedUrl)
    }

    LaunchedEffect(status) {
        if (status != ConnectionStatus.CONNECTED) return@LaunchedEffect
        loopbackMisses = 0
        val connected = connection.url.value ?: return@LaunchedEffect
        if (!UsbControl.accepts(connected)) {
            displayPrefs.setLastBridgeUrl(connected)
            connection.pairedUrl = connected
            savedUrl = connected
        }
    }

    // Advertisements can point to a saved profile, but cannot change its address,
    // credential, pin or port. Unknown endpoints wait for operator enrollment.
    LaunchedEffect(status, url, restored, userStopped) {
        if (status == ConnectionStatus.CONNECTED && !PairingCredential.isLoopback(url)) {
            onDiscoveredBridges(emptyList())
            return@LaunchedEffect
        }
        discovery.discover().collectLatest { bridges ->
            onDiscoveredBridges(bridges)
            if (!restored || userStopped || connection.url.value != null ||
                connection.selectedUrl != null || savedUrl != null) return@collectLatest
            val daemon = AutoConnectRules.pickDaemon(bridges) ?: return@collectLatest
            connection.autoConnect(connection.discoveredPairing(daemon))
        }
    }

    // Recovery: nothing in flight, so re-probe the loopback.
    // Reached when every path has given up and cleared the URL. The daemon may
    // start after the app, or a reverse tunnel may be attached later, so this
    // never stops — but it backs off, because on a device that has neither the
    // probe is the only thing on screen.
    LaunchedEffect(status, url, userStopped) {
        if (userStopped || status != ConnectionStatus.DISCONNECTED || url != null) return@LaunchedEffect
        delay(AutoConnectRules.loopbackProbeDelayMs(loopbackMisses))
        if (connection.status.value != ConnectionStatus.DISCONNECTED) return@LaunchedEffect
        if (connection.userStopped.value || connection.url.value != null || connection.selectedUrl != null) return@LaunchedEffect
        loopbackMisses++
        autoConnectDebug { "Recovery probe #$loopbackMisses — localhost:${BridgeConstants.WS_PORT} (USB)" }
        connection.connect(BridgeConstants.LOCALHOST_WS_URL)
    }
}

/** Commit the binding before exposing the credential to the live connection. */
suspend fun adoptLanPairing(
    connection: BridgeConnection,
    displayPrefs: DisplayPreferences,
    pairing: LanPairing,
) {
    displayPrefs.lanPairings.save(pairing)
    connection.selectPairing(pairing)
}

/** Pure ladder rules, kept out of the composable so they have a test. */
object AutoConnectRules {
    /** A composition remount after guided setup must not replace the chosen host with USB. */
    fun shouldProbeOnEntry(status: ConnectionStatus, selectedUrl: String?, userStopped: Boolean = false): Boolean =
        !userStopped && status == ConnectionStatus.DISCONNECTED && selectedUrl == null


    /** How long the startup ladder gives the loopback dial before the saved URL. */
    const val LOOPBACK_SETTLE_MS = 3_000L

    /** First recovery probe delay; also the step the backoff doubles from. */
    const val LOOPBACK_PROBE_BASE_MS = 10_000L

    /** Ceiling for the recovery probe interval. */
    const val LOOPBACK_PROBE_MAX_MS = 120_000L

    /**
     * The daemon to dial out of an mDNS emission.
     *
     * Only the daemon hub serves external clients, so agent type decides
     * membership. Port decides preference, not membership: the hub normally
     * holds [BridgeConstants.WS_PORT] but legitimately falls back to 9121+ when
     * something else won the port, and a filter that required the canonical
     * port made that daemon invisible to the tablet ladder.
     */
    fun pickDaemon(bridges: List<DiscoveredBridge>, selectedUrl: String? = null): DiscoveredBridge? {
        val daemons = bridges.filter { it.agentType == "daemon" }
            .distinctBy { PairingCredential.endpointOf(it.wsUrl()) }
        if (selectedUrl != null) return daemons.firstOrNull {
            PairingCredential.sameEndpoint(it.wsUrl(), selectedUrl)
        }
        return daemons.singleOrNull()
    }

    /**
     * How long to wait before the next loopback probe, after [misses] in a row
     * found no tunnel.
     *
     * Doubling, capped. A device that is genuinely USB-attached answers on the
     * first probe and never gets here; a device that is not would otherwise
     * spend its whole life announcing a USB attempt and losing it, which is the
     * symptom an unpaired e-ink reader shows its user.
     */
    fun loopbackProbeDelayMs(misses: Int): Long {
        if (misses <= 0) return LOOPBACK_PROBE_BASE_MS
        // Clamped before the shift: the ceiling is reached in 4 doublings, so
        // 20 can never overflow a Long, and past that the answer is the cap.
        val scaled = LOOPBACK_PROBE_BASE_MS shl misses.coerceAtMost(20)
        return scaled.coerceAtMost(LOOPBACK_PROBE_MAX_MS)
    }
}
