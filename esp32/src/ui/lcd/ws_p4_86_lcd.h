#pragma once

#include <stdint.h>

class ws_p4_86_lcd {
public:
    explicit ws_p4_86_lcd(int8_t lcd_rst = 27);
    bool begin();
    void drawBitmap(int x1, int y1, int x2, int y2, const void* color_data);
private:
    int8_t _rst;
};
