package dev.agentdeck.terrarium

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AquariumScaleTest {
    @Test fun openClawUsesSpaceButYieldsToOtherResidents() {
        val single = openClawScale(1, 1.6f)
        assertEquals(.95f, single, .001f)
        assertEquals(single, openClawScale(2, 1.6f), .001f)
        assertTrue(openClawScale(2, .45f) < single)
        for (aspect in listOf(.35f, .6f, 1f, 2.2f)) {
            val sizes = (1..24).map { openClawScale(it, aspect) }
            assertTrue(sizes.all { it > 0f && it <= single })
            assertTrue(sizes.zipWithNext().all { (a, b) -> b <= a })
        }
    }
}
