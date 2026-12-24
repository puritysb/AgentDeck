#pragma once
#include <cstdint>

// May the ESP32-P4 rotate this block in hardware? For the 90-degree RGB565
// rotation of the IPS10.
//
// The engine cuts the rotated block into units of 64 x 16 pixels. If the last
// one holds less than the DMA FIFO (1536 bits), the DMA can miss it and never
// report the end. ESP-IDF works around that (DIG-734), but up to 5.5.6 it looks
// at the block before the rotation and overlooks about a fifth of the sizes LVGL
// can ask for here. Fixed in e106b16b9, espressif/esp-idf#19023.
namespace PpaRotation {

constexpr uint32_t UNIT_W = 64;
constexpr uint32_t UNIT_H = 16;
constexpr uint32_t FIFO_PIXELS = 1536 / 16;

constexpr uint32_t lastPart(uint32_t size, uint32_t unit) {
    return size % unit ? size % unit : unit;
}

// w x h before the rotation, so h x w after it.
constexpr bool mayStall(uint32_t w, uint32_t h) {
    return (h > UNIT_W || w > UNIT_H) &&
           lastPart(h, UNIT_W) * lastPart(w, UNIT_H) < FIFO_PIXELS;
}

}  // namespace PpaRotation
