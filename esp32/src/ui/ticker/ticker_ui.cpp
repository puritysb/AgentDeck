#include "../companion/assistant_status.h"
#if defined(BOARD_T_DISPLAY_PRO)
#include "../companion/assistant_panel_lvgl.h"
#include "../companion/dot_badge.h"
#endif
#include "../companion/session_glance.h"
#if defined(BOARD_T_DISPLAY_PRO)

#include "ticker_ui.h"
#include "../companion/interaction_state.h"
#include "../../state/agent_state.h"
#include "../../net/wifi_manager.h"
#include "../../net/ws_client.h"
#include "../../net/serial_client.h"
#include "../../input/power_monitor.h"
#include "../../camera/photo_capture.h"
#include "../display.h"
#include "../theme.h"
#include "../session_state.generated.h"
#include "../widgets/connection_card.h"
#include "../agent_label.h"
#include "../../util/utf8.h"
#include "../../util/usage_rows.h"
#include "usage_panel.h"
#include "../strip_layout.h"

#include <Arduino.h>
#include <lvgl.h>
#include <esp_heap_caps.h>
#include <stdio.h>
#include <string.h>

// Pages: 0 FOCUS, 1 USAGE, 2 SESSIONS, and — only when the rear camera shield
// probed at boot — 3 CAM (show-and-tell capture; the no-camera unit runs this
// same binary and never grows the page).
static constexpr uint8_t PAGE_CAM = 3;
static uint8_t pageCount() { return Camera::present() ? 4 : 3; }
// In landscape the two short physical button pairs sit against the long
// top/bottom edges near the right end. From left to right the upper pair is
// previous/next (GPIO12/16); the lower pair is power-reset/Focus (RST/GPIO0).
static constexpr int KEY_RAIL_H = 16;
static constexpr int KEY_HINT_W = 44;
static constexpr int KEY_HINT_GAP = 3;
static constexpr int KEY_HINT_RIGHT_INSET = 54;
static constexpr int KEY_HINT_X =
    SCREEN_W - KEY_HINT_RIGHT_INSET - (KEY_HINT_W * 2 + KEY_HINT_GAP);
static constexpr int HEADER_Y = KEY_RAIL_H;
static constexpr int HEADER_H = 30;
static constexpr int BODY_Y = HEADER_Y + HEADER_H;
static constexpr int BODY_H = 222 - BODY_Y - KEY_RAIL_H;

// The strip rests on the session board: every session at once, readable by
// colour from across the desk. Focus, usage and camera are one tap away.
static uint8_t s_page = 2;
static char s_pinId[32]{};
static char s_pinnedResult[100]{}, s_pinnedResultHm[6]{};
static bool s_capturePin = false, s_newResult = false;
static bool s_initialFocusChosen = false;
static uint32_t s_activityHash = 0, s_activityObservedMs = 0;
// Bounded, device-lifetime retained result for the one visible task.
static char s_resultSession[32]{}, s_completedText[100]{}, s_completedHm[6]{};
static bool s_waitingFilter = false;
// Match the touch targets and rocker hints to the current, visible board.
// A previously pinned result stays accessible until the user unpins it.
static bool s_reportsOnly = false;
static uint8_t adjacentPage(bool next) {
    const uint8_t n = pageCount();
    const uint8_t page = (s_page + (next ? 1 : n - 1)) % n;
    return s_reportsOnly && !page ? (next ? 1 : n - 1) : page;
}
static uint8_t s_sessionOffset = 0, s_sessionTotal = 0;
static Companion::WaitingQueue<10> s_waiting;
static Companion::Request<SESSION_OPTIONS_CAP> s_visibleRequest, s_frameRequest;
static Companion::PendingReply<SESSION_OPTIONS_CAP> s_pendingReply;
static lv_obj_t *s_pinLabel, *s_waitingLabel;
static char s_waitingText[24]{};

static lv_obj_t* s_scr = nullptr;
static lv_obj_t* s_tabs[4] = {nullptr, nullptr, nullptr, nullptr};
static lv_obj_t* s_hdrWifi = nullptr;
static lv_obj_t* s_hdrBattery = nullptr;
static lv_obj_t* s_body = nullptr;
static lv_obj_t* s_hintPrimary = nullptr;
static lv_obj_t* s_hintPrev = nullptr;
static lv_obj_t* s_hintNext = nullptr;
static lv_obj_t* s_hintReset = nullptr;
static constexpr uint8_t LANES = 6;
static char s_sessionRowIds[LANES][32] = {};
static int s_laneWidth = 80;
static uint8_t s_sessionRowCount = 0;
static uint32_t s_buttonActiveUntil[3] = {0, 0, 0};

static char s_lastSig[320] = {0};

// Transient touch feedback shown on the Focus page hint line.
static char s_flashText[32] = {0};
static uint32_t s_flashUntilMs = 0;

// CAM page viewfinder: 2:1 downscale of the HVGA sensor frame, so the whole
// capture is visible. Buffer lives in PSRAM (76.8 KB — never DRAM, see the
// audio-ring board-guard note in ws_client.cpp).
static constexpr int CAM_VIEW_W = 240;
static constexpr int CAM_VIEW_H = 160;
static constexpr uint32_t CAM_PREVIEW_INTERVAL_MS = 100;
static lv_obj_t* s_camCanvas = nullptr;
static uint16_t* s_camBuf = nullptr;
static uint32_t s_camLastFrameMs = 0;

// ── outbound steering (thread-safe queue; drained on the network core) ──────

static void sendPermissionDecision(const char* requestId, bool allow) {
    char buf[160];
    snprintf(buf, sizeof(buf),
             "{\"type\":\"permission_decision\",\"requestId\":\"%s\",\"decision\":\"%s\"}",
             requestId, allow ? "allow" : "deny");
    Net::queueOutbound(buf);
}



static void sendFocusSession(const char* sid) {
    if(!sid || !sid[0]) return;
    char buf[80];
    snprintf(buf, sizeof(buf),
             "{\"type\":\"focus_session\",\"sessionId\":\"%s\"}", sid);
    Net::queueOutbound(buf);
}

static void flash(const char* text) {
    strncpy(s_flashText, text, sizeof(s_flashText) - 1);
    s_flashText[sizeof(s_flashText) - 1] = '\0';
    s_flashUntilMs = millis() + 1200;
}

static bool sameSessionId(const char* a, const char* b) {
    if (!a || !b || !a[0] || !b[0]) return false;
    if (strcmp(a, b) == 0) return true;
    // ESP32 roster ids are intentionally capped at 31 bytes. A state_update can
    // arrive over WiFi with the daemon's full id, so accept the shared prefix.
    size_t alen = strlen(a);
    size_t blen = strlen(b);
    size_t n = alen < blen ? alen : blen;
    return n >= 31 && strncmp(a, b, n) == 0;
}

// Awaiting owns the strip. Otherwise follow the session explicitly focused by
// the Companion Knob/another surface, then fall back to live work and the first.
static int pickFocusSession() {
    if (s_pinId[0]) {
        for (uint8_t i = 0; i < g_state.sessionCount; ++i)
            if (!strcmp(s_pinId, g_state.sessions[i].id)) return i;
        return -1; // Keep the ended pinned project; never silently pick another.
    }
    int firstAwaiting = -1;
    int explicitFocus = -1;
    int firstProcessing = -1;
    for (uint8_t i = 0; i < g_state.sessionCount; i++) {
        if (strstr(g_state.sessions[i].state, "awaiting") != nullptr) {
            if (sameSessionId(g_state.sessions[i].id, g_state.focusedSessionId)) return i;
            if (firstAwaiting < 0) firstAwaiting = i;
        }
        if (explicitFocus < 0 &&
            sameSessionId(g_state.sessions[i].id, g_state.focusedSessionId))
            explicitFocus = i;
        if (firstProcessing < 0 && strcmp(g_state.sessions[i].state, "processing") == 0)
            firstProcessing = i;
    }
    if (explicitFocus >= 0) return explicitFocus;
    if (firstProcessing >= 0) return firstProcessing;
    if (firstAwaiting >= 0) return firstAwaiting;
    return g_state.sessionCount > 0 ? 0 : -1;
}

// Snapshot of the captioned session (copied under lock in update()).
struct FocusSnap {
    bool have;
    bool awaiting;
    bool ended;
    bool canAnswer;
    char result[100];
    char resultHm[6];
    char observed[36];
    char id[32];
    char agentType[16];
    char projectName[40];
    char state[20];
    char requestId[40];
    char caption[160];
};

static FocusSnap s_visibleFocus{}, s_pinnedFocus{};

static lv_obj_t* makeLabel(lv_obj_t* parent, const lv_font_t* font,
                           uint32_t color, const char* text) {
    lv_obj_t* l = lv_label_create(parent);
    lv_obj_set_style_text_font(l, font, 0);
    lv_obj_set_style_text_color(l, lv_color_hex(color), 0);
    lv_label_set_text(l, text);
    return l;
}

static lv_obj_t* makeKeyHint(lv_obj_t* rail, const char* text, int x,
                             uint32_t color) {
    // One persistent 44x14 capsule per physical switch. The narrow geometry is
    // intentional: the enclosure rocker is much shorter than the first
    // full-edge label study.
    lv_obj_t* chip = lv_obj_create(rail);
    lv_obj_remove_style_all(chip);
    lv_obj_set_size(chip, KEY_HINT_W, KEY_RAIL_H - 2);
    lv_obj_set_pos(chip, x, 1);
    lv_obj_set_style_bg_color(chip, lv_color_hex(Theme::MidWater), 0);
    lv_obj_set_style_bg_opa(chip, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(chip, 3, 0);

    // Five letters at 12 px with tracking are wider than the capsule and lost
    // their last letter ("USAG", "UNPI"). 10 px fits every label used here.
    lv_obj_t* hint = makeLabel(chip, &lv_font_montserrat_10, color, text);
    lv_obj_align(hint, LV_ALIGN_CENTER, 0, 0);
    return hint;
}

static void updateKeyHints(uint32_t now) {
    // Text is flash-backed and the label widgets live for the screen lifetime:
    // changing page/button feedback does not allocate inside the render loop.
    // Short names for the rocker capsules; computed from the cyclic page order
    // so the CAM page slots in only when the camera is present.
    static const char* const shortNames[4] = {"FOCUS", "USAGE", "SESS", "CAM"};
    static uint8_t lastPage = 0xFF;
    static bool lastPin = false;
    static bool lastReports = false;
    if (lastPage != s_page || lastPin != bool(s_pinId[0]) || lastReports != s_reportsOnly) {
        lastReports = s_reportsOnly;
        lastPin = bool(s_pinId[0]);
        lastPage = s_page;
        auto hint = [&](uint8_t page) { return s_reportsOnly && page == 2 ? "TASKS" : shortNames[page]; };
        const uint8_t prev = adjacentPage(false), next = adjacentPage(true);
        lv_label_set_text_static(s_hintPrev, prev == next ? "PREV" : hint(prev));
        lv_label_set_text_static(s_hintNext, prev == next ? "NEXT" : hint(next));
        // The lower-right capsule doubles as the shutter on the CAM page.
        lv_label_set_text_static(s_hintPrimary, s_page == PAGE_CAM ? "SNAP" : s_reportsOnly ? "TASKS" : s_page == 0 ? (s_pinId[0] ? "UNPIN" : "PIN") : "FOCUS");
    }

    static bool lastActive[3] = {false, false, false};
    lv_obj_t* hints[3] = {s_hintPrimary, s_hintPrev, s_hintNext};
    for (uint8_t i = 0; i < 3; i++) {
        bool active = (int32_t)(s_buttonActiveUntil[i] - now) > 0;
        if (active == lastActive[i]) continue;
        lastActive[i] = active;
        lv_obj_set_style_text_color(
            hints[i], lv_color_hex(active ? Theme::StatusCyan : Theme::HUDDim), 0);
    }
}

static constexpr int USAGE_HINT_H = 14;

static void renderUsagePage() {
    // Provider cards from the shared UsageRows model: only present windows
    // render, z.ai keeps its MCP window, an exhausted Codex account shows its
    // Luna reserve, and a plan fills the slot a missing window leaves.
    UsageRows::Group groups[UsageRows::MAX_GROUPS];
    lockState();
    const uint8_t count = UsageRows::build(g_state, groups);
    unlockState();
    // Layout switch hint: a deliberate hold anywhere on this page (onTouch).
    lv_obj_t* hint = makeLabel(s_body, &lv_font_montserrat_12, Theme::HUDFaint,
                               "HOLD = PORTRAIT");
    lv_obj_align(hint, LV_ALIGN_BOTTOM_RIGHT, -8, -1);
    if (count == 0) {
        lv_obj_t* l = makeLabel(s_body, &lv_font_montserrat_14, Theme::HUDDim,
                                "Waiting for usage data...");
        lv_obj_align(l, LV_ALIGN_CENTER, 0, 0);
        return;
    }
    const UsagePanel::Fonts fonts{&lv_font_montserrat_12, &lv_font_montserrat_14, &lv_font_montserrat_18};
    UsagePanel::render(s_body, 8, 4, SCREEN_W - 16, BODY_H - 8 - USAGE_HINT_H, groups, count, true, fonts);
}

static uint32_t agentColor(const char* agentType) {
    if (strcmp(agentType, "claude-code") == 0) return Theme::ClaudeBody;
    if (strncmp(agentType, "codex", 5) == 0) return Theme::CloudBody;
    if (strcmp(agentType, "openclaw") == 0) return Theme::CrayfishShell;
    if (strcmp(agentType, "opencode") == 0) return Theme::OpenCodeOuter;
    if (strcmp(agentType, "antigravity") == 0) return Theme::AntigravityMark;
    if (strncmp(agentType, "kiro", 4) == 0) return Theme::KiroMark;
    if (strcmp(agentType, "hermes") == 0) return Theme::HermesMark;
    // Unknown agent → neutral dim, never another agent's brand colour.
    return Theme::HUDDim;
}

// Session state palette (DESIGN.md §2.7, generated); "error" is not a
// session state but a failure, so it keeps the failure red.
static uint32_t stateColorOf(const char* state) {
    if (strcmp(state, "error") == 0) return Theme::StatusRed;
    return SessionState::color(state);
}

static void renderFocusPage(const FocusSnap& f, bool connected) {
    if (!connected) {
        ConnectionCard::render(
            s_body, 480, BODY_H, "OFFLINE", "Searching for AgentDeck...");
        return;
    }
    if (!f.have) {
        ConnectionCard::render(
            s_body, 480, BODY_H, "NO ACTIVE SESSIONS", "AgentDeck connected", true);
        return;
    }

    if (f.awaiting) {
        // Full-height amber attention bar — the strip's "needs you" tint.
        lv_obj_t* bar = lv_obj_create(s_body);
        lv_obj_remove_style_all(bar);
        lv_obj_set_size(bar, 7, BODY_H);
        lv_obj_set_style_bg_color(bar, lv_color_hex(Theme::StatusAmber), 0);
        lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, 0);
        lv_obj_align(bar, LV_ALIGN_TOP_LEFT, 0, 0);
    }

    lv_obj_t* dot = lv_obj_create(s_body);
    lv_obj_remove_style_all(dot);
    lv_obj_set_size(dot, 14, 14);
    lv_obj_set_style_bg_color(dot, lv_color_hex(stateColorOf(f.state)), 0);
    lv_obj_set_style_bg_opa(dot, LV_OPA_COVER, 0);
    lv_obj_set_style_radius(dot, 7, 0);
    lv_obj_align(dot, LV_ALIGN_TOP_LEFT, 15, 14);

    lv_obj_t* brand = makeLabel(s_body, &lv_font_montserrat_16,
                                agentColor(f.agentType), agentShortLabel(f.agentType));
    lv_obj_align(brand, LV_ALIGN_TOP_LEFT, 37, 11);

    lv_obj_t* proj = makeLabel(s_body, &font_kr_16, Theme::HUDText,
                               f.projectName[0] ? f.projectName : "(no project)");
    lv_obj_set_width(proj, 235);
    lv_label_set_long_mode(proj, LV_LABEL_LONG_DOT);
    lv_obj_align(proj, LV_ALIGN_TOP_LEFT, 132, 11);

    const char* status = f.ended ? "ENDED" : f.awaiting ? "NEEDS INPUT"
                       : strcmp(f.state, "processing") == 0 ? "WORKING"
                       : strcmp(f.state, "idle") == 0 ? "READY" : f.state;
    lv_obj_t* st = makeLabel(s_body, &lv_font_montserrat_14,
                             stateColorOf(f.state), status);
    lv_obj_align(st, LV_ALIGN_TOP_RIGHT, -10, 12);

    // A single high-contrast thought, with generous leading. Limiting its box
    // keeps the interaction hint stable instead of letting logs fill the strip.
    // DOT so overflow ends in an ellipsis, not a sheared half-line.
    lv_obj_t* cap = makeLabel(s_body, &font_kr_16, Theme::HUDText, f.caption);
    lv_obj_set_width(cap, 452);
    lv_label_set_long_mode(cap, LV_LABEL_LONG_DOT);
    lv_obj_set_style_text_line_space(cap, 6, 0);
    lv_obj_set_height(cap, f.awaiting ? 62 : 27);
    lv_obj_align(cap, LV_ALIGN_TOP_LEFT, 16, 44);
    if (!f.awaiting) {
        auto* age = makeLabel(s_body, &font_kr_12, Theme::HUDDim, f.observed);
        lv_obj_set_pos(age, 16, 77);
    }

    bool flashOn = s_flashText[0] != '\0';
    if (s_pendingReply.active) {
        auto* receipt = makeLabel(s_body, &font_kr_16, Theme::HUDText, "Sent - waiting for state update");
        lv_obj_align(receipt, LV_ALIGN_BOTTOM_LEFT, 8, -6);
    } else if (f.awaiting && f.canAnswer && !flashOn) {
        auto actionChip = [&](int x, int w, const char* label, uint32_t color) {
            lv_obj_t* chip = lv_obj_create(s_body);
            lv_obj_remove_style_all(chip);
            lv_obj_set_size(chip, w, 34);
            lv_obj_set_pos(chip, x, BODY_H - 38);
            lv_obj_set_style_bg_color(chip, lv_color_hex(color), 0);
            lv_obj_set_style_bg_opa(chip, LV_OPA_COVER, 0);
            lv_obj_set_style_radius(chip, 5, 0);
            lv_obj_t* text = makeLabel(chip, &lv_font_montserrat_16, 0xFFFFFF, label);
            lv_obj_align(text, LV_ALIGN_CENTER, 0, 0);
        };
        actionChip(272, 92, "DENY", Theme::StatusRed);
        actionChip(372, 96, "ALLOW", Theme::StatusGreen);
        lv_obj_t* hint = makeLabel(s_body, &lv_font_montserrat_12,
                                   Theme::HUDFaint, "tap a labelled action");
        lv_obj_align(hint, LV_ALIGN_BOTTOM_LEFT, 16, -11);
    } else if (f.awaiting && !flashOn) {
        auto* hint = makeLabel(s_body, &font_kr_12, Theme::HUDDim, "Choose an option on your controller");
        lv_obj_align(hint, LV_ALIGN_BOTTOM_LEFT, 16, -10);
    } else if (flashOn) {
        lv_obj_t* h = makeLabel(s_body, &lv_font_montserrat_14,
                                Theme::HUDText, s_flashText);
        lv_obj_align(h, LV_ALIGN_BOTTOM_LEFT, 16, -10);
    }
    if (!f.awaiting && !flashOn) {
        char title[64];
        snprintf(title, sizeof(title), "%s%s%s", s_newResult ? "NEW RESULT - TAP" : "LAST RESULT",
                 f.resultHm[0] ? " / " : "", f.resultHm);
        auto* label = makeLabel(s_body, &font_kr_12, s_newResult ? Theme::StatusCyan : Theme::HUDDim, title);
        lv_obj_set_pos(label, 16, 98);
        auto* result = makeLabel(s_body, &font_kr_16, Theme::HUDText,
                                 f.result[0] ? f.result : "No result yet");
        lv_obj_set_pos(result, 16, 116); lv_obj_set_size(result, 452, 40);
        lv_label_set_long_mode(result, LV_LABEL_LONG_DOT);
    }

}

static void renderSessionsPage() {
    struct Row {
        char agentType[16];
        char projectName[40];
        char state[20];
        char line[100];
        bool focused;
        bool dotPeer;
        const Assistants::Peer* assistant;
    } rows[LANES] = {};
    Assistants::Snapshot assistants = {};
    uint8_t n = 0;
    s_sessionRowCount = 0;
    memset(s_sessionRowIds, 0, sizeof(s_sessionRowIds));
    lockState();
    uint8_t order[11];
    uint8_t orderCount = 0;
    auto addIndex = [&](uint8_t idx) {
        for (uint8_t j = 0; j < orderCount; j++) if (order[j] == idx) return;
        if (orderCount < 10) order[orderCount++] = idx;
    };
    // Waiting requests retain arrival order across daemon roster reordering.
    for (uint8_t q = 0; q < s_waiting.count; ++q)
        for (uint8_t i = 0; i < g_state.sessionCount; ++i)
            if (sameSessionId(g_state.sessions[i].id, s_waiting.ids[q])) addIndex(i);
    if (!s_waitingFilter) {
        for (uint8_t i = 0; i < g_state.sessionCount; i++)
            if (sameSessionId(g_state.sessions[i].id, s_pinId[0] ? s_pinId : g_state.focusedSessionId)) addIndex(i);
        for (uint8_t i = 0; i < g_state.sessionCount; i++)
            if (strcmp(g_state.sessions[i].state, "processing") == 0) addIndex(i);
        for (uint8_t i = 0; i < g_state.sessionCount; i++) addIndex(i);
    }
    const bool dotPresent=g_state.dot && g_state.dot->configured;
    if(dotPresent && !s_waitingFilter && orderCount<11) order[orderCount++]=g_state.sessionCount;
    if (g_state.assistants && !s_waitingFilter) assistants = *g_state.assistants;
    const uint8_t firstAssistant = orderCount;
    orderCount += assistants.count;
    s_sessionTotal = orderCount;
    if (s_sessionOffset >= orderCount) s_sessionOffset = 0;

    for (uint8_t oi = s_sessionOffset; oi < orderCount && n < LANES; oi++) {
        if (oi >= firstAssistant) {
            auto& row = rows[n++];
            row.assistant = &assistants.items[oi-firstAssistant];
            Companion::copy(row.projectName, row.assistant->name());
            Companion::copy(row.line, row.assistant->label());
            continue; // No row ID: pin, voice and decision paths cannot target this lane.
        }
        if(order[oi]==g_state.sessionCount && dotPresent) {
            const uint8_t code=g_state.dot->effectiveCode(millis());
            memset(&rows[n],0,sizeof(rows[n]));rows[n].dotPeer=true;
            strncpy(rows[n].agentType,"dot",sizeof(rows[n].agentType)-1);strncpy(rows[n].projectName,"Dot",sizeof(rows[n].projectName)-1);
            strncpy(rows[n].state,code==2 ? "processing" : code==3 ? "awaiting_option" : code==5 ? "error" : "idle",sizeof(rows[n].state)-1);
            strncpy(rows[n].line,DotSurfaceRules::labels[code],sizeof(rows[n].line)-1);
            n++;continue;
        }
        rows[n].dotPeer=false;
        const SessionInfo& s = g_state.sessions[order[oi]];
        strncpy(rows[n].agentType, s.agentType, sizeof(rows[n].agentType));
        strncpy(rows[n].projectName, sessionDisplayName(s), sizeof(rows[n].projectName));
        strncpy(rows[n].state, s.state, sizeof(rows[n].state));
        strncpy(rows[n].line, Companion::glanceText(s), sizeof(rows[n].line));
        rows[n].line[sizeof(rows[n].line) - 1] = '\0';
        rows[n].focused = sameSessionId(s.id, s_pinId[0] ? s_pinId : g_state.focusedSessionId);
        strncpy(s_sessionRowIds[n], s.id, sizeof(s_sessionRowIds[n]) - 1);
        n++;
    }
    s_sessionRowCount = n;
    unlockState();

    if (n == 0) {
        ConnectionCard::render(
            s_body, 480, BODY_H, s_waitingFilter ? "NO WAITING REQUESTS" : "NO ACTIVE SESSIONS", "AgentDeck connected", true);
        return;
    }

    // One lane per session. A lane is a column so that six sessions fit where
    // three rows did, and the top band carries state without reading a word.
    const bool paged = s_sessionTotal > LANES;
    const int laneH = BODY_H - (paged ? 18 : 2);
    s_laneWidth = 480 / n;
    for (uint8_t i = 0; i < n; i++) {
        Utf8::sanitizeLvglText(rows[i].projectName);
        Utf8::sanitizeLvglText(rows[i].line);
        const bool awaiting = strstr(rows[i].state, "awaiting") != nullptr;
        const uint32_t stateColor = rows[i].assistant ? Assistants::color(rows[i].assistant->phase) : stateColorOf(rows[i].state);
        const int x = i * s_laneWidth, w = s_laneWidth - 2;

        lv_obj_t* lane = lv_obj_create(s_body);
        lv_obj_remove_style_all(lane);
        lv_obj_set_size(lane, w, laneH);
        lv_obj_set_pos(lane, x + 1, 0);
        lv_obj_remove_flag(lane, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_set_style_bg_color(lane, lv_color_hex(awaiting ? Theme::StatusAmber : Theme::MidWater), 0);
        lv_obj_set_style_bg_opa(lane, awaiting ? LV_OPA_20 : LV_OPA_40, 0);
        if (rows[i].focused) {
            lv_obj_set_style_border_color(lane, lv_color_hex(Theme::StatusCyan), 0);
            lv_obj_set_style_border_width(lane, 1, 0);
        }
        lv_obj_t* band = lv_obj_create(lane);
        lv_obj_remove_style_all(band);
        lv_obj_set_size(band, w, awaiting ? 8 : 4);
        lv_obj_set_style_bg_color(band, lv_color_hex(stateColor), 0);
        lv_obj_set_style_bg_opa(band, LV_OPA_COVER, 0);

        if (rows[i].assistant) {
            // No session id, pin indicator, or repeated "APP / Report" heading.
            // Reuse the space for the actual service and its latest state.
            auto* icon = Assistants::addPanelImage(lane, rows[i].assistant->id);
            if (icon) lv_obj_align(icon, LV_ALIGN_CENTER, 0, -26);
            const auto* font = w >= 150 ? &font_kr_16 : &font_kr_12;
            auto* name = makeLabel(lane, font, Theme::HUDText, rows[i].projectName);
            auto* status = makeLabel(lane, font, stateColor, rows[i].line);
            lv_obj_align(name, LV_ALIGN_CENTER, 0, icon ? 8 : -12);
            lv_obj_align(status, LV_ALIGN_CENTER, 0, icon ? 32 : 12);
            continue;
        }
        const char* rowStatus = awaiting ? "INPUT"
                              : strcmp(rows[i].state, "error") == 0 ? "ERROR"
                              : strcmp(rows[i].state, "processing") == 0 ? "WORK"
                              : "READY";
        lv_obj_t* st = makeLabel(lane, &lv_font_montserrat_14, stateColor, rowStatus);
        lv_obj_set_pos(st, 6, 13);
        lv_obj_t* brand = makeLabel(lane, &lv_font_montserrat_12, agentColor(rows[i].agentType),
                                    rows[i].dotPeer ? "Dot" : agentShortLabel(rows[i].agentType));
        lv_obj_set_size(brand, w - 12, lv_font_montserrat_12.line_height);
        lv_label_set_long_mode(brand, LV_LABEL_LONG_DOT);
        lv_obj_set_pos(brand, 6, 32);

        // A name whose longest word is wider than the lane would break inside
        // the word ("AgentDec" / "k"). Step down one size instead.
        const lv_font_t* nameFont = &font_kr_16;
        {
            char word[40]; size_t len = 0;
            for (const char* c = rows[i].projectName;; ++c) {
                if (*c && *c != ' ' && *c != '-' && len < sizeof(word) - 1) { word[len++] = *c; continue; }
                word[len] = 0;
                lv_point_t size;
                lv_text_get_size(&size, word, &font_kr_16, 0, 0, LV_COORD_MAX, LV_TEXT_FLAG_NONE);
                if (size.x > w - 10) nameFont = &font_kr_12;
                len = 0;
                if (!*c) break;
            }
        }
        lv_obj_t* proj = makeLabel(lane, nameFont, Theme::HUDText, rows[i].projectName);
        lv_obj_set_size(proj, w - 10, font_kr_16.line_height * 2);
        lv_label_set_long_mode(proj, LV_LABEL_LONG_DOT);
        lv_obj_set_pos(proj, 6, 50);

        const int lineY = 54 + font_kr_16.line_height * 2;
        // A wide lane has room to make the request itself the largest text.
        lv_obj_t* line = makeLabel(lane, w >= 150 ? &font_kr_16 : &font_kr_12,
                                   awaiting ? Theme::HUDText : Theme::HUDDim, rows[i].line);
        lv_obj_set_size(line, w - 10, laneH - lineY - 2);
        lv_label_set_long_mode(line, LV_LABEL_LONG_DOT);
        lv_obj_set_pos(line, 6, lineY);
    }

    if (paged) {
        char page[64];
        snprintf(page, sizeof(page), "%u-%u / %u   TAP FOR NEXT", s_sessionOffset + 1,
                 s_sessionOffset + n, s_sessionTotal);
        auto* pager = makeLabel(s_body, &font_kr_12, Theme::StatusCyan, page);
        lv_obj_align(pager, LV_ALIGN_BOTTOM_LEFT, 16, -1);
    }

}

// CAM page: live viewfinder on the left, explicit action chips on the right.
// The canvas object is rebuilt with the body on every signature change, but
// the PSRAM pixel buffer persists — update() streams frames into it directly.
static void renderCameraPage() {
    s_camCanvas = nullptr;
    if (!Camera::present()) return;
    if (!s_camBuf) {
        s_camBuf = (uint16_t*)heap_caps_malloc(
            (size_t)CAM_VIEW_W * CAM_VIEW_H * 2, MALLOC_CAP_SPIRAM);
        if (s_camBuf) memset(s_camBuf, 0, (size_t)CAM_VIEW_W * CAM_VIEW_H * 2);
    }
    if (!s_camBuf) {
        lv_obj_t* l = makeLabel(s_body, &lv_font_montserrat_14, Theme::HUDDim,
                                "viewfinder buffer failed");
        lv_obj_align(l, LV_ALIGN_CENTER, 0, 0);
        return;
    }

    s_camCanvas = lv_canvas_create(s_body);
    // Little-endian RGB565 — the universally supported source format;
    // grabPreview swaps the camera's big-endian pixels on copy and LVGL's
    // draw path converts to this display's RGB565_SWAPPED output.
    lv_canvas_set_buffer(s_camCanvas, s_camBuf, CAM_VIEW_W, CAM_VIEW_H,
                         LV_COLOR_FORMAT_RGB565);
    lv_obj_set_pos(s_camCanvas, 8, 0);

    // Where the shot goes: the strip's focus pick, same as every action.
    char target[64] = "-> (no session)";
    {
        lockState();
        int idx = pickFocusSession();
        if (idx >= 0) {
            snprintf(target, sizeof(target), "-> %s",
                     g_state.sessions[idx].projectName[0]
                         ? g_state.sessions[idx].projectName
                         : g_state.sessions[idx].agentType);
        }
        unlockState();
        Utf8::sanitizeLvglText(target);
    }
    lv_obj_t* tgt = makeLabel(s_body, &font_kr_16, Theme::HUDText, target);
    lv_obj_set_width(tgt, 210);
    lv_label_set_long_mode(tgt, LV_LABEL_LONG_DOT);
    lv_obj_align(tgt, LV_ALIGN_TOP_LEFT, 262, 6);

    auto actionChip = [&](int x, int y, int w, const char* label, uint32_t color) {
        lv_obj_t* chip = lv_obj_create(s_body);
        lv_obj_remove_style_all(chip);
        lv_obj_set_size(chip, w, 34);
        lv_obj_set_pos(chip, x, y);
        lv_obj_set_style_bg_color(chip, lv_color_hex(color), 0);
        lv_obj_set_style_bg_opa(chip, LV_OPA_COVER, 0);
        lv_obj_set_style_radius(chip, 5, 0);
        lv_obj_t* text = makeLabel(chip, &lv_font_montserrat_16, 0xFFFFFF, label);
        lv_obj_align(text, LV_ALIGN_CENTER, 0, 0);
    };
    // Same geometry family as the Focus approve/deny chips.
    actionChip(262, BODY_H - 38, 96, "SNAP", Theme::StatusCyan);
    actionChip(368, BODY_H - 38, 100,
               Camera::lampDuty() > 0 ? "LED ON" : "LED",
               Camera::lampDuty() > 0 ? Theme::StatusAmber : Theme::MidWater);

    bool flashOn = s_flashText[0] != '\0';
    lv_obj_t* hint = makeLabel(s_body, &lv_font_montserrat_12,
                               flashOn ? Theme::HUDText : Theme::HUDFaint,
                               flashOn ? s_flashText
                                       : "BOOT or SNAP sends to the agent");
    lv_obj_align(hint, LV_ALIGN_TOP_LEFT, 262, 96);
}

namespace Ticker {

void create() {
    s_scr = lv_obj_create(NULL);
    lv_obj_set_style_bg_color(s_scr, lv_color_hex(Theme::DeepSea), 0);
    lv_obj_set_style_bg_opa(s_scr, LV_OPA_COVER, 0);

    lv_obj_t* topRail = lv_obj_create(s_scr);
    lv_obj_remove_style_all(topRail);
    lv_obj_set_size(topRail, 480, KEY_RAIL_H);
    lv_obj_set_style_bg_opa(topRail, LV_OPA_TRANSP, 0);
    lv_obj_align(topRail, LV_ALIGN_TOP_LEFT, 0, 0);
    s_pinLabel = makeLabel(topRail, &font_kr_12, Theme::HUDDim, "PIN");
    lv_obj_set_pos(s_pinLabel, 8, 1);
    s_waitingLabel = makeLabel(topRail, &font_kr_12, Theme::HUDDim, "0 WAITING >");
    lv_obj_set_pos(s_waitingLabel, 104, 1);
    // Upper pair, left → right: previous page, next page.
    s_hintPrev = makeKeyHint(topRail, "SESS", KEY_HINT_X, Theme::HUDDim);
    s_hintNext = makeKeyHint(topRail, "USAGE",
                             KEY_HINT_X + KEY_HINT_W + KEY_HINT_GAP,
                             Theme::HUDDim);

    lv_obj_t* header = lv_obj_create(s_scr);
    lv_obj_remove_style_all(header);
    lv_obj_set_size(header, 480, HEADER_H);
    lv_obj_set_style_bg_color(header, lv_color_hex(Theme::MidWater), 0);
    lv_obj_set_style_bg_opa(header, LV_OPA_COVER, 0);
    lv_obj_align(header, LV_ALIGN_TOP_LEFT, 0, HEADER_Y);

    static const char* tabNames[4] = {"FOCUS", "USAGE", "SESSIONS", "CAM"};
    static const int tabX[4] = {10, 84, 158, 246};
    int tabCount = Camera::present() ? 4 : 3;
    for (int i = 0; i < tabCount; i++) {
        s_tabs[i] = makeLabel(header, &lv_font_montserrat_14, Theme::HUDDim, tabNames[i]);
        lv_obj_set_pos(s_tabs[i], tabX[i], 7);
    }
    if (!Camera::present()) {
        lv_obj_set_parent(s_waitingLabel, header);
        lv_obj_set_pos(s_waitingLabel, 250, 7);
    }
    s_hdrBattery = makeLabel(header, &lv_font_montserrat_14, Theme::HUDDim, "");
    lv_obj_align(s_hdrBattery, LV_ALIGN_RIGHT_MID, -32, 0);
    s_hdrWifi = makeLabel(header, &lv_font_montserrat_14, Theme::HUDDim, LV_SYMBOL_WIFI);
    lv_obj_align(s_hdrWifi, LV_ALIGN_RIGHT_MID, -8, 0);

    s_body = lv_obj_create(s_scr);
    lv_obj_remove_style_all(s_body);
    lv_obj_set_size(s_body, 480, BODY_H);
    lv_obj_align(s_body, LV_ALIGN_TOP_LEFT, 0, BODY_Y);

    lv_obj_t* bottomRail = lv_obj_create(s_scr);
    lv_obj_remove_style_all(bottomRail);
    lv_obj_set_size(bottomRail, 480, KEY_RAIL_H);
    lv_obj_set_style_bg_opa(bottomRail, LV_OPA_TRANSP, 0);
    lv_obj_align(bottomRail, LV_ALIGN_BOTTOM_LEFT, 0, 0);
    // Lower pair, left → right: hard power/reset, Focus/select.
    s_hintReset = makeKeyHint(bottomRail, LV_SYMBOL_POWER,
                              KEY_HINT_X, Theme::StatusRed);
    s_hintPrimary = makeKeyHint(bottomRail, "FOCUS",
                                KEY_HINT_X + KEY_HINT_W + KEY_HINT_GAP,
                                Theme::HUDDim);

    lv_screen_load(s_scr);
    s_lastSig[0] = '\0';
}

void nextPage() {
    s_page = adjacentPage(true);
}

void prevPage() {
    s_page = adjacentPage(false);
}

// Capture one frame and hand it to the network task, aimed at the strip's
// current focus pick (same target logic as every other strip action).
static void snapPhoto() {
    if (!Camera::active()) {
        flash("camera not ready");
        return;
    }
    if (Net::photoUploadBusy()) {
        flash("still sending...");
        return;
    }
    lockState();
    int idx = pickFocusSession();
    char sid[32] = {0};
    if (idx >= 0) strncpy(sid, g_state.sessions[idx].id, sizeof(sid) - 1);
    unlockState();
    uint8_t* jpeg = nullptr;
    size_t len = 0;
    int w = 0, h = 0;
    // Blocking encode (~hundreds of ms) — acceptable for an explicit shutter.
    if (!Camera::captureJpeg(&jpeg, &len, &w, &h)) {
        flash("capture failed");
        return;
    }
    // Power the sensor down BEFORE the upload: camera + serial TX burst
    // together collapsed the rail into a full power-on reset mid-upload
    // (2026-07-27, 5 chunks then silence). The page watcher in update()
    // re-acquires the preview once the upload has drained.
    Camera::release();
    if (!Net::queuePhotoHttpUpload(jpeg, len, sid, w, h) &&
        !Net::queuePhotoUpload(jpeg, len, sid, w, h)) {
        free(jpeg);
        flash("no link - not sent");
        return;
    }
    char note[32];
    snprintf(note, sizeof(note), "sending %u KB...", (unsigned)(len / 1024));
    flash(note);
}

void primaryAction() {
    if (s_page == PAGE_CAM) {
        snapPhoto();
        return;
    }
    if (s_reportsOnly) { s_page = 2; return; }
    if (s_page != 0) {
        s_page = 0;
        flash("focus");
        return;
    }
    if (s_pinId[0]) {
        s_pinId[0] = 0; s_newResult = false;
    } else if (s_visibleFocus.have && !s_visibleFocus.ended) {
        Companion::copy(s_pinId, s_visibleFocus.id); s_capturePin = true;
        sendFocusSession(s_pinId);
    }
    s_lastSig[0] = 0;

}

void notify(const char* text) {
    flash(text);
    s_lastSig[0] = 0;
}

void buttonFeedback(uint8_t button) {
    if (button >= 3) return;
    s_buttonActiveUntil[button] = millis() + 260;
}

void onTouch(const Input::TouchEvent& event) {
    if (event.gesture == Input::TouchGesture::NONE) return;
    if (event.gesture == Input::TouchGesture::SWIPE_LEFT) {
        nextPage();
        return;
    }
    if (event.gesture == Input::TouchGesture::SWIPE_RIGHT) {
        prevPage();
        return;
    }
    if (event.gesture == Input::TouchGesture::HOLD) {
        // Usage page is passive (no tap targets in its body), so a hold there
        // can only mean the layout switch — never an approval or a pin.
        if (s_page == 1 && event.y >= BODY_Y) StripLayout::request(StripLayout::PORTRAIT);
        return;
    }
    if (event.gesture != Input::TouchGesture::TAP) return;

    if (event.y < KEY_RAIL_H && event.x < 240) {
        if (s_reportsOnly) return;
        if (event.x < 90) { if (s_page == 0) primaryAction(); else s_page = 0; }
        else { s_waitingFilter = true; s_sessionOffset = 0; s_page = 2; }
        s_lastSig[0] = 0;
        return;
    }
    // Header tabs are direct, generously spaced targets.
    if (event.y < BODY_Y) {
        if (s_reportsOnly && (!Camera::present() || event.x < 240)) {
            if (event.x < 74) s_page = 2;
            else if (event.x < 148) s_page = 1;
            return;
        }
        if (event.x >= 240 && event.x < 350 && !Camera::present()) {
            s_page = 2; s_waitingFilter = true; s_sessionOffset = 0; s_lastSig[0] = 0; return;
        }
        if (event.x < 74) s_page = 0;
        else if (event.x < 148) s_page = 1;
        else if (event.x < 240) { s_page = 2; s_waitingFilter = false; s_sessionOffset = 0; }
        else if (event.x < 300 && Camera::present()) s_page = PAGE_CAM;
        return;
    }

    if (s_page == PAGE_CAM) {
        // Explicit chips only, mirroring the Focus-page approval rule: a stray
        // tap on the viewfinder never fires the shutter.
        if (event.y >= BODY_Y + BODY_H - 44 && event.x >= 262 && event.x < 362) {
            snapPhoto();
        } else if (event.y >= BODY_Y + BODY_H - 44 && event.x >= 368) {
            // Modest duty: the shield LED at full blast runs hot (vendor note).
            Camera::setLamp(Camera::lampDuty() > 0 ? 0 : 24);
            s_lastSig[0] = '\0';  // re-render the chip state
        } else if (event.y < BODY_Y + 50 && event.x >= 250) {
            // Tap the target line to cycle which session receives the shot —
            // no Sessions-page round trip. Awaiting still outranks the pick
            // (a response-wait owns the strip's attention).
            lockState();
            int cur = pickFocusSession();
            char sid[32] = {0};
            if (g_state.sessionCount > 0) {
                int next = cur < 0 ? 0 : (cur + 1) % g_state.sessionCount;
                strncpy(sid, g_state.sessions[next].id, sizeof(sid) - 1);
            }
            unlockState();
            if (sid[0]) {
                sendFocusSession(sid);
                flash("target changed");
            }
        }
        return;
    }

    if (s_page == 2) {
        if (s_sessionTotal > LANES && event.y >= BODY_Y + BODY_H - 18) {
            s_sessionOffset = s_sessionOffset + LANES < s_sessionTotal ? s_sessionOffset + LANES : 0;
            s_lastSig[0] = 0; return;
        }
        int row = s_laneWidth > 0 ? event.x / s_laneWidth : -1;
        if (row >= 0 && row < s_sessionRowCount && s_sessionRowIds[row][0]) {
            Companion::copy(s_pinId, s_sessionRowIds[row]); s_capturePin = true;
            sendFocusSession(s_pinId);
            s_page = 0;
        }
        return;
    }
    if (s_page != 0) return;
    if (event.y >= BODY_Y && event.y < BODY_Y + 42 && event.x < 368) { primaryAction(); return; }

    // Approval is only sent from the visible, explicit bottom action chips.
    // A stray tap or long press elsewhere can never answer a permission gate.
    if (s_pinId[0] && !s_visibleFocus.awaiting && event.y >= BODY_Y + 98) {
        s_capturePin = true; s_lastSig[0] = 0; return;
    }
    bool same = false, connected = false;
    lockState();
    connected = g_state.wsConnected;
    for (uint8_t i = 0; i < g_state.sessionCount; ++i)
        if (!strcmp(g_state.sessions[i].id, s_visibleFocus.id)) same = s_visibleRequest.matches(g_state.sessions[i]);
    unlockState();
    if (!connected || !same || !s_visibleFocus.canAnswer || s_visibleFocus.ended || s_flashText[0] || s_pendingReply.active) return;
    const auto& f = s_visibleFocus;
    if (f.awaiting && event.y >= BODY_Y + BODY_H - 44 && event.y < BODY_Y + BODY_H && event.x >= 372 && event.x < 468) {
        sendPermissionDecision(f.requestId, true);
        s_pendingReply.begin(s_visibleRequest, millis());
        flash("sent - waiting for update");
    } else if (f.awaiting && event.y >= BODY_Y + BODY_H - 44 && event.y < BODY_Y + BODY_H &&
               event.x >= 272 && event.x < 364) {
        sendPermissionDecision(f.requestId, false);
        s_pendingReply.begin(s_visibleRequest, millis());
        flash("sent - waiting for update");
    }

}

void update(float dt) {
    (void)dt;
    uint32_t now = millis();

    // Camera power follows the page: acquire on entry, release on leave.
    // Keeping the sensor powered around the clock tripped the brownout
    // detector when WiFi TX started (see Camera::init).
    {
        static bool wasCamPage = false;
        static uint32_t lastReacquireMs = 0;
        bool isCamPage = (s_page == PAGE_CAM);
        if (isCamPage && !wasCamPage) {
            if (!Camera::acquire()) flash("camera power failed");
        } else if (!isCamPage && wasCamPage) {
            Camera::release();
        } else if (isCamPage && !Camera::active() && !Net::photoUploadBusy() &&
                   (uint32_t)(now - lastReacquireMs) > 2000) {
            // Preview comes back once the upload drains (snapPhoto released
            // the sensor so the TX burst never overlaps camera draw).
            lastReacquireMs = now;
            Camera::acquire();
        }
        wasCamPage = isCamPage;
    }

    bool flashOn = s_flashText[0] && (int32_t)(s_flashUntilMs - now) > 0;
    if (!flashOn) s_flashText[0] = '\0';

    lockState();
    if (g_state.wsConnected) s_waiting.refresh(g_state.sessions, g_state.sessionCount);
    const bool reportsOnly = g_state.wsConnected && !s_pinId[0] && !g_state.sessionCount
        && Assistants::count(g_state.assistants);
    const unsigned hidden = reportsOnly ? g_state.assistants->hidden : 0;
    const SessionInfo* pending = nullptr;
    for (uint8_t i = 0; i < g_state.sessionCount; ++i)
        if (!strcmp(g_state.sessions[i].id, s_pendingReply.request.id)) pending = &g_state.sessions[i];
    auto receipt = s_pendingReply.observe(pending, g_state.wsConnected, now);
    unlockState();
    if (receipt == Companion::Receipt::StateUpdated) flash("state updated");
    else if (receipt == Companion::Receipt::RequestChanged) flash("request changed - review again");
    else if (receipt == Companion::Receipt::Unconfirmed) flash("not confirmed - check host");
    if (s_reportsOnly != reportsOnly) {
        s_reportsOnly = reportsOnly;
        if (reportsOnly) {
            s_waitingFilter = false;
            s_sessionOffset = 0;
            if (s_page == 0) s_page = 2;
        }
        lv_label_set_text_static(s_tabs[0], reportsOnly ? "" : "FOCUS");
        lv_label_set_text_static(s_tabs[2], reportsOnly ? "TASKS" : "SESSIONS");
        lv_obj_set_x(s_tabs[2], reportsOnly ? 10 : 158);
        s_lastSig[0] = 0;
    }
    char waitingText[24] = {};
    if (!reportsOnly) snprintf(waitingText, sizeof(waitingText), "%u WAIT >", s_waiting.count);
    else if (hidden) snprintf(waitingText, sizeof(waitingText), "+%u MORE", hidden);
    if (strcmp(waitingText, s_waitingText)) {
        Companion::copy(s_waitingText, waitingText);
        lv_label_set_text_static(s_waitingLabel, s_waitingText);
    }
    lv_obj_set_style_text_color(s_waitingLabel, lv_color_hex(s_waiting.count ? Theme::StatusAmber : Theme::HUDDim), 0);
    // Navigation is owned by the user. New waits update the rail without
    // taking away Usage, a Sessions list, or a result someone is reading.

    bool wifiUp = Net::wifiConnected();
    bool wsUp = Net::wsConnected();
    bool serialUp = Net::serialConnected();
    Input::PowerStatus power = Input::powerStatus();

    // Focus snapshot (page 0 content)
    static FocusSnap focus;
    focus = {}; // Reused on the UI task; keep the bounded snapshot off its stack.
    {
        lockState();
        int idx = pickFocusSession();
        if (idx >= 0) {
            const SessionInfo& sess = g_state.sessions[idx];
            focus.have = true;
            focus.awaiting = strstr(sess.state, "awaiting") != nullptr;
            focus.canAnswer = focus.awaiting && sess.answerable
                && sess.requestId[0];
            s_frameRequest.capture(sess);
            if (!s_initialFocusChosen) {
                Companion::copy(s_pinId, sess.id);
                s_capturePin = true; s_initialFocusChosen = true;
            }
            if (strcmp(s_resultSession, sess.id)) {
                Companion::copy(s_resultSession, sess.id);
                s_completedText[0] = s_completedHm[0] = 0;
            }
            // A question/start/tool event is not a result. Keep the newest
            // response even after a new turn starts or the ring evicts it.
            for (uint8_t back = 0; back < g_state.timelineCount; ++back) {
                const auto& e = g_state.timeline[(g_state.timelineHead + g_state.timelineCount - 1 - back) % TIMELINE_MAX_ENTRIES];
                if (!sameSessionId(e.sessionId, sess.id) || strcmp(e.type, "chat_response") || !e.raw[0]) continue;
                Companion::copy(s_completedText, e.raw);
                Companion::copy(s_completedHm, e.hm);
                break;
            }
            Companion::copy(focus.result, s_completedText);
            Companion::copy(focus.resultHm, s_completedHm);
            strncpy(focus.id, sess.id, sizeof(focus.id));
            strncpy(focus.agentType, sess.agentType, sizeof(focus.agentType));
            strncpy(focus.projectName, sessionDisplayName(sess), sizeof(focus.projectName));
            strncpy(focus.state, sess.state, sizeof(focus.state));
            strncpy(focus.requestId, sess.requestId, sizeof(focus.requestId));
            strncpy(focus.caption, Companion::glanceText(sess), sizeof(focus.caption));
            focus.caption[sizeof(focus.caption) - 1] = '\0';
        }
        if (s_pinId[0]) {
            if (idx >= 0) {
                if (s_capturePin || (!s_pinnedResult[0] && focus.result[0])) {
                    Companion::copy(s_pinnedResult, focus.result);
                    Companion::copy(s_pinnedResultHm, focus.resultHm);
                    s_capturePin = false;
                }
                s_newResult = strcmp(s_pinnedResult, focus.result) || strcmp(s_pinnedResultHm, focus.resultHm);
                Companion::copy(focus.result, s_pinnedResult);
                Companion::copy(focus.resultHm, s_pinnedResultHm);
                s_pinnedFocus = focus;
            } else if (!strcmp(s_pinnedFocus.id, s_pinId)) {
                focus = s_pinnedFocus; focus.ended = true; focus.awaiting = false; focus.canAnswer = false;
                Companion::copy(focus.state, "ended"); Companion::copy(focus.caption, "Session no longer active");
            }
        } else s_newResult = false;
        unlockState();
        Utf8::sanitizeLvglText(focus.result);
        Utf8::sanitizeLvglText(focus.projectName);
        Utf8::sanitizeLvglText(focus.caption);
    }

    // The first session can be pinned while the focus snapshot is built.
    // Draw both the pin and its key hint from that same frame.
    updateKeyHints(now);
    lv_label_set_text_static(s_pinLabel, reportsOnly ? "READ ONLY" : s_pinId[0] ? "PINNED" : "PIN");
    lv_obj_set_style_text_color(s_pinLabel, lv_color_hex(s_pinId[0] ? Theme::StatusCyan : Theme::HUDDim), 0);

    if (focus.have && !focus.ended && (serialUp || wsUp)) {
        uint32_t observedHash = Companion::textHash(focus.id);
        observedHash = Companion::textHash(focus.caption, observedHash);
        observedHash = Companion::textHash(focus.state, observedHash);
        if (observedHash != s_activityHash) { s_activityHash = observedHash; s_activityObservedMs = now; }
        const uint32_t age = (now - s_activityObservedMs) / 1000;
        if (age < 10) Companion::copy(focus.observed, "New activity observed");
        else if (age < 60) snprintf(focus.observed, sizeof(focus.observed), "Observed %lus ago", (unsigned long)(age / 10 * 10));
        else snprintf(focus.observed, sizeof(focus.observed), "Observed %lum ago", (unsigned long)(age / 60));
    }

    // Signature: page + coarse usage buckets + session states/lines.
    char sig[320];
    {
        lockState();
        int c5 = (int)g_state.fiveHourPercent, c7 = (int)g_state.sevenDayPercent;
        int x5 = (int)g_state.codexPrimaryPercent, x7 = (int)g_state.codexSecondaryPercent;
        int z5 = (int)g_state.zaiPrimaryPercent, z7 = (int)g_state.zaiSecondaryPercent;
        char sess[128] = {0};
        size_t off = 0;
        for (uint8_t i = 0; i < g_state.sessionCount && off < sizeof(sess) - 28; i++) {
            off += snprintf(sess + off, sizeof(sess) - off, "%.6s:%.8s:%.12s|",
                            g_state.sessions[i].state,
                            g_state.sessions[i].projectName,
                            g_state.sessions[i].lastEventText);
        }
        uint8_t count = g_state.sessionCount;
        bool connected = g_state.wsConnected;
        uint8_t subsCount = g_state.subscriptionCount;
        char focused[32];
        strncpy(focused, g_state.focusedSessionId, sizeof(focused) - 1);
        focused[sizeof(focused) - 1] = '\0';
        char resets[42];
        snprintf(resets, sizeof(resets), "%.9s|%.9s|%.9s|%.9s",
                 g_state.fiveHourReset, g_state.sevenDayReset,
                 g_state.codexPrimaryReset, g_state.codexSecondaryReset);
        // The Luna reserve and z.ai window kind change what Usage shows.
        const int lunaKey = (int)g_state.codexLunaPercent * 2 + (g_state.zaiSecondaryIsMcp ? 1 : 0);
        char creditKey[8];   // the Codex credit balance, while it is being spent
        UsageRows::codexCreditsKey(g_state, creditKey, sizeof(creditKey));
        unlockState();
        snprintf(sig, sizeof(sig), "%d|%d.%d.%d.%d.%d.%d.%d.%s|%s|%d|%d|%d%d%d%d|%d|%d%d|%.20s|%.6s%.10s%.36s|%.31s|%s",
                 s_page,
                 c5, c7, x5, x7, z5, z7, lunaKey, creditKey, resets, subsCount, count,
                 connected ? 1 : 0, wifiUp ? 1 : 0, wsUp ? 1 : 0, serialUp ? 1 : 0,
                 power.voltageMv / 20, power.charging ? 1 : 0, power.usbPowered ? 1 : 0,
                 s_flashText,
                 focus.state, focus.projectName, focus.caption,
                 focused, sess);
    }
    {
        uint32_t full = Companion::textHash(sig);
        full = Companion::textHash(focus.caption, full);
        full = Companion::textHash(focus.observed, full);
        full = Companion::textHash(focus.result, full);
        full = Companion::textHash(focus.resultHm, full);
        lockState();
        const uint8_t dotPhase=g_state.dot && g_state.dot->configured ? g_state.dot->effectiveCode(millis()) : 255;
        full=(full^dotPhase)*16777619u;
        for (uint8_t i=0; i<Assistants::count(g_state.assistants); ++i) {
            const auto& peer = g_state.assistants->items[i];
            full = Companion::textHash(peer.name(), full);
            full = Companion::textHash(peer.label(), full);
        }
        for (uint8_t i = 0; i < g_state.sessionCount; ++i) {
            const auto& row = g_state.sessions[i];
            full = Companion::textHash(row.id, full);
            full = Companion::textHash(row.state, full);
            full = Companion::textHash(row.lastEventText, full);
            full = Companion::textHash(row.requestId, full);
            full = Companion::textHash(row.question, full);
            full = Companion::textHash(row.promptType, full);
            for (uint8_t j = 0; j < row.optionCount && j < SESSION_OPTIONS_CAP; ++j) {
                full = Companion::textHash(row.options[j].label, full);
                full = (full ^ row.options[j].index) * 16777619u;
                full = (full ^ row.options[j].recommended) * 16777619u;
            }
            full = (full ^ row.optionCount) * 16777619u;
            full = (full ^ row.answerable) * 16777619u;
        }
        unlockState();
        snprintf(sig, sizeof(sig), "%lu|%s|%d%d%d%d|%u|%u", (unsigned long)full, s_pinId,
                 s_newResult, s_waitingFilter, focus.ended, s_pendingReply.active, s_sessionOffset, s_waiting.count);
    }
    // Viewfinder frames stream outside the signature: the canvas buffer is
    // updated in place and invalidated, no widget churn.
    if (s_page == PAGE_CAM && s_camCanvas && s_camBuf &&
        (uint32_t)(now - s_camLastFrameMs) >= CAM_PREVIEW_INTERVAL_MS) {
        s_camLastFrameMs = now;
        if (Camera::grabPreview(s_camBuf, CAM_VIEW_W, CAM_VIEW_H)) {
            lv_obj_invalidate(s_camCanvas);
        }
    }

    if (strcmp(sig, s_lastSig) == 0) return;
    strncpy(s_lastSig, sig, sizeof(s_lastSig) - 1);
    s_lastSig[sizeof(s_lastSig) - 1] = '\0';

    // USB serial-primary parks the WiFi radio by design — show a green USB
    // plug on the healthy docked link instead of a red WiFi glyph.
    lv_label_set_text_static(s_hdrWifi, serialUp ? LV_SYMBOL_USB : LV_SYMBOL_WIFI);
    lv_obj_set_style_text_color(
        s_hdrWifi,
        lv_color_hex((serialUp || wsUp) ? Theme::StatusGreen
                     : (wifiUp ? Theme::StatusAmber : Theme::StatusRed)), 0);
    for (int i = 0; i < pageCount(); i++) {
        if (!s_tabs[i]) continue;
        lv_obj_set_style_text_color(s_tabs[i],
            lv_color_hex(i == s_page ? Theme::StatusCyan : Theme::HUDDim), 0);
    }
    if (power.valid) {
        char battery[24];
        snprintf(battery, sizeof(battery), "%s%s %.2fV",
                 power.charging ? LV_SYMBOL_CHARGE : "",
                 LV_SYMBOL_BATTERY_FULL, power.voltageMv / 1000.0f);
        lv_label_set_text(s_hdrBattery, battery);
        lv_obj_set_style_text_color(s_hdrBattery,
            lv_color_hex(power.charging ? Theme::StatusCyan : Theme::HUDDim), 0);
    } else if (power.usbPowered) {
        lv_label_set_text(s_hdrBattery, "USB");
        lv_obj_set_style_text_color(s_hdrBattery, lv_color_hex(Theme::StatusCyan), 0);
    } else {
        lv_label_set_text(s_hdrBattery, "");
    }

    lv_obj_clean(s_body);
    s_camCanvas = nullptr;  // owned by s_body — gone with the clean
    {
        lockState();
        bool connectedNow = g_state.wsConnected;
        bool pairingRequired = g_state.pairingRequired;
        unlockState();
        if (!connectedNow) {
            ConnectionCard::render(
                s_body, 480, BODY_H, pairingRequired ? "PAIRING REQUIRED" : "OFFLINE",
                pairingRequired ? "Connect USB to re-pair" : wifiUp ? "Searching for AgentDeck..." : "No WiFi · connect USB");
        } else if (s_page == 0) {
            s_visibleFocus = focus;
            s_visibleRequest = s_frameRequest;
            renderFocusPage(focus, true);
        }
        else if (s_page == 1) renderUsagePage();
        else if (s_page == PAGE_CAM) renderCameraPage();
        else renderSessionsPage();
    }
}

void onPhotoResult(bool delivered, const char* detail) {
    // Always surface the outcome — a shutter press that shows nothing is
    // indistinguishable from a dead camera (same rule as voice_result).
    char note[32];
    if (delivered) snprintf(note, sizeof(note), "photo sent");
    else snprintf(note, sizeof(note), "photo failed%s%.14s",
                  detail && detail[0] ? ": " : "", detail ? detail : "");
    Utf8::utf8TrimEnd(note);
    flash(note);
}

#if defined(SIM_HOST)
const char* displayedSessionId() { return s_visibleFocus.id; }
bool isPinned() { return s_pinId[0]; }
unsigned currentPage() { return s_page; }
#endif
}  // namespace Ticker

#endif  // BOARD_T_DISPLAY_PRO
