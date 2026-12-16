#pragma once
#include <stdbool.h>
#include "esp_lcd_panel_io.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

typedef struct {
  int cmd;
  const void *data;
  size_t size;
  unsigned delay_ms;
} PanelInit;

#ifdef __cplusplus
extern "C" {
#endif
esp_err_t panel_send_init(esp_lcd_panel_io_handle_t io, bool jd);
#ifdef __cplusplus
}
#endif
