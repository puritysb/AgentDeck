package dev.agentdeck.terrarium

import android.graphics.Bitmap
import android.graphics.Color
import android.util.Base64
import dev.agentdeck.net.DotAppearance
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class DotPortraitTest {
    @Test fun dashboardKeepsStraightAlphaAndChecksTheRequestedSize() {
        val bytes = ByteArray(4096)
        bytes[1] = 255.toByte()
        bytes[3] = 128.toByte()
        val decoded = requireNotNull(rgbaPortrait(bytes, side = 32))
        assertEquals(32, decoded.width)
        assertEquals(Color.argb(128, 0, 255, 0), decoded.getPixel(0, 0))
        assertNull(rgbaPortrait(bytes))
        assertNull(rgbaPortrait(bytes.copyOf(1024), side = 32))
        assertNull(rgbaPortrait(bytes.copyOf(256), side = 8))
    }

    @Test fun localCharacterRetainsDarkEyesAndLightBodyOnMonochromePaper() {
        val pixels = ByteArray(1024) {
            when (it % 4) {
                1 -> 175.toByte()
                3 -> 255.toByte()
                else -> 0
            }
        }
        pixels[(16 * 7 + 6) * 4 + 1] = 0
        pixels[3] = 0
        val glyph = paperGlyph(pixels, Color.BLACK, Color.WHITE, localCharacter = true)
        assertEquals(Color.TRANSPARENT, glyph.getPixel(0, 0))
        assertEquals(Color.BLACK, glyph.getPixel(0, 1))
        assertEquals(Color.BLACK, glyph.getPixel(6, 7))
        assertEquals(Color.WHITE, glyph.getPixel(8, 7))
    }

    private val compact = DotAppearance(version = 1, id = "a".repeat(64),
        rgba = Base64.encodeToString(ByteArray(1024) { if (it % 4 == 1 || it % 4 == 3) -1 else 0 }, Base64.NO_WRAP))

    @Test fun habitatAndPaperPreferPersonalArtworkAndFallBackToBlossie() {
        val fallback = null.displayPortrait()
        assertEquals(64, fallback.width)
        assertEquals(0, Color.alpha(fallback.getPixel(0, 0)))
        assertEquals(fallback, compact.copy(rgba = "bad").displayPortrait())
        assertEquals(Color.GREEN, compact.displayPortrait().getPixel(0, 0))
        val personal = compact.paperPortrait(Color.BLACK, Color.WHITE)
        val paper = null.paperPortrait(Color.BLACK, Color.WHITE)
        assertEquals(Color.BLACK, personal.getPixel(0, 0))
        assertEquals(Color.TRANSPARENT, paper.getPixel(0, 0))
        assertEquals(Color.WHITE, paper.getPixel(8, 8))
        assertEquals(Color.BLACK, paper.getPixel(6, 7))
    }

    @Test fun fullPortraitSupersedesCompactWithSameIdentity() {
        val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
        val bytes = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)
        val full = compact.copy(png = Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
        assertEquals(Color.GREEN, compact.decodePortrait()!!.getPixel(0, 0))
        assertEquals(32, full.decodePortrait()!!.width)
        assertEquals(16, compact.copy(png = "bad").decodePortrait()!!.width)
        assertNull(compact.copy(rgba = "bad").decodePortrait())
    }
}
