package dev.agentdeck.net

import android.content.Context
import dev.agentdeck.AgentDeckApp
import java.security.SecureRandom

/** Public per-install metadata for the local USB tunnel. LAN connections use an
 * individually issued credential over the pinned TLS connection. */
object DeviceIdentity {

    private const val PREFS = "agentdeck_identity"
    private const val KEY = "device_id"

    @Volatile private var cached: String? = null

    /**
     * This install's id, or null when there is no Application to read
     * preferences from. Null rather than a freshly minted value: an id that is
     * not persisted would differ on every connect and fill the operator's
     * approval list with rows that can never be approved usefully.
     */
    val current: String?
        get() = cached ?: synchronized(this) { cached ?: load()?.also { cached = it } }

    private fun load(): String? {
        val app = runCatching { AgentDeckApp.instance }.getOrNull() ?: return null
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        PairingCodeRules.normalizeDeviceId(prefs.getString(KEY, null))?.let { return it }
        val fresh = generate()
        prefs.edit().putString(KEY, fresh).apply()
        return fresh
    }

    private fun generate(): String {
        val bytes = ByteArray(PairingCodeRules.DEVICE_ID_LENGTH / 2)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
