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
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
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
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.round
import kotlin.math.sin
import kotlin.math.sqrt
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

/** Precompute once per sky reading. The edge pixel carries the remaining fraction of light. */
internal class SkyDiskRow(mask: String, fraction: Double, right: Boolean) {
    private val left = mask.indexOf('#')
    private val end = mask.lastIndexOf('#') + 1
    private val lit = (end - left) * fraction
    val solid = lit.toInt()
    val partial = (lit - solid).toFloat()
    val start = if (right) end - solid else left
    val fringe = if (right) start - 1 else start + solid
}

internal data class MoonPhase(val fraction: Double, val right: Boolean) {
    /** Join the circular limb to a half ellipse that changes sides at quarter Moon. */
    fun path(cx: Float, cy: Float, radius: Float) = Path().apply {
        val sweep = if (right) 180f else -180f
        val terminator = radius * (1 - 2 * fraction).toFloat()
        val width = abs(terminator)
        arcTo(Rect(cx - radius, cy - radius, cx + radius, cy + radius), -90f, sweep, true)
        if (width > 0) {
            arcTo(Rect(cx - width, cy - radius, cx + width, cy + radius),
                90f, if (terminator > 0) -sweep else sweep, false)
        }
        close()
    }
}

// Use the absolute instant for moonPhase, independent of the local clock used by skyOrbit.
private fun moonPhase(now: Long, southern: Boolean): MoonPhase {
    val t = (now.toDouble() - TerrariumRules.SKY_J2000_MS) / TerrariumRules.SKY_CENTURY_MS
    val rad = PI / 180
    fun angle(elements: DoubleArray) = (elements[0] + elements[1] * t) * rad
    val d = angle(TerrariumRules.SKY_LUNAR_ELONGATION)
    val m = angle(TerrariumRules.SKY_LUNAR_SOLAR_ANOMALY)
    val p = angle(TerrariumRules.SKY_LUNAR_ANOMALY)
    val c = TerrariumRules.SKY_LUNAR_CORRECTION
    val phase = d + rad * (c[0] * sin(p) + c[1] * sin(m) +
        c[2] * sin(2 * d - p) + c[3] * sin(2 * d) +
        c[4] * sin(2 * p) + c[5] * sin(d))
    return MoonPhase((1 - cos(phase)) / 2, (sin(phase) >= 0) != southern)
}

internal class AquariumSky(now: Long, reading: SkyReading, zone: ZoneId = ZoneId.systemDefault()) {
    private val local = Instant.ofEpochMilli(now).atZone(zone)
    private fun sample(curve: FloatArray): Float {
        val hour = local.hour
        return curve[hour] + (curve[(hour + 1) % curve.size] - curve[hour]) * (local.minute / 60f)
    }
    val night = local.hour !in TerrariumRules.SKY_DAY_START until TerrariumRules.SKY_NIGHT_START
    val orbit = run {
        val dayLength = TerrariumRules.SKY_NIGHT_START - TerrariumRules.SKY_DAY_START
        val elapsed = if (night) (local.hour + 24 - TerrariumRules.SKY_NIGHT_START) % 24
            else local.hour - TerrariumRules.SKY_DAY_START
        (elapsed + local.minute / 60f) / (if (night) 24 - dayLength else dayLength)
    }
    val visibility = minOf(1f, minOf(orbit, 1 - orbit) / TerrariumRules.SKY_EDGE_FADE)
    val moon = moonPhase(now, reading.southern)
    val lit = if (night) moon.fraction else 1.0
    val pixelRows = TerrariumRules.SKY_SUN.map { SkyDiskRow(it, lit, night && moon.right) }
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

    val water = h * TerrariumRules.SKY_WATERLINE
    val count = (w / TerrariumRules.SKY_SPACING).toInt().coerceIn(TerrariumRules.SKY_MIN_DROPS, TerrariumRules.SKY_MAX_DROPS)
    fun anchor(x: Float, y: Float) = if (pixel) Offset(round(x / cell) * cell, round(y / cell) * cell) else Offset(x, y)
    fun fleck(x: Float, y: Float, width: Float, height: Float, color: Color) {
        if (pixel) drawRect(color, anchor(x, y), Size(width, height))
        else drawOval(color, anchor(x, y), Size(width, height))
    }
    fun varied(pair: FloatArray, a: Float) = pair[0] + a * pair[1]
    fun variation(i: Int) = (i * TerrariumRules.SKY_STAR_STRIDE % TerrariumRules.SKY_STAR_PERIOD).toFloat() /
        TerrariumRules.SKY_STAR_PERIOD
    fun column(i: Int): Float {
        val index = (i * TerrariumRules.SKY_DROP_STRIDE + TerrariumRules.SKY_DROP_OFFSET) % TerrariumRules.SKY_DROP_PERIOD
        return w * index / TerrariumRules.SKY_DROP_PERIOD
    }

    fun clearSky() {
        val inset = TerrariumRules.SKY_ORBIT_INSET
        val x = w * (inset + sky.orbit * (1 - 2 * inset))
        val y = h * (TerrariumRules.SKY_ORBIT_LOW - TerrariumRules.SKY_ORBIT_RISE * sin(sky.orbit * PI.toFloat()))
        val diameter = minOf(h, w) * TerrariumRules.SKY_DISK_SIZE
        val radius = diameter / 2
        if (sky.night) {
            for (i in 0 until count) {
                val sx = column(i)
                val sy = h * (TerrariumRules.SKY_STAR_TOP + variation(i * i + i + 1) * TerrariumRules.SKY_STAR_DEPTH)
                if (sky.lit >= TerrariumRules.SKY_MOON_CUTOFF &&
                    hypot(sx - x, sy - y) < radius * TerrariumRules.SKY_STAR_CLEARANCE) continue
                val a = variation(i * i + 1)
                val side = maxOf(1f, cell * varied(TerrariumRules.SKY_STAR_SIZE, a))
                val alpha = varied(TerrariumRules.SKY_STAR_ALPHA, a) * (1 - sky.twilight)
                fleck(sx, sy, side, side, light.copy(alpha = alpha))
            }
        }
        if (sky.lit < TerrariumRules.SKY_MOON_CUTOFF || sky.visibility <= 0) return
        val color = if (sky.night) DesignTokens.UI.hudText else DesignTokens.Tide.s100
        val opacity = TerrariumRules.SKY_DISK_OPACITY * sky.visibility
        val radiance = sky.visibility * sqrt(sky.lit).toFloat()
        if (pixel) {
            val n = sky.pixelRows.size
            val unit = maxOf(1f, floor(diameter / n))
            val left = round(x - unit * n / 2)
            val top = maxOf(0f, round(y - unit * n / 2))
            sky.pixelRows.forEachIndexed { i, row ->
                val rowY = top + i * unit
                if (row.solid > 0) {
                    drawRect(color, Offset(left + row.start * unit, rowY), Size(row.solid * unit, unit), alpha = opacity)
                }
                if (row.partial > 0) {
                    drawRect(color, Offset(left + row.fringe * unit, rowY), Size(unit, unit), alpha = opacity * row.partial)
                }
            }
        } else {
            val center = Offset(x, y)
            val glow = color.copy(alpha = TerrariumRules.SKY_HALO_OPACITY * radiance)
            val halo = Brush.radialGradient(listOf(glow, Color.Transparent), center, radius * TerrariumRules.SKY_HALO_SIZE)
            drawRect(halo, size = Size(w, h))
            val face = Brush.verticalGradient(listOf(light, color), startY = y - radius, endY = y + radius)
            if (sky.night) drawPath(sky.moon.path(x, y, radius), face, alpha = opacity)
            else drawCircle(face, radius, center, alpha = opacity)
        }
        TerrariumRules.SKY_REFLECTION_WIDTHS.forEachIndexed { i, scale ->
            val dx = diameter * TerrariumRules.SKY_REFLECTION_OFFSETS[i]
            val dy = h * TerrariumRules.SKY_REFLECTION_STEP * (i + 1)
            val alpha = TerrariumRules.SKY_REFLECTION_OPACITY * radiance / (i + 1)
            fleck(x + dx - radius * scale, water + dy, diameter * scale, maxOf(1f, cell / 2), color.copy(alpha = alpha))
        }
    }

    fun clouds() {
        val fog = sky.condition == "fog"
        val top = if (fog) TerrariumRules.SKY_FOG_TOP else TerrariumRules.SKY_CLOUD_TOP
        val depth = if (fog) TerrariumRules.SKY_FOG_DEPTH else TerrariumRules.SKY_CLOUD_DEPTH
        val banks = maxOf(2, (w / TerrariumRules.SKY_CLOUD_SPACING).toInt() + 1)
        val ink = light.copy(alpha = TerrariumRules.SKY_CLOUD_OPACITY)
        val cloud = Path()
        for (i in 0 until banks) {
            val a = variation(i * i + i + 1)
            val x = (i + a) * w / banks
            val y = h * (top + a * depth)
            val span = h * TerrariumRules.SKY_CLOUD_WIDTH * (TerrariumRules.SKY_CLOUD_MIN_SCALE + a)
            if (fog) {
                fleck(x - span, y, span * 2, cell, ink)
                fleck(x - span / 2, y - cell * 2, span, cell, ink)
            } else {
                cloud.reset()
                for (j in TerrariumRules.SKY_CLOUD_X.indices) {
                    val origin = anchor(x + span * TerrariumRules.SKY_CLOUD_X[j], y + h * TerrariumRules.SKY_CLOUD_Y[j])
                    val lobe = Rect(origin, Size(span * TerrariumRules.SKY_CLOUD_W[j], h * TerrariumRules.SKY_CLOUD_H[j]))
                    if (pixel) cloud.addRect(lobe) else cloud.addOval(lobe)
                }
                drawPath(cloud, ink)
            }
        }
    }

    fun precipitation() {
        for (i in 0 until count) {
            val x = column(i)
            val phase = i * TerrariumRules.SKY_PHASE_STRIDE + tick * (if (sky.wet) TerrariumRules.SKY_RAIN_STEP else 1)
            val fraction = (phase % TerrariumRules.SKY_CYCLE).toFloat() / TerrariumRules.SKY_CYCLE
            val a = variation(i)
            if (sky.snow) {
                val side = cell * varied(TerrariumRules.SKY_SNOW_SIZE, a)
                val sway = sin((fraction + a) * 2 * PI.toFloat()) * h * TerrariumRules.SKY_SNOW_DRIFT
                fleck(x + sway, fraction * water, side, side, light.copy(alpha = varied(TerrariumRules.SKY_SNOW_ALPHA, a)))
            } else if (fraction < TerrariumRules.SKY_SPLASH_START) {
                val fall = fraction / TerrariumRules.SKY_SPLASH_START
                val drift = h * TerrariumRules.SKY_RAIN_DRIFT
                val length = h * varied(TerrariumRules.SKY_RAIN_LENGTH, a)
                val top = Offset(x + drift * (1 - fall), fall * (water - length))
                val ink = light.copy(alpha = varied(TerrariumRules.SKY_RAIN_ALPHA, a))
                if (pixel) {
                    fleck(top.x, top.y, maxOf(1f, cell / 2), length, ink)
                } else {
                    drawLine(ink, top, Offset(top.x - drift * length / water, top.y + length), strokeWidth = maxOf(1f, cell / 3))
                }
            } else {
                val spread = (fraction - TerrariumRules.SKY_SPLASH_START) / (1 - TerrariumRules.SKY_SPLASH_START)
                val radius = cell * (1 + 2 * spread)
                val alpha = (1 - spread) * TerrariumRules.SKY_SPLASH_ALPHA
                fleck(x - radius, water, 2 * radius, maxOf(1f, cell / 3), light.copy(alpha = alpha))
            }
        }
    }

    when {
        !sky.overcast -> clearSky()
        sky.wet || sky.snow -> precipitation()
        else -> clouds()
    }
}
