package dev.agentdeck.net

import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeckAssistantTest {
    @Test fun `simultaneous replies keep separate positions in the aquarium and on paper`() {
        val g = DeckAssistant("000000000000e166", "working", taskProvider = "gemini")
        val d = DeckAssistant("0000000000005496", "watching", taskProvider = "claude-duet")
        val first = DeckAssistant.dashboardTasks(listOf(g, d))
        val next = DeckAssistant.dashboardTasks(listOf(d.copy(phase = "working"), g.copy(phase = "ended")))
        assertEquals(listOf("Claude Duet", "Gemini"), first.map { it.name })
        assertEquals(first.map { it.id }, next.map { it.id })
        assertEquals(listOf("Working", "Turn ended"), next.map { it.label })
        val second = g.copy(id = "0000000000000001")
        assertEquals(listOf(second, g), DeckAssistant.dashboardTasks(listOf(g, second)))
        val hook = DeckAssistant("000000000000cafe", "input_requested", taskProvider = "copilot-cli")
        assertEquals(listOf(d, hook, g), DeckAssistant.dashboardTasks(listOf(g, hook, d)))
    }

    private fun snapshot(extra: String = "") = parseBridgeMessage(
        """{"type":"sessions_list","sessions":[{"id":"real","port":9121}]$extra}"""
    ) as BridgeEvent.SessionsList

    @Test fun `only named desktop receipts survive and they never become sessions`() {
        val result = snapshot(""","assistants":[{"id":"pickle","phase":"blocked"},
            {"id":"muse","phase":"waiting","task":"not display text"}]""")
        assertEquals(listOf("real"), result.sessions.map { it.id })
        assertEquals(listOf("Muse", "Pickle"), result.assistants.map { it.name })
        assertEquals(listOf("Awaiting reply", "Blocked"), result.assistants.map { it.label })
        assertTrue(snapshot().assistants.isEmpty())
        assertTrue(snapshot(""","assistants":null""").assistants.isEmpty())
        assertTrue(snapshot(""","assistants":{}""").assistants.isEmpty())
        assertTrue(snapshot(""","assistants":[{"id":"other","phase":"ready"},{"id":"muse","phase":"bad"}]""").assistants.isEmpty())
        val row = """{"id":"muse","phase":"waiting"}"""
        assertEquals(1, snapshot(""","assistants":[$row,$row]""").assistants.size)
        assertTrue(snapshot(""","assistants":[$row,$row,$row]""").assistants.isEmpty())
    }

    @Test fun `task handles are distinct and never displace a legacy assistant or real session`() {
        val tab = """{"id":"0011223344556677","provider":"gemini","state":"watching","revision":11,"canFocus":true,"portrait":"https://bad"}"""
        val second = tab.replace("6677", "6678")
        val hook = """{"id":"0123456789abcdef","provider":"copilot-cli","state":"ended","revision":10,"canFocus":false}"""
        fun read(items: String, version: String = "1") = snapshot(
            ""","assistants":[{"id":"muse","phase":"ready"},{"id":"pickle","phase":"answered"}],"externalTasks":{"version":$version,"items":[$items]}"""
        )
        val result = read("$tab,$second,$hook")
        assertEquals(1, result.sessions.size)
        assertEquals(2, result.assistants.size)
        val rows = result.externalTasks
        assertEquals(listOf("Gemini", "Gemini", "Copilot CLI"), rows.map { it.name })
        assertEquals(listOf("6677", "6678", null), rows.map { it.taskTag(rows) })
        assertEquals("Tab linked", rows.first().status(rows.take(1)))
        val collision = listOf(rows.first().copy(id = "eeee000000006677"), rows.first())
        assertEquals(listOf("6677-2", "6677-1"), collision.map { it.taskTag(collision) })
        assertEquals(listOf("Tab linked", "Tab linked", "Turn ended"), result.externalTasks.map { it.label })
        assertEquals(1024, DeckAssistant.decodePortrait(result.externalTasks.first().portrait)?.size)
        val bad = tab.replace("true", "\"true\"")
        assertEquals(listOf("Gemini"), read("null,$tab,$bad").externalTasks.map { it.name })
        assertTrue(read(List(8) { "null" }.joinToString(",") + ",$tab").externalTasks.isEmpty())
        assertTrue(read("$tab,$tab").externalTasks.isEmpty())
        assertTrue(read(tab, "2").externalTasks.isEmpty())
        assertTrue(read(tab, "\"1\"").externalTasks.isEmpty())
        assertEquals("Input request", read(hook.replace("ended","input_requested")).externalTasks.single().label)
        assertTrue(read(tab.replace("watching","input_requested")).externalTasks.isEmpty())
        assertTrue(read(hook.replace("false","true")).externalTasks.isEmpty())
        assertTrue(read(tab.replace("gemini","future")).externalTasks.isEmpty())
        assertTrue(read(tab.replace("watching","working-now")).externalTasks.isEmpty())
        assertTrue(read(List(9) { tab }.joinToString(",")).externalTasks.isEmpty())
        assertTrue(snapshot().externalTasks.isEmpty())
    }

    @Test fun `the dashboard prefers 2x and paper keeps the legacy glyph`() {
        val bytes = ByteArray(4096) { (it + 1).toByte() }
        val small = bytes.copyOf(1024)
        val glyph = Base64.getEncoder().encodeToString(small)
        val encoded = Base64.getEncoder().encodeToString(bytes)
        fun load(detail: String) = snapshot(
            ""","assistants":[{"id":"muse","phase":"waiting","portrait":"$glyph","portrait2x":"$detail"}]"""
        ).assistants.single()
        val app = load(encoded)
        assertArrayEquals(bytes, app.displayPixels(monochrome = false))
        assertArrayEquals(small, app.displayPixels(monochrome = true))
        for (bad in listOf("", glyph, "https://invalid", encoded.dropLast(3) + "B==", encoded + encoded)) {
            assertNull(load(bad).portrait2x)
            assertArrayEquals(small, load(bad).displayPixels(monochrome = false))
        }
        assertArrayEquals(small, load(Base64.getEncoder().encodeToString(ByteArray(4096))).displayPixels(false))
    }

    @Test fun `malformed art drops only the picture and canonical straight RGBA round trips`() {
        val bytes = ByteArray(16 * 16 * 4) { it.toByte() }
        val encoded = Base64.getEncoder().encodeToString(bytes)
        fun assistant(portrait: String) = snapshot(
            ""","assistants":[null,{"id":"pickle","phase":"answered","portrait":"$portrait"}]"""
        ).assistants.single()
        assertArrayEquals(bytes, DeckAssistant.decodePortrait(assistant(encoded).portrait))
        val nonCanonical = encoded.dropLast(3) + "x=="
        for (bad in listOf(nonCanonical, "file:///picture", "?".repeat(encoded.length), encoded + encoded)) {
            assertNull(assistant(bad).portrait)
        }
    }
}
