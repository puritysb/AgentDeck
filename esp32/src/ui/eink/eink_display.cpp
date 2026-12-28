#include "../companion/assistant_status.h"
#include "../../util/background_work.generated.h"
#include "util/usage_severity.generated.h"
#include "ui/session_state.generated.h"
#ifdef BOARD_EINK_SURFACE

#include "eink_display.h"
#include "eink_question_layout.h"

#include <Arduino.h>
#include <Adafruit_GFX.h>
#include <esp_heap_caps.h>
#if defined(BOARD_LILYGO_EPD47)
// The LilyGo driver declares its own incompatible GFXfont type, so including
// epd_driver.h beside Adafruit_GFX is impossible. This display backend only
// needs the C panel lifecycle ABI; keep the small, layout-identical surface
// here and let the pinned upstream library compile its implementation.
extern "C" {
struct LilyEpdRect { int32_t x, y, width, height; };
void epd_init();
void epd_poweron();
void epd_poweroff();
void epd_clear();
void epd_clear_area(LilyEpdRect area);
void epd_draw_grayscale_image(LilyEpdRect area, uint8_t* data);
// enum DrawMode_t in the vendor header; BLACK_ON_WHITE = 1<<0, WHITE_ON_WHITE
// = 1<<1. Passing the PREVIOUS frame with WHITE_ON_WHITE drives exactly the
// pixels that were dark back to paper — a targeted erase instead of a clear.
void epd_draw_image(LilyEpdRect area, uint8_t* data, int mode);
}
// GxEPD color constants are not available on the LilyGo parallel driver.
#define GxEPD_BLACK 0x0000
#define GxEPD_WHITE 0xFFFF
#define GxEPD_RED   0xF800
#else
#include <SPI.h>
#if defined(BOARD_NM_EPD_420)
#include <GxEPD2_3C.h>
#else
#include <GxEPD2_BW.h>
#endif
#endif
#include <U8g2_for_Adafruit_GFX.h>
#include <Fonts/FreeSansBold18pt7b.h>
#include <Fonts/FreeSansBold12pt7b.h>
#include <Fonts/FreeSansBold9pt7b.h>
#include <Fonts/FreeSans9pt7b.h>

#include "config.h"
#include "../boards/board_config.h"
#include "state/agent_state.h"
#include "net/wifi_manager.h"
#include "net/serial_client.h"
#include "net/ws_client.h"
#include "ui/terrarium/creature_glyphs_generated.h"
#include "ui/agent_label.h"
#include "ui/companion/dot_companion.h"
#include "ui/creature_glyph_selection.h"
#include "ui/eink/eink_dashboard_layout.h"
#include "ui/eink/eink_decision.h"
#include "ui/eink/epd47_diff.h"
#include "ui/eink/epd47_page_policy.h"
#include "ui/eink/epd47_refresh_policy.h"
#include "ui/eink/nm_refresh_policy.h"
#include "util/usage_format.h"
#include "util/usage_rows.h"
#include <cctype>
#include "util/utf8.h"
#include "util/memory.h"
#if defined(BOARD_LILYGO_EPD47)
#include "input/touch_strip.h"
#endif

#if defined(BOARD_LILYGO_EPD47) || defined(BOARD_SIM_EPD47)
#define AGENTDECK_EPD47_UI 1
#endif

#if defined(BOARD_NM_EPD_420) || defined(BOARD_SIM_NM)
#define AGENTDECK_NM_UI 1
#endif

#if defined(BOARD_TRMNL_75) && !defined(BOARD_SIM_PULL)
#define AGENTDECK_TRMNL_75_UI 1
#include "ui/eink/paper_aquarium_generated.h"
#endif

namespace {

#if !defined(BOARD_LILYGO_EPD47)
constexpr int8_t PIN_EPD_SCK  = BOARD_PIN_EPD_SCK;
constexpr int8_t PIN_EPD_MOSI = BOARD_PIN_EPD_MOSI;
constexpr int8_t PIN_EPD_CS   = BOARD_PIN_EPD_CS;
constexpr int8_t PIN_EPD_DC   = BOARD_PIN_EPD_DC;
constexpr int8_t PIN_EPD_RST  = BOARD_PIN_EPD_RST;
constexpr int8_t PIN_EPD_BUSY = BOARD_PIN_EPD_BUSY;
#endif
constexpr uint8_t PIN_KEY1    = BOARD_PIN_KEY1;
constexpr uint8_t PIN_KEY2    = BOARD_PIN_KEY2;

#ifndef BOARD_EINK_ROTATION
#define BOARD_EINK_ROTATION 0
#endif
static_assert(BOARD_EINK_ROTATION == 0 || BOARD_EINK_ROTATION == 2,
              "Paper-face renderer currently supports upright or 180-degree panels");

// ===== Refresh policy =====
// Partial refresh (~0.3s) accumulates ghosting on the UC8179; Good Display
// recommends a flashing full refresh roughly every 5 partials. Content-hash
// gating means these only apply on real change.
//
// CRITICAL (TRMNL): the panel is kept in powerOff() (high voltage off,
// controller RAM RETAINED) between refreshes — NEVER hibernate() there.
// hibernate() deep-sleeps the controller and wipes its previous-frame RAM, so
// the next partial refresh diffs against garbage → faint/ghosted text (the
// "blurry text" bug on first hardware bring-up). The NM is the exception: it
// never runs a partial waveform, so it has no previous frame to keep and its
// controller sleeps between cycles.
#if defined(BOARD_NM_EPD_420)
// The on-hand GDEY042Z98 glass is not stable with SSD1683 refresh_bw(), even
// inside a red-free window: the B/W waveform eventually lifts black pigment
// across the whole panel. Use only the stock tri-color waveform and treat this
// as a slow ambient surface. The gate itself (ambient floor, urgent gap, count
// settle) is ui/eink/nm_refresh_policy.h.
//
// Every admitted repaint is therefore a COMPLETE tri-color cycle — the hardest,
// longest refresh in the fleet (13.36 s measured, n=584), and 100% of this
// board's repaints are full. Spending one to advance an elapsed-time string or
// a percentage by a point is the wrong trade.
constexpr uint32_t MIN_REFRESH_INTERVAL_MS = AgentDeckNm::AMBIENT_FLOOR_MS;
#elif defined(BOARD_LILYGO_EPD47)
// A masked differential update costs the changed rows only and does not flash,
// so a one-minute floor keeps the sheet current without strobing.
constexpr uint32_t MIN_REFRESH_INTERVAL_MS = 60000;
#else
constexpr uint32_t MIN_REFRESH_INTERVAL_MS = 3000;
#endif
#if defined(BOARD_LILYGO_EPD47)
// The parallel grayscale driver assumes a white surface before every image
// write. AgentDeck retains the previous 4-bit frame in PSRAM and drives only
// the changed pixels (epd47_diff.h). A strip of the panel that has been
// rewritten four times earns a hard anti-ghost sweep; residue that has sat for
// an hour gets one too, but a clean panel never does (epd47_refresh_policy.h).
constexpr uint8_t  EPD47_STRIP_BUDGET      = 4;
constexpr uint32_t FULL_MAX_AGE_MS         = 60UL * 60UL * 1000UL;
#else
constexpr uint8_t  FULL_EVERY_N_PARTIALS   = 5;
constexpr uint32_t FULL_MAX_AGE_MS         = 10UL * 60UL * 1000UL;
#endif
// "as of HH:MM" freshness stamp (E-ink Surface Contract §1). It is drawn at
// paint time and is deliberately NOT part of any content hash, so it never
// causes a repaint by itself — except that a panel whose content has not
// changed for this long re-stamps once, so a living panel can be told from a
// wedged one. Only while the host display is awake: nobody reads a desk at 3am.
#if defined(BOARD_NM_EPD_420) || defined(BOARD_SIM_NM)
constexpr uint32_t STAMP_REFRESH_MS = 60UL * 60UL * 1000UL;   // a 13 s cycle
#else
constexpr uint32_t STAMP_REFRESH_MS = 30UL * 60UL * 1000UL;   // a few quiet rows
#endif

// 16-level grayscale ink. The EPD47's ED047TC2 is the only panel in the fleet
// that can show more than two levels, and until 2026-08-30 the canvas collapsed
// every colour to pure black or pure white — a 4-bit framebuffer carrying 2 of
// its 16 levels, which is why its frames read as a fax next to the 1-bit
// TRMNL 7.5". Levels are expressed as RGB565 greys and decoded from the 6-bit
// green channel, so the firmware canvas and the host simulator share one
// decode and no per-backend colour table can drift.
constexpr uint16_t einkGray(uint8_t level) {   // 0 = black ink … 15 = paper
    return (uint16_t)(((uint16_t)(level * 2) << 11) |
                      ((uint16_t)(level * 4) << 5) |
                      (uint16_t)(level * 2));
}
constexpr uint8_t einkInkLevel(uint16_t color) {
    return (uint8_t)(((color >> 5) & 0x3F) >> 2);
}
#if defined(AGENTDECK_EPD47_UI)
constexpr uint16_t EINK_INK_BODY  = einkGray(4);    // secondary sentences
constexpr uint16_t EINK_INK_MUTED = einkGray(7);    // captions, units, counts
constexpr uint16_t EINK_INK_RULE  = einkGray(10);   // hairlines, dividers
constexpr uint16_t EINK_INK_TINT  = einkGray(13);   // zebra fills, gauge tracks
#else
// The 1-bit TRMNL 7.5" glass and the tri-color NM glass have no intermediate
// levels, and GxEPD2 maps EVERY non-white colour to solid ink — so handing a
// grey to a shared helper does not degrade gracefully, it paints the shape
// solid black. drawMiniUsage() is exactly such a helper (EPD47 QUEUE + FOCUS
// and the NM glance all call it), so the collapse happens HERE, at the source,
// rather than being left to each backend. The host simulator quantises too, but
// that is a second net: relying on it alone is how a preview shows a clean
// gauge while the panel prints a black bar.
constexpr uint16_t EINK_INK_BODY  = GxEPD_BLACK;
constexpr uint16_t EINK_INK_MUTED = GxEPD_BLACK;
constexpr uint16_t EINK_INK_RULE  = GxEPD_BLACK;
constexpr uint16_t EINK_INK_TINT  = GxEPD_WHITE;    // a tint is bare paper here
#endif

// Zero-cost gates for the two properties this ink set has to hold. The first
// pins the shared decode: the firmware canvas and the host simulator both read
// the 6-bit green channel, and a divergence there means the preview stops being
// evidence. The second pins the collapse above — an intermediate level reaching
// a 1-bit or tri-color panel is not a subtle rendering difference, it is a solid
// black shape where a hairline or an empty gauge track was intended.
static_assert(einkInkLevel(GxEPD_WHITE) == 15 && einkInkLevel(GxEPD_BLACK) == 0 &&
                  einkInkLevel(einkGray(4)) == 4 && einkInkLevel(einkGray(11)) == 11,
              "grey encode/decode must round-trip");
#if !defined(AGENTDECK_EPD47_UI)
static_assert(EINK_INK_BODY == GxEPD_BLACK && EINK_INK_MUTED == GxEPD_BLACK &&
                  EINK_INK_RULE == GxEPD_BLACK && EINK_INK_TINT == GxEPD_WHITE,
              "panels without grey must collapse the ink set at the source");
#endif

// Order-sensitive hash of every pixel write that builds a frame. Two renders of
// the same snapshot issue the same writes, so an equal hash means the panel
// would receive the frame it already shows: the refresh is skipped. That is
// the net under the semantic content hashes — a hashed field that is not
// actually drawn (a row past the visible list, a reset countdown on a face
// that hides it) no longer costs a 13 s NM cycle or an EPD47 update. The
// freshness stamp pauses it: a minute ticking over is not new content.
struct FrameHash {
    uint32_t value = 2166136261u;
    bool paused = false;
    void reset() { value = 2166136261u; paused = false; }
    void mix(uint32_t v) {
        if (!paused) value = (value ^ v) * 16777619u;
    }
    void pixel(int16_t x, int16_t y, uint16_t color) {
        if (paused) return;
        mix((uint32_t)(uint16_t)x | ((uint32_t)(uint16_t)y << 16));
        mix(color);
    }
};

#if defined(BOARD_LILYGO_EPD47)
class LilyEpdCanvas final : public Adafruit_GFX {
public:
    LilyEpdCanvas() : Adafruit_GFX(SCREEN_W, SCREEN_H), pixels_(nullptr) {}

    bool begin() {
        constexpr size_t FRAME_BYTES = (size_t)SCREEN_W * SCREEN_H / 2;
        // Device-lifetime owner. A 259,200-byte 4-bit framebuffer cannot live
        // on the task stack; allocate once in PSRAM and reuse every render.
        pixels_ = static_cast<uint8_t*>(heap_caps_calloc(
            FRAME_BYTES, 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (!pixels_) {
            Serial.printf("[Eink] LilyGo framebuffer alloc failed (%u bytes)\n",
                          (unsigned)FRAME_BYTES);
            return false;
        }
        memset(pixels_, 0xFF, FRAME_BYTES);
        // Second frame: what is physically on the glass. A page swap used to
        // cost a whole-panel epd_clear(), which on this driver is several full
        // black/white inversions — one tap read as a storm of flashes. With the
        // previous frame retained, the old ink can be erased where it actually
        // is. Optional: if PSRAM cannot spare it the surface degrades to the
        // clearing path rather than failing.
        prev_ = static_cast<uint8_t*>(heap_caps_calloc(
            FRAME_BYTES, 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (prev_) memset(prev_, 0xFF, FRAME_BYTES);
        else Serial.println("[Eink] no PSRAM for the previous frame — page "
                            "changes will keep using a full clear");
        // Third frame: the masked erase/draw images (epd47_diff.h), built one
        // after the other into the same 259,200 bytes. PSRAM, device lifetime,
        // allocated once here — never on the render path. Optional: without it
        // a differential update drives the whole retained/new frame as before.
        if (prev_) {
            mask_ = static_cast<uint8_t*>(heap_caps_malloc(
                FRAME_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
            if (!mask_) Serial.println("[Eink] no PSRAM for the masked frame — "
                                       "updates will redraw the whole frame");
        }
        logHeap("lily-epd-framebuffer");
        return true;
    }

    void drawPixel(int16_t x, int16_t y, uint16_t color) override {
        if (!pixels_ || x < 0 || y < 0 || x >= SCREEN_W || y >= SCREEN_H) return;
        int16_t px = x;
        int16_t py = y;
        if (getRotation() == 2) {
            px = (int16_t)(SCREEN_W - 1 - x);
            py = (int16_t)(SCREEN_H - 1 - y);
        }
        hash.pixel(x, y, color);
        const size_t i = ((size_t)py * SCREEN_W + (size_t)px) / 2;
        const uint8_t shade = einkInkLevel(color);
        if (px & 1) pixels_[i] = (uint8_t)((pixels_[i] & 0x0F) | (shade << 4));
        else       pixels_[i] = (uint8_t)((pixels_[i] & 0xF0) | shade);
    }

    void fillScreen(uint16_t color) override {
        hash.mix(0xF5000000u | color);
        const uint8_t lv = einkInkLevel(color);
        if (pixels_) memset(pixels_, (uint8_t)((lv << 4) | lv),
                            (size_t)SCREEN_W * SCREEN_H / 2);
    }

    uint8_t* pixels() { return pixels_; }
    uint8_t* prev() { return prev_; }
    uint8_t* mask() { return mask_; }
    void retainFrame() {
        if (pixels_ && prev_)
            memcpy(prev_, pixels_, (size_t)SCREEN_W * SCREEN_H / 2);
    }
    // Only the band a masked update drove differs; the rest already matches.
    void retainRows(int16_t first, int16_t last) {
        if (!pixels_ || !prev_ || first < 0 || last < first) return;
        constexpr size_t rowBytes = (size_t)SCREEN_W / 2;
        memcpy(prev_ + (size_t)first * rowBytes, pixels_ + (size_t)first * rowBytes,
               (size_t)(last - first + 1) * rowBytes);
    }
    // After a real clear the glass is uniformly white, so the retained frame
    // must say so or the next erase pass would chase ink that is already gone.
    void forgetFrame() {
        if (prev_) memset(prev_, 0xFF, (size_t)SCREEN_W * SCREEN_H / 2);
    }

    FrameHash hash;

private:
    uint8_t* pixels_;  // owned for device lifetime; intentionally never freed
    uint8_t* prev_ = nullptr;
    uint8_t* mask_ = nullptr;  // device lifetime; erase then draw image, in turn
};

LilyEpdCanvas display;
#else
// GxEPD2 keeps its frame buffer private, so the frame hash is fed from the
// pixel writes on their way in rather than read back afterwards.
template <class Base>
class HashedPanel final : public Base {
public:
    using Base::Base;
    FrameHash hash;
    void drawPixel(int16_t x, int16_t y, uint16_t color) override {
        hash.pixel(x, y, color);
        Base::drawPixel(x, y, color);
    }
    void fillScreen(uint16_t color) override {
        hash.mix(0xF5000000u | color);
        // Paused so a base fillScreen that falls back to per-pixel writes is
        // not hashed twice (or slowly).
        const bool was = hash.paused;
        hash.paused = true;
        Base::fillScreen(color);
        hash.paused = was;
    }
};
#if defined(BOARD_NM_EPD_420)
using Panel = GxEPD2_420c_GDEY042Z98;
HashedPanel<GxEPD2_3C<Panel, Panel::HEIGHT>> display(
    Panel(PIN_EPD_CS, PIN_EPD_DC, PIN_EPD_RST, PIN_EPD_BUSY));
#else
using Panel = GxEPD2_750_GDEY075T7;
HashedPanel<GxEPD2_BW<Panel, Panel::HEIGHT>> display(
    Panel(PIN_EPD_CS, PIN_EPD_DC, PIN_EPD_RST, PIN_EPD_BUSY));
#endif
#endif
// UTF-8/한글 renderer for dynamic text (project names, prompts, activity,
// ticker). GFX FreeFonts are Latin-only — Korean previously degraded to
// "######?" garbage via the ASCII sanitizer.
U8G2_FOR_ADAFRUIT_GFX u8f;

constexpr int16_t W = SCREEN_W, H = SCREEN_H;

// ===== Render snapshot (copied out of g_state under the mutex so the slow
// e-ink refresh never holds the lock) =====
constexpr uint8_t MAX_ROWS = 11;   // ten observed sessions plus one endpoint presentation

struct RowSnap {
    char id[32];
    char name[40];
    char agentType[16];
    char state[20];
    char tool[40];
    char model[32];
    char question[120];
    char activity[80];
    // TIMELINE-grade work summary for the card detail ("HH:MM · task · text"):
    // the daemon-computed latest milestone (chat/task row), NOT the live tool
    // one-liner — mid-turn "Running cd …" churn is state-line material, the
    // detail line carries what the agent actually asked/answered/finished.
    char work[152];
    bool alive;
    uint8_t subagentCount;
};

struct Snap {
    DotSurfaceState dot;
    char assistantLine[56];
    uint8_t assistantCount, moreAssistants;
    uint64_t assistantInk[Assistants::Capacity];
    Assistants::Id assistantIds[Assistants::Capacity];
    Assistants::Phase assistantPhases[Assistants::Capacity];
    bool bridgeConnected;
    bool wifiUp;
    bool pairingRequired;
    bool serialUp;
    uint8_t rowCount;
    uint8_t totalSessions;
    RowSnap rows[MAX_ROWS];
    // First awaiting session's own request; never the globally focused options.
    AgentDeckEink::Decision decision;
    uint8_t optionCount;
    char options[3][36];
    // Usage
    float fiveH, sevenD;
    char fiveReset[20], sevenReset[20];
    bool usageStale;
    float codexP, codexS;
    char codexPReset[20], codexSReset[20];
    // z.ai GLM Coding Plan (#350) — secondary labeled "MCP" when it meters
    // tool calls (zaiIsMcp), never a window length.
    float zaiP, zaiS;
    char zaiPReset[20], zaiSReset[20];
    bool zaiIsMcp;
    char zaiPlan[40];
    // Subscription plan lines per provider ("Max 20x ~7/12"), '' = hide
    char claudePlan[40];
    char codexPlan[40];
    char agPlan[40];   // pre-shortened "AGY Pro ~8/1" chip text
    // Provider-grouped usage (shared UsageRows rules: z.ai MCP, the Codex
    // Luna reserve, per-provider plan tier/until). The dashboard band and the
    // EPD47/NM usage columns render from this.
    UsageRows::Group usage[UsageRows::MAX_GROUPS];
    uint8_t usageCount;
    char ip[16];
    // Recent-work strip: latest milestone timeline events, newest first.
    // EXCLUDED from the content hash — the strip earns its own redraw at most
    // once a minute (piggybacks otherwise) so tool-event churn can't strobe
    // the e-ink. Was a single ticker line; widened to a multi-row strip
    // because one line carried too little information at glance distance.
    static constexpr uint8_t TICKER_ROWS = 3;
    uint8_t tickerCount;
    char tickerTime[TICKER_ROWS][8];
    char tickerText[TICKER_ROWS][104];
    // Freshness band (never hashed — see STAMP_REFRESH_MS). Empty when the host
    // has not told us its clock: the band then says nothing rather than guess.
    Aquarium::Sky sky;
    char asOf[6];          // host-local "HH:MM" at paint time
    char since[6];         // host-local "HH:MM" of the last host contact
    bool hostDisplayOn;
};

void snapshot(Snap& s) {
    memset(&s, 0, sizeof(s));
    s.wifiUp = Net::wifiConnected();
    s.serialUp = Net::serialConnected();
    lockState();
    s.bridgeConnected = g_state.wsConnected;
    s.pairingRequired = g_state.pairingRequired;
    if (g_state.dot) s.dot = *g_state.dot;
    if (!s.bridgeConnected) s.dot.configured = false;
    const auto* apps = s.bridgeConnected ? g_state.assistants : nullptr;
    Assistants::summary(apps, s.assistantLine, sizeof(s.assistantLine));
    if (apps) {
        s.assistantCount = apps->count;
        s.moreAssistants = apps->hidden;
        for (uint8_t i = 0; i < apps->count; ++i) {
            s.assistantIds[i] = apps->items[i].id;
            s.assistantInk[i] = Assistants::paperMask(apps->items[i]);
            s.assistantPhases[i] = apps->items[i].phase;
        }
    }
    s.totalSessions = g_state.sessionCount;
    s.rowCount = g_state.sessionCount < MAX_ROWS ? g_state.sessionCount : MAX_ROWS;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const SessionInfo& src = g_state.sessions[i];
        RowSnap& dst = s.rows[i];
        strncpy(dst.id, src.id, sizeof(dst.id) - 1);
        strncpy(dst.name, sessionDisplayName(src), sizeof(dst.name) - 1);
        strncpy(dst.agentType, src.agentType, sizeof(dst.agentType) - 1);
        strncpy(dst.state, src.state, sizeof(dst.state) - 1);
        strncpy(dst.tool, src.currentTool, sizeof(dst.tool) - 1);
        strncpy(dst.model, src.modelName, sizeof(dst.model) - 1);
        strncpy(dst.question, src.question, sizeof(dst.question) - 1);
        // Stable count/status projection; no animation or time-driven refresh.
        const bool showBackground = src.backgroundTaskCount >= 0 && !src.ciPhase && strcmp(src.state, "error") && !strstr(src.state, "awaiting");
        if (showBackground)
            BackgroundWork::label(src.backgroundTaskCount, dst.activity, sizeof(dst.activity));
        else strncpy(dst.activity, src.activity, sizeof(dst.activity) - 1);
        dst.alive = src.alive;
        dst.subagentCount = g_state.activeSubagentsForSession(src.id);
        // TIMELINE-grade work summary for the card detail: prefer the
        // daemon-computed latest milestone (authoritative store — survives
        // board reboots), composed as "HH:MM · task · text". Fall back to the
        // on-device timeline ring (empty after every reboot) for old daemons.
        // Bounded scan (timelineCount ≤ TIMELINE_MAX_ENTRIES) already under lock.
        if (src.lastEventText[0]) {
            size_t off = 0;
            auto append = [&](const char* part) {
                if (!part || !part[0] || off >= sizeof(dst.work) - 1) return;
                if (off > 0) {
                    int n = snprintf(dst.work + off, sizeof(dst.work) - off, " \xC2\xB7 "); // " · "
                    if (n > 0) off += (size_t)n;
                    if (off >= sizeof(dst.work)) { off = sizeof(dst.work) - 1; return; }
                }
                int n = snprintf(dst.work + off, sizeof(dst.work) - off, "%s", part);
                if (n > 0) off += (size_t)n;
                if (off >= sizeof(dst.work)) off = sizeof(dst.work) - 1;
            };
            append(src.lastEventHm);
            append(src.lastEventTask);
            append(src.lastEventText);
            // A multibyte truncation can leave a split UTF-8 char at the end.
            dst.work[Utf8::utf8Boundary(dst.work, strlen(dst.work))] = '\0';
        } else {
            for (uint8_t back = 0; back < g_state.timelineCount; back++) {
                uint8_t ti = (uint8_t)((g_state.timelineHead + g_state.timelineCount - 1 - back) % TIMELINE_MAX_ENTRIES);
                const TimelineEntry& te = g_state.timeline[ti];
                if (strcmp(te.sessionId, src.id) != 0) continue;
                if (!te.raw[0] || te.raw[0] == '{' || te.raw[0] == '[') continue;
                // Turn rows only — task_start/task_end are data-only hierarchy
                // markers (one-row-per-task contract, shared/src/
                // timeline-task-display.ts): a reaper-synthesized
                // "Interrupted · ~6h" must never surface as a session's work line.
                bool milestone = strcmp(te.type, "chat_response") == 0 || strcmp(te.type, "chat_end") == 0 ||
                                 strcmp(te.type, "chat_start") == 0;
                if (!milestone) continue;
                strncpy(dst.work, te.raw, sizeof(dst.work) - 1);
                dst.work[sizeof(dst.work) - 1] = '\0';
                break;
            }
        }
        // Glance/focus pages prefer the durable work line over live activity.
        // Keep that summary, but count changes must be visible and earn repaint.
        if (showBackground) {
            char summary[sizeof(dst.work)];
            snprintf(summary, sizeof(summary), "%s%s%s", dst.activity,
                     dst.work[0] ? " / " : "", dst.work);
            memcpy(dst.work, summary, sizeof(dst.work));
            dst.work[Utf8::utf8Boundary(dst.work, strlen(dst.work))] = '\0';
        }
    }
    if(s.dot.configured && s.rowCount<MAX_ROWS) {
        RowSnap& peer=s.rows[s.rowCount++];
        const uint8_t code=s.dot.effectiveCode(millis());
        strncpy(peer.id,"habitat:dot",sizeof(peer.id)-1);strncpy(peer.name,"Dot",sizeof(peer.name)-1);strncpy(peer.agentType,"dot",sizeof(peer.agentType)-1);
        strncpy(peer.state,code==2 ? "processing" : code==3 ? "awaiting_option" : code==5 ? "error" : "idle",sizeof(peer.state)-1);
        strncpy(peer.activity,DotSurfaceRules::labels[code],sizeof(peer.activity)-1);peer.alive=true;s.totalSessions++;
    }
    AgentDeckEink::captureFirstDecision(s.decision, g_state.sessions,
        g_state.sessionCount < MAX_ROWS ? g_state.sessionCount : MAX_ROWS);
    s.optionCount = s.decision.ready ? s.decision.request.count : 0;
    for (uint8_t i = 0; i < s.optionCount; i++)
        strncpy(s.options[i], s.decision.request.options[i].label, sizeof(s.options[i]) - 1);
    s.fiveH = g_state.fiveHourPercent;
    s.sevenD = g_state.sevenDayPercent;
    strncpy(s.fiveReset, g_state.fiveHourReset, sizeof(s.fiveReset) - 1);
    strncpy(s.sevenReset, g_state.sevenDayReset, sizeof(s.sevenReset) - 1);
    s.usageStale = g_state.usageStale;
    s.codexP = g_state.codexPrimaryPercent;
    s.codexS = g_state.codexSecondaryPercent;
    strncpy(s.codexPReset, g_state.codexPrimaryReset, sizeof(s.codexPReset) - 1);
    strncpy(s.codexSReset, g_state.codexSecondaryReset, sizeof(s.codexSReset) - 1);
    s.zaiP = g_state.zaiPrimaryPercent;
    s.zaiS = g_state.zaiSecondaryPercent;
    s.zaiIsMcp = g_state.zaiSecondaryIsMcp;
    strncpy(s.zaiPReset, g_state.zaiPrimaryReset, sizeof(s.zaiPReset) - 1);
    strncpy(s.zaiSReset, g_state.zaiSecondaryReset, sizeof(s.zaiSReset) - 1);
    // Map subscriptions[] to provider rows by name; unmatched → AGY chip.
    // (Antigravity credits are deliberately NOT surfaced — the raw count is
    // meaningless to glance at; only the plan/expiry chip remains.)
    for (uint8_t i = 0; i < g_state.subscriptionCount; i++) {
        const auto& sub = g_state.subscriptions[i];
        char line[40];
        if (sub.until[0]) snprintf(line, sizeof(line), "%s %s", sub.name, sub.until);
        else { strncpy(line, sub.name, sizeof(line) - 1); line[sizeof(line) - 1] = '\0'; }
        if (UsageFormat::isAntigravityPlanName(sub.name)) {
            // The daemon stores the Antigravity subscription under its raw plan
            // name ("Google AI Pro"), not a literal "Antigravity …" string —
            // route it to the AGY chip and shorten to "AGY Pro (~M/D)".
            char agy[24];
            UsageFormat::formatAgyPlan(sub.name, agy, sizeof(agy));
            if (sub.until[0]) snprintf(s.agPlan, sizeof(s.agPlan), "%s %s", agy, sub.until);
            else { strncpy(s.agPlan, agy, sizeof(s.agPlan) - 1); s.agPlan[sizeof(s.agPlan) - 1] = '\0'; }
        } else if (strncmp(sub.name, "Claude", 6) == 0) {
            // drop the redundant "Claude " prefix under the CLAUDE label
            const char* tail = line + 6; while (*tail == ' ') tail++;
            strncpy(s.claudePlan, tail, sizeof(s.claudePlan) - 1);
        } else if (strncmp(sub.name, "ChatGPT", 7) == 0 || strncmp(sub.name, "Codex", 5) == 0) {
            const char* tail = line + (sub.name[1] == 'h' ? 7 : 5); while (*tail == ' ') tail++;
            strncpy(s.codexPlan, tail, sizeof(s.codexPlan) - 1);
        } else if (strncmp(sub.name, "GLM", 3) == 0) {
            // z.ai row plan ("GLM Coding Plan · Max  ~9/28") — never the AGY chip.
            strncpy(s.zaiPlan, line, sizeof(s.zaiPlan) - 1);
        } else {
            strncpy(s.agPlan, line, sizeof(s.agPlan) - 1);
        }
    }
    // Plan-name-only fallback when the daemon exposes antigravityStatus but
    // no subscriptions[] entry for it.
    if (!s.agPlan[0] && g_state.antigravityPlan[0]) {
        UsageFormat::formatAgyPlan(g_state.antigravityPlan, s.agPlan, sizeof(s.agPlan));
    }
    s.usageCount = UsageRows::build(g_state, s.usage);
    // Latest MILESTONE timeline entries → recent-work strip (newest first).
    // Only turn/task-level rows qualify (chat_start/chat_response/chat_end/
    // task_start/task_end): per-tool rows from managed PTY sessions
    // ("Bash: cd /Users/…") are command spam at glance distance, and raw JSON
    // bodies ({"exclude":[]}) are machine noise (still guarded by the '{'/'['
    // skip below). chat_response is the turn's RESULT — since the chat_end
    // dedup, turns with a response emit chat_response INSTEAD of chat_end, so
    // without it the strip forever showed the ask but never the answer.
    // Prefer the daemon-preformatted local "HH:MM"; ts fallback is UTC-derived.
    for (uint8_t back = 0; back < g_state.timelineCount && s.tickerCount < Snap::TICKER_ROWS; back++) {
        uint8_t idx = (uint8_t)((g_state.timelineHead + g_state.timelineCount - 1 - back) % TIMELINE_MAX_ENTRIES);
        const TimelineEntry& t = g_state.timeline[idx];
        if (!t.raw[0] || t.raw[0] == '{' || t.raw[0] == '[') continue;
        // Turn rows only (see the one-row-per-task note above); task_start
        // labels are still resolved below as the turn's task CONTEXT chip.
        bool milestone = strcmp(t.type, "chat_response") == 0;
        if (!milestone) continue;
        uint8_t row = s.tickerCount;
        if (t.hm[0]) {
            strncpy(s.tickerTime[row], t.hm, sizeof(s.tickerTime[row]) - 1);
        } else {
            snprintf(s.tickerTime[row], sizeof(s.tickerTime[row]), "%02lu:%02lu",
                     (unsigned long)(t.ts / 3600) % 24, (unsigned long)(t.ts / 60) % 60);
        }
        // Compose an explicitly-attributed single line "<agent> · <project> ·
        // <task> · <text>". Parts are dropped when absent; the drawer
        // (smartFitText below) shrinks to the ~700px line. For a turn row
        // (chat_start/tool) inside a task, resolve its taskId to the task
        // header's label so "which task" is present alongside the prompt text.
        {
            char comp[104];
            comp[0] = '\0';
            size_t off = 0;
            auto appendPart = [&](const char* part) {
                if (!part || !part[0] || off >= sizeof(comp) - 1) return;
                if (off > 0) {
                    int n = snprintf(comp + off, sizeof(comp) - off, " \xC2\xB7 "); // " · " UTF-8
                    if (n > 0) off += (size_t)n;
                    if (off >= sizeof(comp)) { off = sizeof(comp) - 1; return; }
                }
                int n = snprintf(comp + off, sizeof(comp) - off, "%s", part);
                if (n > 0) off += (size_t)n;
                if (off >= sizeof(comp)) off = sizeof(comp) - 1;
            };
            appendPart(t.agentType[0] ? agentDisplayLabel(t.agentType) : nullptr);
            appendPart(t.projectName[0] ? t.projectName : nullptr);
            if (t.taskId[0]) {  // rows here are always turn rows (task rows excluded above)
                for (uint8_t j = 0; j < g_state.timelineCount; j++) {
                    const TimelineEntry& tj =
                        g_state.timeline[(g_state.timelineHead + j) % TIMELINE_MAX_ENTRIES];
                    if (strcmp(tj.type, "task_start") == 0 && strcmp(tj.taskId, t.taskId) == 0) {
                        appendPart(tj.raw);
                        break;
                    }
                }
            }
            appendPart(t.raw);
            strncpy(s.tickerText[row], comp[0] ? comp : t.raw, sizeof(s.tickerText[row]) - 1);
        }
        s.tickerCount++;
    }
    const uint32_t clockNow = millis();
    s.sky = g_state.aquariumSky.current(clockNow);
    g_state.hostClock.formatNow(clockNow, s.asOf, sizeof(s.asOf));
    g_state.hostClock.formatLastObserved(s.since, sizeof(s.since));
    s.hostDisplayOn = g_state.hostDisplayOn;
    unlockState();
    strncpy(s.ip, Net::wifiLocalIP(), sizeof(s.ip) - 1);
}

// FNV-1a over the fields that affect pixels. elapsedSec is bucketed to minutes
// so a ticking counter doesn't force a refresh every poll.
uint32_t fnv(uint32_t h, const void* data, size_t len) {
    const uint8_t* p = (const uint8_t*)data;
    for (size_t i = 0; i < len; i++) { h ^= p[i]; h *= 16777619u; }
    return h;
}
uint32_t fnvStr(uint32_t h, const char* s) { return fnv(h, s, strlen(s) + 1); }
// Usage groups at integer resolution — float jitter never costs a refresh.
// `withResets=false` keeps countdown churn out of the calm faces.
uint32_t hashUsage(uint32_t h, const Snap& s, bool withResets) {
    h = fnv(h, &s.usageCount, sizeof(s.usageCount));
    for (uint8_t i = 0; i < s.usageCount; i++) {
        const auto& g = s.usage[i];
        h = fnv(h, &g.provider, sizeof(g.provider));
        h = fnv(h, &g.rowCount, sizeof(g.rowCount));
        h = fnvStr(h, g.tier); h = fnvStr(h, g.until);
        for (uint8_t r = 0; r < g.rowCount; r++) {
            const int shown = g.rows[r].shown();
            h = fnvStr(h, g.rows[r].label);
            h = fnv(h, &shown, sizeof(shown));
            h = fnvStr(h, g.rows[r].value);   // credits balance ("62.5K")
            if (withResets) h = fnvStr(h, g.rows[r].reset);
        }
    }
    return h;
}

// The Codex credit balance while it replaces an exhausted plan window, or
// nullptr. Faces that show a single raw Codex gauge (not the UsageRows table)
// swap it for this text: credits are what the account is spending then.
const char* codexCreditsText(const Snap& s) {
    for (uint8_t i = 0; i < s.usageCount; i++)
        if (s.usage[i].provider == UsageRows::CODEX && s.usage[i].rowCount && s.usage[i].rows[0].credits)
            return s.usage[i].rows[0].value;
    return nullptr;
}

uint32_t contentHash(const Snap& s) {
    uint32_t h = 2166136261u;
    h = fnv(h, &s.bridgeConnected, 1);
    h = fnv(h, &s.pairingRequired, sizeof(s.pairingRequired));
    h = fnv(h, &s.wifiUp, 1);
    h = fnv(h, &s.serialUp, 1);
    h = fnv(h, &s.rowCount, 1);
    h = fnv(h, &s.totalSessions, 1);
    const uint8_t dotCode = s.dot.effectiveCode(millis());
    h = fnv(h, &s.dot.configured, sizeof(s.dot.configured));
    if (s.assistantLine[0]) {
        h = fnvStr(h, s.assistantLine);
        if (!s.rowCount) h = fnv(h, s.assistantInk, sizeof(s.assistantInk));
    }
    if (s.dot.configured) {
        h = fnv(h, &dotCode, sizeof(dotCode));
        h = fnvStr(h, s.dot.relation);
        if (s.dot.custom) h = fnv(h, s.dot.rgba, sizeof(s.dot.rgba));
    }
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const RowSnap& r = s.rows[i];
        h = fnvStr(h, r.name); h = fnvStr(h, r.agentType); h = fnvStr(h, r.state);
        h = fnvStr(h, r.tool); h = fnvStr(h, r.model); h = fnvStr(h, r.question);
        h = fnvStr(h, r.activity); h = fnvStr(h, r.work);
        h = fnv(h, &r.alive, 1);
        h = fnv(h, &r.subagentCount, 1);
    }
    h = fnv(h, &s.optionCount, 1);
    for (uint8_t i = 0; i < s.optionCount; i++) h = fnvStr(h, s.options[i]);
    int fh = (int)s.fiveH, sd = (int)s.sevenD, cp = (int)s.codexP, cs = (int)s.codexS;
    int zp = (int)s.zaiP, zs = (int)s.zaiS;
    h = fnv(h, &fh, sizeof(fh)); h = fnv(h, &sd, sizeof(sd));
    h = fnv(h, &cp, sizeof(cp)); h = fnv(h, &cs, sizeof(cs));
    h = fnv(h, &zp, sizeof(zp)); h = fnv(h, &zs, sizeof(zs));
    h = fnvStr(h, s.fiveReset); h = fnvStr(h, s.sevenReset);
    h = fnvStr(h, s.codexPReset); h = fnvStr(h, s.codexSReset);
    h = fnvStr(h, s.zaiPReset); h = fnvStr(h, s.zaiSReset);
    h = fnv(h, &s.zaiIsMcp, 1);
    h = fnvStr(h, s.claudePlan); h = fnvStr(h, s.codexPlan); h = fnvStr(h, s.agPlan);
    h = fnvStr(h, s.zaiPlan);
    h = hashUsage(h, s, true);
    h = fnv(h, &s.usageStale, 1);
    h = fnvStr(h, s.ip);
    // NOTE: ticker row TEXT intentionally NOT hashed — see Snap. The row
    // COUNT is hashed: it moves the grid/strip split (layout), and it only
    // changes a couple of times after boot, so it can't strobe the panel.
    h = fnv(h, &s.tickerCount, 1);
    return h;
}

// ===== Draw helpers =====

// GFX FreeFonts are Latin-1; drop anything outside printable ASCII so multibyte
// project names degrade to a single marker instead of tofu garbage.
void ascii(char* out, size_t outLen, const char* in) {
    size_t o = 0;
    bool lastSub = false;
    for (size_t i = 0; in[i] && o < outLen - 1; i++) {
        uint8_t c = (uint8_t)in[i];
        if (c >= 32 && c < 127) { out[o++] = (char)c; lastSub = false; }
        else if (!lastSub) { out[o++] = '#'; lastSub = true; }  // one '#' per non-ASCII run
    }
    out[o] = '\0';
}

uint16_t inkColor = GxEPD_BLACK;
uint16_t paperColor = GxEPD_WHITE;
void setInk(bool inverted) {
    inkColor = inverted ? GxEPD_WHITE : GxEPD_BLACK;
    paperColor = inverted ? GxEPD_BLACK : GxEPD_WHITE;
    display.setTextColor(inkColor);
}

// Draw the next text run in a specific grey level and restore the previous ink
// on scope exit. uFontSetup() already reads inkColor, so the GFX and the U8g2
// (Korean) paths follow this without a second colour argument threaded through
// every text helper.
struct InkScope {
    uint16_t prev;
    explicit InkScope(uint16_t c) : prev(inkColor) {
        inkColor = c;
        display.setTextColor(c);
    }
    ~InkScope() {
        inkColor = prev;
        display.setTextColor(prev);
    }
};

// Sentinel for the classic built-in 6×8 GFX font (setFont(nullptr) mode) —
// a distinct pointer so cascade args can still use nullptr for "not given".
const GFXfont* const CLASSIC_FONT = (const GFXfont*)(uintptr_t)1;

// CLASSIC_FONT draws from its top-left; the baseline `y` is shifted so call
// sites stay uniform across fonts.
void textAt(int16_t x, int16_t y, const char* s, const GFXfont* f) {
    if (f == CLASSIC_FONT) { display.setFont(nullptr); display.setTextSize(1); display.setCursor(x, y - 7); }
    else { display.setFont(f); display.setCursor(x, y); }
    display.print(s);
}

int16_t textWidth(const char* s, const GFXfont* f) {
    int16_t x1, y1; uint16_t w, h;
    if (f == CLASSIC_FONT) { display.setFont(nullptr); display.setTextSize(1); }
    else display.setFont(f);
    display.getTextBounds(s, 0, 0, &x1, &y1, &w, &h);
    return (int16_t)w;
}

void textRight(int16_t xRight, int16_t y, const char* s, const GFXfont* f) {
    textAt(xRight - textWidth(s, f), y, s, f);
}

#if defined(AGENTDECK_EPD47_UI) || defined(AGENTDECK_NM_UI)
#define AGENTDECK_EINK_STAMP 1
// The freshness band: "as of HH:MM" while the daemon link is up, "since HH:MM"
// (the last host contact) while it is down. Paper keeps its last image with no
// power, so without this a wedged board and a quiet desk look identical. Drawn
// outside the frame hash: a minute ticking over is not new content.
void drawFreshness(const Snap& s, int16_t xRight, int16_t y, const GFXfont* f) {
    const char* hm = s.bridgeConnected ? s.asOf : s.since;
    if (!hm[0]) return;
    char line[56];
    snprintf(line, sizeof(line), "%s %s", s.bridgeConnected ? "as of" : "since", hm);
    const bool was = display.hash.paused;
    display.hash.paused = true;
    if (s.bridgeConnected && s.sky.known) {
        char caption[32];
        s.sky.caption(caption, sizeof(caption));
        if (W <= 420) {
            // Keep the timestamp legible. The smaller face has two short
            // baselines to the right of the wordmark.
            textRight(xRight, 17, caption, CLASSIC_FONT);
            y = 39;
        } else {
            snprintf(line, sizeof(line), "%s  as of %s", caption, hm);
        }
    }
    textRight(xRight, y, line, f);
    display.hash.paused = was;
}
#endif

// Truncate `s` (already ASCII) to fit `maxW` with the given font, appending
// ".." when cut. Result in `out`.
void fitText(char* out, size_t outLen, const char* s, int16_t maxW, const GFXfont* f) {
    strncpy(out, s, outLen - 1); out[outLen - 1] = '\0';
    if (textWidth(out, f) <= maxW) return;
    size_t len = strlen(out);
    while (len > 1) {
        out[--len] = '\0';
        out[len - 1 >= 0 ? len : 0] = '\0';
        char probe[96];
        snprintf(probe, sizeof(probe), "%s..", out);
        if (textWidth(probe, f) <= maxW) { strncpy(out, probe, outLen - 1); out[outLen - 1] = '\0'; return; }
    }
}

// ===== UTF-8 / 한글 text path =====
// ASCII text keeps the crisp GFX FreeFonts; anything with multibyte chars
// (Korean project names / prompts / activity summaries) renders through the
// u8g2 unifont Korean set instead of degrading to '#' runs.

bool isAsciiOnly(const char* s) {
    for (; *s; s++) if ((uint8_t)*s >= 128) return false;
    return true;
}

// Back off `n` to a UTF-8 character boundary (never split a 한글 glyph).
// SSOT: util/utf8.h (shared with protocol ingestion + the IPS10 cards).
size_t utf8Boundary(const char* s, size_t n) { return Utf8::utf8Boundary(s, n); }
size_t utf8CharCount(const char* s) { return Utf8::utf8CharCount(s); }

void uFontSetup() {
    u8f.setFont(u8g2_font_unifont_t_korean2);
    u8f.setFontMode(1);  // transparent background
    u8f.setForegroundColor(inkColor);
}

int16_t smartWidth(const char* s, const GFXfont* f) {
    if (isAsciiOnly(s)) return textWidth(s, f);
    uFontSetup();
    return (int16_t)u8f.getUTF8Width(s);
}

void smartTextAt(int16_t x, int16_t y, const char* s, const GFXfont* f) {
    if (isAsciiOnly(s)) { textAt(x, y, s, f); return; }
    uFontSetup();
    u8f.setCursor(x, y);
    u8f.print(s);
}

// Fit-with-ellipsis that is UTF-8 safe and font-smart.
void smartFitText(char* out, size_t outLen, const char* s, int16_t maxW, const GFXfont* f) {
    if (outLen == 0) return;
    strncpy(out, s, outLen - 1); out[outLen - 1] = '\0';
    Utf8::singleLine(out);
    if (smartWidth(out, f) <= maxW) return;
    size_t len = strlen(out);
    while (len > 1) {
        len = utf8Boundary(out, len - 1);
        out[len] = '\0';
        char probe[120];
        snprintf(probe, sizeof(probe), "%s..", out);
        if (smartWidth(probe, f) <= maxW) {
            strncpy(out, probe, outLen - 1); out[outLen - 1] = '\0';
            return;
        }
    }
}

// Greedy 2-line wrap in a SINGLE font (mixed sizes across the two lines read
// as a glitch on paper). Line 1 breaks at the last space that fits — falling
// back to a mid-word hard break only when one word alone exceeds the width
// (the old space-only backoff shrank "Hello-world-… is" to a one-letter first
// line). Line 2 ellipsizes as the last resort.
void drawWrapped2(int16_t x, int16_t y1, int16_t y2, int16_t maxW,
                  const char* text, const GFXfont* f) {
    if (smartWidth(text, f) <= maxW) { smartTextAt(x, y1, text, f); return; }
    size_t len = strlen(text);
    char probe[160];
    size_t take = len < sizeof(probe) - 1 ? len : utf8Boundary(text, sizeof(probe) - 1);
    while (take > 1) {
        take = utf8Boundary(text, take);
        strncpy(probe, text, take); probe[take] = '\0';
        if (smartWidth(probe, f) <= maxW) break;
        take--;
    }
    size_t brk = take;
    if (take < len) {
        size_t sp = take;
        while (sp > 0 && text[sp] != ' ') sp--;
        if (sp > take / 2) brk = sp;  // word boundary, but never a near-empty line 1
    }
    strncpy(probe, text, brk); probe[brk] = '\0';
    smartTextAt(x, y1, probe, f);
    const char* rest = text + brk;
    while (*rest == ' ') rest++;
    if (*rest) {
        char l2[160];
        smartFitText(l2, sizeof(l2), rest, maxW, f);
        smartTextAt(x, y2, l2, f);
    }
}

// Font cascade: prefer `pref`, drop to `smaller` (then `smallest`) instead of
// ellipsizing — truncation is the last resort at the smallest size only.
const GFXfont* fitCascade(char* out, size_t outLen, const char* s, int16_t maxW,
                          const GFXfont* pref, const GFXfont* smaller,
                          const GFXfont* smallest = nullptr) {
    if (textWidth(s, pref) <= maxW) { strncpy(out, s, outLen - 1); out[outLen - 1] = '\0'; return pref; }
    if (smaller && textWidth(s, smaller) <= maxW) { strncpy(out, s, outLen - 1); out[outLen - 1] = '\0'; return smaller; }
    if (smallest && textWidth(s, smallest) <= maxW) { strncpy(out, s, outLen - 1); out[outLen - 1] = '\0'; return smallest; }
    const GFXfont* f = smallest ? smallest : (smaller ? smaller : pref);
    fitText(out, outLen, s, maxW, f);
    return f;
}

// ===== AgentDeck product mark — aquarium dome over a button deck =====
// Geometry mirrors apple/AgentDeck/UI/MenuBar/AgentDeckLogo.swift (unit space
// 0..24) — the canonical current mark shared by the menubar icon and app
// icon silhouette. The old AD-shield mark is retired everywhere; do not
// resurrect it here.

void stampAt(float x, float y, int r) {
    if (r <= 0) display.drawPixel((int)(x + 0.5f), (int)(y + 0.5f), inkColor);
    else display.fillCircle((int)(x + 0.5f), (int)(y + 0.5f), r, inkColor);
}

void strokeBezier(float x0, float y0, float cx1, float cy1,
                  float cx2, float cy2, float x1, float y1, int r) {
    const int STEPS = 28;
    for (int i = 0; i <= STEPS; i++) {
        float t = (float)i / STEPS, u = 1.0f - t;
        float bx = u*u*u*x0 + 3*u*u*t*cx1 + 3*u*t*t*cx2 + t*t*t*x1;
        float by = u*u*u*y0 + 3*u*u*t*cy1 + 3*u*t*t*cy2 + t*t*t*y1;
        stampAt(bx, by, r);
    }
}

void drawAgentDeckMark(int16_t x, int16_t y, int size) {
    float s = size / 24.0f;
    int stroke = max(1, (int)(0.8f * s));
    // Glass dome
    strokeBezier(x + 4.7f*s, y + 12.8f*s, x + 5.3f*s, y + 4.9f*s,
                 x + 18.7f*s, y + 4.9f*s, x + 19.3f*s, y + 12.8f*s, stroke);
    // Waterline (thinner)
    strokeBezier(x + 6.1f*s, y + 11.2f*s, x + 8.8f*s, y + 12.5f*s,
                 x + 15.2f*s, y + 12.5f*s, x + 17.9f*s, y + 11.2f*s,
                 max(1, (int)(0.5f * s)));
    // Bubbles (position = center in the Swift source)
    display.fillCircle(x + (int)(9.6f*s), y + (int)(9.0f*s), max(1, (int)(0.95f*s)), inkColor);
    display.fillCircle(x + (int)(14.8f*s), y + (int)(8.2f*s), max(1, (int)(0.6f*s)), inkColor);
    // Deck base — rounded-rect stroke (thickness via inset passes)
    int dx = x + (int)(3.4f*s), dy = y + (int)(12.2f*s);
    int dw = (int)(17.2f*s), dh = (int)(7.8f*s), rr = max(2, (int)(2.2f*s));
    int passes = max(1, (int)(1.2f * s + 0.5f) / 2 + 1);
    for (int t = 0; t < passes; t++)
        display.drawRoundRect(dx + t, dy + t, dw - 2*t, dh - 2*t, max(1, rr - t), inkColor);
    // Three deck keys — middle emphasized (filled), outers hollow, echoing
    // the menubar mark's opacity accents
    int kw = max(2, (int)(3.1f*s)), kh = max(2, (int)(2.0f*s)), kr = max(1, (int)(1.0f*s));
    int ky = y + (int)(15.4f*s);
    display.drawRoundRect(x + (int)(6.5f*s), ky, kw, kh, kr, inkColor);
    display.fillRoundRect(x + (int)(10.4f*s), ky, kw, kh, kr, inkColor);
    display.drawRoundRect(x + (int)(14.3f*s), ky, kw, kh, kr, inkColor);
}

// Threshold-scale a 64×64 A8 mask into a silhouette in the current ink color.
void drawMask64(int16_t x, int16_t y, const uint8_t* a8, int size) {
    for (int oy = 0; oy < size; oy++) {
        const uint8_t* row = a8 + (oy * 64 / size) * 64;
        for (int ox = 0; ox < size; ox++) {
            if (row[ox * 64 / size] >= 128) display.drawPixel(x + ox, y + oy, inkColor);
        }
    }
}

// Actual paper creatures use a light body and source contour so
// literal black eyes and white prompt/glints remain distinct on a 1-bit panel.
static void drawFeatureBody(int16_t x, int16_t y, const uint8_t* a8, int size) {
    auto covered = [a8, size](int ox, int oy) {
        return ox >= 0 && oy >= 0 && ox < size && oy < size &&
               a8[(oy * 64 / size) * 64 + ox * 64 / size] >= 128;
    };
    const int outline = max(1, (int)ceilf(size * CreatureGlyphs::MONO_OUTLINE_WIDTH_FRAC));
    for (int oy = 0; oy < size; ++oy) {
        for (int ox = 0; ox < size; ++ox) {
            if (!covered(ox, oy)) continue;
            const bool contour = !covered(ox - outline, oy) || !covered(ox + outline, oy) ||
                                 !covered(ox, oy - outline) || !covered(ox, oy + outline);
            display.drawPixel(x + ox, y + oy, contour ? inkColor : paperColor);
        }
    }
}
static void drawAgentFeatures(int16_t x, int16_t y, const CreatureGlyphs::FeatureLayer* layers,
                              size_t count, int size, bool actualCreature) {
    for (size_t i = 0; i < count; ++i) {
        const auto& layer = layers[i];
        const int left = layer.x * size / 64;
        const int top = layer.y * size / 64;
        const int width = max(1, (layer.x + layer.width) * size / 64 - left);
        const int height = max(1, (layer.y + layer.height) * size / 64 - top);
        const bool ink = actualCreature ? layer.creatureMonochromeInk : layer.monochromeInk;
        const uint16_t color = ink ? inkColor : paperColor;
        for (int oy = 0; oy < height; ++oy) {
            for (int ox = 0; ox < width; ++ox) {
                if (layer.alpha[(oy * layer.height / height) * layer.width + ox * layer.width / width] >= 128)
                    display.drawPixel(x + left + ox, y + top + oy, color);
            }
        }
    }
}
void drawAgentGlyph(const char* agentType, int16_t x, int16_t y, int size, const DotSurfaceState* dot=nullptr) {
    if(agentType && !strcmp(agentType,"dot") && dot) {
        DotCompanion::mono(*dot,x,y,size,[](int px,int py,bool dark) { display.drawPixel(px,py,dark ? GxEPD_BLACK : GxEPD_WHITE); });return;
    }
    const auto glyph = CreatureGlyphs::selectAgent(agentType);
    if (!glyph.alpha || size <= 0) return;
    const bool actualCreature = size >= CreatureGlyphs::MIN_MONO_CREATURE_SIZE;
    if (actualCreature && glyph.lightMonoBody) drawFeatureBody(x, y, glyph.alpha, size);
    else drawMask64(x, y, glyph.alpha, size);
    drawAgentFeatures(x, y, glyph.features, glyph.featureCount, size, actualCreature);
}

bool isAwaiting(const char* state) {
    return AgentDeckEink::classifyStatus(state) == AgentDeckEink::StatusKind::Attention;
}

// Shared session-state vocabulary (DESIGN.md §2.7, generated). An unknown
// state reads OFFLINE here, as it always has on paper.
void stateLabel(const char* state, char* out, size_t outLen) {
    AgentState known;
    const char* label = (state != nullptr && SessionState::fromWire(state, known))
        ? SessionState::shortLabel(known) : SessionState::shortLabel(AgentState::DISCONNECTED);
    strncpy(out, label, outLen - 1);
    out[outLen - 1] = '\0';
}

// State marker box: awaiting = solid, processing = diagonal hatch, idle = hollow.
void drawStateMarker(int16_t x, int16_t y, int16_t sz, const char* state) {
    display.drawRect(x, y, sz, sz, inkColor);
    if (isAwaiting(state)) {
        display.fillRect(x, y, sz, sz, inkColor);
    } else if (strcmp(state, "processing") == 0) {
        for (int d = 2; d < sz * 2 - 2; d += 3) {
            int x0 = d < sz ? x + d : x + sz - 1;
            int y0 = d < sz ? y : y + (d - sz + 1);
            int x1 = d < sz ? x : x + d - sz + 1;
            int y1 = d < sz ? y + d : y + sz - 1;
            display.drawLine(x0, y0, x1, y1, inkColor);
        }
    }
}

// ===== Screens =====

bool needsAttention(const RowSnap& r) {
    AgentDeckEink::StatusKind status = AgentDeckEink::classifyStatus(r.state);
    return status == AgentDeckEink::StatusKind::Attention ||
           status == AgentDeckEink::StatusKind::Processing;
}

uint8_t prioritizedSessionOrder(const Snap& s, uint8_t* order) {
    uint8_t n = 0;
    // User input is always the first thing on paper, followed by live work and
    // finally quiet/offline context. Preserve daemon order within each tier.
    for (uint8_t i = 0; i < s.rowCount; i++)
        if (AgentDeckEink::classifyStatus(s.rows[i].state) == AgentDeckEink::StatusKind::Attention)
            order[n++] = i;
    for (uint8_t i = 0; i < s.rowCount; i++)
        if (AgentDeckEink::classifyStatus(s.rows[i].state) == AgentDeckEink::StatusKind::Processing)
            order[n++] = i;
    for (uint8_t i = 0; i < s.rowCount; i++) if (!needsAttention(s.rows[i])) order[n++] = i;
    return n;
}

// Paper Board (DESIGN.md §5.14): only sessions that ask something of the
// reader — input or live work — earn a card. Quiet sessions collapse into one
// line of glyph + name at the foot of the card band, so an idle session never
// takes a working session's space. With nothing active, the quiet sessions get
// the cards back (their last finished work is then the news).
uint8_t activeSessionCount(const Snap& s) {
    uint8_t n = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) if (needsAttention(s.rows[i])) n++;
    return n;
}

bool usesIdleLine(const Snap& s) {
    const uint8_t active = activeSessionCount(s);
    return active > 0 && active < s.rowCount;
}

// "1 need you, 2 working, 3 idle" — counts by state in the reader's words.
// ASCII separators: this line may fall back to the CP437 classic font.
// `activeOnly` drops the quiet categories for panels too narrow for the full line.
void boardCountSummary(const Snap& s, char* out, size_t outLen, bool activeOnly = false) {
    out[0] = '\0';
    uint8_t input = 0, working = 0, idle = 0, offline = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        switch (AgentDeckEink::classifyStatus(s.rows[i].state)) {
            case AgentDeckEink::StatusKind::Attention:  input++; break;
            case AgentDeckEink::StatusKind::Processing: working++; break;
            case AgentDeckEink::StatusKind::Idle:       idle++; break;
            default:                                   offline++; break;
        }
    }
    // Sessions beyond the snapshot's rows are still sessions: count them quiet.
    if (s.totalSessions > s.rowCount) idle += (uint8_t)(s.totalSessions - s.rowCount);
    auto append = [&](uint8_t count, const char* label) {
        if (!count) return;
        size_t used = strlen(out);
        snprintf(out + used, outLen - used, "%s%d %s", used ? ", " : "", count, label);
    };
    append(input, "need you");
    append(working, "working");
    if (!activeOnly) {
        append(idle, "idle");
        append(offline, "offline");
    }
}

void drawBrandHeader(const Snap& s, const AgentDeckEink::Layout& /*layout*/) {
    // Dome-over-deck product mark + wordmark — the same lockup as the
    // menubar icon and app icon silhouette.
    drawAgentDeckMark(12, 4, 56);
    textAt(78, 44, "AgentDeck", &FreeSansBold18pt7b);

    // Link status chip, right-aligned
    const char* link = s.bridgeConnected ? (s.serialUp ? "USB LINK" : "WIFI LINK") : "NO LINK";
    int16_t tw = textWidth(link, &FreeSansBold9pt7b);
    int16_t chipW = tw + 24, chipX = W - 16 - chipW;
    if (s.bridgeConnected) {
        display.fillRoundRect(chipX, 16, chipW, 32, 6, GxEPD_BLACK);
        display.setTextColor(GxEPD_WHITE);
        textAt(chipX + 12, 38, link, &FreeSansBold9pt7b);
        display.setTextColor(inkColor);
    } else {
        display.drawRoundRect(chipX, 16, chipW, 32, 6, GxEPD_BLACK);
        textAt(chipX + 12, 38, link, &FreeSansBold9pt7b);
    }

    const int16_t dotWidth = 0;
    int16_t freeRight = chipX - dotWidth - 14;
    // Session counts by state, left of the chip.
    if (s.totalSessions > 0) {
        // Degrade by dropping the quiet categories, then the font — never by
        // printing over the wordmark on a narrow panel.
        char cnt[112];
        const int16_t available = chipX - dotWidth - 14 - 270;
        const GFXfont* countFont = nullptr;
        for (uint8_t pass = 0; pass < 2 && !countFont; pass++) {
            boardCountSummary(s, cnt, sizeof(cnt), pass == 1);
            if (!cnt[0]) break;
            if (textWidth(cnt, &FreeSans9pt7b) <= available) countFont = &FreeSans9pt7b;
            else if (textWidth(cnt, CLASSIC_FONT) <= available) countFont = CLASSIC_FONT;
        }
        if (countFont) {
            textRight(freeRight, 38, cnt, countFont);
            freeRight -= textWidth(cnt, countFont) + 14;
        }
    }
    if (s.rowCount && s.assistantLine[0] && textWidth(s.assistantLine, CLASSIC_FONT) <= chipX - 284) {
        textAt(270, 54, s.assistantLine, CLASSIC_FONT);
    }
    if (s.bridgeConnected && s.sky.known) {
        char skyLabel[32];
        s.sky.caption(skyLabel, sizeof(skyLabel));
        if (textWidth(skyLabel, CLASSIC_FONT) <= freeRight - 270)
            textAt(270, 38, skyLabel, CLASSIC_FONT);
    }

    // Double rule (print-style)
    display.fillRect(0, 62, W, 2, GxEPD_BLACK);
    display.drawFastHLine(0, 66, W, GxEPD_BLACK);
}

static const char* usageAgentType(UsageRows::Provider p) {
    switch (p) {
        case UsageRows::CLAUDE: return "claude-code";
        case UsageRows::CODEX:  return "codex-cli";
        case UsageRows::ZAI:    return "zai";
        default:                return "antigravity";
    }
}

// Usage table geometry — every provider row shares the same columns, so the
// 5H / 7D (MCP, Luna) gauges line up down the band.
namespace UsageTable {
constexpr int16_t NameX = 14, LabelX = 44, SlotX = 184, TagW = 58, ValueW = 84;
inline int16_t slotW() { return (W - 12 - SlotX) / 2; }
}

// One window: fixed tag column | bar | value, reset countdown underneath.
void drawGaugeBar(int16_t x, int16_t y, const UsageRows::Row& row, int16_t slotW) {
    using namespace UsageTable;
    constexpr int16_t barH = 12;
    const int16_t bx = x + TagW;
    const int16_t barW = max((int16_t)24, (int16_t)(slotW - TagW - ValueW - 8));
    char tag[8]; snprintf(tag, sizeof(tag), "%s", row.label);
    for (char* c = tag; *c; ++c) *c = (char)toupper((unsigned char)*c);
    textAt(x, y + 13, tag, &FreeSansBold9pt7b);
    char val[16]; row.valueText(val, sizeof(val));
    if (row.hasBar()) {
        display.drawRect(bx, y, barW, barH, GxEPD_BLACK);
        display.fillRect(bx + 2, y + 2, (int16_t)((barW - 4) * row.shown() / 100), barH - 4, GxEPD_BLACK);
        textAt(bx + barW + 6, y + 13, val, &FreeSans9pt7b);
    } else {
        // A credit balance has no cap to fill against: the number stands alone
        // where the bar would be, bold like a headline value. "CREDITS" is
        // wider than the tag column, so the value clears the tag, not TagW.
        const int16_t vx = max(bx, (int16_t)(x + textWidth(tag, &FreeSansBold9pt7b) + 8));
        textAt(vx, y + 13, val, &FreeSansBold9pt7b);
    }
    if (row.reset[0]) {
        // Credits are spent until the plan window resets, so name what resets.
        char reset[32]; snprintf(reset, sizeof(reset), row.credits ? "plan resets %s" : "resets %s", row.reset);
        textAt(bx, y + 30, reset, &FreeSans9pt7b);
    }
}

// The provider's plan in the slot a missing window leaves: "PLAN  Pro  until ~7/28".
void drawPlanSlot(int16_t x, int16_t y, const UsageRows::Group& g, int16_t slotW) {
    using namespace UsageTable;
    textAt(x, y + 13, "PLAN", &FreeSansBold9pt7b);
    char plan[48];
    if (g.until[0]) snprintf(plan, sizeof(plan), "%s%suntil %s", g.tier, g.tier[0] ? "  " : "", g.until);
    else snprintf(plan, sizeof(plan), "%s", g.tier);
    char fitted[48]; smartFitText(fitted, sizeof(fitted), plan, slotW - TagW - 8, &FreeSans9pt7b);
    smartTextAt(x + TagW, y + 13, fitted, &FreeSans9pt7b);
}

// Provider row (36px): mark + name, then two aligned slots. A missing window is
// never a "--" placeholder; the plan takes its slot, or — with both windows —
// sits under the provider name.
void drawProviderUsage(int16_t y, const UsageRows::Group& g) {
    using namespace UsageTable;
    drawAgentGlyph(usageAgentType(g.provider), NameX, y + 2, 22);
    char name[24]; snprintf(name, sizeof(name), "%s", g.name());
    for (char* c = name; *c; ++c) *c = (char)toupper((unsigned char)*c);
    textAt(LabelX, y + 13, name, &FreeSansBold9pt7b);
    const bool planSlot = g.hasPlan() && g.rowCount < 2;
    if (g.hasPlan() && !planSlot) {
        char plan[40]; UsageRows::planText(g, plan, sizeof(plan), " ");
        char fitted[40]; smartFitText(fitted, sizeof(fitted), plan, SlotX - LabelX - 8, &FreeSans9pt7b);
        smartTextAt(LabelX, y + 30, fitted, &FreeSans9pt7b);
    }
    for (uint8_t r = 0; r < g.rowCount; r++) drawGaugeBar(SlotX + r * slotW(), y + 2, g.rows[r], slotW());
    if (planSlot) drawPlanSlot(SlotX + g.rowCount * slotW(), y + 2, g, slotW());
}

// Provider usage rows that will actually draw. This count feeds the shared
// geometry engine used by TRMNL 7.5" + XTeink.
static int usageRowCount(const Snap& s) { return s.usageCount; }

static uint8_t dashboardActivityRows(const Snap& s) {
    if (!s.bridgeConnected) return 0;
    // Preserve two readable card rows when several sessions share the page.
    return min(s.tickerCount, (uint8_t)(s.rowCount > 2 ? 2 : Snap::TICKER_ROWS));
}

constexpr int16_t IDLE_LINE_H = 36;

AgentDeckEink::Layout dashboardLayout(const Snap& s) {
    uint8_t activityRows = dashboardActivityRows(s);
    const bool idleLine = usesIdleLine(s);
    AgentDeckEink::Layout layout = AgentDeckEink::makeLayout(AgentDeckEink::LayoutInput{
        W, H,
        68,  // product header + double rule
        0,   // TRMNL 7.5" has no persistent button-hint bar
        36, 28,
        (uint8_t)usageRowCount(s), (uint8_t)(activityRows > 0 ? activityRows + 1 : 0),
        idleLine ? activeSessionCount(s) : s.rowCount, 2,
    });
    if (idleLine && layout.cards.h > IDLE_LINE_H + 96) {
        // The quiet line takes the foot of the card band; cards share the rest.
        layout.cards.h = (int16_t)(layout.cards.h - IDLE_LINE_H);
        layout.cardHeight = (int16_t)((layout.cards.h - (layout.rows - 1) * layout.cardGap) / layout.rows);
    }
    return layout;
}

// Usage + recent-work components are ANCHORED by the shared responsive layout
// (band y/height come from `layout.usage` / `layout.activity`, never from magic
// 800x480 offsets), and X3/X4 consume that same band contract through the
// mirrored geometry header.
//
// Available usage windows divide the remaining row width equally.
void drawUsageFooter(const Snap& s, bool showIdentity, const AgentDeckEink::Layout& layout) {
    if (!layout.usage.empty()) {
        display.fillRect(0, layout.usage.y, W, 2, GxEPD_BLACK);
        int16_t y = layout.usage.y + layout.gap;
        for (uint8_t g = 0; g < s.usageCount; g++, y += 36)
            drawProviderUsage(y, s.usage[g]);
        const bool any = s.usageCount > 0;
        if (!any) textAt(16, y + 16, "usage: waiting for data", &FreeSans9pt7b);
    }

    // AGY subscription chip — smallest possible footprint (classic font,
    // bottom-right corner), only when the daemon resolves the account.
    int16_t agW = 0;
    if (showIdentity) {
        // Searching screen only: build identity (flash verification aid)
        char tag[64];
        snprintf(tag, sizeof(tag), "v%s %.7s", FIRMWARE_VERSION, GIT_SHA);
        textRight(W - layout.pad - agW, H - 6, tag, &FreeSans9pt7b);
    }

    // Recent-work strip — up to TICKER_ROWS milestone timeline rows, newest
    // at the top. UTF-8/한글 safe — Korean prompts previously rendered as
    // "######?". Gated on the live daemon link: a stale timeline line
    // lingering under the "searching…" / no-link screen read as if the daemon
    // were still connected. Only the bottom row shares its width with the AGY
    // chip / identity tag pinned at y≈474.
    if (s.bridgeConnected && s.tickerCount > 0) {
        textAt(layout.pad, layout.activity.y + 16, "RECENT", &FreeSansBold9pt7b);
        constexpr int16_t rowH = 28;
        for (uint8_t i = 0; i < dashboardActivityRows(s); i++) {
            int16_t ty = layout.activity.y + 44 + (int16_t)i * rowH;
            bool bottomRow = (i == dashboardActivityRows(s) - 1);
            textAt(layout.pad, ty, s.tickerTime[i], &FreeSansBold9pt7b);
            char tf[108];
            int16_t textX = layout.pad + 58;
            int16_t maxW = W - textX - layout.pad -
                (bottomRow ? agW + (showIdentity ? 110 : 0) : 0);
            smartFitText(tf, sizeof(tf), s.tickerText[i], maxW, &FreeSans9pt7b);
            smartTextAt(textX, ty, tf, &FreeSans9pt7b);
        }
    }
}

void drawSessionCard(const Snap& s, const RowSnap& r, bool firstAwaiting,
                     int16_t x, int16_t y, int16_t w, int16_t h) {
    bool awaiting = isAwaiting(r.state);
    bool tall = h > 200;

    if (awaiting) {
        display.fillRoundRect(x, y, w, h, 10, GxEPD_BLACK);
        setInk(true);
    } else {
        display.drawRoundRect(x, y, w, h, 10, GxEPD_BLACK);
        display.drawRoundRect(x + 1, y + 1, w - 2, h - 2, 10, GxEPD_BLACK);
        setInk(false);
    }

    // Narrow (3-col) cards get a smaller glyph so text keeps real width —
    // shrinking type is preferred over ellipsizing (user feedback).
    int glyph = tall ? 110 : (w >= 340 ? 72 : 48);
    int16_t gx = x + (w >= 340 ? 16 : 10), gy = y + (h - glyph) / 2;
    if (tall) gy = y + 28;
    drawAgentGlyph(r.agentType, gx, gy, glyph, &s.dot);

    int16_t tx = gx + glyph + (w >= 340 ? 18 : 12);
    int16_t subagentReserve = r.subagentCount > 0 ? 52 : 0;
    int16_t maxTextW = x + w - tx - 12 - subagentReserve;

    // E-ink uses a static miniature orbit so there is no refresh animation or
    // ghosting churn. The parent card remains the only selectable entity.
    if (r.subagentCount > 0) {
        constexpr int8_t ringX[12] = {-12, -10, -6, 0, 6, 10, 12, 10, 6, 0, -6, -10};
        constexpr int8_t ringY[12] = {0, -3, -5, -6, -5, -3, 0, 3, 5, 6, 5, 3};
        int16_t orbitX = x + w - 30;
        int16_t orbitY = y + 19;
        for (uint8_t i = 0; i < 12; i += 2) {
            display.drawPixel(orbitX + ringX[i], orbitY + ringY[i], inkColor);
        }
        display.drawLine(orbitX, orbitY, orbitX + 12, orbitY, inkColor);
        display.fillCircle(orbitX + 12, orbitY, 2, inkColor);
        char count[6];
        snprintf(count, sizeof(count), "%u", (unsigned)r.subagentCount);
        textRight(x + w - 8, y + 38, count, CLASSIC_FONT);
    }

    // Project name — ASCII gets the bold cascade; 한글 names render via the
    // unifont path (previously mangled to '#' runs by the ASCII sanitizer)
    const char* rawName = r.name[0] ? r.name : "(unnamed)";
    char fitted[64];
    int16_t ny = y + (tall ? 52 : 32);
    if (isAsciiOnly(rawName)) {
        const GFXfont* nameFont = tall
            ? fitCascade(fitted, sizeof(fitted), rawName, maxTextW, &FreeSansBold18pt7b, &FreeSansBold12pt7b)
            : fitCascade(fitted, sizeof(fitted), rawName, maxTextW, &FreeSansBold12pt7b, &FreeSansBold9pt7b);
        textAt(tx, ny, fitted, nameFont);
    } else {
        smartFitText(fitted, sizeof(fitted), rawName, maxTextW, &FreeSansBold12pt7b);
        smartTextAt(tx, ny, fitted, &FreeSansBold12pt7b);
    }

    // State line: marker + label (+ current tool while processing). Session
    // age was dropped here — elapsedSec is time since session START, and
    // "IDLE · 54m" read as 54 minutes of idling, which it never meant.
    char label[16]; stateLabel(r.state, label, sizeof(label));
    int16_t sy = ny + (tall ? 36 : 26);
    drawStateMarker(tx, sy - 11, 12, r.state);
    // Line 2 is the marker plus what the session is doing right now; the
    // marker already says "working" and the header counts states, so the word
    // appears only when there is no live activity (or the session waits on
    // the reader). A 2x2 card on the 480px panel holds three text lines, and
    // this keeps the third for the work summary. Live text stays on the
    // full-size font: sharing a line with the state word pushed long activity
    // down the fit cascade into the unreadable CP437 classic font.
    const char* live = (!awaiting && r.activity[0]) ? r.activity
        : ((!awaiting && r.tool[0]) ? r.tool : nullptr);
    if (live) {
        char lf[156];
        smartFitText(lf, sizeof(lf), live, maxTextW - 20, &FreeSans9pt7b);
        smartTextAt(tx + 20, sy, lf, &FreeSans9pt7b);
    } else {
        textAt(tx + 20, sy, label, &FreeSansBold9pt7b);
    }

    // Detail: awaiting question (wrapped) or the TIMELINE-grade work summary.
    int16_t dy = sy + 24;
    if (awaiting && r.question[0]) {
        // wrap up to 2 lines on short cards — UTF-8/한글 safe. A tall card is
        // mostly empty under a 9 pt question, and the question is the reason
        // the card took the panel: set it in 12 pt bold and give it the lines
        // that fit above the options and the model tag.
        const bool showsOptions = strcmp(r.agentType,"dot") && firstAwaiting && s.optionCount > 0 && tall;
        const auto questionLayout = AgentDeckEink::tallQuestionLayout(h, showsOptions ? s.optionCount : 0);
        const GFXfont* questionFont = tall && questionLayout.large ? &FreeSansBold12pt7b : &FreeSans9pt7b;
        const int16_t questionLineH = tall ? questionLayout.lineHeight : 20;
        int maxLines = h >= 130 ? 2 : 1;
        if (tall) {
            dy = y + questionLayout.baseline;
            maxLines = questionLayout.lines;
        }
        const char* p = r.question;
        for (int line = 0; line < maxLines && *p && dy < y + h - 8; line++) {
            char buf[112];
            size_t n = strlen(p);
            size_t take = n < sizeof(buf) - 1 ? n : sizeof(buf) - 1;
            take = utf8Boundary(p, take);
            while (take > 0) {
                strncpy(buf, p, take); buf[take] = '\0';
                if (smartWidth(buf, questionFont) <= maxTextW) break;
                // back off to previous space if any, else previous UTF-8 char
                size_t sp = take - 1;
                while (sp > 0 && p[sp] != ' ') sp--;
                take = sp > 0 ? sp : utf8Boundary(p, take - 1);
            }
            strncpy(buf, p, take); buf[take] = '\0';
            smartTextAt(tx, dy, buf, questionFont);
            p += take;
            while (*p == ' ') p++;
            dy += questionLineH;
        }
        // Options (focused/global) on the first awaiting card
        if (showsOptions) {
            for (uint8_t i = 0; i < s.optionCount && dy < y + h - 10; i++) {
                char opt[48], oa[40];
                ascii(oa, sizeof(oa), s.options[i]);
                snprintf(opt, sizeof(opt), "%d) %s", i + 1, oa);
                char of[52];
                fitText(of, sizeof(of), opt, maxTextW, &FreeSans9pt7b);
                textAt(tx, dy, of, &FreeSans9pt7b);
                dy += 20;
            }
        }
    } else if (r.work[0] && dy < y + h - 8) {
        // TIMELINE work summary ("HH:MM · task · text") gets up to TWO wrapped
        // lines (same font on both) — this line is the point of the card, so
        // give it room. UTF-8/한글 safe. The live activity one-liner is NOT
        // repeated here (it already rides the state line above).
        bool roomFor2 = dy + 20 < y + h - 6;
        if (roomFor2) drawWrapped2(tx, dy, dy + 20, maxTextW, r.work, &FreeSans9pt7b);
        else {
            char af[156];
            smartFitText(af, sizeof(af), r.work, maxTextW, &FreeSans9pt7b);
            smartTextAt(tx, dy, af, &FreeSans9pt7b);
        }
    }
    // No work summary yet: the card says nothing rather than filler copy
    // ("Working. Waiting for the next update.") — the state line already
    // carries the state, and paper keeps whatever it prints (DESIGN.md §5.14).

    // Model tag bottom-right on every card — narrow cards drop to the
    // classic font instead of losing the model entirely.
    if (r.model[0] && h >= 110) {
        char m[32]; ascii(m, sizeof(m), r.model);
        char mf[36];
        const GFXfont* modelFont = w >= 340
            ? fitCascade(mf, sizeof(mf), m, w - glyph - 60, &FreeSans9pt7b, CLASSIC_FONT)
            : fitCascade(mf, sizeof(mf), m, w - 24, CLASSIC_FONT, nullptr);
        textRight(x + w - 12, y + h - 10, mf, modelFont);
    }

    setInk(false);
}

// One line at the foot of the card band: active sessions that did not fit a
// card (named as a count), then each quiet session as glyph + name until the
// width runs out, then "+N".
void drawIdleLine(const Snap& s, const AgentDeckEink::Layout& layout,
                  const uint8_t* order, uint8_t nOrder, uint8_t activeHidden) {
    const int16_t top = (int16_t)(layout.cards.bottom() + layout.gap / 2);
    const int16_t baseline = (int16_t)(top + 25);
    const int16_t right = (int16_t)(layout.cards.x + layout.cards.w);
    int16_t x = layout.cards.x;
    display.drawFastHLine(layout.cards.x, top + 2, layout.cards.w, GxEPD_BLACK);
    if (activeHidden > 0) {
        char more[24];
        snprintf(more, sizeof(more), "+%u ACTIVE", (unsigned)activeHidden);
        textAt(x, baseline, more, &FreeSansBold9pt7b);
        x = (int16_t)(x + textWidth(more, &FreeSansBold9pt7b) + 18);
    }
    textAt(x, baseline, "IDLE", &FreeSansBold9pt7b);
    x = (int16_t)(x + textWidth("IDLE", &FreeSansBold9pt7b) + 14);
    uint8_t drawn = 0, quiet = 0;
    for (uint8_t k = 0; k < nOrder; k++) if (!needsAttention(s.rows[order[k]])) quiet++;
    for (uint8_t k = 0; k < nOrder; k++) {
        const RowSnap& r = s.rows[order[k]];
        if (needsAttention(r)) continue;
        const char* name = r.name[0] ? r.name : "(unnamed)";
        char fitted[48];
        smartFitText(fitted, sizeof(fitted), name, 170, &FreeSans9pt7b);
        const int16_t itemW = (int16_t)(22 + 6 + smartWidth(fitted, &FreeSans9pt7b));
        const bool last = drawn + 1 == quiet;
        if (x + itemW > right - (last ? 0 : 44)) break;
        drawAgentGlyph(r.agentType, x, baseline - 18, 22, &s.dot);
        smartTextAt((int16_t)(x + 28), baseline, fitted, &FreeSans9pt7b);
        x = (int16_t)(x + itemW + 18);
        drawn++;
    }
    if (drawn < quiet) {
        char rest[12];
        snprintf(rest, sizeof(rest), "+%u", (unsigned)(quiet - drawn));
        textAt(x, baseline, rest, &FreeSansBold9pt7b);
    }
}

// Scale task marks directly from flash. Local desktop portraits carry an
// eight-byte silhouette instead of a live pointer into the transport snapshot.
void drawAssistantCards(const Snap& s, int16_t left, int16_t width, int16_t centerY,
                        int16_t moreY, bool small = false) {
    const int scale = small ? 1 : 2;
    const int16_t mid = left + width / 2;
    const int16_t gap = min(152, width / 4);
    const auto* nameFont = small ? &FreeSansBold9pt7b : &FreeSansBold12pt7b;
    for (uint8_t i = 0; i < s.assistantCount; ++i) {
        const auto id = s.assistantIds[i];
        const int16_t x = s.assistantCount == 1 ? mid : mid + (i ? gap : -gap);
        const bool mark = id >= Assistants::ExternalBase && id < Assistants::ExternalBase + Assistants::MarkCount;
        const int16_t top = centerY - (small ? 40 : 69);
        if (mark) {
            const auto* mask = ExternalTaskArt::paper[id - Assistants::ExternalBase];
            for (int p = 0; p < 1024; ++p) {
                if (mask[p >> 3] & (128 >> (p & 7))) {
                    display.fillRect(x + (p % 32 - 16) * scale, top + (p / 32) * scale, scale, scale, inkColor);
                }
            }
        } else if (s.assistantInk[i]) {
            const int cell = 32 * scale / Assistants::Side;
            for (int p = 0; p < Assistants::TileBytes; ++p) {
                if ((s.assistantInk[i] >> p) & 1)
                    display.fillRect(x + (p % Assistants::Side - Assistants::Side / 2) * cell,
                                     top + (p / Assistants::Side) * cell, cell, cell, inkColor);
            }
        }
        const char* name = Assistants::Peer::nameOf(id);
        const auto phase = s.assistantPhases[i];
        const char* label = mark && phase == Assistants::Unknown ? "Unknown" : Assistants::Peer::labelOf(phase);
        const int16_t y = centerY + (mark || s.assistantInk[i] ? (small ? 13 : 24) : -5);
        textAt(x - textWidth(name, nameFont) / 2, y, name, nameFont);
        textAt(x - textWidth(label, &FreeSans9pt7b) / 2, y + (small ? 22 : 26), label, &FreeSans9pt7b);
    }
    if (s.moreAssistants) {
        char extra[8];
        snprintf(extra, sizeof(extra), "+%u", unsigned(s.moreAssistants));
        textRight(left + width - (small ? 14 : 20), moreY, extra, &FreeSansBold9pt7b);
    }
}

void drawSessionGrid(const Snap& s, const AgentDeckEink::Layout& layout) {
    if (s.rowCount == 0) {
        // Empty state — connected but no sessions
        const int16_t centerY = layout.cards.y + layout.cards.h / 2;
        if (s.assistantCount && layout.cards.h >= 150) {
            drawAssistantCards(s, 0, W, centerY, layout.cards.y + 26);
            return;
        }
        drawAgentDeckMark(W / 2 - 36, centerY - 82, 72);
        const char* heading = s.assistantCount ? Assistants::heading(s.assistantIds, s.assistantCount) : "no active sessions";
        textAt(W / 2 - textWidth(heading, &FreeSansBold12pt7b) / 2, centerY + 24, heading, &FreeSansBold12pt7b);
        const char* hint = s.assistantLine[0] ? s.assistantLine : "start claude / codex / opencode in a workspace";
        const GFXfont* font = textWidth(hint, &FreeSans9pt7b) <= W - 32 ? &FreeSans9pt7b : CLASSIC_FONT;
        textAt(W / 2 - textWidth(hint, font) / 2, centerY + 54, hint, font);
        return;
    }

    // Partition: attention (awaiting/processing) ahead of idle, daemon order
    // preserved within each group. Shared geometry decides whether this panel
    // can show 1/2/3 columns and how many readable rows fit.
    uint8_t order[MAX_ROWS];
    uint8_t nOrder = prioritizedSessionOrder(s, order);

    uint8_t nCards = nOrder < layout.capacity ? nOrder : layout.capacity;

    int firstAwaitingIdx = -1;
    for (uint8_t k = 0; k < nCards; k++) {
        if (isAwaiting(s.rows[order[k]].state)) { firstAwaitingIdx = order[k]; break; }
    }

    const bool idleLine = usesIdleLine(s);
    const uint8_t active = activeSessionCount(s);
    if (idleLine && nCards > active) nCards = active;

    for (uint8_t k = 0; k < nCards; k++) {
        AgentDeckEink::Rect card = layout.card(k);
        drawSessionCard(s, s.rows[order[k]], (int)order[k] == firstAwaitingIdx,
                        card.x, card.y, card.w, card.h);
    }
    if (idleLine) drawIdleLine(s, layout, order, nOrder, (uint8_t)(active - nCards));
}

// ===== Paper faces =====
// A face is a different information contract, not a visual theme. The push
// TRMNL 7.5" exposes DECISION, DIGEST, GLANCE and ROSTER (plus its AQUARIUM
// page). Pull-default readers expose the
// durable GLANCE/DIGEST/ROSTER base set. DECISION and ANSWER become eligible
// only while a physical action has opened an eight-minute interactive lease.
// ANSWER stays in the contract (the voice-turn receipt) but no board admits it
// until a capture path exists, so it has no face value here.
enum class PaperFace : uint8_t { Glance, Decision, Digest, Roster, Aquarium };
PaperFace lastPaintedFace = PaperFace::Glance;
uint8_t lastAquariumAttention = 0;

PaperFace renderFace = PaperFace::Glance;
PaperFace manualFace = PaperFace::Glance;
#if defined(AGENTDECK_EPD47_UI)
AgentDeckEpd47::Page epd47Page = AgentDeckEpd47::Page::Home;
// Post-interaction anti-ghost sweep (see epd47_refresh_policy.h). 12s of touch
// silence: longer than the gap between taps in one session, well under the
// 60s ambient interval — chosen, not measured.
constexpr uint32_t EPD47_POST_TOUCH_SWEEP_QUIET_MS = 12000;
uint32_t epd47LastTouchMs = 0;
bool epd47PostTouchSweepDue = false;
uint32_t epd47PageHoldUntilMs = 0;
AgentDeckEpd47::Page lastPhysicalEpd47Page = AgentDeckEpd47::Page::Home;
bool physicalEpd47PageReady = false;
// Reused identity buffers bind taps to the rows actually painted, not a reordered snapshot.
char epd47FocusedId[32] = {};
char epd47PaintedRows[7][32] = {};
uint8_t epd47HomeSelection = 0;
uint8_t epd47DecisionSelection = 0;
uint32_t epd47SelectionDecisionHash = 0;
#if defined(BOARD_LILYGO_EPD47)
uint32_t epd47DecisionButtonDownMs = 0;
bool epd47DecisionButtonTracking = false;
#endif
#endif
#if defined(AGENTDECK_NM_UI)
uint8_t nmDecisionSelection = 0;
uint32_t nmSelectionDecisionHash = 0;
#endif
#if defined(AGENTDECK_TRMNL_75_UI)
uint8_t inkDecisionSelection = 0;
uint32_t inkSelectionDecisionHash = 0;
#endif
#if defined(BOARD_NM_EPD_420)
// Used only to bypass the ambient content gate for meaningful face/link/count
// transitions. It does not enable any partial waveform.
PaperFace lastPhysicalFace = PaperFace::Glance;
bool physicalFaceReady = false;
uint8_t lastPhysicalAttention = 0;
uint8_t lastPhysicalWorking = 0;
// Settled-count bypass. The ambient floor exists because turn churn makes the
// working count flap every few seconds, and every admitted NM repaint is a
// 13 s full tri-color cycle — but the glance face's whole content IS these
// counts, and a number that stays wrong for 15 minutes reads as a frozen
// panel. A changed count that HOLDS for AgentDeckNm::COUNT_SETTLE_MS is a real
// state shift and earns the repaint; a flap never settles and stays coalesced.
uint8_t nmPendingAttention = 255;
uint8_t nmPendingWorking = 255;
uint32_t nmCountStableSinceMs = 0;
#endif
uint32_t faceHoldUntilMs = 0;
uint32_t interactiveLeaseUntilMs = 0;
uint32_t suppressedDecisionHash = 0;
uint32_t lastDecisionHash = 0;

constexpr uint32_t FACE_HOLD_MS = 8UL * 60UL * 1000UL;

#if defined(AGENTDECK_EPD47_UI)
bool epd47TouchAvailable() {
#if defined(BOARD_LILYGO_EPD47)
    return Input::touchReady();
#elif defined(BOARD_SIM_EPD47_NOTOUCH)
    // Second preview env for the degraded unit: a T5 4.7 whose touch FPC is not
    // seated in P6 answers nothing on the I2C sweep, and the GPIO21 tab-cycle
    // grammar is what its user sees. Kept renderable so that fallback is
    // reviewed rather than assumed.
    return false;
#else
    // The owned unit's GT911 answers at 0x5D (measured 2026-08-30, after its
    // touch FPC was reseated in P6). The default preview therefore renders the
    // touch grammar, which is what ships.
    return true;
#endif
}
#endif

// Every e-ink board AgentDeck ships today is continuously reachable: none has
// a sleep path, so none can promise less than push. The pull face set (DECISION
// only inside a physical-wake lease) is the contract for a board that actually
// sleeps; until one does, gating DECISION behind a key press only hid a real
// question from a panel that was awake and connected the whole time.
// AGENTDECK_EINK_PULL_MODE is where such a board will opt back in.
bool interactiveLeaseActive(uint32_t now) {
#if defined(AGENTDECK_EINK_PULL_MODE)
    return interactiveLeaseUntilMs != 0 &&
           (int32_t)(interactiveLeaseUntilMs - now) > 0;
#else
    (void)now;
    return true;
#endif
}

const char* faceName(PaperFace face) {
    switch (face) {
        case PaperFace::Decision: return "DECISION";
        case PaperFace::Digest:   return "DIGEST";
        case PaperFace::Roster:   return "ROSTER";
        case PaperFace::Aquarium: return "AQUARIUM";
        default:                  return "GLANCE";
    }
}

// Red exists only on the tri-color NM glass. Gate on the UI variant, NOT on
// BOARD_NM_EPD_420: the host simulator builds this face under BOARD_SIM_NM and
// would otherwise render every red decision as black, silently — which is how
// the red placement went unreviewed for the whole life of the surface.
uint16_t accentColor() {
#if defined(AGENTDECK_NM_UI)
    return GxEPD_RED;
#else
    return GxEPD_BLACK;
#endif
}

int primarySession(const Snap& s, AgentDeckEink::StatusKind wanted) {
    for (uint8_t i = 0; i < s.rowCount; i++)
        if (AgentDeckEink::classifyStatus(s.rows[i].state) == wanted) return i;
    return -1;
}

int primarySession(const Snap& s) {
    int i = primarySession(s, AgentDeckEink::StatusKind::Attention);
    if (i >= 0) return i;
    i = primarySession(s, AgentDeckEink::StatusKind::Processing);
    if (i >= 0) return i;
    i = primarySession(s, AgentDeckEink::StatusKind::Idle);
    return i >= 0 ? i : (s.rowCount ? 0 : -1);
}

uint32_t displayedDecisionHash = 0;
// UI-task-owned fixed storage (~484 bytes); retained until the next frame is
// admitted, so a late key cannot answer a different request with similar text.
AgentDeckEink::Decision displayedDecision;

uint32_t decisionHash(const Snap& s) {
    uint32_t h = 2166136261u;
    h = fnvStr(h, s.decision.request.id);
    h = fnvStr(h, s.decision.request.requestId);
    h = fnvStr(h, s.decision.request.question);
    h = fnv(h, &s.decision.ready, sizeof(s.decision.ready));
    for (unsigned i = 0; i < s.decision.request.count; ++i) {
        h = fnvStr(h, s.decision.request.options[i].label);
        h = fnv(h, &s.decision.request.options[i].index, sizeof(s.decision.request.options[i].index));
    }
    for (uint8_t i = 0; i < s.rowCount; i++) {
        if (!isAwaiting(s.rows[i].state)) continue;
        h = fnvStr(h, s.rows[i].id);
        h = fnvStr(h, s.rows[i].name);
        h = fnvStr(h, s.rows[i].state);
        h = fnvStr(h, s.rows[i].question);
    }
    for (uint8_t i = 0; i < s.optionCount; i++) h = fnvStr(h, s.options[i]);
    return h;
}

bool sendDecisionSelection(const Snap& s, uint8_t selection) {
    const int awaiting = primarySession(s, AgentDeckEink::StatusKind::Attention);
    if (awaiting < 0 || !strcmp(s.rows[awaiting].agentType,"dot") || s.optionCount == 0 || selection >= s.optionCount ||
        !displayedDecisionHash || decisionHash(s) != displayedDecisionHash) return false;
    // One UI task composes commands. Reuse this 320-byte buffer rather than
    // adding it to the render task's bounded stack or allocating on each press.
    static char command[Net::OUTBOUND_MAX_LEN];
    if (!AgentDeckEink::decisionCommand(displayedDecision, s.decision, selection,
                                      command, sizeof(command))) return false;
    Net::queueOutbound(command);
    return true;
}

uint32_t paperHash(const Snap& s, PaperFace face) {
    uint32_t h = 2166136261u;
    h = fnv(h, &face, sizeof(face));
    const uint8_t dotCode = s.dot.effectiveCode(millis());
    h = fnv(h, &s.dot.configured, sizeof(s.dot.configured));
    if (s.assistantLine[0]) {
        h = fnvStr(h, s.assistantLine);
        if (!s.rowCount) h = fnv(h, s.assistantInk, sizeof(s.assistantInk));
    }
    if (s.dot.configured) {
        h = fnv(h, &dotCode, sizeof(dotCode)); h = fnvStr(h, s.dot.relation);
        if (s.dot.custom) h = fnv(h, s.dot.rgba, sizeof(s.dot.rgba));
    }
    h = fnv(h, &s.bridgeConnected, sizeof(s.bridgeConnected));
    h = fnv(h, &s.pairingRequired, sizeof(s.pairingRequired));
    h = fnv(h, &s.rowCount, sizeof(s.rowCount));
#if defined(AGENTDECK_EPD47_UI)
    if (face == PaperFace::Glance) h = fnv(h, &epd47Page, sizeof(epd47Page));
#endif
    if (face == PaperFace::Aquarium) {
        if (s.bridgeConnected) h = fnv(h, &s.sky, sizeof(s.sky));
        // Only the footer is dynamic. Tool strings, ticker and reset countdowns
        // cannot repaint the plate or spend a panel cleanup cycle.
        h = fnv(h, &s.totalSessions, sizeof(s.totalSessions));
        h = fnv(h, &s.usageStale, sizeof(s.usageStale));
        if (!s.bridgeConnected) return h;
        uint8_t working = 0, attention = 0;
        for (uint8_t i = 0; i < s.rowCount; i++) {
            const auto status = AgentDeckEink::classifyStatus(s.rows[i].state);
            if (status == AgentDeckEink::StatusKind::Processing) working++;
            if (status == AgentDeckEink::StatusKind::Attention) attention++;
        }
        h = fnv(h, &working, sizeof(working));
        h = fnv(h, &attention, sizeof(attention));
        if (s.usageStale) return h;
        const float values[] = {s.fiveH, s.sevenD, s.codexP, s.codexS, s.zaiP, s.zaiS};
        for (float value : values) { const int percent = (int)value; h = fnv(h, &percent, sizeof(percent)); }
        if (const char* credits = codexCreditsText(s)) h = fnvStr(h, credits);
        return fnv(h, &s.zaiIsMcp, sizeof(s.zaiIsMcp));
    }
    if (face == PaperFace::Decision) return fnv(h, &lastDecisionHash, sizeof(lastDecisionHash));
    if (face == PaperFace::Roster) return contentHash(s);
    if (face == PaperFace::Digest) {
        for (uint8_t i = 0; i < s.tickerCount; i++) {
            h = fnvStr(h, s.tickerTime[i]);
            h = fnvStr(h, s.tickerText[i]);
        }
        return h;
    }
    // GLANCE deliberately ignores live tool/activity churn. It changes only on
    // session state, durable milestone, counts, or integer usage movement.
    for (uint8_t i = 0; i < s.rowCount; i++) {
        h = fnvStr(h, s.rows[i].name);
        h = fnvStr(h, s.rows[i].state);
        h = fnvStr(h, s.rows[i].work);
        // A waiting session's line IS its question, and a new question can
        // arrive without the state changing. Durable, so it earns a repaint.
        h = fnvStr(h, s.rows[i].question);
        h = fnvStr(h, s.rows[i].agentType);
    }
    int fh = (int)s.fiveH, sd = (int)s.sevenD, cp = (int)s.codexP, cs = (int)s.codexS;
    h = fnv(h, &fh, sizeof(fh)); h = fnv(h, &sd, sizeof(sd));
    h = fnv(h, &cp, sizeof(cp)); h = fnv(h, &cs, sizeof(cs));
    return hashUsage(h, s, false);
}

int drawParagraph(int16_t x, int16_t y, int16_t maxW, int16_t lineH,
                  int maxLines, const char* text, const GFXfont* font) {
    if (!text || !text[0]) return 0;
    const char* p = text;
    int lines = 0;
    while (*p && lines < maxLines) {
        // A newline in the text is a line break. Left in, the U8g2 (Korean)
        // path honours it itself — back to x=0 one font-height down — and the
        // next wrapped line was drawn over it (seen on TRMNL's old ANSWER face).
        while (*p == ' ' || *p == '\n' || *p == '\r') p++;
        if (!*p) break;
        const char* nl = strpbrk(p, "\r\n");
        size_t remain = nl ? (size_t)(nl - p) : strlen(p);
        size_t take = remain < 180 ? remain : utf8Boundary(p, 179);
        char line[184];
        while (take > 1) {
            memcpy(line, p, take); line[take] = '\0';
            if (smartWidth(line, font) <= maxW) break;
            take = utf8Boundary(p, take - 1);
        }
        if (take < remain) {
            size_t space = take;
            while (space > 0 && p[space] != ' ') space--;
            if (space > take / 2) take = space;
        }
        if (lines == maxLines - 1 && (take < remain || nl)) {
            // Last line with more to say: the rest, flattened, with an ellipsis.
            smartFitText(line, sizeof(line), p, maxW, font);
            smartTextAt(x, y + lines * lineH, line, font);
            return lines + 1;
        }
        memcpy(line, p, take); line[take] = '\0';
        smartTextAt(x, y + lines * lineH, line, font);
        p += take;
        lines++;
    }
    return lines;
}

void drawPaperHeader(const Snap& s, PaperFace face) {
    const int16_t pad = W <= 420 ? 12 : 20;
    const int16_t headerH = W <= 420 ? 48 : 62;
    // Red is a SEMANTIC ink, not decoration (DESIGN.md rule 4). The tri-color
    // waveform is already paid for on every NM repaint, so red costs nothing
    // extra — which is exactly why it must be spent on the one thing the user
    // has to act on rather than on a permanent rail. A panel whose header is
    // always red says nothing when something actually needs attention.
    const bool needsUser =
        face == PaperFace::Decision ||
        primarySession(s, AgentDeckEink::StatusKind::Attention) >= 0;
    const uint16_t accent = needsUser ? accentColor() : GxEPD_BLACK;
    display.fillRect(0, 0, W, W <= 420 ? 7 : 9, accent);
    drawAgentDeckMark(pad, 10, W <= 420 ? 30 : 40);
    // GLANCE is an internal arbitration state, not product-facing navigation.
    // The resting page keeps the product name; alternate pages name the
    // durable thing the user deliberately opened.
    const char* title = face == PaperFace::Glance ? "AgentDeck" : faceName(face);
    textAt(pad + (W <= 420 ? 40 : 54), W <= 420 ? 36 : 46,
           title, W <= 420 ? &FreeSansBold12pt7b : &FreeSansBold18pt7b);
    // Link state is exception-based: a healthy link says nothing (SYNCED was
    // permanent chrome answering a question nobody asked), and OFFLINE is the
    // one word that earns the accent ink — a dead link is the thing the user
    // must act on. The Swift preview has drawn it this way all along.
    if (!s.bridgeConnected) {
        InkScope ink(accentColor());
        textRight(W - pad, W <= 420 ? 34 : 42, "OFFLINE",
                  W <= 420 ? CLASSIC_FONT : &FreeSansBold9pt7b);
#if defined(AGENTDECK_NM_UI)
    } else if (W <= 420) {
        // The NM's header corner is otherwise empty chrome; it carries the
        // freshness band on every face, because a 13 s full cycle is what
        // makes "is this current?" a real question on this panel.
        drawFreshness(s, W - pad, 34, &FreeSans9pt7b);
#endif
    } else if (W > 420 && face == PaperFace::Glance && s.assistantLine[0] &&
               textWidth(s.assistantLine, CLASSIC_FONT) <= W - pad - 270) {
        textRight(W - pad, 42, s.assistantLine, CLASSIC_FONT);
    } else if (W > 420 && face == PaperFace::Glance && s.sky.known) {
        char caption[32];
        s.sky.caption(caption, sizeof(caption));
        if (textWidth(caption, &FreeSans9pt7b) < W / 2)
            textRight(W - pad, 42, caption, &FreeSans9pt7b);
    } else if (W > 420 && face != PaperFace::Glance && s.totalSessions > 0) {
        // A held page (DECISION, DIGEST) still says what the other
        // sessions are doing, so a held page never hides that
        // someone now needs the reader.
        char counts[72];
        boardCountSummary(s, counts, sizeof(counts));
        InkScope ink(needsUser ? accentColor() : GxEPD_BLACK);
        textRight(W - pad, 42, counts, &FreeSansBold9pt7b);
    }
    display.drawFastHLine(pad, headerH, W - pad * 2, GxEPD_BLACK);
}

// labelW is the gutter reserved for `label` at the classic 6px font. The
// default fits three characters; the QUEUE rail passes a wider one because its
// labels name the provider AND the window ("CLA 5H"), and a label that overruns
// the gutter is drawn straight through the bar.
void drawMiniUsage(int16_t x, int16_t y, int16_t w, const char* label, float pct,
                   int16_t labelW = 28) {
    {
        InkScope ink(EINK_INK_MUTED);
        textAt(x, y + 10, label, CLASSIC_FONT);
    }
    const int16_t bx = x + labelW;
    const int16_t bw = w - labelW - 32;
    display.fillRect(bx + 2, y + 2, bw - 4, 7, EINK_INK_TINT);
    display.drawRect(bx, y, bw, 11, EINK_INK_RULE);
    if (pct >= 0) {
        int fill = (int)((bw - 4) * min(100.0f, max(0.0f, pct)) / 100.0f);
        // A nearly exhausted window is the one gauge state the user must act
        // on, so it takes the semantic accent (red on the tri-color glass;
        // collapses to black everywhere else — DESIGN.md rule 4).
        display.fillRect(bx + 2, y + 2, fill, 7,
                         UsageSeverity::level(pct) == UsageSeverity::Critical ? accentColor() : GxEPD_BLACK);
    }
    char value[10]; snprintf(value, sizeof(value), pct >= 0 ? "%d%%" : "--", (int)pct);
    textRight(x + w, y + 10, value, CLASSIC_FONT);
}

// drawMiniUsage's row for a reading with no cap (the Codex credit balance):
// same label and value columns, no bar — a fill would be invented.
void drawMiniText(int16_t x, int16_t y, int16_t w, const char* label, const char* value) {
    {
        InkScope ink(EINK_INK_MUTED);
        textAt(x, y + 10, label, CLASSIC_FONT);
    }
    textRight(x + w, y + 10, value, CLASSIC_FONT);
}

#if defined(AGENTDECK_EPD47_UI)
void epd47Counts(const Snap& s, uint8_t& attention, uint8_t& processing) {
    attention = 0;
    processing = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const auto kind = AgentDeckEink::classifyStatus(s.rows[i].state);
        if (kind == AgentDeckEink::StatusKind::Attention) attention++;
        else if (kind == AgentDeckEink::StatusKind::Processing) processing++;
    }
}

AgentDeckEpd47::Page epd47AutomaticPage(const Snap& s) {
    uint8_t attention, processing;
    epd47Counts(s, attention, processing);
    return AgentDeckEpd47::automaticPage(attention, processing);
}

// Tab strip geometry. SHARED with the touch hit test below — these used to be a
// local constexpr in the renderer and three bare literals in the tap handler,
// which is a silent mis-hit waiting for the first time either moves. tabX
// clears the 18pt AgentDeck wordmark; the strip must also end before the
// right-aligned link label.
constexpr int16_t EPD47_HEADER_H = 76;
constexpr int16_t EPD47_TAB_X = 330;
constexpr int16_t EPD47_TAB_W = 136;
constexpr int16_t EPD47_TAB_TOP = 8;
constexpr int16_t EPD47_TAB_BOTTOM = 76;
constexpr uint8_t EPD47_TAB_COUNT = 3;

void drawEp47Chrome(const Snap& s, AgentDeckEpd47::Page selected) {
    constexpr int16_t tabX = EPD47_TAB_X;
    constexpr int16_t tabW = EPD47_TAB_W;
    constexpr int16_t headerH = EPD47_HEADER_H;
    display.fillRect(0, 0, W, 8, GxEPD_BLACK);
    drawAgentDeckMark(20, 14, 38);
    textAt(72, 45, "AgentDeck", &FreeSansBold18pt7b);

    // One tab: LIMITS from the resting home, HOME from anywhere else. None
    // while offline — there is nothing behind it.
    if (s.bridgeConnected) {
        const bool atHome = selected == AgentDeckEpd47::Page::Home && renderFace == PaperFace::Glance;
        display.drawRoundRect(EPD47_TAB_X, 14, EPD47_TAB_W, 48, 4, GxEPD_BLACK);
        textAt(EPD47_TAB_X + (atHome ? 18 : 24), 45, atHome ? "LIMITS" : "HOME", &FreeSansBold12pt7b);
    }
    // Exception-based, like the paper header: silence means healthy. A live
    // link instead says what the sessions are doing, non-zero counts only.
    if (!s.bridgeConnected) {
        textRight(W - 20, 38, "OFFLINE", &FreeSansBold9pt7b);
    } else if (s.totalSessions > 0) {
        char counts[72];
        boardCountSummary(s, counts, sizeof(counts));
        if (textWidth(counts, &FreeSansBold9pt7b) > W - 20 - (EPD47_TAB_X + EPD47_TAB_W + 24))
            boardCountSummary(s, counts, sizeof(counts), true);
        textRight(W - 20, 38, counts, &FreeSansBold9pt7b);
    }
    {
        // Under the counts on every page, including DECISION and OFFLINE.
        InkScope ink(EINK_INK_MUTED);
        drawFreshness(s, W - 20, 62, &FreeSans9pt7b);
    }
    display.drawFastHLine(20, headerH, W - 40, EINK_INK_RULE);
}

void drawEp47Footer(const Snap& s, int16_t y = 492) {
    display.drawFastHLine(20, y - 14, W - 40, EINK_INK_RULE);
    // No arbitration chrome. "HELD / 8m · QUEUE READY" narrated the page
    // arbiter's internal state — a question nobody asked — and collided with
    // the event ticker beside it. The footer carries content: up to two
    // timeline rows, and the one capability hint that changes what a user
    // does with their hands. The first row shares its width with that hint;
    // the second gets the full span.
    // Full ink, bold, and honest metrics. The band is 62px on a 540px panel:
    // two 12pt lines measured as overlapping (Korean glyphs run taller than
    // the Latin ascent) with the second line's descenders touching the panel
    // edge. Bold 9pt in full black is the same weight the QUEUE state column
    // reads at across a desk, and two lines of it fit with real gaps —
    // baselines 498/520 leave the rule (478) and the edge (540) alone.
    const bool spacious = y < 492;
    if (spacious) textAt(20, y + 6, "RECENT", &FreeSansBold9pt7b);
    const uint8_t tickerLines = min(s.tickerCount, (uint8_t)(spacious ? 3 : 2));
    for (uint8_t ti = 0; ti < tickerLines; ti++) {
        char event[116];
        const int16_t lineY = y + (spacious ? 34 : 6) + (int16_t)ti * 22;
        smartFitText(event, sizeof(event), s.tickerText[ti],
                     ti == 0 ? 660 : (int16_t)(W - 40), &FreeSansBold9pt7b);
        smartTextAt(20, lineY, event, &FreeSansBold9pt7b);
    }
    if (!epd47TouchAvailable()) {
        textRight(W - 20, y + 6, "TOUCH OFF  |  GPIO21 NEXT", CLASSIC_FONT);
    } else if (s.agPlan[0]) {
        textRight(W - 20, y + 6, s.agPlan, CLASSIC_FONT);
    }
}

void drawEp47Credits(int16_t x, int16_t y, int16_t w, const UsageRows::Row& row) {
    textAt(x, y + 18, "CREDITS", &FreeSansBold12pt7b);
    // No cap is exposed, so the balance takes the bar's place as a headline.
    textAt(x, y + 56, row.value, &FreeSansBold18pt7b);
    textRight(x + w, y + 56, "REMAINING", &FreeSans9pt7b);
    char resetLine[48];
    snprintf(resetLine, sizeof(resetLine), "PLAN RESET  %s", row.reset[0] ? row.reset : "waiting");
    InkScope ink(EINK_INK_MUTED);
    textAt(x, y + 78, resetLine, &FreeSans9pt7b);
}

void drawEp47Window(int16_t x, int16_t y, int16_t w, const char* label,
                    float pct, const char* reset, bool left = false) {
    textAt(x, y + 18, label, &FreeSansBold12pt7b);
    char value[16];
    // A reserve (Codex Luna) reads as what is LEFT; every window else as used.
    snprintf(value, sizeof(value), pct >= 0 ? (left ? "%d%% LEFT" : "%d%% USED") : "--", (int)pct);
    textRight(x + w, y + 18, value, &FreeSansBold12pt7b);
    // A light track makes the unused remainder readable as a quantity instead
    // of as empty paper — the one thing a 1-bit gauge cannot say.
    display.fillRect(x + 3, y + 37, w - 6, 16, EINK_INK_TINT);
    display.drawRect(x, y + 34, w, 22, EINK_INK_RULE);
    if (pct >= 0) {
        const float bounded = min(100.0f, max(0.0f, pct));
        const int16_t fill = (int16_t)((w - 6) * bounded / 100.0f);
        display.fillRect(x + 3, y + 37, fill, 16, GxEPD_BLACK);
    }
    char resetLine[48];
    snprintf(resetLine, sizeof(resetLine), "RESET  %s", reset && reset[0] ? reset : "waiting");
    InkScope ink(EINK_INK_MUTED);
    textAt(x, y + 78, resetLine, &FreeSans9pt7b);
}

void drawEp47ProviderCard(int16_t x, int16_t w, int16_t h, const UsageRows::Group& g) {
    constexpr int16_t y = 104;
    display.drawRoundRect(x, y, w, h, 8, EINK_INK_RULE);
    drawAgentGlyph(usageAgentType(g.provider), x + 24, y + 24, 54);
    char name[24]; snprintf(name, sizeof(name), "%s", g.name());
    for (char* c = name; *c; ++c) *c = (char)toupper((unsigned char)*c);
    char fitted[40]; smartFitText(fitted, sizeof(fitted), name, w - 120, &FreeSansBold18pt7b);
    smartTextAt(x + 96, y + 55, fitted, &FreeSansBold18pt7b);
    if (g.hasPlan()) {
        InkScope ink(EINK_INK_MUTED);
        char plan[40]; UsageRows::planText(g, plan, sizeof(plan), "  until ");
        smartFitText(fitted, sizeof(fitted), plan, w - 120, &FreeSans9pt7b);
        smartTextAt(x + 96, y + 80, fitted, &FreeSans9pt7b);
    }
    display.drawFastHLine(x + 22, y + 102, w - 44, EINK_INK_RULE);
    // Only the windows the account exposes (the Stream Deck dial rule, #269):
    // an absent window drew a "--" frame and an empty track, which reads as a
    // broken gauge, not as "this plan has no 5H limit". A lone window keeps
    // the first slot and the card breathes below it.
    int16_t wy = y + 126;
    for (uint8_t r = 0; r < g.rowCount; r++, wy += 112) {
        const auto& row = g.rows[r];
        char label[8]; snprintf(label, sizeof(label), "%s", row.label);
        for (char* c = label; *c; ++c) *c = (char)toupper((unsigned char)*c);
        if (row.credits) drawEp47Credits(x + 24, wy, w - 48, row);
        else drawEp47Window(x + 24, wy, w - 48, label, (float)row.shown(), row.reset, row.left);
    }
    if (!g.rowCount) {
        InkScope ink(EINK_INK_BODY);
        textAt(x + 24, y + 150, "Plan only - no usage windows", &FreeSans9pt7b);
    }
}

void drawEp47Limits(const Snap& s) {
    drawEp47Chrome(s, AgentDeckEpd47::Page::Limits);
    // One card per provider (shared UsageRows: z.ai MCP, the Codex Luna
    // reserve, plan tier/until). Three fit side by side; a plan-only
    // provider yields first.
    uint8_t picked[3], count = 0;
    for (uint8_t g = 0; g < s.usageCount && count < 3; g++) if (s.usage[g].rowCount) picked[count++] = g;
    for (uint8_t g = 0; g < s.usageCount && count < 3; g++) if (!s.usage[g].rowCount) picked[count++] = g;
    bool twoWindows = false;
    for (uint8_t i = 0; i < count; i++) twoWindows |= s.usage[picked[i]].rowCount == 2;
    const int16_t cardH = twoWindows ? 356 : 244;
    const int16_t cardW = count ? (W - 48 - 24 * (count - 1)) / count : W - 48;
    for (uint8_t i = 0; i < count; i++)
        drawEp47ProviderCard(24 + i * (cardW + 24), cardW, cardH, s.usage[picked[i]]);
    if (!count) {
        textAt(44, 180, "No usage limits available", &FreeSansBold18pt7b);
        textAt(44, 220, "Usage appears here when your account reports a limit.", &FreeSans9pt7b);
    }
    drawEp47Footer(s, twoWindows ? 492 : 380);
}

void drawEp47Focus(const Snap& s) {
    drawEp47Chrome(s, AgentDeckEpd47::Page::Focus);
    int i = epd47FocusedId[0] ? -1 : primarySession(s);
    for (uint8_t n = 0; n < s.rowCount; n++)
        if (strcmp(epd47FocusedId, s.rows[n].id) == 0) { i = n; break; }
    if (i < 0) {
        if (s.assistantCount) {
            drawAssistantCards(s, 0, W, 226, 150);
        } else {
            drawAgentDeckMark(46, 148, 92);
            textAt(172, 188, "QUIET PAPER", &FreeSansBold18pt7b);
            InkScope ink(EINK_INK_BODY);
            textAt(172, 224, "No active work. Return HOME for recent results.", &FreeSans9pt7b);
        }
        drawEp47Footer(s);
        return;
    }

    const RowSnap& r = s.rows[i];
    constexpr int16_t top = 112;
    drawAgentGlyph(r.agentType, 34, top, 92, &s.dot);
    char state[20]; stateLabel(r.state, state, sizeof(state));
    textAt(154, top + 24, state, &FreeSansBold9pt7b);
    char name[72]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "AgentDeck",
                                510, &FreeSansBold18pt7b);
    smartTextAt(154, top + 66, name, &FreeSansBold18pt7b);
    const bool awaiting = isAwaiting(r.state);
    const char* body = awaiting
        ? (r.question[0] ? r.question
                         : (epd47TouchAvailable()
                             ? "Decision waiting. Tap this card to open it."
                             : "Decision waiting. Hold GPIO21 to respond."))
        : (r.work[0] ? r.work : (r.activity[0] ? r.activity : "Work is in progress."));
    drawParagraph(154, top + 112, 520, 28, 5, body, &FreeSansBold12pt7b);
    if (r.tool[0] && !awaiting) {
        char tool[74]; smartFitText(tool, sizeof(tool), r.tool, 510, &FreeSans9pt7b);
        InkScope ink(EINK_INK_BODY);
        smartTextAt(154, top + 272, tool, &FreeSans9pt7b);
    }

    display.drawFastVLine(712, 102, 344, EINK_INK_RULE);
    uint8_t attention, processing;
    epd47Counts(s, attention, processing);
    char n[12];
    snprintf(n, sizeof(n), "%u", attention);
    {
        // A zero count is context, not news — only a non-zero attention count
        // earns full black beside the session it belongs to.
        InkScope ink(attention ? GxEPD_BLACK : EINK_INK_MUTED);
        textAt(752, 154, n, &FreeSansBold18pt7b);
    }
    {
        InkScope ink(EINK_INK_MUTED);
        textAt(752, 178, "NEEDS YOU", CLASSIC_FONT);
    }
    snprintf(n, sizeof(n), "%u", processing);
    {
        InkScope ink(processing ? GxEPD_BLACK : EINK_INK_MUTED);
        textAt(752, 244, n, &FreeSansBold18pt7b);
    }
    {
        InkScope ink(EINK_INK_MUTED);
        textAt(752, 268, "WORKING", CLASSIC_FONT);
    }
    int16_t gaugeY = 328;
    if (s.fiveH >= 0) {
        drawMiniUsage(752, gaugeY, 174, "Claude", s.fiveH, 46);
        gaugeY += 48;
    }
    if (const char* credits = codexCreditsText(s)) { drawMiniText(752, gaugeY, 174, "Codex credits", credits); gaugeY += 48; }
    else if (s.codexP >= 0 || s.codexS >= 0) { drawMiniUsage(752, gaugeY, 174,
        s.codexP >= 0 ? "Codex 5H" : "Codex 7D", s.codexP >= 0 ? s.codexP : s.codexS, 46); gaugeY += 48; }
    if (s.zaiP >= 0 || s.zaiS >= 0) drawMiniUsage(752, gaugeY, 174,
        s.zaiP >= 0 ? "Z.AI 5H" : (s.zaiIsMcp ? "Z.AI MCP" : "Z.AI 7D"),
        s.zaiP >= 0 ? s.zaiP : s.zaiS, 46);
    if (awaiting) {
        textAt(752, 430,
               epd47TouchAvailable() ? "TAP CARD / DECIDE" : "GPIO21 / DECIDE",
               &FreeSansBold9pt7b);
    }
    drawEp47Footer(s);
}

uint8_t epd47ActiveOrder(const Snap& s, uint8_t out[MAX_ROWS]) {
    // The whole roster, attention first, then working, then idle. This used
    // to admit only attention+processing, which put the largest panel in the
    // fleet at odds with every other surface (and with the row-geometry note
    // below, which sized seven rows to "cover the whole session set"): a
    // machine with two working sessions out of seven showed two rows and
    // blank paper. Idle rows are still rows — the state column says idle.
    uint8_t n = 0;
    constexpr AgentDeckEink::StatusKind kinds[3] = {
        AgentDeckEink::StatusKind::Attention,
        AgentDeckEink::StatusKind::Processing,
        AgentDeckEink::StatusKind::Idle,
    };
    for (uint8_t k = 0; k < 3; k++) {
        for (uint8_t i = 0; i < s.rowCount; i++)
            if (AgentDeckEink::classifyStatus(s.rows[i].state) == kinds[k]) out[n++] = i;
    }
    return n;
}

// QUEUE row geometry. 960x540 previously held three 108px cards and then said
// "+1 MORE ACTIVE" — the largest panel in the fleet showing the least, at the
// information density of the 400x300 NM. A 44px zebra row carries the same four
// facts (agent, project, what it is doing, state) and fits seven, which covers
// the whole session set on a working machine without a second page.
constexpr int16_t EPD47_QUEUE_TOP  = 92;
constexpr int16_t EPD47_QUEUE_ROW  = 44;
constexpr int16_t EPD47_QUEUE_GAP  = 4;
constexpr uint8_t EPD47_QUEUE_ROWS = 7;

void drawEp47Queue(const Snap& s) {
    drawEp47Chrome(s, AgentDeckEpd47::Page::Queue);
    uint8_t order[MAX_ROWS];
    const uint8_t count = epd47ActiveOrder(s, order);
    const uint8_t shown = count < EPD47_QUEUE_ROWS ? count : EPD47_QUEUE_ROWS;
    memset(epd47PaintedRows, 0, sizeof(epd47PaintedRows));
    for (uint8_t row = 0; row < shown; row++) {
        const RowSnap& r = s.rows[order[row]];
        strncpy(epd47PaintedRows[row], r.id, sizeof(epd47PaintedRows[row]) - 1);
        const int16_t y = EPD47_QUEUE_TOP + row * (EPD47_QUEUE_ROW + EPD47_QUEUE_GAP);
        const bool awaiting = isAwaiting(r.state);
        // Zebra tint instead of a drawn card per row: seven outlined boxes read
        // as noise, and the tint is free on a panel that already pays for its
        // refresh. An awaiting row is darker so it is findable without reading.
        // An awaiting row stays on bare paper: maximum contrast for its black
        // bar and black text. Filling it grey looked emphatic in isolation but
        // lowers the contrast of the one row the user has to read.
        if (!awaiting && (row & 1)) display.fillRect(24, y, 912, EPD47_QUEUE_ROW, EINK_INK_TINT);
        if (awaiting) display.fillRect(24, y, 6, EPD47_QUEUE_ROW, GxEPD_BLACK);

        const int16_t base = y + 29;
        drawAgentGlyph(r.agentType, 40, y + 9, 26, &s.dot);
        char name[64]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "session",
                                    250, &FreeSansBold12pt7b);
        smartTextAt(80, base, name, &FreeSansBold12pt7b);

        const char* detail = awaiting && r.question[0]
            ? r.question : (r.work[0] ? r.work : (r.activity[0] ? r.activity : r.tool));
        if (detail && detail[0]) {
            // Ends at 786; the state column owns 800..922. The widest state word
            // (7 characters, e.g. "OFFLINE"; SessionState::shortLabel caps it) fits
            // well inside the old ~112px "PERMISSION" budget, so this gap is the elision budget, not
            // slack — a wider detail overruns it and the two texts overprint.
            char fitted[116];
            smartFitText(fitted, sizeof(fitted), detail, 440, &FreeSans9pt7b);
            InkScope ink(awaiting ? GxEPD_BLACK : EINK_INK_BODY);
            smartTextAt(346, base, fitted, &FreeSans9pt7b);
        }
        char state[20]; stateLabel(r.state, state, sizeof(state));
        InkScope ink(awaiting ? GxEPD_BLACK : EINK_INK_MUTED);
        textRight(922, base, state, &FreeSansBold9pt7b);
    }
    if (shown == 0 && s.assistantCount) {
        drawAssistantCards(s, 0, W, 226, 150);
    } else if (shown == 0) {
        textAt(36, 168, "No active queue.", &FreeSansBold18pt7b);
        InkScope ink(EINK_INK_BODY);
        textAt(36, 204, "Return HOME for usage and recent results.", &FreeSans9pt7b);
    } else if (count > shown) {
        char more[32]; snprintf(more, sizeof(more), "+%u MORE", (unsigned)(count - shown));
        InkScope ink(EINK_INK_MUTED);
        textRight(936, 440, more, &FreeSansBold9pt7b);
    }
    // Shorter rows free ~250px. Spend it on the provider limits rail rather than
    // white paper: the TRMNL 7.5" board already proves a permanent usage strip is
    // worth its space, and QUEUE previously made the user change tabs for it.
    // Only the windows the account exposes; the survivors share the width.
    constexpr int16_t railY = 452;
    struct Rail { const char* label; float pct; const char* text; };
    Rail rails[4];
    uint8_t railCount = 0;
    if (s.fiveH >= 0)  rails[railCount++] = {"Claude 5H", s.fiveH, nullptr};
    if (s.sevenD >= 0) rails[railCount++] = {"Claude 7D", s.sevenD, nullptr};
    // Exhausted plan window + a balance: one credits rail replaces both.
    if (const char* credits = codexCreditsText(s)) rails[railCount++] = {"Codex credits", 0, credits};
    else {
        if (s.codexP >= 0) rails[railCount++] = {"Codex 5H", s.codexP, nullptr};
        if (s.codexS >= 0) rails[railCount++] = {"Codex 7D", s.codexS, nullptr};
    }
    if (railCount > 0) {
        display.drawFastHLine(24, railY - 14, W - 48, EINK_INK_RULE);
        const int16_t stride = (int16_t)((W - 48 + 14) / railCount);
        for (uint8_t rIdx = 0; rIdx < railCount; rIdx++) {
            if (rails[rIdx].text) drawMiniText(24 + rIdx * stride, railY, stride - 14, rails[rIdx].label, rails[rIdx].text);
            else drawMiniUsage(24 + rIdx * stride, railY, stride - 14,
                               rails[rIdx].label, rails[rIdx].pct, 64);
        }
    }
    drawEp47Footer(s);
}

// HOME right-column sheet geometry, SHARED with the tap hit test in update():
// a row binds to the session identity painted in it, never to a sort index.
constexpr int16_t EPD47_SHEET_TOP  = 122;
constexpr int16_t EPD47_SHEET_ROW  = 70;
constexpr uint8_t EPD47_SHEET_ROWS = 5;
char epd47SheetRows[EPD47_SHEET_ROWS][32] = {};

const char* epd47StateWord(AgentDeckEink::StatusKind kind) {
    return kind == AgentDeckEink::StatusKind::Attention ? "NEEDS YOU" :
           kind == AgentDeckEink::StatusKind::Processing ? "WORKING" : "IDLE";
}

// The line under a session's name: its question when it is waiting on the
// reader, otherwise its latest durable milestone ("HH:MM · task · text").
// Live tool/activity text is the desktop's job; this sheet changes on
// meaningful progress only (desk awareness, 2026-09-26), and paperHash is
// keyed on exactly these fields so what is drawn is what earns a repaint.
const char* epd47DetailLine(const RowSnap& r) {
    if (AgentDeckEink::classifyStatus(r.state) == AgentDeckEink::StatusKind::Attention && r.question[0])
        return r.question;
    return r.work;
}

// The session the HOME's left column belongs to. Plain primarySession() takes
// the FIRST working session, and on a busy desk sessions flip working <-> idle
// every turn, so the primary — and with it the whole left card and the sheet
// that excludes it — swapped every minute: measured 1.45 s updates on the 60 s
// floor and a hard clear every ~5 minutes right after flashing. The painted
// primary is kept while it works or waits; a newly waiting session still takes
// it at once (the reader must see the question), and one that went idle yields
// only after it has stayed idle for EPD47_PRIMARY_IDLE_YIELD_MS.
constexpr uint32_t EPD47_PRIMARY_IDLE_YIELD_MS = 3UL * 60UL * 1000UL;
char epd47PrimaryId[32] = {};
uint32_t epd47PrimaryIdleSinceMs = 0;

int epd47HomePrimary(const Snap& s) {
    const uint32_t now = millis();
    int kept = -1;
    for (uint8_t n = 0; n < s.rowCount && epd47PrimaryId[0]; n++)
        if (strcmp(s.rows[n].id, epd47PrimaryId) == 0) { kept = n; break; }
    const int waiting = primarySession(s, AgentDeckEink::StatusKind::Attention);
    int pick = -1;
    if (waiting >= 0 && (kept < 0 || AgentDeckEink::classifyStatus(s.rows[kept].state) !=
                                         AgentDeckEink::StatusKind::Attention)) {
        pick = waiting;
    } else if (kept >= 0) {
        const bool idle = AgentDeckEink::classifyStatus(s.rows[kept].state) ==
                          AgentDeckEink::StatusKind::Idle;
        if (!idle) epd47PrimaryIdleSinceMs = 0;
        else if (!epd47PrimaryIdleSinceMs) epd47PrimaryIdleSinceMs = now ? now : 1;
        const bool yield = idle && (uint32_t)(now - epd47PrimaryIdleSinceMs) >= EPD47_PRIMARY_IDLE_YIELD_MS &&
                           primarySession(s, AgentDeckEink::StatusKind::Processing) >= 0;
        pick = yield ? primarySession(s) : kept;
    } else {
        pick = primarySession(s);
    }
    if (pick >= 0 && strcmp(s.rows[pick].id, epd47PrimaryId) != 0) {
        strncpy(epd47PrimaryId, s.rows[pick].id, sizeof(epd47PrimaryId) - 1);
        epd47PrimaryIdleSinceMs = 0;
    }
    if (pick < 0) epd47PrimaryId[0] = '\0';
    return pick;
}

// The home stays in place as sessions start/stop. Only explicit input opens details.
void drawEp47Home(const Snap& s) {
    drawEp47Chrome(s, AgentDeckEpd47::Page::Home);
    constexpr int16_t split = 562, right = 590, rightW = 346;
    display.drawFastVLine(split, 92, 414, EINK_INK_RULE);
    const bool externalOnly = !s.rowCount && s.assistantCount;
    textAt(24, 108, externalOnly ? Assistants::heading(s.assistantIds, s.assistantCount) : "WORK", &FreeSansBold9pt7b);
    const int i = epd47HomePrimary(s);
    if (i >= 0) {
        const auto& r = s.rows[i];
        const auto kind = AgentDeckEink::classifyStatus(r.state);
        drawAgentGlyph(r.agentType, 24, 120, 40, &s.dot);
        char name[64]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "AgentDeck", 452,
                                    &FreeSansBold18pt7b);
        smartTextAt(76, 146, name, &FreeSansBold18pt7b);
        {
            InkScope ink(kind == AgentDeckEink::StatusKind::Attention ? GxEPD_BLACK : EINK_INK_MUTED);
            textAt(76, 170, epd47StateWord(kind), &FreeSansBold9pt7b);
        }
        // Real content or nothing: no "Working. Waiting for the next result."
        drawParagraph(24, 204, 510, 26, 2, epd47DetailLine(r), &FreeSansBold12pt7b);
        textAt(24, 268, "Open work >", &FreeSans9pt7b);
    } else if (s.assistantCount) {
        drawAssistantCards(s, 24, 516, 201, 134);
    } else {
        textAt(24, 158, "No active work", &FreeSansBold18pt7b);
    }
    // Usage at glance size (window, bar, used, time left) in the left column's
    // lower half, then recent results in whatever height remains. Headings
    // appear only over content. LIMITS keeps the full per-provider detail.
    int16_t ly = 318;
    display.drawFastHLine(24, 290, 516, EINK_INK_RULE);
    int windows = 0;
    for (uint8_t g = 0; g < s.usageCount; g++) windows += s.usage[g].rowCount;
    if (windows > 0) {
        textAt(24, ly, "USAGE", &FreeSansBold9pt7b);
        ly += 28;
        uint8_t drawn = 0;
        for (uint8_t g = 0; g < s.usageCount && drawn < 4; g++) {
            for (uint8_t r = 0; r < s.usage[g].rowCount && drawn < 4; r++, drawn++) {
                const auto& row = s.usage[g].rows[r];
                char label[24]; snprintf(label, sizeof(label), "%s %s", s.usage[g].name(), row.label);
                textAt(24, ly, label, &FreeSans9pt7b);
                const float pct = (float)row.shown();
                if (row.hasBar()) {
                    display.fillRect(158, ly - 12, 196, 14, EINK_INK_TINT);
                    display.drawRect(156, ly - 14, 200, 18, GxEPD_BLACK);
                    if (pct >= 0) {
                        const int fill = (int)(196 * min(100.0f, max(0.0f, pct)) / 100.0f);
                        display.fillRect(158, ly - 12, fill, 14,
                            UsageSeverity::level(pct) == UsageSeverity::Critical ? accentColor() : GxEPD_BLACK);
                    }
                } else {
                    textAt(158, ly, "remaining", &FreeSans9pt7b);
                }
                char value[10];
                if (row.credits) snprintf(value, sizeof(value), "%s", row.value);
                else snprintf(value, sizeof(value), pct >= 0 ? "%d%%" : "--", (int)pct);
                textRight(420, ly, value, &FreeSansBold9pt7b);
                if (row.reset[0]) {
                    InkScope ink(EINK_INK_BODY);
                    char reset[28]; snprintf(reset, sizeof(reset), "%s%s", row.left ? "left " : "", row.reset);
                    textRight(536, ly, reset, &FreeSans9pt7b);
                }
                ly += 26;
            }
        }
        ly += 12;
    }
    const uint8_t recentFit = (uint8_t)max(0, (484 - ly - 28) / 30);
    const uint8_t recentRows = min(min(s.tickerCount, (uint8_t)3), recentFit);
    if (recentRows > 0) {
        textAt(24, ly, "RECENT RESULTS", &FreeSansBold9pt7b);
        ly += 30;
        for (uint8_t ti = 0; ti < recentRows; ti++, ly += 30) {
            char event[116]; smartFitText(event, sizeof(event), s.tickerText[ti], 438, &FreeSans9pt7b);
            textAt(24, ly, s.tickerTime[ti], &FreeSans9pt7b);
            smartTextAt(86, ly, event, &FreeSans9pt7b);
        }
    }

    // Every OTHER session — the primary already owns the left column, and
    // repeating it here was the first thing a reader saw twice. Sessions that
    // need the reader first, the rest in the daemon's own order: sorting
    // working above idle moved rows on every turn and repainted the sheet.
    // Glyph, name and state on one line, the detail line under it; what does
    // not fit is counted, not dropped.
    uint8_t order[MAX_ROWS];
    uint8_t total = 0;
    for (uint8_t pass = 0; pass < 2; pass++)
        for (uint8_t k = 0; k < s.rowCount; k++) {
            const bool asks = AgentDeckEink::classifyStatus(s.rows[k].state) ==
                              AgentDeckEink::StatusKind::Attention;
            if (asks == (pass == 0)) order[total++] = k;
        }
    uint8_t others = 0, shown = 0;
    memset(epd47SheetRows, 0, sizeof(epd47SheetRows));
    textAt(right, 108, externalOnly ? "SESSIONS" : (i >= 0 ? "OTHER WORK" : "ALL WORK"), &FreeSansBold9pt7b);
    for (uint8_t k = 0; k < total; k++) {
        if (order[k] == i) continue;
        others++;
        if (shown >= EPD47_SHEET_ROWS) continue;
        const RowSnap& r = s.rows[order[k]];
        const auto kind = AgentDeckEink::classifyStatus(r.state);
        const int16_t y = EPD47_SHEET_TOP + shown * EPD47_SHEET_ROW;
        strncpy(epd47SheetRows[shown], r.id, sizeof(epd47SheetRows[shown]) - 1);
        if (kind == AgentDeckEink::StatusKind::Attention)
            display.fillRect(right - 14, y + 4, 5, EPD47_SHEET_ROW - 14, GxEPD_BLACK);
        drawAgentGlyph(r.agentType, right, y + 6, 24, &s.dot);
        const char* state = epd47StateWord(kind);
        const int16_t stateW = textWidth(state, &FreeSansBold9pt7b);
        char name[64]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "session",
                                    rightW - 34 - stateW - 10, &FreeSansBold12pt7b);
        smartTextAt(right + 34, y + 25, name, &FreeSansBold12pt7b);
        {
            InkScope ink(kind == AgentDeckEink::StatusKind::Attention ? GxEPD_BLACK : EINK_INK_MUTED);
            textRight(right + rightW, y + 24, state, &FreeSansBold9pt7b);
        }
        const char* detail = epd47DetailLine(r);
        if (detail[0]) {
            char fitted[116]; smartFitText(fitted, sizeof(fitted), detail, rightW, &FreeSans9pt7b);
            InkScope ink(kind == AgentDeckEink::StatusKind::Attention ? GxEPD_BLACK : EINK_INK_BODY);
            smartTextAt(right, y + 50, fitted, &FreeSans9pt7b);
        }
        shown++;
    }
    if (!s.rowCount) textAt(right, 146, "No sessions", &FreeSans9pt7b);
    else if (!others) {
        InkScope ink(EINK_INK_MUTED);
        textAt(right, 146, "Nothing else running", &FreeSans9pt7b);
    }
    // One "All work >" — under the sheet it opens — not one per column. It
    // names what the sheet could not hold.
    char all[32];
    if (others > shown) snprintf(all, sizeof(all), "+%u more  /  All work >", (unsigned)(others - shown));
    else snprintf(all, sizeof(all), "All work >");
    textAt(right, 496, all, &FreeSans9pt7b);
    if (!epd47TouchAvailable()) {
        const char* choices[] = {"Work", "All work", "Usage"};
        char hint[64]; snprintf(hint, sizeof(hint), ">%s  /  Tap next, hold open", choices[epd47HomeSelection]);
        textAt(24, 530, hint, &FreeSans9pt7b);
    }
}

void drawEp47Glance(const Snap& s) {
    switch (epd47Page) {
        case AgentDeckEpd47::Page::Focus: drawEp47Focus(s); break;
        case AgentDeckEpd47::Page::Queue: drawEp47Queue(s); break;
        case AgentDeckEpd47::Page::Limits: drawEp47Limits(s); break;
        default: drawEp47Home(s); break;
    }
}
#endif

void drawGlanceFace(const Snap& s) {
    drawPaperHeader(s, PaperFace::Glance);
#if defined(AGENTDECK_NM_UI)
    {
    int windowCount = 0;
    for (uint8_t g = 0; g < s.usageCount; g++) windowCount += s.usage[g].rowCount;
    const int16_t usageTop = windowCount > 2 ? 158 : 192;
    if (!s.rowCount && s.assistantCount) {
        // Even with three usage rows, both 32 px marks, labels and the
        // overflow count fit between the freshness bar and the usage rule.
        drawAssistantCards(s, 0, W, (usageTop + 40) / 2, 73, true);
    } else {
        uint8_t attention = 0;
        for (uint8_t n = 0; n < s.rowCount; n++)
            if (AgentDeckEink::classifyStatus(s.rows[n].state) == AgentDeckEink::StatusKind::Attention) attention++;
        char summary[64];
        boardCountSummary(s, summary, sizeof(summary));
        if (!summary[0]) snprintf(summary, sizeof(summary), "No sessions");
        InkScope ink(attention ? accentColor() : GxEPD_BLACK);
        char fitted[64]; smartFitText(fitted, sizeof(fitted), summary, W - 28, &FreeSansBold9pt7b);
        textAt(14, 72, fitted, &FreeSansBold9pt7b);
    }

    // Ranked list: who needs the reader (name + their question), then who is
    // working (name + what it is doing). Only with nothing active do quiet
    // sessions get rows, carrying their last result. No filler: a row with
    // nothing to say is just the name.
    {
        uint8_t order[MAX_ROWS];
        const uint8_t n = prioritizedSessionOrder(s, order);
        const bool anyActive = activeSessionCount(s) > 0;
        const int16_t rowH = 22;
        const int16_t floorY = usageTop - 16;   // last baseline that clears the rule
        int16_t y = 96;
        uint8_t shown = 0, eligible = 0;
        for (uint8_t k = 0; k < n; k++) if (!anyActive || needsAttention(s.rows[order[k]])) eligible++;
        for (uint8_t k = 0; k < n; k++) {
            const RowSnap& r = s.rows[order[k]];
            if (anyActive && !needsAttention(r)) continue;
            const bool asks = AgentDeckEink::classifyStatus(r.state) == AgentDeckEink::StatusKind::Attention;
            const bool lastSlot = y + rowH > floorY;
            if (lastSlot && shown + 1 < eligible) {
                // Name what did not fit by kind, not as a bare "+N more".
                uint8_t asksLeft = 0, workLeft = 0, quietLeft = 0;
                for (uint8_t j = k; j < n; j++) {
                    const RowSnap& rest = s.rows[order[j]];
                    if (anyActive && !needsAttention(rest)) continue;
                    switch (AgentDeckEink::classifyStatus(rest.state)) {
                        case AgentDeckEink::StatusKind::Attention:  asksLeft++; break;
                        case AgentDeckEink::StatusKind::Processing: workLeft++; break;
                        default:                                   quietLeft++; break;
                    }
                }
                char more[64] = "+";
                auto add = [&](uint8_t c, const char* what) {
                    if (!c) return;
                    size_t used = strlen(more);
                    snprintf(more + used, sizeof(more) - used, "%s%u %s", used > 1 ? ", " : "", (unsigned)c, what);
                };
                add(asksLeft, "need you"); add(workLeft, "working"); add(quietLeft, "idle");
                { InkScope ink(asksLeft ? accentColor() : GxEPD_BLACK); textAt(14, y, more, &FreeSansBold9pt7b); }
                break;
            }
            if (y > floorY) break;
            char name[48]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "(unnamed)", 150, &FreeSansBold9pt7b);
            { InkScope ink(asks ? accentColor() : GxEPD_BLACK); smartTextAt(14, y, name, &FreeSansBold9pt7b); }
            // The latest durable milestone, not the live tool line: at a 15
            // minute ambient floor a tool line is stale by the time it is read,
            // and only the milestone is in the content hash.
            const char* detail = asks ? r.question : r.work;
            if (detail && detail[0]) {
                const int16_t dx = (int16_t)(14 + smartWidth(name, &FreeSansBold9pt7b) + 10);
                if (asks && y + rowH <= floorY) {
                    // A question gets full-width lines below its name: as many
                    // as fit while every remaining ranked row keeps its line.
                    // One clipped line hid the subject of a permission prompt.
                    const int rowsAfter = (int)eligible - (int)shown - 1;
                    int lines = (floorY - y) / rowH - rowsAfter;
                    lines = lines < 1 ? 1 : lines > 3 ? 3 : lines;
                    const int used = drawParagraph(14, (int16_t)(y + rowH), W - 28, rowH, lines, detail, &FreeSans9pt7b);
                    y += rowH * (used > 0 ? used : 1);
                } else {
                    char d[140]; smartFitText(d, sizeof(d), detail, W - 14 - dx, &FreeSans9pt7b);
                    smartTextAt(dx, y, d, &FreeSans9pt7b);
                }
            }
            y += rowH;
            shown++;
        }
    }
    display.drawFastHLine(14, usageTop - 10, W - 28, GxEPD_BLACK);
    int16_t y = usageTop;
    auto window = [&](const char* label, float pct, const char* reset, const char* credits) {
        if (pct < 0) return;
        textAt(14, y + 14, label, &FreeSans9pt7b);
        char value[12];
        if (credits) {
            // A balance has no cap: no bar, the number in the value column.
            snprintf(value, sizeof(value), "%s", credits);
        } else {
            display.drawRect(126, y + 2, 124, 12, GxEPD_BLACK);
            display.fillRect(128, y + 4, (int16_t)(120 * min(100.0f, max(0.0f, pct)) / 100.0f), 8, GxEPD_BLACK);
            snprintf(value, sizeof(value), "%d%%", (int)pct);
        }
        textRight(306, y + 14, value, &FreeSans9pt7b);
        textRight(W - 14, y + 12, reset, CLASSIC_FONT);
        y += 23;
    };
    // Shared UsageRows groups (z.ai MCP, the Codex Luna reserve), then up to
    // two provider plans on one line. When the band cannot hold every window,
    // later providers give up their second window first — every provider
    // keeps at least its primary row rather than the last one vanishing.
    bool hasPlans = false;
    for (uint8_t g = 0; g < s.usageCount; g++) hasPlans |= s.usage[g].hasPlan();
    const int budget = (266 - usageTop) / 23 + 1 - (hasPlans ? 1 : 0);   // lines that start above y=266
    uint8_t shownRows[UsageRows::MAX_GROUPS];
    int rowsShown = 0;
    for (uint8_t g = 0; g < s.usageCount; g++) { shownRows[g] = s.usage[g].rowCount; rowsShown += shownRows[g]; }
    for (int g = s.usageCount - 1; g >= 0 && rowsShown > budget; --g)
        if (shownRows[g] > 1) { shownRows[g]--; rowsShown--; }
    for (uint8_t g = 0; g < s.usageCount; g++) {
        for (uint8_t r = 0; r < shownRows[g]; r++) {
            const auto& row = s.usage[g].rows[r];
            char label[24]; snprintf(label, sizeof(label), "%s %s", s.usage[g].name(), row.label);
            for (char* c = label + strlen(s.usage[g].name()); *c; ++c) *c = (char)toupper((unsigned char)*c);
            char reset[28]; snprintf(reset, sizeof(reset), "%s%s", row.left ? "left " : "", row.reset);
            window(label, (float)row.shown(), reset, row.credits ? row.value : nullptr);
        }
    }
    if (!windowCount) { textAt(14, y + 12, "No usage limits", &FreeSans9pt7b); y += 23; }
    uint8_t planned = 0;
    for (uint8_t g = 0; g < s.usageCount && planned < 2 && y < 266; g++) {
        if (!s.usage[g].hasPlan()) continue;
        char plan[48], tail[32];
        UsageRows::planText(s.usage[g], tail, sizeof(tail), " ");
        snprintf(plan, sizeof(plan), "%s %s", s.usage[g].name(), tail);
        char fitted[48]; smartFitText(fitted, sizeof(fitted), plan, 176, &FreeSans9pt7b);
        smartTextAt(planned ? 210 : 14, y + 14, fitted, &FreeSans9pt7b);
        planned++;
    }
    if (planned) y += 23;
    if (s.tickerCount && y < 266) {
        char recent[116]; smartFitText(recent, sizeof(recent), s.tickerText[0], W - 28, &FreeSans9pt7b);
        smartTextAt(14, 285, recent, &FreeSans9pt7b);
    }
    return;
    }
#endif
    const int16_t top = W <= 420 ? 62 : 82;
    const int16_t pad = W <= 420 ? 12 : 22;
    const int16_t sideW = W <= 420 ? 104 : 190;
    uint8_t attention = 0, working = 0, quiet = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        switch (AgentDeckEink::classifyStatus(s.rows[i].state)) {
            case AgentDeckEink::StatusKind::Attention: attention++; break;
            case AgentDeckEink::StatusKind::Processing: working++; break;
            default: quiet++; break;
        }
    }
    display.drawFastVLine(sideW, top, H - top - pad, GxEPD_BLACK);
    const GFXfont* big = W <= 420 ? &FreeSansBold18pt7b : &FreeSansBold18pt7b;
    char n[8]; snprintf(n, sizeof(n), "%u", attention);
    {
        // The count is the action-bearing token on this face. A zero is context
        // and stays black; a non-zero is the reason to look up.
        InkScope ink(attention > 0 ? accentColor() : GxEPD_BLACK);
        textAt(pad, top + 36, n, big);
    }
    textAt(pad, top + 55, "NEEDS YOU", CLASSIC_FONT);
    snprintf(n, sizeof(n), "%u", working);
    textAt(pad, top + (W <= 420 ? 92 : 112), n, big);
    textAt(pad, top + (W <= 420 ? 111 : 131), "WORKING", CLASSIC_FONT);
    snprintf(n, sizeof(n), "%u", quiet);
    textAt(pad, top + (W <= 420 ? 148 : 190), n, big);
    textAt(pad, top + (W <= 420 ? 167 : 209), "QUIET", CLASSIC_FONT);

    const int i = primarySession(s);
    const int16_t x = sideW + (W <= 420 ? 14 : 24);
    const int16_t maxW = W - x - pad;
    if (i < 0) {
        if (s.assistantLine[0]) {
            drawParagraph(x, top + 34, maxW, 24, 3, s.assistantLine, &FreeSansBold9pt7b);
        } else textAt(x, top + 44, "No sessions", big);
    } else {
        const RowSnap& r = s.rows[i];
        char name[64]; smartFitText(name, sizeof(name), r.name[0] ? r.name : "AgentDeck", maxW, big);
        smartTextAt(x, top + 34, name, big);
        char state[20]; stateLabel(r.state, state, sizeof(state));
        const bool awaitingRow = isAwaiting(r.state);
        {
            InkScope ink(awaitingRow ? accentColor() : GxEPD_BLACK);
            textAt(x, top + 58, state, &FreeSansBold9pt7b);
        }
        const char* body = awaitingRow
            ? (r.question[0] ? r.question
#if defined(AGENTDECK_NM_UI)
                             : "Decision waiting. Press BOOT to open it.")
#else
                             : "Decision waiting. Use the primary control to open it.")
#endif
            : (r.work[0] ? r.work
                         : (r.activity[0] ? r.activity
                                          : r.tool));   // real content or nothing
        drawParagraph(x, top + (W <= 420 ? 86 : 98), maxW,
                      W <= 420 ? 20 : 24, W <= 420 ? 4 : 4, body, &FreeSans9pt7b);
    }
    if (W > 600 && s.rowCount > 0) {
        const int16_t listY = H - 142;
        display.drawFastHLine(x, listY - 12, maxW, GxEPD_BLACK);
        textAt(x, listY, "ACTIVE THREADS", CLASSIC_FONT);
        const uint8_t shown = s.rowCount < 3 ? s.rowCount : 3;
        for (uint8_t row = 0; row < shown; row++) {
            const RowSnap& r = s.rows[row];
            const int16_t ry = listY + 27 + row * 27;
            char state[20]; stateLabel(r.state, state, sizeof(state));
            char left[64]; snprintf(left, sizeof(left), "%02u  %s", (unsigned)(row + 1), r.name);
            char fitted[68]; smartFitText(fitted, sizeof(fitted), left, maxW * 2 / 3, &FreeSans9pt7b);
            smartTextAt(x, ry, fitted, &FreeSans9pt7b);
            textRight(W - pad, ry, state, CLASSIC_FONT);
        }
    }
#if defined(AGENTDECK_NM_UI)
    // Usage adopts the TRMNL 7.5" footer grammar at 400px: brand GLYPH per
    // provider, one row per window the account actually exposes (the Stream
    // Deck dial rule, #269 — no empty frames), reset countdown inline beside
    // each gauge instead of a cryptic composite line below them. A provider
    // with no windows yields its rows entirely.
    constexpr int16_t usageY = 216;
    constexpr int16_t rowH = 15;
    constexpr int16_t glyphSize = 20;
    const int16_t gaugeX = x + glyphSize + 8;
    const int16_t gaugeW = 158;
    int16_t rowY = usageY;
    auto windowRow = [&](const char* tag, float pct, const char* reset) {
        drawMiniUsage(gaugeX, rowY, gaugeW, tag, pct, 16);
        if (reset && reset[0]) {
            InkScope ink(EINK_INK_MUTED);
            textAt(gaugeX + gaugeW + 8, rowY + 10, reset, CLASSIC_FONT);
        }
        rowY += rowH;
    };
    auto providerBlock = [&](const char* agentType, float five, const char* fiveR,
                             float seven, const char* sevenR) {
        const bool hasFive = five >= 0, hasSeven = seven >= 0;
        if (!hasFive && !hasSeven) return;
        drawAgentGlyph(agentType, x, rowY + 1, glyphSize);
        if (hasFive) windowRow("5H", five, fiveR);
        if (hasSeven) windowRow("7D", seven, sevenR);
        rowY += 4;
    };
    providerBlock("claude-code", s.fiveH, s.fiveReset, s.sevenD, s.sevenReset);
    if (const char* credits = codexCreditsText(s)) {
        // Exhausted plan window + a balance: the balance replaces both gauges.
        drawAgentGlyph("codex-cli", x, rowY + 1, glyphSize);
        drawMiniText(gaugeX, rowY, gaugeW, "CR", credits);
        rowY += rowH + 4;
    } else {
        providerBlock("codex-cli", s.codexP, s.codexPReset, s.codexS, s.codexSReset);
    }
    // The glance stays key-legend-free: the RESET/USER/BOOT keys on the top
    // edge only matter on the decide face, which labels them.
#else
    const int16_t usageY = H - 38;
    const bool hasClaude = s.fiveH >= 0;
    const char* codexCredits = codexCreditsText(s);
    const bool hasCodex = codexCredits || s.codexP >= 0;
    const int16_t uw = (W - x - pad - 12) / 2;
    // Exhausted plan window + a balance: Codex reads as its credit balance.
    auto codex = [&](int16_t cx, int16_t cw) {
        if (codexCredits) drawMiniText(cx, usageY, cw, "Codex credits", codexCredits);
        else drawMiniUsage(cx, usageY, cw, "Codex", s.codexP, 46);
    };
    if (hasClaude && hasCodex) {
        drawMiniUsage(x, usageY, uw, "Claude", s.fiveH, 46);
        codex(x + uw + 12, uw);
    } else if (hasClaude) {
        drawMiniUsage(x, usageY, W - x - pad, "Claude", s.fiveH, 46);
    } else if (hasCodex) {
        codex(x, W - x - pad);
    }
#endif
}

void drawDecisionFace(const Snap& s) {
#if defined(AGENTDECK_EPD47_UI)
    {
    drawEp47Chrome(s, epd47Page);
    const int i = primarySession(s, AgentDeckEink::StatusKind::Attention);
    constexpr int16_t pad = 28;
    display.fillRect(0, 86, 10, H - 86, GxEPD_BLACK);
    textAt(pad, 116, "DECISION", &FreeSansBold9pt7b);
    if (i < 0) {
        textAt(pad, 184, "Decision cleared.", &FreeSansBold18pt7b);
        return;
    }
    const RowSnap& r = s.rows[i];
    if(!strcmp(r.agentType,"dot")) {
        drawAgentGlyph(r.agentType,pad,138,56,&s.dot);
        textAt(102,170,"Dot",&FreeSansBold12pt7b);
        drawParagraph(102,208,W-130,30,3,r.activity,&FreeSansBold18pt7b);
        return;
    }
    drawAgentGlyph(r.agentType, pad, 138, 56, &s.dot);
    smartTextAt(102, 170, r.name, &FreeSansBold12pt7b);
    drawParagraph(102, 208, W - 130, 30, 3,
                  s.decision.request.question[0] ? s.decision.request.question : "Agent is waiting for your decision.",
                  &FreeSansBold18pt7b);
    constexpr int16_t optionY = 298;
    constexpr int16_t optionH = 46;
    constexpr int16_t optionGap = 10;
    for (uint8_t o = 0; o < s.optionCount && o < 3; o++) {
        const int16_t y = optionY + o * (optionH + optionGap);
        const bool selected = !epd47TouchAvailable() && o == epd47DecisionSelection;
        if (selected) {
            display.fillRoundRect(pad, y, W - pad * 2, optionH, 6, GxEPD_BLACK);
            setInk(true);
        } else {
            display.drawRoundRect(pad, y, W - pad * 2, optionH, 6, GxEPD_BLACK);
        }
        // The numeric prefix exists so GPIO21's "tap next / hold confirm" cycle
        // can be counted out loud. With a touch controller the row itself is the
        // target and the number is noise.
        char option[64];
        if (epd47TouchAvailable()) snprintf(option, sizeof(option), "%s", s.options[o]);
        else snprintf(option, sizeof(option), "%u  %s", (unsigned)(o + 1), s.options[o]);
        char fitted[72]; smartFitText(fitted, sizeof(fitted), option, W - pad * 2 - 24,
                                      &FreeSansBold9pt7b);
        smartTextAt(pad + 12, y + 30, fitted, &FreeSansBold9pt7b);
        if (selected) setInk(false);
    }
    if (s.optionCount == 0) {
        textAt(pad, 326, "No device options. Respond on your computer.",
               &FreeSansBold12pt7b);
        textRight(W - pad, 472, "GPIO21 BACK", CLASSIC_FONT);
    } else if (epd47TouchAvailable()) {
        textRight(W - pad, 472, "TAP AN OPTION  /  GPIO21 BACK", CLASSIC_FONT);
    } else {
        textRight(W - pad, 472, "GPIO21 TAP NEXT  /  HOLD CONFIRM", CLASSIC_FONT);
    }
    return;
    }
#endif
    drawPaperHeader(s, PaperFace::Decision);
    const int i = primarySession(s, AgentDeckEink::StatusKind::Attention);
    const int16_t pad = W <= 420 ? 16 : 28;
    const int16_t top = W <= 420 ? 70 : 90;
    display.fillRect(0, top, W <= 420 ? 8 : 12, H - top, accentColor());
    if (i < 0) {
        textAt(pad, top + 40, "Decision cleared.", &FreeSansBold18pt7b);
        return;
    }
    const RowSnap& r = s.rows[i];
    if(!strcmp(r.agentType,"dot")) {
        smartTextAt(pad,top+20,"Dot",&FreeSansBold12pt7b);
        drawParagraph(pad,top+62,W-pad*2,30,3,r.activity,&FreeSansBold18pt7b);
        return;
    }
    smartTextAt(pad, top + 20, r.name, &FreeSansBold9pt7b);
    // At 400x300 three options and a three-line question do not both fit, and
    // the old layout let the LAST option fall off the panel — on a permission
    // prompt that is "Deny", the one answer the reader must always have. The
    // options are the answer path, so the question yields lines to them.
    const uint8_t options = s.optionCount < 3 ? s.optionCount : 3;
    const bool compact = W <= 420 && options >= 3;
    const int questionLines = W <= 420 ? (compact ? 2 : 3) : 5;
    int used = drawParagraph(pad, top + (W <= 420 ? 50 : 62), W - pad * 2,
                             W <= 420 ? 24 : 30, questionLines,
                             s.decision.request.question[0] ? s.decision.request.question : "Agent is waiting for your decision.",
                             W <= 420 ? &FreeSansBold12pt7b : &FreeSansBold18pt7b);
    int16_t oy = top + (W <= 420 ? (compact ? 42 : 62) : 78) + used * (W <= 420 ? 24 : 30);
    for (uint8_t o = 0; o < options && oy < H - 48; o++) {
        const int16_t oh = W <= 420 ? (compact ? 28 : 31) : 42;
        // Keep red geometry fixed across DECISION content so option text can
        // update through the panel's B/W differential waveform.
#if defined(AGENTDECK_NM_UI) || defined(AGENTDECK_TRMNL_75_UI)
#if defined(AGENTDECK_NM_UI)
        const bool selected = o == nmDecisionSelection;
#else
        const bool selected = o == inkDecisionSelection;
#endif
        if (selected) {
            display.fillRoundRect(pad, oy, W - pad * 2, oh, 5, GxEPD_BLACK);
            setInk(true);
        } else {
            display.drawRoundRect(pad, oy, W - pad * 2, oh, 5, GxEPD_BLACK);
        }
#else
        display.drawRoundRect(pad, oy, W - pad * 2, oh, 5, GxEPD_BLACK);
#endif
        char option[56]; snprintf(option, sizeof(option), "%u  %s", (unsigned)(o + 1), s.options[o]);
        char fitted[64]; smartFitText(fitted, sizeof(fitted), option, W - pad * 2 - 20, &FreeSans9pt7b);
        smartTextAt(pad + 10, oy + (W <= 420 ? (compact ? 19 : 21) : 28), fitted, &FreeSans9pt7b);
#if defined(AGENTDECK_NM_UI) || defined(AGENTDECK_TRMNL_75_UI)
        if (selected) setInk(false);
#endif
        oy += oh + (compact ? 5 : 7);
    }
#if defined(AGENTDECK_NM_UI)
    display.drawFastHLine(pad, H - 29, W - pad * 2, GxEPD_BLACK);
    // The unit does have RESET/USER/BOOT keys on its top edge. Chrome earns
    // space only where it changes what the user does RIGHT NOW: on this face
    // the keys are the answer path, so the legend returns here — and only
    // here. The ambient glance stays unlabeled.
    if (s.optionCount > 0) {
        textAt(pad, H - 10, "BOOT  NEXT", CLASSIC_FONT);
        textRight(W - pad, H - 10, "USER  CONFIRM", CLASSIC_FONT);
    } else {
        textAt(pad, H - 10, "RESPOND ON COMPUTER OR DECK", CLASSIC_FONT);
    }
#elif defined(AGENTDECK_TRMNL_75_UI)
    display.drawFastHLine(pad, H - 34, W - pad * 2, GxEPD_BLACK);
    if (s.optionCount > 0) {
        textAt(pad, H - 12, "KEY1  NEXT", &FreeSansBold9pt7b);
        textRight(W - pad, H - 12, "KEY2  CONFIRM", &FreeSansBold9pt7b);
    } else {
        textAt(pad, H - 12, "RESPOND ON YOUR COMPUTER", &FreeSansBold9pt7b);
        textRight(W - pad, H - 12, "KEY2  HOME", &FreeSansBold9pt7b);
    }
#endif
}

void drawDigestFace(const Snap& s) {
    drawPaperHeader(s, PaperFace::Digest);
    const int16_t pad = W <= 420 ? 14 : 24;
    const int16_t top = W <= 420 ? 62 : 82;
    const int rows = W <= 420 ? 3 : 4;
    const int16_t rowH = (H - top - pad) / rows;
    for (int row = 0; row < rows; row++) {
        const char* time = "";
        const char* body = "No further durable activity.";
        if (row < s.tickerCount) {
            time = s.tickerTime[row]; body = s.tickerText[row];
        } else {
            int si = row - s.tickerCount;
            if (si < s.rowCount) body = s.rows[si].work[0] ? s.rows[si].work : s.rows[si].name;
        }
        const int16_t y = top + row * rowH;
        char idx[6]; snprintf(idx, sizeof(idx), "%02d", row + 1);
        textAt(pad, y + 24, idx, &FreeSansBold12pt7b);
        if (time[0]) textAt(pad, y + 43, time, CLASSIC_FONT);
        drawParagraph(pad + (W <= 420 ? 50 : 72), y + 22,
                      W - pad * 2 - (W <= 420 ? 50 : 72),
                      W <= 420 ? 18 : 22, W <= 420 ? 2 : 3, body, &FreeSans9pt7b);
        if (row < rows - 1) display.drawFastHLine(pad, y + rowH - 1, W - pad * 2, GxEPD_BLACK);
    }
}

#if defined(AGENTDECK_TRMNL_75_UI)
void drawAquariumFace(const Snap& s) {
    // 38,400 bytes in flash, no decode buffer and no render-loop allocation.
    display.drawBitmap(0, 0, PAPER_AQUARIUM, 800, 384, GxEPD_BLACK);
    display.drawFastHLine(16, 386, W - 32, GxEPD_BLACK);
    uint8_t working = 0, attention = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const auto kind = AgentDeckEink::classifyStatus(s.rows[i].state);
        if (kind == AgentDeckEink::StatusKind::Processing) working++;
        if (kind == AgentDeckEink::StatusKind::Attention) attention++;
    }
    char summary[88];
    if (s.bridgeConnected) snprintf(summary, sizeof(summary), "%u SESSIONS   %u WORKING   %u NEED YOU",
        s.totalSessions, working, attention);
    else snprintf(summary, sizeof(summary), "%s", s.pairingRequired ? "CONNECT USB TO RE-PAIR" : "OFFLINE  -  RECONNECTING");
    textAt(16, 405, summary, CLASSIC_FONT);
    char caption[32];
    s.sky.caption(caption, sizeof(caption));
    textRight(W - 16, 405, s.bridgeConnected && caption[0] ? caption : "AQUARIUM", CLASSIC_FONT);
    const bool known = s.bridgeConnected && !s.usageStale;
    const int16_t stride = (W - 32) / 3;
    drawMiniUsage(16, 418, stride - 14, "Claude 5h", known ? s.fiveH : -1, 62);
    drawMiniUsage(16, 437, stride - 14, "7d", known ? s.sevenD : -1, 62);
    drawMiniUsage(16 + stride, 418, stride - 14, "Codex 5h", known ? s.codexP : -1, 62);
    drawMiniUsage(16 + stride, 437, stride - 14, "7d", known ? s.codexS : -1, 62);
    drawMiniUsage(16 + stride * 2, 418, stride - 14, "GLM 5h", known ? s.zaiP : -1, 62);
    drawMiniUsage(16 + stride * 2, 437, stride - 14, s.zaiIsMcp ? "MCP" : "7d", known ? s.zaiS : -1, 62);
    textAt(16, H - 9, "KEY1 NEXT   KEY2 HOME", CLASSIC_FONT);
    textRight(W - 16, H - 9, known ? "QUIET UPDATES / URGENT ALERTS" : "USAGE UNAVAILABLE", CLASSIC_FONT);
}
#endif

void drawSearching(const Snap& s) {
    display.fillScreen(GxEPD_WHITE);
    display.setTextColor(GxEPD_BLACK);
    setInk(false);
#if defined(AGENTDECK_EPD47_UI)
    {
    drawEp47Chrome(s, AgentDeckEpd47::Page::Limits);
    drawAgentDeckMark(W / 2 - 48, 142, 96);
    const char* title = s.pairingRequired ? "PAIRING REQUIRED" : "OFFLINE";
    textAt(W / 2 - textWidth(title, &FreeSansBold18pt7b) / 2,
           302, title, &FreeSansBold18pt7b);
    const char* msg = s.pairingRequired ? "CONNECT USB TO RE-PAIR" : s.wifiUp || s.serialUp ? "SEARCHING FOR AGENTDECK"
                                             : "CONNECT USB OR PROVISION WIFI";
    textAt(W / 2 - textWidth(msg, &FreeSans9pt7b) / 2, 342, msg, &FreeSans9pt7b);
    if (s.wifiUp && s.ip[0]) {
        char line[64]; snprintf(line, sizeof(line), "PANEL %s  /  mDNS _agentdeck._tcp", s.ip);
        textAt(W / 2 - textWidth(line, CLASSIC_FONT) / 2, 372, line, CLASSIC_FONT);
    }
    display.drawFastHLine(20, 478, W - 40, GxEPD_BLACK);
    textAt(20, 512, "PAPER HOLDS THIS STATE WITHOUT DISPLAY POWER", &FreeSansBold9pt7b);
    char tag[64]; snprintf(tag, sizeof(tag), "v%s %.7s", FIRMWARE_VERSION, GIT_SHA);
    textRight(W - 20, 512, tag, &FreeSans9pt7b);
    return;
    }
#endif
#if defined(AGENTDECK_NM_UI)
    {
    constexpr int16_t pad = 14;
    display.fillRect(0, 0, W, 7, accentColor());
    drawAgentDeckMark(pad, 13, 30);
    textAt(54, 38, "AgentDeck", &FreeSansBold12pt7b);
    textRight(W - pad, 35, "OFFLINE", CLASSIC_FONT);
    display.drawFastHLine(pad, 49, W - pad * 2, GxEPD_BLACK);

    drawAgentDeckMark(W / 2 - 31, 82, 62);
    const char* title = s.pairingRequired ? "PAIRING REQUIRED" : "OFFLINE";
    textAt(W / 2 - textWidth(title, &FreeSansBold18pt7b) / 2,
           181, title, &FreeSansBold18pt7b);
    const char* msg = s.pairingRequired ? "CONNECT USB TO RE-PAIR" : s.wifiUp || s.serialUp ? "AGENTDECK NOT FOUND"
                                             : "CONNECT USB OR WIFI";
    textAt(W / 2 - textWidth(msg, &FreeSans9pt7b) / 2, 210, msg, &FreeSans9pt7b);
    if (s.wifiUp && s.ip[0]) {
        char line[48]; snprintf(line, sizeof(line), "PANEL %s", s.ip);
        textAt(W / 2 - textWidth(line, CLASSIC_FONT) / 2, 230, line, CLASSIC_FONT);
    }
    if (s.since[0]) {
        // When the link was last alive — the one fact this frozen face can add.
        char line[32]; snprintf(line, sizeof(line), "LAST UPDATE %s", s.since);
        const bool was = display.hash.paused;
        display.hash.paused = true;
        textAt(W / 2 - textWidth(line, &FreeSansBold9pt7b) / 2, 254, line, &FreeSansBold9pt7b);
        display.hash.paused = was;
    }
    display.drawFastHLine(pad, H - 39, W - pad * 2, GxEPD_BLACK);
    const char* reconnect = s.pairingRequired ? "CONNECT USB TO RE-PAIR" : "AUTO RECONNECTING";
    textAt(W / 2 - textWidth(reconnect, CLASSIC_FONT) / 2,
           H - 18, reconnect, CLASSIC_FONT);
    return;
    }
#endif
    const AgentDeckEink::Layout layout = dashboardLayout(s);
    drawBrandHeader(s, layout);
    const int16_t centerY = layout.cards.y + layout.cards.h / 2;
    drawAgentDeckMark(W / 2 - 44, centerY - 88, 88);
    // The panel holds this image without power, so make the terminal state the
    // primary line and keep the active retry phase as quiet supporting copy.
    // "no active sessions" remains a distinct live-daemon empty state.
    const char* title = s.pairingRequired ? "PAIRING REQUIRED" : "OFFLINE";
    textAt(W / 2 - textWidth(title, &FreeSansBold18pt7b) / 2,
           centerY + 42, title, &FreeSansBold18pt7b);
    const char* msg = s.pairingRequired ? "CONNECT USB TO RE-PAIR" : s.wifiUp || s.serialUp ? "Searching for AgentDeck..."
                                             : "No WiFi - connect USB or provision WiFi";
    textAt(W / 2 - textWidth(msg, &FreeSans9pt7b) / 2, centerY + 70, msg, &FreeSans9pt7b);
    if (s.wifiUp && s.ip[0]) {
        char line[64]; snprintf(line, sizeof(line), "panel %s - auto reconnecting", s.ip);
        textAt(W / 2 - textWidth(line, CLASSIC_FONT) / 2, centerY + 94, line, CLASSIC_FONT);
    }
    // Usage is cached data at this point. Hiding it is safer than presenting
    // stale subscription limits as if they were still live.
    display.drawFastHLine(layout.pad, H - 42, W - layout.pad * 2, GxEPD_BLACK);
    textAt(layout.pad, H - 16, "AUTO RECONNECT", &FreeSansBold9pt7b);
    char tag[64]; snprintf(tag, sizeof(tag), "v%s %.7s", FIRMWARE_VERSION, GIT_SHA);
    textRight(W - layout.pad, H - 16, tag, &FreeSans9pt7b);
}

void drawDashboard(const Snap& s) {
    display.fillScreen(GxEPD_WHITE);
    display.setTextColor(GxEPD_BLACK);
    setInk(false);
    switch (renderFace) {
#if defined(AGENTDECK_TRMNL_75_UI)
        case PaperFace::Aquarium: drawAquariumFace(s); break;
#endif
        case PaperFace::Decision: drawDecisionFace(s); break;
        case PaperFace::Digest:   drawDigestFace(s); break;
        case PaperFace::Roster: {
            const AgentDeckEink::Layout layout = dashboardLayout(s);
            drawBrandHeader(s, layout);
            drawSessionGrid(s, layout);
            drawUsageFooter(s, false, layout);
            break;
        }
        default:
#if defined(AGENTDECK_EPD47_UI)
            drawEp47Glance(s);
#elif defined(BOARD_TRMNL_75) && !defined(BOARD_SIM_PULL)
            // TRMNL 7.5"'s home is the live board itself. GLANCE is only the
            // arbitration name; restoring the proven session-grid hierarchy
            // keeps active work and provider limits visible together.
            {
            const AgentDeckEink::Layout layout = dashboardLayout(s);
            drawBrandHeader(s, layout);
            drawSessionGrid(s, layout);
            drawUsageFooter(s, false, layout);
            }
#else
            drawGlanceFace(s);
#endif
            break;
    }
    // NOTE: no Serial logging here — this runs on Core 1 while Core 0 emits
    // protocol JSON lines (device_info replies, acks). Cross-core prints
    // interleave mid-line and corrupt the newline-framed JSON the daemon
    // parses (observed: device_info replies mangled → daemon kept showing a
    // stale buildHash). Keep render-path logging out of the firmware.
}

// ===== Refresh engine =====

uint32_t lastHash = 0;
uint32_t lastDrawMs = 0;       // start of the last PHYSICAL paint (coalescing floor)
uint32_t lastPaintEndMs = 0;   // end of the last physical paint (NM urgent gap)
uint32_t lastFrameHash = 0;    // FrameHash of the frame on the glass
bool frameHashValid = false;
#if defined(BOARD_LILYGO_EPD47)
AgentDeckEpd47::RefreshState epd47RefreshState;
#else
uint32_t lastFullMs = 0;
uint8_t partialCount = 0;
#endif
bool firstDraw = true;
bool forceFull = false;
bool forceRefresh = false;  // immediate repaint without forcing a hard clear
bool wasSearching = true;
bool wasPairingRequired = false;
char lastTickerShown[104] = "";
uint32_t repaintCountValue = 0;
uint32_t fullRefreshCountValue = 0;
// Single producer (render task), single consumer (network task). Fixed storage
// keeps diagnostics off the heap and prevents cross-core Serial/JSON writes.
struct RefreshCompletion { uint32_t count, full, startedMs, durationMs; };
RefreshCompletion refreshCompletions[4]{};
uint32_t refreshWrite = 0;
uint32_t refreshRead = 0;

bool key1Prev = true, key2Prev = true;
uint32_t keyLastMs = 0;

void recordCompletion(bool actualFull, uint32_t startedMs) {
    // Count at the one choke point that performs physical panel I/O, not at
    // render requests (most of which content-hash/rate/frame gates discard).
    // Relaxed atomics keep device_info reads race-free across the network and
    // UI tasks without putting a lock around a multi-second draw.
    __atomic_add_fetch(&repaintCountValue, 1u, __ATOMIC_RELAXED);
    if (actualFull) __atomic_add_fetch(&fullRefreshCountValue, 1u, __ATOMIC_RELAXED);
    const uint32_t write = __atomic_load_n(&refreshWrite, __ATOMIC_RELAXED);
    const uint32_t read = __atomic_load_n(&refreshRead, __ATOMIC_ACQUIRE);
    // Drop diagnostics if the consumer stalls; count gaps invalidate intervals.
    if ((uint32_t)(write - read) < 4u) {
        refreshCompletions[write % 4u] = {
            __atomic_load_n(&repaintCountValue, __ATOMIC_RELAXED),
            uint32_t(actualFull), startedMs,
            uint32_t(millis() - startedMs)};
        __atomic_store_n(&refreshWrite, write + 1u, __ATOMIC_RELEASE);
    }
}

// Renders `draw` into the frame buffer and puts it on the glass. Returns false
// when the panel was left alone because the frame is pixel-identical to the
// one already shown (`allowSkip`), in which case nothing is counted.
bool refresh(void (*draw)(const Snap&), const Snap& s, bool full, bool allowSkip,
             AgentDeckEpd47::Erase erase = AgentDeckEpd47::Erase::ClearAll) {
    const uint32_t refreshStartedMs = millis();
#if defined(BOARD_LILYGO_EPD47)
    display.hash.reset();
    display.fillScreen(GxEPD_WHITE);
    draw(s);
    const uint32_t frame = display.hash.value;
    if (allowSkip && frameHashValid && frame == lastFrameHash) return false;

    // If the optional retained frame allocation failed, degrade every update
    // to the safe hard-clear path. Record the mode that physically ran, not the
    // requested one, so the anti-ghost schedule and telemetry stay truthful.
    const AgentDeckEpd47::Erase mode = display.prev()
        ? erase : AgentDeckEpd47::Erase::ClearAll;
    constexpr uint16_t rowBytes = SCREEN_W / 2;
    // Up to three bands of changed rows. Cost model from the pinned driver: a
    // band pays a fixed ~185 ms (2 passes x 15 phases x the 5 ms vTaskDelay in
    // provide_out, plus a skip pulse for every row outside it), and every row
    // inside costs ~2 ms (30 driven row outputs; a full 540-row band measured
    // 1.31 s). Splitting therefore pays only across a gap of ~95+ rows: a header
    // stamp and one changed sheet row far below it, not two adjacent lines.
    constexpr uint8_t MAX_BANDS = 3;
    constexpr uint16_t BAND_SPLIT_GAP_ROWS = 96;
    AgentDeckEpd47::Band bands[MAX_BANDS];
    uint8_t bandCount = 0;
    if (mode == AgentDeckEpd47::Erase::Differential) {
        bandCount = AgentDeckEpd47::changedBands(display.prev(), display.pixels(), rowBytes,
                                                 SCREEN_H, bands, MAX_BANDS,
                                                 BAND_SPLIT_GAP_ROWS);
        if (bandCount == 0) {
            // Different writes, same pixels (the freshness stamp excepted, it is
            // paused out of the hash). The glass already shows this frame.
            lastFrameHash = frame;
            frameHashValid = true;
            return false;
        }
    }
    (void)full;
    epd_poweron();
    // epd_draw_grayscale_image() does not erase prior ink and explicitly
    // requires a white surface, so every replacement first drives the old ink
    // out. Only the scheduled anti-ghost sweep uses the hard waveform.
    if (mode == AgentDeckEpd47::Erase::Differential) {
        for (uint8_t b = 0; b < bandCount; b++) {
            const AgentDeckEpd47::Band& band = bands[b];
            const LilyEpdRect area{0, band.first, SCREEN_W, (int32_t)band.rows()};
            const size_t offset = (size_t)band.first * rowBytes;
            if (uint8_t* mask = display.mask()) {
                // Only the changed pixels, only the changed rows (epd47_diff.h).
                AgentDeckEpd47::buildMasked(display.prev(), display.pixels(), mask, rowBytes, band, true);
                epd_draw_image(area, mask + offset, 1 << 1);           // WHITE_ON_WHITE
                AgentDeckEpd47::buildMasked(display.prev(), display.pixels(), mask, rowBytes, band, false);
                epd_draw_grayscale_image(area, mask + offset);
            } else {
                epd_draw_image(area, display.prev() + offset, 1 << 1);  // WHITE_ON_WHITE
                epd_draw_grayscale_image(area, display.pixels() + offset);
            }
            display.retainRows(band.first, band.last);
            AgentDeckEpd47::recordDifferential(epd47RefreshState, (uint16_t)band.first,
                                               (uint16_t)band.last);
        }
    } else {
        epd_clear();
        display.forgetFrame();
        const LilyEpdRect fullArea{0, 0, SCREEN_W, SCREEN_H};
        epd_draw_grayscale_image(fullArea, display.pixels());
        display.retainFrame();
        AgentDeckEpd47::recordHardClear(epd47RefreshState, millis());
    }
    epd_poweroff();
    const bool actualFull = AgentDeckEpd47::isHardClear(mode);
#else
    (void)erase;
#if defined(BOARD_NM_EPD_420)
    // hasPartialUpdate on this driver means partial RAM addressing, not a safe
    // physical partial waveform for the installed tri-color glass. Never call
    // refresh_bw(): every admitted NM repaint is a stock full-color cycle.
    full = true;
#endif
    if (full) {
        display.setFullWindow();
    } else {
#if defined(AGENTDECK_TRMNL_75_UI)
        if (renderFace == PaperFace::Aquarium && lastPaintedFace == PaperFace::Aquarium)
            display.setPartialWindow(0, 384, display.width(), display.height() - 384);
        else
#endif
            display.setPartialWindow(0, 0, display.width(), display.height());
    }
    // One full-height page: firstPage() opens it, draw fills it, and nextPage()
    // is what actually writes and refreshes the panel — so the frame can be
    // judged between the two without touching the glass.
    display.firstPage();
    display.hash.reset();
    draw(s);
    const uint32_t frame = display.hash.value;
    if (allowSkip && frameHashValid && frame == lastFrameHash) return false;
    if (full) {
        partialCount = 0;
        lastFullMs = millis();
    } else {
        partialCount++;
    }
    while (display.nextPage()) draw(s);
#if defined(BOARD_NM_EPD_420)
    // No partial waveform means no previous frame worth keeping: let the
    // controller deep-sleep between cycles; GxEPD2 resets it on the next write.
    display.hibernate();
#else
    // powerOff (NOT hibernate): high voltage off, controller previous-frame
    // RAM retained so the next partial refresh diffs cleanly. See note above.
    display.powerOff();
#endif
    const bool actualFull = full;
#endif
    lastFrameHash = frame;
    frameHashValid = true;
    recordCompletion(actualFull, refreshStartedMs);
    return true;
}

}  // namespace


void Eink::logRefreshCompletions() {
    for (unsigned n = 0; n < 4; ++n) {
        const uint32_t read = __atomic_load_n(&refreshRead, __ATOMIC_RELAXED);
        if (read == __atomic_load_n(&refreshWrite, __ATOMIC_ACQUIRE)) break;
        const RefreshCompletion event = refreshCompletions[read % 4u];
        __atomic_store_n(&refreshRead, read + 1u, __ATOMIC_RELEASE);
        // Network task owns both this output and serial protocol JSON lines.
        Serial.printf("[EinkRefresh] count=%lu full=%lu startedMs=%lu durationMs=%lu\n",
            (unsigned long)event.count, (unsigned long)event.full,
            (unsigned long)event.startedMs, (unsigned long)event.durationMs);
    }
}

namespace Eink {

uint32_t repaintCount() {
    return __atomic_load_n(&repaintCountValue, __ATOMIC_RELAXED);
}

uint32_t fullRefreshCount() {
    return __atomic_load_n(&fullRefreshCountValue, __ATOMIC_RELAXED);
}

uint32_t inputPollMs() {
#if defined(BOARD_LILYGO_EPD47)
    // 250 ms sampling saw a ~100 ms tap only when a sample happened to land
    // inside the contact. A GT911 read is ~0.5 ms of I2C.
    if (Input::touchReady()) return 25;
#endif
    return 250;
}

bool renderPending() {
    return forceFull || forceRefresh;
}

void init() {
    pinMode(PIN_KEY1, INPUT_PULLUP);
    if (PIN_KEY2 != PIN_KEY1) pinMode(PIN_KEY2, INPUT_PULLUP);
#if defined(BOARD_LILYGO_EPD47)
    if (!display.begin()) {
        while (true) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    epd_init();
    display.setRotation(BOARD_EINK_ROTATION);
    u8f.begin(display);
    Serial.printf("[Eink] LilyGo ED047TC2 init %dx%d, PSRAM framebuffer=%u bytes\n",
                  display.width(), display.height(), (unsigned)(SCREEN_W * SCREEN_H / 2));
#else
    SPI.begin(PIN_EPD_SCK, -1, PIN_EPD_MOSI, PIN_EPD_CS);
    // serial_diag_bitrate MUST stay 0: GxEPD2's diagnostics print _PowerOn/
    // _Update_* timing lines from THIS core (Core 1) on every refresh, which
    // interleaves with Core 0's protocol JSON on the shared USB CDC and
    // corrupts newline-framed replies (observed: mangled device_info + inbound
    // parse failures from the TX congestion).
    display.init(0, true, 2, false);
    display.setRotation(BOARD_EINK_ROTATION);
    u8f.begin(display);  // UTF-8/한글 text path (unifont) on the same canvas
    Serial.printf("[Eink] %s init %dx%d, partial=%d\n",
#if defined(AGENTDECK_NM_UI)
                  "GDEY042Z98",
#else
                  "GDEY075T7",
#endif
                  display.width(), display.height(),
                  (int)
                  display.epd2.hasFastPartialUpdate
                  );
#endif
    // static: Snap grew past 5KB (10 rows × work[152] + the multi-row strip)
    // — too big for the loop-task stack alongside the GxEPD2 page render.
    // init() and render() run on the same Core 1 loop task, so one static
    // scratch Snap is race-free.
    static Snap s; snapshot(s);
#if defined(AGENTDECK_EPD47_UI)
    epd47Page = epd47AutomaticPage(s);
#endif
    const bool initialSearching = !s.bridgeConnected;
    renderFace = initialSearching ? PaperFace::Roster : PaperFace::Glance;
#if defined(BOARD_NM_EPD_420)
    // Stock full-colour waveform, from the first cycle on. The driver's
    // fast-full LUT forces a synthetic high-temperature profile; on the on-hand
    // GDEY042Z98 that makes red weak and muddy, and the stock cycle also
    // reconditions both pigment planes after any earlier experimental B/W run.
    // Repaints are gated to an ambient cadence, so fidelity is worth the time.
    display.epd2.selectFastFullUpdate(false);
#endif
    refresh(initialSearching ? drawSearching : drawDashboard, s, true, false);
    lastPaintEndMs = millis();
#if defined(AGENTDECK_EPD47_UI)
    lastPhysicalEpd47Page = epd47Page;
    physicalEpd47PageReady = true;
#endif
#if defined(BOARD_LILYGO_EPD47)
    // Keep the shipped demo's conservative cold-start order: the first
    // epd_poweron -> clear/draw -> epd_poweroff cycle finishes before the
    // external touch header is probed. LilyGo's standalone touch example can
    // also probe earlier, but the complete demo gives attached controllers
    // the longest settle window without keeping panel high voltage enabled.
    Input::touchInit();
    logHeap("lily-epd-touch");
#endif
#if defined(BOARD_NM_EPD_420)
    lastPhysicalFace = renderFace;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const auto kind = AgentDeckEink::classifyStatus(s.rows[i].state);
        if (kind == AgentDeckEink::StatusKind::Attention) lastPhysicalAttention++;
        else if (kind == AgentDeckEink::StatusKind::Processing) lastPhysicalWorking++;
    }
    physicalFaceReady = true;
#endif
    wasSearching = initialSearching;
    wasPairingRequired = s.pairingRequired;
    // init() is once-per-boot on hardware, but the host simulator reuses this
    // translation unit across multiple named scenes. The searching frame above
    // replaces the framebuffer, so invalidate the prior scene hash even when
    // the next scene differs only in hostDisplayOn (intentionally un-hashed).
    lastHash = 0;
    lastTickerShown[0] = '\0';
    firstDraw = false;
    lastDrawMs = millis();
}

void update(float /*dt*/) {
    uint32_t now = millis();
    bool k1 = digitalRead(PIN_KEY1);
    bool k2 = PIN_KEY2 == PIN_KEY1 ? k1 : digitalRead(PIN_KEY2);
    const bool key1Pressed = key1Prev && !k1;
    const bool key2Pressed = key2Prev && !k2;
    const bool key1Released = !key1Prev && k1;
#if defined(BOARD_LILYGO_EPD47)
    if (key1Released && epd47DecisionButtonTracking) {
        const uint32_t heldMs = now - epd47DecisionButtonDownMs;
        epd47DecisionButtonTracking = false;
        static Snap decisionSnap;
        snapshot(decisionSnap);
        if (renderFace == PaperFace::Glance && !Input::touchReady()) {
            if (epd47Page == AgentDeckEpd47::Page::Focus && heldMs >= 850 &&
                decisionSnap.optionCount > 0 && primarySession(decisionSnap, AgentDeckEink::StatusKind::Attention) >= 0 &&
                (!epd47FocusedId[0] || strcmp(epd47FocusedId, decisionSnap.rows[primarySession(decisionSnap, AgentDeckEink::StatusKind::Attention)].id) == 0)) {
                manualFace = PaperFace::Decision;
            } else if (epd47Page != AgentDeckEpd47::Page::Home) epd47Page = AgentDeckEpd47::Page::Home;
            else if (heldMs >= 850) {
                strncpy(epd47FocusedId, epd47PrimaryId, sizeof(epd47FocusedId) - 1);
                epd47FocusedId[sizeof(epd47FocusedId) - 1] = '\0';
                epd47Page = epd47HomeSelection == 0 ? AgentDeckEpd47::Page::Focus :
                    epd47HomeSelection == 1 ? AgentDeckEpd47::Page::Queue : AgentDeckEpd47::Page::Limits;
            } else epd47HomeSelection = (epd47HomeSelection + 1) % 3;
            epd47PageHoldUntilMs = now + FACE_HOLD_MS;
            faceHoldUntilMs = now + FACE_HOLD_MS;
            interactiveLeaseUntilMs = now + FACE_HOLD_MS;
            forceRefresh = true;
            lastHash = 0;
        } else if (renderFace == PaperFace::Decision && !Input::touchReady()) {
            if (decisionSnap.optionCount == 0) {
                suppressedDecisionHash = lastDecisionHash;
                manualFace = PaperFace::Glance;
                interactiveLeaseUntilMs = 0;
                forceFull = true;
            } else if (heldMs >= 850) {
                if (sendDecisionSelection(decisionSnap, epd47DecisionSelection)) {
                    suppressedDecisionHash = lastDecisionHash;
                    manualFace = PaperFace::Glance;
                    faceHoldUntilMs = 0;
                    interactiveLeaseUntilMs = 0;
                    epd47Page = epd47AutomaticPage(decisionSnap);
                    epd47PageHoldUntilMs = now + FACE_HOLD_MS;
                    forceFull = true;
                }
            } else {
                epd47DecisionSelection =
                    (uint8_t)((epd47DecisionSelection + 1) % decisionSnap.optionCount);
                faceHoldUntilMs = now + FACE_HOLD_MS;
                interactiveLeaseUntilMs = now + FACE_HOLD_MS;
                forceRefresh = true;
            }
            lastHash = 0;
        }
    }
#endif
    if ((key1Pressed || key2Pressed) && now - keyLastMs > 300) {
        keyLastMs = now;
        bool keyHandled = false;
        bool keepEpd47PageHold = false;
        bool refreshAfterPress = true;
#if defined(BOARD_LILYGO_EPD47)
        if (key1Pressed && (renderFace == PaperFace::Decision || renderFace == PaperFace::Glance) && !Input::touchReady()) {
            // In button-only mode selection happens on release so a long hold
            // can confirm without also advancing the highlighted option.
            epd47DecisionButtonDownMs = now;
            epd47DecisionButtonTracking = true;
            keyHandled = true;
            refreshAfterPress = false;
        }
#endif
#if defined(BOARD_NM_EPD_420)
        if (!keyHandled && renderFace == PaperFace::Decision && lastDecisionHash != 0) {
            static Snap decisionSnap;
            snapshot(decisionSnap);
            if (key1Pressed && decisionSnap.optionCount > 0) {
                nmDecisionSelection = (uint8_t)((nmDecisionSelection + 1) % decisionSnap.optionCount);
                faceHoldUntilMs = now + FACE_HOLD_MS;
                interactiveLeaseUntilMs = now + FACE_HOLD_MS;
                keyHandled = true;
            } else if (key2Pressed) {
                if (decisionSnap.optionCount > 0 && sendDecisionSelection(decisionSnap, nmDecisionSelection)) {
                    suppressedDecisionHash = lastDecisionHash;
                    manualFace = PaperFace::Glance;
                    faceHoldUntilMs = 0;
                    interactiveLeaseUntilMs = 0;
                }
                keyHandled = true;
            }
        }
#endif
#if defined(AGENTDECK_TRMNL_75_UI)
        if (!keyHandled && renderFace == PaperFace::Decision && lastDecisionHash != 0) {
            static Snap decisionSnap;
            snapshot(decisionSnap);
            if (key1Pressed && decisionSnap.optionCount > 0) {
                inkDecisionSelection =
                    (uint8_t)((inkDecisionSelection + 1) % decisionSnap.optionCount);
                faceHoldUntilMs = now + FACE_HOLD_MS;
                keyHandled = true;
            } else if (key2Pressed) {
                if (decisionSnap.optionCount > 0 && sendDecisionSelection(decisionSnap, inkDecisionSelection)) {
                    suppressedDecisionHash = lastDecisionHash;
                    manualFace = PaperFace::Glance;
                    faceHoldUntilMs = 0;
                }
                keyHandled = true;
            }
        }
#endif
        if (!keyHandled) {
        if (PIN_KEY2 != PIN_KEY1 && key2Pressed) {
            // The same physical escape action from every face. A still-open
            // decision stays suppressed only for this exact question hash; a
            // new question immediately preempts GLANCE again.
            if (renderFace == PaperFace::Decision) suppressedDecisionHash = lastDecisionHash;
            manualFace = PaperFace::Glance;
            faceHoldUntilMs = 0;
            interactiveLeaseUntilMs = 0;
        } else {
#if defined(BOARD_TRMNL_75) && !defined(BOARD_SIM_PULL)
            switch (manualFace) {
                // Board -> aquarium -> digest -> board. ROSTER is the no-daemon
                // fallback and draws the same board here, so a press into it
                // looked like a press that did nothing.
                case PaperFace::Glance: manualFace = PaperFace::Aquarium; break;
                case PaperFace::Aquarium: manualFace = PaperFace::Digest; break;
                default: manualFace = PaperFace::Glance; break;
            }
#else
            // A physical action opens the bounded pull-device lease. On an
            // EPD47 whose touch controller is unavailable, the user key also
            // becomes a deterministic tab-cycle fallback.
#if defined(BOARD_LILYGO_EPD47)
            if (!Input::touchReady() && renderFace == PaperFace::Glance) {
                const uint8_t next = ((uint8_t)epd47Page + 1u) % 4u;
                epd47Page = static_cast<AgentDeckEpd47::Page>(next);
                epd47PageHoldUntilMs = now + FACE_HOLD_MS;
                manualFace = PaperFace::Glance;
                interactiveLeaseUntilMs = now + FACE_HOLD_MS;
                keepEpd47PageHold = true;
            } else {
                if (renderFace == PaperFace::Decision) suppressedDecisionHash = lastDecisionHash;
                manualFace = PaperFace::Glance;
                interactiveLeaseUntilMs = 0;
            }
#else
            if (PIN_KEY1 == PIN_KEY2) {
                if (renderFace == PaperFace::Decision) suppressedDecisionHash = lastDecisionHash;
                if (renderFace == PaperFace::Glance) {
                    manualFace = PaperFace::Digest;
                    interactiveLeaseUntilMs = now + FACE_HOLD_MS;
                } else {
                    manualFace = PaperFace::Glance;
                    interactiveLeaseUntilMs = 0;
                }
            } else {
                manualFace = renderFace == PaperFace::Glance
                    ? PaperFace::Digest : PaperFace::Glance;
                interactiveLeaseUntilMs = now + FACE_HOLD_MS;
            }
#endif
#endif
            faceHoldUntilMs = manualFace == PaperFace::Glance ? 0 : now + FACE_HOLD_MS;
        }
        }
        if (refreshAfterPress) {
            forceFull = true;
            lastHash = 0;  // force redraw even if content unchanged
        }
#if defined(AGENTDECK_EPD47_UI)
        if (refreshAfterPress && !keepEpd47PageHold) epd47PageHoldUntilMs = 0;
#endif
    }
    key1Prev = k1; key2Prev = k2;

#if defined(BOARD_LILYGO_EPD47)
    const Input::TouchEvent touch = Input::touchPoll(now);
    if (touch.gesture == Input::TouchGesture::TAP) {
        static Snap touchSnap;
        snapshot(touchSnap);
        bool handled = false;

        if (renderFace == PaperFace::Decision &&
            touch.x >= 28 && touch.x < W - 28 && touch.y >= 298) {
            constexpr int16_t optionH = 46;
            constexpr int16_t stride = 56;
            const int index = (touch.y - 298) / stride;
            const int offset = (touch.y - 298) % stride;
            const int awaiting = primarySession(touchSnap, AgentDeckEink::StatusKind::Attention);
            if (index >= 0 && index < touchSnap.optionCount && offset < optionH && awaiting >= 0) {
                if (!sendDecisionSelection(touchSnap, (uint8_t)index)) return;
                suppressedDecisionHash = decisionHash(touchSnap);
                epd47Page = epd47AutomaticPage(touchSnap);
                epd47PageHoldUntilMs = now + FACE_HOLD_MS;
                manualFace = PaperFace::Glance;
                faceHoldUntilMs = now + FACE_HOLD_MS;
                interactiveLeaseUntilMs = now + FACE_HOLD_MS;
                handled = true;
            }
        }

        if (!handled && touch.y >= 14 && touch.y <= 62 &&
            touch.x >= EPD47_TAB_X && touch.x < EPD47_TAB_X + EPD47_TAB_W) {
            epd47Page = epd47Page == AgentDeckEpd47::Page::Home && renderFace == PaperFace::Glance
                ? AgentDeckEpd47::Page::Limits : AgentDeckEpd47::Page::Home;
            if (renderFace == PaperFace::Decision) suppressedDecisionHash = lastDecisionHash;
            manualFace = PaperFace::Glance;
            handled = true;
        } else if (!handled && renderFace == PaperFace::Glance &&
                   epd47Page == AgentDeckEpd47::Page::Home && touch.y > 86 && touch.y < 520) {
            // Left column: the primary the HOME painted, not a fresh pick.
            strncpy(epd47FocusedId, epd47PrimaryId, sizeof(epd47FocusedId) - 1);
            epd47FocusedId[sizeof(epd47FocusedId) - 1] = '\0';
            epd47Page = AgentDeckEpd47::Page::Focus;
            if (touch.x >= 562) {
                // A sheet row opens THAT session; the footer line opens the list.
                const int row = (touch.y - EPD47_SHEET_TOP) / EPD47_SHEET_ROW;
                if (touch.y >= EPD47_SHEET_TOP && row < EPD47_SHEET_ROWS && epd47SheetRows[row][0])
                    strncpy(epd47FocusedId, epd47SheetRows[row], sizeof(epd47FocusedId) - 1);
                else
                    epd47Page = AgentDeckEpd47::Page::Queue;
            } else if (touch.y >= 470) {
                epd47Page = AgentDeckEpd47::Page::Queue;
            }
            manualFace = PaperFace::Glance;
            handled = true;
        } else if (!handled && renderFace == PaperFace::Glance &&
                   epd47Page == AgentDeckEpd47::Page::Queue && touch.y >= EPD47_QUEUE_TOP) {
            const int row = (touch.y - EPD47_QUEUE_TOP) / (EPD47_QUEUE_ROW + EPD47_QUEUE_GAP);
            if (row < EPD47_QUEUE_ROWS && epd47PaintedRows[row][0]) {
                strncpy(epd47FocusedId, epd47PaintedRows[row], sizeof(epd47FocusedId) - 1);
                epd47Page = AgentDeckEpd47::Page::Focus;
                manualFace = PaperFace::Glance;
                handled = true;
            }
        } else if (!handled && renderFace == PaperFace::Glance &&
                   epd47Page == AgentDeckEpd47::Page::Focus && touch.y > 86 && touch.y < 470 &&
                   touchSnap.optionCount > 0 && primarySession(touchSnap, AgentDeckEink::StatusKind::Attention) >= 0 &&
                   (!epd47FocusedId[0] || strcmp(epd47FocusedId, touchSnap.rows[primarySession(touchSnap, AgentDeckEink::StatusKind::Attention)].id) == 0)) {
            manualFace = PaperFace::Decision;
            handled = true;
        }
        if (handled) {
            epd47PageHoldUntilMs = now + FACE_HOLD_MS;
            faceHoldUntilMs = now + FACE_HOLD_MS;
            interactiveLeaseUntilMs = now + FACE_HOLD_MS;
        }

        if (handled) {
            // Bypass the coalesce gate. The refresh policy will differentially
            // erase the prior frame unless a scheduled hard clear is due.
            forceFull = true;
            lastHash = 0;
            epd47LastTouchMs = now;
        }
    }
    // One hard sweep after the tap session ends: quiet differential erases
    // leave grayscale residue, and the flash costs least attention when the
    // user has already stopped touching.
    if (AgentDeckEpd47::postInteractionSweepDue(
            epd47LastTouchMs, epd47RefreshState, now,
            EPD47_POST_TOUCH_SWEEP_QUIET_MS)) {
        epd47LastTouchMs = 0;
        epd47PostTouchSweepDue = true;
        forceRefresh = true;
        lastHash = 0;
    }
#endif
}

void render() {
    uint32_t now = millis();
    static Snap s; snapshot(s);  // static: see init() — Snap outgrew the task stack

    // TRMNL 7.5" intentionally ignores the host Mac's display-sleep state. E-ink
    // retains the dashboard without panel refresh power, and this board is
    // always USB-powered, so replacing useful status with an asleep card saves
    // no meaningful display energy. Content updates continue while the Mac is
    // awake even if its monitors are off.

    bool searching = !s.bridgeConnected;
    const bool leaseActive = interactiveLeaseActive(now);
    const bool faceHeld = manualFace == PaperFace::Aquarium ||
        (faceHoldUntilMs != 0 && (int32_t)(faceHoldUntilMs - now) > 0);
#if defined(AGENTDECK_EPD47_UI)
    const bool pageHeld = epd47PageHoldUntilMs != 0 &&
                          (int32_t)(epd47PageHoldUntilMs - now) > 0;
    if (!pageHeld) {
        epd47PageHoldUntilMs = 0;
        epd47Page = AgentDeckEpd47::Page::Home;
    }
#endif
    const int awaiting = primarySession(s, AgentDeckEink::StatusKind::Attention);
    // No automatic ANSWER. A finished turn used to replace the board for eight
    // minutes (on TRMNL the lease is always open, so after every reply): the
    // fixed-zone board vanished for a page nobody asked for, and the latest
    // result is already on the board (card work line + recent strip). ANSWER is
    // reserved for the voice-turn receipt of the surface contract, which needs
    // a capture path no board has yet.
    lastDecisionHash = decisionHash(s);
#if defined(AGENTDECK_EPD47_UI)
    if (lastDecisionHash != epd47SelectionDecisionHash) {
        epd47SelectionDecisionHash = lastDecisionHash;
        epd47DecisionSelection = 0;
    }
#endif
#if defined(AGENTDECK_NM_UI)
    if (lastDecisionHash != nmSelectionDecisionHash) {
        nmSelectionDecisionHash = lastDecisionHash;
        nmDecisionSelection = 0;
    }
#endif
#if defined(AGENTDECK_TRMNL_75_UI)
    if (lastDecisionHash != inkSelectionDecisionHash) {
        inkSelectionDecisionHash = lastDecisionHash;
        inkDecisionSelection = 0;
    }
#endif
    if (searching) {
        renderFace = manualFace == PaperFace::Aquarium ? PaperFace::Aquarium : PaperFace::Roster;
#if defined(AGENTDECK_EPD47_UI)
    } else if (faceHeld) {
        // A touch-selected tab/face owns the body for eight minutes. New work
        // is announced in the footer but does not steal the user's page.
        renderFace = manualFace;
#endif
    } else if (awaiting >= 0 && s.optionCount > 0 && lastDecisionHash != suppressedDecisionHash && leaseActive) {
        renderFace = PaperFace::Decision;
    } else if (manualFace == PaperFace::Aquarium) {
        renderFace = PaperFace::Aquarium;
    } else if (!searching && faceHoldUntilMs != 0 && (int32_t)(faceHoldUntilMs - now) > 0) {
        renderFace = manualFace;
    } else {
        manualFace = PaperFace::Glance;
        faceHoldUntilMs = 0;
        renderFace = PaperFace::Glance;
    }
    uint32_t h = paperHash(s, renderFace);
    // Re-stamp a panel whose content has sat unchanged for STAMP_REFRESH_MS,
    // so "as of" keeps proving the board alive (see STAMP_REFRESH_MS).
#if defined(AGENTDECK_EINK_STAMP)
    const bool stampDue = !firstDraw && s.asOf[0] && s.bridgeConnected && s.hostDisplayOn &&
                          (uint32_t)(now - lastDrawMs) >= STAMP_REFRESH_MS;
#else
    const bool stampDue = false;
#endif
#if defined(BOARD_LILYGO_EPD47)
    const bool sweepDue = epd47PostTouchSweepDue;
#else
    const bool sweepDue = false;
#endif
    if (h == lastHash && !forceFull && !forceRefresh && !stampDue && !sweepDue) return;
    bool urgentTransition = searching != wasSearching || s.pairingRequired != wasPairingRequired;
#if defined(BOARD_NM_EPD_420)
    uint8_t nmAttention = 0, nmWorking = 0;
    for (uint8_t i = 0; i < s.rowCount; i++) {
        const auto kind = AgentDeckEink::classifyStatus(s.rows[i].state);
        if (kind == AgentDeckEink::StatusKind::Attention) nmAttention++;
        else if (kind == AgentDeckEink::StatusKind::Processing) nmWorking++;
    }
    // Settled-count bypass: render() runs every loop tick, so this re-evaluates
    // until the pending change either settles into a repaint or the counts
    // bounce back and clear the candidate. A flap never settles.
    bool countSettled = false;
    if (nmAttention != lastPhysicalAttention || nmWorking != lastPhysicalWorking) {
        if (nmAttention != nmPendingAttention || nmWorking != nmPendingWorking) {
            nmPendingAttention = nmAttention;
            nmPendingWorking = nmWorking;
            nmCountStableSinceMs = now;
        } else if ((uint32_t)(now - nmCountStableSinceMs) >= AgentDeckNm::COUNT_SETTLE_MS) {
            countSettled = true;
        }
    } else {
        nmPendingAttention = 255;
        nmPendingWorking = 255;
    }
    AgentDeckNm::GateInput gate;
    gate.userAction = forceFull || forceRefresh;
    gate.firstPaint = firstDraw || !physicalFaceReady;
    gate.linkChanged = urgentTransition;
    gate.faceChanged = renderFace != lastPhysicalFace;
    gate.attentionRose = nmAttention > lastPhysicalAttention;
    gate.countSettled = countSettled;
    gate.sincePaintStartMs = (uint32_t)(now - lastDrawMs);
    gate.sincePaintEndMs = (uint32_t)(now - lastPaintEndMs);
    if (!AgentDeckNm::shouldPaint(gate)) return;
#endif
    const bool galleryTransition = renderFace != lastPaintedFace &&
        (renderFace == PaperFace::Aquarium || lastPaintedFace == PaperFace::Aquarium);
    uint8_t aquariumAttention = 0;
    if (renderFace == PaperFace::Aquarium) {
        for (uint8_t i = 0; i < s.rowCount; i++) if (isAwaiting(s.rows[i].state)) aquariumAttention++;
    }
#if !defined(BOARD_NM_EPD_420)
    urgentTransition = urgentTransition || galleryTransition ||
        (renderFace == PaperFace::Aquarium && aquariumAttention > lastAquariumAttention);
    const uint32_t interval = renderFace == PaperFace::Aquarium ? 60000UL : MIN_REFRESH_INTERVAL_MS;
    if (!forceFull && !forceRefresh && !urgentTransition && !stampDue && !sweepDue &&
        (now - lastDrawMs) < interval) return;  // coalesce bursts
#endif

    bool painted;
#if defined(BOARD_LILYGO_EPD47)
    // A logical page transition is not a pigment reset. It gets the same quiet
    // masked update as every other content replacement, and it does not reset
    // the residue the next hard clear is scheduled from.
    const bool epd47HardClear = AgentDeckEpd47::hardClearDue(
        epd47RefreshState, firstDraw, now, EPD47_STRIP_BUDGET,
        FULL_MAX_AGE_MS) || sweepDue;
    epd47PostTouchSweepDue = false;
    const AgentDeckEpd47::Erase epd47Erase =
        AgentDeckEpd47::chooseErase(epd47HardClear);
    // An identical frame is left alone, except for the post-touch sweep (its
    // whole point is a clean glass) and a due re-stamp (the stamp is the change).
    painted = refresh(searching ? drawSearching : drawDashboard, s,
                      epd47HardClear, !sweepDue && !stampDue, epd47Erase);
#else
    // A milestone ticker row replacing another under a partial waveform
    // leaves the old text ghosted beneath the new — on the panel it reads as
    // overlapping print, not as fading. Text-on-text is the one ghost worth a
    // full flash on its own; `lastTickerShown` was recorded for exactly this
    // and nothing consumed it. Guarded on a previous value so the first row
    // after boot rides `firstDraw`.
    const bool tickerReplaced = lastTickerShown[0] != '\0' && s.tickerCount > 0 &&
        strncmp(lastTickerShown, s.tickerText[0], sizeof(lastTickerShown) - 1) != 0;
    bool full = forceFull || firstDraw || galleryTransition ||
                (renderFace != PaperFace::Aquarium && tickerReplaced) ||
                partialCount >= FULL_EVERY_N_PARTIALS ||
                (now - lastFullMs) > FULL_MAX_AGE_MS ||
                (searching != wasSearching);
#if defined(AGENTDECK_EPD47_UI)
    // Host preview: mirror the visible page-replacement behavior even though it
    // has no physical waveform or retained-panel state.
    full = full || !physicalEpd47PageReady || epd47Page != lastPhysicalEpd47Page;
#endif
#if defined(BOARD_NM_EPD_420)
    // The installed tri-color glass darkens under refresh_bw(), even when the
    // RAM window excludes every red pixel. Stock full-color waveform only.
    full = true;
#endif
    // Keep transport-offline distinct from a live daemon with an empty roster.
    // init() already uses this split; subsequent refreshes must preserve it or
    // the first timed repaint replaces OFFLINE with "no active sessions".
    // A key press is the reader asking for a clean panel, so it always cycles
    // the glass (KEY1/KEY2 on TRMNL, BOOT/USER on NM); everything else skips a
    // pixel-identical frame.
    painted = refresh(searching && renderFace != PaperFace::Aquarium ? drawSearching : drawDashboard,
                      s, full, !forceFull && !firstDraw && !stampDue);
#endif

#if defined(AGENTDECK_EPD47_UI)
    lastPhysicalEpd47Page = epd47Page;
    physicalEpd47PageReady = true;
#endif

#if defined(BOARD_NM_EPD_420)
    lastPhysicalFace = renderFace;
    lastPhysicalAttention = nmAttention;
    lastPhysicalWorking = nmWorking;
    physicalFaceReady = true;
#endif

    displayedDecisionHash = renderFace == PaperFace::Decision ? decisionHash(s) : 0;
    if (renderFace == PaperFace::Decision) displayedDecision = s.decision;
    else displayedDecision.ready = false;
    lastHash = h;
    lastPaintedFace = renderFace;
    lastAquariumAttention = aquariumAttention;
    if (painted) {
        // The coalescing floor and the re-stamp clock run from physical paints;
        // a skipped identical frame changed nothing on the glass.
        lastDrawMs = now;
        lastPaintEndMs = millis();
    }
    firstDraw = false;
    forceFull = false;
    forceRefresh = false;
    wasSearching = searching;
    wasPairingRequired = s.pairingRequired;
    strncpy(lastTickerShown, s.tickerCount > 0 ? s.tickerText[0] : "", sizeof(lastTickerShown) - 1);
    lastTickerShown[sizeof(lastTickerShown) - 1] = '\0';
}

}  // namespace Eink

#endif  // BOARD_EINK_SURFACE
