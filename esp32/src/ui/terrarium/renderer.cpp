#include "../../util/background_work.generated.h"
#include "renderer.h"
#include "../widgets/hud_bar.h"
#include "draw.h"
#include "creature_glyphs_generated.h"
#include "water.h"
#include "terrain.h"
#include "kelp.h"
#include "octopus.h"
#include "cloud.h"
#include "opencode.h"
#include "antigravity.h"
#include "kiro.h"
#include "hermes.h"
#include "crayfish.h"
#include "tetra.h"
#include "particles.h"
#include "bubbles.h"
#include "../../state/agent_state.h"
#include "../../util/memory.h"
#include "../companion/ci_companion.h"
#include "../companion/dot_companion.h"

#include "../theme.h"
#include "config.h"

#include <lvgl.h>
#include <Arduino.h>
#include <cmath>
#include <algorithm>
using std::min;
using std::max;

static lv_obj_t* canvas = nullptr;
// Two reusable allocations total ~2.5 KiB. TTGO static DRAM has no room
// for these buffers; allocate once at cold init, retain for the renderer lifetime.
struct DotRenderCache {
    DotSurfaceState state;
    lv_obj_t* label = nullptr;
    char text[DotSurfaceRules::relationBytes + 40] = {};
    float opening=0,emergence=0,x=DotHabitatRules::homeX,y=DotHabitatRules::homeY;
};
static std::unique_ptr<DotRenderCache> dotCache;
#define dotFrame (dotCache->state)
#define dotLabel (dotCache->label)
#define dotText (dotCache->text)
static lv_draw_buf_t draw_buf;
static uint16_t* canvas_buf = nullptr;
// Boards with PSRAM to spare and a canvas large enough that repainting the static
// layers dominates the frame (P4 86: 94 of 290 ms) keep them pre-rendered.
#if defined(BOARD_IPS10) || defined(BOARD_WAVESHARE_P4_86)
#define TERRARIUM_BASE_CACHE 1
#endif

#if defined(TERRARIUM_BASE_CACHE)
// Cached static base = water-gradient background + sand/rocks terrain. These two passes are
// static (no animation) yet the most expensive per frame (~456K px combined). Render once →
// memcpy every frame instead of recomputing. See render() for the reorder rationale.
static uint16_t* baseCache = nullptr;
static bool baseCacheDirty = true;
#endif
static float totalTime = 0;

static HabitatSpacing::Rect occupied[15]; // 240 B reused across frames; no heap churn
static_assert(sizeof(occupied)<=256,"Habitat occupancy stays inside a bounded static budget");
static size_t occupiedCount=0,shellObstacle=size_t(-1);
static bool denseHabitat=false;
static float placementDt=0;
static float homeX=TerrariumRules::HermesHomeCanvasX,homeY=Layout::SharedShellY;
static Terrarium::LayoutDiagnostics layoutStats{};

enum class CiOwner : uint8_t { none, octopus, cloud, opencode, antigravity, kiro, hermes, openclaw };
struct CiCueSnapshot { uint32_t key; CiOwner owner; uint8_t index; uint8_t phase; int16_t background; };
constexpr size_t CI_CUE_SLOTS = sizeof(g_state.sessions) / sizeof(g_state.sessions[0]);
// Renderer-lifetime cache: <=240 B in static storage, zero heap/render allocations.
// The roster already bounds ownership to ten entries; no prompt/session text is retained.
static CiCompanion::Memo ciMemos[CI_CUE_SLOTS];
static_assert(sizeof(ciMemos) <= 256, "CI helper memo budget must remain bounded");
static_assert(sizeof(CiCueSnapshot) * CI_CUE_SLOTS <= 128, "CI frame snapshot belongs on the stack");

// Sin lookup table for fast sin/cos, computed at compile time so it lives in
// flash (.rodata). A table filled on first use sat in static DRAM, and the
// classic-ESP32 TTGO has no 1 KB of that to spare: master stopped linking
// there by 8 bytes once two firmware changes that each fit were merged.
namespace {
struct SinTable { float v[SIN_TABLE_SIZE]; };

// Taylor series for |x| <= pi; the first omitted term is below 2e-13, far
// under a float's resolution.
constexpr double taylorSin(double x) {
    double term = x;
    double sum = x;
    for (int n = 1; n <= 12; n++) {
        term *= -x * x / ((2.0 * n) * (2.0 * n + 1.0));
        sum += term;
    }
    return sum;
}

constexpr SinTable makeSinTable() {
    SinTable t{};
    for (int i = 0; i < SIN_TABLE_SIZE; i++) {
        // The upper half of the turn is folded to negative angles.
        int k = i < SIN_TABLE_SIZE / 2 ? i : i - SIN_TABLE_SIZE;
        t.v[i] = (float)taylorSin(k * (2.0 * M_PI / SIN_TABLE_SIZE));
    }
    return t;
}

constexpr SinTable sinTable = makeSinTable();
static_assert(sinTable.v[SIN_TABLE_SIZE / 4] > 0.9999999f && sinTable.v[SIN_TABLE_SIZE / 4] <= 1.0f,
              "the compile-time sine table must peak at a quarter turn");
}  // namespace

// Float only: M_PI is a double, and the FPUs here are single precision, so a single
// stray M_PI turns every call into software arithmetic (measured on the P4: the
// caustics pass spent ~2000 cycles per sample).
float fastSin(float rad) {
    float turns = rad * 0.15915494309f;  // 1 / (2 pi)
    turns -= floorf(turns);
    int idx = (int)(turns * SIN_TABLE_SIZE) % SIN_TABLE_SIZE;
    return sinTable.v[idx];
}

float fastCos(float rad) {
    return fastSin(rad + 1.57079632679f);
}

// RGB565 byte-swap for SWAPPED format (big-endian)
static inline uint16_t swap16(uint16_t v) {
    return (v >> 8) | (v << 8);
}

static inline uint16_t rgb565(uint8_t r, uint8_t g, uint8_t b) {
    uint16_t c = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    // Arduino_GFX: canvas is RGB565, LVGL converts to SWAPPED during compositing
    return c;
}

static bool isCodexAgentType(const char* agentType) {
    return agentType &&
           (strcmp(agentType, "codex-cli") == 0 ||
            strcmp(agentType, "codex-app") == 0);
}

// Decode a pixel back to R/G/B (handles swap)
static inline void decodePixel(uint16_t px, uint8_t& r, uint8_t& g, uint8_t& b) {
    r = ((px >> 11) & 0x1F) << 3;
    g = ((px >> 5) & 0x3F) << 2;
    b = (px & 0x1F) << 3;
}

#if defined(BOARD_TTGO)
static constexpr int TTGO_PANEL_SHORT_EDGE = 135;  // true panel short edge (canvas HEIGHT in landscape)
// LVGL requires the canvas draw-buf stride to be 32-byte aligned (LV_DRAW_BUF_STRIDE_ALIGN).
// The stride is canvasW*2, so the canvas WIDTH must be a multiple of 16 px. In landscape the
// width is the 160 px long edge (320 B, already aligned), but in portrait the width is the
// 135 px short edge → 270 B, which is NOT aligned. An unaligned canvas stride renders as a
// solid black band on LVGL's blit path (the exact "portrait black, landscape fine" symptom).
// Pad the portrait canvas width up to 144 (next multiple of 16 → 288 B stride); the extra
// 9 px sit off the right screen edge and are clipped. Whether LVGL honors our explicit stride
// or recomputes the aligned one, both now equal 288, so there is no pitch mismatch.
static constexpr int TTGO_PANEL_SHORT_EDGE_W = 144;  // portrait canvas WIDTH, padded for aligned stride
static constexpr int TTGO_TERRARIUM_LONG_EDGE = 160;
static uint16_t ttgo_canvas_buf[TTGO_PANEL_SHORT_EDGE_W * TTGO_TERRARIUM_LONG_EDGE];  // 144*160, fits both orientations
#define canvasW ((g_screenW > g_screenH) ? TTGO_TERRARIUM_LONG_EDGE : TTGO_PANEL_SHORT_EDGE_W)
#define canvasH ((g_screenW > g_screenH) ? TTGO_PANEL_SHORT_EDGE : TTGO_TERRARIUM_LONG_EDGE)
#elif defined(BOARD_ESP32_C6_147)
// Full-screen static canvas. Portrait (172×320) and landscape (320×172) have identical
// pixel counts, so one fixed buffer serves both orientations; canvasW/H follow g_screen
// so the terrarium fills the whole screen after an orientation toggle.
static uint16_t c6_canvas_buf[SCREEN_W * SCREEN_H];
#define canvasW g_screenW
#define canvasH g_screenH
#elif defined(BOARD_IPS10)
// Tablet layout: terrarium occupies the LEFT region; the HUD sidebar (logo/sessions/
// usage/timeline) overlays the right. Shrinking the canvas width keeps creatures —
// positioned by fraction of canvas width — clear of the sidebar automatically.
static constexpr int IPS10_TERRARIUM_W = 408;  // 800 − ~372px treemap sidebar − margins
#define canvasW IPS10_TERRARIUM_W
#define canvasH g_screenH
#else
#define canvasW g_screenW
#define canvasH g_screenH
#endif

// Inline pixel setter for direct buffer manipulation
static void drawCiCompanion(float x, float y, const CiCueSnapshot& cue, float now, bool paint = true) {
    if (paint && cue.background > 0) {
        const int side = min(int(canvasW), int(canvasH));
        const float r = max(8.0f, side * .065f);
        const int dots = min(int(cue.background), BackgroundWork::MaxDots);
        for (int i=0; i<dots; ++i) {
            const float a = now * 1000.0f / BackgroundWork::OrbitMs * 2.0f * M_PI + i * 2.0f * M_PI / dots;
            Draw::circle(int(x*canvasW + fastCos(a)*r), int(y*canvasH + fastSin(a)*r*.4f),
                max(1, side/100), ProductPalette::UiCyan, 255);
        }
    }
    if (!cue.phase) return;
    CiCompanion::Memo* memo = nullptr;
    for (auto& candidate : ciMemos) if (candidate.occupied && candidate.key == cue.key) { memo = &candidate; break; }
    if (!memo) for (auto& candidate : ciMemos) if (!candidate.occupied) { memo = &candidate; break; }
    if (!memo || !CiCompanion::visible(*memo, cue.key, cue.phase, now) || !paint) return;
    const int minSide = min(int(canvasW), int(canvasH));
    const int side = max(int(sizeof(CiWaitVisual::GITHUB)), int(minSide * TerrariumRules::CiCompanionSizeFrac));
    // Creature footprints use the existing layout radii. A helper clears the
    // owner rather than covering its face; it never adds a controllable resident.
    const float bodyRadius = cue.owner == CiOwner::octopus ? Layout::OctBodyRadiusFrac
        : cue.owner == CiOwner::cloud ? Layout::CloudRadiusFrac
        : cue.owner == CiOwner::opencode ? Layout::OpenCodeRadiusFrac
        : cue.owner == CiOwner::antigravity ? Layout::AntigravityRadiusFrac
        : cue.owner == CiOwner::kiro ? Layout::KiroRadiusFrac
        : cue.owner == CiOwner::hermes ? Layout::HermesRadiusFrac : Layout::CfWidthFrac / 2;
    const float clearance = sqrtf(2.0f) * (canvasW * bodyRadius + side / 2.0f + 1);
    const float rx = max(minSide * TerrariumRules::CiCompanionOrbitRadiusX, clearance);
    const float ry = max(minSide * TerrariumRules::CiCompanionOrbitRadiusY, clearance);
    const int inset = int(minSide * TerrariumRules::CiCompanionEdgeInset);
    const int left = max(inset, min(canvasW - inset - side, int(x * canvasW + fastCos(memo->angle) * rx - side / 2)));
    const int top = max(inset, min(canvasH - inset - side, int(y * canvasH + fastSin(memo->angle) * ry - side / 2)));
    Draw::alphaMask(CiWaitVisual::GITHUB_ALPHA, CiWaitVisual::GITHUB_ALPHA_SIZE, CiWaitVisual::GITHUB_ALPHA_SIZE,
                    left, top, side, side, CiWaitVisual::HELPER_COLOR, 255);
    const uint32_t phaseColor = cue.phase == CiWaitVisual::FAILED ? ProductPalette::UiError
        : cue.phase == CiWaitVisual::PASSED ? ProductPalette::UiOk
        : cue.phase == CiWaitVisual::UNKNOWN ? ProductPalette::UiIdle : ProductPalette::UiCyan;
    Draw::circle(left + side, top + side, max(1, side / int(sizeof(CiWaitVisual::GITHUB))), phaseColor, 255);
}

static inline void setPixel(int x, int y, uint16_t color) {
    if (x >= 0 && x < canvasW && y >= 0 && y < canvasH) {
        canvas_buf[y * canvasW + x] = color;
    }
}

static inline void setPixelAlpha(int x, int y, uint32_t color24, uint8_t alpha) {
    if (x < 0 || x >= canvasW || y < 0 || y >= canvasH || alpha == 0) return;
    uint16_t* px = &canvas_buf[y * canvasW + x];
    if (alpha >= 250) {
        *px = rgb565((color24 >> 16) & 0xFF, (color24 >> 8) & 0xFF, color24 & 0xFF);
        return;
    }
    // Alpha blend with existing pixel
    uint8_t bgr, bgg, bgb;
    decodePixel(*px, bgr, bgg, bgb);

    uint8_t fgr = (color24 >> 16) & 0xFF;
    uint8_t fgg = (color24 >> 8) & 0xFF;
    uint8_t fgb = color24 & 0xFF;

    uint8_t a = alpha;
    uint8_t ia = 255 - a;
    *px = rgb565((fgr * a + bgr * ia) >> 8, (fgg * a + bgg * ia) >> 8, (fgb * a + bgb * ia) >> 8);
}

#if defined(BOARD_WAVESHARE_P4_86)
// The backdrop (cached gradients and rays) is stateless and writes only its own
// rows, so a helper on the other HP core paints every second 16-row band. Bands
// rather than halves: rays are not spread evenly over the height.
namespace Backdrop {
constexpr int BandRows = 16;
static SemaphoreHandle_t start = nullptr, done = nullptr;
static bool parallel = false;

static void paint(int first) {
    for (int y = first * BandRows; y < canvasH; y += 2 * BandRows) {
        const int end = min(y + BandRows, int(canvasH));
        memcpy(canvas_buf + y * canvasW, baseCache + y * canvasW, size_t(end - y) * canvasW * sizeof(uint16_t));
        Water::renderLightRays(canvas_buf, canvasW, canvasH, totalTime, y, end);
    }
}

static void helper(void*) {
    for (;;) {
        xSemaphoreTake(start, portMAX_DELAY);
        paint(1);
        xSemaphoreGive(done);
    }
}

static void render() {
    static bool tried = false;
    if (!tried) {
        tried = true;
        start = xSemaphoreCreateBinary();
        done = xSemaphoreCreateBinary();
        parallel = start && done && xTaskCreatePinnedToCore(helper, "backdrop", 4096, nullptr,
            uxTaskPriorityGet(nullptr), nullptr, 1 - xPortGetCoreID()) == pdPASS;
        if (!parallel) Serial.println("[Terrarium] backdrop helper unavailable; painting on one core");
    }
    if (parallel) xSemaphoreGive(start);
    paint(0);
    if (parallel) xSemaphoreTake(done, portMAX_DELAY);
    else paint(1);
}
}  // namespace Backdrop
#endif

// Draw filled rectangle
static void fillRect(int x, int y, int w, int h, uint16_t color) {
    for (int j = y; j < y + h; j++) {
        for (int i = x; i < x + w; i++) {
            setPixel(i, j, color);
        }
    }
}

// Draw filled circle
static void fillCircle(int cx, int cy, int r, uint32_t color24, uint8_t alpha) {
    if (r < 0) return;
    const int r2 = r * r;
    for (int dy = -r; dy <= r; dy++) {
        const int half = int(sqrtf(float(r2 - dy * dy)));
        for (int dx = -half; dx <= half; dx++) {
            setPixelAlpha(cx + dx, cy + dy, color24, alpha);
        }
    }
}

// Scales an 8-bit coverage mask into a destination box with bilinear sampling and
// blends it over the canvas. 16.16 fixed point, clipped once per call: creature
// silhouettes are the largest animated area, and per-pixel float math with bounds
// checks cost ~18 ms a frame on the P4 86. rowColor(py) gives each row's tint.
template <typename RowColor>
static inline void blitAlphaMask(const uint8_t* mask, int maskW, int maskH,
                                 int x0, int y0, int dstW, int dstH,
                                 uint8_t alpha, RowColor rowColor) {
    if (!mask || dstW <= 0 || dstH <= 0 || alpha == 0) return;
    const int32_t stepX = int32_t((int64_t(maskW) << 16) / dstW);
    const int32_t stepY = int32_t((int64_t(maskH) << 16) / dstH);
    // Destination pixel centres mapped back into mask space.
    const int32_t originX = stepX / 2 - 0x8000, originY = stepY / 2 - 0x8000;
    const int firstX = max(0, -x0), endX = min(dstW, int(canvasW) - x0);
    const int firstY = max(0, -y0), endY = min(dstH, int(canvasH) - y0);
    for (int py = firstY; py < endY; ++py) {
        const int32_t sy = originY + py * stepY;
        const int y1 = sy >> 16;
        const int wy = (sy >> 8) & 0xFF;
        const uint8_t* top = mask + constrain(y1, 0, maskH - 1) * maskW;
        const uint8_t* bot = mask + constrain(y1 + 1, 0, maskH - 1) * maskW;
        const uint32_t color24 = rowColor(py);
        const int fr = (color24 >> 16) & 0xFF, fg = (color24 >> 8) & 0xFF, fb = color24 & 0xFF;
        const uint16_t solid = rgb565(fr, fg, fb);
        uint16_t* row = canvas_buf + (y0 + py) * canvasW + x0;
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
            if (a >= 250) { row[px] = solid; continue; }
            uint8_t r, g, bl;
            decodePixel(row[px], r, g, bl);
            const int ia = 255 - a;
            row[px] = rgb565((fr * a + r * ia) >> 8, (fg * a + g * ia) >> 8, (fb * a + bl * ia) >> 8);
        }
    }
}

// Tints a coverage mask (e.g. a rasterized creature silhouette) with color24,
// modulated by a global alpha.
static void fillAlphaMask(const uint8_t* mask, int maskW, int maskH,
                          int x0, int y0, int dstW, int dstH,
                          uint32_t color24, uint8_t alpha) {
    blitAlphaMask(mask, maskW, maskH, x0, y0, dstW, dstH, alpha,
                  [color24](int) { return color24; });
}

// Alpha-mask draw with a vertical color gradient (top → bottom), e.g. the crayfish
// shell shading.
static void fillAlphaMaskGradient(const uint8_t* mask, int maskW, int maskH,
                                  int x0, int y0, int dstW, int dstH,
                                  uint32_t colorTop, uint32_t colorBottom, uint8_t alpha) {
    blitAlphaMask(mask, maskW, maskH, x0, y0, dstW, dstH, alpha,
                  [=](int py) { return lerpColor(colorTop, colorBottom, (py + 0.5f) / dstH); });
}

// Draw line (Bresenham)
static void drawLine(int x0, int y0, int x1, int y1, uint32_t color24, uint8_t alpha) {
    int dx = abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    int dy = -abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    int err = dx + dy;
    while (true) {
        setPixelAlpha(x0, y0, color24, alpha);
        if (x0 == x1 && y0 == y1) break;
        int e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
    }
}

// Decorative parent/child topology. Fixed arithmetic only: no heap allocation
// or growable container in the render loop (important on TTGO/C6 boards).
static void drawSubagentOrbit(float x, float y, uint8_t activeCount, float time) {
    if (activeCount == 0) return;
    const int cx = (int)(x * canvasW);
    const int cy = (int)(y * canvasH);
    // Cast BOTH: canvasW/canvasH are per-board macros, int constants on TTGO and
    // IPS10 but int16_t globals on the C6, so casting only one side leaves
    // min(int16_t&, int) with no viable overload there.
    const int minDim = min((int)canvasW, (int)canvasH);
    const int rx = max(10, (int)(minDim * 0.105f));
    const int ry = max(4, (int)(rx * 0.38f));
    // Fixed tilt coefficients avoid extra libm state/code on DRAM-tight TTGO.
    constexpr float tiltCos = 0.96105546f;
    constexpr float tiltSin = -0.27635565f;
    constexpr uint32_t cyan = 0x00E5FF;

    // Dotted, tilted Saturn ring.
    for (uint8_t step = 0; step < 40; step += 2) {
        float angle = (float)step / 40.0f * 2.0f * M_PI;
        float localX = fastCos(angle) * rx;
        float localY = fastSin(angle) * ry;
        int px = cx + (int)(localX * tiltCos - localY * tiltSin);
        int py = cy + (int)(localX * tiltSin + localY * tiltCos);
        setPixelAlpha(px, py, cyan, 105);
    }

    uint8_t visible = activeCount < 3 ? activeCount : 3;
    for (uint8_t i = 0; i < visible; i++) {
        float angle = time * 0.72f + (float)i * 2.0f * M_PI / visible;
        float localX = fastCos(angle) * rx;
        float localY = fastSin(angle) * ry;
        int sx = cx + (int)(localX * tiltCos - localY * tiltSin);
        int sy = cy + (int)(localX * tiltSin + localY * tiltCos);
        drawLine(cx, cy, sx, sy, cyan, 34);
        int nodeRadius = (i == 2 && activeCount > 3) ? 3 : 2;
        fillCircle(sx, sy, nodeRadius, cyan, 235);
        if (i == 2 && activeCount > 3) {
            // Tiny '+' overflow mark; detailed count remains in Timeline.
            drawLine(sx + 4, sy, sx + 8, sy, cyan, 210);
            drawLine(sx + 6, sy - 2, sx + 6, sy + 2, cyan, 210);
        }
    }
}

namespace Terrarium {

void init(lv_obj_t* parent) {
#if defined(BOARD_TTGO)
    canvas_buf = ttgo_canvas_buf;
#elif defined(BOARD_ESP32_C6_147)
    canvas_buf = c6_canvas_buf;
#else
    // Allocate canvas buffer in PSRAM or fallback to standard SRAM
    if (!canvas_buf) {
        canvas_buf = (uint16_t*)ps_malloc(g_screenW * g_screenH * sizeof(uint16_t));
        if (!canvas_buf) {
            Serial.println("[Terrarium] PSRAM alloc failed, trying SRAM...");
            canvas_buf = (uint16_t*)malloc(g_screenW * g_screenH * sizeof(uint16_t));
        }
        if (!canvas_buf) {
            Serial.println("[Terrarium] Heap allocation for canvas failed!");
            return;
        }
    }
#endif

#if defined(TERRARIUM_BASE_CACHE)
    // Static-base cache (bg + terrain). Same geometry as the live canvas.
    if (!baseCache) {
        baseCache = (uint16_t*)ps_malloc((size_t)canvasW * canvasH * sizeof(uint16_t));
        if (!baseCache) Serial.println("[Terrarium] baseCache alloc failed — per-frame bg+terrain");
    }
    baseCacheDirty = true;   // (re)build on next render (orientation change re-inits)
#endif

    // Arduino_GFX: canvas in native RGB565, LVGL converts to SWAPPED on flush
    lv_color_format_t canvasFmt = LV_COLOR_FORMAT_RGB565;
    canvas = lv_canvas_create(parent);
    if (!dotCache) {
        dotCache = makeUniqueNoThrow<DotRenderCache>();
        if (!dotCache) Serial.println("[Dot] render cache allocation failed; retaining agent display");
        else logHeap("dot-render");
    }
    if (dotCache) {
        dotLabel = lv_label_create(canvas); // LVGL owns label for the canvas lifetime.
        if (!dotLabel) Serial.println("[Dot] label allocation failed");
        else {
            lv_label_set_text_static(dotLabel, dotText);
            lv_obj_set_style_text_color(dotLabel, lv_color_hex(ProductPalette::UiIdle), 0);
            lv_obj_set_style_text_font(dotLabel, lv_obj_get_style_text_font(parent, LV_PART_MAIN), 0);
            lv_obj_add_flag(dotLabel, LV_OBJ_FLAG_HIDDEN);
        }
    }
    // Explicit stride = width * 2 bytes (no alignment padding).
    uint32_t canvasStride = canvasW * sizeof(uint16_t);
    lv_draw_buf_init(&draw_buf, canvasW, canvasH, canvasFmt,
                     canvasStride, canvas_buf, canvasW * canvasH * sizeof(uint16_t));
    lv_canvas_set_draw_buf(canvas, &draw_buf);
    lv_obj_align(canvas, LV_ALIGN_TOP_LEFT, 0, 0);

    // Init fast sin table
    fastSin(0);

    // Init sub-renderers
    Water::init();
    Terrain::init();
    Kelp::init();
    Octopus::init();
    Cloud::init();
    if (MAX_OPENCODE > 0) OpenCode::init();
    if (MAX_ANTIGRAVITY > 0) Antigravity::init();
    if (MAX_KIRO > 0) Kiro::init();
    if (MAX_HERMES > 0) Hermes::init();
    Crayfish::init();
    Particles::init();
    Tetra::init();
    Bubbles::init();

    Serial.printf("[Terrarium] Canvas %dx%d allocated (%d KB PSRAM)\n",
                  canvasW, canvasH, canvasW * canvasH * 2 / 1024);
    logHeap("post-terrarium");
}

LayoutDiagnostics layoutDiagnostics(){return layoutStats;}
float residentScale(){return denseHabitat ? Layout::CrowdedResidentScale : 1.0f;}
float sharedHomeX(){return homeX;}
float sharedHomeY(){return homeY;}
bool showResidentName(bool active){
#if IS_ROUND || defined(BOARD_IPS35) || defined(BOARD_TTGO) || defined(BOARD_ESP32_C6_147)
    (void)active;return !denseHabitat;
#else
    return !denseHabitat || active;
#endif
}

void placeResident(float& x, float& y, float halfWidth, float halfHeight, bool active, float previousX, float previousY, bool enteringHome) {
    // Preserve the existing pose through state changes; steer toward the authored
    // destination instead of snapping back to a type's home every frame.
    if(previousX>=0 && previousY>=0 && std::isfinite(previousX) && std::isfinite(previousY)) {
        const float dx=(x-previousX)*canvasW,dy=(y-previousY)*canvasH;
        const float distance=sqrtf(dx*dx+dy*dy);
        const float step=max(1.0f,min(int(canvasW),int(canvasH))*.22f*placementDt);
        if(distance>step){x=previousX+(x-previousX)*step/distance;y=previousY+(y-previousY)*step/distance;}
    }
#if IS_ROUND || defined(BOARD_IPS35) || defined(BOARD_TTGO) || defined(BOARD_ESP32_C6_147)
    const float tag=!denseHabitat ? 20 : 0; // crowded identities stay in the bounded HUD
#else
    const float tag=(!denseHabitat || active) && canvasW>180 ? 20 : 0;
#endif
    const float bodyW=halfWidth*2+4,bodyH=halfHeight*2+4;
    auto rect=HabitatSpacing::place({x*canvasW-bodyW/2,y*canvasH-bodyH/2-tag,bodyW,bodyH+tag},
        occupied,occupiedCount,min(int(canvasW),int(g_screenW)),min(int(canvasH),int(g_screenH)),
#if IS_ROUND
        true,enteringHome ? canvasH : canvasH*(1-Layout::SandHeightFrac)+10,enteringHome ? shellObstacle : size_t(-1));
#else
        false,enteringHome ? canvasH : canvasH*(1-Layout::SandHeightFrac)+10,enteringHome ? shellObstacle : size_t(-1));
#endif
    ++layoutStats.residents;
    for(size_t i=0;i<occupiedCount;++i)if((!enteringHome || i!=shellObstacle) && HabitatSpacing::overlaps(rect,occupied[i]))++layoutStats.collisions;
    x=(rect.x+bodyW/2)/canvasW;y=(rect.y+tag+bodyH/2)/canvasH;
    if(occupiedCount<sizeof(occupied)/sizeof(occupied[0]))occupied[occupiedCount++]=rect;
}

void render(float dt) {
    if (!canvas_buf) return;

    placementDt=std::isfinite(dt) ? min(.05f,max(0.0f,dt)) : 0;
    totalTime += placementDt;
    CiCueSnapshot ciCues[CI_CUE_SLOTS] = {};
    uint8_t ciCueCount = 0;
    bool ciPermissionPriority = false;
    bool crayfishNeedsInput=false;

    // Read state snapshot
    lockState();
    if (dotCache) {
        if (g_state.dot) dotFrame = *g_state.dot;
        else dotFrame.configured = false;
        if (!g_state.wsConnected || !g_state.dataReceived) dotFrame.configured = false;
    }
    const auto sky = g_state.aquariumSky.current(millis());
    bool hasData = g_state.dataReceived;
    CreatureState cState = g_state.creatureState;
    CrayfishState cfState = g_state.crayfishState;
    TetraState tState = g_state.tetraState;
    // Both "daemon" and "openclaw" agentType come from the daemon process.
    // When gateway is alive, daemon reports "openclaw" — but it's still the daemon
    // and still has sessions_list for per-session state mapping.
    bool isDaemon = hasData && (strcmp(g_state.agentType, "daemon") == 0 ||
                                 strcmp(g_state.agentType, "openclaw") == 0);
    bool isOctopusAgent = hasData &&
                          strcmp(g_state.agentType, "claude-code") == 0;
    bool isCloudAgent = hasData &&
                        isCodexAgentType(g_state.agentType);
    bool isOpenCodeAgent = hasData &&
                           strcmp(g_state.agentType, "opencode") == 0;
    bool isAntigravityAgent = hasData &&
                              strcmp(g_state.agentType, "antigravity") == 0;
    uint8_t octCount = hasData ? g_state.octopusCount : 0;
    // Default to 1 octopus only for claude-code agents (before sessions_list arrives)
    if (octCount == 0 && isOctopusAgent) octCount = 1;
    uint8_t cloudCount = hasData ? g_state.cloudCount : 0;
    // Default to 1 cloud for Codex CLI/App agents (before sessions_list arrives)
    if (cloudCount == 0 && isCloudAgent) cloudCount = 1;
    uint8_t opencodeCount = hasData ? g_state.opencodeCount : 0;
    if (opencodeCount == 0 && isOpenCodeAgent) opencodeCount = 1;
    uint8_t antigravityCount = hasData ? g_state.antigravityCount : 0;
    if (antigravityCount == 0 && isAntigravityAgent) antigravityCount = 1;
    // Both Kiro front ends share one creature — see kiro.cpp.
    bool isKiroAgent = hasData && strncmp(g_state.agentType, "kiro", 4) == 0;
    uint8_t kiroCount = hasData ? g_state.kiroCount : 0;
    if (kiroCount == 0 && isKiroAgent) kiroCount = 1;
    bool isHermesAgent = hasData && strcmp(g_state.agentType, "hermes") == 0;
    uint8_t hermesCount = hasData ? g_state.hermesCount : 0;
    if (hermesCount == 0 && isHermesAgent) hermesCount = 1;
    // Crayfish is drawn only when the OpenClaw Gateway is authenticated
    // (or an error is surfaced). Reachability alone — `gatewayAvailable`
    // — used to draw a cheerful crayfish even when the shared token was
    // missing, which made the board read as "OpenClaw wired up" when it
    // wasn't. Parity with the iOS/Android terrariums.
    bool showCrayfish = hasData && (g_state.gatewayConnected || g_state.gatewayHasError || g_state.crayfishCount > 0);
    // Visual population only; this never changes session or agent accounting.
    denseHabitat=octCount+cloudCount+opencodeCount+antigravityCount+kiroCount+hermesCount+
        (showCrayfish ? 1 : 0)+(dotCache && dotFrame.configured && DotSurfaceRules::inhabitsHabitat(dotFrame.effectiveCode(millis())) ? 1 : 0)
        >=TerrariumRules::NativeLabelDenseResidentCount;
    // Copy only bounded scalar ownership while the state lock is held. The
    // actual glyph anchor is resolved after its creature has rendered/moved.
    uint8_t ciOwnerIndices[8] = {};
    for (uint8_t s = 0; s < g_state.sessionCount; ++s) {
        const SessionInfo& session = g_state.sessions[s];
        if (!session.alive) continue;
        if (strstr(session.state, "awaiting")) {
            ciPermissionPriority = true;
            if(!strcmp(session.agentType,"openclaw"))crayfishNeedsInput=true;
        }
        CiOwner owner = CiOwner::none;
        if (!strcmp(session.agentType, "claude-code")) owner = CiOwner::octopus;
        else if (isCodexAgentType(session.agentType)) owner = CiOwner::cloud;
        else if (!strcmp(session.agentType, "opencode")) owner = CiOwner::opencode;
        else if (!strcmp(session.agentType, "antigravity")) owner = CiOwner::antigravity;
        else if (!strcmp(session.agentType, "kiro-cli") || !strcmp(session.agentType, "kiro-ide") || !strcmp(session.agentType, "kiro")) owner = CiOwner::kiro;
        else if (!strcmp(session.agentType, "hermes")) owner = CiOwner::hermes;
        else if (!strcmp(session.agentType, "openclaw")) owner = CiOwner::openclaw;
        if (owner == CiOwner::none) continue;
        const uint8_t index = ciOwnerIndices[uint8_t(owner)]++;
        if ((!session.ciPhase && session.backgroundTaskCount < 0) || !session.id[0] || ciCueCount >= CI_CUE_SLOTS) continue;
        ciCues[ciCueCount++] = { CiCompanion::sessionHash(session.id), owner, index, session.ciPhase, int16_t(!strcmp(session.state, "error") ? -1 : session.backgroundTaskCount) };
    }

    // Per-creature state arrays
    CreatureState octStates[MAX_OCTOPUS];
    CreatureState cloudStates[(MAX_CLOUD > 0) ? MAX_CLOUD : 1];
    CreatureState opencodeStates[(MAX_OPENCODE > 0) ? MAX_OPENCODE : 1];
    CreatureState antigravityStates[(MAX_ANTIGRAVITY > 0) ? MAX_ANTIGRAVITY : 1];
    CreatureState kiroStates[(MAX_KIRO > 0) ? MAX_KIRO : 1];
    CreatureState hermesStates[(MAX_HERMES > 0) ? MAX_HERMES : 1];
    uint8_t octSubagents[(MAX_OCTOPUS > 0) ? MAX_OCTOPUS : 1] = {};
    uint8_t cloudSubagents[(MAX_CLOUD > 0) ? MAX_CLOUD : 1] = {};
    uint8_t opencodeSubagents[(MAX_OPENCODE > 0) ? MAX_OPENCODE : 1] = {};
    uint8_t antigravitySubagents[(MAX_ANTIGRAVITY > 0) ? MAX_ANTIGRAVITY : 1] = {};
    uint8_t kiroSubagents[(MAX_KIRO > 0) ? MAX_KIRO : 1] = {};
    uint8_t hermesSubagents[(MAX_HERMES > 0) ? MAX_HERMES : 1] = {};

    // Preserve the session ordering used by the creature-state mapper.
    uint8_t octActivityIdx = 0, cloudActivityIdx = 0;
    uint8_t openCodeActivityIdx = 0, antigravityActivityIdx = 0, kiroActivityIdx = 0;
    uint8_t hermesActivityIdx = 0;
    for (uint8_t s = 0; s < g_state.sessionCount; s++) {
        const SessionInfo& session = g_state.sessions[s];
        if (!session.alive) continue;
        uint8_t active = g_state.activeSubagentsForSession(session.id);
        if (strcmp(session.agentType, "claude-code") == 0 &&
            octActivityIdx < MAX_OCTOPUS) {
            octSubagents[octActivityIdx++] = active;
        } else if (isCodexAgentType(session.agentType) &&
                   cloudActivityIdx < MAX_CLOUD) {
            cloudSubagents[cloudActivityIdx++] = active;
        } else if (strcmp(session.agentType, "opencode") == 0 &&
                   openCodeActivityIdx < MAX_OPENCODE) {
            opencodeSubagents[openCodeActivityIdx++] = active;
        } else if (strcmp(session.agentType, "antigravity") == 0 &&
                   antigravityActivityIdx < MAX_ANTIGRAVITY) {
            antigravitySubagents[antigravityActivityIdx++] = active;
        } else if (strncmp(session.agentType, "kiro", 4) == 0 &&
                   kiroActivityIdx < MAX_KIRO) {
            kiroSubagents[kiroActivityIdx++] = active;
        } else if (strcmp(session.agentType, "hermes") == 0 &&
                   hermesActivityIdx < MAX_HERMES) {
            hermesSubagents[hermesActivityIdx++] = active;
        }
    }

    // Helper lambda to map session state string to CreatureState
    auto mapSessionState = [](const char* stateStr) -> CreatureState {
        if (strcmp(stateStr, "processing") == 0) {
            return CreatureState::WORKING;
        } else if (strcmp(stateStr, "awaiting_permission") == 0 ||
                   strcmp(stateStr, "awaiting_option") == 0 ||
                   strcmp(stateStr, "awaiting_diff") == 0) {
            return CreatureState::ASKING;
        } else if (strcmp(stateStr, "idle") == 0) {
            return CreatureState::FLOATING;
        }
        return CreatureState::FLOATING;
    };

    if (isDaemon) {
        // Map sibling session states to creature states
        uint8_t octIdx = 0;
        uint8_t cloudIdx = 0;
        uint8_t ocIdx = 0;
        uint8_t agIdx = 0;
        uint8_t kiIdx = 0;
        uint8_t hmIdx = 0;
        for (uint8_t s = 0; s < g_state.sessionCount; s++) {
            if (!g_state.sessions[s].alive) continue;

            if (strcmp(g_state.sessions[s].agentType, "claude-code") == 0 && octIdx < MAX_OCTOPUS) {
                octStates[octIdx] = mapSessionState(g_state.sessions[s].state);
                octIdx++;
            } else if (isCodexAgentType(g_state.sessions[s].agentType) && cloudIdx < MAX_CLOUD) {
                cloudStates[cloudIdx] = mapSessionState(g_state.sessions[s].state);
                cloudIdx++;
            } else if (MAX_OPENCODE > 0 && strcmp(g_state.sessions[s].agentType, "opencode") == 0 && ocIdx < MAX_OPENCODE) {
                opencodeStates[ocIdx] = mapSessionState(g_state.sessions[s].state);
                ocIdx++;
            } else if (MAX_ANTIGRAVITY > 0 && strcmp(g_state.sessions[s].agentType, "antigravity") == 0 && agIdx < MAX_ANTIGRAVITY) {
                antigravityStates[agIdx] = mapSessionState(g_state.sessions[s].state);
                agIdx++;
            } else if (MAX_KIRO > 0 && strncmp(g_state.sessions[s].agentType, "kiro", 4) == 0 && kiIdx < MAX_KIRO) {
                kiroStates[kiIdx] = mapSessionState(g_state.sessions[s].state);
                kiIdx++;
            } else if (MAX_HERMES > 0 && strcmp(g_state.sessions[s].agentType, "hermes") == 0 && hmIdx < MAX_HERMES) {
                hermesStates[hmIdx] = mapSessionState(g_state.sessions[s].state);
                hmIdx++;
            }
        }
        // Fill remaining with daemon's own state
        for (; octIdx < MAX_OCTOPUS; octIdx++) {
            octStates[octIdx] = cState;
        }
        for (; cloudIdx < MAX_CLOUD; cloudIdx++) {
            cloudStates[cloudIdx] = cState;
        }
        for (; ocIdx < MAX_OPENCODE; ocIdx++) {
            opencodeStates[ocIdx] = cState;
        }
        for (; agIdx < MAX_ANTIGRAVITY; agIdx++) {
            antigravityStates[agIdx] = cState;
        }
        for (; kiIdx < MAX_KIRO; kiIdx++) {
            kiroStates[kiIdx] = cState;
        }
        for (; hmIdx < MAX_HERMES; hmIdx++) {
            hermesStates[hmIdx] = cState;
        }
        // Also update the "overall" cState for particles/bubbles/tetra
        // Use the most active sibling state (across octopus + cloud)
        if (octCount > 0 || cloudCount > 0 || opencodeCount > 0 || antigravityCount > 0 || kiroCount > 0 || hermesCount > 0) {
            cState = CreatureState::FLOATING;
            for (uint8_t i = 0; i < octCount && i < MAX_OCTOPUS; i++) {
                if (octStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
            }
            if (cState != CreatureState::WORKING) {
                for (uint8_t i = 0; i < cloudCount && i < MAX_CLOUD; i++) {
                    if (cloudStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
                }
            }
            if (cState != CreatureState::WORKING) {
                for (uint8_t i = 0; i < opencodeCount && i < MAX_OPENCODE; i++) {
                    if (opencodeStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
                }
            }
            if (cState != CreatureState::WORKING) {
                for (uint8_t i = 0; i < antigravityCount && i < MAX_ANTIGRAVITY; i++) {
                    if (antigravityStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
                }
            }
            if (cState != CreatureState::WORKING) {
                for (uint8_t i = 0; i < kiroCount && i < MAX_KIRO; i++) {
                    if (kiroStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
                }
            }
            if (cState != CreatureState::WORKING) {
                for (uint8_t i = 0; i < hermesCount && i < MAX_HERMES; i++) {
                    if (hermesStates[i] == CreatureState::WORKING) { cState = CreatureState::WORKING; break; }
                }
            }
        }
    } else {
        for (uint8_t i = 0; i < MAX_OCTOPUS; i++) {
            octStates[i] = cState;
        }
        for (uint8_t i = 0; i < MAX_CLOUD; i++) {
            cloudStates[i] = cState;
        }
        for (uint8_t i = 0; i < MAX_OPENCODE; i++) {
            opencodeStates[i] = cState;
        }
        for (uint8_t i = 0; i < MAX_ANTIGRAVITY; i++) {
            antigravityStates[i] = cState;
        }
        for (uint8_t i = 0; i < MAX_KIRO; i++) {
            kiroStates[i] = cState;
        }
        for (uint8_t i = 0; i < MAX_HERMES; i++) {
            hermesStates[i] = cState;
        }
    }
    unlockState();

    // Render layers bottom-to-top (direct buffer writes)
#if defined(IPS10_PERF_PROFILE)
    static uint32_t pBg=0,pRay=0,pTer=0,pCau=0,pKelp=0,pN=0,pLast=0; uint32_t _t;
#define PROF(acc) do{ acc += micros()-_t; _t=micros(); }while(0)
    _t = micros();
#else
#define PROF(acc) do{}while(0)
#endif

#if defined(TERRARIUM_BASE_CACHE)
    if (baseCache) {
#if defined(BOARD_WAVESHARE_P4_86)
        if (baseCacheDirty) {
            Water::renderBackground(baseCache, canvasW, canvasH);
            Terrain::renderSand(baseCache, canvasW, canvasH);
            baseCacheDirty = false;
        }
        Backdrop::render();
        PROF(pBg);  // gradient copies and rays
        // Draw::pixelA targets the live canvas. Rocks overlap the moving
        // rays, so paint them after both workers have finished and before caustics.
        Terrain::renderDetails(canvasW, canvasH);
        PROF(pTer);
        Water::renderCaustics(canvas_buf, canvasW, canvasH, totalTime);
        PROF(pCau);
#else
        // Static base = bg + terrain, rendered ONCE then memcpy'd each frame. Light rays
        // (water band) and caustics (sand-top band) are reordered AFTER terrain here, but
        // their y-ranges are disjoint so the composite is pixel-identical to the original
        // bg→ray→terrain→caustic order — at a fraction of the per-frame cost.
        if (baseCacheDirty) {
            Water::renderBackground(baseCache, canvasW, canvasH);
            Terrain::render(baseCache, canvasW, canvasH);
            baseCacheDirty = false;
        }
        memcpy(canvas_buf, baseCache, (size_t)canvasW * canvasH * sizeof(uint16_t));
        PROF(pBg);
        Water::renderLightRays(canvas_buf, canvasW, canvasH, totalTime);
        PROF(pRay);
        Water::renderCaustics(canvas_buf, canvasW, canvasH, totalTime);
        PROF(pCau);
#endif
    } else
#endif
    {
        // 1. Water gradient background (fills entire buffer)
        Water::renderBackground(canvas_buf, canvasW, canvasH);
        PROF(pBg);

        // 2. Light rays from surface (subtle volumetric shafts)
        Water::renderLightRays(canvas_buf, canvasW, canvasH, totalTime);
        PROF(pRay);

        // 3. Sand + rocks (terrain)
        Terrain::render(canvas_buf, canvasW, canvasH);
        PROF(pTer);

        // 4. Caustic light patterns on sand
        Water::renderCaustics(canvas_buf, canvasW, canvasH, totalTime);
        PROF(pCau);
    }

    // Keep cached terrain immutable. Surface light goes underneath every resident.
    if (hasData && sky.known) {
        const int band = max(2, canvasH / 12);
        const uint32_t phase = TerrariumRules::SkyPhaseInk[sky.phase];
        const uint32_t season = TerrariumRules::SkySeasonInk[sky.season];
        const uint32_t weather = TerrariumRules::SkyWeatherInk[sky.weather];
        for (int y = 0; y < band; ++y) {
            const uint8_t alpha = 96 * (band - y) / band;
            Draw::line(0, y, canvasW - 1, y, y < band / 2 ? phase : season, alpha);
        }
        const char* condition = TerrariumRules::SkyWeatherNames[sky.weather];
        const bool snow = !strcmp(condition, "snow");
        const bool rain = !strcmp(condition, "rain") || !strcmp(condition, "storm");
        const bool night = !strcmp(TerrariumRules::SkyPhases[sky.phase], "night");
        if (snow || rain) {
            const int step = int(totalTime * (snow ? 5 : 18));
            for (int x = 3; x < canvasW; x += 13) {
                const int y = (step + x * 7) % band;
                if (snow) Draw::circle(x + (y / 3) % 3, y, 1, weather, 200);
                else Draw::line(x, y, x - 1, y + 2, weather, 210);
            }
        } else if (sky.weather && strcmp(condition, "clear")) {
            for (int y = 0; y < band; ++y) Draw::line(0, y, canvasW - 1, y, weather, 55);
        } else {
            if (night) for (int x = 5; x < canvasW; x += 17) Draw::pixelA(x, x * 5 % band, 0xFFFFFF, 155);
            const int r = max(1, band / 4);
            Draw::circle(canvasW / 3, band / 2, r, 0xFFF6DA, 180);
            if (night) Draw::circle(canvasW / 3 + r, band / 2 - 1, r, phase, 230);
        }
    }

    // 5. Kelp (animated sway)
    Kelp::render(canvas_buf, canvasW, canvasH, totalTime);
    PROF(pKelp);
#if defined(IPS10_PERF_PROFILE)
    pN++;
    if (millis() - pLast >= 2000 && pN > 0) {
        Serial.printf("[PROF] bg %lu | ray %lu | terrain %lu | caustics %lu | kelp %lu us/frame (n=%lu)\n",
            (unsigned long)(pBg/pN),(unsigned long)(pRay/pN),(unsigned long)(pTer/pN),
            (unsigned long)(pCau/pN),(unsigned long)(pKelp/pN),(unsigned long)pN);
        pBg=pRay=pTer=pCau=pKelp=pN=0; pLast=millis();
    }
#endif

    layoutStats={};
    occupiedCount=HUD::habitatObstacles(occupied,2);
    shellObstacle=size_t(-1);
    if(hermesCount || (dotCache && (dotFrame.configured || dotCache->opening>0))) {
        shellObstacle=occupiedCount;
        const float r=fminf(canvasW,canvasH)*TerrariumRules::HermesHomeCanvasRadius;
        const float mermaidRadius=canvasW*Layout::HermesRadiusFrac*residentScale();
        const float pearlRadius=min((int)DotSurfaceRules::panelGlyphSize,max(12,canvasW/7))*.5f*residentScale();
        const float halfW=max(r+6,max(mermaidRadius*1.3f+2,pearlRadius+2));
        const float halfH=max(r*1.6f,max(mermaidRadius*1.8f+2,pearlRadius+2));
        const auto home=HabitatSpacing::place({homeX*canvasW-halfW,homeY*canvasH-halfH,halfW*2,halfH*2},
            occupied,occupiedCount,min(int(canvasW),int(g_screenW)),min(int(canvasH),int(g_screenH)),
#if IS_ROUND
            true);
#else
            false);
#endif
        homeX=(home.x+halfW)/canvasW;homeY=(home.y+halfH)/canvasH;
        occupied[occupiedCount++]={homeX*canvasW-r-6,homeY*canvasH-r*1.6f,r*2+12,r*2.1f};
    }


    // Returning residents claim the doorway first; ordinary swimming retains
    // stable species order so a busy tank does not churn its packed layout.
    float sharedHomeOpening=0;
    bool sharedHomePresent=hermesCount>0;
    auto renderHermes=[&](bool returning) {
        for(uint8_t i=0;i<hermesCount && i<MAX_HERMES;++i) {
            const bool active=hermesStates[i]==CreatureState::WORKING || hermesStates[i]==CreatureState::ASKING;
            if(active==returning)continue;
            Hermes::render(canvas_buf,canvasW,canvasH,totalTime,dt,hermesStates[i],i,hermesCount);
            sharedHomeOpening=fmaxf(sharedHomeOpening,Hermes::getShellOpening(i));
        }
    };
    auto renderDot=[&]() {
    if (dotCache && dotLabel) {
        // One ordinary inhabitant in the substrate band, not a corner/HUD badge.
        float &opening=dotCache->opening,&emergence=dotCache->emergence,&x=dotCache->x,&y=dotCache->y;
        const uint8_t code=dotFrame.effectiveCode(millis());
        const bool out=dotFrame.configured && DotSurfaceRules::inhabitsHabitat(code);
        const float hx=sharedHomeX(),hy=sharedHomeY();
        if(out) {
            opening=fminf(1,opening+dt*TerrariumRules::HermesHomeOpenRate);
            if(opening>=TerrariumRules::HermesHomeLidClearance && !Hermes::entranceBusy()) emergence=fminf(1,emergence+dt*TerrariumRules::HermesHomeEmergeRate);
        } else if(fabsf(x-hx)*canvasW<1 && fabsf(y-hy)*canvasH<1) {
            emergence=fmaxf(0,emergence-dt*TerrariumRules::HermesHomeEmergeRate);
            if(emergence==0) opening=fmaxf(0,opening-dt*TerrariumRules::HermesHomeCloseRate);
        }
        float departure=fmaxf(0,fminf(1,(emergence-TerrariumRules::HermesHomeDepartureStart)/(1-TerrariumRules::HermesHomeDepartureStart)));
        departure=out ? departure*departure*(3-2*departure) : 0;
        const float phase=totalTime*6.2831853f/DotHabitatRules::periodSeconds;
        const float tx=hx+(code==2 ? fastSin(phase)*DotHabitatRules::travelX : 0)*departure;
        const float ty=!out && fabsf(x-hx)*canvasW>1 ? y
            : hy-(0.12f+(code==2 ? fastSin(phase*2)*DotHabitatRules::travelY : 0))*departure;
        const float previousX=x,previousY=y;
        const float blend=1-expf(-dt*4);
        x+=(tx-x)*blend;y+=(ty-y)*blend;
        if(dotFrame.configured || opening>0) {
            const int size=max(12,int(min((int)DotSurfaceRules::panelGlyphSize,max(12,canvasW/7))*residentScale()));
            sharedHomePresent=true;sharedHomeOpening=fmaxf(sharedHomeOpening,opening);
            if(emergence>.02f) placeResident(x,y,size*.5f,size*.5f,code==2 || code==3 || code==5,previousX,previousY,!out || emergence<.99f);
            layoutStats.shellBodiesVisible|=emergence>.02f;
            const float opacity=emergence;
            if(emergence>.02f) DotCompanion::glyph(dotFrame,(int)(x*canvasW)-size/2,(int)(y*canvasH)-size/2,size,
                [opacity](int px,int py,uint8_t r,uint8_t g,uint8_t b,uint8_t a) {
                    setPixelAlpha(px,py,(uint32_t(r)<<16)|(uint32_t(g)<<8)|b,(uint8_t)(a*opacity));
                });
            snprintf(dotText,sizeof(dotText),"Dot");
            lv_obj_set_pos(dotLabel,max(0,(int)(x*canvasW)-56),(int)(y*canvasH)-size/2-19);
            lv_obj_set_width(dotLabel,112);
            lv_obj_set_style_text_align(dotLabel,LV_TEXT_ALIGN_CENTER,0);
            lv_obj_set_style_text_color(dotLabel,lv_color_hex(Theme::HUDText),0);
            if (emergence > .02f && showResidentName(code==2 || code==3 || code==5)) lv_obj_remove_flag(dotLabel,LV_OBJ_FLAG_HIDDEN);
            else lv_obj_add_flag(dotLabel,LV_OBJ_FLAG_HIDDEN);
        } else lv_obj_add_flag(dotLabel,LV_OBJ_FLAG_HIDDEN);
    }
    };
    const bool dotOut=dotCache && dotFrame.configured && DotSurfaceRules::inhabitsHabitat(dotFrame.effectiveCode(millis()));
    renderHermes(true);
    if(!dotOut)renderDot();

    // 6. Crayfish (if visible)
    if (showCrayfish) {
        Crayfish::render(canvas_buf, canvasW, canvasH, totalTime, cfState, crayfishNeedsInput);
    }

    // 7. Octopus(es) — per-instance state (daemon reports sibling states)
    for (uint8_t i = 0; i < octCount && i < MAX_OCTOPUS; i++) {
        Octopus::render(canvas_buf, canvasW, canvasH, totalTime, dt, octStates[i], i, octCount);
    }

    // 7b. Cloud(s) — Codex CLI creatures (per-instance state)
    for (uint8_t i = 0; i < cloudCount && i < MAX_CLOUD; i++) {
        Cloud::render(canvas_buf, canvasW, canvasH, totalTime, dt, cloudStates[i], i, cloudCount);
    }

    // 7c. OpenCode creatures
    for (uint8_t i = 0; i < opencodeCount && i < MAX_OPENCODE; i++) {
        OpenCode::render(canvas_buf, canvasW, canvasH, totalTime, dt, opencodeStates[i], i, opencodeCount);
    }

    // 7d. Antigravity creatures
    for (uint8_t i = 0; i < antigravityCount && i < MAX_ANTIGRAVITY; i++) {
        Antigravity::render(canvas_buf, canvasW, canvasH, totalTime, dt, antigravityStates[i], i, antigravityCount);
    }

    // 7e. Kiro creatures
    for (uint8_t i = 0; i < kiroCount && i < MAX_KIRO; i++) {
        Kiro::render(canvas_buf, canvasW, canvasH, totalTime, dt, kiroStates[i], i, kiroCount);
    }
    renderHermes(false);
    if(dotOut)renderDot();

    // Parent-linked orbit accents sit above the creature layer but remain
    // decorative; the underlying session is still the only interaction target.
    for (uint8_t i = 0; i < octCount && i < MAX_OCTOPUS; i++) {
        drawSubagentOrbit(Octopus::getX(i), Octopus::getY(i), octSubagents[i], totalTime);
    }
    for (uint8_t i = 0; i < cloudCount && i < MAX_CLOUD; i++) {
        drawSubagentOrbit(Cloud::getX(i), Cloud::getY(i), cloudSubagents[i], totalTime);
    }
    for (uint8_t i = 0; i < opencodeCount && i < MAX_OPENCODE; i++) {
        drawSubagentOrbit(OpenCode::getX(i), OpenCode::getY(i), opencodeSubagents[i], totalTime);
    }
    for (uint8_t i = 0; i < antigravityCount && i < MAX_ANTIGRAVITY; i++) {
        drawSubagentOrbit(
            Antigravity::getX(i),
            Antigravity::getY(i),
            antigravitySubagents[i],
            totalTime
        );
    }
    for (uint8_t i = 0; i < kiroCount && i < MAX_KIRO; i++) {
        drawSubagentOrbit(Kiro::getX(i), Kiro::getY(i), kiroSubagents[i], totalTime);
    }
    for (uint8_t i = 0; i < hermesCount && i < MAX_HERMES; i++) {
        if(Hermes::isVisible(i)) drawSubagentOrbit(Hermes::getX(i), Hermes::getY(i), hermesSubagents[i], totalTime);
    }

    for (auto& memo : ciMemos) memo.seen = false;
    for (uint8_t i = 0; i < ciCueCount; ++i) {
        const auto& cue = ciCues[i];
        switch (cue.owner) {
            case CiOwner::octopus: if (cue.index < octCount && cue.index < MAX_OCTOPUS) drawCiCompanion(Octopus::getX(cue.index), Octopus::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::cloud: if (cue.index < cloudCount && cue.index < MAX_CLOUD) drawCiCompanion(Cloud::getX(cue.index), Cloud::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::opencode: if (cue.index < opencodeCount && cue.index < MAX_OPENCODE) drawCiCompanion(OpenCode::getX(cue.index), OpenCode::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::antigravity: if (cue.index < antigravityCount && cue.index < MAX_ANTIGRAVITY) drawCiCompanion(Antigravity::getX(cue.index), Antigravity::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::kiro: if (cue.index < kiroCount && cue.index < MAX_KIRO) drawCiCompanion(Kiro::getX(cue.index), Kiro::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::hermes: if (cue.index < hermesCount && cue.index < MAX_HERMES && Hermes::isVisible(cue.index)) drawCiCompanion(Hermes::getX(cue.index), Hermes::getY(cue.index), cue, totalTime, !ciPermissionPriority); break;
            case CiOwner::openclaw: if (showCrayfish) drawCiCompanion(Crayfish::getX(), Crayfish::getY(), cue, totalTime, !ciPermissionPriority); break;
            default: break;
        }
    }
    // Explicit phase0 or a departed owner clears the renderer-lifetime memo.
    for (auto& memo : ciMemos) if (!memo.seen) memo.occupied = false;

    layoutStats.shellOpening=sharedHomeOpening;
    for(uint8_t i=0;i<hermesCount && i<MAX_HERMES;++i)layoutStats.shellBodiesVisible|=Hermes::isVisible(i);
    if(sharedHomePresent) Draw::scallop((int)(sharedHomeX()*canvasW),
        (int)(sharedHomeY()*canvasH),max(4,(int)(fminf(canvasW,canvasH)*TerrariumRules::HermesHomeCanvasRadius)),sharedHomeOpening,Theme::HUDText);


    // 8. Data particles (food crumbs from working agents)
    Particles::update(dt, totalTime, cState, octCount, cfState, showCrayfish, octStates);
    Particles::render(canvas_buf, canvasW, canvasH, totalTime);

    // 9. Neon tetra school (chases food particles)
    Tetra::update(dt, totalTime, tState, cState, octCount);
    Tetra::render(canvas_buf, canvasW, canvasH);

    // 10. Floating particles (plankton/dust)
    Water::renderParticles(canvas_buf, canvasW, canvasH, totalTime);

    // 11. Bubbles — pass octCount so exhale comes from all octopuses
    Bubbles::update(dt, totalTime, cState, octCount);
    Bubbles::render(canvas_buf, canvasW, canvasH);

    // 12. Water surface waves + sparkles
    Water::renderSurface(canvas_buf, canvasW, canvasH, totalTime);

#if IS_ROUND
    // 13. Circular mask — black out pixels outside the inscribed circle
    {
        const int cx = canvasW / 2;
        const int cy = canvasH / 2;
        const int r = min(canvasW, canvasH) / 2;
        const int r2 = r * r;
        for (int y = 0; y < canvasH; y++) {
            const int dy = y - cy;
            const int dy2 = dy * dy;
            for (int x = 0; x < canvasW; x++) {
                const int dx = x - cx;
                if (dx * dx + dy2 > r2) {
                    canvas_buf[y * canvasW + x] = 0;  // AMOLED: black = off
                }
            }
        }
    }
#endif

    // Invalidate LVGL canvas to trigger flush
    lv_obj_invalidate(canvas);
}

lv_obj_t* getCanvas() {
    return canvas;
}

}  // namespace Terrarium

// C-linkage accessor for sub-renderers that need LVGL canvas drawing
lv_obj_t* Terrarium_getCanvas() {
    return Terrarium::getCanvas();
}

// Expose drawing primitives for sub-renderers
namespace Draw {
    void pixel(int x, int y, uint16_t color) { setPixel(x, y, color); }
    void pixelA(int x, int y, uint32_t color24, uint8_t alpha) { setPixelAlpha(x, y, color24, alpha); }
    void glowRow(int y, int x0, int x1, float centerPx, float halfPx, float peakAlpha, uint32_t color24) {
        if (y < 0 || y >= canvasH || halfPx <= 0) return;
        const float invHalf = 1.0f / halfPx;
        const int end = min(int(canvasW), x1);
        uint16_t* row = canvas_buf + y * canvasW;
        const int fr = (color24 >> 16) & 0xFF, fg = (color24 >> 8) & 0xFF, fb = color24 & 0xFF;
        for (int x = max(0, x0); x < end; ++x) {
            const float d = (x - centerPx) * invHalf;
            const int a = int((1.0f - d * d) * peakAlpha);
            if (a < 1) continue;
            uint8_t r, g, b;
            decodePixel(row[x], r, g, b);
            const int ia = 255 - a;
            row[x] = rgb565((fr * a + r * ia) >> 8, (fg * a + g * ia) >> 8, (fb * a + b * ia) >> 8);
        }
    }
    void rect(int x, int y, int w, int h, uint16_t color) { fillRect(x, y, w, h, color); }
    void circle(int cx, int cy, int r, uint32_t color24, uint8_t alpha) { fillCircle(cx, cy, r, color24, alpha); }
    void line(int x0, int y0, int x1, int y1, uint32_t color24, uint8_t alpha) { drawLine(x0, y0, x1, y1, color24, alpha); }
    void alphaMask(const uint8_t* mask, int maskW, int maskH, int x0, int y0,
                   int dstW, int dstH, uint32_t color24, uint8_t alpha) {
        fillAlphaMask(mask, maskW, maskH, x0, y0, dstW, dstH, color24, alpha);
    }
    void featureLayers(const CreatureGlyphs::FeatureLayer* layers, size_t count, int maskW, int maskH,
                       int x0, int y0, int dstW, int dstH, uint8_t alpha) {
        if (maskW <= 0 || maskH <= 0 || dstW <= 0 || dstH <= 0 || alpha == 0) return;
        for (size_t i = 0; i < count; ++i) {
            const auto& layer = layers[i];
            const int left = layer.x * dstW / maskW;
            const int top = layer.y * dstH / maskH;
            const int right = (layer.x + layer.width) * dstW / maskW;
            const int bottom = (layer.y + layer.height) * dstH / maskH;
            const uint32_t color = (uint32_t(layer.red) << 16) | (uint32_t(layer.green) << 8) | layer.blue;
            // Black is a real source feature, so draw it just like white coverage.
            fillAlphaMask(layer.alpha, layer.width, layer.height, x0 + left, y0 + top,
                          max(1, right - left), max(1, bottom - top), color, alpha);
        }
    }
    void alphaMaskGradient(const uint8_t* mask, int maskW, int maskH, int x0, int y0,
                           int dstW, int dstH, uint32_t colorTop, uint32_t colorBottom, uint8_t alpha) {
        fillAlphaMaskGradient(mask, maskW, maskH, x0, y0, dstW, dstH, colorTop, colorBottom, alpha);
    }
}
