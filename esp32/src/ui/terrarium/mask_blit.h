#pragma once

// RGB565 helpers and the coverage-mask blit of the terrarium canvas. Free of LVGL
// and board headers so the host tests run the code the firmware runs. constexpr
// lets those tests evaluate the blit at compile time, where forming a pointer
// outside the canvas is an error (sanitizers do not report it).

#include <cstdint>

// Arduino_GFX: canvas is RGB565, LVGL converts to SWAPPED during compositing
static constexpr uint16_t rgb565(uint8_t r, uint8_t g, uint8_t b) {
    return uint16_t(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3));
}

// Decode a pixel back to R/G/B
static constexpr void decodePixel(uint16_t px, uint8_t& r, uint8_t& g, uint8_t& b) {
    r = ((px >> 11) & 0x1F) << 3;
    g = ((px >> 5) & 0x3F) << 2;
    b = (px & 0x1F) << 3;
}

// Scales an 8-bit coverage mask into a destination box with bilinear sampling and
// blends it over the canvas. 16.16 fixed point, clipped once per call: creature
// silhouettes are the largest animated area, and per-pixel float math with bounds
// checks cost ~18 ms a frame on the P4 86. rowColor(py) gives each row's tint.
template <typename RowColor>
static constexpr void blitAlphaMask(uint16_t* canvas, int width, int height,
                                    const uint8_t* mask, int maskW, int maskH,
                                    int x0, int y0, int dstW, int dstH,
                                    uint8_t alpha, RowColor rowColor) {
    if (!mask || dstW <= 0 || dstH <= 0 || alpha == 0) return;
    const int32_t stepX = int32_t((int64_t(maskW) << 16) / dstW);
    const int32_t stepY = int32_t((int64_t(maskH) << 16) / dstH);
    // Destination pixel centres mapped back into mask space.
    const int32_t originX = stepX / 2 - 0x8000, originY = stepY / 2 - 0x8000;
    const int firstX = -x0 > 0 ? -x0 : 0, endX = width - x0 < dstW ? width - x0 : dstW;
    const int firstY = -y0 > 0 ? -y0 : 0, endY = height - y0 < dstH ? height - y0 : dstH;
    for (int py = firstY; py < endY; ++py) {
        const int32_t sy = originY + py * stepY;
        const int y1 = sy >> 16;
        const int wy = (sy >> 8) & 0xFF;
        const int ya = y1 < 0 ? 0 : (y1 >= maskH ? maskH - 1 : y1);
        const int yb = y1 + 1 < 0 ? 0 : (y1 + 1 >= maskH ? maskH - 1 : y1 + 1);
        const uint8_t* top = mask + ya * maskW;
        const uint8_t* bot = mask + yb * maskW;
        const uint32_t color24 = rowColor(py);
        const int fr = (color24 >> 16) & 0xFF, fg = (color24 >> 8) & 0xFF, fb = color24 & 0xFF;
        const uint16_t solid = rgb565(fr, fg, fb);
        // x0 may be negative, so the row pointer stays at the canvas row start.
        uint16_t* row = canvas + (y0 + py) * width;
        int32_t sx = originX + firstX * stepX;
        for (int px = firstX; px < endX; ++px, sx += stepX) {
            const int x1 = sx >> 16;
            const int wx = (sx >> 8) & 0xFF;
            const int xa = x1 < 0 ? 0 : (x1 >= maskW ? maskW - 1 : x1);
            const int xb = x1 + 1 < 0 ? 0 : (x1 + 1 >= maskW ? maskW - 1 : x1 + 1);
            const int a00 = top[xa], a10 = top[xb], a01 = bot[xa], a11 = bot[xb];
            if (!(a00 | a10 | a01 | a11)) continue;  // most of a silhouette's box is empty
            const int upper = (a00 << 8) + (a10 - a00) * wx;
            const int lower = (a01 << 8) + (a11 - a01) * wx;
            const int cov = ((upper << 8) + (lower - upper) * wy + 0x8000) >> 16;
            const int a = (cov * alpha) / 255;
            if (a == 0) continue;
            uint16_t& out = row[x0 + px];
            if (a >= 250) { out = solid; continue; }
            uint8_t r = 0, g = 0, bl = 0;
            decodePixel(out, r, g, bl);
            const int ia = 255 - a;
            out = rgb565((fr * a + r * ia) >> 8, (fg * a + g * ia) >> 8, (fb * a + bl * ia) >> 8);
        }
    }
}
