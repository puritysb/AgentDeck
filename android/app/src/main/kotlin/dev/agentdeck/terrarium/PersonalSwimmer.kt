package dev.agentdeck.terrarium

import dev.agentdeck.net.DeckAssistant
import dev.agentdeck.net.ExternalTaskArt
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.pow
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

/** One reusable pose per Filament instance. Angles below are radians. */
internal class SwimmerPose {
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

    fun update(item: AquariumResident, dt: Float, phase: Float, effort: Float, attention: Float, animate: Boolean) {
        arrival = if (animate) (arrival + dt / .85f).coerceAtMost(1f) else 1f
        val rise = (1f - arrival).pow(3)
        val t = if (animate) phase else 0f
        val active = if (animate) effort else 0f
        val alert = if (animate) attention else if (item.state == OctopusVisualState.ASKING) 1f else 0f
        val target = if (item.failed) 1f else 0f
        fatigue += (target - fatigue) * if (animate) (1f - kotlin.math.exp(-dt * 3f)) else 1f
        val swing = sin(t)
        val work = swing * active
        pitch = .22f * fatigue - .12f * alert
        roll = .04f * sin(t * .74f)
        lift = .036f * sin(t * .82f) - .28f * rise - .07f * fatigue
        depth = -.34f * rise + .12f * alert
        scale = 1f - .53f * rise
        blink = if (animate) max(0f, cos(t * 1.52f)).pow(80) else 0f
        when (item.kind) {
            "gemini" -> {
                lift += .115f * active * max(0f, swing).pow(3)
                detail = work * .26f
                pitch += work * .21f
            }
            "claude-duet" -> {
                roll += .19f * work
                detail = -.11f * sin(t - .55f) * active
            }
            "muse" -> {
                pitch += .22f * work
                roll += .16f * alert
                detail = .22f + .38f * alert + .31f * active * (1f + swing)
            }
            "pickle" -> {
                val bounce = max(0f, sin(t * 2f)) * (.76f + .24f * swing)
                lift += .14f * bounce * (active + alert)
                stretch = if (animate) .088f * (active + alert) * sin(t * 2f + .8f) else 0f
                roll += .10f * work
            }
        }
    }
}
