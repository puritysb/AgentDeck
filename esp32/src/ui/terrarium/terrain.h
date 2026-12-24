#pragma once

#include <cstdint>

namespace Terrain {

void init();

/** Only the opaque gradient may be cached before light rays. */
void renderSand(uint16_t* buf, int w, int h);

/** Blend rocks and ripples into the active canvas, after the light rays. */
void renderDetails(int w, int h);

/** Render sand layer, rocks, and pebbles. */
void render(uint16_t* buf, int w, int h);

}  // namespace Terrain
