#include "serial_client.h"
#include "protocol.h"
#include "ws_client.h"
#include "../state/agent_state.h"
#include <Arduino.h>
#include <ArduinoJson.h>

// Line buffer for incoming serial JSON. TRMNL 7.5" gets headroom: a whitelisted
// usage_update is ~1KB but a 10-session enriched sessions_list plus growth
// must never hit the silent "Buffer overflow — discard line" path again
// (an oversized line froze usage gauges on stale values for hours).
#if defined(BOARD_EINK_SURFACE)
static constexpr int SERIAL_BUF_SIZE = 8192;
#else
static constexpr int SERIAL_BUF_SIZE = 4096;
#endif
static char serialBuf[SERIAL_BUF_SIZE];
static int serialBufPos = 0;

// Connection tracking: consider "connected" if we got JSON within timeout
static constexpr uint32_t SERIAL_TIMEOUT_MS = 30000;  // USB host updates can be bursty during daemon startup
static uint32_t lastSerialJsonMs = 0;
static bool hasReceivedJson = false;

// Device info sent flag — send once on first serial activity
static bool deviceInfoSent = false;

namespace Net {

// Forward declaration
static void sendHeartbeatAck();

void serialWriteJsonLine(const char* buf, SerialLine kind) {
#if defined(BOARD_EINK_SURFACE) || defined(BOARD_T_DISPLAY_PRO)
    // HWCDC (USB-Serial/JTAG) on this core loses entire 64-byte FIFO blocks
    // when a write spans multiple blocks (measured: deterministic 64-byte
    // holes mid-line, 7/10 corrupt device_info replies). Pace one FIFO block
    // per drain so the newline-framed JSON the daemon parses arrives intact.
    // The T-Display-S3-Pro hits the same silicon path, harder: its 2.8 KB
    // base64 photo_chunk lines still lost ~2 lines per upload at the TRMNL 7.5"
    // recipe (60 B / 300 µs) while daemon broadcasts streamed inbound — the
    // ack-only-keepalive note below already records that full-duplex raises
    // the drop odds. Sub-FIFO blocks with a longer settle survive it.
#if defined(BOARD_T_DISPLAY_PRO)
    constexpr size_t CHUNK = 48;
    constexpr uint32_t SETTLE_US = 500;
#else
    constexpr size_t CHUNK = 60;
    constexpr uint32_t SETTLE_US = 300;
#endif
    // In repeated 1.1 KB device_info replies on these two HWCDC boards,
    // flush() between chunks dropped single bytes, even with a 2 ms wait.
    // Let the driver drain on its own. Keep the photo and ack paths unchanged.
#if defined(BOARD_T_DISPLAY_PRO) || defined(BOARD_LILYGO_EPD47)
    const bool timedDrain = kind == SerialLine::DeviceInfo;
#else
    constexpr bool timedDrain = false;
#endif
    size_t len = strlen(buf);
    for (size_t off = 0; off < len; off += CHUNK) {
        size_t n = (len - off) < CHUNK ? (len - off) : CHUNK;
        Serial.write((const uint8_t*)buf + off, n);
        if (timedDrain) {
            delay(2);
        } else {
            Serial.flush();
            delayMicroseconds(SETTLE_US);
        }
    }
    Serial.write((const uint8_t*)"\n", 1);
    if (timedDrain) delay(2);
    else Serial.flush();
#else
    Serial.println(buf);
#endif
}

void serialInit() {
    // Serial is already initialized in setup() at 115200
    serialBufPos = 0;
    hasReceivedJson = false;
    deviceInfoSent = false;
    Serial.println("[Serial] JSON listener ready");
}

void serialLoop() {
    while (Serial.available()) {
        char c = Serial.read();

        if (c == '\n' || c == '\r') {
            if (serialBufPos > 0) {
                serialBuf[serialBufPos] = '\0';

                // Only parse lines that look like JSON objects
                if (serialBuf[0] == '{') {
                    // parseMessage() answers an explicit device_info_request.
                    // Remember that before parsing so first-contact discovery
                    // does not append a second 800-byte device_info frame to a
                    // native USB CDC endpoint with a small TX FIFO.
                    const bool requestedDeviceInfo =
                        strstr(serialBuf, "\"device_info_request\"") != nullptr;
                    // The link is alive BEFORE the message is handled: handlers
                    // branch on serialConnected() (a wifi_provision that arrives
                    // over USB is persisted, not joined), and the first line
                    // after boot or a serial-suspend lease must not be judged as
                    // if it came from nowhere.
                    uint32_t nowMs = millis();
                    lastSerialJsonMs = nowMs;
                    const bool firstContact = !hasReceivedJson;
                    hasReceivedJson = true;
                    Protocol::parseMessage(serialBuf, serialBufPos, true);

                    lockState();
                    g_state.lastMessageMs = nowMs;
                    unlockState();

                    if (firstContact) {
                        Serial.println("[Serial] First JSON received — bridge connected via USB");

                        lockState();
                        g_state.wsConnected = true;  // Reuse connection flag
                        unlockState();
                    }

                    // Send device info on first bridge JSON contact
                    if (!deviceInfoSent) {
                        deviceInfoSent = true;
                        if (!requestedDeviceInfo) Protocol::announceSerialDeviceInfo();
                    }

                    // Ack ONLY keepalives — acking every inbound JSON meant the
                    // panel was almost always TRANSMITTING while the daemon's
                    // next line streamed in, and full-duplex TX raises the
                    // HWCDC inbound-drop odds (long sessions_list lines arrived
                    // truncated → IncompleteInput → empty session grid).
                    if (strstr(serialBuf, "\"keepalive\"") != nullptr) {
                        sendHeartbeatAck();
                    }
#if defined(BOARD_LED8X32)
                    // A paced report takes ~135 ms. A queue of requests must
                    // leave the network task a turn to join and pump Wi-Fi.
                    if (requestedDeviceInfo) {
                        serialBufPos = 0;
                        return;
                    }
#endif
                }

                serialBufPos = 0;
            }
        } else {
            if (serialBufPos < SERIAL_BUF_SIZE - 1) {
                serialBuf[serialBufPos++] = c;
            } else {
                // Buffer overflow — discard line
                serialBufPos = 0;
            }
        }
    }

    // Detect serial disconnect (no JSON for timeout period)
    if (hasReceivedJson && (millis() - lastSerialJsonMs > SERIAL_TIMEOUT_MS)) {
        hasReceivedJson = false;
        deviceInfoSent = false;  // Re-send device info on reconnect
        Serial.println("[Serial] Bridge timeout — no JSON received");

        lockState();
        if (!Net::wsConnected()) {
            g_state.markBridgeDisconnected();
        }
        unlockState();
    }
}

static void sendHeartbeatAck() {
    JsonDocument resp;
    resp["type"] = "heartbeat_ack";
    resp["uptime"] = millis() / 1000;  // Uptime in seconds

    char buf[128];
    serializeJson(resp, buf, sizeof(buf));
    serialWriteJsonLine(buf);
}

bool serialConnected() {
    return hasReceivedJson && (millis() - lastSerialJsonMs < SERIAL_TIMEOUT_MS);
}

}  // namespace Net
