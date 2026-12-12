package dev.agentdeck.terrarium

import android.animation.ValueAnimator
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import dev.agentdeck.net.DeviceIdentity
import dev.agentdeck.net.PairingCodeRules
import dev.agentdeck.net.PairingCredential
import dev.agentdeck.ui.theme.DesignTokens
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit
import kotlin.math.round
import kotlin.math.sin
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request

@Serializable
internal data class SkyReading(
    val southern: Boolean = false,
    val code: Int? = null,
    val issuedAt: Long? = null,
    val validUntil: Long? = null,
    val source: String? = null,
) {
    fun condition(now: Long): String? {
        if (source != "met-no" || issuedAt == null || validUntil == null || code == null ||
            issuedAt > now || issuedAt <= now - TerrariumRules.SKY_MAX_AGE_MS || validUntil <= now
        ) return null
        return TerrariumRules.SKY_CONDITIONS[code]
    }
}

internal class AquariumSky(now: Long, reading: SkyReading, zone: ZoneId = ZoneId.systemDefault()) {
    private val local = Instant.ofEpochMilli(now).atZone(zone)
    private fun sample(curve: FloatArray): Float {
        val hour = local.hour
        return curve[hour] + (curve[(hour + 1) % curve.size] - curve[hour]) * (local.minute / 60f)
    }
    val orbit = ((local.hour + 6) % 12 + local.minute / 60f) / 12
    val daylight = sample(TerrariumRules.SKY_DAY)
    val twilight = sample(TerrariumRules.SKY_GLOW)
    val season = TerrariumRules.SKY_SEASONS[(local.monthValue - 1 + if (reading.southern) 6 else 0) % 12]
    val condition = reading.condition(now)
    val wet = condition == "rain" || condition == "storm"
    val snow = condition == "snow"
    val overcast = wet || snow || condition == "fog" || condition == "cloud"
    val tint = when (season) {
        "spring" -> DesignTokens.Kelp.s300
        "summer" -> DesignTokens.Kelp.s500
        "autumn" -> DesignTokens.Coral.s500
        else -> DesignTokens.Tide.s100
    }
}

internal object SkyWeather {
    private val json = Json { ignoreUnknownKeys = true }
    private val client by lazy {
        OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(TerrariumRules.SKY_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    }

    fun request(endpoint: String, device: String?): Request {
        require(endpoint.startsWith("ws://", true) || endpoint.startsWith("wss://", true))
        val base = Request.Builder().url(endpoint).build().url
        require(base.username.isEmpty() && base.password.isEmpty())
        return Request.Builder().url(base.newBuilder().encodedPath(TerrariumRules.SKY_PATH)
            .query(null).fragment(null).build()).apply {
            PairingCredential.tokenIn(endpoint)?.let { header("Authorization", "Bearer $it") }
            device?.let { header(PairingCodeRules.DEVICE_ID_HEADER, it) }
        }.build()
    }

    suspend fun fetch(endpoint: String): SkyReading = withContext(Dispatchers.IO) {
        client.newCall(request(endpoint, DeviceIdentity.current)).execute().use { response ->
            if (!response.isSuccessful) return@withContext SkyReading()
            val bytes = response.peekBody(4096).bytes()
            if (bytes.size >= 4096) return@withContext SkyReading()
            json.decodeFromString<SkyReading>(bytes.decodeToString())
        }
    }
}

internal val LocalPixelSky = compositionLocalOf<(DrawScope.() -> Unit)?> { null }

@Composable
internal fun AquariumSkyLayer(endpoint: String?, pixel: Boolean, enabled: Boolean, habitat: @Composable () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var reading by remember(endpoint) { mutableStateOf(SkyReading()) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val sky = remember(now, reading) { AquariumSky(now, reading) }
    val tick = remember { mutableIntStateOf(0) }
    LaunchedEffect(lifecycle, endpoint, enabled) {
        if (!enabled) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            launch {
                while (isActive) {
                    now = System.currentTimeMillis()
                    delay(60_000)
                }
            }
            if (endpoint != null) launch {
                while (isActive) {
                    try {
                        reading = SkyWeather.fetch(endpoint)
                        now = System.currentTimeMillis()
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        // A missed refresh can retain a reading only until its local expiry.
                    }
                    delay(TerrariumRules.SKY_REFRESH_MS)
                }
            }
        }
    }
    LaunchedEffect(lifecycle, sky.condition, pixel, enabled) {
        if (!enabled) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (isActive && (sky.wet || sky.snow) && ValueAnimator.areAnimatorsEnabled()) {
                delay(1000L / if (pixel) TerrariumRules.SKY_PIXEL_HZ else TerrariumRules.SKY_LIVING_HZ)
                tick.intValue = (tick.intValue + 1) % TerrariumRules.SKY_CYCLE
            }
        }
    }
    Box(Modifier.fillMaxSize()) {
        val background: (DrawScope.() -> Unit)? = if (enabled && pixel) {
            { drawSky(sky, true, tick.intValue) }
        } else null
        CompositionLocalProvider(LocalPixelSky provides background) { habitat() }
        if (enabled && !pixel) Canvas(Modifier.fillMaxSize()) { drawSky(sky, false, tick.intValue) }
        if (enabled && sky.condition != null) {
            Text("MET Norway", color = DesignTokens.Tide.s50, fontSize = 10.sp,
                modifier = Modifier.align(Alignment.TopEnd).padding(top = 8.dp, end = 52.dp)
                    .background(TerrariumColors.DeepSea.copy(alpha = 0.8f)).padding(4.dp))
        }
    }
}

private fun DrawScope.drawSky(sky: AquariumSky, pixel: Boolean, tick: Int) {
    val w = size.width
    val h = size.height * TerrariumRules.SKY_FRACTION
    if (w <= 0 || h <= 0) return
    val cell = round(size.minDimension / TerrariumRules.PIXEL_SHORT_EDGE).coerceAtLeast(1f)
    val light = DesignTokens.Tide.s50
    val strength = if (sky.overcast) TerrariumRules.SKY_LIGHT_OVERCAST else TerrariumRules.SKY_LIGHT_CLEAR
    fun wash(color: Color, opacity: Float) {
        if (opacity <= 0f) return
        if (pixel) {
            val step = h / TerrariumRules.PIXEL_DEPTH_BANDS
            repeat(TerrariumRules.PIXEL_DEPTH_BANDS) { i ->
                val y = i * step
                drawRect(color, Offset(0f, round(y)), Size(w, round(y + step) - round(y)),
                    alpha = opacity * (1 - y / h))
            }
        } else {
            drawRect(Brush.verticalGradient(listOf(color.copy(alpha = opacity), Color.Transparent), endY = h),
                size = Size(w, h))
        }
    }
    wash(sky.tint, TerrariumRules.SKY_LIGHT_BASE + sky.daylight * strength)
    wash(DesignTokens.Coral.s500, sky.twilight * strength)
    wash(TerrariumColors.DeepSea, (1 - sky.daylight) * TerrariumRules.SKY_SHADOW)
    if (sky.overcast) wash(if (sky.condition == "storm") TerrariumColors.DeepSea else DesignTokens.Ink.s300,
        if (sky.condition == "fog") TerrariumRules.SKY_MIST else TerrariumRules.SKY_HAZE)

    fun fleck(x: Float, y: Float, width: Float, height: Float, color: Color) {
        if (pixel) drawRect(color, Offset(round(x / cell) * cell, round(y / cell) * cell), Size(width, height))
        else drawOval(color, Offset(x, y), Size(width, height))
    }
    if (!sky.overcast) {
        val moon = sky.daylight < TerrariumRules.SKY_NIGHT_LEVEL
        val sprite = if (moon) TerrariumRules.SKY_MOON else TerrariumRules.SKY_SUN
        val unit = minOf(cell, h / 12)
        val x = w * (0.16f + sky.orbit * 0.68f)
        val y = h * (0.42f - 0.30f * sin(sky.orbit * kotlin.math.PI.toFloat()))
        val color = light.copy(alpha = 0.76f)
        if (pixel) {
            sprite.forEachIndexed { row, line ->
                line.forEachIndexed { column, point ->
                    if (point == '#') drawRect(color, Offset(round(x) + column * unit, round(y) + row * unit), Size(unit, unit))
                }
            }
        } else {
            val diameter = sprite.size * unit
            fleck(x, y, diameter, diameter, color)
            if (moon) fleck(x + unit * 2, y - unit, diameter, diameter, TerrariumColors.DeepSea.copy(alpha = 0.95f))
        }
    }
    repeat((w / TerrariumRules.SKY_SPACING).toInt().coerceIn(TerrariumRules.SKY_MIN_DROPS, TerrariumRules.SKY_MAX_DROPS)) { i ->
        val column = (i * TerrariumRules.SKY_DROP_STRIDE + TerrariumRules.SKY_DROP_OFFSET) % TerrariumRules.SKY_DROP_PERIOD
        val x = column.toFloat() / TerrariumRules.SKY_DROP_PERIOD * w
        val phase = i * TerrariumRules.SKY_PHASE_STRIDE + tick * (if (sky.wet) TerrariumRules.SKY_RAIN_STEP else 1)
        val fraction = (phase % TerrariumRules.SKY_CYCLE).toFloat() / TerrariumRules.SKY_CYCLE
        val y = h * (0.05f + fraction * 0.76f)
        when {
            sky.wet && fraction < TerrariumRules.SKY_SPLASH_START -> fleck(x, y, cell * 0.6f, cell * 2, light.copy(alpha = 0.48f))
            sky.wet -> {
                val r = cell * (2 + 9 * (fraction - TerrariumRules.SKY_SPLASH_START))
                fleck(x - r, h * TerrariumRules.SKY_WATERLINE, 2 * r, cell * 0.5f, light.copy(alpha = 1 - fraction))
            }
            sky.snow -> fleck(x + sin(fraction * 6) * cell, y, cell, cell, light.copy(alpha = 0.62f))
            sky.overcast -> fleck(x, h * (i % 5 + 1) / 9, cell * 6, cell, light.copy(alpha = 0.09f))
            sky.daylight < TerrariumRules.SKY_NIGHT_LEVEL -> fleck(x, h * (i % 7 + 1) / 10, cell * 0.6f, cell * 0.6f, light.copy(alpha = 0.42f))
            i % 3 == 0 -> fleck(x, h * 0.36f, cell * 3, cell, sky.tint.copy(alpha = 0.6f))
        }
    }
}
