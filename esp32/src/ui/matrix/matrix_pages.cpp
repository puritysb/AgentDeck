#include "../companion/assistant_status.h"
#include "../../util/background_work.generated.h"
#include "../companion/dot_companion.h"
#include "../product_palette.generated.h"
#include "util/usage_severity.generated.h"
#ifdef BOARD_LED8X32
#include "../../util/usage_presentation.generated.h"
#include "../../util/usage_rows.h"
#include "matrix_pages.h"
#include "matrix_font.h"
#include "matrix_reading.h"
#include "official_dot_glyphs_generated.h"
#include "config.h"
#include "state/agent_state.h"
#include "state/ci_wait_generated.h"
#include "ui/product_palette.generated.h"
#include "../../../boards/board_config.h"
#include "net/wifi_manager.h"
#include "net/serial_client.h"
#include "net/ws_client.h"
#include <WiFi.h>
#include <cmath>
#include <cstdio>

extern DashboardState g_state;
namespace Matrix { extern float smoothBrightness; }
using Matrix::smoothBrightness;

// ===== Helpers =====

// Is the display in low-brightness mode? (dark room)
static bool isDimMode() { return smoothBrightness < 40; }

// Forward declarations (definitions follow below)
static inline int xyToIdx(int x, int y);
static inline void setPixel(CRGB* leds, int x, int y, CRGB color);

static bool isCodexAgentType(const char* agentType) {
    return agentType &&
           (strcmp(agentType, "codex-cli") == 0 ||
            strcmp(agentType, "codex-app") == 0);
}

// Build a disconnect status line. Returns color for rendering.
// Called with state lock NOT held; reads g_state internally.
// Disconnect is a benign idle state, not an error — keep labels short and
// render in a cool neutral grey so the display doesn't demand attention.
static CRGB buildDisconnectMsg(char* out, size_t outSize) {
    bool wifiNow = Net::wifiConnected();
    bool serialNow = Net::serialConnected();

    lockState();
    uint32_t lastMs = g_state.lastMessageMs;
    const bool pairingRequired = g_state.pairingRequired;
    unlockState();

    bool everGotData = (lastMs != 0);
    const CRGB grey = CRGB(40, 40, 45);  // cool neutral grey

    if (pairingRequired) {
        snprintf(out, outSize, "USB PAIR");
        return CRGB(ProductPalette::UiAttn);
    }

    // Previously connected — daemon went away. Show OFFLINE regardless of
    // WiFi state (serial-only devices don't need WiFi to work).
    if (everGotData) {
        snprintf(out, outSize, "OFFLINE");
        return grey;
    }

    // Never connected: distinguish WiFi issue from bridge discovery.
    if (!wifiNow && !serialNow) {
        snprintf(out, outSize, "NO WIFI");
    } else {
        snprintf(out, outSize, "FINDING");
    }
    return grey;
}

// Render a static, centered disconnect label. A held OFFLINE frame should use
// as little power as practical, and only amber awaiting is allowed to animate.
static void renderDisconnectStatus(CRGB* leds, float animTime) {
    (void)animTime;
    char msg[16];
    CRGB color = buildDisconnectMsg(msg, sizeof(msg));
    if (isDimMode()) {
        color = CRGB(color.r / 2, color.g / 2, color.b / 2);
    }

    int textW = MatrixFont::textWidth(msg);
    int x = (MATRIX_W - textW) / 2;
    MatrixFont::drawScrollText(leds, msg, x, 1, color, MATRIX_W, MATRIX_H);
    const CRGB accent = isDimMode() ? CRGB(0, 10, 13) : CRGB(0, 22, 28);
    setPixel(leds, 0, 1, accent);
    setPixel(leds, MATRIX_W - 1, 1, accent);
    setPixel(leds, 0, MATRIX_H - 2, accent);
    setPixel(leds, MATRIX_W - 1, MATRIX_H - 2, accent);
}

static inline int xyToIdx(int x, int y) {
    if (x < 0 || x >= MATRIX_W || y < 0 || y >= MATRIX_H) return -1;
    return (y % 2 == 0) ? (y * MATRIX_W + x) : (y * MATRIX_W + (MATRIX_W - 1 - x));
}

static inline void setPixel(CRGB* leds, int x, int y, CRGB color) {
    int idx = xyToIdx(x, y);
    if (idx >= 0) leds[idx] = color;
}

// Battery-style gauge (no label, wider)
static void drawBatteryGauge(CRGB* leds, int x0, int y0, int w, int h, float percent) {
    if (percent < 0) percent = 0;
    if (percent > 100) percent = 100;
    float remaining = 100.0f - percent;

    CRGB border = CRGB(60, 60, 60);
    // Outline
    for (int x = x0; x < x0 + w; x++) {
        setPixel(leds, x, y0, border);
        setPixel(leds, x, y0 + h - 1, border);
    }
    for (int y = y0; y < y0 + h; y++) {
        setPixel(leds, x0, y, border);
        setPixel(leds, x0 + w - 1, y, border);
    }
    // Battery nub
    for (int y = y0 + 1; y < y0 + h - 1; y++) {
        setPixel(leds, x0 + w, y, CRGB(40, 40, 40));
    }

    // Fill (remaining = filled, used = empty)
    int innerW = w - 2;
    int fillPx = (int)(remaining / 100.0f * innerW);

    const CRGB fillColor(UsageSeverity::color(percent));

    for (int x = 0; x < innerW; x++) {
        CRGB c = (x < fillPx) ? fillColor : CRGB(12, 12, 12);
        for (int y = y0 + 1; y < y0 + h - 1; y++) {
            setPixel(leds, x0 + 1 + x, y, c);
        }
    }
}

// Parse reset time string into total minutes
// "1h 23m" → 83, "2d 4h" → 3120, "45m" → 45
static int parseResetMinutes(const char* reset) {
    int total = 0;
    int num = 0;
    for (int i = 0; reset[i]; i++) {
        char c = reset[i];
        if (c >= '0' && c <= '9') {
            num = num * 10 + (c - '0');
        } else if (c == 'd' || c == 'D') {
            total += num * 24 * 60;
            num = 0;
        } else if (c == 'h' || c == 'H') {
            total += num * 60;
            num = 0;
        } else if (c == 'm' || c == 'M') {
            total += num;
            num = 0;
        }
    }
    return total + num;  // trailing number without unit = minutes
}

static inline uint8_t clamp8(int v) { return v > 255 ? 255 : (uint8_t)v; }

// Accent color whose brightness is TIED to the body's brightness. A lit accent
// (eyes / marking / highlight) must never be brighter than what the dim body can
// support, or it floats as a lone dot / disembodied eyes when the creature is in
// an idle/dormant (near-black body) state. `hue` is the accent at full brightness;
// the result is that hue scaled to ~`boost`× the body's luminance (capped).
static CRGB accentScaled(CRGB hue, CRGB body, float boost) {
    uint8_t bodyMax = body.r;
    if (body.g > bodyMax) bodyMax = body.g;
    if (body.b > bodyMax) bodyMax = body.b;
    float s = (bodyMax / 255.0f) * boost;
    if (s > 1.0f) s = 1.0f;
    return CRGB(clamp8((int)(hue.r * s)), clamp8((int)(hue.g * s)), clamp8((int)(hue.b * s)));
}

static CRGB scaleByBody(CRGB hue, CRGB body, float boost) {
    uint8_t bodyMax = body.r;
    if (body.g > bodyMax) bodyMax = body.g;
    if (body.b > bodyMax) bodyMax = body.b;
    float s = (bodyMax / 255.0f) * boost;
    if (s > 1.0f) s = 1.0f;
    return CRGB(clamp8((int)(hue.r * s)), clamp8((int)(hue.g * s)), clamp8((int)(hue.b * s)));
}

// Render an 8×8 alpha mask rasterized from the canonical design/brand SVG.
// TC001 used to carry unrelated 5×6 approximations; keeping the native 8-row
// resolution preserves the official outline/cutouts and still fits four marks
// across the 32-column panel.
static void drawOfficialMatrixGlyph(CRGB* leds, int x0, const uint8_t* alpha,
                                    CRGB bodyColor, bool rainbow = false) {
    for (int row = 0; row < OfficialDotGlyphs::SIZE; row++) {
        for (int col = 0; col < OfficialDotGlyphs::SIZE; col++) {
            uint8_t a = alpha[row * OfficialDotGlyphs::SIZE + col];
            if (a < 12) continue;
            CRGB color = bodyColor;
            if (rainbow) {
                static const CRGB bands[8] = {
                    CRGB(92, 214, 77), CRGB(31, 198, 179), CRGB(58, 199, 235),
                    CRGB(245, 203, 36), CRGB(255, 82, 65), CRGB(183, 92, 182),
                    CRGB(102, 111, 225), CRGB(36, 126, 255),
                };
                color = scaleByBody(bands[col], bodyColor, 1.45f);
            }
            color = CRGB(
                (uint8_t)((uint16_t)color.r * a / 255),
                (uint8_t)((uint16_t)color.g * a / 255),
                (uint8_t)((uint16_t)color.b * a / 255));
            setPixel(leds, x0 + col, row, color);
        }
    }
    // Source feature masks preserve eyes and terminal marks rather than treating
    // every opaque source pixel as the same body tint. Fixed flash data only.
    const OfficialDotGlyphs::FeatureLayer* layers = nullptr;
    size_t count = 0;
    if (alpha == OfficialDotGlyphs::CLAUDE_CODE) {
        layers = OfficialDotGlyphs::CLAUDE_CODE_FEATURES;
        count = OfficialDotGlyphs::CLAUDE_CODE_FEATURE_COUNT;
    } else if (alpha == OfficialDotGlyphs::CODEX) {
        layers = OfficialDotGlyphs::CODEX_FEATURES;
        count = OfficialDotGlyphs::CODEX_FEATURE_COUNT;
    } else if (alpha == OfficialDotGlyphs::OPEN_CLAW) {
        layers = OfficialDotGlyphs::OPEN_CLAW_FEATURES;
        count = OfficialDotGlyphs::OPEN_CLAW_FEATURE_COUNT;
    }
    uint8_t brightness = bodyColor.r;
    if (bodyColor.g > brightness) brightness = bodyColor.g;
    if (bodyColor.b > brightness) brightness = bodyColor.b;
    for (size_t i = 0; i < count; ++i) {
        const auto& layer = layers[i];
        for (int y = 0; y < layer.height; ++y) {
            for (int x = 0; x < layer.width; ++x) {
                const uint8_t a = layer.alpha[y * layer.width + x];
                if (a == 0) continue;
                const int idx = xyToIdx(x0 + layer.x + x, layer.y + y);
                if (idx < 0) continue;
                const CRGB feature(uint16_t(layer.red) * brightness / 255,
                                   uint16_t(layer.green) * brightness / 255,
                                   uint16_t(layer.blue) * brightness / 255);
                const CRGB body = leds[idx];
                // Alpha composite black features too; black never means absent.
                leds[idx] = CRGB((uint16_t(feature.r) * a + uint16_t(body.r) * (255 - a)) / 255,
                                 (uint16_t(feature.g) * a + uint16_t(body.g) * (255 - a)) / 255,
                                 (uint16_t(feature.b) * a + uint16_t(body.b) * (255 - a)) / 255);
            }
        }
    }
}

// Tiny state dot in bottom-right corner of USAGE page (row 7, col 31)
// Shows brightest active agent state so user can glance at activity without
// waiting for the AGENTS page.
static void drawStateDot(CRGB* leds, float animTime) {
    lockState();
    uint8_t sessionCount = g_state.sessionCount;
    // Find most active state among live non-daemon sessions
    enum { ST_NONE, ST_IDLE, ST_PROCESSING, ST_AWAITING } best = ST_NONE;
    for (int i = 0; i < sessionCount; i++) {
        if (!g_state.sessions[i].alive) continue;
        if (strcmp(g_state.sessions[i].agentType, "daemon") == 0) continue;
        if (strcmp(g_state.sessions[i].state, "processing") == 0) { if (best < ST_PROCESSING) best = ST_PROCESSING; }
        if (strstr(g_state.sessions[i].state, "awaiting")) { if (best < ST_AWAITING) best = ST_AWAITING; }
        else if (strcmp(g_state.sessions[i].state, "idle") == 0) { if (best < ST_IDLE) best = ST_IDLE; }
    }
    unlockState();

    CRGB c = CRGB::Black;
    switch (best) {
        case ST_PROCESSING: {
            c = CRGB(200, 120, 90);
            break;
        }
        case ST_AWAITING: {
            // Attention may breathe, but it must never disappear on an 8-row
            // matrix. Keep a 45% luminance floor throughout the pulse.
            float wave = 0.5f + 0.5f * sinf(animTime * 3.0f);
            float pulse = 0.45f + 0.55f * wave;
            c = CRGB((uint8_t)(200 * pulse), (uint8_t)(140 * pulse), 0);
            break;
        }
        case ST_IDLE:
            c = CRGB(25, 15, 12);  // dim terracotta
            break;
        default:
            return;  // no sessions — no dot
    }
    setPixel(leds, 31, 7, c);
}

// Gauge color matching Pixoo palette
static CRGB gaugeColor(float percent, float animTime) {
    return CRGB(UsageSeverity::color(percent));
}

// Window labels follow the reported length, never the primary/secondary slot.
static void windowLabel(int minutes, const char* fallback, char (&out)[5]) {
    if (minutes > 0 && minutes < 60) snprintf(out, sizeof(out), "%dM", minutes);
    else if (minutes >= 60 && minutes < 1440 && minutes % 60 == 0)
        snprintf(out, sizeof(out), "%dH", minutes / 60);
    else if (minutes >= 1440 && minutes <= 99 * 1440 && minutes % 1440 == 0)
        snprintf(out, sizeof(out), "%dD", minutes / 1440);
    else snprintf(out, sizeof(out), "%s", fallback);
}

// Provider identity introduces each window; its countdown keeps the window
// label in the left column, with no R prefix, scrolling or percentage rail.
// Use bounded stack text:
// TC001 has no PSRAM, and this path runs on every frame.
static void renderGaugePair(CRGB* leds, float animTime,
                            float first, const char* firstLabel,
                            float second, const char* secondLabel,
                            const uint8_t* glyph, CRGB brand, bool remaining = false, const char* firstReset = "", const char* secondReset = "") {
    const bool useSecond = MatrixReading::second(animTime, first >= 0, second >= 0);
    float percent = useSecond ? second : first;
    if (!std::isfinite(percent) || percent < 0) return;
    percent = fminf(100.0f, fmaxf(0.0f, percent));
    // LU leaves room for 100% within the 23-pixel text area.
    const char* label = remaining ? "LU" : (useSecond ? secondLabel : firstLabel);
    if (MatrixReading::countdown(animTime)) {
        const int timeX = MatrixFont::textWidth(label) + 2;
        char resetText[8];
        MatrixReading::resetText(useSecond ? secondReset : firstReset,
                                 (MATRIX_W - timeX + 1) / 4, resetText);
        MatrixFont::drawScrollText(leds, label, 0, 1, CRGB(ProductPalette::UiHudSubtext), MATRIX_W, MATRIX_H);
        MatrixFont::drawScrollText(leds, resetText, timeX, 1, CRGB(ProductPalette::UiCyan), MATRIX_W, MATRIX_H);
        return;
    }
    drawOfficialMatrixGlyph(leds, 0, glyph, brand);
    char reading[12];
    snprintf(reading, sizeof(reading), "%s%d%%", label, (int)(percent + 0.5f));
    // MCP100% exceeds the 23-pixel reading area. The usage rail below still
    // conveys a percentage; keep MCP's quantity label intact.
    if (MatrixFont::textWidth(reading) > MATRIX_W - 9)
        snprintf(reading, sizeof(reading), "%s%d", label, (int)(percent + 0.5f));
    const CRGB severity(UsageSeverity::color(remaining ? 100.0f - percent : percent));
    const int numberX = 9 + MatrixFont::textWidth(label) + 1;
    MatrixFont::drawScrollText(leds, label, 9, 1, CRGB(160, 170, 180), MATRIX_W, MATRIX_H);
    MatrixFont::drawScrollText(leds, reading + strlen(label), numberX, 1, severity, MATRIX_W, MATRIX_H);
    const int fill = (int)(percent * 21.0f / 100.0f + 0.5f);
    for (int x = 0; x < 21; ++x)
        setPixel(leds, 9 + x, 7, x < fill ? severity : CRGB(4, 4, 6));
}

// ================================================================
// PAGE 1: USAGE — Full-screen 5H/7D with slide transition
// ================================================================
void MatrixPages::renderUsage(CRGB* leds, float animTime) {
    lockState();
    bool connected = g_state.wsConnected || Net::serialConnected();
    float pct5h = g_state.usageStale ? -1.0f : g_state.fiveHourPercent;
    float pct7d = g_state.usageStale ? -1.0f : g_state.sevenDayPercent;
    char firstReset[20], secondReset[20];
    snprintf(firstReset,sizeof(firstReset),"%s",g_state.fiveHourReset);
    snprintf(secondReset,sizeof(secondReset),"%s",g_state.sevenDayReset);
    unlockState();

    if (!connected) {
        renderDisconnectStatus(leds, animTime);
        return;
    }

    if (pct5h < 0 && pct7d < 0) {
        CRGB dimColor = CRGB(30, 30, 40);
        MatrixFont::drawScrollText(leds, "---", 10, 2, dimColor, MATRIX_W, MATRIX_H);
        return;
    }

    renderGaugePair(leds, animTime, pct5h, "5H", pct7d, "7D", OfficialDotGlyphs::CLAUDE_CODE, CRGB(192, 112, 88), false, firstReset, secondReset);

    // State dot overlay — shows agent activity on gauge page
    drawStateDot(leds, animTime);
}

// ================================================================
// PAGE 2: CODEX — Primary/secondary token-limit windows
// ================================================================
void MatrixPages::renderCodex(CRGB* leds, float animTime) {
    lockState();
    bool connected = g_state.wsConnected || Net::serialConnected();
    float primary = g_state.codexPrimaryPercent;
    float secondary = g_state.codexSecondaryPercent;
    char firstReset[20],secondReset[20];
    snprintf(firstReset,sizeof(firstReset),"%s",g_state.codexPrimaryReset);
    snprintf(secondReset,sizeof(secondReset),"%s",g_state.codexSecondaryReset);
    char primaryLabel[5], secondaryLabel[5];
    windowLabel(g_state.codexPrimaryMinutes, "P", primaryLabel);
    windowLabel(g_state.codexSecondaryMinutes, "S", secondaryLabel);
    // An exhausted account window hands the page to the Luna reserve, read as
    // what is LEFT (the shared UsagePresentation rule every surface uses).
    const bool remaining = UsagePresentation::lunaActive(primary, secondary, g_state.codexLunaPercent);
    // Purchased credits outrank the reserve on this one-reading page: they
    // are what the account is actually spending (selectedCodexCredits).
    char credits[8];
    UsageRows::codexCreditsKey(g_state, credits, sizeof(credits));
    if (remaining) {
        snprintf(firstReset,sizeof(firstReset),"%s",g_state.codexLunaReset);
        primary = 100.0f - g_state.codexLunaPercent;
        secondary = -1.0f;
        snprintf(primaryLabel, sizeof(primaryLabel), "LUNA");
    }
    unlockState();

    if (!connected) {
        renderDisconnectStatus(leds, animTime);
        return;
    }
    if (credits[0]) {
        // A balance has no cap: the number in neutral white and no rail —
        // a fill or a severity colour would be invented. "CR" rides along
        // only when both fit the 23-pixel reading area ("CR950", not "CR62.5K").
        drawOfficialMatrixGlyph(leds, 0, OfficialDotGlyphs::CODEX, CRGB(97, 102, 224));
        int x = 9;
        if (MatrixFont::textWidth("CR") + 1 + MatrixFont::textWidth(credits) <= MATRIX_W - 9) {
            MatrixFont::drawScrollText(leds, "CR", x, 1, CRGB(160, 170, 180), MATRIX_W, MATRIX_H);
            x += MatrixFont::textWidth("CR") + 1;
        }
        MatrixFont::drawScrollText(leds, credits, x, 1, CRGB(200, 205, 215), MATRIX_W, MATRIX_H);
    } else {
        renderGaugePair(leds, animTime, primary, primaryLabel, secondary, secondaryLabel, OfficialDotGlyphs::CODEX, CRGB(97, 102, 224), remaining, firstReset, secondReset);
    }
    drawStateDot(leds, animTime);
}

// ================================================================
// PAGE 2b: Z.AI — GLM Coding Plan windows (#350). Same gauge pair as the
// Codex page; the secondary window meters MCP TOOL CALLS when quantity=mcp
// (the label rule lives in the state flag, this page only chooses the glyph
// palette tint — quantity semantics never ride a color).
// ================================================================
void MatrixPages::renderZai(CRGB* leds, float animTime) {
    lockState();
    bool connected = g_state.wsConnected || Net::serialConnected();
    float primary = g_state.zaiPrimaryPercent;
    float secondary = g_state.zaiSecondaryPercent;
    bool secondaryIsMcp = g_state.zaiSecondaryIsMcp;
    char firstReset[20],secondReset[20];
    snprintf(firstReset,sizeof(firstReset),"%s",g_state.zaiPrimaryReset);
    snprintf(secondReset,sizeof(secondReset),"%s",g_state.zaiSecondaryReset);
    char primaryLabel[5], secondaryLabel[5];
    windowLabel(g_state.zaiPrimaryMinutes, "P", primaryLabel);
    windowLabel(g_state.zaiSecondaryMinutes, "S", secondaryLabel);
    unlockState();

    if (!connected) {
        renderDisconnectStatus(leds, animTime);
        return;
    }
    renderGaugePair(leds, animTime, primary, primaryLabel, secondary, secondaryIsMcp ? "MCP" : secondaryLabel, OfficialDotGlyphs::ZAI, CRGB(31, 99, 236), false, firstReset, secondReset);
    drawStateDot(leds, animTime);
}

// ================================================================
// PAGE 3: AGENTS — Crayfish fixed right + octopus scroll
// ================================================================
void MatrixPages::renderAgents(CRGB* leds, float animTime) {
    // Disconnect check first — never render stale creature/session sprites
    // when we've lost connection. The user explicitly wants a clear status
    // screen instead of last-known data.
    lockState();
    bool connectedFast = g_state.wsConnected || Net::serialConnected();
    int backgroundTotal=0; bool backgroundKnown=false, attention=false;
    for(uint8_t i=0;i<g_state.sessionCount;++i) if(g_state.sessions[i].alive) {
        attention |= strstr(g_state.sessions[i].state,"awaiting") != nullptr || !strcmp(g_state.sessions[i].state,"error");
        const int count=g_state.sessions[i].backgroundTaskCount;
        if(count>=0) { backgroundKnown=true; backgroundTotal+=count; }
    }
    if(g_state.dot && g_state.dot->configured) { const uint8_t code=g_state.dot->effectiveCode(millis());attention |= code==3 || code==5; }
    unlockState();
    if (!connectedFast) {
        renderDisconnectStatus(leds, animTime);
        return;
    }

    if (backgroundKnown && !attention && fmodf(animTime,8.0f)>=6.0f) {
        char label[16];
        if(backgroundTotal==0) snprintf(label,sizeof(label),"BG DONE");
        else snprintf(label,sizeof(label),"BG %d",backgroundTotal);
        MatrixFont::drawScrollText(leds,label,1,1,CRGB(backgroundTotal ? ProductPalette::UiCyan : ProductPalette::UiIdle),MATRIX_W,MATRIX_H);
        return;
    }
    lockState();
    bool connected = g_state.wsConnected || Net::serialConnected();
    uint8_t sessionCount = g_state.sessionCount;
    // Crayfish draws only when the Gateway is authenticated — reachability
    // alone (`gatewayConnable`) is not enough. Parity with terrarium renderer.
    bool gatewayConn = g_state.gatewayConnected;
    bool gatewayError = g_state.gatewayHasError;
    CrayfishState cfState = g_state.crayfishState;

    // Collect non-openclaw sessions with agent type
    enum AgentKind { AGENT_CLAUDE, AGENT_CODEX, AGENT_OPENCODE, AGENT_ANTIGRAVITY, AGENT_KIRO, AGENT_HERMES, AGENT_DOT, AGENT_ASSISTANT,
                     AGENT_KIND_COUNT };
    struct AgentInfo {
        char state[20];
        AgentKind kind;
        int instanceIdx;
        uint8_t subagentCount;
        uint8_t ciPhase;
        int16_t background;
    };
    AgentInfo agents[7 + Assistants::Capacity];
    Assistants::Snapshot assistants = {};
    static DotSurfaceState dotPeer; // replaces the former standalone page cache
    int agentCount = 0;
    int claudeSeen = 0, codexSeen = 0, opencodeSeen = 0, antigravitySeen = 0, kiroSeen = 0, hermesSeen = 0;
    bool openclawAlive = false;

    // TWO passes, and the order matters: one slot per DISTINCT agent kind
    // before any kind takes a second slot.
    //
    // A single pass fills the six slots in the daemon's sort order, which is
    // keyed on agentType RANK — so the lowest-ranked agent is always the first
    // one pushed out. Five Claude sessions plus a Codex filled the strip
    // exactly and Kiro (rank 6, last) never reached the panel at all, while
    // its session sat right there in the list. Measured 2026-08-18.
    // Sized to AgentState::sessions[10] (state/agent_state.h); sessionCount
    // is already clamped to it by the protocol parser.
    bool placed[10] = {false};
    bool kindTaken[AGENT_KIND_COUNT] = {false};
    for (int pass = 0; pass < 2 && agentCount < 6; pass++)
    for (int i = 0; i < sessionCount && agentCount < 6; i++) {
        if (placed[i]) continue;
        if (!g_state.sessions[i].alive) continue;
        if (strcmp(g_state.sessions[i].agentType, "openclaw") == 0) {
            openclawAlive = true;
            continue;
        }
        if (strcmp(g_state.sessions[i].agentType, "daemon") == 0) continue;
        strncpy(agents[agentCount].state, g_state.sessions[i].state, 19);
        agents[agentCount].ciPhase = g_state.sessions[i].ciPhase;
        agents[agentCount].background = g_state.sessions[i].backgroundTaskCount;
        agents[agentCount].state[19] = '\0';
        agents[agentCount].subagentCount =
            g_state.activeSubagentsForSession(g_state.sessions[i].id);
        if (isCodexAgentType(g_state.sessions[i].agentType)) {
            agents[agentCount].kind = AGENT_CODEX;
            agents[agentCount].instanceIdx = codexSeen++;
        } else if (strcmp(g_state.sessions[i].agentType, "opencode") == 0) {
            agents[agentCount].kind = AGENT_OPENCODE;
            agents[agentCount].instanceIdx = opencodeSeen++;
        } else if (strcmp(g_state.sessions[i].agentType, "antigravity") == 0) {
            agents[agentCount].kind = AGENT_ANTIGRAVITY;
            agents[agentCount].instanceIdx = antigravitySeen++;
        } else if (strncmp(g_state.sessions[i].agentType, "kiro", 4) == 0) {
            agents[agentCount].kind = AGENT_KIRO;
            agents[agentCount].instanceIdx = kiroSeen++;
        } else if (strcmp(g_state.sessions[i].agentType, "hermes") == 0) {
            agents[agentCount].kind = AGENT_HERMES;
            agents[agentCount].instanceIdx = hermesSeen++;
        } else if (strcmp(g_state.sessions[i].agentType, "claude-code") == 0) {
            agents[agentCount].kind = AGENT_CLAUDE;
            agents[agentCount].instanceIdx = claudeSeen++;
        } else {
            // An agent this firmware predates. Skipping is the neutral answer —
            // the row is missing rather than wearing someone else's mark.
            continue;
        }
        // Pass 0 declines a kind it already placed, leaving that session for
        // pass 1 to pick up if slots remain. The `*Seen` counter was already
        // advanced above, so roll it back to keep per-kind numbering dense.
        if (pass == 0 && kindTaken[agents[agentCount].kind]) {
            switch (agents[agentCount].kind) {
                case AGENT_CODEX:       codexSeen--; break;
                case AGENT_OPENCODE:    opencodeSeen--; break;
                case AGENT_ANTIGRAVITY: antigravitySeen--; break;
                case AGENT_KIRO:        kiroSeen--; break;
                case AGENT_HERMES:      hermesSeen--; break;
                default:                claudeSeen--; break;
            }
            continue;
        }
        kindTaken[agents[agentCount].kind] = true;
        placed[i] = true;
        agentCount++;
    }
    if(g_state.dot && g_state.dot->configured && agentCount<7) {
        dotPeer=*g_state.dot;
        const uint8_t code=dotPeer.effectiveCode(millis());
        auto& peer=agents[agentCount++];peer.kind=AGENT_DOT;peer.instanceIdx=0;peer.subagentCount=0;peer.ciPhase=0;peer.background=-1;
        strncpy(peer.state,code==2 ? "processing" : code==3 ? "awaiting_option" : code==5 ? "error" : "idle",sizeof(peer.state)-1);peer.state[sizeof(peer.state)-1]='\0';
    } else dotPeer.configured=false;
    if (connected && g_state.assistants) assistants = *g_state.assistants;
    for (uint8_t i = 0; i < assistants.count; ++i) {
        auto& peer = agents[agentCount++];
        peer = {};
        peer.kind = AGENT_ASSISTANT;
        peer.instanceIdx = i;
    }
    const auto sky = g_state.aquariumSky.current(millis());
    unlockState();

    // Only an unused 8-column slot. Never share a cell with a resident or gauge.
    if (connected && sky.known && !attention && agentCount == 0) {
        setPixel(leds, 0, 0, CRGB(TerrariumRules::SkyPhaseInk[sky.phase]));
        setPixel(leds, 2, 0, CRGB(TerrariumRules::SkySeasonInk[sky.season]));
        if (sky.weather) setPixel(leds, 4, 0, CRGB(TerrariumRules::SkyWeatherInk[sky.weather]));
    }

    // === Crayfish: fixed at right (x=27, y=1) ===
    // Authenticated Gateway → state-driven color. OpenClaw-session-alive-but-
    // Gateway-not-authenticated → dim "present but idle" glyph so the matrix
    // isn't blank during pairing handshakes, token-mismatch states, or the
    // brief reconnect window where `gatewayConnected` has dropped but the
    // openclaw session is still enumerated in sessions_list.
    bool drewCrayfish = false;
    if (connected && gatewayConn) {
        CRGB cfColor;
        if (gatewayError) {
            cfColor = CRGB(40, 40, 40);  // SICK: gray
        } else if (cfState == CrayfishState::ROUTING) {
            float pulse = 0.75f + 0.25f * sinf(animTime * 12.0f);
            cfColor = CRGB((uint8_t)(220 * pulse), (uint8_t)(40 * pulse), (uint8_t)(30 * pulse));
        } else if (cfState == CrayfishState::SITTING) {
            // Dark red pulse
            uint8_t r = 50 + (uint8_t)(30.0f * (0.5f + 0.5f * sinf(animTime * 1.5f)));
            cfColor = CRGB(r, 5, 5);
        } else {
            cfColor = CRGB(25, 5, 5);  // DORMANT: very dim red
        }
        // Teal eyes scaled to body brightness so dormant/sitting (near-black body)
        // doesn't leave the eyes floating. Skip entirely when SICK (gray reads "off").
        drawOfficialMatrixGlyph(leds, 24, OfficialDotGlyphs::OPEN_CLAW, cfColor);
        if (!gatewayError) {
            setPixel(leds, 24 + 3, 2, accentScaled(CRGB(0, 225, 200), cfColor, 1.5f));
            setPixel(leds, 24 + 5, 2, accentScaled(CRGB(0, 225, 200), cfColor, 1.5f));
        }
        drewCrayfish = true;
    } else if (connected && openclawAlive) {
        // Gateway not authenticated yet (or reconnecting) but the OpenClaw
        // session is live — draw a very dim crayfish so the user sees
        // "OpenClaw is here, waiting" instead of a fully black matrix.
        CRGB pairBody = CRGB(12, 3, 3);
        drawOfficialMatrixGlyph(leds, 24, OfficialDotGlyphs::OPEN_CLAW, pairBody);
        drewCrayfish = true;
    }

    // === Agents: left area (x 0 to cfX-2) ===
    int cfX = drewCrayfish ? 24 : 32;   // 8px official mark (or off-screen)
    int agentMaxX = cfX - 8;

    if (agentCount == 0) {
        if (!connected) {
            renderDisconnectStatus(leds, animTime);
            return;
        }
        // Only OpenClaw is alive — the crayfish glyph above is our signal.
        // Skip the idle octopus so we don't imply a phantom Claude session.
        // (Previously this `return` could land on a completely black matrix
        // when Gateway wasn't authenticated; the crayfish fallback above
        // guarantees at least one sprite is lit in that case.)
        if (openclawAlive) {
            return;
        }
        // No active agent sessions — show idle octopus with gentle breathing
        float breathe = 0.6f + 0.4f * sinf(animTime * 1.2f);
        CRGB idleColor = CRGB(
            (uint8_t)(80 * breathe), (uint8_t)(48 * breathe), (uint8_t)(36 * breathe));
        drawOfficialMatrixGlyph(leds, 12, OfficialDotGlyphs::CLAUDE_CODE, idleColor);
        return;
    }

    // Per-agent-type color: Claude=terracotta, Codex=indigo, OpenCode=warm light gray (brand #F1ECEC)
    auto agentColor = [&](const char* state, AgentKind kind, int instanceIdx) -> CRGB {
        CRGB baseColor;
        if (strcmp(state, "processing") == 0) {
            float pulse = 0.5f + 0.5f * sinf(animTime * 8.0f);
            switch (kind) {
                case AGENT_CODEX:
                    baseColor = CRGB(30 + (uint8_t)(70 * pulse), 30 + (uint8_t)(70 * pulse), 80 + (uint8_t)(160 * pulse));
                    break;
                case AGENT_OPENCODE:
                    // Warm light gray pulsing toward bright (matches the #F1ECEC mark), not cyan.
                    baseColor = CRGB(70 + (uint8_t)(140 * pulse), 66 + (uint8_t)(132 * pulse), 66 + (uint8_t)(132 * pulse));
                    break;
                case AGENT_ANTIGRAVITY:
                    // Cool light gray brightness envelope for the rainbow micro mark.
                    baseColor = CRGB(70 + (uint8_t)(140 * pulse), 72 + (uint8_t)(142 * pulse), 76 + (uint8_t)(144 * pulse));
                    break;
                case AGENT_KIRO:
                    // Kiro purple #7C3AED. Mid-pulse lands on (98,60,171) to
                    // match MatrixTerminalPreviews' (98,60,174); blue's range is
                    // trimmed from 174 so peak pulse is 255 and not an 8-bit
                    // wrap — the preview stores a mid value, not a max.
                    baseColor = CRGB(49 + (uint8_t)(98 * pulse), 30 + (uint8_t)(60 * pulse), 87 + (uint8_t)(168 * pulse));
                    break;
                case AGENT_HERMES:
                    // White Nous girl (Brand.hermesOnDark). Mid-pulse (180,180,180)
                    // matches MatrixTerminalPreviews; peak stays at 255.
                    baseColor = CRGB(105 + (uint8_t)(150 * pulse), 105 + (uint8_t)(150 * pulse), 105 + (uint8_t)(150 * pulse));
                    break;
                default: // AGENT_CLAUDE
                    baseColor = CRGB(50 + (uint8_t)(150 * pulse), 30 + (uint8_t)(90 * pulse), 22 + (uint8_t)(68 * pulse));
                    break;
            }
        }
        else if (strstr(state, "awaiting")) {
            // The old -0.4..1.0 envelope underflowed uint8_t and periodically
            // rendered the entire attention glyph black. Use a stable floor.
            float wave = 0.5f + 0.5f * sinf(animTime * 3.0f);
            float pulse = 0.45f + 0.55f * wave;
            baseColor = CRGB((uint8_t)(200 * pulse), (uint8_t)(120 * pulse), 0);
        }
        else if (strcmp(state, "idle") == 0) {
            switch (kind) {
                case AGENT_CODEX:    baseColor = CRGB(30, 30, 80);  break;  // dim indigo
                case AGENT_OPENCODE: baseColor = CRGB(72, 67, 67);  break;  // dim warm gray (brand #F1ECEC)
                case AGENT_ANTIGRAVITY: baseColor = CRGB(68, 70, 73); break;  // dim envelope for rainbow micro mark
                case AGENT_KIRO:     baseColor = CRGB(58, 32, 103); break;  // dim Kiro purple (preview parity)
                case AGENT_HERMES:   baseColor = CRGB(90, 90, 90);  break;  // dim white Nous girl (preview parity)
                default:             baseColor = CRGB(80, 45, 35);  break;  // dim terracotta
            }
        }
        else {
            baseColor = CRGB(25, 25, 25);
        }
        if (instanceIdx > 0) {
            baseColor.r = (baseColor.r * (10 - instanceIdx * 2)) / 10;
            baseColor.g = (baseColor.g * (10 - instanceIdx * 2)) / 10;
            baseColor.b = (baseColor.b * (10 - instanceIdx * 2)) / 10;
        }
        return baseColor;
    };

    // Canonical 8×8 alpha mask selection per agent type.
    auto agentSprite = [](AgentKind kind) -> const uint8_t* {
        switch (kind) {
            case AGENT_CODEX: return OfficialDotGlyphs::CODEX;
            case AGENT_OPENCODE: return OfficialDotGlyphs::OPEN_CODE;
            case AGENT_ANTIGRAVITY: return OfficialDotGlyphs::ANTIGRAVITY;
            case AGENT_KIRO: return OfficialDotGlyphs::KIRO;
            case AGENT_HERMES: return OfficialDotGlyphs::HERMES;
            default: return OfficialDotGlyphs::CLAUDE_CODE;
        }
    };

    // The matrix has no room for a literal ring. Three cyan perimeter pixels
    // act as a static satellite constellation owned by the adjacent glyph.
    auto drawSubagentSatellites = [&](int x, uint8_t count) {
        static constexpr int8_t sx[3] = {7, 7, 0};
        static constexpr int8_t sy[3] = {0, 7, 0};
        uint8_t visible = count < 3 ? count : 3;
        for (uint8_t i = 0; i < visible; i++) {
            setPixel(leds, x + sx[i], sy[i], CRGB(0, 229, 255));
            int wireX = x + 4 + (sx[i] - 4) / 2;
            int wireY = 4 + (sy[i] - 4) / 2;
            setPixel(leds, wireX, wireY, CRGB(0, 62, 78));
        }
    };

    auto drawAssistant = [leds,cfX](int x, const Assistants::Peer& app) {
        Assistants::glyph(app, x, 0, Assistants::Side, ProductPalette::UiHudText,
            [leds,cfX](int px, int py, uint32_t rgb) {
                if (px >= 0 && px < cfX) setPixel(leds, px, py, CRGB(rgb));
            });
        if (x+7 >= 0 && x+7 < cfX) setPixel(leds, x+7, 7, CRGB(Assistants::color(app.phase)));
    };

    int visibleSlots = drewCrayfish ? 3 : 4;
    int spacing = 8;

    if (agentCount <= visibleSlots) {
        for (int i = 0; i < agentCount; i++) {
            int x = i * spacing;
            if (agents[i].kind == AGENT_ASSISTANT) {
                drawAssistant(x, assistants.items[agents[i].instanceIdx]);
                continue;
            }
            CRGB bc = agentColor(agents[i].state, agents[i].kind, agents[i].instanceIdx);
            if (agents[i].ciPhase && !strstr(agents[i].state, "awaiting") && fmodf(animTime * 1000.0f, CiWaitVisual::CYCLE_MS) >= CiWaitVisual::SHOW_AFTER_MS) {
                // Alternate with the real agent mark, never replace its identity.
                const uint8_t phase = agents[i].ciPhase;
                CRGB color(phase == CiWaitVisual::FAILED ? ProductPalette::UiError :
                    phase == CiWaitVisual::PASSED ? ProductPalette::UiOk :
                    phase == CiWaitVisual::UNKNOWN ? ProductPalette::UiIdle : ProductPalette::UiCyan);
                for (uint8_t y = 0; y < 8; y++) for (uint8_t dx = 0; dx < 8; dx++)
                    if (CiWaitVisual::GITHUB[y] & (0x80 >> dx)) setPixel(leds, x + dx, y, CRGB(CiWaitVisual::HELPER_COLOR));
                setPixel(leds, x + 7, 7, color);
            } else {
                if(agents[i].kind==AGENT_DOT) DotCompanion::glyph(dotPeer,x,0,DotSurfaceRules::matrixGlyphSize,
                    [leds](int px,int py,uint8_t r,uint8_t g,uint8_t b,uint8_t alpha) { if(alpha>=128) setPixel(leds,px,py,CRGB(r,g,b)); });
                else drawOfficialMatrixGlyph(leds, x, agentSprite(agents[i].kind), bc,
                                        agents[i].kind == AGENT_ANTIGRAVITY);
            }
            drawSubagentSatellites(x, agents[i].subagentCount);
            if (agents[i].background > 0 && strcmp(agents[i].state, "error") && !strstr(agents[i].state,"awaiting")) {
                const int dots=std::min(int(agents[i].background),BackgroundWork::MaxDots);
                for(int j=0;j<dots;++j) setPixel(leds,x+(int(animTime*1000/BackgroundWork::OrbitMs*8)+j*2)%8,7,CRGB(ProductPalette::UiCyan));
            }
        }
    } else {
        // Ping-pong scroll: pause → slide right → pause → slide back left
        int maxScroll = (agentCount - visibleSlots) * spacing;
        float scrollDur = (agentCount - visibleSlots) * 2.0f;
        // pause(3s) → scroll right(dur) → pause(3s) → scroll back(dur)
        float cycleTime = 3.0f + scrollDur + 3.0f + scrollDur;
        float phase = fmodf(animTime, cycleTime);

        int scrollOffset = 0;
        if (phase < 3.0f) {
            scrollOffset = 0;  // pause at start
        } else if (phase < 3.0f + scrollDur) {
            float t = (phase - 3.0f) / scrollDur;
            // ease-in-out: smooth cubic
            t = t * t * (3.0f - 2.0f * t);
            scrollOffset = (int)(t * maxScroll);
        } else if (phase < 6.0f + scrollDur) {
            scrollOffset = maxScroll;  // pause at end
        } else {
            float t = (phase - 6.0f - scrollDur) / scrollDur;
            t = t * t * (3.0f - 2.0f * t);
            scrollOffset = maxScroll - (int)(t * maxScroll);
        }

        for (int i = 0; i < agentCount; i++) {
            int x = i * spacing - scrollOffset;
            if (x > agentMaxX || x < -7) continue;
            if (agents[i].kind == AGENT_ASSISTANT) {
                drawAssistant(x, assistants.items[agents[i].instanceIdx]);
                continue;
            }
            CRGB bc = agentColor(agents[i].state, agents[i].kind, agents[i].instanceIdx);
            if (agents[i].ciPhase && !strstr(agents[i].state, "awaiting") && fmodf(animTime * 1000.0f, CiWaitVisual::CYCLE_MS) >= CiWaitVisual::SHOW_AFTER_MS) {
                // Alternate with the real agent mark, never replace its identity.
                const uint8_t phase = agents[i].ciPhase;
                CRGB color(phase == CiWaitVisual::FAILED ? ProductPalette::UiError :
                    phase == CiWaitVisual::PASSED ? ProductPalette::UiOk :
                    phase == CiWaitVisual::UNKNOWN ? ProductPalette::UiIdle : ProductPalette::UiCyan);
                for (uint8_t y = 0; y < 8; y++) for (uint8_t dx = 0; dx < 8; dx++)
                    if (CiWaitVisual::GITHUB[y] & (0x80 >> dx)) setPixel(leds, x + dx, y, CRGB(CiWaitVisual::HELPER_COLOR));
                setPixel(leds, x + 7, 7, color);
            } else {
                if(agents[i].kind==AGENT_DOT) DotCompanion::glyph(dotPeer,x,0,DotSurfaceRules::matrixGlyphSize,
                    [leds](int px,int py,uint8_t r,uint8_t g,uint8_t b,uint8_t alpha) { if(alpha>=128) setPixel(leds,px,py,CRGB(r,g,b)); });
                else drawOfficialMatrixGlyph(leds, x, agentSprite(agents[i].kind), bc,
                                        agents[i].kind == AGENT_ANTIGRAVITY);
            }
            drawSubagentSatellites(x, agents[i].subagentCount);
            if (agents[i].background > 0 && strcmp(agents[i].state, "error") && !strstr(agents[i].state,"awaiting")) {
                const int dots=std::min(int(agents[i].background),BackgroundWork::MaxDots);
                for(int j=0;j<dots;++j) setPixel(leds,x+(int(animTime*1000/BackgroundWork::OrbitMs*8)+j*2)%8,7,CRGB(ProductPalette::UiCyan));
            }
        }
    }
}

// renderInfo removed — TC001 now only cycles USAGE + AGENTS
#if 0
void MatrixPages::renderInfo(CRGB* leds, float animTime) {
    lockState();

    // Collect all alive sessions (not daemon)
    struct SessionEntry {
        char project[40];
        char model[32];
    };
    SessionEntry entries[7];
    int entryCount = 0;

    // Add primary session
    if (g_state.projectName[0] || g_state.modelName[0]) {
        strncpy(entries[0].project, g_state.projectName[0] ? g_state.projectName : "---", 39);
        entries[0].project[39] = '\0';
        strncpy(entries[0].model, g_state.modelName[0] ? g_state.modelName : "---", 31);
        entries[0].model[31] = '\0';
        entryCount = 1;
    }

    // Add sibling sessions (from sessions_list)
    for (int i = 0; i < g_state.sessionCount && entryCount < 7; i++) {
        if (!g_state.sessions[i].alive) continue;
        if (strcmp(g_state.sessions[i].agentType, "daemon") == 0) continue;

        // Skip if same as primary (by project name)
        if (entryCount > 0 && strcmp(g_state.sessions[i].projectName, entries[0].project) == 0) continue;

        strncpy(entries[entryCount].project,
                sessionDisplayName(g_state.sessions[i])[0] ? sessionDisplayName(g_state.sessions[i]) : "---", 39);
        entries[entryCount].project[39] = '\0';

        // Model: use session's modelName if available, else agentType fallback
        const char* modelName = g_state.sessions[i].modelName;
        const char* agentType = g_state.sessions[i].agentType;
        
        if (modelName[0] != '\0') {
            strncpy(entries[entryCount].model, modelName, 31);
        } else if (strcmp(agentType, "claude-code") == 0) {
            strncpy(entries[entryCount].model, g_state.modelName[0] ? g_state.modelName : "CLAUDE", 31);
        } else if (strcmp(agentType, "openclaw") == 0) {
            strncpy(entries[entryCount].model, "OPENCLAW", 31);
        } else if (isCodexAgentType(agentType)) {
            strncpy(entries[entryCount].model, "CODEX", 31);
        } else {
            strncpy(entries[entryCount].model, agentType, 31);
        }
        entries[entryCount].model[31] = '\0';
        entryCount++;
    }
    unlockState();

    if (entryCount == 0) {
        MatrixFont::drawScrollText(leds, "---", 12, 2, CRGB(40, 40, 40), MATRIX_W, MATRIX_H);
        return;
    }

    // Calculate per-entry display duration: full scroll time + 3s dwell
    float entryDurations[7];
    float totalDuration = 0;
    for (int i = 0; i < entryCount; i++) {
        int pLen = strlen(entries[i].project);
        int mLen = strlen(entries[i].model);
        int textW = pLen * 4 + 12 + mLen * 4;
        int scrollPixels = textW + MATRIX_W + 16;
        float scrollTime = (scrollPixels * (float)SCROLL_SPEED_MS) / 1000.0f;
        entryDurations[i] = scrollTime + 3.0f;  // 3s dwell after scroll completes
        if (entryDurations[i] < 8.0f) entryDurations[i] = 8.0f;  // minimum 8 seconds
        totalDuration += entryDurations[i];
    }

    // Find which entry we're on
    float phase = fmodf(animTime, totalDuration);
    int currentEntry = 0;
    float entryStart = 0;
    for (int i = 0; i < entryCount; i++) {
        if (phase < entryStart + entryDurations[i]) {
            currentEntry = i;
            break;
        }
        entryStart += entryDurations[i];
        if (i == entryCount - 1) currentEntry = i;
    }

    char project[40], model[32];
    strncpy(project, entries[currentEntry].project, 39); project[39] = '\0';
    strncpy(model, entries[currentEntry].model, 31); model[31] = '\0';

    for (char* p = project; *p; p++) *p = toupper(*p);
    for (char* p = model; *p; p++) *p = toupper(*p);

    int projLen = strlen(project);
    int modelLen = strlen(model);
    int sepW = 12;
    int totalW = projLen * 4 + sepW + modelLen * 4;
    if (totalW > 0) totalW -= 1;

    int y = 2;

    // Scroll within this entry's time window
    float localTime = phase - entryStart;
    int scrollCyclePx = totalW + MATRIX_W + 16;
    int scrollPx = ((int)(localTime * 1000) / (int)SCROLL_SPEED_MS);
    if (scrollPx > scrollCyclePx) scrollPx = scrollCyclePx;  // clamp, don't wrap
    int baseX = MATRIX_W - scrollPx;

    // Project (green)
    MatrixFont::drawScrollText(leds, project, baseX, y, CRGB(0, 200, 100), MATRIX_W, MATRIX_H);
    // Separator dot
    int sepX = baseX + projLen * 4 + 4;
    MatrixFont::drawChar(leds, sepX, y, '.', CRGB(60, 60, 60), MATRIX_W, MATRIX_H);
    // Model (cyan)
    int modelX = baseX + projLen * 4 + sepW;
    MatrixFont::drawScrollText(leds, model, modelX, y, CRGB(0, 200, 255), MATRIX_W, MATRIX_H);

    // Session indicator dots (row 7) if multiple entries
    if (entryCount > 1) {
        int dotStart = (MATRIX_W - entryCount * 3) / 2;
        for (int i = 0; i < entryCount; i++) {
            CRGB c = (i == currentEntry) ? CRGB(100, 100, 100) : CRGB(20, 20, 20);
            setPixel(leds, dotStart + i * 3, 7, c);
        }
    }
}
#endif // renderInfo disabled
#endif // BOARD_LED8X32
