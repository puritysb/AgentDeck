package dev.agentdeck.terrarium.renderer

import dev.agentdeck.terrarium.CreatureNameTagLayer
import dev.agentdeck.terrarium.CreatureNameTagRequest
import dev.agentdeck.terrarium.CiCompanionMotion
import dev.agentdeck.terrarium.ciCompanionPosition
import dev.agentdeck.terrarium.ciCompanionBitmap
import dev.agentdeck.terrarium.ciCompanionActive
import dev.agentdeck.terrarium.drawCiCompanion
import androidx.compose.ui.platform.LocalContext
import dev.agentdeck.terrarium.aquariumResidents
import dev.agentdeck.terrarium.visibleAquariumResidents
import androidx.compose.runtime.remember
import dev.agentdeck.ui.theme.DesignTokens
import dev.agentdeck.terrarium.TerrariumRules
import dev.agentdeck.terrarium.TerrariumLayout

import android.graphics.Paint
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.nativeCanvas
import dev.agentdeck.terrarium.TerrariumColors
import dev.agentdeck.terrarium.TerrariumState
import dev.agentdeck.terrarium.EnvironmentVisualState
import dev.agentdeck.terrarium.creature.BubbleSystem
import dev.agentdeck.terrarium.creature.CrayfishCreature
import dev.agentdeck.terrarium.creature.CloudCreature
import dev.agentdeck.terrarium.creature.OpenCodeCreature
import dev.agentdeck.terrarium.creature.AntigravityCreature
import dev.agentdeck.terrarium.creature.OctopusCreature
import dev.agentdeck.terrarium.creature.DataParticleSystem
import dev.agentdeck.terrarium.environment.KelpField
import dev.agentdeck.terrarium.environment.LightRaySystem
import dev.agentdeck.terrarium.environment.PlanktonSystem
import dev.agentdeck.terrarium.environment.RockFormation
import dev.agentdeck.terrarium.environment.SandDisturbance
import dev.agentdeck.terrarium.environment.WaterEffect
import dev.agentdeck.terrarium.environment.WaterSurface
import dev.agentdeck.state.SubagentVisualActivity
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * Main color terrarium renderer — composites all layers onto a Compose Canvas.
 * Creatures and environment elements manage their own animation state;
 * this renderer calls update(dt) then draw(scope) on each in layer order.
 */
@Composable
fun ColorTerrariumCanvas(
    state: TerrariumState,
    waterEffect: WaterEffect,
    rockFormation: RockFormation,
    kelpField: KelpField,
    mainCrayfish: CrayfishCreature,
    workerCrayfish: List<CrayfishCreature> = emptyList(),
    dataParticles: DataParticleSystem,
    octopuses: List<OctopusCreature>,
    cloudCreatures: List<CloudCreature> = emptyList(),
    openCodeCreatures: List<OpenCodeCreature> = emptyList(),
    antigravityCreatures: List<AntigravityCreature> = emptyList(),
    bubbleSystem: BubbleSystem,
    lightRaySystem: LightRaySystem,
    planktonSystem: PlanktonSystem,
    waterSurface: WaterSurface,
    sandDisturbance: SandDisturbance,
    drawMainCrayfish: Boolean = true,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val backgroundEffect = remember(context) { dev.agentdeck.terrarium.BackgroundWorkEffect(context) }
    val ciSprite = remember(context) { ciCompanionBitmap(context) }
    val ciMotions = remember { mutableMapOf<String,CiCompanionMotion>() }
    val personalCreatures = remember { mutableMapOf<String, dev.agentdeck.terrarium.PersonalAgent2D>() }
    var lastCiFrame = remember { longArrayOf(0L) }
    val ciPaint = remember(context) {
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = dev.agentdeck.terrarium.ciCompanionTypeface(context)
        }
    }
    val sky = dev.agentdeck.terrarium.LocalPixelSky.current
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height

        // Layer 1: Pixel Aquarium depth bands and reef
        drawDeepSeaBackground(w, h, state.environment)

        // Layer 2: Caustics overlay
        waterEffect.draw(this)

        // Layer 2.5: God rays (light shafts from surface)
        lightRaySystem.draw(this)

        // Layer 2.7: Back-layer plankton (behind everything)
        planktonSystem.drawBackLayer(this)

        // Layer 4: Rocks + sand (bottom)
        rockFormation.draw(this)

        // Layer 4.5: Sand disturbance particles
        sandDisturbance.draw(this)

        // Layer 5: Kelp + ground cover grass
        kelpField.draw(this)

        // Layer 6: LED cables on rocks
        rockFormation.drawLEDs(this, state.environment)
        sky?.invoke(this)

        val visibleIDs = visibleAquariumResidents(aquariumResidents(state),state.focusedSessionId).map { it.id }.toSet()
        val originals = mutableMapOf<String, Pair<Float, Float>>()
        val bodyRadii = mutableMapOf<String, Float>()
        octopuses.forEachIndexed { i,c -> state.agents.getOrNull(i)?.let { originals[it.sessionId] = c.simulationPosition(); bodyRadii[it.sessionId] = c.companionRadius(w,h) } }
        cloudCreatures.forEachIndexed { i,c -> state.cloudCreatures.getOrNull(i)?.let { originals[it.sessionId] = c.simulationPosition(); bodyRadii[it.sessionId] = c.companionRadius(w,h) } }
        openCodeCreatures.forEachIndexed { i,c -> state.openCodeCreatures.getOrNull(i)?.let { originals[it.sessionId] = c.simulationPosition(); bodyRadii[it.sessionId] = c.companionRadius(w,h) } }
        antigravityCreatures.forEachIndexed { i,c -> state.antigravityCreatures.getOrNull(i)?.let { originals[it.sessionId] = c.simulationPosition(); bodyRadii[it.sessionId] = c.companionRadius(w,h) } }
        originals.keys.retainAll(visibleIDs)
        val now=System.nanoTime();val dt=if(lastCiFrame[0]==0L)0f else ((now-lastCiFrame[0])/1_000_000_000f).coerceIn(0f,.05f);lastCiFrame[0]=now
        ciMotions.keys.retainAll(originals.keys.intersect(state.ciWaits.keys))
        for ((id,_) in originals) state.ciWaits[id]?.let { wait -> ciMotions.getOrPut(id){CiCompanionMotion(id)}.update(wait,dt) }

        val shellResidents=aquariumResidents(state).filter { it.kind=="hermes" || it.kind=="dot" }
        if(shellResidents.isNotEmpty()) {
            val opening=if(shellResidents.any { it.habitatActive==true || it.state==dev.agentdeck.terrarium.OctopusVisualState.WORKING || it.state==dev.agentdeck.terrarium.OctopusVisualState.ASKING }) 1f else 0f
            dev.agentdeck.terrarium.HermesShell.draw(drawContext.canvas.nativeCanvas,SHARED_SHELL_PAINT,
                w*dev.agentdeck.terrarium.TerrariumRules.HERMES_HOME_CANVAS_X,h*dev.agentdeck.terrarium.TerrariumRules.HERMES_HOME_CANVAS_Y,
                min(w,h)*dev.agentdeck.terrarium.TerrariumRules.HERMES_HOME_CANVAS_RADIUS,opening,
                dev.agentdeck.ui.theme.DesignTokens.Tide.s100.toArgb(),dev.agentdeck.ui.theme.DesignTokens.Tide.s300.toArgb())
        }

        // Layer 6.5: Back-layer fish (behind creatures for 3D depth)
        dataParticles.drawBackLayer(this)

        backgroundEffect.retain(visibleIDs)
        val residents = aquariumResidents(state).associateBy { it.id }
        val backgroundFrame = android.os.SystemClock.uptimeMillis()
        fun drawBuddies(near: Boolean) {
            for ((id,center) in originals) {
                val resident=residents[id]
                val r=bodyRadii[id] ?: continue
                var nearest=Float.POSITIVE_INFINITY
                for((other,p) in originals)if(other!=id && kotlin.math.abs(p.second-center.second)*h/r<2.5f) nearest=min(nearest,kotlin.math.abs(p.first-center.first)*w/r)
                backgroundEffect.draw(drawContext.canvas.nativeCanvas,id,state.backgroundTaskCounts[id],
                    id in state.backgroundAttentionIds || resident?.state==dev.agentdeck.terrarium.OctopusVisualState.ASKING || state.ciWaits[id]!=null,
                    center.first*w,center.second*h,r,backgroundFrame,near,
                    resident?.state==dev.agentdeck.terrarium.OctopusVisualState.WORKING,nearest)
            }
        }
        drawBuddies(false)

        // Layer 7a: Worker crayfish (smaller, behind main)
        for (wc in workerCrayfish) wc.draw(this)

        // Layer 7b: Main crayfish (on rocks, bottom-right)
        if (drawMainCrayfish && "openclaw-gateway" in visibleIDs) {
            mainCrayfish.draw(this)
        }

        // Layer 8.8: decorative parent/child topology. These Saturn-like
        // rings and wired satellites are deliberately outside hit testing
        // and never create selectable sessions or control surfaces.
        drawSubagentOrbits(
            state = state,
            octopuses = octopuses,
            cloudCreatures = cloudCreatures,
            openCodeCreatures = openCodeCreatures,
            antigravityCreatures = antigravityCreatures,
            visibleIDs = visibleIDs,
        )

        // Name tags are collected while creatures draw and painted once, in
        // priority order, after the last creature (DESIGN.md §6.4).
        val nameTags = mutableListOf<CreatureNameTagRequest>()
        CreatureNameTagLayer.active = nameTags

        // Floor residents share one line; spread them with the shared rule
        // (DESIGN.md §6.4) — applied by each octopus on its next update.
        spreadFloorOctopuses(octopuses)

        // Layer 9: Octopuses (all coding agent avatars)
        for ((i,oct) in octopuses.withIndex()) if (state.agents.getOrNull(i)?.sessionId in visibleIDs) oct.draw(this)

        // Layer 9.2: Cloud creatures (Codex CLI agents — float above octopuses)
        for ((i,cloud) in cloudCreatures.withIndex()) if (state.cloudCreatures.getOrNull(i)?.sessionId in visibleIDs) cloud.draw(this)

        // Layer 9.3: OpenCode creatures (geometric nested-square logo)
        for ((i,oc) in openCodeCreatures.withIndex()) if (state.openCodeCreatures.getOrNull(i)?.sessionId in visibleIDs) oc.draw(this)

        // Layer 9.4: Antigravity creatures (peak/arc logo)
        for ((i,ag) in antigravityCreatures.withIndex()) if (state.antigravityCreatures.getOrNull(i)?.sessionId in visibleIDs) ag.draw(this)

        // Layer 9.42: Personal agent companions (Gemini, Claude Duet, Muse, Pickle)
        val livePersonal = dev.agentdeck.terrarium.personalSwimmers(state.aquariumAssistants)
        val personalByKind = livePersonal.groupBy { it.kind }
        val activePersonalIDs = livePersonal.map { it.id }.toSet()
        for (item in livePersonal) {
            val peers = personalByKind[item.kind].orEmpty()
            val idx = peers.indexOfFirst { it.id == item.id }.coerceAtLeast(0)
            val (bx, by) = dev.agentdeck.terrarium.personalCanvasBerth(item.kind, idx, peers.size)
            val existing = personalCreatures[item.id]
            if (existing != null) {
                existing.title = item.title; existing.state = item.state; existing.failed = item.failed
                existing.berthX = bx; existing.berthY = by; existing.active = true
            } else {
                personalCreatures[item.id] = dev.agentdeck.terrarium.PersonalAgent2D(
                    item.id, item.kind, item.title, item.state, item.failed, bx, by)
            }
        }
        val retiring = mutableListOf<String>()
        for ((id, creature) in personalCreatures) {
            if (id !in activePersonalIDs) creature.active = false
            creature.update(dt, animate = true)
            if (!creature.active && !creature.visible) retiring += id
            else if (creature.visible) creature.draw(this)
        }
        for (id in retiring) personalCreatures.remove(id)

        drawBuddies(true)

        // Layer 9.45: name tags, resolved together so none hides a resident.
        CreatureNameTagLayer.active = null
        CreatureNameTagLayer.flush(this, nameTags)
        for ((id,motion) in ciMotions) {
            val wait=state.ciWaits[id] ?: continue;val center=originals[id] ?: continue
            if(!motion.visible(wait))continue
            val angle=motion.angle
            drawCiCompanion(drawContext.canvas.nativeCanvas,ciPaint,ciSprite,center,ciCompanionPosition(center,angle,w,h),wait,textScale=density)
        }


        // Layer 9.5: Front-layer fish (in front of creatures for 3D depth)
        dataParticles.drawFrontLayer(this)

        // Layer 9.7: Front-layer plankton (in front of creatures)
        planktonSystem.drawFrontLayer(this)

        // Layer 10: Bubbles (on top of creatures, includes creature exhales)
        bubbleSystem.draw(this)

        // Layer 10.5: Water surface line
        waterSurface.draw(this, hasSky = sky != null)

        // Layer 11: Error tint overlay
        if (state.hasError) {
            drawRect(
                color = TerrariumColors.ErrorTint,
                size = Size(w, h),
            )
        }
    }
}

// Pre-computed background colors — avoids per-frame Color.copy() allocations
private val BG_DARK_TOP = TerrariumColors.DeepSea.copy(alpha = 0.5f)
private val BG_ACTIVE_TOP = TerrariumColors.ShallowWater.copy(alpha = 0.9f)
private val BG_ALERT_TOP = Color(0xFF1A3D5C)
private val SUBAGENT_ORBIT_COLOR = TerrariumColors.TetraNeon
private val SUBAGENT_ORBIT_DASH = PathEffect.dashPathEffect(floatArrayOf(7f, 8f))
private val SUBAGENT_COUNT_PAINT = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = android.graphics.Color.WHITE
    typeface = android.graphics.Typeface.DEFAULT_BOLD
}

private fun DrawScope.drawSubagentOrbits(
    state: TerrariumState,
    octopuses: List<OctopusCreature>,
    cloudCreatures: List<CloudCreature>,
    openCodeCreatures: List<OpenCodeCreature>,
    antigravityCreatures: List<AntigravityCreature>,
    visibleIDs: Set<String>,
) {
    for (index in octopuses.indices) {
        val visual = state.agents.getOrNull(index) ?: continue
        if (visual.sessionId !in visibleIDs) continue
        val pos = octopuses[index].currentPosition()
        drawSubagentOrbit(pos.first, pos.second, visual.subagentActivity)
    }
    for (index in cloudCreatures.indices) {
        val visual = state.cloudCreatures.getOrNull(index) ?: continue
        if (visual.sessionId !in visibleIDs) continue
        val pos = cloudCreatures[index].currentPosition()
        drawSubagentOrbit(pos.first, pos.second, visual.subagentActivity)
    }
    for (index in openCodeCreatures.indices) {
        val visual = state.openCodeCreatures.getOrNull(index) ?: continue
        if (visual.sessionId !in visibleIDs) continue
        val pos = openCodeCreatures[index].currentPosition()
        drawSubagentOrbit(pos.first, pos.second, visual.subagentActivity)
    }
    for (index in antigravityCreatures.indices) {
        val visual = state.antigravityCreatures.getOrNull(index) ?: continue
        if (visual.sessionId !in visibleIDs) continue
        val pos = antigravityCreatures[index].currentPosition()
        drawSubagentOrbit(pos.first, pos.second, visual.subagentActivity)
    }
}

private fun DrawScope.drawSubagentOrbit(
    xFraction: Float,
    yFraction: Float,
    activity: SubagentVisualActivity,
) {
    val now = System.currentTimeMillis()
    val completionAge = activity.lastCompletedAt?.let { now - it }
    val completionProgress = completionAge
        ?.takeIf { it in 0 until 4_000 }
        ?.div(4_000f)
    if (activity.activeCount <= 0 && completionProgress == null) return

    val center = Offset(xFraction * size.width, yFraction * size.height)
    val minDim = min(size.width, size.height)
    val radiusX = minDim * 0.115f
    val radiusY = radiusX * 0.38f
    val tilt = -0.28f

    fun orbitPoint(angle: Float, radiusMultiplier: Float = 1f): Offset {
        val localX = cos(angle) * radiusX * radiusMultiplier
        val localY = sin(angle) * radiusY * radiusMultiplier
        return Offset(
            x = center.x + localX * cos(tilt) - localY * sin(tilt),
            y = center.y + localX * sin(tilt) + localY * cos(tilt),
        )
    }

    if (activity.activeCount > 0) {
        val ring = Path()
        for (step in 0..48) {
            val p = orbitPoint(step / 48f * (PI.toFloat() * 2f))
            if (step == 0) ring.moveTo(p.x, p.y) else ring.lineTo(p.x, p.y)
        }
        drawPath(
            path = ring,
            color = SUBAGENT_ORBIT_COLOR.copy(alpha = 0.48f),
            style = Stroke(
                width = maxOf(1f, minDim * 0.0014f),
                pathEffect = SUBAGENT_ORBIT_DASH,
            ),
        )

        val visibleCount = min(activity.activeCount, 3)
        val phase = (now / 1_000f) * 0.72f
        for (index in 0 until visibleCount) {
            val angle = phase + index * (PI.toFloat() * 2f / visibleCount)
            val satellite = orbitPoint(angle)
            drawLine(
                color = SUBAGENT_ORBIT_COLOR.copy(alpha = 0.18f),
                start = center,
                end = satellite,
                strokeWidth = maxOf(1f, minDim * 0.001f),
            )
            val nodeRadius = if (index == 2 && activity.activeCount > 3) {
                minDim * 0.008f
            } else {
                minDim * 0.006f
            }
            drawCircle(
                color = SUBAGENT_ORBIT_COLOR.copy(alpha = 0.94f),
                radius = maxOf(3f, nodeRadius),
                center = satellite,
            )

            if (index == 2 && activity.activeCount > 3) {
                SUBAGENT_COUNT_PAINT.textSize = maxOf(10f, minDim * 0.022f)
                drawContext.canvas.nativeCanvas.drawText(
                    "+${activity.activeCount - 3}",
                    satellite.x + minDim * 0.016f,
                    satellite.y - minDim * 0.012f,
                    SUBAGENT_COUNT_PAINT,
                )
            }
        }
    }

    if (completionProgress != null) {
        val radius = radiusX * (0.72f + completionProgress * 0.58f)
        drawCircle(
            color = SUBAGENT_ORBIT_COLOR.copy(alpha = (1f - completionProgress) * 0.72f),
            radius = radius,
            center = center,
            style = Stroke(width = maxOf(1.5f, minDim * 0.002f)),
        )
    }
}

/** Pixel Aquarium backdrop. Keep all state overlays and residents above it. */
private fun DrawScope.drawDeepSeaBackground(w: Float, h: Float, env: EnvironmentVisualState) {
    val topColor = when (env) {
        EnvironmentVisualState.DARK -> BG_DARK_TOP
        EnvironmentVisualState.CALM -> TerrariumColors.ShallowWater
        EnvironmentVisualState.ACTIVE -> BG_ACTIVE_TOP
        EnvironmentVisualState.ALERT -> BG_ALERT_TOP
    }
    if (w <= 0f || h <= 0f || !w.isFinite() || !h.isFinite()) return
    val bands = TerrariumRules.PIXEL_DEPTH_BANDS
    val half = bands / 2
    repeat(bands) { index ->
        val top = kotlin.math.round(h * index / bands)
        val bottom = kotlin.math.round(h * (index + 1) / bands)
        val base = if (index < half) topColor else TerrariumColors.MidWater
        val shade = if (index < half) TerrariumColors.MidWater else TerrariumColors.DeepSea
        val mix = (index % half).toFloat() / (if (index < half) half else half - 1)
        drawRect(base, Offset(0f, top), Size(w, bottom - top))
        drawRect(shade, Offset(0f, top), Size(w, bottom - top), alpha = mix)
    }

    val cell = kotlin.math.round(minOf(w, h) / TerrariumRules.PIXEL_SHORT_EDGE).coerceAtLeast(1f)
    val floor = h * (1f - TerrariumLayout.SAND_HEIGHT_FRACTION)
    val reef = TerrariumRules.PIXEL_REEF
    val step = cell * TerrariumRules.PIXEL_COLUMN_CELLS
    repeat(kotlin.math.ceil(w / step).toInt()) { column ->
        val height = reef[column % reef.size] * cell
        val start = Offset(column * step, kotlin.math.round(floor - height))
        drawRect(TerrariumColors.DeepSea, start, Size(step, h - start.y))
        drawRect(TerrariumColors.ShallowWater, start, Size(step, cell), alpha = TerrariumRules.PIXEL_RIM_OPACITY)
    }
}

/** Spaces the octopuses standing on the floor; swimmers keep their own lanes. */
private fun spreadFloorOctopuses(octopuses: List<OctopusCreature>) {
    val standing = octopuses.mapNotNull { oct -> oct.floorFootprint()?.let { oct to it } }
    val xs = dev.agentdeck.terrarium.spreadFloorResidents(
        standing.map { it.second },
        TerrariumRules.FLOOR_SPACING_MIN_X, TerrariumRules.CRAYFISH_CLEAR_MAX_X, TerrariumRules.FLOOR_SPACING_MIN_GAP_RATIO,
    )
    standing.forEachIndexed { i, (oct, _) -> oct.restX = xs[i] }
    for (oct in octopuses) if (oct.floorFootprint() == null) oct.restX = null
}

private val SHARED_SHELL_PAINT=Paint(Paint.ANTI_ALIAS_FLAG)
