package dev.agentdeck.ui.monitor

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import dev.agentdeck.net.AgentState
import dev.agentdeck.net.DotSurfaceSnapshot
import dev.agentdeck.net.ExternalTaskArt
import dev.agentdeck.net.SessionInfo
import org.junit.Assert.assertEquals
import androidx.compose.ui.unit.dp
import dev.agentdeck.net.DeckAssistant
import dev.agentdeck.state.DashboardState
import dev.agentdeck.ui.theme.DesignTokens
import java.io.File
import java.util.Base64
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w1000dp-h1400dp-mdpi")
class DeckAssistantLayerTest {
    @Test fun sessionPanelReturnsWhenAnAgentOnlyDashboardGetsARealRow() {
        val daemon = DashboardState(agentType = "daemon", agentState = AgentState.IDLE)
        assertTrue(daemon.shouldShowSessionList(besideAgents = false))
        fun DashboardState.visible() = shouldShowSessionList(besideAgents = true)
        assertFalse(daemon.visible())
        assertFalse(daemon.copy(siblingSessions = listOf(SessionInfo("d", 1, agentType = "daemon"))).visible())
        assertTrue(daemon.copy(workerSessionCount = 1).visible())
        val gateway = daemon.copy(agentType = "openclaw")
        assertFalse(gateway.visible())
        for (agent in listOf("openclaw", "hermes", "codex-cli")) {
            assertTrue(gateway.copy(siblingSessions = listOf(SessionInfo("row", 1, agentType = agent))).visible())
        }
        val unknown = DashboardState()
        assertFalse(unknown.visible())
        assertTrue(unknown.copy(agentType = "claude-code").visible())
        assertTrue(unknown.copy(sessionId = "legacy").visible())
        assertTrue(unknown.copy(projectName = "Repo").visible())
        assertTrue(unknown.copy(agentState = AgentState.PROCESSING).visible())
    }

    @Test
    @Config(qualifiers = "sw820dp-w1000dp-h1400dp-mdpi")
    fun tabletReclaimsSpaceUntilARealSessionOrWorkerNeedsIt() {
        val connected = DashboardState(agentType = "daemon", agentState = AgentState.IDLE, assistants = listOf(
            DeckAssistant("0000000000005496", "working", taskProvider = "claude-duet"),
            DeckAssistant("000000000000e166", "working", taskProvider = "gemini"),
        ))
        val state = mutableStateOf(connected)
        val showSessions = mutableStateOf(true)
        compose.setContent {
            MaterialTheme {
                Box(Modifier.requiredSize(900.dp, 560.dp).testTag("tablet")) {
                    MonitorHUD(state.value, showAgents = true, onInspectSession = {}, inspectedSessionId = null,
                        showSessionList = showSessions.value, showTopologyRail = false)
                }
            }
        }
        fun centered() {
            compose.mainClock.advanceTimeBy(600)
            val frame = compose.onNodeWithTag("tablet").fetchSemanticsNode().boundsInRoot
            val duet = compose.onNodeWithText("Claude Duet").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            val gemini = compose.onNodeWithText("Gemini").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
            assertTrue(duet.right <= gemini.left)
            assertTrue("Agents must stay above the timeline and below the header",
                (duet.center.y - frame.top) / frame.height in 0.3f..0.6f)
            assertTrue("The empty rail must not reserve space",
                kotlin.math.abs((duet.center.x + gemini.center.x) / 2 - frame.center.x) < frame.width * 0.08f)
        }
        centered()
        compose.runOnIdle {
            state.value = connected.copy(siblingSessions = listOf(
                SessionInfo("c", 1, projectName = "Atlas", agentType = "codex-cli", state = "processing")))
        }
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithText("Atlas").assertIsDisplayed()
        compose.runOnIdle { showSessions.value = false }
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithText("Atlas").assertDoesNotExist()
        compose.runOnIdle {
            showSessions.value = true
            state.value = connected.copy(gatewayConnected = true, workerSessionCount = 2)
        }
        compose.mainClock.advanceTimeBy(600)
        compose.onNodeWithText("Workers: 2").assertIsDisplayed()
        compose.runOnIdle { state.value = connected }
        centered()
        compose.onNodeWithText("Workers: 2").assertDoesNotExist()
    }

    @Test fun workingMarksStayInTheirSlotsAndReturnToRest() {
        val motions = ExternalTaskArt.motion
        assertEquals(setOf("gemini", "claude-duet", "openclaw", "hermes", "muse", "pickle", "dot"), motions.keys)
        for ((id, path) in motions) {
            assertEquals(id, ExternalTaskArt.Pose.rest, path.pose(-0.01f))
            assertEquals(id, ExternalTaskArt.Pose.rest, path.pose(1f))
            repeat(256) { n ->
                val pose = path.pose(n / 256f)
                assertTrue(id, kotlin.math.abs(pose.x) < 3.25f && kotlin.math.abs(pose.y) < 3.25f)
                assertTrue(id, kotlin.math.abs(pose.tilt) < 14f && pose.scale in 0.95f..1.11f)
            }
        }
        val hops = motions.getValue("pickle")
        assertTrue(hops.pose(0.25f).y < hops.pose(0.5f).y)
        assertEquals(0f, hops.pose(0.375f).y, 0f)
        assertEquals(1.1f, motions.getValue("gemini").pose(0.25f).scale, 0f)
        assertEquals(13f, motions.getValue("claude-duet").pose(0.375f).tilt, 0f)
    }

    @get:Rule val compose = createComposeRule()

    @Test fun duetPaperBoardKeepsBothLoopsInsteadOfTintingTheWholeDisc() {
        val duet = DeckAssistant("0000000000005496", "working", taskProvider = "claude-duet")
        compose.setContent {
            DeckAssistantPortrait(duet, Modifier.requiredSize(32.dp).background(androidx.compose.ui.graphics.Color.White)
                .testTag("paper-duet"), monochrome = true)
        }
        val bitmap = compose.onNodeWithTag("paper-duet").captureToImage().asAndroidBitmap()
        val black = android.graphics.Color.BLACK
        val white = android.graphics.Color.WHITE
        assertEquals(32, bitmap.width)
        assertEquals(listOf(black, white, black, white, black, white, black, white, black),
            listOf(6, 8, 9, 11, 13, 15, 18, 21, 24).map { bitmap.getPixel(it, 15) })
    }

    @Test fun `compact and wide receipts stay readable after animation and phase changes`() {
        val compact = mutableStateOf(true)
        val portrait = Base64.getEncoder().encodeToString(ByteArray(1024) { -1 })
        val rows = mutableStateOf(listOf(DeckAssistant("muse", "ready", portrait), DeckAssistant("pickle", "blocked")))
        compose.setContent {
            MaterialTheme {
                DeckAssistantLayer(rows.value, MonitorLayoutScale.phone, compact.value,
                    if (compact.value) Modifier.requiredSize(320.dp, 44.dp) else Modifier.requiredSize(500.dp, 420.dp))
            }
        }
        fun checkVisible() {
            compose.mainClock.advanceTimeBy(1_000)
            val muse = compose.onNodeWithText("Muse").assertHasNoClickAction().assertIsDisplayed().fetchSemanticsNode()
            val pickle = compose.onNodeWithText("Pickle").assertHasNoClickAction().assertIsDisplayed().fetchSemanticsNode()
            assertTrue(muse.boundsInRoot.right <= pickle.boundsInRoot.left)
            compose.onNodeWithText("Blocked").assertIsDisplayed()
        }
        checkVisible()
        compose.onNodeWithText("Ready").assertIsDisplayed()
        compose.runOnIdle {
            compact.value = false
            rows.value = listOf(rows.value.first().copy(phase = "waiting"), rows.value.last())
        }
        checkVisible()
        compose.onNodeWithText("Awaiting reply").assertIsDisplayed()
        compose.onNodeWithText("Ready").assertDoesNotExist()
    }

    @Test fun `working icons settle without moving their caption or turning it into an action`() {
        val phase = mutableStateOf("working")
        // Disable automatic advancement before composition. The test clock
        // otherwise cancels infinite transitions to become idle.
        compose.mainClock.autoAdvance = false
        compose.setContent {
            MaterialTheme {
                DeckAssistantLayer(
                    listOf(DeckAssistant("000000000000abcd", phase.value, taskProvider = "gemini")),
                    MonitorLayoutScale.phone, false, Modifier.requiredSize(240.dp, 98.dp).testTag("motion"),
                )
            }
        }
        fun caption() = compose.onNodeWithText("Gemini").assertIsDisplayed().assertHasNoClickAction()
        fun frame() = compose.onNodeWithTag("motion").captureToImage().asAndroidBitmap()
        compose.mainClock.advanceTimeBy(950)
        val y = caption().fetchSemanticsNode().boundsInRoot.top
        val active = frame()
        compose.mainClock.advanceTimeBy(900)
        assertTrue("Working mark should move after entry", !active.sameAs(frame()))
        assertTrue(caption().fetchSemanticsNode().boundsInRoot.top == y)
        compose.onNodeWithText("Working").assertIsDisplayed()
        compose.runOnIdle { phase.value = "ended" }
        compose.mainClock.advanceTimeBy(950)
        val settled = frame()
        compose.mainClock.advanceTimeBy(900)
        assertTrue("Ended mark should stop after entry", settled.sameAs(frame()))
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        compose.onNodeWithText("Turn ended").assertExists().assertIsDisplayed()
        compose.onNodeWithText("Working").assertDoesNotExist()
        caption()
    }

    @Test fun personalAgentsAreDistinctFromCodingToolsAndNeverGrantATabAction() {
        val sessions = listOf(
            SessionInfo("oc", 1, agentType = "openclaw", state = "processing"),
            SessionInfo("h", 2, agentType = "hermes", state = "idle"),
            SessionInfo("gone", 3, agentType = "hermes", alive = false),
            SessionInfo("c", 4, agentType = "claude-code", state = "processing"),
            SessionInfo("x", 5, agentType = "codex", state = "processing"),
        )
        val residents = PersonalAgentSummary.make(sessions)
        assertEquals(listOf("OpenClaw", "Hermes"), residents.map { it.name })
        assertEquals("oc", PersonalAgentSummary.make(sessions + sessions[0]).first().sessionId)
        val many = PersonalAgentSummary.make(sessions + sessions[1].copy(id = "h2", state = "awaiting_option")).last()
        assertEquals("Needs you", many.label)
        assertEquals("Hermes ×2", many.name)
        assertEquals(null, many.sessionId)
        assertTrue(PersonalAgentSummary.make(sessions.drop(2)).isEmpty())
        var inspected: String? = null
        val apps = listOf(DeckAssistant("muse", "ready"), DeckAssistant("pickle", "ready"),
            DeckAssistant("000000000000cafe", "input_requested", taskProvider = "copilot-cli"),
            DeckAssistant("000000000000e166", "working", taskProvider = "gemini"),
            DeckAssistant("0000000000005496", "working", taskProvider = "claude-duet"))
        compose.setContent {
            MaterialTheme {
                DeckAssistantLayer(DeckAssistant.dashboardTasks(apps), MonitorLayoutScale.phone, false,
                    Modifier.requiredSize(980.dp, 112.dp).background(DesignTokens.Ink.s900).testTag("reports"),
                    residents, DotSurfaceSnapshot(configured = true, hosting = true)) { inspected = it }
            }
        }
        compose.onNodeWithText("Personal\nagents").assertIsDisplayed()
        compose.onNodeWithText("Coding\nCLI").assertIsDisplayed()
        compose.onNodeWithText("Dot").assertIsDisplayed()
        compose.onNodeWithText("Hermes").performClick()
        compose.runOnIdle { assertEquals("h", inspected) }
        apps.forEach { compose.onNodeWithText(it.name).assertIsDisplayed().assertHasNoClickAction() }
        captureReports("Personal")
    }

    private fun captureReports(name: String) {
        System.getenv("AGENTDECK_PREVIEW_SNAPSHOT_DIR")?.takeIf { it.isNotBlank() }?.let {
            val dir = File(it)
            check(dir.mkdirs() || dir.isDirectory) { "Cannot create preview directory: $dir" }
            File(dir, "ExternalTab-$name.png").outputStream().use { stream ->
                val image = compose.onNodeWithTag("reports").captureToImage().asAndroidBitmap()
                assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, stream))
            }
        }
    }

    @Test fun `two overlapping replies keep their positions and independent labels`() {
        val g = DeckAssistant("000000000000e166", "watching", taskProvider = "gemini")
        val d = DeckAssistant("0000000000005496", "watching", taskProvider = "claude-duet")
        // Replay the observed priority order, including Gemini ending first.
        val frames = listOf(
            listOf(d, g),
            listOf(g.copy(phase = "working"), d),
            listOf(d.copy(phase = "working"), g.copy(phase = "working")),
            listOf(d.copy(phase = "working"), g.copy(phase = "ended")),
            listOf(d.copy(phase = "ended"), g.copy(phase = "ended")),
        )
        val rows = mutableStateOf(frames.first())
        compose.setContent {
            MaterialTheme {
                DeckAssistantLayer(DeckAssistant.dashboardTasks(rows.value), MonitorLayoutScale.phone, true,
                    Modifier.requiredSize(320.dp, 48.dp).background(DesignTokens.Ink.s900).testTag("reports"))
            }
        }
        val centers = mutableMapOf<String, Float>()
        frames.forEachIndexed { index, frame ->
            compose.runOnIdle { rows.value = frame }
            compose.mainClock.advanceTimeBy(1_000)
            for (task in frame) {
                val x = compose.onNodeWithText(task.name).assertIsDisplayed().assertHasNoClickAction()
                    .assert(hasText(task.label)).fetchSemanticsNode().boundsInRoot.center.x
                val first = centers.getOrPut(task.id) { x }
                assertTrue(kotlin.math.abs(x - first) <= 1f)
            }
            assertTrue(centers.getValue(d.id) < centers.getValue(g.id))
            captureReports("Concurrent-$index")
        }
    }

    @Test fun `three providers remain distinct in the phone header and the tablet display`() {
        val compact = mutableStateOf(true)
        val rows = listOf(
            DeckAssistant("00000000000083ba", "input_requested", taskProvider = "copilot-cli"),
            DeckAssistant("00000000000017bd", "working", taskProvider = "gemini"),
            DeckAssistant("0000000000009e12", "ended", taskProvider = "claude-duet"),
        )
        compose.setContent {
            MaterialTheme {
                val area = if (compact.value) Modifier.requiredSize(430.dp, 48.dp)
                    else Modifier.requiredSize(540.dp, 112.dp)
                DeckAssistantLayer(rows, if (compact.value) MonitorLayoutScale.phone else MonitorLayoutScale.tablet,
                    compact.value, area.background(DesignTokens.Ink.s900).testTag("reports"))
            }
        }
        fun checkGeometry(name: String) {
            compose.mainClock.advanceTimeBy(1_000)
            // The two personal tabs keep their provider order even when a
            // coding hook has a higher-priority state in the incoming frame.
            val expected = listOf(rows[2], rows[1], rows[0])
            val bounds = expected.map {
                compose.onNodeWithText(it.label).assertIsDisplayed().assertHasNoClickAction()
                val node = compose.onNodeWithText(it.name).assertIsDisplayed().fetchSemanticsNode()
                // boundsInRoot is already clipped by the horizontal scroll viewport.
                val origin = node.positionInRoot
                androidx.compose.ui.geometry.Rect(origin.x, origin.y,
                    origin.x + node.size.width, origin.y + node.size.height)
            }
            val area = compose.onNodeWithTag("reports").fetchSemanticsNode().boundsInRoot
            assertTrue("$name has overlapping groups $bounds", bounds.zipWithNext().all { (a, b) -> a.right <= b.left })
            assertTrue("$name is clipped $bounds in $area", bounds.all { it.left >= area.left && it.right <= area.right })
            captureReports(name)
        }
        checkGeometry("Phone")
        compose.runOnIdle { compact.value = false }
        checkGeometry("Tablet")
    }

    @Test fun viewingModeRetainsOnlyPersonalCompanionsAndNoCodingLabels() {
        val apps = listOf(
            DeckAssistant("000000000000cafe", "input_requested", taskProvider = "copilot-cli"),
            DeckAssistant("000000000000e166", "working", taskProvider = "gemini"),
            DeckAssistant("0000000000005496", "working", taskProvider = "claude-duet"),
            DeckAssistant("muse", "ready"), DeckAssistant("pickle", "waiting"),
        )
        compose.setContent {
            MaterialTheme {
                SwimmingAgents(apps, MonitorLayoutScale.tablet, Modifier.requiredSize(460.dp, 90.dp)
                    .background(DesignTokens.Ink.s900).testTag("reports"))
            }
        }
        compose.mainClock.advanceTimeBy(1050)
        apps.filter { it.personal }.forEach {
            compose.onNodeWithContentDescription("${it.name} · ${it.label}").assertIsDisplayed().assertHasNoClickAction()
            compose.onNodeWithText(it.name).assertDoesNotExist()
        }
        compose.onNodeWithContentDescription("Copilot CLI · Input request").assertDoesNotExist()
        captureReports("Aquarium")
    }

    @Test fun `the last of eight linked tasks remains reachable on a narrow phone`() {
        val rows = (1..8).map { n ->
            DeckAssistant(n.toString().padStart(16, '0'), "watching", taskProvider = "claude-duet")
        }
        compose.setContent {
            MaterialTheme {
                DeckAssistantLayer(rows, MonitorLayoutScale.phone, true, Modifier.requiredSize(320.dp, 48.dp))
            }
        }
        compose.onNodeWithText("Tab linked · 0001").assertHasNoClickAction().assertIsDisplayed()
        compose.onNodeWithText("Tab linked · 0002").assertIsDisplayed()
        // A partial third portrait looked like a separate, unnamed task.
        compose.onNodeWithText("Tab linked · 0003").assertIsNotDisplayed()
        compose.onNodeWithText("Tab linked · 0008").performScrollTo().assertHasNoClickAction().assertIsDisplayed()
    }

    @Test fun `live aquarium dashboard hides duplicate OpenClaw and personal badges while keeping coding CLI`() {
        val connected = DashboardState(
            agentType = "daemon",
            agentState = AgentState.IDLE,
            siblingSessions = listOf(
                SessionInfo("oc", 1, agentType = "openclaw", state = "idle"),
                SessionInfo("h", 2, agentType = "hermes", state = "processing"),
            ),
            dot = DotSurfaceSnapshot(configured = true, hosting = true),
            assistants = listOf(
                DeckAssistant("000000000000e166", "working", taskProvider = "gemini"),
                DeckAssistant("muse", "ready"),
                DeckAssistant("000000000000cafe", "input_requested", taskProvider = "copilot-cli"),
            ),
        )
        compose.setContent {
            MaterialTheme {
                Box(Modifier.requiredSize(900.dp, 560.dp)) {
                    MonitorHUD(
                        connected,
                        showAgents = true,
                        onInspectSession = {},
                        inspectedSessionId = null,
                        includeAquariumResidents = false,
                        showSessionList = false,
                        showTopologyRail = false,
                    )
                }
            }
        }
        compose.onNodeWithText("Copilot CLI").assertIsDisplayed()
        compose.onNodeWithText("Personal\nagents").assertDoesNotExist()
        compose.onNodeWithText("OpenClaw").assertDoesNotExist()
        compose.onNodeWithText("Hermes").assertDoesNotExist()
        compose.onNodeWithText("Dot").assertDoesNotExist()
        compose.onNodeWithText("Gemini").assertDoesNotExist()
        compose.onNodeWithText("Muse").assertDoesNotExist()
    }
}
