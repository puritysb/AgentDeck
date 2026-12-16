#pragma once

#include <climits>
#include <cstdint>

namespace Water {

void init();

/** Fill entire buffer with 3-color vertical water gradient. */
void renderBackground(uint16_t* buf, int w, int h);

/** Draw light rays from surface (after background, before terrain). Only rows in
 *  [y0, y1) are touched, so disjoint bands can be painted by both cores. */
void renderLightRays(uint16_t* buf, int w, int h, float time, int y0 = 0, int y1 = INT_MAX);

/** Draw caustic light patterns on sand (after terrain). */
void renderCaustics(uint16_t* buf, int w, int h, float time, int y0 = 0, int y1 = INT_MAX);

/** Draw floating plankton/dust particles. */
void renderParticles(uint16_t* buf, int w, int h, float time);

/** Draw animated water surface waves + sparkles. */
void renderSurface(uint16_t* buf, int w, int h, float time);

}  // namespace Water
