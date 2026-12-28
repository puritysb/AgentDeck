package dev.agentdeck.terrarium

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import dev.agentdeck.net.DotAppearance
import dev.agentdeck.net.DotSurfaceRules

/** Same bounded portrait in both habitats. Compact snapshots may omit the PNG. */
internal fun DotAppearance.decodePortrait(): Bitmap? {
    if (!validGlyph()) return null
    val image = png
    if (image != null && image.length <= ((DotSurfaceRules.portraitBytes + 2) / 3) * 4) {
        val full = runCatching {
            val data = Base64.decode(image, Base64.DEFAULT)
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(data, 0, data.size, opts)
            require(opts.outMimeType == "image/png")
            require(opts.outWidth in 1..DotSurfaceRules.portraitSize && opts.outHeight in 1..DotSurfaceRules.portraitSize)
            BitmapFactory.decodeByteArray(data, 0, data.size)
        }.getOrNull()
        if (full != null) return full
    }
    return runCatching { rgbaPortrait(Base64.decode(rgba, Base64.DEFAULT)) }.getOrNull()
}

/** Local straight-alpha RGBA. Dashboard receipts may also have a 2x version. */
internal fun rgbaPortrait(bytes: ByteArray, side: Int = DotSurfaceRules.glyphSize): Bitmap? {
    if ((side != 16 && side != 32) || bytes.size != side * side * 4) return null
    fun component(i: Int) = bytes[i].toInt() and 255
    val colors = IntArray(side * side) { i ->
        val j = i * 4
        android.graphics.Color.argb(component(j + 3), component(j), component(j + 1), component(j + 2))
    }
    return Bitmap.createBitmap(colors, side, side, Bitmap.Config.ARGB_8888)
}

private val defaultDotPortrait: Bitmap by lazy {
    val bytes = Base64.decode(DotSurfaceRules.defaultPngBase64, Base64.DEFAULT)
    requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size))
}

/** Use the account portrait when available, including on compact transports. */
internal fun DotAppearance?.displayPortrait(): Bitmap = this?.decodePortrait() ?: defaultDotPortrait

/** One common high-contrast silhouette for the paper panel and aquarium. */
internal fun DotAppearance?.paperPortrait(ink: Int, paper: Int): Bitmap {
    val glyph = this?.takeIf { it.validGlyph() }?.rgba ?: DotSurfaceRules.defaultRgbaBase64
    return paperGlyph(Base64.decode(glyph, Base64.DEFAULT), ink, paper)
}

/** Keep the silhouette at 1 bit. A coloured local character needs the
 * luminance cutoff low enough to separate the eyes from a saturated body. */
internal fun paperGlyph(bytes: ByteArray, ink: Int, paper: Int, localCharacter: Boolean = false): Bitmap {
    val side = DotSurfaceRules.glyphSize
    require(bytes.size == side * side * 4)
    fun unsigned(index: Int) = bytes[index].toInt() and 255
    fun solid(i: Int) = unsigned(i * 4 + 3) >= 128
    val colors = IntArray(side * side) { i ->
        if (!solid(i)) return@IntArray 0
        val edge = i < side || i >= side * (side - 1) || i % side == 0 || i % side == side - 1 ||
            !solid(i - 1) || !solid(i + 1) || !solid(i - side) || !solid(i + side)
        val offset = i * 4
        val r = unsigned(offset)
        val g = unsigned(offset + 1)
        val b = unsigned(offset + 2)
        val dark = if (localCharacter) 3 * r + 6 * g + b < 580 else r + g + b < 384
        if (edge || dark) ink else paper
    }
    return Bitmap.createBitmap(colors, side, side, Bitmap.Config.ARGB_8888)
}
