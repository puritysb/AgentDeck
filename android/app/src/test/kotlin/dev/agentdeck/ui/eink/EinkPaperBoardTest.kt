package dev.agentdeck.ui.eink

import dev.agentdeck.net.AgentState
import dev.agentdeck.net.DeckAssistant
import dev.agentdeck.net.DotSurfaceRules
import dev.agentdeck.net.DotSurfaceSnapshot
import dev.agentdeck.net.SessionInfo
import dev.agentdeck.state.DashboardState
import dev.agentdeck.state.TimelineEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EinkPaperBoardTest {

    @Test fun `Dot always shows its report state without affecting session counts`() {
        val now = 1_000_000L
        val dot = DotSurfaceSnapshot(configured = true, hosting = true, reportedAt = now)
        val state = DashboardState(agentType = "daemon", siblingSessions = listOf(session("real", "idle")))
        val snapshots = listOf(
            dot, dot.copy(hosting = false), dot.copy(reportState = "working"),
            dot.copy(reportState = "needs_attention"), dot.copy(reportState = "completed"),
            dot.copy(reportState = "failed"), dot.copy(reportState = "stale"),
            dot.copy(reportState = "working", reportedAt = null), dot.copy(authorized = false),
        )
        assertEquals(DotSurfaceRules.labels.size, snapshots.size)
        snapshots.forEachIndexed { code, snapshot ->
            val board = buildPaperBoard(state.copy(dot = snapshot), now)
            assertEquals(DotSurfaceRules.labels[code], board.dot?.label)
            assertEquals(1, board.total)
            val headline = when (code) {
                2 -> "1 working · 1 idle"
                3 -> "1 needs you · 1 idle"
                else -> "1 idle"
            }
            assertEquals(headline, paperMastheadSummary(board))
            val expiry = if (code == 2 || code == 3) now + DotSurfaceRules.reportFreshMs else null
            assertEquals(expiry, board.dot?.refreshAt)
        }
        assertEquals(null, buildPaperBoard(state.copy(dot = dot.copy(configured = false)), now).dot)
    }

    @Test fun `the masthead counts simultaneous tab replies alongside sessions and drops ended replies`() {
        val gemini = DeckAssistant("1234567890abcdef", "working", taskProvider = "gemini")
        val duet = DeckAssistant("fedcba0987654321", "working", taskProvider = "claude-duet")
        val state = DashboardState(agentType = "daemon", assistants = listOf(gemini, duet, DeckAssistant("muse", "waiting")),
            siblingSessions = listOf(session("claw", "processing", agent = "openclaw"), session("hermes", "idle", agent = "hermes")))
        val board = buildPaperBoard(state)
        assertEquals(2, board.total)
        assertEquals("3 working · 1 idle", paperMastheadSummary(board))
        val partial = board.copy(assistants = listOf(gemini.copy(phase = "ended"), duet))
        assertEquals("2 working · 1 idle", paperMastheadSummary(partial))
        assertEquals("1 working", paperMastheadSummary(partial.copy(working = emptyList(), quiet = emptyList())))
    }

    @Test fun `Dot report expires at the earlier of its own deadline and the freshness limit`() {
        val now = 1_000_000L
        val dot = DotSurfaceSnapshot(configured = true, hosting = true, reportedAt = now,
            reportState = "working", expiresAt = now + 5_000)
        val state = DashboardState(agentType = "daemon", dot = dot)
        assertEquals(0, buildPaperBoard(state, now).total)
        assertEquals(now + 5_000, buildPaperBoard(state, now).dot?.refreshAt)
        assertEquals("OLD REPORT", buildPaperBoard(state, now + 5_000).dot?.label)
        assertEquals(null, buildPaperBoard(state, now + 5_000).dot?.refreshAt)
        val late = state.copy(dot = dot.copy(expiresAt = now + DotSurfaceRules.reportFreshMs * 2))
        assertEquals(now + DotSurfaceRules.reportFreshMs, buildPaperBoard(late, now).dot?.refreshAt)
        assertEquals("OLD REPORT", buildPaperBoard(late, now + DotSurfaceRules.reportFreshMs).dot?.label)
    }

    @Test fun `inspection shows an unanswered turn without putting it in done`() {
        val rows = listOf(entry(100, "chat_start", "Inspect the current creature selection"))
        assertTrue(paperRecent(rows, 5).isEmpty())
        val history = paperRecent(rows, 5, historyMode = true)
        assertEquals("IN PROGRESS", history.single().mark)
        assertEquals("Inspect the current creature selection", history.single().text)
    }


    @Test fun `inspection shows interrupted Codex turns without calling them done`() {
        val rows = listOf(
            entry(100, "chat_start", "Inspect creature selection").copy(sessionId = "codex:one", agentType = "codex-app"),
            entry(200, "chat_end", "Interrupted while inspecting creature selection").copy(
                sessionId = "codex:one", agentType = "codex-app", status = "interrupted", startedAt = 100),
        )
        assertTrue(paperRecent(rows, 5).isEmpty())
        val history = paperRecent(rows, 5, historyMode = true)
        assertEquals(1, history.size)
        assertEquals("INTERRUPTED", history.single().mark)
        assertEquals("Interrupted while inspecting creature selection", history.single().text)
    }

    @Test fun `inspection retains standalone completions and abandoned task summaries`() {
        val rows = listOf(
            entry(100, "chat_end", "Stopped before another response").copy(status = "interrupted"),
            entry(200, "task_end").copy(taskOutcome = "abandoned", taskSummary = "Investigated connection recovery"),
        )
        assertTrue(paperRecent(rows, 5).isEmpty())
        assertEquals(listOf("ABANDONED", "INTERRUPTED"), paperRecent(rows, 5, historyMode = true).map { it.mark })
    }

    @Test fun `CI waits stay readable in quiet paper chips and clear without inventing an outcome`() {
        val wait = dev.agentdeck.net.CiWaitStatus(phase = "unknown",agentWaiting = true,pr = 432,
            checks = dev.agentdeck.net.CiWaitChecks(10,7,0,3))
        val row = session("ci","idle","CI QA").copy(waitingOn = wait,activity = null)
        val state = DashboardState(agentType = "daemon",siblingSessions = listOf(row))
        val board = buildPaperBoard(state)
        assertEquals("CI WAIT #432 · 7/10",paperCiLine(board.quiet.single()))
        assertEquals("1 CI wait",paperMastheadSummary(board))
        val cleared = buildPaperBoard(state.copy(siblingSessions = listOf(row.copy(waitingOn = null))))
        assertEquals(null,paperCiLine(cleared.quiet.single()))
        assertEquals("1 idle",paperMastheadSummary(cleared))
    }

    @Test fun `paper permission row outranks a stale primary CI roster and keeps its question`() {
        val row = session("self","idle").copy(waitingOn = dev.agentdeck.net.CiWaitStatus(phase = "running",agentWaiting = true),question = "Approve edit?")
        val board = buildPaperBoard(DashboardState(sessionId = "self",agentType = "claude-code",agentState = AgentState.AWAITING_PERMISSION,siblingSessions = listOf(row)))
        assertEquals(1,board.needsYou.size)
        assertEquals("Approve edit?",board.needsYou.single().question)
        assertEquals(null,paperCiLine(board.needsYou.single()))
        assertTrue(board.quiet.isEmpty())
    }

    private fun session(id: String, state: String, project: String = "AgentDeck", agent: String = "claude-code") =
        SessionInfo(
            id = id, port = 9120, projectName = project, agentType = agent,
            alive = true, state = state, modelName = null,
        )

    @Test
    fun `sessions rank by what they ask of the reader`() {
        val board = buildPaperBoard(
            DashboardState(
                agentType = "daemon",
                siblingSessions = listOf(
                    session("a", "idle", "Quiet"),
                    session("b", "processing", "Busy"),
                    session("c", "awaiting_permission", "Blocked"),
                    session("d", "idle", "Gone").copy(alive = false),
                ),
            ),
        )
        assertEquals(listOf("Blocked"), board.needsYou.map { it.name })
        assertEquals(listOf("Busy"), board.working.map { it.name })
        assertEquals(listOf("Quiet"), board.quiet.map { it.name })
        assertEquals(1, board.offline)
        assertEquals("1 needs you · 1 working · 1 idle · 1 offline", paperMastheadSummary(board))
    }

    @Test
    fun `same project and agent twice are numbered`() {
        val board = buildPaperBoard(
            DashboardState(
                agentType = "daemon",
                siblingSessions = listOf(session("a", "idle"), session("b", "idle")),
            ),
        )
        assertEquals(setOf("AgentDeck #1", "AgentDeck #2"), board.quiet.map { it.name }.toSet())
    }

    private fun entry(ts: Long, type: String, summary: String = "", detail: String? = null, taskId: String? = null) =
        TimelineEntry(timestamp = ts, type = type, summary = summary, detail = detail,
            projectName = "AgentDeck", agentType = "claude-code", taskId = taskId)

    @Test
    fun `recent holds finished agent work, never a prompt still waiting`() {
        val recent = paperRecent(
            listOf(
                entry(100, "chat_start", "Please fix the gauge"),
                entry(200, "chat_start", "Explain the flap", taskId = "t2"),
                entry(210, "chat_response", "## Overview\n", "The flap comes from the half-open reaper.", taskId = "t2"),
            ),
            limit = 5,
        )
        assertEquals(listOf("The flap comes from the half-open reaper."), recent.map { it.text })
    }

    @Test
    fun `a judged task speaks for its turns and abandoned work is not done`() {
        val recent = paperRecent(
            listOf(
                entry(100, "chat_start", "Deploy it", taskId = "t1"),
                entry(110, "chat_response", "Deployed to the tablet.", taskId = "t1"),
                entry(120, "task_end", taskId = "t1").copy(taskSummary = "Deployed the build to every device", taskOutcome = "success"),
                entry(300, "task_end", taskId = "t3").copy(taskSummary = "Tried a refactor", taskOutcome = "abandoned"),
                entry(400, "task_end", taskId = "t4").copy(taskSummary = "Flash the NM board over USB", taskOutcome = "failure"),
            ),
            limit = 5,
        )
        assertEquals(listOf("Flash the NM board over USB", "Deployed the build to every device"), recent.map { it.text })
        assertEquals(listOf("FAILED", null), recent.map { it.mark })
    }

    @Test
    fun `the same finished work is listed once`() {
        val reply = entry(210, "chat_response", "Uploaded the build; only review submission is left.")
        val recent = paperRecent(listOf(reply, reply.copy(timestamp = 212)), limit = 5)
        assertEquals(1, recent.size)
    }

    @Test
    fun `headline skips bare headings and machine output`() {
        assertEquals("Two findings need a decision today", paperHeadline("# Summary", "Two findings need a decision today"))
        assertEquals("Short", paperHeadline("Short", null))
        assertTrue(paperHeadline("{\"suggestions\":[]}", null) == null)
    }
}
