#pragma once

#include "uart_json_line.h"
#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

namespace Net {
namespace Tc001Uart {

// Serial.write locks a single write, not an entire sequence of writes.
// The network task owns JSON. Matrix diagnostics on the other core must
// either fit between frames or skip a sample without stalling the display.
inline SemaphoreHandle_t lineMutex() {
    static StaticSemaphore_t storage;
    static SemaphoreHandle_t mutex = xSemaphoreCreateMutexStatic(&storage);
    return mutex;
}

template <typename... Args>
void log(const char* format, Args... args) {
    auto mutex = lineMutex();
    if (xSemaphoreTake(mutex, 0) != pdTRUE) return;
    Serial.printf(format, args...);
    xSemaphoreGive(mutex);
}

inline void sendDeviceInfo(char* text) {
    auto mutex = lineMutex();
    if (xSemaphoreTake(mutex, pdMS_TO_TICKS(25)) != pdTRUE) {
        // A delayed diagnostic still holds the lock. Retain the single-write
        // guarantee rather than splitting the line without exclusive access.
        writeUartJsonLine(Serial, text);
        return;
    }
    writeTc001JsonLine(Serial, text, [](uint32_t ms) { delay(ms); });
    xSemaphoreGive(mutex);
}

}  // namespace Tc001Uart
}  // namespace Net
