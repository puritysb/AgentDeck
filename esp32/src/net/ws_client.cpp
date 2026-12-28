#include "ws_client.h"
#include "serial_client.h"
#include "wifi_manager.h"
#include "protocol.h"
#include "config.h"
// Board header, not just -D flags: BOARD_HAS_DVP_CAMERA lives in
// boards/board_t_display_pro.h. Without this include the photo upload
// compiled to its no-op stub on the very board that has the camera —
// every shutter press reported "no link".
#include "../../boards/board_config.h"
#include "../state/agent_state.h"

#include <WiFi.h>
#include "../util/memory.h"
#include "auth_websocket_client.h"
#include <Arduino.h>
#include <mbedtls/base64.h>

static AuthWebSocketsClient ws;
static bool connected = false;
static bool connecting = false;
static uint32_t reconnectMs = WS_RECONNECT_MIN_MS;
static uint32_t lastReconnectAttempt = 0;
// Private to the network task. UI state has no copy of the bearer.
static std::unique_ptr<WifiBridgeBinding::Record> binding;
static uint64_t caStart = 0, caEnd = 0;

// ── outbound queue (UI core → network core) ──
// LVGL event callbacks run on CORE_UI; the WebSocket + serial transports are
// driven from CORE_NETWORK. arduinoWebSockets is not thread-safe, so UI-side
// senders enqueue here and the network task drains via pumpOutbound().
static constexpr int OUTBOX_MAX = 6;
static constexpr int OUTBOX_LEN = (int)Net::OUTBOUND_MAX_LEN;
static char outbox[OUTBOX_MAX][OUTBOX_LEN];
static int outboxHead = 0;
static int outboxCount = 0;
static SemaphoreHandle_t outboxMutex = nullptr;

// ── binary audio ring (capture task → network core) ──
// 6 × 2 KB covers ~380 ms of 16 kHz mono PCM16 in flight, enough to ride out a
// serial write delay without stalling the I2S reader.
//
// Board-guarded: 12 KB of DRAM is a rounding error on a PSRAM S3 and fatal on
// the TTGO, whose 46 KB canvas already crowds dram0_0_seg — allocating it there
// overflowed the segment by 13 KB and broke that board's build outright. Only a
// board using streaming microphone transport can fill this ring. HTTP-only
// IPS10 uses its PSRAM utterance buffer instead, saving 12 KB of internal RAM.
// Only streaming boards pay
// for it. Nothing gates ESP32 builds in CI, which is why the break stayed
// invisible until a full-fleet compile.
#if defined(BOARD_HAS_VOICE_CAPTURE) && !defined(BOARD_VOICE_HTTP_UPLOAD)
static constexpr int AUDIO_SLOTS = 6;
static constexpr size_t AUDIO_SLOT_BYTES = 2048;
static uint8_t audioRing[AUDIO_SLOTS][AUDIO_SLOT_BYTES];
static size_t audioLen[AUDIO_SLOTS] = {0};
static int audioHead = 0;
static int audioCount = 0;
static SemaphoreHandle_t audioMutex = nullptr;
#endif

// ── photo upload (UI shutter → network core) ──
// One JPEG at a time, heap-owned (frame2jpg allocates; on a PSRAM-enabled S3
// the blob lands in PSRAM, so no DRAM board-guard concern beyond the small
// state below). Board-guarded: only a camera board can ever start an upload.
#if defined(BOARD_HAS_DVP_CAMERA)
enum class PhotoPhase : uint8_t { IDLE, BEGIN, DATA, END };
static uint8_t* photoBuf = nullptr;
static size_t photoLen = 0;
static size_t photoOff = 0;
static char photoSession[36] = {0};
static int photoW = 0, photoH = 0;
static PhotoPhase photoPhase = PhotoPhase::IDLE;
static uint32_t photoStartMs = 0;
// Hard deadline: a wedged transport must not hold the shutter
// hostage — after this the upload aborts and the next snap starts clean.
static constexpr uint32_t PHOTO_UPLOAD_DEADLINE_MS = 20000;
static SemaphoreHandle_t photoMutex = nullptr;
// One serial JSON line, including its envelope, must fit in 3 KiB.
static constexpr size_t PHOTO_SERIAL_CHUNK = 2048;
#endif

static bool provisionedSocket() {
    return ws.boundTo(binding.get());
}

static void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
    if ((type == WStype_CONNECTED || type == WStype_BIN) &&
        !provisionedSocket()) return;

    switch (type) {
        case WStype_DISCONNECTED:
            Serial.println("[WS] Disconnected");
            connected = false;
            connecting = false;
            lockState();
            // Only mark disconnected if serial is also not connected
            // (serial data is authoritative — don't override it)
            if (!Net::serialConnected()) {
                g_state.markBridgeDisconnected();
            }
            unlockState();
            break;

        case WStype_CONNECTED:
            Serial.printf("[WSS] Connected to %s:%d\n", binding->ip, binding->port());
            connected = true;
            connecting = false;
            reconnectMs = WS_RECONNECT_MIN_MS;
            lockState();
            g_state.wsConnected = true;
            g_state.lastMessageMs = millis();
            unlockState();
            // Request initial state + identify ourselves (device_info is
            // request-driven on serial, but nothing requests it over WS — a
            // WiFi-only board must announce or the daemon never learns its
            // board/buildHash).
            Net::wsSendCommand("query_usage");
            Protocol::announceDeviceInfo();
            break;

        case WStype_TEXT:
            if (!Protocol::parseMessage((const char*)payload, length, Protocol::Source::SecureSocket,
                    connected && provisionedSocket())) return;
            lockState();
            g_state.lastMessageMs = millis();
            unlockState();
            break;

        case WStype_BIN:
            // The scoped control port carries JSON snapshots, never media.
            break;

        case WStype_PING:
            // Library handles pong automatically
            break;

        case WStype_PONG:
            break;

        case WStype_ERROR:
            Serial.println("[WS] Error");
            break;

        default:
            break;
    }
}

namespace Net {

static void activate(std::unique_ptr<WifiBridgeBinding::Record> next, uint64_t start, uint64_t end) {
    wsDisconnect();  // no socket or pending upgrade may outlive its authority
    binding = std::move(next);
    caStart = start;
    caEnd = end;
    ws.authentication.required = true;
    if (binding) ws.authentication.provisioned({binding->ip, binding->port(), binding->token});
    reconnectMs = WS_RECONNECT_MIN_MS;
    lastReconnectAttempt = millis() - reconnectMs;
    lockState();
    g_state.pairingRequired = ws.authentication.required;
    snprintf(g_state.bridgeIp, sizeof(g_state.bridgeIp), "%s", binding ? binding->ip : "");
    g_state.bridgePort = binding ? binding->port() : 0;
    unlockState();
}

bool wsInstallDevice(std::unique_ptr<WifiBridgeBinding::Record> next) {
    uint64_t start, end;
    if (!next || !next->valid() || !ws.parseAuthority(*next, start, end)) return false;
    if ((!binding || memcmp(next.get(), binding.get(), sizeof(*next))) && !wifiSaveProvisionedBridge(*next)) {
        activate(nullptr, 0, 0);
        return false;
    }
    activate(std::move(next), start, end);
    return true;
}

void wsInit() {
    if (!outboxMutex) outboxMutex = xSemaphoreCreateMutex();
#if defined(BOARD_HAS_VOICE_CAPTURE) && !defined(BOARD_VOICE_HTTP_UPLOAD)
    if (!audioMutex) audioMutex = xSemaphoreCreateMutex();
#endif
#if defined(BOARD_HAS_DVP_CAMERA)
    if (!photoMutex) photoMutex = xSemaphoreCreateMutex();
#endif
    // One reusable 3.2 KiB binding. A stack or static copy would take
    // scarce TTGO RAM even when the device is running on USB alone.
    auto saved = makeUniqueNoThrow<WifiBridgeBinding::Record>();
    if (!saved) Serial.println("[WSS] Binding allocation failed");
    else logHeap("restore-control");
    uint64_t start, end;
    const auto read = saved ? wifiLoadProvisionedBridge(*saved) : WifiBridgeBinding::Read::Unavailable;
    if (read == WifiBridgeBinding::Read::Ready && ws.parseAuthority(*saved, start, end)) {
        activate(std::move(saved), start, end);
    } else {
        activate(nullptr, 0, 0);
        Serial.println(read == WifiBridgeBinding::Read::Missing
            ? "[WSS] Connect USB to pair"
            : "[WSS] Unavailable or legacy binding; re-pair over USB");
    }
    ws.onEvent(onWsEvent);
}

// The scoped device listener exposes no media routes. Do not forward a
// device credential to any other port, including when USB is disconnected.
bool queuePhotoHttpUpload(uint8_t*, size_t, const char*, int, int) { return false; }
bool queueVoiceHttpUpload(const uint8_t*, size_t, const char*, const char*, uint32_t, uint32_t) { return false; }
bool voiceUploadBusy() { return false; }
bool queueVoiceReplyDownload(uint32_t, uint32_t) { return false; }

#if !defined(BOARD_HAS_DVP_CAMERA)
bool queuePhotoUpload(uint8_t*, size_t, const char*, int, int) { return false; }
bool photoUploadBusy() { return false; }
#else
bool queuePhotoUpload(uint8_t* jpeg, size_t len, const char* sessionId,
                      int width, int height) {
    if (!jpeg || len == 0 || !photoMutex) return false;
    bool queued = false;
    xSemaphoreTake(photoMutex, portMAX_DELAY);
    if (photoPhase == PhotoPhase::IDLE && Net::serialConnected()) {
        photoBuf = jpeg;
        photoLen = len;
        photoOff = 0;
        photoW = width;
        photoH = height;
        strncpy(photoSession, sessionId ? sessionId : "", sizeof(photoSession) - 1);
        photoSession[sizeof(photoSession) - 1] = '\0';
        photoStartMs = millis();
        photoPhase = PhotoPhase::BEGIN;
        queued = true;
    }
    xSemaphoreGive(photoMutex);
    return queued;
}

bool photoUploadBusy() {
    if (!photoMutex) return false;
    xSemaphoreTake(photoMutex, portMAX_DELAY);
    bool busy = photoPhase != PhotoPhase::IDLE;
    xSemaphoreGive(photoMutex);
    return busy;
}

static void pumpPhoto() {
    if (!photoMutex) return;
    xSemaphoreTake(photoMutex, portMAX_DELAY);
    PhotoPhase phase = photoPhase;
    xSemaphoreGive(photoMutex);
    if (phase == PhotoPhase::IDLE) return;

    // A partial serial upload must not migrate to a different connection.
    const bool expired = uint32_t(millis() - photoStartMs) > PHOTO_UPLOAD_DEADLINE_MS;
    if (expired || !Net::serialConnected()) {
        Serial.println("[Photo] Serial link unavailable or upload expired");
        if (Net::serialConnected()) {
            char diag[120];
            snprintf(diag, sizeof(diag),
                     "{\"type\":\"photo_abort\",\"reason\":\"deadline\","
                     "\"viaWs\":false,\"sent\":%u,\"total\":%u}",
                     (unsigned)photoOff, (unsigned)photoLen);
            Net::serialWriteJsonLine(diag);
        }
        xSemaphoreTake(photoMutex, portMAX_DELAY);
        free(photoBuf);
        photoBuf = nullptr;
        photoPhase = PhotoPhase::IDLE;
        xSemaphoreGive(photoMutex);
        return;
    }

    if (phase == PhotoPhase::BEGIN) {
        char frame[200];
        // Only the strip defines BOARD_HAS_DVP_CAMERA today; if a second camera
        // board ever lands, lift the board string from the device_info ladder.
        snprintf(frame, sizeof(frame),
                 "{\"type\":\"photo_begin\",\"board\":\"t_display_pro\",\"format\":\"jpeg\","
                 "\"width\":%d,\"height\":%d,\"sessionId\":\"%s\"}",
                 photoW, photoH, photoSession);
        Net::serialWriteJsonLine(frame);
        photoPhase = PhotoPhase::DATA;
        return;
    }

    if (phase == PhotoPhase::DATA) {
        // Pacing limits the current draw and leaves space for serial RX.
        const size_t n = photoLen - photoOff < PHOTO_SERIAL_CHUNK ? photoLen - photoOff : PHOTO_SERIAL_CHUNK;
        // Serial is line-delimited JSON: base64 the slice, same as
        // audio_chunk. 2048 raw → 2732 b64 + envelope < 3 KB.
        static char line[3072];
        const char* prefix = "{\"type\":\"photo_chunk\",\"d\":\"";
        size_t pfx = strlen(prefix);
        memcpy(line, prefix, pfx);
        size_t wrote = 0;
        if (mbedtls_base64_encode((unsigned char*)line + pfx,
                                  sizeof(line) - pfx - 4, &wrote,
                                  photoBuf + photoOff, n) != 0) {
            return; // encode failure — retry next pump
        }
        line[pfx + wrote] = '"';
        line[pfx + wrote + 1] = '}';
        line[pfx + wrote + 2] = '\0';
        Net::serialWriteJsonLine(line);
        // Inter-line breather: the CDC FIFO is shared with inbound
        // daemon broadcasts, and back-to-back photo lines were the
        // remaining hole window after per-block pacing.
        vTaskDelay(pdMS_TO_TICKS(2));
        photoOff += n;
        if (photoOff >= photoLen) photoPhase = PhotoPhase::END;
        return;
    }

    // END: close the capture with the byte count so the daemon can reject a
    // frame-lossy assembly instead of prompting with a corrupt image.
    char frame[96];
    snprintf(frame, sizeof(frame),
             "{\"type\":\"photo_end\",\"bytes\":%u}", (unsigned)photoLen);
    Net::serialWriteJsonLine(frame);
    Serial.printf("[Photo] uploaded %u bytes over USB\n", (unsigned)photoLen);
    xSemaphoreTake(photoMutex, portMAX_DELAY);
    free(photoBuf);
    photoBuf = nullptr;
    photoLen = photoOff = 0;
    photoPhase = PhotoPhase::IDLE;
    xSemaphoreGive(photoMutex);
}
#endif  // BOARD_HAS_DVP_CAMERA

#if !defined(BOARD_HAS_VOICE_CAPTURE) || defined(BOARD_VOICE_HTTP_UPLOAD)
// Boards without a microphone keep the API but never carry the buffer.
bool queueAudioChunk(const uint8_t*, size_t) { return false; }
bool audioBacklogged() { return false; }
#else
bool queueAudioChunk(const uint8_t* data, size_t len) {
    if (!data || len == 0 || len > AUDIO_SLOT_BYTES || !audioMutex) return false;
    bool queued = false;
    xSemaphoreTake(audioMutex, portMAX_DELAY);
    if (audioCount < AUDIO_SLOTS) {
        int idx = (audioHead + audioCount) % AUDIO_SLOTS;
        memcpy(audioRing[idx], data, len);
        audioLen[idx] = len;
        audioCount++;
        queued = true;
    }
    xSemaphoreGive(audioMutex);
    return queued;
}

bool audioBacklogged() {
    if (!audioMutex) return false;
    xSemaphoreTake(audioMutex, portMAX_DELAY);
    bool any = audioCount > 0;
    xSemaphoreGive(audioMutex);
    return any;
}
#endif  // BOARD_HAS_VOICE_CAPTURE

// Enqueue an outbound JSON command from any task (typically CORE_UI). Dropped if
// the small queue is full — interactive commands are user-paced, not bursty.
void queueOutbound(const char* json) {
    if (!json || !json[0] || !outboxMutex) return;
    xSemaphoreTake(outboxMutex, portMAX_DELAY);
    if (outboxCount < OUTBOX_MAX) {
        int idx = (outboxHead + outboxCount) % OUTBOX_MAX;
        strncpy(outbox[idx], json, OUTBOX_LEN - 1);
        outbox[idx][OUTBOX_LEN - 1] = '\0';
        outboxCount++;
    }
    xSemaphoreGive(outboxMutex);
}

// Drain the outbound queue on CORE_NETWORK. Sends over WS when connected, else
// over the serial bridge. Call once per network-task iteration.
void pumpOutbound() {
    if (!outboxMutex) return;
    while (true) {
        char line[OUTBOX_LEN];
        xSemaphoreTake(outboxMutex, portMAX_DELAY);
        if (outboxCount == 0) { xSemaphoreGive(outboxMutex); break; }
        strncpy(line, outbox[outboxHead], sizeof(line));
        line[sizeof(line) - 1] = '\0';
        outboxHead = (outboxHead + 1) % OUTBOX_MAX;
        outboxCount--;
        xSemaphoreGive(outboxMutex);
        constexpr char voicePrefix[] = "{\"type\":\"voice_";
        if (!strncmp(line, voicePrefix, sizeof(voicePrefix) - 1)) {
            if (Net::serialConnected()) Net::serialWriteJsonLine(line);
            continue;
        }
        if (connected && provisionedSocket()) ws.sendTXT(line);
        else Net::serialWriteJsonLine(line);  // serial bridge consumes line-delimited JSON
    }

#if defined(BOARD_HAS_VOICE_CAPTURE) && !defined(BOARD_VOICE_HTTP_UPLOAD)
    // Stream media only on the USB link. Drop stale audio if it goes away.
    while (audioMutex) {
        uint8_t frame[AUDIO_SLOT_BYTES];
        size_t len = 0;
        xSemaphoreTake(audioMutex, portMAX_DELAY);
        if (audioCount == 0) { xSemaphoreGive(audioMutex); break; }
        len = audioLen[audioHead];
        memcpy(frame, audioRing[audioHead], len);
        audioHead = (audioHead + 1) % AUDIO_SLOTS;
        audioCount--;
        xSemaphoreGive(audioMutex);
        if (len == 0) continue;
        if (Net::serialConnected()) {
            // USB-attached: the board's WiFi WS is parked, but the mic must not
            // go dead just because the user plugged in to charge. Serial is
            // line-delimited JSON, so the samples ride base64 — raw PCM would
            // tear the framing for every other reader of this port.
            //
            // Board-guarded because the 3 KB line buffer is DRAM: only the board
            // with a microphone can ever reach this branch, and the no-PSRAM
            // boards have no room to spare for a buffer they cannot use.
            static char line[3072];
            const char* prefix = "{\"type\":\"audio_chunk\",\"d\":\"";
            size_t pfx = strlen(prefix);
            memcpy(line, prefix, pfx);
            size_t wrote = 0;
            if (mbedtls_base64_encode((unsigned char*)line + pfx,
                                      sizeof(line) - pfx - 4, &wrote,
                                      frame, len) == 0) {
                line[pfx + wrote] = '"';
                line[pfx + wrote + 1] = '}';
                line[pfx + wrote + 2] = '\0';
                Net::serialWriteJsonLine(line);
            }
        }
    }
#endif  // BOARD_HAS_VOICE_CAPTURE

#if defined(BOARD_HAS_DVP_CAMERA)
    pumpPhoto();
#endif
}

void wsDisconnect() {
    ws.drop();
    connected = false;
    connecting = false;
}

void wsLoop() {
    if (ws.authentication.required || !binding || !WiFi.isConnected()) {
        if (connected || connecting) wsDisconnect();
        return;
    }
    if (!connected && !connecting) {
        if (uint32_t(millis() - lastReconnectAttempt) < reconnectMs) return;
        connecting = ws.connectPinned(*binding, caStart, caEnd);
        lastReconnectAttempt = millis();
        reconnectMs = min(reconnectMs * 2, WS_RECONNECT_MAX_MS);
        if (!connecting) return;
        ws.enableHeartbeat(WS_PING_INTERVAL_MS, WS_PONG_TIMEOUT_MS, 2);
    }
    if (!provisionedSocket()) { wsDisconnect(); return; }
    ws.pollPinned();
    if (ws.authentication.required) {
        Serial.println("[WSS] Credential refused; re-pair over USB");
        wsDisconnect();
        lockState();
        g_state.pairingRequired = true;
        unlockState();
    }
}

bool wsConnected() {
    return connected;
}

bool wsConnecting() {
    return connecting;
}

void wsSend(const char* json) {
    if (connected && provisionedSocket()) {
        ws.sendTXT(json);
    }
}

void wsSendCommand(const char* type) {
    char buf[64];
    snprintf(buf, sizeof(buf), "{\"type\":\"%s\"}", type);
    wsSend(buf);
}

void wsSendRespond(const char* value) {
    char buf[128];
    snprintf(buf, sizeof(buf), "{\"type\":\"respond\",\"value\":\"%s\"}", value);
    wsSend(buf);
}

void wsSendSelectOption(uint8_t index) {
    char buf[64];
    snprintf(buf, sizeof(buf), "{\"type\":\"select_option\",\"index\":%d}", index);
    wsSend(buf);
}

void wsSendInterrupt() {
    wsSendCommand("interrupt");
}

void wsSendEscape() {
    wsSendCommand("escape");
}

}  // namespace Net
