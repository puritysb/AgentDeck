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

}  // namespace Net
