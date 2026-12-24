#if defined(BOARD_WAVESHARE_P4_86)
#include "ws_p4_86_lcd.h"

#include "Arduino.h"
#include "../../util/memory.h"
#include "driver/gpio.h"
#include "esp_err.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_ldo_regulator.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "ws_p4_86_panel_init.h"
#include "ws_p4_86_probe.h"

static const char* TAG = "ws_p4_86_lcd";
static esp_lcd_panel_handle_t s_panel = nullptr;
static void (*s_done)(void*) = nullptr;
static void* s_doneCtx = nullptr;

static bool onColorTransDone(esp_lcd_panel_handle_t, esp_lcd_dpi_panel_event_data_t*, void*) {
    if (s_done) s_done(s_doneCtx);
    return false;
}

ws_p4_86_lcd::ws_p4_86_lcd(int8_t lcd_rst) : _rst(lcd_rst) {}

bool ws_p4_86_lcd::begin() {
    esp_ldo_channel_handle_t phy_pwr = nullptr;
    esp_ldo_channel_config_t ldo_cfg = {
        .chan_id = 3,
        .voltage_mv = 2500,
    };
    if (esp_ldo_acquire_channel(&ldo_cfg, &phy_pwr) != ESP_OK) {
        ESP_LOGE(TAG, "LDO acquire failed");
        return false;
    }

    pinMode(_rst, OUTPUT);
    digitalWrite(_rst, HIGH);
    delay(5);
    digitalWrite(_rst, LOW);
    delay(10);
    digitalWrite(_rst, HIGH);
    delay(120);

    esp_lcd_dsi_bus_handle_t dsi = nullptr;
    esp_lcd_panel_io_handle_t s_io = nullptr;
    // The panel owns a single 720 × 720 × 2 byte framebuffer. Retain the
    // display chain for the device lifetime only after initialization succeeds.
    auto cleanup = makeScopedCleanup([&] {
        if (s_panel) esp_lcd_panel_del(s_panel);
        s_panel = nullptr;
        if (s_io) esp_lcd_panel_io_del(s_io);
        if (dsi) esp_lcd_del_dsi_bus(dsi);
        esp_ldo_release_channel(phy_pwr);
    });
    esp_lcd_dsi_bus_config_t bus_cfg = {
        .bus_id = 0,
        .num_data_lanes = 2,
        .phy_clk_src = MIPI_DSI_PHY_CLK_SRC_DEFAULT,
        .lane_bit_rate_mbps = 480,
    };
    if (esp_lcd_new_dsi_bus(&bus_cfg, &dsi) != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_dsi_bus failed");
        return false;
    }

    esp_lcd_dbi_io_config_t dbi_cfg = {
        .virtual_channel = 0,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
    };
    if (esp_lcd_new_panel_io_dbi(dsi, &dbi_cfg, &s_io) != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_panel_io_dbi failed");
        return false;
    }

    waveshare_lcd_panel_kind_t kind = WAVESHARE_LCD_PANEL_UNKNOWN;
    esp_err_t probe_err = waveshare_lcd_panel_probe(s_io, &kind);
    bool jd = (probe_err == ESP_OK && kind == WAVESHARE_LCD_PANEL_JD9365);
    if (probe_err != ESP_OK) {
        ESP_LOGW(TAG, "Panel probe failed (%s); resetting DSI and falling back to ST7703",
                 esp_err_to_name(probe_err));
        esp_lcd_panel_io_del(s_io);
        esp_lcd_del_dsi_bus(dsi);
        s_io = nullptr;
        dsi = nullptr;
        if (esp_lcd_new_dsi_bus(&bus_cfg, &dsi) != ESP_OK) return false;
        if (esp_lcd_new_panel_io_dbi(dsi, &dbi_cfg, &s_io) != ESP_OK) return false;
    } else {
        ESP_LOGI(TAG, "Detected Waveshare panel: %s", jd ? "JD9365DA" : "ST7703");
    }

    esp_lcd_dpi_panel_config_t dpi_cfg = {
        .virtual_channel = 0,
        .dpi_clk_src = MIPI_DSI_DPI_CLK_SRC_DEFAULT,
        .dpi_clock_freq_mhz = jd ? (240.0f / 7.0f) : 38.0f,
        .pixel_format = LCD_COLOR_PIXEL_FORMAT_RGB565,
        .num_fbs = 1,
        .video_timing = {
            .h_size = 720,
            .v_size = 720,
            .hsync_pulse_width = jd ? 24u : 20u,
            .hsync_back_porch = jd ? 30u : 50u,
            .hsync_front_porch = jd ? 30u : 50u,
            .vsync_pulse_width = jd ? 2u : 4u,
            .vsync_back_porch = jd ? 16u : 20u,
            .vsync_front_porch = jd ? 12u : 20u,
        },
        .flags = {
            .use_dma2d = true,
        },
    };
    if (esp_lcd_new_panel_dpi(dsi, &dpi_cfg, &s_panel) != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_panel_dpi failed");
        return false;
    }
    if (panel_send_init(s_io, jd) != ESP_OK) {
        ESP_LOGE(TAG, "panel_send_init failed");
        return false;
    }
    if (esp_lcd_panel_init(s_panel) != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_init failed");
        return false;
    }
    esp_lcd_dpi_panel_event_callbacks_t callbacks = {};
    callbacks.on_color_trans_done = onColorTransDone;
    if (esp_lcd_dpi_panel_register_event_callbacks(s_panel, &callbacks, nullptr) != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_dpi_panel_register_event_callbacks failed");
        return false;
    }
    cleanup.active = false;
    logHeap("ws-p4-86-panel");
    return true;
}

bool ws_p4_86_lcd::drawBitmap(int x1, int y1, int x2, int y2, const void* color_data) {
    return s_panel && esp_lcd_panel_draw_bitmap(s_panel, x1, y1, x2, y2, color_data) == ESP_OK;
}

void ws_p4_86_lcd::onDrawDone(void (*done)(void*), void* ctx) {
    s_doneCtx = ctx;
    s_done = done;
}
#endif
