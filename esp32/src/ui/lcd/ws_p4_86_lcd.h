#pragma once

#include <stdint.h>

class ws_p4_86_lcd {
public:
    explicit ws_p4_86_lcd(int8_t lcd_rst = 27);
    bool begin();
    // Starts a DMA2D copy into the framebuffer and returns at once. `done` runs
    // from the DSI interrupt when color_data may be reused; false means the copy
    // never started and `done` will not run.
    bool drawBitmap(int x1, int y1, int x2, int y2, const void* color_data);
    void onDrawDone(void (*done)(void*), void* ctx);
private:
    int8_t _rst;
};
