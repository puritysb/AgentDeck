#pragma once

#include <cstddef>
#include <cstdint>
#include <memory>
#include "wifi_bridge_binding.h"

namespace Net {

/**
 * Initialize WebSocket client (does not connect yet).
 */
void wsInit();

/** Called on the network task, only from the USB provisioning handler. */
bool wsInstallDevice(std::unique_ptr<WifiBridgeBinding::Record> binding);

/**
 * Disconnect from bridge.
 */
void wsDisconnect();

/**
 * Process WebSocket events. Call from network task loop.
 */
void wsLoop();

/**
 * Check if WebSocket is connected.
 */
bool wsConnected();

/**
 * Check if WebSocket is currently connecting.
 */
bool wsConnecting();

/**
 * Send a JSON command to the bridge.
 * @param json Null-terminated JSON string
 */
void wsSend(const char* json);

/**
 * Thread-safe: enqueue an outbound JSON command from any task (e.g. CORE_UI LVGL
 * callbacks). Drained on CORE_NETWORK by pumpOutbound(). Use this instead of
 * wsSend() from the UI task — arduinoWebSockets is not thread-safe.
 */
void queueOutbound(const char* json);

/**
 * Size (including NUL) of one queued outbound frame.
 *
 * `queueOutbound` hard-truncates past this, and a JSON frame cut mid-string is
 * unparseable — the daemon drops it with no diagnostic on either side. So a
 * sender carrying variable-length text must compose against THIS cap, not a
 * guessed local buffer size. Sized to hold a `select_option` naming the
 * question it answers: ~94 bytes of envelope + a 31-byte session id + the
 * device's 160-byte copy of the question, escaped.
 */
constexpr size_t OUTBOUND_MAX_LEN = 320;

/**
 * Drain the outbound queue (WS if connected, else serial). Call from the network task loop.
 */
void pumpOutbound();

/** Capture samples are drained over serial as bounded base64 lines. */
bool queueAudioChunk(const uint8_t* data, size_t len);

/** True while queued audio is still waiting to go out. */
bool audioBacklogged();

// Legacy media callers retain these refusal results. The secure control
// port has no HTTP voice/photo routes and cannot accept binary uploads.
bool queueVoiceHttpUpload(const uint8_t* pcm, size_t len, const char* board,
                          const char* sessionId, uint32_t sampleRate,
                          uint32_t durationMs);
bool voiceUploadBusy();
bool queueVoiceReplyDownload(uint32_t expectedBytes, uint32_t sampleRate);
bool queuePhotoHttpUpload(uint8_t* jpeg, size_t len, const char* sessionId,
                          int width, int height);

/** Serial-only JPEG upload. Takes ownership on success. */
bool queuePhotoUpload(uint8_t* jpeg, size_t len, const char* sessionId,
                      int width, int height);

/** True while a photo upload is in flight. */
bool photoUploadBusy();

/**
 * Send a typed command with no extra fields.
 */
void wsSendCommand(const char* type);

/**
 * Send respond command.
 */
void wsSendRespond(const char* value);

/**
 * Send select_option command.
 */
void wsSendSelectOption(uint8_t index);

/**
 * Send interrupt command.
 */
void wsSendInterrupt();

/**
 * Send escape command.
 */
void wsSendEscape();

}  // namespace Net
