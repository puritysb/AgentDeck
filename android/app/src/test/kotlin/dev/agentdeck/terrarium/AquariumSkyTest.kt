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

    @Test fun keepsCredentialsOffTheWeatherUrl() {
        val request = SkyWeather.request("wss://example.org:9120/ws?token=demo&x=1", "unit")
        assertEquals("https://example.org:9120/dashboard/atmosphere", request.url.toString())
        assertEquals("Bearer demo", request.header("Authorization"))
    }
}
