#pragma once

// ===== Waveshare ESP32-P4-WIFI6-Touch-LCD-4B — 86 Box 4" 720x720 (ST7703 / JD9365DA MIPI-DSI + GT911) =====
// MCU: ESP32-P4 (RISC-V Dual-Core, 16MB Flash, PSRAM)
// Co-processor: ESP32-C6 (ESP-Hosted over SDIO)
// Bottom USB-C (CH343): Flash + UART0 (TX=37, RX=38)

#define BOARD_DISPLAY_TYPE    DISPLAY_WS_P4_86_MIPI_DSI

// Display Pins
#define BOARD_PIN_RST         27
#define BOARD_PIN_BL          26   // Active-low / inverted LEDC PWM

// Touch: GT911 (I2C)
#define BOARD_TOUCH_TYPE      TOUCH_GT911_WS_P4
#define BOARD_TOUCH_ADDR      0x5D
#define BOARD_PIN_TOUCH_SDA   7
#define BOARD_PIN_TOUCH_SCL   8
#define BOARD_PIN_TOUCH_RST   23

// Display settings
#define BOARD_ROTATION        0
#define BOARD_INVERT          false
#define BOARD_NATIVE_W        720
#define BOARD_NATIVE_H        720

// ESP-Hosted C6 SDIO Pins
#define BOARD_SDIO_CLK        18
#define BOARD_SDIO_CMD        19
#define BOARD_SDIO_D0         14
#define BOARD_SDIO_D1         15
#define BOARD_SDIO_D2         16
#define BOARD_SDIO_D3         17
#define BOARD_SDIO_RST        54

// UART0 Pins (CH343 USB-UART)
#define BOARD_UART_RX         38
#define BOARD_UART_TX         37
