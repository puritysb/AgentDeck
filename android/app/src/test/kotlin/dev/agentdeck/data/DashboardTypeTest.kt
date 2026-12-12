package dev.agentdeck.data

import org.junit.Assert.*
import org.junit.Test

class DashboardTypeTest {
    @Test fun onlyCapableColorDisplaysStartInLiving() {
        fun initial(ink: Boolean = false, low: Boolean = false, pixels: Int = 1080,
                    ram: Long = 5L shl 30, gl: Int = 0x30001) =
            DashboardType.initial(ink, low, pixels, ram, gl)
        assertEquals(DashboardType.Aquarium3D, initial())
        assertEquals(DashboardType.Default, initial(ink = true))
        assertEquals(DashboardType.Default, initial(low = true))
        assertEquals(DashboardType.Default, initial(pixels = 1079))
        assertEquals(DashboardType.Default, initial(ram = 4L shl 30))
        assertEquals(DashboardType.Default, initial(gl = 0))
    }

    @Test fun oldAndFutureSettingsKeepTheExistingDashboard() {
        assertEquals(DashboardType.Default, DashboardType.fromStored(null))
        assertEquals(DashboardType.Default, DashboardType.fromStored("future-type"))
        for (type in DashboardType.entries) assertEquals(type, DashboardType.fromStored(type.storageId))
    }

    @Test fun readerNeverSelectsAnUnsupportedNativeRenderer() {
        for (type in DashboardType.entries) {
            assertEquals(DashboardType.Default, DashboardType.resolve(type, isEink = true))
            assertEquals(type, DashboardType.resolve(type, isEink = false))
        }
        assertFalse(DashboardType.available(true).contains(DashboardType.Aquarium3D))
    }
}
