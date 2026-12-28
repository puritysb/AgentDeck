package dev.agentdeck.terrarium

import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class AquariumSkyTest {
    private fun sky(utc: String, southern: Boolean = false, offset: Int = 0) =
        AquariumSky(Instant.parse(utc).toEpochMilli(), SkyReading(southern), ZoneOffset.ofHours(offset))

    @Test fun december2026MoonPhasesAndHemispheres() {
        // US Naval Observatory primary phase times in UTC.
        val newMoon = sky("2026-12-09T00:52:00Z")
        val first = sky("2026-12-17T05:42:00Z")
        val full = sky("2026-12-24T01:28:00Z")
        val last = sky("2026-12-30T18:59:00Z").moon
        assertEquals(0.0, newMoon.moon.fraction, 0.01)
        assertEquals(0.5, first.moon.fraction, 0.01)
        assertEquals(1.0, full.moon.fraction, 0.01)
        assertEquals(0.5, last.fraction, 0.01)
        assertTrue(first.moon.right)
        assertFalse(last.right)

        val south = sky("2026-12-17T05:42:00Z", southern = true)
        assertEquals(first.moon.fraction, south.moon.fraction, 0.0)
        assertFalse(south.moon.right)
        TerrariumRules.SKY_SUN.forEachIndexed { i, mask ->
            val northRow = first.pixelRows[i]
            val southRow = south.pixelRows[i]
            assertEquals(mask.length - northRow.start - northRow.solid, southRow.start)
            assertEquals(mask.lastIndex - northRow.fringe, southRow.fringe)
            assertEquals(northRow.partial, southRow.partial, 0f)
            assertEquals(mask.count { it == '#' } / 2f, northRow.solid + northRow.partial, 0.02f)
        }
    }

    @Test fun arcFadesAtLocalTransitionsAndStaysContinuousAtMidnight() {
        val instant = "2026-12-17T05:42:00Z"
        val local = sky(instant, offset = 9)
        assertTrue(sky(instant).night)
        assertFalse(local.night)
        assertEquals(sky(instant).moon, local.moon)

        val sunrise = sky("2026-12-17T06:00:00Z")
        val sunset = sky("2026-12-17T19:00:00Z")
        assertFalse(sunrise.night)
        assertTrue(sunset.night)
        assertEquals(0f, sunrise.visibility, 0f)
        assertEquals(0f, sunset.visibility, 0f)
        assertTrue(sky("2026-12-17T18:30:00Z").orbit > sky("2026-12-17T17:59:00Z").orbit)
        val before = sky("2026-12-17T23:59:00Z")
        val after = sky("2026-12-18T00:00:00Z")
        assertEquals(before.orbit, after.orbit, 0.002f)
        assertEquals(1f, after.visibility, 0f)
    }

    @Test fun midnightAndOppositeSeasons() {
        val midnight = AquariumSky(0, SkyReading(), ZoneOffset.UTC)
        assertEquals("winter", midnight.season)
        assertEquals(0f, midnight.daylight)
        val noon = AquariumSky(43200000, SkyReading(southern = true), ZoneOffset.UTC)
        assertEquals("summer", noon.season)
        assertEquals(1f, noon.daylight)
        assertNull(noon.condition)
    }

    @Test fun rejectsExpiredFutureUnknownOrNonPortableReports() {
        val report = SkyReading(false, 75, 1, 1000, "met-no")
        assertEquals("snow", report.condition(1))
        assertNull(report.condition(0))
        assertNull(report.condition(1000))
        assertNull(report.copy(code = 101).condition(2))
        assertNull(report.copy(source = "apple-weather").condition(2))
        assertNull(report.copy(validUntil = Long.MAX_VALUE).condition(1 + TerrariumRules.SKY_MAX_AGE_MS))
    }

    @Test fun weatherIsLimitedToCredentialFreeUsb() {
        val request = SkyWeather.request("ws://127.0.0.1:9120", "unit")
        assertEquals("http://127.0.0.1:9120/dashboard/atmosphere", request.url.toString())
        assertNull(request.header("Authorization"))
        for (endpoint in listOf("wss://example.org:9120/ws?token=demo", "ws://example.org:9120",
            "ws://127.0.0.1:9120?token=demo", "ws://localhost.example.org:9120")) {
            assertThrows(IllegalArgumentException::class.java) { SkyWeather.request(endpoint, "unit") }
        }
    }
}
