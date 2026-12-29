package dev.agentdeck.ui.monitor

import android.content.res.Configuration
import dev.agentdeck.ui.common.ConnectionLexicon
import dev.agentdeck.ui.common.ConnectionSetupGuide
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.tween
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ScreenRotation
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.agentdeck.ui.component.AgentDeckMark
import dev.agentdeck.data.DashboardOrientation
import dev.agentdeck.data.DisplayPreferences
import dev.agentdeck.net.AgentState
import dev.agentdeck.net.BridgeConnection
import dev.agentdeck.net.BridgeConstants
import dev.agentdeck.net.BridgeDiscovery
import dev.agentdeck.net.ConnectionStatus
import dev.agentdeck.net.DiscoveredBridge
import dev.agentdeck.net.PairingCredential
import dev.agentdeck.state.AgentStateHolder
import dev.agentdeck.state.DashboardState
import dev.agentdeck.state.ObservedAgentRules
import dev.agentdeck.state.TimelineSessionFilter
import dev.agentdeck.state.timelineInspectionFilter
import dev.agentdeck.state.TimelineStore
import dev.agentdeck.terrarium.CrayfishVisualState
import dev.agentdeck.terrarium.TerrariumColors
import dev.agentdeck.terrarium.TerrariumLayout
import dev.agentdeck.terrarium.TerrariumState
import dev.agentdeck.terrarium.creature.BubbleSystem
import dev.agentdeck.terrarium.creature.CrayfishCreature
import dev.agentdeck.terrarium.creature.DataParticleSystem
import dev.agentdeck.terrarium.creature.CloudCreature
import dev.agentdeck.terrarium.creature.OpenCodeCreature
import dev.agentdeck.terrarium.creature.AntigravityCreature
import dev.agentdeck.terrarium.creature.OctopusCreature
import dev.agentdeck.terrarium.environment.KelpField
import dev.agentdeck.terrarium.environment.LightRaySystem
import dev.agentdeck.terrarium.environment.PlanktonSystem
import dev.agentdeck.terrarium.environment.RockFormation
import dev.agentdeck.terrarium.environment.SandDisturbance
import dev.agentdeck.terrarium.environment.WaterEffect
import dev.agentdeck.terrarium.environment.WaterSurface
import dev.agentdeck.terrarium.AgentLayoutInfo
import dev.agentdeck.terrarium.layoutOctopuses
import dev.agentdeck.terrarium.layoutOctopusesByProject
import dev.agentdeck.terrarium.layoutCloudCreatures
import dev.agentdeck.terrarium.layoutOpenCodeCreatures
import dev.agentdeck.terrarium.vectorMarkSlots
import dev.agentdeck.terrarium.layoutAntigravityCreatures
import dev.agentdeck.terrarium.layoutWorkerCrayfish
import dev.agentdeck.terrarium.renderer.ColorTerrariumCanvas
import dev.agentdeck.terrarium.toTerrariumState
import dev.agentdeck.ui.theme.AgentDeckColors
import kotlinx.coroutines.launch
import dev.agentdeck.ui.theme.DesignTokens

private const val TABLET_CRAYFISH_CENTER_X_FRACTION = 0.70f
private const val TABLET_CRAYFISH_CENTER_Y_FRACTION = 0.575f

private enum class CompactHudPage(val label: String) {
    Sessions("Sessions"),
    System("System"),
}

/**
 * Unified Dashboard screen — terrarium fills the background,
 * semi-transparent HUD panels overlay with agent info.
 * When disconnected, shows a connection overlay with USB + mDNS options.
 */
@Composable
fun MonitorScreen(
    stateHolder: AgentStateHolder,
    connection: BridgeConnection,
    displayPrefs: DisplayPreferences,
) {
    val dashboardType by displayPrefs.dashboardTypeFlow.collectAsState(initial = dev.agentdeck.data.DashboardType.Default)
    var aquariumUnavailable by remember(dashboardType) { mutableStateOf(false) }
    val nativeAquarium = dashboardType == dev.agentdeck.data.DashboardType.Aquarium3D && !aquariumUnavailable
    val dashState by stateHolder.state.collectAsState()
    var creatureHitTest by remember { mutableStateOf<((Float, Float) -> String?)?>(null) }
    var inspection by remember { mutableStateOf<TimelineSessionFilter?>(null) }
    val inspectSession: (String) -> Unit = { id ->
        inspection = if (inspection?.sessionId == id) null else timelineInspectionFilter(id, dashState)
    }
    val timelineEntries by TimelineStore.instance.entries.collectAsState()
    // Child activity for the creature decoration, wire census first.
    //
    // Two fixes here. The census now rides SessionInfo.subagents, which the
    // daemon counts from the hooks themselves — the timeline-derived fallback
    // reads near zero in a real fan-out, because dispatch rows fold into one
    // upserted row and the bounded buffer evicts. And the two sources are
    // keyed differently: timeline rows carry the BARE uuid while sibling.id is
    // `observed:<agent>:<uuid>`, so the derived map never matched an observed
    // session at all and every such creature rendered childless. Publish both
    // id forms so the lookup cannot miss on spelling.
    val subagentActivity = remember(timelineEntries, dashState.siblingSessions) {
        val merged = dev.agentdeck.state.deriveSubagentActivity(timelineEntries).toMutableMap()
        for (sibling in dashState.siblingSessions) {
            val census = sibling.subagents
            if (census != null) {
                val activity = dev.agentdeck.state.SubagentVisualActivity(
                    activeCount = census.active,
                    lastCompletedAt = census.lastCompletedAt,
                )
                merged[sibling.id] = activity
                merged[ObservedAgentRules.rawSessionId(sibling.id)] = activity
            } else {
                merged[ObservedAgentRules.rawSessionId(sibling.id)]?.let { merged[sibling.id] = it }
            }
        }
        merged.toMap()
    }
    val terrariumState = remember(dashState, subagentActivity, inspection) {
        dashState.copy(focusedSessionId = inspection?.sessionId).toTerrariumState(subagentActivity)
    }
    // Inspection belongs to this screen; wire focus remains the control target.
    val timelineFilter = inspection
    val connectionStatus by connection.status.collectAsState()
    val currentUrl by connection.url.collectAsState()
    val rawLastError by connection.lastError.collectAsState()
    val unauthorizedEndpoints by connection.unauthorizedEndpoints.collectAsState()
    // A refusal outranks the last attempt's error — see the same line in
    // EinkMonitorScreen, and PairingCredential.disconnectedDetail for why.
    val lastError = PairingCredential.disconnectedDetail(rawLastError, unauthorizedEndpoints.keys, currentUrl, connection.selectedUrl)
    val isReconnecting by connection.isReconnecting.collectAsState()
    val showSessionList by displayPrefs.showSessionListFlow.collectAsState(initial = true)
    val showTankStatus by displayPrefs.showTankStatusFlow.collectAsState(initial = true)
    val showDeviceDiagnostic by displayPrefs.showDeviceDiagnosticFlow.collectAsState(initial = true)
    val showTimeline by displayPrefs.showTimelineFlow.collectAsState(initial = true)
    val showSettingsButton by displayPrefs.showSettingsButtonFlow.collectAsState(initial = true)
    val currentOrientation by displayPrefs.orientationFlow.collectAsState(
        initial = DashboardOrientation.defaultFor(isEink = false)
    )
    val configuration = LocalConfiguration.current
    val isCurrentlyLandscape = configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val coroutineScope = rememberCoroutineScope()

    // mDNS discovery — active while not connected (including reconnect)
    val context = LocalContext.current
    val discovery = remember { BridgeDiscovery(context) }
    var discoveredBridges by remember { mutableStateOf<List<DiscoveredBridge>>(emptyList()) }

    LaunchedEffect(connectionStatus, currentUrl) {
        when {
            connectionStatus == ConnectionStatus.CONNECTED -> {
                discoveredBridges = emptyList()
            }
            else -> {
                // DISCONNECTED or CONNECTING — run mDNS to show WiFi alternatives
                discovery.discover().collect { bridges ->
                    discoveredBridges = bridges
                }
            }
        }
    }

    val showDisconnected = connectionStatus != ConnectionStatus.CONNECTED &&
        dashState.agentState == AgentState.DISCONNECTED
    val monitorScale = rememberMonitorLayoutScale()
    val crayfishCenterX = if (monitorScale.isTablet) {
        TABLET_CRAYFISH_CENTER_X_FRACTION
    } else {
        TerrariumLayout.CRAYFISH_CENTER_X_FRACTION
    }
    val crayfishCenterY = if (monitorScale.isTablet) {
        TABLET_CRAYFISH_CENTER_Y_FRACTION
    } else {
        TerrariumLayout.CRAYFISH_CENTER_Y_FRACTION
    }
    val mainCrayfish = remember(monitorScale.isTablet) {
        CrayfishCreature(crayfishCenterX, crayfishCenterY)
    }
    val drawCrayfishForeground = !nativeAquarium && monitorScale.isTablet &&
        !showDisconnected &&
        showTimeline &&
        terrariumState.crayfish != CrayfishVisualState.DORMANT

    var showSettingsDialog by remember { mutableStateOf(false) }
    // "Aquarium viewing" mode — when on, SessionListPanel + TopologyRail
    // fade out so the user can watch the terrarium uninterrupted. Toggled
    // by tapping empty water (mirrors ESP32 firmware aquarium screen).
    var hudHidden by remember { mutableStateOf(false) }
    var dotInspected by remember { mutableStateOf(false) }

    // Pre-compute attention card visibility so we can gate the background
    // tap detector — tapping outside the question card during an awaiting
    // turn shouldn't accidentally collapse the HUD behind it.
    val attentionVisible = run {
        val awaiting = buildAwaitingList(dashState)
        (awaiting.firstOrNull { it.id == dashState.sessionId } ?: awaiting.firstOrNull()) != null
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(TerrariumColors.DeepSea),
    ) {
        // Layer 1: Terrarium background (always renders)
        val skyEnabled = !showDisconnected && connectionStatus == ConnectionStatus.CONNECTED
        val aquariumState = terrariumState.copy(aquariumAssistants = if (skyEnabled) dashState.assistants else emptyList())
        dev.agentdeck.terrarium.AquariumSkyLayer(currentUrl.takeIf { skyEnabled }, !nativeAquarium, skyEnabled) {
            if (nativeAquarium) {
                dev.agentdeck.AquariumBackground(
                    Modifier.fillMaxSize(),
                    aquariumState,
                    inspection?.sessionId, viewingMode = hudHidden, onUnavailable = { aquariumUnavailable = true },
                    onHitTestReady = { creatureHitTest = it })

            } else ColorTerrariumBackground(
                state = aquariumState,
                mainCrayfish = mainCrayfish,
                mainCrayfishCenterXFraction = crayfishCenterX,
                mainCrayfishCenterYFraction = crayfishCenterY,
                drawMainCrayfishInBackground = !drawCrayfishForeground,
            )
        }

        // Layer 1.5: Background tap detector — sits between terrarium and
        // HUD so panel children (which don't consume taps) still fall
        // through here. Gated:
        //   • bridge disconnected → ConnectionOverlay owns the screen
        //   • attention card up → user is mid-answer, tap-toggle off
        if (!showDisconnected && !attentionVisible) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(creatureHitTest, inspection, dashState.siblingSessions) {
                        detectTapGestures { point ->
                            val id = creatureHitTest?.invoke(point.x, point.y)
                            if(id == "habitat:dot") dotInspected=true else if (id != null) inspectSession(id) else hudHidden = !hudHidden
                        }
                    },
            )
        }

        if (!showDisconnected && !attentionVisible && !nativeAquarium) {
            dashState.dot?.let { DotHabitat(it, labelsVisible = !hudHidden) }
        }

        if(dotInspected) dashState.dot?.let { DotReportDialog(it) { dotInspected=false } }

        if (showDisconnected) {
            // Layer 2: Connection overlay when disconnected
            ConnectionOverlay(
                connectionStatus = connectionStatus,
                discoveredBridges = discoveredBridges,
                lastError = lastError,
                retryUrl = currentUrl ?: connection.selectedUrl,
                onRetry = { (connection.url.value ?: connection.selectedUrl)?.let { connection.connect(it) } },
                isReconnecting = isReconnecting,
                onConnectToBridge = { bridge ->
                    connection.connect(bridge.wsUrl(), bridge.fallbackWsUrl())
                },
                onConnectLocalhost = {
                    connection.connect(BridgeConstants.LOCALHOST_WS_URL)
                },
                onStopReconnecting = {
                    connection.disconnect()
                },
            )
        } else {
            DashboardHudTypography {
                // Layer 2: Timeline over sand area
                if (showTimeline && (!nativeAquarium || !hudHidden)) {
                    TimelineStrip(
                        entries = timelineEntries,
                        dot = dashState.dot,
                        filter = timelineFilter,
                        onClearFilter = { inspection = null },
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .fillMaxHeight(TerrariumLayout.SAND_HEIGHT_FRACTION)
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                    )

                    // Layer 3: Tablet foreground. Keep OpenClaw visible over the
                    // lower TIMELINE detail pane without lifting all fish/canvas
                    // layers above the text.
                    if (drawCrayfishForeground) {
                        OpenClawForegroundLayer(
                            mainCrayfish = mainCrayfish,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }

                // Layer 4: HUD overlay panels. Draw after the foreground crayfish
                // so right-side topology text remains readable when their areas
                // intersect.
                MonitorHUD(
                    dashState = dashState,
                    showAgents = !attentionVisible && connectionStatus == ConnectionStatus.CONNECTED,
                    onInspectSession = inspectSession,
                    inspectedSessionId = inspection?.sessionId,
                    hudHidden = hudHidden,
                    nativeAquarium = nativeAquarium,
                    includeAquariumResidents = false,
                    showSessionList = showSessionList,
                    showTopologyRail = showTankStatus || showDeviceDiagnostic,
                )
            }
        }

        // Layer 5: Rotation + settings controls. Rotation stays available
        // even when the optional Settings button is hidden; this keeps
        // portrait/landscape reachable on tablets with system rotation locked.
        Row(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(
                onClick = {
                    coroutineScope.launch {
                        displayPrefs.setOrientation(
                            DashboardOrientation.nextManualOrientation(
                                currentOrientation,
                                isCurrentlyLandscape,
                            )
                        )
                    }
                },
            ) {
                Icon(
                    imageVector = Icons.Default.ScreenRotation,
                    contentDescription = "Rotate screen",
                    tint = Color.White.copy(alpha = 0.45f),
                )
            }
            if (showSettingsButton || nativeAquarium) {
                IconButton(
                    onClick = { showSettingsDialog = true },
                ) {
                    Icon(
                        imageVector = Icons.Default.Settings,
                        contentDescription = "Settings",
                        tint = Color.White.copy(alpha = 0.6f),
                    )
                }
            }
        }
    }

    if (showSettingsDialog) {
        TabletSettingsDialog(
            connection = connection,
            displayPrefs = displayPrefs,
            onDismiss = { showSettingsDialog = false },
        )
    }
}

/**
 * Semi-transparent connection overlay shown over the terrarium when disconnected.
 */
@Composable
private fun ConnectionOverlay(
    connectionStatus: ConnectionStatus,
    discoveredBridges: List<DiscoveredBridge>,
    lastError: String?,
    retryUrl: String?,
    onRetry: () -> Unit,
    isReconnecting: Boolean,
    onConnectToBridge: (DiscoveredBridge) -> Unit,
    onConnectLocalhost: () -> Unit,
    onStopReconnecting: () -> Unit,
) {
    // Semi-transparent dark scrim
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(DesignTokens.UI.waterDeep.copy(alpha = 0.8f)),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 360.dp)
                .background(
                    color = DesignTokens.UI.waterMid.copy(alpha = 0.9f),
                    shape = RoundedCornerShape(16.dp),
                )
                .verticalScroll(rememberScrollState())
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AgentDeckMark(
                size = 80.dp,
                color = MaterialTheme.colorScheme.onSurface,
            )

            Text(
                text = "AgentDeck",
                style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
                color = AgentDeckColors.WhiteText,
                textAlign = TextAlign.Center,
            )

            Text(
                text = ConnectionLexicon.statusText(connectionStatus, lastError, discoveredBridges.isNotEmpty(), isReconnecting),
                style = MaterialTheme.typography.bodyMedium,
                color = AgentDeckColors.SlateText,
                textAlign = TextAlign.Center,
            )

            if (connectionStatus == ConnectionStatus.DISCONNECTED && !isReconnecting && retryUrl == null && discoveredBridges.isEmpty() && lastError == null) {
                Text(
                    text = ConnectionSetupGuide.REQUIRED,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Bold),
                    color = AgentDeckColors.WhiteText,
                    textAlign = TextAlign.Center,
                )
                Text(
                    text = "${ConnectionSetupGuide.MAC}\n${ConnectionSetupGuide.CLI}",
                    style = MaterialTheme.typography.bodySmall,
                    color = AgentDeckColors.SlateText,
                    textAlign = TextAlign.Center,
                )
            }

            if (isReconnecting) {
                // Stop reconnecting button
                OutlinedButton(
                    onClick = onStopReconnecting,
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(8.dp),
                ) {
                    Text(
                        text = "Stop Reconnecting",
                        color = AgentDeckColors.SlateText,
                    )
                }
            }

            // Error message
            if (lastError != null && connectionStatus == ConnectionStatus.DISCONNECTED) {
                Text(
                    text = lastError,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = if (lastError.startsWith(ConnectionLexicon.APPROVAL_REQUIRED)) DesignTokens.UI.attn else DesignTokens.UI.error,
                    textAlign = TextAlign.Center,
                )
            }

            if (connectionStatus == ConnectionStatus.DISCONNECTED && !isReconnecting && retryUrl != null) {
                Button(onClick = onRetry, modifier = Modifier.fillMaxWidth()) {
                    Text(ConnectionLexicon.RETRY_CONNECTION)
                }
                Text(PairingCredential.endpointOf(retryUrl).orEmpty(), color = AgentDeckColors.SlateText)
            }

            // Show connection options when not actively connecting (or when reconnecting with alternatives)
            if (connectionStatus == ConnectionStatus.DISCONNECTED || isReconnecting) {
                Spacer(modifier = Modifier.height(4.dp))

                // mDNS discovered bridges (show first — WiFi alternatives are primary action during reconnect)
                if (discoveredBridges.isNotEmpty()) {
                    Text(
                        text = if (isReconnecting) "Or connect via WiFi:" else "Discovered",
                        style = MaterialTheme.typography.labelMedium,
                        color = AgentDeckColors.SlateText,
                    )
                    discoveredBridges.forEach { bridge ->
                        OutlinedButton(
                            onClick = { onConnectToBridge(bridge) },
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(8.dp),
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Text(text = bridge.name, color = AgentDeckColors.WhiteText)
                                Text(
                                    text = "${bridge.host}:${bridge.port}",
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = AgentDeckColors.SlateText,
                                )
                            }
                        }
                    }
                } else if (!isReconnecting && retryUrl == null && lastError == null) {
                    Text(
                        text = ConnectionLexicon.SEARCHING,
                        style = MaterialTheme.typography.bodySmall,
                        color = AgentDeckColors.SlateText,
                    )
                }

                // USB quick-connect (show below WiFi options during reconnect)
                if (!isReconnecting) {
                    Button(
                        onClick = onConnectLocalhost,
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.buttonColors(containerColor = AgentDeckColors.Blue),
                        shape = RoundedCornerShape(8.dp),
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(vertical = 4.dp),
                        ) {
                            Text(
                                text = "USB Connect",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                            )
                            Text(
                                text = BridgeConstants.LOCALHOST_DISPLAY,
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                color = Color.White.copy(alpha = 0.7f),
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(4.dp))

            Text(
                text = "Manual URL entry in Settings",
                style = MaterialTheme.typography.bodySmall,
                color = AgentDeckColors.SlateText.copy(alpha = 0.7f),
                textAlign = TextAlign.Center,
            )
        }
    }
}

/**
 * Full-screen terrarium rendering — extracted from TerrariumScreen.
 * 60fps animation loop with all creatures and environment.
 */
@Composable
internal fun ColorTerrariumBackground(
    state: TerrariumState,
    mainCrayfish: CrayfishCreature,
    mainCrayfishCenterXFraction: Float,
    mainCrayfishCenterYFraction: Float,
    drawMainCrayfishInBackground: Boolean = true,
) {
    // Create environment instances
    val waterEffect = remember { WaterEffect() }
    val rockFormation = remember { RockFormation() }
    val kelpField = remember { KelpField() }
    val lightRaySystem = remember { LightRaySystem() }
    val planktonSystem = remember { PlanktonSystem() }
    val waterSurface = remember { WaterSurface() }
    val sandDisturbance = remember { SandDisturbance() }
    val dataParticles = remember { DataParticleSystem() }
    val bubbleSystem = remember { BubbleSystem() }

    // Multi-octopus: project-based clustering layout
    val octopusSlots = layoutOctopusesByProject(
        state.agents.map { AgentLayoutInfo(it.sessionId, it.displayName) }
    )
    val octopuses = remember { mutableStateListOf<OctopusCreature>() }

    LaunchedEffect(state.agents) {
        val targetCount = state.agents.size
        // Add missing creatures
        while (octopuses.size < targetCount) {
            val idx = octopuses.size
            val slot = octopusSlots.getOrElse(idx) { octopusSlots.last() }
            val agent = state.agents.getOrNull(idx)
            octopuses.add(OctopusCreature(
                slot.centerXFraction, slot.centerYFraction, slot.scaleFactor,
                phaseOffset = idx * 1.7f,
                displayName = agent?.displayName,
            ).also {
                if (agent != null) {
                    it.setState(agent.visualState)
                }
                // Wire pop burst callback
                it.onAskingExit = { nx, ny -> bubbleSystem.emitPopBurst(nx, ny) }
            })
        }
        // Remove excess
        while (octopuses.size > targetCount) {
            octopuses.removeAt(octopuses.lastIndex)
        }
        // Update ALL creatures' home positions + states (handles session swap, name change, state change)
        for (i in octopuses.indices) {
            val slot = octopusSlots.getOrElse(i) { octopusSlots.last() }
            octopuses[i].setHomePosition(slot.centerXFraction, slot.centerYFraction, slot.scaleFactor)
            if (i < state.agents.size) {
                octopuses[i].setState(state.agents[i].visualState)
                octopuses[i].setDisplayName(
                    state.agents[i].displayName,
                    show = true,
                )
            }
        }
    }

    // Cloud creatures (Codex CLI agents)
    val cloudSlots = layoutCloudCreatures(state.cloudCreatures.size)
    val cloudCreatures = remember { mutableStateListOf<CloudCreature>() }

    LaunchedEffect(state.cloudCreatures) {
        val targetCount = state.cloudCreatures.size
        // Add missing creatures
        while (cloudCreatures.size < targetCount) {
            val idx = cloudCreatures.size
            val slot = cloudSlots.getOrElse(idx) { cloudSlots.last() }
            val agent = state.cloudCreatures.getOrNull(idx)
            cloudCreatures.add(CloudCreature(
                slot.centerXFraction, slot.centerYFraction, slot.scaleFactor,
                phaseOffset = idx * 2.1f,
                displayName = agent?.displayName,
            ).also {
                if (agent != null) it.setState(agent.visualState)
                it.onAskingExit = { nx, ny -> bubbleSystem.emitPopBurst(nx, ny) }
            })
        }
        // Remove excess
        while (cloudCreatures.size > targetCount) {
            cloudCreatures.removeAt(cloudCreatures.lastIndex)
        }
        // Update positions + states
        for (i in cloudCreatures.indices) {
            val slot = cloudSlots.getOrElse(i) { cloudSlots.last() }
            cloudCreatures[i].setHomePosition(slot.centerXFraction, slot.centerYFraction, slot.scaleFactor)
            if (i < state.cloudCreatures.size) {
                cloudCreatures[i].setState(state.cloudCreatures[i].visualState)
                cloudCreatures[i].setDisplayName(
                    state.cloudCreatures[i].displayName,
                    show = true,
                )
            }
        }
    }

    // OpenCode creatures (nested-square logo agents)
    val openCodeSlots = vectorMarkSlots(state.openCodeCreatures)
    val openCodeCreatures = remember { mutableStateListOf<OpenCodeCreature>() }

    LaunchedEffect(state.openCodeCreatures) {
        val targetCount = state.openCodeCreatures.size
        while (openCodeCreatures.size < targetCount) {
            val idx = openCodeCreatures.size
            val slot = openCodeSlots.getOrElse(idx) { openCodeSlots.last() }
            val agent = state.openCodeCreatures.getOrNull(idx)
            openCodeCreatures.add(OpenCodeCreature(
                slot.centerXFraction, slot.centerYFraction, slot.scaleFactor,
                phaseOffset = idx * 1.9f,
                displayName = agent?.displayName,
                agentType = agent?.agentType,
            ).also {
                if (agent != null) it.setState(agent.visualState)
                it.onAskingExit = { nx, ny -> bubbleSystem.emitPopBurst(nx, ny) }
            })
        }
        while (openCodeCreatures.size > targetCount) {
            openCodeCreatures.removeAt(openCodeCreatures.lastIndex)
        }
        for (i in openCodeCreatures.indices) {
            val slot = openCodeSlots.getOrElse(i) { openCodeSlots.last() }
            openCodeCreatures[i].setHomePosition(slot.centerXFraction, slot.centerYFraction, slot.scaleFactor)
            if (i < state.openCodeCreatures.size) {
                openCodeCreatures[i].setState(state.openCodeCreatures[i].visualState)
                openCodeCreatures[i].setAgentType(state.openCodeCreatures[i].agentType)
                openCodeCreatures[i].setDisplayName(
                    state.openCodeCreatures[i].displayName,
                    show = true,
                )
            }
        }
    }

    // Antigravity creatures (peak/arc logo agents)
    val antigravitySlots = layoutAntigravityCreatures(state.antigravityCreatures.size)
    val antigravityCreatures = remember { mutableStateListOf<AntigravityCreature>() }

    LaunchedEffect(state.antigravityCreatures) {
        val targetCount = state.antigravityCreatures.size
        while (antigravityCreatures.size < targetCount) {
            val idx = antigravityCreatures.size
            val slot = antigravitySlots.getOrElse(idx) { antigravitySlots.last() }
            val agent = state.antigravityCreatures.getOrNull(idx)
            antigravityCreatures.add(AntigravityCreature(
                slot.centerXFraction, slot.centerYFraction, slot.scaleFactor,
                phaseOffset = idx * 1.7f,
                displayName = agent?.displayName,
            ).also {
                if (agent != null) it.setState(agent.visualState)
                it.onAskingExit = { nx, ny -> bubbleSystem.emitPopBurst(nx, ny) }
            })
        }
        while (antigravityCreatures.size > targetCount) {
            antigravityCreatures.removeAt(antigravityCreatures.lastIndex)
        }
        for (i in antigravityCreatures.indices) {
            val slot = antigravitySlots.getOrElse(i) { antigravitySlots.last() }
            antigravityCreatures[i].setHomePosition(slot.centerXFraction, slot.centerYFraction, slot.scaleFactor)
            if (i < state.antigravityCreatures.size) {
                antigravityCreatures[i].setState(state.antigravityCreatures[i].visualState)
                antigravityCreatures[i].setDisplayName(
                    state.antigravityCreatures[i].displayName,
                    show = true,
                )
            }
        }
    }

    // Worker crayfish for multi-agent OpenClaw
    val workerSlots = layoutWorkerCrayfish(
        count = state.workerCrayfishCount,
        mainX = mainCrayfishCenterXFraction,
        mainY = mainCrayfishCenterYFraction,
    )
    val workerCrayfish = remember(mainCrayfishCenterXFraction, mainCrayfishCenterYFraction) {
        mutableStateListOf<CrayfishCreature>()
    }

    LaunchedEffect(state.workerCrayfishCount, mainCrayfishCenterXFraction, mainCrayfishCenterYFraction) {
        while (workerCrayfish.size < state.workerCrayfishCount) {
            val slot = workerSlots.getOrElse(workerCrayfish.size) { workerSlots.last() }
            workerCrayfish.add(CrayfishCreature(slot.centerXFraction, slot.centerYFraction, slot.scaleFactor))
        }
        while (workerCrayfish.size > state.workerCrayfishCount) {
            workerCrayfish.removeAt(workerCrayfish.lastIndex)
        }
    }

    LaunchedEffect(state.crayfish) { mainCrayfish.setState(state.crayfish) }
    LaunchedEffect(state.tetra) { dataParticles.setState(state.tetra) }
    LaunchedEffect(state.agents, octopusSlots) {
        dataParticles.setAgentPositions(octopusSlots, state.agents)
    }
    LaunchedEffect(state.environment) {
        waterEffect.setState(state.environment)
        bubbleSystem.setState(state.environment)
        rockFormation.setState(state.environment)
        lightRaySystem.setState(state.environment)
        planktonSystem.setState(state.environment)
        waterSurface.setState(state.environment)
        sandDisturbance.setState(state.environment)
    }

    // Pre-allocated lists for per-frame position passing (avoids GC pressure)
    val livePositions = remember { mutableListOf<Pair<Float, Float>>() }
    val workingPositions = remember { mutableListOf<Pair<Float, Float>>() }
    val allCreaturePositions = remember { mutableListOf<Pair<Float, Float>>() }

    // Creature bubble exhale timers
    var octoBubbleTimer by remember { mutableFloatStateOf(0f) }
    var crayfishBubbleTimer by remember { mutableFloatStateOf(0f) }
    var cloudBubbleTimer by remember { mutableFloatStateOf(0f) }
    var openCodeBubbleTimer by remember { mutableFloatStateOf(0f) }
    var antigravityBubbleTimer by remember { mutableFloatStateOf(0f) }

    // 60fps animation loop
    var lastFrameTime by remember { mutableLongStateOf(0L) }
    LaunchedEffect(Unit) {
        while (true) {
            withFrameMillis { frameTimeMs ->
                val dt = if (lastFrameTime == 0L) 0f
                else (frameTimeMs - lastFrameTime) / 1000f
                lastFrameTime = frameTimeMs

                val clampedDt = dt.coerceAtMost(0.1f)

                waterEffect.update(clampedDt)
                rockFormation.update(clampedDt)
                kelpField.update(clampedDt)
                lightRaySystem.update(clampedDt)
                planktonSystem.update(clampedDt)
                waterSurface.update(clampedDt)
                mainCrayfish.update(clampedDt)
                for (wc in workerCrayfish) wc.update(clampedDt)
                for (oct in octopuses) oct.update(clampedDt)
                for (cloud in cloudCreatures) cloud.update(clampedDt)
                for (oc in openCodeCreatures) oc.update(clampedDt)
                for (ag in antigravityCreatures) ag.update(clampedDt)
                // Pass live positions + working positions to tetra school (reuse lists)
                livePositions.clear()
                workingPositions.clear()
                allCreaturePositions.clear()
                for (oct in octopuses) {
                    val pos = oct.currentPosition()
                    livePositions.add(pos)
                    if (oct.isWorking()) workingPositions.add(pos)
                    allCreaturePositions.add(pos)
                }
                for (cloud in cloudCreatures) {
                    val pos = cloud.currentPosition()
                    livePositions.add(pos)
                    if (cloud.isWorking()) workingPositions.add(pos)
                    allCreaturePositions.add(pos)
                }
                for (oc in openCodeCreatures) {
                    val pos = oc.currentPosition()
                    livePositions.add(pos)
                    if (oc.isWorking()) workingPositions.add(pos)
                    allCreaturePositions.add(pos)
                }
                for (ag in antigravityCreatures) {
                    val pos = ag.currentPosition()
                    livePositions.add(pos)
                    if (ag.isWorking()) workingPositions.add(pos)
                    allCreaturePositions.add(pos)
                }
                // Add crayfish position for sand disturbance
                val crayfishPos = mainCrayfish.currentPosition()
                allCreaturePositions.add(crayfishPos)
                sandDisturbance.setCreaturePositions(allCreaturePositions)
                sandDisturbance.update(clampedDt)

                dataParticles.setLiveAgentPositions(livePositions)
                dataParticles.setWorkingAgentPositions(workingPositions)
                // Pass crayfish position + routing state for food spawning + school attraction
                dataParticles.setCrayfishState(crayfishPos, mainCrayfish.isRouting())
                dataParticles.update(clampedDt)
                bubbleSystem.update(clampedDt)

                // Creature bubble exhales
                octoBubbleTimer += clampedDt
                crayfishBubbleTimer += clampedDt
                cloudBubbleTimer += clampedDt
                openCodeBubbleTimer += clampedDt
                antigravityBubbleTimer += clampedDt
                // WORKING octopuses: 2 bubbles every 2.5s
                if (octoBubbleTimer >= 2.5f) {
                    octoBubbleTimer -= 2.5f
                    for (oct in octopuses) {
                        if (oct.isWorking()) {
                            val pos = oct.currentPosition()
                            bubbleSystem.emitCreatureBubbles(pos.first, pos.second, 2)
                        }
                    }
                }
                // ROUTING crayfish: 3 bubbles every 1.5s
                if (crayfishBubbleTimer >= 1.5f) {
                    crayfishBubbleTimer -= 1.5f
                    if (mainCrayfish.isRouting()) {
                        bubbleSystem.emitCreatureBubbles(crayfishPos.first, crayfishPos.second, 3)
                    }
                }
                // WORKING clouds: 1 bubble every 3.0s
                if (cloudBubbleTimer >= 3.0f) {
                    cloudBubbleTimer -= 3.0f
                    for (cloud in cloudCreatures) {
                        if (cloud.isWorking()) {
                            val pos = cloud.currentPosition()
                            bubbleSystem.emitCreatureBubbles(pos.first, pos.second, 1)
                        }
                    }
                }
                // WORKING OpenCode: 1 bubble every 3.5s
                if (openCodeBubbleTimer >= 3.5f) {
                    openCodeBubbleTimer -= 3.5f
                    for (oc in openCodeCreatures) {
                        if (oc.isWorking()) {
                            val pos = oc.currentPosition()
                            bubbleSystem.emitCreatureBubbles(pos.first, pos.second, 1)
                        }
                    }
                }
                // WORKING Antigravity: 1 bubble every 3.5s
                if (antigravityBubbleTimer >= 3.5f) {
                    antigravityBubbleTimer -= 3.5f
                    for (ag in antigravityCreatures) {
                        if (ag.isWorking()) {
                            val pos = ag.currentPosition()
                            bubbleSystem.emitCreatureBubbles(pos.first, pos.second, 1)
                        }
                    }
                }
            }
        }
    }

    ColorTerrariumCanvas(
        state = state,
        waterEffect = waterEffect,
        rockFormation = rockFormation,
        kelpField = kelpField,
        mainCrayfish = mainCrayfish,
        workerCrayfish = workerCrayfish,
        dataParticles = dataParticles,
        octopuses = octopuses,
        cloudCreatures = cloudCreatures,
        openCodeCreatures = openCodeCreatures,
        antigravityCreatures = antigravityCreatures,
        bubbleSystem = bubbleSystem,
        lightRaySystem = lightRaySystem,
        planktonSystem = planktonSystem,
        waterSurface = waterSurface,
        sandDisturbance = sandDisturbance,
        drawMainCrayfish = drawMainCrayfishInBackground,
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun OpenClawForegroundLayer(
    mainCrayfish: CrayfishCreature,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        mainCrayfish.draw(this)
    }
}

// With no visible agent strip the panel still provides setup and connection status.
// The daemon and OpenClaw gateway only have rows through their sibling sessions.
internal fun DashboardState.shouldShowSessionList(besideAgents: Boolean): Boolean {
    if (!besideAgents) return true
    if ((workerSessionCount ?: 0) > 0 || siblingSessions.any { it.agentType != "daemon" }) return true
    if (agentType == "daemon" || agentType == "openclaw") return false
    return agentType != null || sessionId != null || projectName != null ||
        (agentState != AgentState.IDLE && agentState != AgentState.DISCONNECTED)
}

/**
 * HUD overlay — semi-transparent panels positioned over the terrarium.
 * Top-left: agent list (logo + sessions + mode badge).
 * Top-right: tank status (aquarium-themed engine panel).
 */
@Composable
internal fun MonitorHUD(
    dashState: DashboardState,
    showAgents: Boolean,
    onInspectSession: (String) -> Unit,
    inspectedSessionId: String?,
    hudHidden: Boolean = false,
    nativeAquarium: Boolean = false,
    includeAquariumResidents: Boolean = true,
    showSessionList: Boolean = true,
    showTopologyRail: Boolean = true,
) {
    val systemBarsPadding = WindowInsets.systemBars.asPaddingValues()
    val scale = rememberMonitorLayoutScale()
    val configuration = LocalConfiguration.current
    val isPhonePortrait = !scale.isTablet &&
        configuration.orientation == Configuration.ORIENTATION_PORTRAIT
    var compactPage by rememberSaveable { mutableStateOf(CompactHudPage.Sessions) }
    BoxWithConstraints(modifier = Modifier.fillMaxSize().padding(top = systemBarsPadding.calculateTopPadding())) {
        // Both rails are proportional, on every size class. Tablets keep the
        // SwiftUI MonitorHUD proportions (0.22 / 0.32) so the dashboard rails
        // are not inflated into oversized cards; phones get their own pair
        // (0.42 / 0.46) that still sums below 1.
        //
        // Phones used to take `widthIn(max = …)` instead — a ceiling with no
        // relation to the screen. The rails are anchored TopStart and TopEnd in
        // the same Box, so on a 411dp phone a 220dp session list and a 300dp
        // topology rail simply drew through each other for ~109dp, and the HUD
        // was two unreadable columns of overlapping text.
        val parentWidth = maxWidth
        val sessionPanelWidth = minOf(parentWidth * scale.sessionPanelWidthFraction, scale.sessionPanelMaxWidth)
        val topologyPanelWidth = minOf(parentWidth * scale.topologyPanelWidthFraction, scale.topologyPanelMaxWidth)
        val right = if (showTopologyRail && !hudHidden) topologyPanelWidth + scale.panelEdgeInset else 0.dp
        val density = LocalDensity.current
        // Never draw through the roster or topology. Reserve a short line above
        // the rails when the open water cannot hold both names at the user's text size.
        // On the live aquarium dashboard, personal agents live directly in the water
        // (3D and 2D), so only non-aquarium Coding CLI hooks stay in the HUD strip.
        val allAssistants = if (showAgents) dashState.assistants else emptyList()
        val allResidents = if (showAgents) PersonalAgentSummary.make(dashState.siblingSessions) else emptyList()
        val allDot = dashState.dot?.takeIf { showAgents && it.configured }
        val hasAnyAgent = allAssistants.isNotEmpty() || allResidents.isNotEmpty() || allDot != null
        val assistants = if (includeAquariumResidents) allAssistants else allAssistants.filter { !it.personal }
        val residents = if (includeAquariumResidents) allResidents else emptyList()
        val dot = if (includeAquariumResidents) allDot else null
        val count = assistants.size + residents.size + if (dot != null) 1 else 0
        val needsPanel = dashState.shouldShowSessionList(besideAgents = hasAnyAgent)
        val sessionsVisible = showSessionList && needsPanel
        val left = if (sessionsVisible && !hudHidden) sessionPanelWidth + scale.panelEdgeInset else 0.dp
        val groups = (if (assistants.any { !it.personal }) 1 else 0) +
            (if (residents.isNotEmpty() || dot != null || assistants.any { it.personal }) 1 else 0)
        val desired = (if (assistants.any { it.taskProvider != null }) 140.dp else 100.dp) * count + 70.dp * groups
        val narrow = (isPhonePortrait && !hudHidden) ||
            parentWidth - left - right < desired * density.fontScale.coerceAtLeast(1f)
        val header = if (narrow && count > 0)
            with(density) {
                maxOf(48.dp, scale.fontBody.toDp() * 2.4f + 12.dp, scale.fontSub.toDp() * 1.1f + 36.dp)
            } else 0.dp
        if (includeAquariumResidents && !nativeAquarium && hudHidden && assistants.isNotEmpty()) {
            SwimmingAgents(assistants, scale, Modifier.fillMaxWidth().padding(top = 12.dp).height(76.dp))
        } else if (!hudHidden && count > 0) {
            val area = when {
                narrow -> Modifier.fillMaxWidth().height(header)
                !needsPanel -> Modifier.align(BiasAlignment(0f, -0.2f)).padding(end = right).fillMaxWidth()
                else -> Modifier.padding(start = left, end = right, top = 8.dp).fillMaxWidth()
            }
            DeckAssistantLayer(assistants, scale, narrow, area, residents, dot, onInspectSession)
        }
        val compactRailHeightCap = (maxHeight * 0.54f - header).coerceAtLeast(0.dp)
        val dualRailHeightCap = (maxHeight * 0.60f - header).coerceAtLeast(0.dp)
        if (isPhonePortrait) {
            // A compact portrait cannot carry two readable rails at once.
            // Keep every row available, but let one nearly-full-width panel
            // own the water region with an explicit Sessions/System switch.
            val pages = buildList {
                if (sessionsVisible) add(CompactHudPage.Sessions)
                if (showTopologyRail) add(CompactHudPage.System)
            }
            val resolvedPage = compactPage.takeIf { it in pages } ?: pages.firstOrNull()
            val readableScale = MonitorLayoutScale.phoneReadable
            val readableWidth = minOf(
                parentWidth - readableScale.panelEdgeInset * 2,
                readableScale.sessionPanelMaxWidth,
            )
            AnimatedVisibility(
                visible = !hudHidden && resolvedPage != null,
                enter = fadeIn(animationSpec = tween(durationMillis = 250)),
                exit = fadeOut(animationSpec = tween(durationMillis = 250)),
                modifier = Modifier.align(Alignment.TopCenter),
            ) {
                Column(
                    modifier = Modifier
                        .padding(top = readableScale.panelEdgeInset + header)
                        .width(readableWidth),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (pages.size > 1) {
                        CompactHudSwitcher(
                            pages = pages,
                            selection = compactPage,
                            onSelect = { compactPage = it },
                        )
                    }
                    when (resolvedPage) {
                        CompactHudPage.Sessions -> SessionListPanel(
                            projectName = dashState.projectName,
                            agentType = dashState.agentType,
                            modelName = dashState.modelName,
                            effortLevel = dashState.effortLevel,
                            agentState = dashState.agentState,
                            sessionId = dashState.sessionId,
                            siblingSessions = dashState.siblingSessions,
                            dot = dashState.dot.takeUnless { showAgents },
                            workerSessionCount = dashState.workerSessionCount
                                ?.takeIf { dashState.gatewayConnected == true },
                            scale = readableScale,
                            onFocusSession = onInspectSession,
                            inspectedSessionId = inspectedSessionId,
                            modifier = Modifier
                                .heightIn(max = compactRailHeightCap)
                                .fillMaxWidth(),
                        )
                        CompactHudPage.System -> TopologyRail(
                            state = dashState,
                            scale = readableScale,
                            modifier = Modifier
                                .heightIn(max = compactRailHeightCap)
                                .fillMaxWidth(),
                        )
                        null -> Unit
                    }
                }
            }
        } else {
            // Top-left: Agent list (logo + sessions + mode). AnimatedVisibility
            // both fades AND removes from composition when hidden so the
            // collapsed panels stop intercepting any future tap dispatch.
            AnimatedVisibility(
                visible = !hudHidden && sessionsVisible,
                enter = fadeIn(animationSpec = tween(durationMillis = 250)),
                exit = fadeOut(animationSpec = tween(durationMillis = 250)),
                modifier = Modifier.align(Alignment.TopStart),
            ) {
                SessionListPanel(
                    projectName = dashState.projectName,
                    agentType = dashState.agentType,
                    modelName = dashState.modelName,
                    effortLevel = dashState.effortLevel,
                    agentState = dashState.agentState,
                    sessionId = dashState.sessionId,
                    siblingSessions = dashState.siblingSessions,
                    dot = dashState.dot.takeUnless { showAgents },
                    workerSessionCount = dashState.workerSessionCount?.takeIf { dashState.gatewayConnected == true },
                    scale = scale,
                    onFocusSession = onInspectSession,
                    inspectedSessionId = inspectedSessionId,
                    modifier = Modifier
                        .padding(start = scale.panelEdgeInset, top = scale.panelEdgeInset + header)
                        // Cap the panel height so a long session list scrolls inside
                        // the panel instead of painting over the timeline strip that
                        // occupies the bottom third of the screen.
                        .heightIn(max = dualRailHeightCap)
                        .width(sessionPanelWidth),
                )
            }

            // Top-right: Relationship-centric topology rail replaces the former
            // TankStatusPanel. It shares the same Timeline-safe height budget as
            // the session roster instead of relying on its natural height.
            AnimatedVisibility(
                visible = !hudHidden && showTopologyRail,
                enter = fadeIn(animationSpec = tween(durationMillis = 250)),
                exit = fadeOut(animationSpec = tween(durationMillis = 250)),
                modifier = Modifier.align(Alignment.TopEnd),
            ) {
                TopologyRail(
                    state = dashState,
                    scale = scale,
                    modifier = Modifier
                        .padding(end = scale.panelEdgeInset, top = scale.panelEdgeInset + header)
                        .heightIn(max = dualRailHeightCap)
                        .width(topologyPanelWidth),
                )
            }
        }

        // Floating attention theater — renders whatever PromptOption[] the
        // bridge is currently surfacing. E-ink handles the same commands in
        // its readable projection, while this overlay is tablet-focused.
        val awaiting = buildAwaitingList(dashState)
        val featuredSession = awaiting.firstOrNull { it.id == dashState.sessionId } ?: awaiting.firstOrNull()
        if (featuredSession != null) {
            val isFocused = featuredSession.id == dashState.sessionId
            // Observed AskUserQuestion choices come from the per-session row and
            // are rendered display-only; managed PTY choices remain actionable.
            val featured = buildAttentionFeatured(
                session = featuredSession,
                question = featuredSession.question ?: (if (isFocused) dashState.question else null),
                options = rowAttentionOptions(featuredSession)
                    ?: if (isFocused) dashState.options else emptyList(),
                promptType = featuredSession.promptType
                    ?: (if (isFocused) dashState.promptType else null),
                cursorIndex = if (isFocused) dashState.cursorIndex ?: 0 else 0,
                navigable = featuredSession.controlMode != "observed"
                    && isFocused
                    && (dashState.navigable ?: false),
            )
            AttentionTheaterHUD(
                featured = featured,
                queuedCount = (awaiting.size - 1).coerceAtLeast(0),
                onRespond = { index ->
                    // Focus keeps the UI in step, but the answer addresses the
                    // session by id rather than depending on that relay landing
                    // first; the question echo lets the daemon drop a press
                    // aimed at a question the prompt has already moved past.
                    featured.sessionId?.let { BridgeConnection.instance.sendFocusSession(it) }
                    if (featured.actionable) {
                        val request = featured.permissionRequestId
                        if (request != null) {
                            dev.agentdeck.state.DeviceControllerRules.permissionChoices.firstOrNull { it.index == index }?.let {
                                BridgeConnection.instance.sendPermissionDecision(request, it.decision)
                            }
                        } else BridgeConnection.instance.sendSelectOption(index, featured.sessionId, featured.question)
                    }
                },
                onFocus = {
                    featured.sessionId?.let { BridgeConnection.instance.sendFocusSession(it) }
                },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 14.dp),
                scale = scale,
            )
        }
    }
}

@Composable
private fun CompactHudSwitcher(
    pages: List<CompactHudPage>,
    selection: CompactHudPage,
    onSelect: (CompactHudPage) -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(TerrariumColors.HUDBg, RoundedCornerShape(8.dp))
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        pages.forEach { page ->
            val selected = selection == page
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(6.dp))
                    .background(
                        if (selected) TerrariumColors.TetraNeon.copy(alpha = 0.18f)
                        else Color.Transparent,
                    )
                    .clickable { onSelect(page) }
                    .padding(vertical = 7.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = page.label,
                    color = if (selected) TerrariumColors.HUDText else TerrariumColors.HUDSubtext,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

/**
 * Surface every session that's currently in an awaiting_* state, preferring
 * the primary (local) session when its agentType is unique. Mirrors the
 * Swift side's `attentionSessions` list.
 */
private fun buildAwaitingList(state: DashboardState): List<dev.agentdeck.net.SessionInfo> {
    val out = mutableListOf<dev.agentdeck.net.SessionInfo>()

    // Primary session — synthesize a SessionInfo so the theater can share
    // its payload type with the siblings list.
    val primaryAwaits = state.agentState.isAwaiting()
    val primaryAgentType = state.agentType
    if (primaryAwaits && primaryAgentType != null && primaryAgentType != "daemon" &&
        state.siblingSessions.none { it.agentType == primaryAgentType }
    ) {
        out += dev.agentdeck.net.SessionInfo(
            id = state.sessionId ?: "primary",
            port = 0,
            projectName = state.projectName,
            agentType = primaryAgentType,
            alive = true,
            state = state.agentState.wireName(),
            modelName = state.modelName,
        )
    }

    for (session in state.siblingSessions) {
        val s = dev.agentdeck.ui.eink.mapSessionState(session)
        if (s.isAwaiting()) out += session
    }
    return out
}

/** Wire-format the agent state back to its serial string — used when
 * synthesizing a SessionInfo for the primary session from DashboardState.
 */
private fun dev.agentdeck.net.AgentState.wireName(): String = when (this) {
    dev.agentdeck.net.AgentState.AWAITING_PERMISSION -> "awaiting_permission"
    dev.agentdeck.net.AgentState.AWAITING_OPTION -> "awaiting_option"
    dev.agentdeck.net.AgentState.AWAITING_DIFF -> "awaiting_diff"
    dev.agentdeck.net.AgentState.PROCESSING -> "processing"
    dev.agentdeck.net.AgentState.IDLE -> "idle"
    dev.agentdeck.net.AgentState.DISCONNECTED -> "disconnected"
}
