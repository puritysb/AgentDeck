package dev.agentdeck.ui.monitor

import android.graphics.BitmapFactory
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.snapshotFlow
import kotlin.math.roundToInt
import androidx.compose.animation.core.LinearEasing
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.toArgb
import dev.agentdeck.terrarium.paperGlyph
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.agentdeck.net.SessionInfo
import dev.agentdeck.net.DeckAssistant
import dev.agentdeck.net.ExternalTaskArt
import dev.agentdeck.net.DotSurfaceSnapshot
import dev.agentdeck.net.DotSurfaceRules
import dev.agentdeck.terrarium.displayPortrait
import kotlinx.coroutines.delay
import dev.agentdeck.terrarium.rgbaPortrait
import dev.agentdeck.ui.theme.DesignTokens
import java.util.Base64
import kotlinx.coroutines.currentCoroutineContext

/** Session-backed summaries are display data only. Preserve all real rows and never
 * synthesize a target from gateway connection flags or a duplicate focus event. */
internal data class PersonalAgentSummary(
    val id: String, val name: String, val phase: String, val label: String, val sessionId: String?,
) {
    companion object {
        fun make(sessions: List<SessionInfo>) = ExternalTaskArt.sessionMarks.mapNotNull { mark ->
            val live = sessions.filter { it.alive && it.id.isNotEmpty() && it.agentType == mark.id }
            val ids = live.map { it.id }.toSet()
            if (ids.isEmpty()) return@mapNotNull null
            val states = live.map { it.state ?: "idle" }
            val (phase, label) = when {
                states.any { it == "awaiting_permission" || it == "awaiting_option" || it == "awaiting_diff" } ->
                    "input_requested" to "Needs you"
                "processing" in states -> "working" to "Working"
                "idle" in states -> "idle" to "Idle"
                states.any { it != "disconnected" } -> "unknown" to "Unknown"
                else -> "offline" to "Offline"
            }
            PersonalAgentSummary(mark.id, mark.name + if (ids.size > 1) " ×${ids.size}" else "",
                phase, label, ids.singleOrNull())
        }
    }
}

// Only bundled provider marks can use the high-resolution path. Legacy
// peers retain the exact 16x16 RGBA decoder, including its length bound.
private fun decodeBundledMark(base64: String): androidx.compose.ui.graphics.ImageBitmap {
    val png = Base64.getDecoder().decode(base64)
    return requireNotNull(BitmapFactory.decodeByteArray(png, 0, png.size)).asImageBitmap()
}

private val taskMarks by lazy { ExternalTaskArt.providers.mapValues { decodeBundledMark(it.value.png) } }
private val paperTaskMarks by lazy { ExternalTaskArt.providers.mapValues { decodeBundledMark(it.value.paperPng) } }
private val sessionMarks by lazy { ExternalTaskArt.sessionMarks.associate { it.id to decodeBundledMark(it.png) } }

/** The paper board uses this static portrait without the monitor effects. */
@Composable
internal fun DeckAssistantPortrait(assistant: DeckAssistant, modifier: Modifier, monochrome: Boolean = false) {
    val portrait = remember(assistant.taskProvider, assistant.portrait, assistant.portrait2x, monochrome) {
        assistant.taskProvider?.let { if (monochrome) paperTaskMarks[it] else taskMarks[it] }
            ?: assistant.displayPixels(monochrome)?.let {
                if (monochrome) paperGlyph(it, Color.Black.toArgb(), Color.White.toArgb(), localCharacter = true)
                else rgbaPortrait(it, side = if (it.size == 4096) 32 else 16)
            }?.asImageBitmap()
    }
    if (portrait != null) {
        Image(portrait, contentDescription = null, modifier = modifier,
            filterQuality = if (monochrome) FilterQuality.None else FilterQuality.Low)
    } else {
        Box(modifier.background(if (monochrome) Color.Black else DesignTokens.Ink.s900, CircleShape),
            contentAlignment = Alignment.Center) {
            Text(assistant.name.take(1), color = if (monochrome) Color.White else DesignTokens.Tide.s50, fontWeight = FontWeight.Bold,
                fontSize = 12.sp, lineHeight = 14.sp)
        }
    }
}

/** Only session-backed summaries may inspect a local session. Mobile task
 * reports stay read-only, including when their desktop tab can be focused. */
@Composable
internal fun DeckAssistantLayer(
    assistants: List<DeckAssistant>,
    scale: MonitorLayoutScale,
    compact: Boolean,
    modifier: Modifier,
    residents: List<PersonalAgentSummary> = emptyList(),
    dot: DotSurfaceSnapshot? = null,
    onInspect: ((String) -> Unit)? = null,
) {
    val (personal, cli) = assistants.partition { it.personal }
    val hasPersonal = personal.isNotEmpty() || residents.isNotEmpty() || dot?.configured == true
    val count = assistants.size + residents.size + if (dot?.configured == true) 1 else 0
    val scroll = rememberScrollState()
    BoxWithConstraints(modifier, contentAlignment = Alignment.Center) {
        val gap = if (compact) 6.dp else 12.dp
        val density = LocalDensity.current
        // Reserve the provider and status, including any sibling tag. The role
        // stays on the portrait so every cell can stand alone while scrolling.
        val cell = with(density) { maxOf(140.dp, scale.fontBody.toDp() * 11.8f) }
        val paged = compact && count > (maxWidth / cell).toInt().coerceAtLeast(1)
        val gutter = if (paged && maxWidth >= cell + 24.dp) 12.dp else 0.dp
        val inner = maxWidth - gutter * 2
        val capacity = ((inner + gap) / (cell + gap)).toInt().coerceAtLeast(1)
        val width = (inner + gap) / capacity - gap
        val slot = if (paged) Modifier.width(width) else Modifier
        if (paged) {
            val stride = with(density) { width.roundToPx() + gap.roundToPx() }
            LaunchedEffect(scroll, stride) {
                snapshotFlow { scroll.isScrollInProgress }.collect { moving ->
                    if (!moving && stride > 0) {
                        val target = (scroll.value.toFloat() / stride).roundToInt() * stride
                        if (scroll.value != target) scroll.animateScrollTo(target)
                    }
                }
            }
            if (scroll.canScrollBackward) Text("‹", Modifier.align(Alignment.CenterStart), color = DesignTokens.Tide.s50)
            if (scroll.canScrollForward) Text("›", Modifier.align(Alignment.CenterEnd), color = DesignTokens.Tide.s50)
        }
        Row(
            Modifier.padding(horizontal = gutter).horizontalScroll(scroll),
            horizontalArrangement = Arrangement.spacedBy(gap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!compact && hasPersonal)
                AgentHeading("Personal\nagents", scale)
            DeckAssistant.dashboardTasks(personal.filter { it.taskProvider != null }).forEach { assistant ->
                key(assistant.id) {
                    Box(slot, contentAlignment = Alignment.Center) { LinkedAgentBadge(assistant, scale, compact, assistants) }
                }
            }
            residents.forEach { row ->
                key(row.id) {
                    val id = row.sessionId
                    val action = if (id != null && onInspect != null)
                        Modifier.clickable(onClickLabel = "Inspect session") { onInspect(id) } else Modifier
                    Box(slot, contentAlignment = Alignment.Center) {
                        AgentBadge(row.name, row.label, row.phase, scale, compact, action, provider = row.id) {
                            Image(sessionMarks.getValue(row.id), contentDescription = null, modifier = it)
                        }
                    }
                }
            }
            if (dot?.configured == true) {
                Box(slot, contentAlignment = Alignment.Center) { DotAgentBadge(dot, scale, compact) }
            }
            personal.filter { it.taskProvider == null }.forEach { assistant ->
                key(assistant.id) {
                    Box(slot, contentAlignment = Alignment.Center) { LinkedAgentBadge(assistant, scale, compact, assistants) }
                }
            }
            if (cli.isNotEmpty()) {
                if (compact && hasPersonal && !paged) {
                    // The CLI name already identifies it. Keep space for both tab IDs.
                    Box(Modifier.width(1.dp).height(28.dp).background(DesignTokens.Ink.s300))
                } else if (!compact) AgentHeading("Coding\nCLI", scale)
                cli.forEach { assistant ->
                    key(assistant.id) {
                        Box(slot, contentAlignment = Alignment.Center) { LinkedAgentBadge(assistant, scale, compact, assistants) }
                    }
                }
            }
        }
    }
}

@Composable
private fun AgentHeading(text: String, scale: MonitorLayoutScale) {
    Text(text, textAlign = TextAlign.Center, color = DesignTokens.Tide.s50,
        fontWeight = FontWeight.Bold, fontSize = scale.fontSub, lineHeight = scale.fontSub * 1.2f,
        modifier = Modifier.semantics { heading() }
            .background(DesignTokens.Ink.s900.copy(alpha = 0.84f), RoundedCornerShape(6.dp)).padding(5.dp))
}

@Composable
private fun DotAgentBadge(dot: DotSurfaceSnapshot, scale: MonitorLayoutScale, compact: Boolean) {
    var code by remember(dot) { mutableIntStateOf(dot.effectiveCode(System.currentTimeMillis())) }
    LaunchedEffect(dot) {
        while (true) {
            delay(1000)
            code = dot.effectiveCode(System.currentTimeMillis())
        }
    }
    val phase = when (code) {
        2 -> "working"
        3 -> "input_requested"
        4 -> "answered"
        5 -> "failed"
        else -> "inactive"
    }
    val image = remember(dot.appearance) { dot.appearance.displayPortrait().asImageBitmap() }
    var expanded by remember { mutableStateOf(false) }
    val action = Modifier.clickable(onClickLabel = "Open Dot report") { expanded = true }
    AgentBadge("Dot", DotSurfaceRules.labels[code].lowercase().replaceFirstChar { it.uppercaseChar() },
        phase, scale, compact, action, provider = "dot") {
        Image(image, contentDescription = null, modifier = it)
    }
    if (expanded) DotReportDialog(dot) { expanded = false }
}

@Composable
private fun LinkedAgentBadge(
    assistant: DeckAssistant, scale: MonitorLayoutScale, compact: Boolean, snapshot: List<DeckAssistant>,
) {
    // Keep a tab's hit area and centre fixed as the longest status changes.
    val width = with(LocalDensity.current) {
        val base = scale.fontBody.toDp() * (if (assistant.taskTag(snapshot) != null) 10.5f else 7.2f)
        if (compact) base + 36.dp else base + 10.dp
    }
    val target = if (assistant.taskProvider != null && assistant.personal) Modifier.widthIn(min = width) else Modifier
    AgentBadge(assistant.name, assistant.status(snapshot), assistant.phase, scale, compact, target,
        role = if (assistant.personal) "Agent" else "CLI", provider = assistant.taskProvider ?: assistant.id) {
        DeckAssistantPortrait(assistant, it)
    }
}

/** Unlabelled viewing mode. Session-backed creatures and Dot already have
 * bodies in the habitat. Only the remaining personal agents need a berth. */
@Composable
internal fun SwimmingAgents(assistants: List<DeckAssistant>, scale: MonitorLayoutScale, modifier: Modifier) {
    val rows = DeckAssistant.dashboardTasks(assistants.filter { it.personal })
    if (rows.isEmpty()) return
    BoxWithConstraints(modifier, contentAlignment = Alignment.Center) {
        val berth = minOf(104.dp, maxWidth / rows.size)
        Row(verticalAlignment = Alignment.CenterVertically) {
            rows.forEach { agent ->
                key(agent.id) {
                    Box(Modifier.width(berth), contentAlignment = Alignment.Center) {
                        AgentBadge(agent.name, agent.status(rows), agent.phase, scale, compact = berth < 60.dp,
                            provider = agent.taskProvider ?: agent.id, viewing = true) {
                            DeckAssistantPortrait(agent, it)
                        }
                    }
                }
            }
        }
    }
}

// Closed Catmull-Rom path, matching the Apple dashboard. Sampling only
// changes the graphics layer. The caption and touch target do not move.
internal fun ExternalTaskArt.Motion.pose(cycle: Float): ExternalTaskArt.Pose {
    val n = keys.size
    val step = (cycle.coerceAtLeast(0f) % 1f) * n
    val i = step.toInt()
    val t = step - i
    val a = keys[(i + n - 1) % n]
    val b = keys[i]
    val c = keys[(i + 1) % n]
    val d = keys[(i + 2) % n]
    fun sample(a: Float, b: Float, c: Float, d: Float): Float {
        val quadratic = 2f * a - 5f * b + 4f * c - d
        val cubic = 3f * (b - c) + d - a
        return b + 0.5f * t * (c - a + t * (quadratic + t * cubic))
    }
    return ExternalTaskArt.Pose(
        sample(a.x, b.x, c.x, d.x), sample(a.y, b.y, c.y, d.y),
        sample(a.tilt, b.tilt, c.tilt, d.tilt), sample(a.scale, b.scale, c.scale, d.scale),
    )
}

@Composable
private fun AgentBadge(
    name: String, label: String, phase: String, scale: MonitorLayoutScale, compact: Boolean,
    modifier: Modifier = Modifier, role: String = "Agent", provider: String, viewing: Boolean = false,
    portrait: @Composable (Modifier) -> Unit,
) {
    val ripple = remember { Animatable(1f) }
    var moving by remember { mutableStateOf(false) }
    LaunchedEffect(phase) {
        moving = (currentCoroutineContext()[MotionDurationScale]?.scaleFactor ?: 1f) > 0f
        if (!moving) {
            ripple.snapTo(1f)
            return@LaunchedEffect
        }
        ripple.snapTo(0f)
        ripple.animateTo(1f, tween(680))
    }
    // Move the mark within its reserved area. Labels and hit targets
    // stay still. Only live work needs a clock between receipts.
    val motion = ExternalTaskArt.motion[provider]
    val drift = if (moving && motion != null && (phase == "working" || phase == "waiting")) {
        rememberInfiniteTransition(label = "Working").animateFloat(
            initialValue = 0f, targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(motion.period, easing = LinearEasing), RepeatMode.Restart),
            label = "Task mark",
        )
    } else null
    val tint = when (phase) {
        "opening", "waiting", "working" -> DesignTokens.UI.cyan
        "answered" -> DesignTokens.UI.ok
        "error", "failed" -> DesignTokens.UI.error
        "blocked", "unknown", "input_requested" -> DesignTokens.UI.attn
        else -> DesignTokens.Tide.s50
    }
    val side = if (compact) 28.dp else if (viewing) 48.dp else 40.dp
    Column(modifier.semantics(mergeDescendants = true) {
        if (viewing) contentDescription = "$name · $label"
    }, horizontalAlignment = Alignment.CenterHorizontally) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                portrait(Modifier.size(side).graphicsLayer {
                    val entry = 1f - ripple.value
                    val pose = if (drift != null && motion != null) motion.pose(drift.value) else ExternalTaskArt.Pose.rest
                    val amplitude = if (viewing && !compact) 3f else if (compact) 0.56f else 0.9f
                    translationX = (pose.x * amplitude).dp.toPx()
                    translationY = (entry * (if (viewing) 10f else 4f) + pose.y * amplitude).dp.toPx()
                    rotationZ = pose.tilt
                    scaleX = pose.scale - entry * 0.2f
                    scaleY = scaleX
                }.drawBehind {
                    val progress = ripple.value
                    if (progress < 1f) {
                        drawCircle(tint, radius = size.minDimension / 2 + 10.dp.toPx() * progress,
                            alpha = 1f - progress, style = Stroke(1.5.dp.toPx()))
                    }
                    if (viewing && drift != null) {
                        drawCircle(tint, radius = size.minDimension * 0.62f, alpha = 0.18f)
                        drawCircle(tint, radius = size.minDimension * 0.52f, alpha = 0.3f)
                    }
                }.then(if (viewing) Modifier else Modifier
                    .background(DesignTokens.Ink.s900.copy(alpha = 0.72f), CircleShape)
                    .border(1.5.dp, tint, CircleShape).padding(3.dp)))
                if (compact && !viewing) {
                    Text(role, fontSize = scale.fontSub, lineHeight = scale.fontSub * 1.1f,
                        color = DesignTokens.Tide.s50, fontWeight = FontWeight.Bold, maxLines = 1,
                        modifier = Modifier.background(DesignTokens.Ink.s900.copy(alpha = 0.84f), RoundedCornerShape(3.dp)))
                }
            }
            if (compact && !viewing) AssistantCaption(name, label, scale, tint, compact = true)
        }
        if (!compact && !viewing) AssistantCaption(name, label, scale, tint)
    }
}

@Composable
private fun AssistantCaption(name: String, label: String, scale: MonitorLayoutScale, tint: Color, compact: Boolean = false) {
    Column(Modifier.background(DesignTokens.Ink.s900.copy(alpha = 0.82f), RoundedCornerShape(6.dp))
        .padding(horizontal = if (compact) 3.dp else 6.dp, vertical = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(name, color = DesignTokens.Tide.s50, fontSize = scale.fontBody,
            lineHeight = scale.fontBody * 1.2f, fontWeight = FontWeight.Bold)
        Text(label, color = tint, fontSize = scale.fontBody, lineHeight = scale.fontBody * 1.2f)
    }
}
