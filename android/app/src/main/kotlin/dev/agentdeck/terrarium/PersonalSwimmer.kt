package dev.agentdeck.terrarium

import android.graphics.BitmapFactory
import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import dev.agentdeck.net.DeckAssistant
import dev.agentdeck.net.ExternalTaskArt
import dev.agentdeck.ui.theme.DesignTokens
import java.util.Base64
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/** Only allow bundled models. These ids never enter session inspection or task controls. */
internal fun personalSwimmers(rows: List<DeckAssistant>): List<AquariumResident> =
    DeckAssistant.dashboardTasks(rows.filter { it.personal }).distinctBy { it.id }.mapNotNull { app ->
        val kind = app.taskProvider ?: app.id
        if (app.taskProvider == null) {
            if (kind !in setOf("muse", "pickle") ||
                app.phase !in setOf("ready", "opening", "waiting", "answered", "blocked", "unknown", "error")) return@mapNotNull null
        } else if (kind !in setOf("gemini", "claude-duet") || app.phase !in ExternalTaskArt.labels) return@mapNotNull null
        val title = app.name + (app.taskTag(rows)?.let { " · $it" } ?: "")
        val state = when (app.phase) {
            "opening", "working" -> OctopusVisualState.WORKING
            "waiting" -> OctopusVisualState.ASKING
            else -> OctopusVisualState.FLOATING
        }
        AquariumResident("assistant|" + app.id, kind, title, state, observation = app.label,
            failed = app.phase == "error" || app.phase == "blocked")
    }

// Three or four rows have to fit above the substrate, even on a portrait phone.
internal fun swimmingHeight(row: Int, rows: Int): Float =
    if (rows <= 1) 2.8f else 4f - row * (1.6f.coerceAtMost(2.15f / (rows - 1)))

internal data class PersonalHabitatSlot(
    val homeX: Float, val homeY: Float, val homeZ: Float,
    val berthX: Float, val berthY: Float, val berthZ: Float,
    val scale: Float,
)

internal fun personalHabitatSlot(kind: String, siblingIndex: Int, siblingCount: Int, aspect: Float): PersonalHabitatSlot {
    val width = (TerrariumRules.PERSONAL_HABITAT_LANE_ASPECT_REFERENCE * aspect)
        .coerceIn(TerrariumRules.NATIVE_FLOOR_MIN_WIDTH, TerrariumRules.NATIVE_FLOOR_MAX_WIDTH)
    val lane = (width / TerrariumRules.PERSONAL_HABITAT_LANE_ASPECT_REFERENCE)
        .coerceIn(TerrariumRules.PERSONAL_HABITAT_LANE_MIN_SCALE, TerrariumRules.PERSONAL_HABITAT_LANE_MAX_SCALE)
    val offset = siblingIndex - (max(1, siblingCount) - 1) / 2f
    val sx = offset * TerrariumRules.PERSONAL_HABITAT_SIBLING_STEP_X
    val sy = offset * TerrariumRules.PERSONAL_HABITAT_SIBLING_STEP_Y
    val sz = offset * TerrariumRules.PERSONAL_HABITAT_SIBLING_STEP_Z
    return when (kind) {
        "gemini" -> PersonalHabitatSlot(
            TerrariumRules.PERSONAL_HABITAT_GEMINI_HOME_X * lane + sx * .5f,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_HOME_Y,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_HOME_Z + sz * .5f,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_BERTH_X * lane - sx,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_BERTH_Y - sy * .7f,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_BERTH_Z + sz,
            TerrariumRules.PERSONAL_HABITAT_GEMINI_SCALE,
        )
        "claude-duet" -> PersonalHabitatSlot(
            TerrariumRules.PERSONAL_HABITAT_DUET_HOME_X * lane,
            TerrariumRules.PERSONAL_HABITAT_DUET_HOME_Y + sy * .35f,
            TerrariumRules.PERSONAL_HABITAT_DUET_HOME_Z + sz * .5f,
            TerrariumRules.PERSONAL_HABITAT_DUET_BERTH_X * lane - sx,
            TerrariumRules.PERSONAL_HABITAT_DUET_BERTH_Y + sy * .75f,
            TerrariumRules.PERSONAL_HABITAT_DUET_BERTH_Z + sz,
            TerrariumRules.PERSONAL_HABITAT_DUET_SCALE,
        )
        "muse" -> PersonalHabitatSlot(
            TerrariumRules.PERSONAL_HABITAT_MUSE_HOME_X * lane,
            TerrariumRules.PERSONAL_HABITAT_MUSE_HOME_Y + sy * .35f,
            TerrariumRules.PERSONAL_HABITAT_MUSE_HOME_Z + sz * .5f,
            TerrariumRules.PERSONAL_HABITAT_MUSE_BERTH_X * lane + sx,
            TerrariumRules.PERSONAL_HABITAT_MUSE_BERTH_Y + sy * .75f,
            TerrariumRules.PERSONAL_HABITAT_MUSE_BERTH_Z + sz,
            TerrariumRules.PERSONAL_HABITAT_MUSE_SCALE,
        )
        else -> PersonalHabitatSlot(
            TerrariumRules.PERSONAL_HABITAT_PICKLE_HOME_X * lane,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_HOME_Y,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_HOME_Z + sz * .4f,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_BERTH_X * lane + sx,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_BERTH_Y + sy * .65f,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_BERTH_Z + sz,
            TerrariumRules.PERSONAL_HABITAT_PICKLE_SCALE,
        )
    }
}

internal fun personalCanvasHome(kind: String): Pair<Float, Float> = when (kind) {
    "gemini" -> TerrariumRules.PERSONAL_HABITAT_GEMINI_CANVAS_HOME_X to TerrariumRules.PERSONAL_HABITAT_GEMINI_CANVAS_HOME_Y
    "claude-duet" -> TerrariumRules.PERSONAL_HABITAT_DUET_CANVAS_HOME_X to TerrariumRules.PERSONAL_HABITAT_DUET_CANVAS_HOME_Y
    "muse" -> TerrariumRules.PERSONAL_HABITAT_MUSE_CANVAS_HOME_X to TerrariumRules.PERSONAL_HABITAT_MUSE_CANVAS_HOME_Y
    else -> TerrariumRules.PERSONAL_HABITAT_PICKLE_CANVAS_HOME_X to TerrariumRules.PERSONAL_HABITAT_PICKLE_CANVAS_HOME_Y
}

internal fun personalCanvasBerth(kind: String, siblingIndex: Int, siblingCount: Int): Pair<Float, Float> {
    val offset = siblingIndex - (max(1, siblingCount) - 1) / 2f
    return when (kind) {
        "gemini" -> (TerrariumRules.PERSONAL_HABITAT_GEMINI_CANVAS_BERTH_X - offset * .055f) to
            (TerrariumRules.PERSONAL_HABITAT_GEMINI_CANVAS_BERTH_Y + offset * .045f)
        "claude-duet" -> (TerrariumRules.PERSONAL_HABITAT_DUET_CANVAS_BERTH_X - offset * .055f) to
            (TerrariumRules.PERSONAL_HABITAT_DUET_CANVAS_BERTH_Y + offset * .045f)
        "muse" -> (TerrariumRules.PERSONAL_HABITAT_MUSE_CANVAS_BERTH_X + offset * .055f) to
            (TerrariumRules.PERSONAL_HABITAT_MUSE_CANVAS_BERTH_Y + offset * .045f)
        else -> (TerrariumRules.PERSONAL_HABITAT_PICKLE_CANVAS_BERTH_X + offset * .055f) to
            (TerrariumRules.PERSONAL_HABITAT_PICKLE_CANVAS_BERTH_Y - offset * .04f)
    }
}

/** One reusable habitat motion and pose per Filament instance. Angles below are radians. */
internal class SwimmerPose(private val offset: Float = 0f) {
    var arrival = 0f
    var lift = 0f
    var stretch = 0f
    var roll = 0f
    var pitch = 0f
    var depth = 0f
    var scale = 1f
    var blink = 0f
    var detail = 0f
    var fatigue = 0f
    var x = 0f
    var y = 0f
    var z = 0f
    var yaw = 0f
    private var elapsed = 0f
    private var initialized = false

    val visible: Boolean get() = arrival > .02f
    val dockScale: Float
        get() {
            val p = arrival * arrival * (3f - 2f * arrival)
            return TerrariumRules.PERSONAL_HABITAT_COMPACT_SCALE +
                (1f - TerrariumRules.PERSONAL_HABITAT_COMPACT_SCALE) * p
        }

    fun stepHabitat(
        kind: String, dt: Float, slot: PersonalHabitatSlot, active: Boolean,
        effort: Float, attention: Float, animate: Boolean,
    ) {
        if (!initialized) {
            x = slot.homeX; y = slot.homeY; z = slot.homeZ; initialized = true
        }
        if (!animate || dt <= 0f) {
            arrival = if (active) 1f else 0f
            x = if (active) slot.berthX else slot.homeX
            y = if (active) slot.berthY else slot.homeY
            z = if (active) slot.berthZ else slot.homeZ
            yaw = 0f
            return
        }
        val step = dt.coerceIn(0f, .05f)
        elapsed += step
        arrival = if (active) min(1f, arrival + step * TerrariumRules.PERSONAL_HABITAT_EMERGE_RATE)
            else max(0f, arrival - step * TerrariumRules.PERSONAL_HABITAT_RETIRE_RATE)
        val p = arrival * arrival * (3f - 2f * arrival)
        val arc = sin(p * PI.toFloat())
        var tx = slot.homeX + (slot.berthX - slot.homeX) * p
        var ty = slot.homeY + (slot.berthY - slot.homeY) * p
        var tz = slot.homeZ + (slot.berthZ - slot.homeZ) * p
        when (kind) {
            "gemini" -> { tx += arc * .28f * sin(p * 1.5f * PI.toFloat()); tz += arc * .24f }
            "claude-duet" -> { tz += arc * .36f; ty += arc * .16f }
            "muse" -> { ty += arc * .28f; tz += arc * .22f }
            else -> { ty += arc * .32f; tz += arc * .18f }
        }
        val t = elapsed * TerrariumRules.PERSONAL_HABITAT_TRAVEL_RATE + offset
        val orbit = (TerrariumRules.PERSONAL_HABITAT_IDLE_ORBIT +
            (TerrariumRules.PERSONAL_HABITAT_WORK_ORBIT - TerrariumRules.PERSONAL_HABITAT_IDLE_ORBIT) * effort) *
            (1f - attention * .75f) * p
        when (kind) {
            "gemini" -> {
                tx += sin(t) * orbit * .9f
                ty += sin(t * 2f) * orbit * .35f + sin(elapsed * 1.1f + offset) * .04f
                tz += cos(t) * orbit * .45f
            }
            "claude-duet" -> {
                tx += sin(t * .85f) * orbit
                ty += sin(t * 1.7f) * orbit * .28f
                tz += sin(t * .65f) * orbit * .42f
            }
            "muse" -> {
                tx += sin(t * .72f) * orbit * .85f
                ty += sin(t * 1.35f) * orbit * .34f
                tz += cos(t * .72f) * orbit * .38f
            }
            else -> {
                tx += sin(t * .95f) * orbit * .85f
                ty += abs(sin(t * 1.9f)) * orbit * .42f
                tz += sin(t * .75f) * orbit * .30f
            }
        }
        if (attention > .01f) tz += .18f * attention * p
        val blend = 1f - exp(-step * 4.2f)
        val nx = x + (tx - x) * blend
        val ny = y + (ty - y) * blend
        val nz = z + (tz - z) * blend
        val vx = (nx - x) / max(step, .001f)
        val vz = (nz - z) / max(step, .001f)
        yaw = (atan2(vx, .55f + abs(vz)) * .72f).coerceIn(-.42f, .42f)
        x = nx; y = ny; z = nz
    }

    fun update(item: AquariumResident, dt: Float, phase: Float, effort: Float, attention: Float, animate: Boolean) {
        if (!initialized) {
            arrival = if (animate) (arrival + dt / .85f).coerceAtMost(1f) else 1f
        }
        val t = if (animate) phase else 0f
        val active = if (animate) effort else 0f
        val alert = if (animate) attention else if (item.state == OctopusVisualState.ASKING) 1f else 0f
        val target = if (item.failed) 1f else 0f
        fatigue += (target - fatigue) * if (animate) (1f - exp(-dt * 3f)) else 1f
        val swing = sin(t)
        val work = swing * active
        pitch = .18f * fatigue - .10f * alert
        roll = .035f * sin(t * .74f)
        lift = .028f * sin(t * .82f) - .06f * fatigue
        depth = .08f * alert
        scale = dockScale.coerceAtLeast(.05f)
        blink = if (animate) max(0f, cos(t * 1.52f)).pow(80) else 0f
        when (item.kind) {
            "gemini" -> {
                lift += .095f * active * max(0f, swing).pow(3)
                detail = work * .22f
                pitch += work * .16f
            }
            "claude-duet" -> {
                roll += .15f * work
                detail = -.09f * sin(t - .55f) * active
            }
            "muse" -> {
                pitch += .16f * work
                roll += .16f * alert
                detail = .14f + .30f * alert + .24f * active * (1f + swing)
            }
            "pickle" -> {
                val bounce = max(0f, sin(t * 2f)) * (.76f + .24f * swing)
                lift += .11f * bounce * (active + alert)
                stretch = if (animate) .072f * (active + alert) * sin(t * 2f + .8f) else 0f
                roll += .08f * work
            }
        }
    }
}

private val personalGeminiMark: ImageBitmap? by lazy {
    val encoded = ExternalTaskArt.providers["gemini"]?.png ?: return@lazy null
    val bytes = runCatching { Base64.getDecoder().decode(encoded) }.getOrNull() ?: return@lazy null
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}

private val PERSONAL_TAG_PAINT = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = DesignTokens.Tide.s50.toArgb()
    textAlign = Paint.Align.CENTER
    typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
}

/** 2D Pixel Aquarium personal agent resident sharing SSOT underwater homes,
 * arrival arcs and Aquarium-Tide token colours with the Apple renderer. */
internal class PersonalAgent2D(
    val id: String,
    val kind: String,
    var title: String,
    var state: OctopusVisualState,
    var failed: Boolean,
    var berthX: Float,
    var berthY: Float,
) {
    private val home = personalCanvasHome(kind)
    private val offset = ((id.hashCode().toLong() and 65535L) / 65535f) * 2f * PI.toFloat()
    var active = true
    var emergence = 0f; private set
    private var elapsed = 0f
    private var phase = offset
    private var effort = 0f
    private var attention = 0f
    var x = home.first; private set
    var y = home.second; private set
    val visible: Boolean get() = emergence > .02f

    fun update(dt: Float, animate: Boolean = true) {
        if (!animate || dt <= 0f) {
            emergence = if (active) 1f else 0f
            effort = if (state == OctopusVisualState.WORKING) 1f else 0f
            attention = if (state == OctopusVisualState.ASKING) 1f else 0f
            x = if (active) berthX else home.first
            y = if (active) berthY else home.second
            return
        }
        val step = dt.coerceIn(0f, .05f)
        elapsed += step
        val blend = 1f - exp(-step * 3f)
        effort += ((if (state == OctopusVisualState.WORKING) 1f else 0f) - effort) * blend
        attention += ((if (state == OctopusVisualState.ASKING) 1f else 0f) - attention) * blend
        val idle = TerrariumRules.NATIVE_ACTIVITY_IDLE_RATE
        val period = ExternalTaskArt.motion[kind]?.period
        val rate = if (period == null) idle + effort * TerrariumRules.NATIVE_ACTIVITY_WORK_RATE
            else idle + (2000f * PI.toFloat() / period - idle) * max(effort, attention)
        phase += step * rate
        emergence = if (active) min(1f, emergence + step * TerrariumRules.PERSONAL_HABITAT_EMERGE_RATE)
            else max(0f, emergence - step * TerrariumRules.PERSONAL_HABITAT_RETIRE_RATE)
        val p = emergence * emergence * (3f - 2f * emergence)
        val arc = sin(p * PI.toFloat())
        var tx = home.first + (berthX - home.first) * p
        var ty = home.second + (berthY - home.second) * p
        when (kind) {
            "gemini" -> tx += arc * .025f * sin(p * 1.5f * PI.toFloat())
            "claude-duet" -> ty -= arc * .025f
            "muse" -> ty -= arc * .032f
            else -> ty -= arc * .042f
        }
        val t = elapsed * TerrariumRules.PERSONAL_HABITAT_TRAVEL_RATE + offset
        val orbit = (.008f + .014f * effort) * (1f - attention * .75f) * p
        when (kind) {
            "gemini" -> { tx += sin(t) * orbit; ty += sin(t * 2f) * orbit * .5f }
            "claude-duet" -> { tx += sin(t * .85f) * orbit * 1.1f; ty += sin(t * 1.7f) * orbit * .4f }
            "muse" -> { tx += sin(t * .72f) * orbit * .9f; ty += sin(t * 1.35f) * orbit * .45f }
            else -> { tx += sin(t * .95f) * orbit * .9f; ty -= abs(sin(t * 1.9f)) * orbit * .75f }
        }
        val moveBlend = 1f - exp(-step * 4.5f)
        x += (tx - x) * moveBlend
        y += (ty - y) * moveBlend
    }

    fun draw(scope: DrawScope) {
        if (!visible) return
        val w = scope.size.width
        val h = scope.size.height
        val cx = x * w
        val cy = y * h
        val p = emergence * emergence * (3f - 2f * emergence)
        val dock = TerrariumRules.PERSONAL_HABITAT_COMPACT_SCALE +
            (1f - TerrariumRules.PERSONAL_HABITAT_COMPACT_SCALE) * p
        val r = min(w, h) * TerrariumRules.PERSONAL_HABITAT_CANVAS_SIZE_FRAC * dock
        val alpha = min(1f, emergence * 1.35f)
        val swing = sin(phase) * effort
        val blink = max(0f, cos(phase * 1.52f)).pow(80)
        val tiltDeg = Math.toDegrees(when (kind) {
            "gemini" -> swing * .14
            "claude-duet" -> swing * .16
            "muse" -> attention * .16 + sin(phase * .7) * .04
            else -> swing * .09
        }).toFloat()

        scope.withTransform({
            translate(cx, cy)
            rotate(tiltDeg, pivot = Offset.Zero)
        }) {
            when (kind) {
                "gemini" -> {
                    if (emergence < .98f) {
                        drawOval(
                            color = DesignTokens.Tide.s50.copy(alpha = .14f * (1f - emergence) * alpha),
                            topLeft = Offset(-r * .65f, -r * 2.2f),
                            size = Size(r * 1.3f, r * 2.4f),
                        )
                    }
                    val bmp = personalGeminiMark
                    if (bmp != null) {
                        val side = (r * 2f).roundToInt().coerceAtLeast(2)
                        drawImage(bmp, dstOffset = IntOffset(-side / 2, -side / 2),
                            dstSize = IntSize(side, side), alpha = alpha)
                    } else {
                        val star = Path().apply {
                            moveTo(0f, -r)
                            quadraticTo(r * .16f, -r * .16f, r, 0f)
                            quadraticTo(r * .16f, r * .16f, 0f, r)
                            quadraticTo(-r * .16f, r * .16f, -r, 0f)
                            quadraticTo(-r * .16f, -r * .16f, 0f, -r)
                            close()
                        }
                        drawPath(star, DesignTokens.UI.cyan, alpha = alpha)
                    }
                }
                "claude-duet" -> {
                    drawCircle(DesignTokens.Brand.claudeCode, radius = r * .92f, center = Offset.Zero, alpha = alpha)
                    drawCircle(DesignTokens.Coral.s700.copy(alpha = .45f * alpha), radius = r * .92f,
                        center = Offset.Zero, style = Stroke(width = max(1f, r * .08f)))
                    val ribbon = Path().apply {
                        val steps = 48
                        for (i in 0..steps) {
                            val t = i.toFloat() / steps
                            val a = 4f * PI.toFloat() * t
                            val px = (.78f * (t - .5f) + .165f * sin(a)) * r * 1.65f
                            val py = (.012f + .146f * cos(a)) * r * 1.65f
                            if (i == 0) moveTo(px, py) else lineTo(px, py)
                        }
                    }
                    drawPath(ribbon, DesignTokens.Ink.s900, alpha = alpha,
                        style = Stroke(width = max(1.6f, r * .17f), cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
                "muse" -> {
                    val flap = Math.toDegrees((.14 + .25 * attention + .20 * effort * (1.0 + sin(phase))).toDouble()).toFloat()
                    for (side in floatArrayOf(-1f, 1f)) {
                        withTransform({
                            translate(side * r * .62f, r * .04f)
                            rotate(side * flap, pivot = Offset.Zero)
                        }) {
                            drawOval(DesignTokens.Tide.s200, topLeft = Offset(-r * .22f, -r * .12f),
                                size = Size(r * .44f, r * .72f), alpha = alpha)
                        }
                    }
                    val cloak = Path().apply {
                        moveTo(0f, -r * .95f)
                        cubicTo(r * .68f, -r * .85f, r * .86f, r * .12f, r * .84f, r * .78f)
                        quadraticTo(r * .56f, r * .98f, r * .28f, r * .88f)
                        quadraticTo(0f, r * .76f, -r * .28f, r * .88f)
                        quadraticTo(-r * .56f, r * .98f, -r * .84f, r * .78f)
                        cubicTo(-r * .86f, r * .12f, -r * .68f, -r * .85f, 0f, -r * .95f)
                        close()
                    }
                    drawPath(cloak, DesignTokens.Tide.s200, alpha = alpha)
                    drawOval(DesignTokens.Tide.s50, topLeft = Offset(-r * .48f, -r * .56f),
                        size = Size(r * .96f, r * .68f), alpha = alpha)
                    val beak = Path().apply {
                        moveTo(-r * .11f, -r * .14f); lineTo(r * .11f, -r * .14f); lineTo(0f, -r * .01f); close()
                    }
                    drawPath(beak, DesignTokens.Coral.s500, alpha = alpha)
                    val eyeH = max(1f, r * .17f * (1f - .88f * blink))
                    for (side in floatArrayOf(-1f, 1f)) {
                        drawOval(DesignTokens.Ink.s900,
                            topLeft = Offset(side * r * .22f - r * .06f, -r * .28f - eyeH / 2f),
                            size = Size(r * .12f, eyeH), alpha = alpha)
                    }
                }
                else -> {
                    val stem = Path().apply {
                        moveTo(0f, r * .72f)
                        quadraticTo(-r * .10f, r * .96f, r * .12f, r * 1.10f)
                    }
                    drawPath(stem, DesignTokens.Kelp.s500, alpha = alpha,
                        style = Stroke(width = max(1.5f, r * .14f), cap = StrokeCap.Round))
                    val clover = Path().apply {
                        val steps = 48
                        for (i in 0..steps) {
                            val a = i * 2f * PI.toFloat() / steps
                            val rad = (.84f - .19f * cos(4f * a)) * r
                            val px = rad * cos(a); val py = rad * sin(a)
                            if (i == 0) moveTo(px, py) else lineTo(px, py)
                        }
                        close()
                    }
                    drawPath(clover, DesignTokens.UI.ok, alpha = alpha)
                    drawPath(clover, DesignTokens.Kelp.s500.copy(alpha = .5f * alpha),
                        style = Stroke(width = max(1f, r * .07f)))
                    val eyeH = max(1f, r * .36f * (1f - .88f * blink))
                    for (side in floatArrayOf(-1f, 1f)) {
                        val ex = side * r * .24f
                        drawOval(DesignTokens.Ink.s900,
                            topLeft = Offset(ex - r * .09f, -r * .06f - eyeH / 2f),
                            size = Size(r * .18f, eyeH), alpha = alpha)
                        if (eyeH > r * .14f) {
                            drawOval(DesignTokens.Tide.s50,
                                topLeft = Offset(ex - r * .04f, -r * .15f),
                                size = Size(r * .05f, r * .05f), alpha = alpha)
                        }
                    }
                }
            }
        }

        val bodyMetric = creatureNameTagMetric(w, 0.78f)
        val layout = resolveCreatureNameTagLayout(title, cy - r * 1.05f, bodyMetric, PERSONAL_TAG_PAINT)
        val rank = if (failed) LABEL_RANK_AWAITING else labelRankOf(state)
        submitCreatureNameTag(scope, CreatureNameTagRequest(
            cx = cx, tagBottomY = layout.tagBottomY, tagWidth = layout.tagWidth, tagHeight = layout.tagHeight,
            fontSize = layout.fontSize, lines = layout.lines, lineHeight = layout.lineHeight,
            background = TerrariumColors.DeepSea, paint = PERSONAL_TAG_PAINT, rank = rank,
            bodyTopY = cy - r * 1.05f, bodyMetric = bodyMetric,
        ))
    }
}

