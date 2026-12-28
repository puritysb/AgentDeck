package dev.agentdeck.terrarium

import dev.agentdeck.net.AgentState
import dev.agentdeck.state.DashboardState
import dev.agentdeck.state.SubagentVisualActivity

/** Visual states for each creature and the environment. */

enum class OctopusVisualState {
    SLEEPING,    // Curled up at bottom, dim, eyes closed
    FLOATING,    // Gentle sine bob, tentacles wave
    WORKING,     // Starburst animation — processing (tool use or thinking)
    ASKING,      // Speech bubble + "?" — awaiting user input
}

enum class CrayfishVisualState {
    DORMANT,    // Partially hidden behind rocks
    SITTING,    // Idle on rock, claws at rest
    OBSERVING,  // Watching activity — gentle claw fidget, eyes tracking
    ROUTING,    // Claws clap, eyes flash, signal lines emit (OpenClaw orchestrating)
    WAITING,    // Claws raised
    SICK,       // Gateway has errors — desaturated, tilted, labored breathing
}

enum class TetraVisualState {
    ABSENT,     // Not visible (disconnected)
    CIRCLING,   // Boids algorithm, orbiting attractor
    STREAMING,  // Line up, streak horizontally, code trail particles
    HOVERING,   // Formation near options area
}

enum class CloudVisualState {
    DORMANT,     // Faded out — disconnected
    DRIFTING,    // Gentle float — idle
    COMPUTING,   // Pulsing glow — processing
    WAITING,     // Soft blink — awaiting input
}

enum class EnvironmentVisualState {
    DARK,    // Disconnected — dim/off
    CALM,    // Idle — gentle caustics, slow bubbles
    ACTIVE,  // Processing — bright caustics, more bubbles
    ALERT,   // Awaiting input — pulsing highlights
}

/** Per-agent creature state for multi-session rendering. */
data class AgentCreatureState(
    val sessionId: String,
    val agentType: String?,
    val visualState: OctopusVisualState,
    val isPrimary: Boolean,
    val layoutSlot: Int,
    val displayName: String? = null,
    val subagentActivity: SubagentVisualActivity = SubagentVisualActivity(),
)

/** Combined visual state for the entire terrarium scene. */
data class TerrariumState(
    val octopus: OctopusVisualState,
    val crayfish: CrayfishVisualState,
    val tetra: TetraVisualState,
    val environment: EnvironmentVisualState,
    val focusedSessionId: String? = null,
    val dot: dev.agentdeck.net.DotSurfaceSnapshot? = null,
    val aquariumAssistants: List<dev.agentdeck.net.DeckAssistant> = emptyList(),
    val ciWaits: Map<String, dev.agentdeck.net.CiWaitStatus> = emptyMap(),
    val ciWaitLabels: Map<String, String> = emptyMap(),
    val backgroundTaskCounts: Map<String, Int> = emptyMap(),
    val backgroundAttentionIds: Set<String> = emptySet(),
    val ciWaitingIds: Set<String> = emptySet(),
    val currentTool: String? = null,
    val toolProgress: String? = null,
    val projectName: String? = null,
    val modelName: String? = null,
    val agentType: String? = null,
    val hasError: Boolean = false,
    /** Multi-session: all coding agent creatures (octopuses). */
    val agents: List<AgentCreatureState> = emptyList(),
    /** Codex CLI cloud creatures. */
    val cloudCreatures: List<AgentCreatureState> = emptyList(),
    /** OpenCode nested-square creatures. */
    val openCodeCreatures: List<AgentCreatureState> = emptyList(),
    /** Antigravity peak/arc creatures. */
    val antigravityCreatures: List<AgentCreatureState> = emptyList(),
    /** OpenClaw backend worker count. */
    val workerCrayfishCount: Int = 0,
    /** Pop burst positions (normalized) — set for 1 frame when ASKING exits. */
    val popBurstPositions: List<Pair<Float, Float>> = emptyList(),
)

/** Derive the most active AgentState from sibling sessions (for daemon mode). */
private fun mostActiveSessionState(siblings: List<dev.agentdeck.net.SessionInfo>): AgentState? {
    // Priority: PROCESSING > AWAITING_* > IDLE > null
    var best: AgentState? = null
    for (s in siblings) {
        if (s.agentType == "daemon") continue
        val mapped = when (s.state) {
            "processing" -> AgentState.PROCESSING
            "awaiting_permission" -> AgentState.AWAITING_PERMISSION
            "awaiting_option" -> AgentState.AWAITING_OPTION
            "awaiting_diff" -> AgentState.AWAITING_DIFF
            "idle" -> AgentState.IDLE
            else -> null
        } ?: continue
        if (best == null || mapped.ordinal > best.ordinal) {
            best = mapped
        }
    }
    return best
}

/** Map DashboardState to visual TerrariumState. */
fun DashboardState.toTerrariumState(
    subagentActivityBySession: Map<String, SubagentVisualActivity> = emptyMap(),
): TerrariumState {
    val isOpenClaw = agentType == "openclaw"
    val hasTool = currentTool != null

    // In daemon-like mode (daemon primary OR openclaw aggregate that lists
    // its own session), the primary's `agentState` reflects only its own
    // session — the aggregate scene mood (octopus / tetra / environment /
    // bubbles) should also pick up sibling activity. Promote the most
    // active sibling state when it outranks the primary's own state, so
    // that e.g. "openclaw idle + claude processing" still feels active.
    //
    // Spelled out per the sentence above, because the shorter form it replaces
    // — "any sibling shares my agentType" — is true of every ordinary session:
    // `siblingSessions` CONTAINS the focused session (which is why each sibling
    // loop below skips it by id), so the primary always matched itself and the
    // predicate collapsed to `agentType != null`. Every `!isDaemonLike` branch
    // is a primary creature, so the focused session got none from the primary
    // path and was skipped by the sibling path — one session in view meant no
    // creature at all. The tests that covered this passed by leaving
    // `siblingSessions` empty, a shape the daemon never sends.
    val isDaemonLike = agentType == "daemon" ||
        (agentType == "openclaw" && siblingSessions.any { it.agentType == "openclaw" })
    val effectiveAgentState = if (isDaemonLike) {
        val mostActive = mostActiveSessionState(siblingSessions)
        when {
            mostActive == null -> agentState
            agentState == AgentState.DISCONNECTED -> mostActive
            mostActive.ordinal > agentState.ordinal -> mostActive
            else -> agentState
        }
    } else {
        agentState
    }

    val octopus = when (effectiveAgentState) {
        AgentState.DISCONNECTED -> OctopusVisualState.SLEEPING
        AgentState.IDLE -> OctopusVisualState.FLOATING
        AgentState.PROCESSING -> OctopusVisualState.WORKING
        AgentState.AWAITING_PERMISSION,
        AgentState.AWAITING_OPTION,
        AgentState.AWAITING_DIFF -> OctopusVisualState.ASKING
    }

    // OpenClaw sibling state determines crayfish independently.
    //
    // Gating parity with the iOS terrarium (TerrariumState.swift):
    // crayfish is hidden (DORMANT) unless the Gateway is authenticated
    // (`gatewayConnected == true`) or has surfaced an explicit error.
    // Reachability alone (`gatewayAvailable`) used to trigger a cheerful
    // SITTING crayfish even when the shared token was missing, which
    // misled users into thinking OpenClaw was wired up.
    // Presence-driven SSOT: the crayfish tracks the OpenClaw SESSION that the
    // daemon emits — never raw gateway flags. The daemon injects an `openclaw`
    // session iff the Gateway is authenticated (isOpenClawSessionActive), so
    // `ocSibling == null` means OpenClaw is not an active, routable agent and
    // the crayfish must stay hidden — even if the port is reachable or doctor
    // reports an error. This kills the "OpenClaw won't go away" trace.
    val ocSibling = siblingSessions.firstOrNull { it.agentType == "openclaw" }
    val hasGatewayError = gatewayHasError == true
    val crayfish = when {
        // No emitted OpenClaw session — hide regardless of gateway flags.
        ocSibling == null -> CrayfishVisualState.DORMANT
        // OpenClaw's own sibling state is authoritative.
        else -> when (ocSibling.state) {
            "processing" -> CrayfishVisualState.ROUTING
            "idle" -> CrayfishVisualState.SITTING
            "awaiting_permission", "awaiting_option", "awaiting_diff" -> CrayfishVisualState.WAITING
            else -> if (ocSibling.alive) CrayfishVisualState.SITTING else CrayfishVisualState.DORMANT
        }
    }

    // SICK override only when an active OpenClaw session is also erroring — an
    // error with no live session must not spawn a creature.
    val effectiveCrayfish = if (hasGatewayError && ocSibling != null && crayfish != CrayfishVisualState.DORMANT) {
        CrayfishVisualState.SICK
    } else {
        crayfish
    }

    val crayfishRouting = effectiveCrayfish == CrayfishVisualState.ROUTING
    val tetra = when (effectiveAgentState) {
        AgentState.DISCONNECTED -> TetraVisualState.ABSENT
        AgentState.IDLE -> if (crayfishRouting) TetraVisualState.STREAMING else TetraVisualState.CIRCLING
        AgentState.PROCESSING -> if (hasTool || isOpenClaw || crayfishRouting) TetraVisualState.STREAMING else TetraVisualState.CIRCLING
        AgentState.AWAITING_PERMISSION,
        AgentState.AWAITING_OPTION,
        AgentState.AWAITING_DIFF -> TetraVisualState.HOVERING
    }

    val environment = when (effectiveAgentState) {
        AgentState.DISCONNECTED -> EnvironmentVisualState.DARK
        AgentState.IDLE -> EnvironmentVisualState.CALM
        AgentState.PROCESSING -> EnvironmentVisualState.ACTIVE
        AgentState.AWAITING_PERMISSION,
        AgentState.AWAITING_OPTION,
        AgentState.AWAITING_DIFF -> EnvironmentVisualState.ALERT
    }

    // Build multi-agent creature list from sibling sessions
    val agents = mutableListOf<AgentCreatureState>()

    fun isCodexAgent(type: String?): Boolean = type == "codex-cli" || type == "codex-app"
    fun isKiroAgent(type: String?): Boolean = isKiroAgentType(type)

    // Primary agent — brand-mark creatures are routed to their dedicated render lists below.
    // ALLOW-list, not a deny-list: an agentType this build has never heard of
    // must render as nothing, never as a Claude octopus wearing another
    // agent's identity. Daemon and dashboard ship separately, so unknown
    // types WILL arrive. Mirrors CODING_AGENTS in pixoo-renderer.ts.
    if (agentState != AgentState.DISCONNECTED && !isDaemonLike && isOctopusAgentType(agentType)) {
        agents.add(
            AgentCreatureState(
                sessionId = sessionId ?: "primary",
                agentType = agentType,
                visualState = octopus,
                isPrimary = true,
                layoutSlot = 0,
                displayName = projectName,
                subagentActivity = subagentActivityBySession[sessionId ?: "primary"]
                    ?: SubagentVisualActivity(),
            )
        )
    }

    // Sibling sessions (coding agents only — not the current session)
    var slot = agents.size
    for (sibling in siblingSessions) {
        if (sessionId != null && sibling.id == sessionId) {
            continue // skip self (null guard)
        }
        val siblingType = sibling.agentType
        if (!isOctopusAgentType(siblingType)) {
            continue // not octopus
        }
        agents.add(
            AgentCreatureState(
                sessionId = sibling.id,
                agentType = siblingType,
                visualState = mapSessionOctopusState(sibling.state),
                isPrimary = false,
                layoutSlot = slot++,
                displayName = sibling.projectName,
                subagentActivity = subagentActivityBySession[sibling.id]
                    ?: SubagentVisualActivity(),
            )
        )
    }

    // Build cloud creatures list from Codex sessions
    val cloudCreatures = mutableListOf<AgentCreatureState>()
    // Primary Codex agent
    if (agentState != AgentState.DISCONNECTED && !isDaemonLike && isCodexAgent(agentType)) {
        cloudCreatures.add(
            AgentCreatureState(
                sessionId = sessionId ?: "primary-cloud",
                agentType = agentType,
                visualState = octopus, // reuse mapped state (will be converted to CloudVisualState at render)
                isPrimary = true,
                layoutSlot = 0,
                displayName = projectName,
                subagentActivity = subagentActivityBySession[sessionId ?: "primary-cloud"]
                    ?: SubagentVisualActivity(),
            )
        )
    }
    // Sibling Codex sessions
    var cloudSlot = cloudCreatures.size
    for (sibling in siblingSessions) {
        if (sessionId != null && sibling.id == sessionId) continue
        if (!isCodexAgent(sibling.agentType)) continue
        cloudCreatures.add(
            AgentCreatureState(
                sessionId = sibling.id,
                agentType = sibling.agentType,
                visualState = mapSessionOctopusState(sibling.state),
                isPrimary = false,
                layoutSlot = cloudSlot++,
                displayName = sibling.projectName,
                subagentActivity = subagentActivityBySession[sibling.id]
                    ?: SubagentVisualActivity(),
            )
        )
    }

    // Build vector-mark creatures from OpenCode and Kiro sessions. They share
    // motion/layout mechanics but render their own canonical brand geometry.
    val openCodeCreatures = mutableListOf<AgentCreatureState>()
    if (agentState != AgentState.DISCONNECTED && !isDaemonLike && isVectorMarkAgentType(agentType)) {
        openCodeCreatures.add(
            AgentCreatureState(
                sessionId = sessionId ?: "primary-opencode",
                agentType = agentType,
                visualState = octopus,
                isPrimary = true,
                layoutSlot = 0,
                displayName = projectName,
                subagentActivity = subagentActivityBySession[sessionId ?: "primary-opencode"]
                    ?: SubagentVisualActivity(),
            )
        )
    }
    var openCodeSlot = openCodeCreatures.size
    for (sibling in siblingSessions) {
        if (sessionId != null && sibling.id == sessionId) continue
        if (!isVectorMarkAgentType(sibling.agentType)) continue
        openCodeCreatures.add(
            AgentCreatureState(
                sessionId = sibling.id,
                agentType = sibling.agentType,
                visualState = mapSessionOctopusState(sibling.state),
                isPrimary = false,
                layoutSlot = openCodeSlot++,
                displayName = sibling.projectName,
                subagentActivity = subagentActivityBySession[sibling.id]
                    ?: SubagentVisualActivity(),
            )
        )
    }

    // Build Antigravity creatures list from antigravity sessions
    val antigravityCreatures = mutableListOf<AgentCreatureState>()
    if (agentState != AgentState.DISCONNECTED && !isDaemonLike && agentType == "antigravity") {
        antigravityCreatures.add(
            AgentCreatureState(
                sessionId = sessionId ?: "primary-antigravity",
                agentType = agentType,
                visualState = octopus,
                isPrimary = true,
                layoutSlot = 0,
                displayName = projectName,
                subagentActivity = subagentActivityBySession[sessionId ?: "primary-antigravity"]
                    ?: SubagentVisualActivity(),
            )
        )
    }
    var antigravitySlot = antigravityCreatures.size
    for (sibling in siblingSessions) {
        if (sessionId != null && sibling.id == sessionId) continue
        if (sibling.agentType != "antigravity") continue
        antigravityCreatures.add(
            AgentCreatureState(
                sessionId = sibling.id,
                agentType = sibling.agentType,
                visualState = mapSessionOctopusState(sibling.state),
                isPrimary = false,
                layoutSlot = antigravitySlot++,
                displayName = sibling.projectName,
                subagentActivity = subagentActivityBySession[sibling.id]
                    ?: SubagentVisualActivity(),
            )
        )
    }

    // Number duplicate display names: "AgentDeck", "AgentDeck" → "AgentDeck #1", "AgentDeck #2"
    // Group by (displayName, agentType) so different creature types sharing a project name
    // don't get numbered together (matches SessionListPanel + shared session-utils.ts)
    data class NameTypeKey(val name: String?, val type: String?)
    val nameCounts = agents.groupingBy { NameTypeKey(it.displayName, it.agentType) }.eachCount()
    val nameCounters = mutableMapOf<NameTypeKey, Int>()
    for (i in agents.indices) {
        val key = NameTypeKey(agents[i].displayName, agents[i].agentType)
        if (key.name != null && (nameCounts[key] ?: 0) >= 2) {
            val seq = (nameCounters[key] ?: 0) + 1
            nameCounters[key] = seq
            agents[i] = agents[i].copy(displayName = "${key.name} #$seq")
        }
    }

    // A primary state_update may precede its still-idle sibling roster row.
    val permissionIds = (agents + cloudCreatures + openCodeCreatures + antigravityCreatures)
        .filter { it.visualState == OctopusVisualState.ASKING }.map { it.sessionId }.toSet()

    return TerrariumState(
        dot = dot,
        focusedSessionId = focusedSessionId,
        backgroundAttentionIds = siblingSessions.filter { it.alive && (it.state == "error" || it.state?.startsWith("awaiting") == true) }.map { it.id }.toSet(),
        backgroundTaskCounts = siblingSessions.filter { it.alive }.mapNotNull { s ->
            BackgroundWorkPolicy.count(s.backgroundTaskCount)?.let { s.id to it }
        }.toMap(),
        ciWaits = siblingSessions.filter { it.state?.startsWith("awaiting") != true && it.id !in permissionIds }
            .mapNotNull { s -> s.waitingOn?.let { s.id to it } }.toMap(),
        ciWaitingIds = siblingSessions.filter { (it.waitingOn?.agentWaiting == true || (it.waitingOn?.phase == "failed" && it.state == "idle")) && it.state?.startsWith("awaiting") != true && it.id !in permissionIds }.map { it.id }.toSet(),
        ciWaitLabels = siblingSessions.filter { it.waitingOn != null && it.state?.startsWith("awaiting") != true && it.id !in permissionIds }
            .mapNotNull { session -> session.waitingOn?.let { session.id to ciCompanionLabel(it) } }.toMap(),
        octopus = octopus,
        crayfish = effectiveCrayfish,
        tetra = tetra,
        environment = environment,
        currentTool = currentTool,
        toolProgress = toolProgress,
        projectName = projectName,
        modelName = modelName,
        agentType = agentType,
        hasError = hasGatewayError,
        agents = agents,
        cloudCreatures = cloudCreatures,
        openCodeCreatures = openCodeCreatures,
        antigravityCreatures = antigravityCreatures,
        // Presence-driven: worker crayfish only when an OpenClaw session exists.
        workerCrayfishCount = if (ocSibling != null) workerSessionCount ?: 0 else 0,
    )
}

private fun mapSessionOctopusState(state: String?): OctopusVisualState = when (state) {
    "processing" -> OctopusVisualState.WORKING
    "awaiting_permission", "awaiting_option", "awaiting_diff" -> OctopusVisualState.ASKING
    "idle" -> OctopusVisualState.FLOATING
    else -> OctopusVisualState.FLOATING
}
