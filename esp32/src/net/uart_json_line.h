#pragma once

#include <stdint.h>
#include <string.h>

namespace Net {

// Print::println(text) writes the text and line ending separately. The UI task
// can log a connection change between them, spoiling a complete device_info.
// Borrow the serializer's NUL for LF so the UART takes its TX lock only once.
template <typename Uart>
void writeUartJsonLine(Uart& uart, char* text) {
    const size_t len = strlen(text);
    text[len] = '\n';
    uart.write(reinterpret_cast<const uint8_t*>(text), len + 1);
    text[len] = '\0';
}

// TC001's CH340 path loses bytes inside long, uninterrupted UART bursts.
// 32 bytes at 115200 8N1 take 2.78 ms. Leave time for the adapter to drain
// while yielding to FreeRTOS. Caller holds the line lock across all writes.
template <typename Uart, typename Pause>
void writeTc001JsonLine(Uart& uart, char* text, Pause pause) {
    // On reopen the adapter can deliver an unterminated 32-byte fragment
    // before the first request. End it before sending the new JSON object.
    uart.write(reinterpret_cast<const uint8_t*>("\n"), 1);
    pause(5);
    constexpr size_t chunk = 32;
    const size_t len = strlen(text);
    text[len] = '\n';
    const auto* bytes = reinterpret_cast<const uint8_t*>(text);
    for (size_t off = 0; off <= len; off += chunk) {
        const size_t remaining = len + 1 - off;
        uart.write(bytes + off, remaining < chunk ? remaining : chunk);
        if (remaining > chunk) pause(5);
    }
    text[len] = '\0';
}

}  // namespace Net
