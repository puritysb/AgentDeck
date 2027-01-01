#include "../util/background_work.generated.h"
#include "../state/ci_wait_generated.h"
#include "../state/device_controller_generated.h"
#include "../audio/wake_word.h"
#include "../audio/mic_capture.h"
#include "protocol.h"
#include "wifi_manager.h"
#include "wifi_cred_id.generated.h"
#include "ws_client.h"
#include "serial_client.h"
#include "uart_json_line.h"
#if defined(BOARD_LED8X32)
#include "tc001_uart.h"
#endif
#include "ota_reply.h"
#include "../state/agent_state.h"
#include "../util/ota_capability.h"
#include "../util/reset_reason.h"
#include "../util/usage_format.h"
#include "../util/utf8.h"
#include "../util/memory.h"
#include "../util/heap_telemetry.h"
#include "../util/internal_reserve.h"
#include "config.h"
#include <ArduinoJson.h>
#include <cmath>
#include <cstdlib>
#include <Arduino.h>
#include <WiFi.h>
#include <Update.h>
#include <mbedtls/base64.h>
#include <esp_heap_caps.h>   // device_info heap diagnostics
// Unconditional: the board headers define capability macros (BOARD_HAS_SPEAKER,
// BOARD_SPK_CODEC_ES8311, ...) that the guards below test. Only the -DBOARD_*
// selectors come from build flags; everything else needs this include first.
#include "../boards/board_config.h"
#if defined(BOARD_IPS35) || defined(BOARD_AMOLED)
#include <Wire.h>
#endif
#if defined(BOARD_T_EMBED)
#include "../ui/knob/knob_ui.h"
#include "../input/power_monitor.h"
#include "../input/ir_receiver.h"
#include "../input/nfc_reader.h"
#include "../audio/mic_capture.h"
#include "../audio/speaker_playback.h"
#endif
#if defined(BOARD_T_DISPLAY_PRO)
#include "../input/touch_strip.h"
#include "../input/light_sensor.h"
#include "../input/power_monitor.h"
#include "../ui/ticker/ticker_ui.h"
#include "../ui/pocket/pocket_ui.h"
#include "../ui/strip_layout.h"
#include "../camera/photo_capture.h"
#endif
#if defined(BOARD_LILYGO_EPD47)
#include "../input/touch_strip.h"
#endif
#if defined(BOARD_IPS10)
#include "../ui/display.h"         // UI::hwI2cProbe — audio-codec hardware probe
#include "../ui/widgets/ips10_workspace.h"
#endif
#if defined(BOARD_EINK_SURFACE)
#include "../ui/eink/eink_display.h"
#endif
#if defined(BOARD_SPK_CODEC_ES8311)
#include "../audio/speaker_playback.h"
#include "../audio/es8311_codec.h"
#endif
#if defined(BOARD_HAS_VOICE_CAPTURE) && !defined(BOARD_T_EMBED)
#include "../audio/mic_capture.h"
#endif
// The HUD calls below sit under the SPEAKER guard, not the capture guard, so
// this include has to follow the same condition or a playback-only board fails
// to compile. surface_notify.h resolves to the LVGL HUD or to the paper
// timeline depending on the surface.
#if defined(BOARD_HAS_SPEAKER) && !defined(BOARD_T_EMBED)
#include "../ui/surface_notify.h"
#endif

// Reusable JSON document — sized for typical bridge messages
static JsonDocument doc;

struct OtaRxState {
    bool active;
    char otaId[40];
    uint32_t expectedSize;
    uint32_t written;
    uint32_t nextSeq;
};

static OtaRxState otaRx = {false, {0}, 0, 0, 0};
static uint8_t otaChunkBuf[1024];

static AgentState parseState(const char* s) {
    if (!s) return AgentState::DISCONNECTED;
    if (strcmp(s, "idle") == 0)                 return AgentState::IDLE;
    if (strcmp(s, "processing") == 0)           return AgentState::PROCESSING;
    if (strcmp(s, "awaiting_permission") == 0)  return AgentState::AWAITING_PERMISSION;
    if (strcmp(s, "awaiting_option") == 0)      return AgentState::AWAITING_OPTION;
    if (strcmp(s, "awaiting_diff") == 0)        return AgentState::AWAITING_DIFF;
    return AgentState::DISCONNECTED;
}

static bool isCodexAgent(const char* agentType) {
    return agentType &&
           (strcmp(agentType, "codex-cli") == 0 ||
            strcmp(agentType, "codex-app") == 0);
}

// strncpy + NUL + drop any mid-UTF-8 cut. Daemon text (prompts, activity,
// timeline rows, 프로젝트명) can exceed these byte-sized buffers — a plain
// strncpy leaves a split 한글/CJK sequence that renders as a broken glyph.
static void copyTextU8(char* dst, size_t cap, const char* src) {
    if (cap == 0) return;
    strncpy(dst, src ? src : "", cap - 1);
    dst[cap - 1] = '\0';
    Utf8::utf8TrimEnd(dst);
}

static void handleStateUpdate(JsonObject& obj) {
    lockState();

    g_state.state = parseState(obj["state"].as<const char*>());
    if (obj["focusedSessionId"].is<const char*>()) {
        copyTextU8(g_state.focusedSessionId, sizeof(g_state.focusedSessionId),
                   obj["focusedSessionId"].as<const char*>());
    }

    // Project & model
    if (obj["projectName"].is<const char*>())
        copyTextU8(g_state.projectName, sizeof(g_state.projectName), obj["projectName"].as<const char*>());
    if (obj["modelName"].is<const char*>())
        strncpy(g_state.modelName, obj["modelName"].as<const char*>(), sizeof(g_state.modelName) - 1);
    if (obj["agentType"].is<const char*>())
        strncpy(g_state.agentType, obj["agentType"].as<const char*>(), sizeof(g_state.agentType) - 1);
    if (obj["effortLevel"].is<const char*>())
        strncpy(g_state.effortLevel, obj["effortLevel"].as<const char*>(), sizeof(g_state.effortLevel) - 1);

    // Current tool
    if (obj["currentTool"].is<const char*>())
        strncpy(g_state.currentTool, obj["currentTool"].as<const char*>(), sizeof(g_state.currentTool) - 1);
    else
        g_state.currentTool[0] = '\0';
    if (obj["toolInput"].is<const char*>())
        copyTextU8(g_state.toolInput, sizeof(g_state.toolInput), obj["toolInput"].as<const char*>());
    else
        g_state.toolInput[0] = '\0';

    // Permission/Options
    if (obj["question"].is<const char*>())
        copyTextU8(g_state.question, sizeof(g_state.question), obj["question"].as<const char*>());
    if (obj["promptType"].is<const char*>())
        strncpy(g_state.promptType, obj["promptType"].as<const char*>(), sizeof(g_state.promptType) - 1);

    // Options array
    if (obj["options"].is<JsonArray>()) {
        JsonArray opts = obj["options"].as<JsonArray>();
        g_state.optionCount = min((int)opts.size(), 8);
        for (uint8_t i = 0; i < g_state.optionCount; i++) {
            JsonObject o = opts[i].as<JsonObject>();
            copyTextU8(g_state.options[i].label, sizeof(g_state.options[i].label), o["label"] | "");
            g_state.options[i].index = o["index"] | i;
            g_state.options[i].recommended = o["recommended"] | false;
            g_state.options[i].selected = o["selected"] | false;

            // Build action string
            if (o["shortcut"].is<const char*>()) {
                strncpy(g_state.options[i].action, o["shortcut"].as<const char*>(),
                        sizeof(g_state.options[i].action) - 1);
            }
        }
    }

    // Gateway
    // gatewayAvailable = OpenClaw process reachable (kept for future topology
    // widgets). gatewayConnected = authenticated — the one that drives
    // crayfish rendering. Older daemons that don't broadcast gatewayConnected
    // will leave it at false, so the crayfish stays dormant until they update.
    g_state.gatewayAvailable = obj["gatewayAvailable"] | false;
    g_state.gatewayConnected = obj["gatewayConnected"] | false;
    g_state.gatewayHasError = obj["gatewayHasError"] | false;

    // Mark that we've received real data from bridge
    g_state.dataReceived = true;

    // Derive creature states
    g_state.updateCreatureStates();

    unlockState();
}

static void handleUsageUpdate(JsonObject& obj) {
    lockState();
    g_state.dataReceived = true;

    // Percent fields: use -1.0f sentinel for "no data" (0 is a valid value).
    // When bridge omits the field (stale TTL expired), clear to sentinel
    // instead of keeping the old sticky value.
    g_state.fiveHourPercent = obj["fiveHourPercent"].is<float>()
        ? obj["fiveHourPercent"].as<float>() : -1.0f;
    g_state.sevenDayPercent = obj["sevenDayPercent"].is<float>()
        ? obj["sevenDayPercent"].as<float>() : -1.0f;

    g_state.inputTokens = obj["inputTokens"] | g_state.inputTokens;
    g_state.outputTokens = obj["outputTokens"] | g_state.outputTokens;
    g_state.toolCalls = obj["toolCalls"] | g_state.toolCalls;
    g_state.sessionDurationSec = obj["sessionDurationSec"] | g_state.sessionDurationSec;
    g_state.estimatedCostUsd = obj["estimatedCostUsd"].is<float>()
        ? obj["estimatedCostUsd"].as<float>() : -1.0f;
    g_state.usageStale = obj["usageStale"] | false;

    // Reset times: pre-formatted "Xh Ym" (relay) or ISO 8601 (bridge WebSocket)
    auto storeResetTime = [](JsonObject& obj, const char* key, char* out, size_t outLen) {
        if (!obj[key].is<const char*>()) { out[0] = '\0'; return; }
        const char* val = obj[key].as<const char*>();

        // Already formatted (no 'T' separator) — store directly
        if (strchr(val, 'T') == nullptr) {
            strncpy(out, val, outLen - 1);
            out[outLen - 1] = '\0';
            return;
        }

        // ISO 8601 — parse and compute relative time (needs NTP)
        struct tm tm = {};
        int tzH = 0, tzM = 0;
        char tzSign = '+';
        if (sscanf(val, "%d-%d-%dT%d:%d:%d",
                   &tm.tm_year, &tm.tm_mon, &tm.tm_mday,
                   &tm.tm_hour, &tm.tm_min, &tm.tm_sec) >= 6) {
            // Parse timezone offset (e.g. "+00:00", "+09:00")
            const char* tz = strrchr(val, '+');
            if (!tz) tz = strrchr(val, '-');
            // Make sure it's not the date separator
            if (tz && tz > val + 10) {
                tzSign = *tz;
                sscanf(tz + 1, "%d:%d", &tzH, &tzM);
            }

            tm.tm_year -= 1900;
            tm.tm_mon -= 1;

            // Convert to UTC epoch using timegm-equivalent
            // (mktime uses local time, but we set TZ to UTC via configTzTime)
            time_t resetEpoch = mktime(&tm);
            // Apply timezone offset to get UTC
            int offsetSec = (tzH * 3600 + tzM * 60) * (tzSign == '+' ? -1 : 1);
            resetEpoch += offsetSec;

            time_t now = time(nullptr);
            // Check if NTP has synced (time > 2025-01-01)
            if (now < 1735689600) {
                // No NTP yet — can't compute relative time
                out[0] = '\0';
                return;
            }

            int diffSec = (int)(resetEpoch - now);
            if (diffSec <= 0) {
                strncpy(out, "now", outLen - 1);
                out[outLen - 1] = '\0';
                return;
            }

            int diffMin = diffSec / 60;
            if (diffMin < 60) {
                snprintf(out, outLen, "%dm", diffMin);
            } else {
                int h = diffMin / 60;
                int m = diffMin % 60;
                if (h < 24) {
                    if (m > 0) snprintf(out, outLen, "%dh %dm", h, m);
                    else snprintf(out, outLen, "%dh", h);
                } else {
                    int d = h / 24;
                    int rh = h % 24;
                    if (rh > 0) snprintf(out, outLen, "%dd %dh", d, rh);
                    else snprintf(out, outLen, "%dd", d);
                }
            }
        } else {
            out[0] = '\0';
        }
    };

    storeResetTime(obj, "fiveHourResetsAt", g_state.fiveHourReset, sizeof(g_state.fiveHourReset));
    storeResetTime(obj, "sevenDayResetsAt", g_state.sevenDayReset, sizeof(g_state.sevenDayReset));

    // An explicit stale signal retires Claude quota even from older daemons
    // that still send cached numbers. All renderers collapse on the sentinel.
    if (g_state.usageStale) {
        g_state.fiveHourPercent = -1.0f;
        g_state.sevenDayPercent = -1.0f;
        g_state.fiveHourReset[0] = '\0';
        g_state.sevenDayReset[0] = '\0';
    }

    // Codex (ChatGPT) rolling-window limits. Nested object mirrors the Claude
    // 5h/7d shape — primary ≈ 5h window, secondary ≈ 7d. Absent (→ sentinel)
    // for non-Codex users. Reuses the storeResetTime lambda on each window.
    g_state.codexPrimaryMinutes = g_state.codexSecondaryMinutes = 0;
    g_state.codexPrimaryPercent = -1.0f;
    g_state.codexSecondaryPercent = -1.0f;
    g_state.codexPrimaryReset[0] = '\0';
    g_state.codexSecondaryReset[0] = '\0';
    g_state.codexLunaPercent = -1;
    g_state.codexLunaReset[0] = '\0';
    g_state.codexCreditBalance = -1;
    if (obj["codexRateLimits"].is<JsonObject>()) {
        JsonObject cx = obj["codexRateLimits"].as<JsonObject>();
        // Purchased credits. Codex reports the balance as a string ("62500");
        // accept a number too. strtod on the JSON-owned buffer — no allocation.
        if (cx["credits"].is<JsonObject>()) {
            JsonObject cr = cx["credits"].as<JsonObject>();
            if (cr["unlimited"].as<bool>()) {
                g_state.codexCreditBalance = INFINITY;
            } else if (cr["hasCredits"].is<bool>() && !cr["hasCredits"].as<bool>()) {
                g_state.codexCreditBalance = 0;
            } else if (cr["balance"].is<const char*>()) {
                const char* text = cr["balance"].as<const char*>();
                char* end = nullptr;
                const double v = text ? strtod(text, &end) : 0;
                if (text && end != text) while (*end == ' ' || *end == '\t') ++end;
                if (text && end != text && *end == '\0' && std::isfinite(v)) g_state.codexCreditBalance = v;
            } else if (cr["balance"].is<double>()) {
                const double v = cr["balance"].as<double>();
                if (std::isfinite(v)) g_state.codexCreditBalance = v;
            }
        }
        JsonObject luna = cx["lunaReserve"];
        if (luna["usedPercent"].is<float>() && !luna["stale"].as<bool>()) {
            g_state.codexLunaPercent = luna["usedPercent"].as<float>();
            storeResetTime(luna, "resetsAt", g_state.codexLunaReset, sizeof(g_state.codexLunaReset));
        }
        if (cx["primary"].is<JsonObject>()) {
            JsonObject p = cx["primary"].as<JsonObject>();
            if (!p["stale"].as<bool>()) {
                if (p["usedPercent"].is<float>()) g_state.codexPrimaryPercent = p["usedPercent"].as<float>();
                storeResetTime(p, "resetsAt", g_state.codexPrimaryReset, sizeof(g_state.codexPrimaryReset));
                g_state.codexPrimaryMinutes = p["windowMinutes"] | 300;
            }
        }
        if (cx["secondary"].is<JsonObject>()) {
            JsonObject s = cx["secondary"].as<JsonObject>();
            if (!s["stale"].as<bool>()) {
                if (s["usedPercent"].is<float>()) g_state.codexSecondaryPercent = s["usedPercent"].as<float>();
                storeResetTime(s, "resetsAt", g_state.codexSecondaryReset, sizeof(g_state.codexSecondaryReset));
                g_state.codexSecondaryMinutes = s["windowMinutes"] | 10080;
            }
        }
    }

    // z.ai GLM Coding Plan limits (#350) — same nested grammar. The secondary
    // window carries `quantity`: "mcp" meters TOOL CALLS and renderers label
    // it "MCP", never a window length; anything else meters token credits.
    g_state.zaiPrimaryMinutes = g_state.zaiSecondaryMinutes = 0;
    g_state.zaiPrimaryPercent = -1.0f;
    g_state.zaiSecondaryPercent = -1.0f;
    g_state.zaiPrimaryReset[0] = '\0';
    g_state.zaiSecondaryReset[0] = '\0';
    g_state.zaiSecondaryIsMcp = false;
    if (obj["zaiRateLimits"].is<JsonObject>()) {
        JsonObject zr = obj["zaiRateLimits"].as<JsonObject>();
        if (zr["primary"].is<JsonObject>()) {
            JsonObject p = zr["primary"].as<JsonObject>();
            if (!p["stale"].as<bool>()) {
                if (p["usedPercent"].is<float>()) g_state.zaiPrimaryPercent = p["usedPercent"].as<float>();
                storeResetTime(p, "resetsAt", g_state.zaiPrimaryReset, sizeof(g_state.zaiPrimaryReset));
                g_state.zaiPrimaryMinutes = p["windowMinutes"] | 0;
            }
        }
        if (zr["secondary"].is<JsonObject>()) {
            JsonObject s = zr["secondary"].as<JsonObject>();
            if (!s["stale"].as<bool>()) {
                if (s["usedPercent"].is<float>()) g_state.zaiSecondaryPercent = s["usedPercent"].as<float>();
                storeResetTime(s, "resetsAt", g_state.zaiSecondaryReset, sizeof(g_state.zaiSecondaryReset));
                g_state.zaiSecondaryMinutes = s["windowMinutes"] | 0;
                if (s["quantity"].is<const char*>() &&
                    strcmp(s["quantity"].as<const char*>(), "mcp") == 0) {
                    g_state.zaiSecondaryIsMcp = true;
                }
            }
        }
    }

    // Antigravity local IDE quota — availableCredits is a raw count (no max),
    // so consumers render it as a text chip rather than a percentage gauge.
    g_state.antigravityCredits = -1.0f;
    g_state.antigravityPlan[0] = '\0';
    if (obj["antigravityStatus"].is<JsonObject>()) {
        JsonObject ag = obj["antigravityStatus"].as<JsonObject>();
        if (ag["availableCredits"].is<float>())
            g_state.antigravityCredits = ag["availableCredits"].as<float>();
        if (ag["planName"].is<const char*>()) {
            strncpy(g_state.antigravityPlan, ag["planName"].as<const char*>(),
                    sizeof(g_state.antigravityPlan) - 1);
            g_state.antigravityPlan[sizeof(g_state.antigravityPlan) - 1] = '\0';
        }
    }

    // Account subscriptions (plan name + preformatted expiry). Only replace
    // when the key is present so a payload without it keeps the last known.
    if (obj["subscriptions"].is<JsonArray>()) {
        JsonArray subs = obj["subscriptions"].as<JsonArray>();
        g_state.subscriptionCount = 0;
        for (JsonObject sub : subs) {
            if (g_state.subscriptionCount >= 4) break;
            auto& slot = g_state.subscriptions[g_state.subscriptionCount];
            strncpy(slot.name, sub["name"] | "", sizeof(slot.name) - 1);
            slot.name[sizeof(slot.name) - 1] = '\0';
            // `until` arrives pre-formatted ("~7/12") over serial but as raw ISO
            // over the WiFi WS path (the daemon broadcasts the unmodified event).
            // Normalize both to the short "~M/D" form so the panels never render
            // a bare ISO timestamp.
            UsageFormat::formatShortExpiry(sub["until"] | "", slot.until, sizeof(slot.until));
            if (slot.name[0]) g_state.subscriptionCount++;
        }
    }

    unlockState();
}

static std::unique_ptr<DotSurfaceState> dotStorage;
static void readDot(JsonVariantConst value) {
    // 1.2 KiB, allocated only on first configuration and reused. Static DRAM is
    // already full on TTGO; stack and per-message allocation are unsuitable.
    const bool configured = value.is<JsonObjectConst>() && value["configured"].is<bool>() && value["configured"].as<bool>();
    if (configured && !g_state.dot) {
        if (!dotStorage) dotStorage = makeUniqueNoThrow<DotSurfaceState>();
        if (!dotStorage) { Serial.println("[Dot] state allocation failed; retaining agent display"); return; }
        g_state.dot = dotStorage.get(); logHeap("dot-state");
    }
    if (!g_state.dot) return;
    if (!configured) { g_state.dot->clear(); return; }
    auto& dot = *g_state.dot;
    const bool hosting = value["hosting"].is<bool>() && value["hosting"].as<bool>();
    const uint8_t code = value["code"].is<uint8_t>() && value["code"].as<uint8_t>() < DotSurfaceRules::phaseCount ? value["code"].as<uint8_t>() : 7;
    const uint32_t budget = value["validForMs"].is<uint32_t>() ? value["validForMs"].as<uint32_t>() : 0;
    const bool known = value["reportedAt"].is<uint64_t>();
    if (!dot.setActivity(hosting, code, known, known ? value["reportedAt"].as<uint64_t>() : 0, budget, millis())) return;
    dot.custom = false; dot.relation[0] = 0;
    const char* rgba = value["appearance"]["rgba"] | "";
    if (value["appearance"]["version"].is<uint8_t>() && value["appearance"]["version"].as<uint8_t>() == DotSurfaceRules::version
        && strlen(rgba) == DotSurfaceRules::glyphBase64) {
        size_t length = 0;
        dot.custom = mbedtls_base64_decode(dot.rgba, sizeof(dot.rgba), &length,
            reinterpret_cast<const unsigned char*>(rgba), strlen(rgba)) == 0 && length == sizeof(dot.rgba);
    }
    auto relation = value["relation"];
    if (!strcmp(relation["evidence"] | "", "dot_report")) {
        const char* kind = relation["kind"] | "";
        const char* stage = relation["stage"] | "";
        const char* target = relation["target"] | "?";
        const bool outbound = !strcmp(relation["direction"] | "", "dot_to_agent");
        snprintf(dot.relation, sizeof(dot.relation), "%s %s %s %s %s (report)", kind, stage,
            outbound ? "Dot >" : "", target, outbound ? "?" : "> Dot ?");
        Utf8::utf8TrimEnd(dot.relation);
    }
}

static void readAssistants(JsonVariantConst value, JsonVariantConst snapshot) {
    // Reuse at most 136 bytes after first opt-in. TTGO has no spare static
    // DRAM and the snapshot must outlive this stack frame.
    static std::unique_ptr<Assistants::Snapshot> storage;
    if (g_state.assistants) g_state.assistants->clear();
    const auto items = value.as<JsonArrayConst>();
    const bool legacy = items.size() && items.size() <= Assistants::Capacity;
    const auto tasks = snapshot["items"].as<JsonArrayConst>();
    const bool current = snapshot["version"].is<int>() && snapshot["version"].as<int>() == 1
        && tasks.size() && tasks.size() <= ExternalTaskArt::Limit;
    if (!legacy && !current) return;
    if (!storage) {
        storage = makeUniqueNoThrow<Assistants::Snapshot>();
        if (!storage) { Serial.println("[Assistants] snapshot unavailable"); return; }
        logHeap("assistant-state");
    }
    storage->clear();
    g_state.assistants = storage.get();
    if (legacy) for (JsonVariantConst item : items) {
        if (!item.is<JsonObjectConst>()) continue;
        const auto id = item["id"].as<JsonString>();
        const auto phase = item["phase"].as<JsonString>();
        if (!id.c_str() || !phase.c_str() || id.size() != strlen(id.c_str()) || phase.size() != strlen(phase.c_str())) continue;
        auto* peer = storage->add(id.c_str(), phase.c_str());
        if (!peer) continue;
        const auto tile = item["tile"].as<JsonString>();
        peer->readTile(tile.c_str(), tile.size(), [](const char* text, size_t len, uint8_t* buffer, size_t cap) {
            size_t decoded = 0;
            return mbedtls_base64_decode(buffer, cap, &decoded,
                reinterpret_cast<const unsigned char*>(text), len) == 0 && decoded == cap;
        });
    }
    if (!current) return;
    Assistants::TaskBatch pending;
    for (JsonVariantConst item : tasks) {
        if (!item.is<JsonObjectConst>() || !item["canFocus"].is<bool>() || !item["revision"].is<uint64_t>()) continue;
        const uint64_t revision = item["revision"].as<uint64_t>();
        const auto id = item["id"].as<JsonString>();
        if (!revision || revision > 9007199254740991ULL || !id.c_str() || id.size() != 16 ||
            strspn(id.c_str(), "0123456789abcdef") != 16) continue;
        const auto provider = item["provider"].as<JsonString>();
        const auto state = item["state"].as<JsonString>();
        if (!provider.c_str() || provider.size() != strlen(provider.c_str()) ||
            !state.c_str() || state.size() != strlen(state.c_str())) continue;
        pending.add(id.c_str(), provider.c_str(), state.c_str(), item["canFocus"].as<bool>());
    }
    pending.apply(*storage);
}

static void handleSessionsList(JsonObject& obj) {
    lockState();
    g_state.dataReceived = true;
    readDot(obj["dot"]);
    readAssistants(obj["assistants"], obj["externalTasks"]);
    g_state.dotPanel = obj["dotPanel"].is<bool>() && obj["dotPanel"].as<bool>();

    JsonArray sessions = obj["sessions"].as<JsonArray>();
    // Cap 10 — keep in sync with sessions[10] (agent_state.h) and
    // SERIAL_SESSIONS_CAP (bridge/src/esp32-serial.ts).
    uint8_t incomingCount = min((int)sessions.size(), 10);
    if (incomingCount == 0) {
        if (g_state.sessionCount > 0) {
            uint32_t nowMs = millis();
            if (!g_state.sessionClearPending) {
                g_state.sessionClearPending = true;
                g_state.sessionClearPendingMs = nowMs;
                unlockState();
                return;
            }
            if ((uint32_t)(nowMs - g_state.sessionClearPendingMs) < SESSION_EMPTY_GRACE_MS) {
                unlockState();
                return;
            }
        }
        g_state.clearSessions();
        unlockState();
        return;
    }

    g_state.sessionClearPending = false;
    g_state.sessionClearPendingMs = 0;
    // Resolve identities before mutating the roster. Only the ten small counts
    // need scratch space: copying IDs cost 340 bytes of scarce TTGO static RAM.
    int16_t retainedBackground[sizeof(g_state.sessions) / sizeof(g_state.sessions[0])];
    for (uint8_t i = 0; i < incomingCount; ++i) {
        JsonObject incoming = sessions[i];
        int count = incoming["backgroundTaskCount"].is<int>()
            ? BackgroundWork::count(incoming["backgroundTaskCount"].as<int>()) : -1;
        const char* id = incoming["id"] | "";
        if (count < 0 && id[0]) for (uint8_t old = 0; old < g_state.sessionCount; ++old) {
            // Wire IDs are stored in the fixed-width firmware identity field.
            if (!strncmp(id, g_state.sessions[old].id, sizeof(g_state.sessions[old].id) - 1)) {
                count = g_state.sessions[old].backgroundTaskCount;
                break;
            }
        }
        retainedBackground[i] = count;
    }
    g_state.sessionCount = incomingCount;
#if defined(BOARD_IPS10)
    g_state.sessionsRotating = obj["rosterRotating"] | false;
    g_state.sessionsTotal = obj["total"].is<int>() ? (uint16_t)constrain(obj["total"].as<int>(), 0, 65535) : 0;
#endif
    g_state.octopusCount = 0;
    g_state.cloudCount = 0;
    g_state.opencodeCount = 0;
    g_state.antigravityCount = 0;
    g_state.kiroCount = 0;
    g_state.hermesCount = 0;
    g_state.crayfishCount = 0;

    for (uint8_t i = 0; i < g_state.sessionCount; i++) {
        JsonObject s = sessions[i].as<JsonObject>();
        strncpy(g_state.sessions[i].id, s["id"] | "", sizeof(g_state.sessions[i].id) - 1);
        copyTextU8(g_state.sessions[i].projectName, sizeof(g_state.sessions[i].projectName),
                   s["projectName"] | "");
        const char* displayName = s["displayName"] | "";
        copyTextU8(g_state.sessions[i].displayName, sizeof(g_state.sessions[i].displayName), displayName);
        strncpy(g_state.sessions[i].modelName, s["modelName"] | "",
                sizeof(g_state.sessions[i].modelName) - 1);
        strncpy(g_state.sessions[i].agentType, s["agentType"] | "",
                sizeof(g_state.sessions[i].agentType) - 1);
        strncpy(g_state.sessions[i].state, s["state"] | "",
                sizeof(g_state.sessions[i].state) - 1);
        g_state.sessions[i].port = s["port"] | 0;
        g_state.sessions[i].alive = s["alive"] | false;

        // Per-session detail for the D1 mosaic (tool/elapsed line + inline
        // Approve/Deny). Absent keys default to "" / 0 so non-enriched daemons
        // and idle sessions render cleanly.
        strncpy(g_state.sessions[i].currentTool, s["currentTool"] | "",
                sizeof(g_state.sessions[i].currentTool) - 1);
        g_state.sessions[i].currentTool[sizeof(g_state.sessions[i].currentTool) - 1] = '\0';
        g_state.sessions[i].elapsedSec = s["elapsedSec"] | 0;
        copyTextU8(g_state.sessions[i].question, sizeof(g_state.sessions[i].question),
                   s["question"] | "");
        strncpy(g_state.sessions[i].promptType, s["promptType"] | "",
                sizeof(g_state.sessions[i].promptType) - 1);
        g_state.sessions[i].promptType[sizeof(g_state.sessions[i].promptType) - 1] = '\0';
        strncpy(g_state.sessions[i].requestId, s["requestId"] | "",
                sizeof(g_state.sessions[i].requestId) - 1);
        g_state.sessions[i].requestId[sizeof(g_state.sessions[i].requestId) - 1] = '\0';
        strncpy(g_state.sessions[i].permissionMode, s["permissionMode"] | "",
                sizeof(g_state.sessions[i].permissionMode) - 1);
        g_state.sessions[i].permissionMode[sizeof(g_state.sessions[i].permissionMode) - 1] = '\0';
        // Per-session options — lets an interactive surface answer with the
        // session-scoped select_option without global focus (knob detail view).
        g_state.sessions[i].optionCount = 0;
        bool optionLabelsFit = true;
        if (s["options"].is<JsonArray>()) {
            JsonArray sopts = s["options"].as<JsonArray>();
            uint8_t n = 0;
            for (JsonObject o : sopts) {
                if (n >= SESSION_OPTIONS_CAP) break;
                optionLabelsFit = optionLabelsFit && o["label"].is<const char*>()
                    && strlen(o["label"] | "") <= DeviceController::optionLabelBytes;
                SessionOption& dst = g_state.sessions[i].options[n];
                copyTextU8(dst.label, sizeof(dst.label), o["label"] | "");
                dst.index = o["index"] | n;
                dst.recommended = o["recommended"] | false;
                n++;
            }
            g_state.sessions[i].optionCount = n;
        }
        {
            auto& row = g_state.sessions[i];
            const char* mode = s["controlMode"] | "";
            const bool observed = !strcmp(mode, "observed");
            const bool managed = !strcmp(mode, "managed") || (!observed && row.port > 0);
            const bool input = DeviceController::input(row.alive, managed, observed, row.agentType);
            const bool answer = DeviceController::answer(row.alive, strstr(row.state, "awaiting_") == row.state,
                s["liveAnswerable"].is<bool>(), s["liveAnswerable"] | false, managed,
                row.optionCount, row.requestId[0] != 0, !strncmp(row.requestId, "ocperm:", 7));
            row.controllable = row.alive && (s["controllerInput"].is<bool>() ? s["controllerInput"].as<bool>() : input);
            row.answerable = row.alive && strstr(row.state, "awaiting_") == row.state
                && (s["controllerAnswerable"].is<bool>() ? s["controllerAnswerable"].as<bool>() : answer)
                && strlen(s["question"] | "") <= DeviceController::questionBytes
                && strlen(s["requestId"] | "") <= DeviceController::requestBytes
                && s["options"].as<JsonArray>().size() <= SESSION_OPTIONS_CAP
                && optionLabelsFit && (row.optionCount > 0 || row.requestId[0]);
        }
#if defined(BOARD_IPS10)
        // sessions_list is a full snapshot: absent/malformed census means
        // unknown, never a retained count from a previous daemon or session.
        {
            const JsonObject children = s["subagents"].as<JsonObject>();
            const bool known = children["active"].is<int>() && children["completed"].is<int>()
                && children["active"].as<int>() >= 0 && children["completed"].as<int>() >= 0;
            g_state.sessions[i].childrenKnown = known;
            g_state.sessions[i].childrenActive = known ? (uint16_t)constrain(children["active"].as<int>(), 0, 65535) : 0;
            g_state.sessions[i].childrenCompleted = known ? (uint16_t)constrain(children["completed"].as<int>(), 0, 65535) : 0;
            const JsonObject coord = s["coordination"].as<JsonObject>();
            const bool coordKnown = coord["backgroundJobs"].is<int>() && coord["spawnedActive"].is<int>()
                && coord["backgroundJobs"].as<int>() >= 0 && coord["spawnedActive"].as<int>() >= 0;
            g_state.sessions[i].coordinationKnown = coordKnown;
            g_state.sessions[i].backgroundJobs = coordKnown ? (uint16_t)constrain(coord["backgroundJobs"].as<int>(), 0, 65535) : 0;
            g_state.sessions[i].spawnedActive = coordKnown ? (uint16_t)constrain(coord["spawnedActive"].as<int>(), 0, 65535) : 0;
        }
#endif
        // Shared per-session activity one-liner (heuristic → Foundation Models
        // summary) — the most meaningful glanceable line for a dashboard row.
        // Full WS rows carry waitingOn; compact serial rows carry the same
        // generated phase ID. Null clears; an unknown phase stays unknown.
        uint8_t ciPhase = CiWaitVisual::NONE;
        if (s.containsKey("ciPhase")) {
            const int rawPhase = s["ciPhase"].is<int>() ? s["ciPhase"].as<int>() : -1;
            ciPhase = rawPhase >= CiWaitVisual::NONE && rawPhase <= CiWaitVisual::FAILED
                ? (uint8_t)rawPhase : CiWaitVisual::UNKNOWN;
        }
        if (s["waitingOn"].is<JsonObject>()) ciPhase = CiWaitVisual::fromJsonWait(s["waitingOn"]);
        else if (s["waitingOn"].isNull() && s.containsKey("waitingOn")) ciPhase = CiWaitVisual::NONE;
        g_state.sessions[i].ciPhase = ciPhase;
        const int background = retainedBackground[i];
        g_state.sessions[i].backgroundTaskCount = background;
        copyTextU8(g_state.sessions[i].activity, sizeof(g_state.sessions[i].activity),
                   s["activity"] | "");
        if (background >= 0 && ciPhase == CiWaitVisual::NONE && strcmp(g_state.sessions[i].state, "error") && !strstr(g_state.sessions[i].state, "awaiting")) {
            char bg[20]; BackgroundWork::label(background,bg,sizeof(bg));
            char activity[80];
            snprintf(activity,sizeof(activity),"%s%s%.55s",bg,g_state.sessions[i].activity[0] ? " / " : "",g_state.sessions[i].activity);
            copyTextU8(g_state.sessions[i].activity,sizeof(g_state.sessions[i].activity),activity);
        }
        // Daemon-computed latest milestone (TIMELINE parity for cards).
        copyTextU8(g_state.sessions[i].lastEventText, sizeof(g_state.sessions[i].lastEventText),
                   s["lastEventText"] | "");
        copyTextU8(g_state.sessions[i].lastEventTask, sizeof(g_state.sessions[i].lastEventTask),
                   s["lastEventTask"] | "");
        strncpy(g_state.sessions[i].lastEventHm, s["lastEventHm"] | "",
                sizeof(g_state.sessions[i].lastEventHm) - 1);
        g_state.sessions[i].lastEventHm[sizeof(g_state.sessions[i].lastEventHm) - 1] = '\0';

        if (g_state.sessions[i].alive) {
            if (strcmp(g_state.sessions[i].agentType, "openclaw") == 0) {
                g_state.crayfishCount++;
                // Derive crayfish state from sibling
                if (strcmp(g_state.sessions[i].state, "processing") == 0)
                    g_state.crayfishState = CrayfishState::ROUTING;
                else if (g_state.sessions[i].state[0] != '\0')
                    g_state.crayfishState = CrayfishState::SITTING;
            } else if (isCodexAgent(g_state.sessions[i].agentType)) {
                g_state.cloudCount++;
            } else if (strcmp(g_state.sessions[i].agentType, "opencode") == 0) {
                g_state.opencodeCount++;
            } else if (strcmp(g_state.sessions[i].agentType, "antigravity") == 0) {
                g_state.antigravityCount++;
            } else if (strncmp(g_state.sessions[i].agentType, "kiro", 4) == 0) {
                // kiro-cli and kiro-ide share one creature: they are the same
                // agent seen through two front ends.
                g_state.kiroCount++;
            } else if (strcmp(g_state.sessions[i].agentType, "hermes") == 0) {
                g_state.hermesCount++;
            } else if (strcmp(g_state.sessions[i].agentType, "claude-code") == 0) {
                g_state.octopusCount++;
            }
        }
    }

    // Populate sessionNames for octopus name tags (with dedup numbering)
    // First pass: collect raw names
    char rawNames[MAX_OCTOPUS][24];
    uint8_t nameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && nameIdx < MAX_OCTOPUS; i++) {
        if (g_state.sessions[i].alive &&
            strcmp(g_state.sessions[i].agentType, "claude-code") == 0) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(rawNames[nameIdx], name, sizeof(rawNames[nameIdx]) - 1);
                rawNames[nameIdx][sizeof(rawNames[nameIdx]) - 1] = '\0';
            } else {
                snprintf(rawNames[nameIdx], sizeof(rawNames[nameIdx]), "Session %d", nameIdx + 1);
            }
            nameIdx++;
        }
    }
    // Second pass: detect duplicates and add #1, #2 suffixes
    for (uint8_t i = 0; i < nameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < nameIdx; j++) {
            if (j != i && strcmp(rawNames[i], rawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(rawNames[i], rawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.sessionNames[i], sizeof(g_state.sessionNames[i]),
                     "%s #%d", rawNames[i], occurrence);
        } else {
            strncpy(g_state.sessionNames[i], rawNames[i],
                    sizeof(g_state.sessionNames[i]) - 1);
            g_state.sessionNames[i][sizeof(g_state.sessionNames[i]) - 1] = '\0';
        }
    }

    // Populate cloudNames for cloud creature name tags (same dedup logic)
    if (MAX_CLOUD > 0) {
    char cloudRawNames[MAX_CLOUD > 0 ? MAX_CLOUD : 1][24];
    uint8_t cloudNameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && cloudNameIdx < MAX_CLOUD; i++) {
        if (g_state.sessions[i].alive &&
            isCodexAgent(g_state.sessions[i].agentType)) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(cloudRawNames[cloudNameIdx], name, sizeof(cloudRawNames[cloudNameIdx]) - 1);
                cloudRawNames[cloudNameIdx][sizeof(cloudRawNames[cloudNameIdx]) - 1] = '\0';
            } else {
                snprintf(cloudRawNames[cloudNameIdx], sizeof(cloudRawNames[cloudNameIdx]), "Codex %d", cloudNameIdx + 1);
            }
            cloudNameIdx++;
        }
    }
    for (uint8_t i = 0; i < cloudNameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < cloudNameIdx; j++) {
            if (j != i && strcmp(cloudRawNames[i], cloudRawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(cloudRawNames[i], cloudRawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.cloudNames[i], sizeof(g_state.cloudNames[i]),
                     "%s #%d", cloudRawNames[i], occurrence);
        } else {
            strncpy(g_state.cloudNames[i], cloudRawNames[i],
                    sizeof(g_state.cloudNames[i]) - 1);
            g_state.cloudNames[i][sizeof(g_state.cloudNames[i]) - 1] = '\0';
        }
    }
    }  // MAX_CLOUD > 0

    // Populate opencodeNames for opencode creature name tags (same dedup logic)
    if (MAX_OPENCODE > 0) {
    char opencodeRawNames[MAX_OPENCODE > 0 ? MAX_OPENCODE : 1][24];
    uint8_t opencodeNameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && opencodeNameIdx < MAX_OPENCODE; i++) {
        if (g_state.sessions[i].alive &&
            strcmp(g_state.sessions[i].agentType, "opencode") == 0) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(opencodeRawNames[opencodeNameIdx], name, sizeof(opencodeRawNames[opencodeNameIdx]) - 1);
                opencodeRawNames[opencodeNameIdx][sizeof(opencodeRawNames[opencodeNameIdx]) - 1] = '\0';
            } else {
                snprintf(opencodeRawNames[opencodeNameIdx], sizeof(opencodeRawNames[opencodeNameIdx]), "OpenCode %d", opencodeNameIdx + 1);
            }
            opencodeNameIdx++;
        }
    }
    for (uint8_t i = 0; i < opencodeNameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < opencodeNameIdx; j++) {
            if (j != i && strcmp(opencodeRawNames[i], opencodeRawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(opencodeRawNames[i], opencodeRawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.opencodeNames[i], sizeof(g_state.opencodeNames[i]),
                     "%s #%d", opencodeRawNames[i], occurrence);
        } else {
            strncpy(g_state.opencodeNames[i], opencodeRawNames[i],
                    sizeof(g_state.opencodeNames[i]) - 1);
            g_state.opencodeNames[i][sizeof(g_state.opencodeNames[i]) - 1] = '\0';
        }
    }
    }  // MAX_OPENCODE > 0

    // Populate antigravityNames for antigravity creature name tags (same dedup logic)
    if (MAX_ANTIGRAVITY > 0) {
    char antigravityRawNames[MAX_ANTIGRAVITY > 0 ? MAX_ANTIGRAVITY : 1][24];
    uint8_t antigravityNameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && antigravityNameIdx < MAX_ANTIGRAVITY; i++) {
        if (g_state.sessions[i].alive &&
            strcmp(g_state.sessions[i].agentType, "antigravity") == 0) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(antigravityRawNames[antigravityNameIdx], name, sizeof(antigravityRawNames[antigravityNameIdx]) - 1);
                antigravityRawNames[antigravityNameIdx][sizeof(antigravityRawNames[antigravityNameIdx]) - 1] = '\0';
            } else {
                snprintf(antigravityRawNames[antigravityNameIdx], sizeof(antigravityRawNames[antigravityNameIdx]), "Antigravity %d", antigravityNameIdx + 1);
            }
            antigravityNameIdx++;
        }
    }
    for (uint8_t i = 0; i < antigravityNameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < antigravityNameIdx; j++) {
            if (j != i && strcmp(antigravityRawNames[i], antigravityRawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(antigravityRawNames[i], antigravityRawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.antigravityNames[i], sizeof(g_state.antigravityNames[i]),
                     "%s #%d", antigravityRawNames[i], occurrence);
        } else {
            strncpy(g_state.antigravityNames[i], antigravityRawNames[i],
                    sizeof(g_state.antigravityNames[i]) - 1);
            g_state.antigravityNames[i][sizeof(g_state.antigravityNames[i]) - 1] = '\0';
        }
    }
    }  // MAX_ANTIGRAVITY > 0

    // Populate kiroNames for kiro creature name tags (same dedup logic)
    if (MAX_KIRO > 0) {
    char kiroRawNames[MAX_KIRO > 0 ? MAX_KIRO : 1][24];
    uint8_t kiroNameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && kiroNameIdx < MAX_KIRO; i++) {
        if (g_state.sessions[i].alive &&
            strncmp(g_state.sessions[i].agentType, "kiro", 4) == 0) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(kiroRawNames[kiroNameIdx], name, sizeof(kiroRawNames[kiroNameIdx]) - 1);
                kiroRawNames[kiroNameIdx][sizeof(kiroRawNames[kiroNameIdx]) - 1] = '\0';
            } else {
                snprintf(kiroRawNames[kiroNameIdx], sizeof(kiroRawNames[kiroNameIdx]), "Kiro %d", kiroNameIdx + 1);
            }
            kiroNameIdx++;
        }
    }
    for (uint8_t i = 0; i < kiroNameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < kiroNameIdx; j++) {
            if (j != i && strcmp(kiroRawNames[i], kiroRawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(kiroRawNames[i], kiroRawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.kiroNames[i], sizeof(g_state.kiroNames[i]),
                     "%s #%d", kiroRawNames[i], occurrence);
        } else {
            strncpy(g_state.kiroNames[i], kiroRawNames[i],
                    sizeof(g_state.kiroNames[i]) - 1);
            g_state.kiroNames[i][sizeof(g_state.kiroNames[i]) - 1] = '\0';
        }
    }
    }  // MAX_KIRO > 0

#if !defined(BOARD_TTGO)  // no hermesNames on TTGO (see agent_state.h)
    // Populate hermesNames for hermes creature name tags (same dedup logic)
    if (MAX_HERMES > 0) {
    char hermesRawNames[MAX_HERMES > 0 ? MAX_HERMES : 1][24];
    uint8_t hermesNameIdx = 0;
    for (uint8_t i = 0; i < g_state.sessionCount && hermesNameIdx < MAX_HERMES; i++) {
        if (g_state.sessions[i].alive &&
            strcmp(g_state.sessions[i].agentType, "hermes") == 0) {
            const char* name = sessionDisplayName(g_state.sessions[i]);
            if (name[0]) {
                strncpy(hermesRawNames[hermesNameIdx], name, sizeof(hermesRawNames[hermesNameIdx]) - 1);
                hermesRawNames[hermesNameIdx][sizeof(hermesRawNames[hermesNameIdx]) - 1] = '\0';
            } else {
                snprintf(hermesRawNames[hermesNameIdx], sizeof(hermesRawNames[hermesNameIdx]), "Hermes %d", hermesNameIdx + 1);
            }
            hermesNameIdx++;
        }
    }
    for (uint8_t i = 0; i < hermesNameIdx; i++) {
        bool hasDup = false;
        for (uint8_t j = 0; j < hermesNameIdx; j++) {
            if (j != i && strcmp(hermesRawNames[i], hermesRawNames[j]) == 0) {
                hasDup = true;
                break;
            }
        }
        if (hasDup) {
            uint8_t occurrence = 1;
            for (uint8_t j = 0; j < i; j++) {
                if (strcmp(hermesRawNames[i], hermesRawNames[j]) == 0) occurrence++;
            }
            snprintf(g_state.hermesNames[i], sizeof(g_state.hermesNames[i]),
                     "%s #%d", hermesRawNames[i], occurrence);
        } else {
            strncpy(g_state.hermesNames[i], hermesRawNames[i],
                    sizeof(g_state.hermesNames[i]) - 1);
            g_state.hermesNames[i][sizeof(g_state.hermesNames[i]) - 1] = '\0';
        }
    }
    }  // MAX_HERMES > 0
#endif

    // No OpenClaw sessions: gate crayfish on authentication, not reachability.
    if (g_state.crayfishCount == 0) {
        if (g_state.gatewayHasError) {
            g_state.crayfishState = CrayfishState::SICK;
        } else if (g_state.gatewayConnected) {
            g_state.crayfishState = CrayfishState::SITTING;
        } else {
            g_state.crayfishState = CrayfishState::DORMANT;
        }
    }

    unlockState();
}

static void handleTimelineEvent(JsonObject& obj) {
    TimelineEntry entry;
    memset(&entry, 0, sizeof(entry));

    JsonObject e = obj["entry"].as<JsonObject>();
    uint64_t tsMs = e["ts"] | 0ULL;
    // Convert to seconds since midnight (compact for display)
    entry.ts = (uint32_t)((tsMs / 1000) % 86400);
    strncpy(entry.hm, e["localHm"] | "", sizeof(entry.hm) - 1);

    strncpy(entry.type, e["type"] | "", sizeof(entry.type) - 1);
    copyTextU8(entry.raw, sizeof(entry.raw), e["raw"] | "");
    if (e["detail"].is<const char*>())
        copyTextU8(entry.detail, sizeof(entry.detail), e["detail"].as<const char*>());
    if (e["status"].is<const char*>())
        strncpy(entry.status, e["status"].as<const char*>(), sizeof(entry.status) - 1);
    strncpy(entry.sessionId, e["sessionId"] | "", sizeof(entry.sessionId) - 1);
    strncpy(entry.agentType, e["agentType"] | "", sizeof(entry.agentType) - 1);
    copyTextU8(entry.projectName, sizeof(entry.projectName), e["projectName"] | "");
    strncpy(entry.taskId, e["taskId"] | "", sizeof(entry.taskId) - 1);

    lockState();
    // Upsert: check if existing entry matches (same ts + type)
    bool upsert = obj["upsert"] | false;
    if (upsert) {
        for (uint8_t i = 0; i < g_state.timelineCount; i++) {
            uint8_t idx = (g_state.timelineHead + i) % TIMELINE_MAX_ENTRIES;
            if (g_state.timeline[idx].ts == entry.ts &&
                strcmp(g_state.timeline[idx].type, entry.type) == 0) {
                g_state.timeline[idx] = entry;
                unlockState();
                return;
            }
        }
    }
    g_state.addTimelineEntry(entry);
    unlockState();
}

static void handleTimelineHistory(JsonObject& obj) {
    JsonArray entries = obj["entries"].as<JsonArray>();

#if defined(BOARD_T_EMBED)
    // Session-scoped reply (query_session_timeline) → knob History scrub
    // buffer, NOT the global ring — the reply is a backfill for one session
    // and must not clobber the live feed.
    {
        const char* sid = obj["sessionId"] | "";
        if (sid[0]) {
            size_t total = entries.size();
            size_t start = total > KNOB_SCRUB_CAP ? total - KNOB_SCRUB_CAP : 0;
            lockState();
            if (strcmp(g_state.scrubSessionId, sid) == 0) {
                g_state.scrubCount = 0;
                size_t i = 0;
                for (JsonObject e : entries) {
                    if (i++ < start) continue;
                    if (g_state.scrubCount >= KNOB_SCRUB_CAP) break;
                    ScrubEntry& se = g_state.scrub[g_state.scrubCount++];
                    memset(&se, 0, sizeof(se));
                    strncpy(se.hm, e["localHm"] | "", sizeof(se.hm) - 1);
                    strncpy(se.type, e["type"] | "", sizeof(se.type) - 1);
                    copyTextU8(se.text, sizeof(se.text), e["raw"] | "");
                }
            }
            unlockState();
            return;
        }
    }
#endif

    lockState();
    // Reset timeline and load history
    g_state.timelineHead = 0;
    g_state.timelineCount = 0;

    for (JsonObject e : entries) {
        TimelineEntry entry;
        memset(&entry, 0, sizeof(entry));

        uint64_t tsMs = e["ts"] | 0ULL;
        entry.ts = (uint32_t)((tsMs / 1000) % 86400);
        strncpy(entry.hm, e["localHm"] | "", sizeof(entry.hm) - 1);
        strncpy(entry.type, e["type"] | "", sizeof(entry.type) - 1);
        copyTextU8(entry.raw, sizeof(entry.raw), e["raw"] | "");
        if (e["detail"].is<const char*>())
            copyTextU8(entry.detail, sizeof(entry.detail), e["detail"].as<const char*>());
        if (e["status"].is<const char*>())
            strncpy(entry.status, e["status"].as<const char*>(), sizeof(entry.status) - 1);
        strncpy(entry.sessionId, e["sessionId"] | "", sizeof(entry.sessionId) - 1);
        strncpy(entry.agentType, e["agentType"] | "", sizeof(entry.agentType) - 1);
        copyTextU8(entry.projectName, sizeof(entry.projectName), e["projectName"] | "");
        strncpy(entry.taskId, e["taskId"] | "", sizeof(entry.taskId) - 1);

        g_state.addTimelineEntry(entry);
    }
    unlockState();
}

static void handleWifiProvision(JsonObject& obj) {
    const char* ssid = obj["ssid"] | "";
    const char* password = obj["password"] | "";
    const char* bridgeIp = obj["bridgeIp"] | "";
    uint16_t bridgePort = obj["bridgePort"] | BRIDGE_DEFAULT_PORT;
    const char* authToken = obj["authToken"] | "";
    // Which credentials these are, recorded beside them for device_info. A
    // provision without one (an older daemon) clears the record.
    const char* credId = obj["credId"] | "";

    if (ssid[0] == '\0' || password[0] == '\0') {
        Serial.println("[Provision] Missing SSID or password");
        Serial.println("{\"type\":\"wifi_provision_ack\",\"success\":false,\"joined\":false,\"error\":\"missing credentials\"}");
        return;
    }

    Serial.printf("[Provision] Received WiFi credentials: SSID=%s\n", ssid);

    // Store bridge endpoint for direct WebSocket connection after WiFi connects.
    // Serial provisioning is the authoritative credential channel, so a token it
    // carries replaces whatever we hold (that is how `agentdeck token rotate`
    // reaches a board). An ABSENT one still means "no information" — same rule
    // discovery follows — so it must not blank a working credential.
    lockState();
    strncpy(g_state.bridgeIp, bridgeIp, sizeof(g_state.bridgeIp) - 1);
    g_state.bridgePort = bridgePort;
    if (authToken[0] != '\0') {
        strncpy(g_state.authToken, authToken, sizeof(g_state.authToken) - 1);
        g_state.authToken[sizeof(g_state.authToken) - 1] = '\0';
    }
    unlockState();
    // Persist the endpoint and credential together on every board before dialing.
    char persistedToken[sizeof(g_state.authToken)] = {};
    lockState(); snprintf(persistedToken,sizeof(persistedToken),"%s",g_state.authToken); unlockState();
    if (!Net::wifiSaveProvisionedBridge(bridgeIp,bridgePort,persistedToken)) {
        Net::wsRequirePairing();
        Serial.println("{\"type\":\"wifi_provision_ack\",\"success\":false,\"joined\":false,\"error\":\"pairing not saved\"}");
        return;
    }
    Net::wsAuthenticationProvisioned();

    bool ok = false;
    // Whether this provision joined the network, as opposed to saving the
    // credentials for when USB goes away: the ack says which, so a daemon
    // never reports a board as connected that only stored them.
    bool joined = false;
    const char* failure = "connection failed";
#if defined(BOARD_T_DISPLAY_PRO) || defined(AGENTDECK_DEFER_BOOT_WIFI_JOIN) || \
    (defined(BOARD_IPS10) && !defined(BOARD_HAS_VOICE_CAPTURE))
    if (Net::serialConnected()) {
        // USB serial is the primary transport on these boards. Persist the
        // credentials/endpoint but do not join now: on the IPS10 that avoids
        // waking the hosted C6 radio; on the T-Display-S3-Pro a join while on
        // the desk cable browned out the 3.3 V rail (E BOD loop, 2026-07-27);
        // on the e-ink panels a join here was the radio that never parked
        // again (net/radio_park_policy.h).
        // WiFi comes up from the serial-death path when USB actually goes away.
        ok = Net::wifiSaveProvisionedCredentials(ssid, password, credId);
        if (!ok) failure = "credentials not saved";
    } else
#endif
    {
        bool refused = false;
        ok = Net::wifiConnectWith(ssid, password, credId, &refused);
        joined = ok;
        if (refused) failure = "credentials not saved";
    }
    if (ok) {
        // A voice-capable IPS10 is deliberately dual-home: its 115200-baud
        // CH340 cannot carry real-time PCM, so state stays serial-primary while
        // voice rides WS. Every other board preserves the single-path rule.
#if defined(BOARD_IPS10) && defined(BOARD_HAS_VOICE_CAPTURE)
        constexpr bool allowWifiAlongsideSerial = true;
#else
        constexpr bool allowWifiAlongsideSerial = false;
#endif
        if (!Net::wifiRadioParked() &&
            (!Net::serialConnected() || allowWifiAlongsideSerial) &&
            bridgeIp[0] != '\0' && bridgePort != 0 && !Net::wsConnected()) {
            Net::wsConnect(bridgeIp, bridgePort, persistedToken);
        }
    }

    // Build ack response with ArduinoJson for safe serialization
    JsonDocument resp;
    resp["type"] = "wifi_provision_ack";
    resp["success"] = ok;
    resp["joined"] = joined;
    // Which provision this answers: a daemon that wrote another since can tell
    // this answer is not the later one's result. Echoed only in the id's own
    // shape, so a malformed field cannot crowd the 256-byte line.
    if (strlen(credId) == WifiCredId::HEX_LENGTH) resp["credId"] = credId;
    if (joined) {
        // Only from this join: the address buffer outlives the connection it
        // was set by, so a save-only ack would carry an earlier join's.
        resp["ip"] = Net::wifiLocalIP();
    } else if (!ok) {
        resp["error"] = failure;
    }
    char buf[256];
    serializeJson(resp, buf, sizeof(buf));
    Net::serialWriteJsonLine(buf);
}

/**
 * Re-arm the pairing token without touching WiFi.
 *
 * `wifi_provision` is the first-setup message: it demands SSID + password and,
 * on most boards, joins the AP. That makes it the wrong tool for the common
 * case of a board that is already online but holding a credential the daemon no
 * longer accepts — re-injecting credentials there fights the firmware's own
 * radio policy (parking, deferred join, brownout deferral). This message
 * carries the credential alone.
 *
 * It does not CONNECT anything — `networkTask` owns that, under policy guards
 * (radio parking, serial primacy, brownout deferral) that must not be duplicated
 * here. But it must DISCONNECT a socket carrying the superseded token, and that
 * distinction is what this handler originally got wrong.
 *
 * The token rides the WebSocket URL, so it is fixed at `wsConnect` time. The
 * WebSockets library then auto-reconnects on its own using the path string built
 * back then, which keeps `connected || connecting` true — and `wsConnect`
 * early-returns on exactly that. So `networkTask` never rebuilt anything: it saw
 * a live socket and left it alone, forever, dialing the old credential. Measured
 * on two boards (2026-08-09): both accepted `auth_provision` over WiFi, saved it
 * to NVS, and went on being closed 4001 for as long as anyone watched, because
 * nothing ever asked for a new URL. Dropping the stale socket lets the
 * supervisor's next tick rebuild it with the credential we just stored.
 */
static void handleAuthProvision(JsonObject& obj) {
    const char* authToken = obj["authToken"] | "";
    const char* bridgeIp = obj["bridgeIp"] | "";
    uint16_t bridgePort = obj["bridgePort"] | 0;

    JsonDocument resp;
    resp["type"] = "auth_provision_ack";

    if (authToken[0] == '\0') {
        // An absent token means "no information", never "clear it".
        resp["success"] = false;
        resp["error"] = "missing token";
    } else {
        lockState();
        const bool changed = strncmp(g_state.authToken, authToken, sizeof(g_state.authToken) - 1) != 0;
        strncpy(g_state.authToken, authToken, sizeof(g_state.authToken) - 1);
        g_state.authToken[sizeof(g_state.authToken) - 1] = '\0';
        if (bridgeIp[0] != '\0') {
            strncpy(g_state.bridgeIp, bridgeIp, sizeof(g_state.bridgeIp) - 1);
            g_state.bridgeIp[sizeof(g_state.bridgeIp) - 1] = '\0';
        }
        if (bridgePort != 0) g_state.bridgePort = bridgePort;
        unlockState();

        char endpoint[sizeof(g_state.bridgeIp)]={}; uint16_t endpointPort;
        lockState(); snprintf(endpoint,sizeof(endpoint),"%s",g_state.bridgeIp); endpointPort=g_state.bridgePort; unlockState();
        const bool saved=Net::wifiSaveProvisionedBridge(endpoint,endpointPort,authToken);
        if (saved) Net::wsAuthenticationProvisioned(); else Net::wsRequirePairing();
        if (changed && saved) Serial.println("[Provision] Pairing token re-armed");
        resp["success"] = saved;
        if (!saved) resp["error"] = "pairing not saved";
        resp["changed"] = changed;

        // Drop a socket that is still presenting the superseded token, so the
        // supervisor rebuilds the URL with the new one. Only on a real change:
        // the daemon re-arms idempotently on every device_info, and tearing down
        // a healthy socket each time would be a self-inflicted flap.
        //
        // Ack first, below — this disconnect can take the very socket the ack
        // would leave on, so it happens after the reply is on the wire.
        if (changed) {
            char ackBuf[128];
            serializeJson(resp, ackBuf, sizeof(ackBuf));
            Net::serialWriteJsonLine(ackBuf);
            if (Net::wsConnected()) Net::wsSend(ackBuf);
            if (Net::wsConnected() || Net::wsConnecting()) {
                Serial.println("[Provision] Dropping WS so it redials with the new token");
                Net::wsDisconnect();
            }
            return;
        }
    }

    char buf[128];
    serializeJson(resp, buf, sizeof(buf));
    Net::serialWriteJsonLine(buf);
    // Also answer on the WebSocket: this message now arrives over WiFi too (a
    // cable-free re-arm), and a serial-only ack left the daemon unable to tell
    // "understood" from "ignored" — which is the one thing the ack is for.
    if (Net::wsConnected()) Net::wsSend(buf);
}

static void sendOtaAck(const char* otaId, const char* stage, uint32_t seq, uint32_t offset, uint32_t written) {
    JsonDocument resp;
    resp["type"] = "esp32_ota_ack";
    resp["otaId"] = otaId;
    resp["stage"] = stage;
    if (seq != UINT32_MAX) resp["seq"] = seq;
    resp["offset"] = offset;
    resp["written"] = written;

    char buf[192];
    serializeJson(resp, buf, sizeof(buf));
    Net::sendOtaReply(buf);
}

static void sendOtaError(const char* otaId, const char* stage, const char* error) {
    JsonDocument resp;
    resp["type"] = "esp32_ota_error";
    if (otaId && otaId[0]) resp["otaId"] = otaId;
    resp["stage"] = stage;
    resp["error"] = error;

    char buf[192];
    serializeJson(resp, buf, sizeof(buf));
    Net::sendOtaReply(buf);
}

static void resetOtaRx() {
    otaRx.active = false;
    otaRx.otaId[0] = '\0';
    otaRx.expectedSize = 0;
    otaRx.written = 0;
    otaRx.nextSeq = 0;
}

static void handleOtaBegin(JsonObject& obj) {
    const char* otaId = obj["otaId"] | "";
    const char* md5 = obj["md5"] | "";
    uint32_t size = obj["size"] | 0U;
    if (!otaId[0] || size == 0) {
        sendOtaError(otaId, "begin", "missing_parameters");
        return;
    }

    OtaCapability::Info cap = OtaCapability::get();
    if (!cap.supported) {
        sendOtaError(otaId, "begin", cap.reason);
        return;
    }
    if (cap.slotSize > 0 && size > cap.slotSize) {
        sendOtaError(otaId, "begin", "image_too_large");
        return;
    }
    if (otaRx.active) {
        Update.abort();
        resetOtaRx();
    }

    if (strlen(md5) == 32) {
        Update.setMD5(md5);
    }
    if (!Update.begin(size, U_FLASH)) {
        sendOtaError(otaId, "begin", "update_begin_failed");
        resetOtaRx();
        return;
    }

    otaRx.active = true;
    strncpy(otaRx.otaId, otaId, sizeof(otaRx.otaId) - 1);
    otaRx.otaId[sizeof(otaRx.otaId) - 1] = '\0';
    otaRx.expectedSize = size;
    otaRx.written = 0;
    otaRx.nextSeq = 0;
    sendOtaAck(otaRx.otaId, "begin", UINT32_MAX, 0, 0);
}

static void handleOtaChunk(JsonObject& obj) {
    const char* otaId = obj["otaId"] | "";
    uint32_t seq = obj["seq"] | UINT32_MAX;
    uint32_t offset = obj["offset"] | 0U;
    const char* data = obj["data"] | "";
    if (!otaRx.active || strcmp(otaRx.otaId, otaId) != 0) {
        sendOtaError(otaId, "chunk", "no_active_update");
        return;
    }
    if (seq + 1 == otaRx.nextSeq && offset < otaRx.written) {
        // Host may resend the last chunk after a WiFi reconnect if the ack was
        // lost after flash write completed. Treat that as idempotent.
        sendOtaAck(otaId, "chunk", seq, offset, otaRx.written);
        return;
    }
    if (seq != otaRx.nextSeq || offset != otaRx.written) {
        sendOtaError(otaId, "chunk", "unexpected_offset");
        return;
    }
    if (!data[0]) {
        sendOtaError(otaId, "chunk", "missing_data");
        return;
    }

    size_t decodedLen = 0;
    int rc = mbedtls_base64_decode(
        otaChunkBuf,
        sizeof(otaChunkBuf),
        &decodedLen,
        reinterpret_cast<const unsigned char*>(data),
        strlen(data)
    );
    if (rc != 0 || decodedLen == 0) {
        sendOtaError(otaId, "chunk", "base64_decode_failed");
        return;
    }
    if (otaRx.written + decodedLen > otaRx.expectedSize) {
        sendOtaError(otaId, "chunk", "image_overflow");
        return;
    }

    size_t wrote = Update.write(otaChunkBuf, decodedLen);
    if (wrote != decodedLen) {
        sendOtaError(otaId, "chunk", "update_write_failed");
        return;
    }

    otaRx.written += decodedLen;
    otaRx.nextSeq++;
    sendOtaAck(otaId, "chunk", seq, offset, otaRx.written);
}

static void handleOtaEnd(JsonObject& obj) {
    const char* otaId = obj["otaId"] | "";
    if (!otaRx.active || strcmp(otaRx.otaId, otaId) != 0) {
        sendOtaError(otaId, "end", "no_active_update");
        return;
    }
    if (otaRx.written != otaRx.expectedSize) {
        sendOtaError(otaId, "end", "size_mismatch");
        Update.abort();
        resetOtaRx();
        return;
    }
    if (!Update.end(true)) {
        sendOtaError(otaId, "end", "update_end_failed");
        resetOtaRx();
        return;
    }

    sendOtaAck(otaId, "end", UINT32_MAX, otaRx.written, otaRx.written);
    resetOtaRx();
    InternalReserve::logState("ota-end");
    delay(250);
    ESP.restart();
}

static void handleOtaAbort(JsonObject& obj) {
    const char* otaId = obj["otaId"] | "";
    if (otaRx.active && (!otaId[0] || strcmp(otaRx.otaId, otaId) == 0)) {
        Update.abort();
        resetOtaRx();
    }
    sendOtaAck(otaId, "abort", UINT32_MAX, 0, 0);
}

static constexpr const char* kHeapCensusKeys[] = {
    "heapIntTotalKb", "heapIntFreeKb", "heapIntMinKb", "heapDmaFreeKb", "heapDmaMinKb",
    "heapDmaLargestKb", "heapPsramTotalKb", "heapPsramFreeKb",
    "allocFailInternal", "allocFailDma", "allocFailPsram", "allocFailPlain"};

// serializeJson() truncates silently, and a truncated device_info is not JSON
// at all: the daemon drops the line and the board stays unidentified. The
// T-Display-S3-Pro's frame already came to 832-878 of the 896 bytes below
// (rebuilt from its live field values, 2026-10-18), so a frame that outgrows
// the caller's buffer is serialized into a heap buffer of its measured size.
static void sendDeviceInfoFrame(JsonDocument& doc, char* buf, size_t cap,
                                bool toSerial, bool toWs) {
    size_t need = measureJson(doc) + 1;
    std::unique_ptr<char[]> grown;
    if (need > cap) {
        // Held for this one send; on the PSRAM boards malloc retries in PSRAM.
        grown = makeUniqueNoThrow<char[]>(need);
        if (grown) {
            buf = grown.get();
            cap = need;
        } else {
            // The heap census is what pushes a board without PSRAM past the
            // caller's buffer. Identity matters more than diagnostics.
            for (const char* key : kHeapCensusKeys) doc.remove(key);
            need = measureJson(doc) + 1;
            if (need > cap) {
                Serial.printf("[Protocol] device_info needs %u bytes: not sent\n", (unsigned)need);
                return;
            }
        }
    }
    serializeJson(doc, buf, cap);
    if (toSerial) {
#if ARDUINO_USB_CDC_ON_BOOT
        Net::serialWriteJsonLine(buf, Net::SerialLine::DeviceInfo);
#elif defined(BOARD_LED8X32)
        Net::Tc001Uart::sendDeviceInfo(buf);
#else
        Net::writeUartJsonLine(Serial, buf);
#endif
    }
    if (toWs) Net::wsSend(buf);
}

static void sendDeviceInfo(bool includeWs) {
    JsonDocument resp;
    resp["type"] = "device_info";

    // One definition, in board_config.h — the WebSocket URL now carries the same
    // string (so a REFUSED board can still identify itself), and two #ifdef
    // ladders for one wire name is how they would come to disagree.
    resp["board"] = agentdeckBoardName();

    resp["version"] = FIRMWARE_VERSION;
    resp["buildHash"] = GIT_SHA;
#if defined(BOARD_IPS10)
    resp["wakeReady"] = WakeWord::ready();
    resp["wakeEnabled"] = WakeWord::enabled();
    resp["wakeDetections"] = WakeWord::detections();
    resp["wakeInferences"] = WakeWord::inferences();
    resp["wakeMaxUs"] = WakeWord::maxInferenceUs();
    resp["wakeScore"] = WakeWord::score();
    resp["voiceState"] = Audio::voiceState();
    resp["voiceRequestId"] = Audio::micReplyGeneration();
    resp["micLevel"] = Audio::micLevel();
#endif
    resp["buildEpoch"] = (uint32_t)BUILD_EPOCH;
    resp["protocolRevision"] = PROTOCOL_REVISION;
    resp["wifiConfigured"] = Net::wifiConfigured();
    resp["wifiConnected"] = Net::wifiConnected();
    resp["wifiRadioParked"] = Net::wifiRadioParked();
    // Which provision the stored credentials came from ("" = none): lets the
    // daemon leave a parked board that already holds its credentials alone.
    // Always present — absent means firmware that predates it — and on the
    // serial copy only (see the tail).
    char credId[WifiCredId::HEX_LENGTH + 1];
    Net::wifiLoadCredId(credId, sizeof(credId));
    resp["wifiCredId"] = credId;
    resp["uptimeSec"] = millis() / 1000;
    {
        esp_reset_reason_t resetReason = esp_reset_reason();
        resp["resetReasonCode"] = (int)resetReason;
        resp["resetReason"] = Util::resetReasonName(resetReason);
    }
    // Internal-heap trend for the hosted-assert investigation (protocol.ts
    // DeviceInfoMessage): ESP-Hosted kills the board with an assert when an
    // internal allocation fails, so the low-watermark across successive
    // device_info frames is the leak-vs-burst discriminator.
    // The internal reserve (util/internal_reserve.h) is left out of all three,
    // so they mean what they meant before it existed; it has fields of its own.
    resp["freeHeapKb"] = InternalReserve::heapFreeBytes(MALLOC_CAP_INTERNAL) / 1024;
    resp["minFreeHeapKb"] = InternalReserve::heapMinFreeBytes(MALLOC_CAP_INTERNAL) / 1024;
    // DMA-capable contiguous headroom — the number the hosted SDIO streaming
    // RX allocation actually needs (one buffer per coalesced burst).
    resp["largestFreeBlockKb"] =
        InternalReserve::heapLargestFreeBlock(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA) / 1024;
    // Whether an allocation actually failed (util/heap_telemetry.h): the
    // low-water mark above reads 0 on boards where every request still
    // succeeded in PSRAM. Size and caps say which request it was.
    {
        const uint32_t failures = HeapTelemetry::failures();
        resp["allocFailures"] = failures;
        if (failures > 0) {
            resp["allocFailLastBytes"] = HeapTelemetry::lastFailedBytes();
            resp["allocFailLastCaps"] = HeapTelemetry::lastFailedCaps();
        }
    }
#if defined(AGENTDECK_HEAP_CENSUS)
    // Heap census, all in KB (protocol.ts DeviceInfoMessage). Free, low-water
    // and total figures are counters. A largest-block query walks every block
    // with the heap locked and interrupts off, so none is added here: DMA reuses
    // the figure above, and INTERNAL and PSRAM are left to [HeapMap]. The
    // INTERNAL one took up to 1052 us on a Waveshare P4 86.
    {
        constexpr uint32_t kInt = MALLOC_CAP_INTERNAL;
        constexpr uint32_t kDma = MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA;
        resp["heapIntTotalKb"] = InternalReserve::heapTotalBytes(kInt) / 1024;
        resp["heapIntFreeKb"] = InternalReserve::heapFreeBytes(kInt) / 1024;
        resp["heapIntMinKb"] = InternalReserve::heapMinFreeBytes(kInt) / 1024;
        resp["heapDmaFreeKb"] = InternalReserve::heapFreeBytes(kDma) / 1024;
        resp["heapDmaMinKb"] = InternalReserve::heapMinFreeBytes(kDma) / 1024;
        resp["heapDmaLargestKb"] = resp["largestFreeBlockKb"].as<uint32_t>();
        // No PSRAM low-water mark: initArduino() adds PSRAM to the heap after
        // startup, and ESP-IDF gives such a heap a minimum of 0 for good.
        const size_t psramTotal = heap_caps_get_total_size(MALLOC_CAP_SPIRAM);
        if (psramTotal > 0) {
            resp["heapPsramTotalKb"] = psramTotal / 1024;
            resp["heapPsramFreeKb"] = heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024;
        }
        // allocFailures split by what was asked for (util/heap_telemetry.h).
        resp["allocFailInternal"] = HeapTelemetry::failuresInternal();
        resp["allocFailDma"] = HeapTelemetry::failuresDma();
        resp["allocFailPsram"] = HeapTelemetry::failuresPsram();
        resp["allocFailPlain"] = HeapTelemetry::failuresPlain();
    }
#endif
    // The internal pool malloc() cannot take (util/internal_reserve.h), on a
    // board whose firmware asks for one. Absent: none asked for. 0: asked for
    // and not carved (no PSRAM found at boot). Otherwise its size, what is free
    // in it now, and its low-water mark since setup(): how far the allocations
    // that must be internal have had to fall back on it.
    if (InternalReserve::requestedBytes() > 0) {
        resp["internalReserveKb"] = InternalReserve::capacityBytes() / 1024;
        if (InternalReserve::capacityBytes() > 0) {
            resp["internalReserveFreeKb"] = InternalReserve::freeBytes() / 1024;
            resp["internalReserveMinKb"] = InternalReserve::minFreeBytes() / 1024;
        }
    }
    // Debug aid: what this board actually holds — lets a host-side probe
    // (daemon /devices) distinguish "data never parsed" from "render gating"
    // without stealing the serial port.
    resp["timelineCount"] = g_state.timelineCount;
    resp["sessionCount"] = g_state.sessionCount;
    resp["usageFiveH"] = (int)g_state.fiveHourPercent;   // -1 = no usage data held
    resp["usageCodex5H"] = (int)g_state.codexPrimaryPercent;
    resp["usageCodex7D"] = (int)g_state.codexSecondaryPercent;
    resp["usageZai5H"] = (int)g_state.zaiPrimaryPercent;
    resp["usageZai7D"] = (int)g_state.zaiSecondaryPercent;
    {
        uint8_t processing = 0;
        for (uint8_t i = 0; i < g_state.sessionCount; i++)
            if (strcmp(g_state.sessions[i].state, "processing") == 0) processing++;
        resp["processingCount"] = processing;
    }
#if defined(BOARD_EINK_SURFACE)
    // Physical panel I/O since boot. These deliberately count inside the
    // e-ink refresh choke point, after content/rate gating has admitted a draw.
    resp["repaintCount"] = Eink::repaintCount();
    resp["fullRefreshCount"] = Eink::fullRefreshCount();
#endif
    if (Net::wifiConnected()) {
        resp["ip"] = Net::wifiLocalIP();
        resp["rssiDbm"] = Net::wifiRssiDbm();
    }
#if defined(BOARD_T_EMBED)
    {
        // Battery telemetry for the dashboard downstream rail (gauge-validated;
        // absent fields mean "no gauge answer", not 0%).
        // Capability advertisement — only what this firmware actually exposes
        // today (grow as ir/subghz land).
        {
            JsonArray caps = resp["capabilities"].to<JsonArray>();
            if (Input::powerStatus().valid) caps.add("battery");
            // Advertise only what actually initialized — a capability the
            // daemon cannot use is worse than an absent one.
            if (Input::nfcReady()) caps.add("nfc");
            if (Audio::micReady()) caps.add("audio");
            if (Audio::speakerAudible()) caps.add("audio_out");
            if (Input::irReady()) caps.add("ir_rx");
        }
        Input::PowerStatus ps = Input::powerStatus();
        if (ps.valid) {
            resp["batteryPercent"] = ps.soc;
            resp["batteryCharging"] = ps.charging;
            resp["usbPowered"] = ps.usbPowered;
        } else {
            resp["batteryDiag"] = ps.gaugeErr;  // Wire error code — see power_monitor.h
        }
    }
#endif
    // NOTE (ips10): the audio capabilities are deliberately NOT added here —
    // this frame is serialized to BOTH transports below, and the serial copy
    // must not claim audio_out. See the transport split at the tail.
#if defined(BOARD_T_DISPLAY_PRO)
    {
        // Remote peripheral diag — lets /devices answer "did touch/ALS init?"
        // without stealing the serial port.
        resp["touchReady"] = Input::touchReady();
        resp["touchDownSamples"] = Input::touchDownSamples();
        resp["touchGestures"] = Input::touchGestures();
        resp["touchLastX"] = Input::touchLastX();
        resp["touchLastY"] = Input::touchLastY();
        resp["touchMaxX"] = Input::touchMaxX();
        resp["touchMaxY"] = Input::touchMaxY();
        resp["alsReady"] = Input::lightReady();
        Input::PowerStatus ps = Input::powerStatus();
        // Advertise only what actually initialized (t_embed rule): the caps
        // array exists whenever either the charger or the camera answered.
        if (ps.valid || Camera::present()) {
            JsonArray caps = resp["capabilities"].to<JsonArray>();
            if (ps.valid) caps.add("battery");
            if (Camera::present()) caps.add("camera");
        }
        if (ps.valid) {
            resp["batteryVoltageMv"] = ps.voltageMv;
            resp["batteryCharging"] = ps.charging;
            resp["usbPowered"] = ps.usbPowered;
        } else {
            resp["batteryDiag"] = ps.gaugeErr;
        }
    }
#endif
#if defined(BOARD_EINK_SURFACE) && defined(BOARD_HAS_SPEAKER)
    // The e-ink surface had no capability block at all: it is display-first and
    // none of these boards had a peripheral to advertise. The RockBase
    // NM-EPD-420 does — an ES8311 that answers at 0x18 (probed on hardware
    // 2026-08-30) — so the fleet's spoken-reply routing needs to hear about it.
    //
    // Unlike ips10 this is not split per transport: that board's serial link is
    // a CH340 pinned at 115200 (~11.5 KB/s) against a ~44 KB/s base64 PCM16
    // reply, which physically cannot carry audio. This board's link is native
    // USB CDC on the S3, a different order of magnitude. The throughput has NOT
    // been measured here, so if a serial-attached reply is ever observed to
    // stutter, the fix is the same per-transport split, not a smaller buffer.
    if (Audio::speakerAudible()) {
        JsonArray caps = resp["capabilities"].to<JsonArray>();
        caps.add("audio_out");
    }
#endif
#if defined(BOARD_LILYGO_EPD47)
    {
        resp["touchReady"] = Input::touchReady();
        resp["touchDownSamples"] = Input::touchDownSamples();
        resp["touchGestures"] = Input::touchGestures();
        resp["touchLastX"] = Input::touchLastX();
        resp["touchLastY"] = Input::touchLastY();
        resp["touchMaxX"] = Input::touchMaxX();
        resp["touchMaxY"] = Input::touchMaxY();
        resp["touchAddress"] = Input::touchAddress();
        resp["touchI2cDeviceCount"] = Input::touchI2cDeviceCount();
        resp["touchRtcSeen"] = Input::touchRtcSeen();
        if (Input::touchReady()) {
            JsonArray caps = resp["capabilities"].to<JsonArray>();
            caps.add("touch");
        }
    }
#endif
#if defined(BOARD_T_DISPLAY_PRO)
    resp["layout"] = StripLayout::layoutName(StripLayout::portrait());
    resp["layoutSetting"] = StripLayout::settingName(StripLayout::setting());
#endif
    OtaCapability::Info ota = OtaCapability::get();
    resp["otaSupported"] = ota.supported;
    resp["otaSlotCount"] = ota.slotCount;
    resp["otaSlotSize"] = ota.slotSize;
    resp["otaFreeSketchSpace"] = ota.freeSketchSpace;
    if (!ota.supported) resp["otaReason"] = ota.reason;

    // 896 holds the usual frame on every board but ips10; a frame that grows
    // past it goes out through sendDeviceInfoFrame()'s heap buffer.
#if defined(BOARD_IPS10)
    static char buf[1536];
#else
    char buf[896];
#endif
#if defined(BOARD_IPS10)
    // Per-transport capability split. This board's host link is a CH340
    // pinned at 115200 (~11.5 KB/s) while a base64'd PCM16 reply needs
    // ~44 KB/s — serial physically cannot carry audio, and the daemon keys
    // spoken-reply routing off each transport's OWN advertisement. The first
    // attempt gated the caps on wsConnected(), which still leaked: this one
    // frame is serialized to BOTH transports, so the serial line carried the
    // caps whenever WS happened to be up (observed 2026-07-31: a spoken reply
    // armed onto the 11 KB/s pipe). Serialize the capability-free serial copy
    // FIRST, then add the audio caps for the WS copy only.
    {
        // audio_http_pull is transport-independent (the notify frame is tiny
        // JSON and the audio moves over its own HTTP GET), so BOTH copies
        // carry it — a serial-only board can still fetch and play a reply.
        JsonArray caps = resp["capabilities"].to<JsonArray>();
        if (Audio::playbackReady()) caps.add("audio_http_pull");
        if (Audio::micReady()) caps.add("audio");
    }
    sendDeviceInfoFrame(resp, buf, sizeof(buf), true, false);
    if (includeWs && Net::wsConnected()) {
        resp.remove("wifiCredId");  // serial only, as below
        JsonArray caps = resp["capabilities"].as<JsonArray>();
        if (Audio::speakerAudible()) caps.add("audio_out");
        sendDeviceInfoFrame(resp, buf, sizeof(buf), false, true);
    }
#else
    // Both transports: serial for the USB-attached identify flow, WS so a
    // WiFi-only board (TRMNL 7.5") is registrable by the daemon without a cable.
    // The credential id stays on the serial copy: the WebSocket carries the
    // pairing token in plaintext, and the two together are an offline test for
    // WiFi password guesses. Only the serial copy decides provisioning.
    sendDeviceInfoFrame(resp, buf, sizeof(buf), true, false);
    if (includeWs && Net::wsConnected()) {
        resp.remove("wifiCredId");
        sendDeviceInfoFrame(resp, buf, sizeof(buf), false, true);
    }
#endif
}

static_assert(sizeof(SessionOption::label) - 1 == DeviceController::optionLabelBytes, "controller label bound drift");
static_assert(SESSION_OPTIONS_CAP <= DeviceController::maxOptions, "controller option bound drift");

namespace Protocol {

void announceDeviceInfo() { sendDeviceInfo(true); }
void announceSerialDeviceInfo() { sendDeviceInfo(false); }

void parseMessage(const char* json, size_t length, bool allowOta) {
    // Reject oversized frames before feeding the elastic JsonDocument — an
    // unbounded sessions_list/timeline_history would otherwise grow the doc
    // until it fragments/exhausts the heap on no-PSRAM boards.
    if (length > PROTOCOL_MAX_MSG_BYTES) {
        Serial.printf("[Protocol] frame too large: %u bytes (max %u) — dropped\n",
                      (unsigned)length, (unsigned)PROTOCOL_MAX_MSG_BYTES);
        return;
    }
    doc.clear();
    DeserializationError err = deserializeJson(doc, json, length);
    if (err) {
        Serial.printf("[Protocol] JSON error: %s\n", err.c_str());
        return;
    }

    JsonObject obj = doc.as<JsonObject>();
    const char* type = obj["type"] | "";

    if (strcmp(type, "state_update") == 0) {
        handleStateUpdate(obj);
    } else if (strcmp(type, "usage_update") == 0) {
        handleUsageUpdate(obj);
    } else if (strcmp(type, "sessions_list") == 0) {
        handleSessionsList(obj);
    } else if (strcmp(type, "timeline_event") == 0) {
        handleTimelineEvent(obj);
#if defined(BOARD_T_EMBED)
    } else if (strcmp(type, "voice_result") == 0) {
        // What the host actually heard. Shown even when empty/failed — a
        // device that displays nothing is indistinguishable from a dead mic.
        const char* text = obj["text"] | "";
        const char* err = obj["error"] | "";
        bool delivered = obj["delivered"] | false;
        char note[96];
        if (err[0]) snprintf(note, sizeof(note), "voice error");
        else if (!text[0]) snprintf(note, sizeof(note), "heard nothing");
        else if (!delivered && obj["deliveryStatus"].is<const char*>()) snprintf(note,sizeof(note),"%s",obj["deliverReason"] | "Claude receipt pending");
        else if (!delivered) snprintf(note, sizeof(note), "NOT sent: \"%s\"", text);
        else snprintf(note, sizeof(note), "\"%s\"", text);
        Utf8::utf8TrimEnd(note);
        Knob::notify(note);
    } else if (strcmp(type, "audio_play_begin") == 0) {
        // Host is about to stream a spoken reply as binary WS frames. Show what
        // is being said so a talking board is legible with the audio muted.
        uint32_t rate = obj["sampleRate"] | 16000;
        Audio::playbackBegin(rate);
        char said[96];
        snprintf(said, sizeof(said), "%s", obj["text"] | "");
        Utf8::sanitizeLvglText(said);
        Utf8::utf8TrimEnd(said);
        Knob::setSpeaking(said);
    } else if (strcmp(type, "audio_play_chunk") == 0) {
        // Serial counterpart of the binary WS frame (same PCM, base64-wrapped).
        const char* b64 = obj["d"] | "";
        size_t b64len = strlen(b64);
        if (b64len > 0 && b64len < 4096) {
            static uint8_t pcm[3072];
            size_t got = 0;
            if (mbedtls_base64_decode(pcm, sizeof(pcm), &got,
                                      (const unsigned char*)b64, b64len) == 0 && got > 0) {
                Audio::playbackFeed(pcm, got);
            }
        }
    } else if (strcmp(type, "audio_play_end") == 0) {
        Audio::playbackEnd();
        Knob::clearSpeaking();
    } else if (strcmp(type, "voice_reply_skipped") == 0) {
        // The turn finished but held nothing worth reading aloud (a diff, a
        // tool-only turn). Say that rather than leaving the user waiting.
        Knob::notify("reply: nothing to read aloud");
#endif
#if defined(BOARD_T_DISPLAY_PRO)
    } else if (strcmp(type, "photo_result") == 0) {
        // Outcome of a CAM snap: delivered to the target session, or why not.
        // Shown even on failure — same visibility rule as voice_result. Both
        // render trees get it; whichever is inactive no-ops.
        bool delivered = obj["delivered"] | false;
        const char* errText = obj["error"] | "";
        const char* reason = obj["deliverReason"] | "";
        Ticker::onPhotoResult(delivered, errText[0] ? errText : reason);
        Pocket::onPhotoResult(delivered, errText[0] ? errText : reason);
#endif
    } else if (strcmp(type, "timeline_history") == 0) {
        handleTimelineHistory(obj);
    } else if (strcmp(type, "wifi_provision") == 0) {
        handleWifiProvision(obj);
    } else if (strcmp(type, "auth_provision") == 0) {
        handleAuthProvision(obj);
    } else if (strcmp(type, "device_info_request") == 0) {
        announceDeviceInfo();
#if defined(BOARD_IPS10)
    } else if (strcmp(type, "workspace_diag") == 0) {
        // Read-only, fixed UI-core snapshot. Never inspect LVGL from netTask.
        const auto d=IPS10Workspace::diagnostics();
        char reply[384];
        snprintf(reply,sizeof(reply),"{\"type\":\"workspace_diag\",\"ui\":\"aquarium-v8\",\"width\":%u,\"height\":%u,\"sessions\":%u,\"visible\":%u,\"updates\":%lu,\"lastUs\":%lu,\"maxUs\":%lu,\"connected\":%s,\"filter\":%u,\"events\":%u,\"projects\":%u,\"overview\":%s,\"usageVisible\":%s,\"quotaWindows\":%u,\"rosterTotal\":%u,\"rosterRotating\":%s}",
            d.width,d.height,d.sessions,d.visibleSessions,(unsigned long)d.updates,
            (unsigned long)d.lastUpdateUs,(unsigned long)d.maxUpdateUs,d.connected?"true":"false",d.filter,d.eventCount,d.projects,d.overview?"true":"false",d.usageVisible?"true":"false",d.quotaWindows,d.rosterTotal,d.rosterRotating?"true":"false");
        Net::serialWriteJsonLine(reply);
#endif
    } else if (strcmp(type, "esp32_ota_begin") == 0) {
        if (allowOta) handleOtaBegin(obj);
    } else if (strcmp(type, "esp32_ota_chunk") == 0) {
        if (allowOta) handleOtaChunk(obj);
    } else if (strcmp(type, "esp32_ota_end") == 0) {
        if (allowOta) handleOtaEnd(obj);
    } else if (strcmp(type, "esp32_ota_abort") == 0) {
        if (allowOta) handleOtaAbort(obj);
    } else if (strcmp(type, "display_state") == 0) {
        bool displayOn = obj["displayOn"] | true;
        // Optional `dim` instruction. Absent (un-upgraded host) ⇒ the `| default`
        // values keep legacy full-off: enabled=true, mode=off. We read displayOn
        // first so even firmware that ignored `dim` would still dim to 0.
        bool dimEnabled = obj["dim"]["enabled"] | true;
        const char* dimMode = obj["dim"]["mode"] | "off";
        int dimLevelPct = obj["dim"]["level"] | 0;
        uint8_t dimMode8 = (strcmp(dimMode, "min") == 0) ? 1 : 0;
        // Scale percent (1-100) → 0-255 backlight domain, rounded, floored at 1
        // so "minimum brightness" never collapses to full-off.
        int scaled = (dimLevelPct * 255 + 50) / 100;
        if (scaled < 1) scaled = 1;
        if (scaled > 255) scaled = 255;
        lockState();
        // The daemons re-send display_state every 5 s (serial) / 15 s (WiFi);
        // log only what changed instead of narrating every heartbeat.
        const bool changed = g_state.hostDisplayOn != displayOn ||
                             g_state.hostDimEnabled != dimEnabled ||
                             g_state.hostDimMode != dimMode8 ||
                             g_state.hostDimLevel != (uint8_t)scaled;
        g_state.hostDisplayOn = displayOn;
        g_state.hostDimEnabled = dimEnabled;
        g_state.hostDimMode = dimMode8;
        g_state.hostDimLevel = (uint8_t)scaled;
        // Optional host-local "HH:MM" riding the same re-sync: the wall clock
        // for boards that never reach NTP (util/host_clock.h). Absent ⇒ keep.
        g_state.hostClock.observe(obj["hostHm"] | "", millis());
        g_state.aquariumSky.observe(obj["aquariumSky"] | "", millis());
        unlockState();
        if (changed) {
            Serial.printf("[Host] display %s (dim=%d mode=%d level=%d)\n",
                          displayOn ? "on" : "off", dimEnabled, dimMode8, scaled);
        }
    } else if (strcmp(type, "set_orientation") == 0) {
#if defined(BOARD_T_DISPLAY_PRO)
        // Persisted layout switch (restart-applied): `layout` is
        // auto|portrait|landscape; the legacy bool maps to an explicit side.
        StripLayout::Setting next;
        const char* layout = obj["layout"] | "";
        if (!StripLayout::parseSetting(layout, &next)) {
            if (obj["landscape"].is<bool>()) {
                next = obj["landscape"].as<bool>() ? StripLayout::LANDSCAPE : StripLayout::PORTRAIT;
            } else {
                Serial.printf("[Layout] ignored set_orientation (layout=\"%s\")\n", layout);
                return;
            }
        }
        StripLayout::request(next);
#else
        bool landscape = obj["landscape"] | true;
        lockState();
        g_state.pendingLandscape = landscape;
        g_state.orientationChanged = true;
        unlockState();
#endif
    } else if (strcmp(type, "connection") == 0) {
        // Connection status is handled by WS event callbacks
    } else if (strcmp(type, "touch_diag") == 0) {
#if defined(BOARD_IPS35)
        Serial.println("[TouchDiag] === I2C scan ===");
        for (uint8_t addr = 1; addr < 127; addr++) {
            Wire.beginTransmission(addr);
            if (Wire.endTransmission() == 0) {
                Serial.printf("[TouchDiag] Found device at 0x%02X\n", addr);
            }
        }
        // AXS15231B command protocol touch read
        static const uint8_t cmd[] = {
            0xB5, 0xAB, 0xA5, 0x5A, 0x00, 0x00, 0x00, 0x08,
            0x00, 0x00, 0x00
        };
        for (int attempt = 0; attempt < 5; attempt++) {
            Wire.beginTransmission(BOARD_TOUCH_ADDR);
            Wire.write(cmd, sizeof(cmd));
            uint8_t err = Wire.endTransmission();
            int n = Wire.requestFrom((uint8_t)BOARD_TOUCH_ADDR, (uint8_t)8);
            Serial.printf("[TouchDiag] Attempt %d: CMD err=%d, read %d bytes: ", attempt, err, n);
            for (int i = 0; i < n; i++) {
                Serial.printf("%02X ", Wire.read());
            }
            Serial.println();
            delay(100);
        }
        // Also try old register-style read for comparison
        Wire.beginTransmission(BOARD_TOUCH_ADDR);
        Wire.write((uint8_t)0x01);
        uint8_t err2 = Wire.endTransmission(false);
        int n2 = Wire.requestFrom((uint8_t)BOARD_TOUCH_ADDR, (uint8_t)6);
        Serial.printf("[TouchDiag] Old-style reg 0x01: err=%d, read %d bytes: ", err2, n2);
        for (int i = 0; i < n2; i++) {
            Serial.printf("%02X ", Wire.read());
        }
        Serial.println();
        Serial.printf("[TouchDiag] INT pin (GPIO %d) = %d\n", BOARD_PIN_TOUCH_INT, digitalRead(BOARD_PIN_TOUCH_INT));
#elif defined(BOARD_AMOLED)
        Serial.println("[TouchDiag] Round AMOLED — CST816S scan");
        for (uint8_t addr = 1; addr < 127; addr++) {
            Wire.beginTransmission(addr);
            if (Wire.endTransmission() == 0) {
                Serial.printf("[TouchDiag] Found device at 0x%02X\n", addr);
            }
        }
#else
        Serial.println("[TouchDiag] Not supported on this board");
#endif
    } else if (strcmp(type, "touch_trace") == 0) {
#if defined(BOARD_IPS10)
        UI::setTouchTrace(obj["on"] | true);
#else
        Serial.println("[TouchTrace] Not supported on this board");
#endif
    } else if (strcmp(type, "touch_probe") == 0) {
#if defined(BOARD_IPS10)
        // Read the controller's own finger-count byte (GSL3680 reg 0x80), below
        // the esp_lcd_touch driver entirely. If this moves when the panel is
        // touched, the chip works and the fault is above it; if it never moves,
        // the controller is not reporting and no amount of mapping will help.
        {
            int ms = obj["ms"].is<int>() ? obj["ms"].as<int>() : 12000;
            Serial.printf("[TouchProbe] polling GSL3680 0x%02X for %d ms — touch the panel\n",
                          BOARD_TOUCH_ADDR, ms);
            uint32_t end = millis() + (uint32_t)ms;
            uint8_t last = 0xFF; int reads = 0, fails = 0, nonzero = 0;
            while ((int32_t)(millis() - end) < 0) {
                uint8_t n = 0;
                if (UI::hwI2cReadReg8(BOARD_TOUCH_ADDR, 0x80, &n)) {
                    reads++;
                    if (n) nonzero++;
                    if (n != last) {
                        Serial.printf("[TouchProbe] fingers=%u\n", n);
                        last = n;
                    }
                } else {
                    fails++;
                }
                delay(40);
            }
            Serial.printf("[TouchProbe] %d reads, %d i2c failures, %d non-zero%s\n",
                          reads, fails, nonzero,
                          nonzero == 0 ? "  <- controller never reported a touch" : "");
        }
#endif
    } else if (strcmp(type, "i2c_diag") == 0) {
        // Audio-codec hardware probe. Deliberately firmware-local: the daemon
        // never originates it (daemon-server.ts's esp32WifiEvents allowlist
        // would drop it anyway), so it costs no protocol surface — no
        // shared/src/protocol.ts entry, no generate-protocol, no Swift/Kotlin
        // mirrors, no XTeink fork re-port. Trigger it by writing the JSON line
        // straight into the board's serial port, the way flash.sh does.
        //   {"type":"i2c_diag"}                      sweep the touch bus
        //   {"type":"i2c_diag","sda":N,"scl":N}      probe a candidate 2nd bus
        //   {"type":"i2c_diag","dump":24}            register dump of a device
#if defined(BOARD_IPS10)
        if (obj["dump"].is<int>()) {
            UI::hwI2cDumpDevice((uint8_t)(obj["dump"].as<int>()));
        } else {
            int sda = obj["sda"].is<int>() ? obj["sda"].as<int>() : -1;
            int scl = obj["scl"].is<int>() ? obj["scl"].as<int>() : -1;
            UI::hwI2cProbe(sda, scl);
        }
#else
        Serial.println("[I2CDiag] Not supported on this board");
#endif
#if defined(BOARD_HAS_SPEAKER) && !defined(BOARD_T_EMBED)
    } else if (strcmp(type, "audio_play_begin") == 0) {
        // Spoken reply from the host. Mirrors the T-Embed arm, including the
        // banner: a board playing a reply must not read as a dead one, and the
        // text keeps the reply legible with the volume down.
        Audio::playbackBegin(obj["sampleRate"] | 16000);
        {
            char said[128];
            snprintf(said, sizeof(said), "%s", obj["text"] | "");
            HUD::setSpeaking(said);
        }
    } else if (strcmp(type, "audio_play_chunk") == 0) {
        // Serial-transport counterpart of the binary WS frame. Present for
        // symmetry, but see the device_info note: this board's 115200 link
        // cannot sustain a reply, so in practice the PCM arrives over WS.
        const char* b64 = obj["d"] | "";
        size_t b64len = strlen(b64);
        if (b64len > 0 && b64len < 4096) {
            static uint8_t pcm[3072];
            size_t got = 0;
            if (mbedtls_base64_decode(pcm, sizeof(pcm), &got,
                                      (const unsigned char*)b64, b64len) == 0 && got > 0) {
                Audio::playbackFeed(pcm, got);
            }
        }
    } else if (strcmp(type, "audio_play_end") == 0) {
        Audio::playbackEnd();
        HUD::clearSpeaking();
#if defined(BOARD_VOICE_HTTP_UPLOAD)
    } else if (strcmp(type, "audio_reply_ready") == 0) {
#if defined(BOARD_IPS10)
        if (obj["requestId"].is<uint32_t>() && obj["requestId"].as<uint32_t>() != Audio::micReplyGeneration()) return;
#endif
        // The daemon staged a spoken reply for HTTP pull (audio_http_pull
        // capability): fetch it into PSRAM and play locally. See
        // queueVoiceReplyDownload for why this board never takes the WS
        // push stream.
        {
            uint32_t bytes = obj["bytes"] | 0u;
            uint32_t rate = obj["sampleRate"] | 16000u;
            char said[128];
            snprintf(said, sizeof(said), "%s", obj["text"] | "");
            Utf8::sanitizeLvglText(said);
            Utf8::utf8TrimEnd(said);
            if (Net::queueVoiceReplyDownload(bytes, rate)) {
                HUD::setSpeaking(said[0] ? said : "(reply)");
                HUD::setVoiceAnswer(said);
            } else {
#if defined(BOARD_IPS10)
                Audio::micVoiceResult(false);
#endif
                HUD::notify("Reply fetch busy - skipped");
            }
        }
#endif
    } else if (strcmp(type, "voice_result") == 0) {
#if defined(BOARD_IPS10)
        if (obj["requestId"].is<uint32_t>() && obj["requestId"].as<uint32_t>() != Audio::micReplyGeneration()) return;
#endif
        // What the host heard, and whether it landed. Silence here was the worst
        // part of the knob's early voice UX: a failed delivery looked identical
        // to a successful one.
        const char* text = obj["text"] | "";
        bool delivered = obj["delivered"] | false;
#if defined(BOARD_IPS10)
        // A generic delivery, transport failure or stale answer cannot teach
        // the detector. The audio owner rechecks the exact generation.
        if (delivered && text[0] && obj["requestId"].is<uint32_t>() &&
            !strcmp(obj["via"] | "", "live-local") &&
            !strcmp(obj["sessionId"] | "", "openclaw-personal")) {
            Audio::micWakeAnswer(obj["requestId"].as<uint32_t>());
        }
        Audio::micVoiceResult(delivered);
        IPS10Workspace::voiceTranscript(text);
#endif
        const char* err = obj["error"] | "";
        char note[160];
        if (err[0]) {
            // The daemon sends short stable codes (raw NSError text used to
            // land here and read as line noise at glance distance). Unknown
            // codes still show verbatim so a new failure is never invisible.
            if (strcmp(err, "no_speech") == 0 || strcmp(err, "empty_capture") == 0)
                snprintf(note, sizeof(note), "Heard nothing - try again");
            else if (strcmp(err, "audio_lost") == 0 || strcmp(err, "audio_incomplete") == 0)
                snprintf(note, sizeof(note), "Audio lost in transit - try again");
            else
                snprintf(note, sizeof(note), "Voice error: %s", err);
        }
        else if (!text[0])    snprintf(note, sizeof(note), "Heard nothing");
        else if (!delivered && obj["deliveryStatus"].is<const char*>()) snprintf(note,sizeof(note),"%s",obj["deliverReason"] | "Claude receipt pending");
        else if (!delivered)  snprintf(note, sizeof(note), "NOT sent: \"%s\"", text);
        else                  snprintf(note, sizeof(note), "\"%s\"", text);
        if (delivered && text[0]) HUD::pushVoiceQuestion(text);
        HUD::notify(note);
    } else if (strcmp(type, "voice_reply_skipped") == 0) {
#if defined(BOARD_IPS10)
        if (obj["requestId"].is<uint32_t>() && obj["requestId"].as<uint32_t>() != Audio::micReplyGeneration()) return;
#endif
#if defined(BOARD_IPS10)
        Audio::micVoiceResult(false);
#endif
        HUD::notify("Reply: nothing to read aloud");
#endif
#if defined(BOARD_IPS10)
    } else if (strcmp(type, "camera_probe") == 0) {
        UI::hwCameraProbe();
    } else if (strcmp(type, "wake_word_config") == 0) {
        if (obj["enabled"].is<bool>()) WakeWord::setEnabled(obj["enabled"].as<bool>());
        Protocol::announceDeviceInfo();
    } else if (strcmp(type, "mic_test") == 0) {
        // Continuous voice task owns RX; diagnostics must never steal frames.
        if (obj["gain"].is<int>()) Es8311::setMicGain(obj["gain"].as<int>());
        Serial.printf("[WakeLearn] observer=%d\n",int(WakeWord::observerRunning()));
        Serial.printf("[MicTest] continuous rms=%u gain=%d ready=%d\n",
                      unsigned(Audio::micLevel()), Es8311::micGain(), int(Audio::micReady()));

#endif
    } else if (strcmp(type, "audio_test") == 0) {
        // Firmware-local, same rationale as i2c_diag above. Plays a 1 s 440 Hz
        // tone so the ES8311 pin-map hypothesis can be judged by ear — that is
        // the only instrument available for it. Silence is a real result: it
        // says the codec initialised over I2C (its own log line proves that)
        // but the I2S pins or PA-enable are wrong.
#if defined(BOARD_SPK_CODEC_ES8311)
        // Params so level and content can be tuned by ear without a reflash:
        //   vol   codec DAC volume 0-100          (default deliberately low)
        //   hz    fixed tone, or 0 for a sweep
        //   ms    duration
        // The default is a 200 Hz -> 3 kHz sweep rather than a fixed tone: a
        // buzzer can only sit at one frequency, so a smooth glide is the
        // cheapest proof that this is a real DAC driving a real speaker.
        {
            // ladder: play the same sweep at rising levels so a comfortable
            // volume can be picked by ear in one pass instead of one reflash
            // per guess.
            const bool ladder = obj["ladder"] | false;
            int vol = obj["vol"].is<int>() ? obj["vol"].as<int>() : 70;
            int hz  = obj["hz"].is<int>()  ? obj["hz"].as<int>()  : 0;
            int ms  = obj["ms"].is<int>()  ? obj["ms"].as<int>()  : 2000;
            if (ms < 100) ms = 100;
            if (ms > 10000) ms = 10000;
            if (ladder) {
                static const int kLevels[] = { 60, 70, 80, 90 };
                for (int li = 0; li < 4; li++) {
                    Serial.printf("[AudioTest] ladder step %d/4 — volume %d%% (%.0f dB)\n",
                                  li + 1, kLevels[li], -60.0f + kLevels[li] * 0.6f);
                    // Set first: playbackBegin() spawns the task that inits
                    // the codec, and that init applies the stored level.
                    Es8311::setVolume(kLevels[li]);
                    Audio::playbackBegin(16000);
                    static int16_t lb[512];
                    float ph = 0.0f;
                    const int tot = 16000 * 1200 / 1000;
                    for (int d = 0; d < tot; d += 512) {
                        for (int i = 0; i < 512; i++) {
                            float pr = (float)(d + i) / (float)tot;
                            ph += 2.0f * PI * (200.0f + pr * 2800.0f) / 16000.0f;
                            if (ph > 2.0f * PI) ph -= 2.0f * PI;
                            float env = pr > 0.9f ? (1.0f - (pr - 0.9f) / 0.1f) : 1.0f;
                            lb[i] = (int16_t)(6000.0f * env * sinf(ph));
                        }
                        Audio::playbackFeed((const uint8_t*)lb, sizeof(lb));
                        delay(20);
                    }
                    Audio::playbackEnd();
                    delay(900);
                }
                Serial.println("[AudioTest] ladder done");
                return;
            }

            Serial.printf("[AudioTest] %s, %d ms, volume %d%% — listen\n",
                          hz > 0 ? "fixed tone" : "200 Hz -> 3 kHz sweep", ms, vol);
            if (!Audio::playbackInit()) {
                Serial.println("[AudioTest] playbackInit failed");
            } else {
                Es8311::setVolume(vol);
                Audio::playbackBegin(16000);

                constexpr int kRate = 16000;
                const int total = (kRate * ms) / 1000;
                static int16_t buf[512];
                // Fixed amplitude well below full scale — headroom for the amp,
                // and the codec register is the real volume control.
                constexpr float kAmp = 2200.0f;
                float phase = 0.0f;
                for (int done = 0; done < total; done += 512) {
                    for (int i = 0; i < 512; i++) {
                        float progress = (float)(done + i) / (float)total;
                        float f = (hz > 0) ? (float)hz : (200.0f + progress * 2800.0f);
                        // Phase accumulator, not sin(2*pi*f*t): sweeping the
                        // frequency inside the latter tears the waveform at
                        // every buffer edge and you hear clicks, not a glide.
                        phase += 2.0f * PI * f / (float)kRate;
                        if (phase > 2.0f * PI) phase -= 2.0f * PI;
                        // Fade the last 10% so it ends without a thump.
                        float env = progress > 0.9f ? (1.0f - (progress - 0.9f) / 0.1f) : 1.0f;
                        buf[i] = (int16_t)(kAmp * env * sinf(phase));
                    }
                    Audio::playbackFeed((const uint8_t*)buf, sizeof(buf));
                    delay(20);
                }
                Audio::playbackEnd();
            }
        }
#else
        Serial.println("[AudioTest] Not supported on this board");
#endif
    }
    // Ignore: encoder_state, button_state, deck_slot_map, voice_state
    // (not needed for display-only client)
}

}  // namespace Protocol
