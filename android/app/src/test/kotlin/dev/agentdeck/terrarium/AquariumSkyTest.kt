package dev.agentdeck.terrarium

import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class AquariumSkyTest {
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
