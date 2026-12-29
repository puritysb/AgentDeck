package dev.agentdeck.net

import android.os.Build
import dev.agentdeck.util.DeviceProfileHolder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Spend the operator's code only after TLS verifies the imported server identity. */
object PairingCodeClient {
    private val JSON = "application/json; charset=utf-8".toMediaType()

    /** What the daemon said, translated into something a screen can show. */
    sealed interface Result {
        class Paired internal constructor(internal val token: String) : Result
        /**
         * Refused, and worth another try with a better code.
         * [attemptsRemaining] is what the daemon says is left in this window.
         */
        data class WrongCode(val attemptsRemaining: Int) : Result

        /** No window is open, or it closed. The operator must open a new one. */
        data object NoWindow : Result

        /** The window burnt through its attempts or its devices. */
        data object WindowClosed : Result

        /** Never reached the daemon. */
        data class Unreachable(val detail: String) : Result
    }

    suspend fun redeem(
        trust: LanTrust,
        code: String,
        deviceName: String = defaultDeviceName(),
        deviceKind: String = defaultDeviceKind(),
    ): Result = withContext(Dispatchers.IO) {
        val normalized = PairingCodeRules.normalize(code)
            ?: return@withContext Result.WrongCode(attemptsRemaining = -1)

        val body = JSONObject()
            .put("code", normalized)
            .put("name", deviceName)
            .put("kind", deviceKind)
            .toString()
            .toRequestBody(JSON)

        try {
            val request = Request.Builder().url(trust.pairUrl).post(body).build()
            val client = trust.client.newBuilder().callTimeout(10, TimeUnit.SECONDS).build()
            client.newCall(request).execute().use { response ->
                val bytes = response.peekBody(4097).bytes()
                if (bytes.size > 4096) return@withContext Result.Unreachable("pairing response too large")
                interpret(response.code, bytes.decodeToString())
            }
        } catch (_: Exception) {
            Result.Unreachable("Check the trust file, server address and device clock.")
        }
    }

    /**
     * The daemon's answer, as the thing to put on screen.
     *
     * Pure and internal so the branch table has a plain-JUnit test: it is the
     * whole difference between "type it again" and "go open a window on your
     * Mac", and getting it wrong strands a reader on a screen whose advice
     * cannot work. The statuses are the shared contract in
     * shared/src/pairing-code.ts, not this client's invention.
     */
    internal fun interpret(status: Int, body: String?): Result {
        val json = runCatching { JSONObject(body.orEmpty()) }.getOrNull()
        return when (status) {
            200 -> {
                val token = json?.opt("token") as? String
                if (token == null || !LanPairing.validToken(token)) {
                    Result.Unreachable("No valid device credential received.")
                } else Result.Paired(token)
            }
            // 401 covers both "no window" and "wrong code". They are the same
            // status on the wire on purpose — a closed daemon must not reveal
            // that somebody is pairing — so the body's error field is what
            // separates them, for the user's benefit only.
            401 -> when (json?.optString("error")) {
                "mismatch" -> Result.WrongCode(json.optInt("attemptsRemaining", -1))
                else -> Result.NoWindow
            }
            410, 429 -> Result.WindowClosed
            400 -> Result.WrongCode(json?.optInt("attemptsRemaining", -1) ?: -1)
            else -> Result.Unreachable("daemon answered $status")
        }
    }

    /** What the operator sees in the CLI as this device's name. */
    fun defaultDeviceName(): String {
        val model = Build.MODEL?.trim().orEmpty()
        val brand = Build.MANUFACTURER?.trim().orEmpty()
        return when {
            model.isEmpty() && brand.isEmpty() -> "Android device"
            model.startsWith(brand, ignoreCase = true) || brand.isEmpty() -> model
            else -> "$brand $model"
        }
    }

    /**
     * Coarse device kind, so the operator can tell which reader just paired.
     *
     * `DeviceProfileHolder.current` auto-detects when nothing has been installed
     * yet and never throws, so this needs no fallback of its own — and a wrong
     * label is not worth failing a pairing over either way.
     */
    fun defaultDeviceKind(): String =
        if (DeviceProfileHolder.current.isEink) "android-eink" else "android"
}
