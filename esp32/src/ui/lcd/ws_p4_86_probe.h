/*
 * SPDX-FileCopyrightText: 2026 Waveshare
 * SPDX-License-Identifier: Apache-2.0
 */

#pragma once

#include <stdbool.h>
#include "esp_err.h"
#include "esp_lcd_panel_io.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    WAVESHARE_LCD_PANEL_UNKNOWN = 0,
    WAVESHARE_LCD_PANEL_ST7703,
    WAVESHARE_LCD_PANEL_JD9365,
} waveshare_lcd_panel_kind_t;

/** Read the panel identity over DSI DBI with bounded FIFO waits. */
esp_err_t waveshare_lcd_panel_probe(esp_lcd_panel_io_handle_t io,
                                    waveshare_lcd_panel_kind_t *kind);

#ifdef __cplusplus
}
#endif
