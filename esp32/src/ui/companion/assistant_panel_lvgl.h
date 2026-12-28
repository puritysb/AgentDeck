#pragma once
#include "assistant_panel.h"
#include <lvgl.h>

namespace Assistants {
// LVGL keeps the descriptor after the call. Pixel data is in flash and the
// descriptors are shared by all rows, with no per-event pixel allocation.
inline const lv_image_dsc_t* panelImage(Id id) {
    const uint32_t* pixels = panelPixels(id);
    if (!pixels) return nullptr;
    static lv_image_dsc_t images[MarkCount] = {};
    auto& image = images[id - ExternalBase];
    if (!image.data) {
        image.header.magic = LV_IMAGE_HEADER_MAGIC;
        image.header.cf = LV_COLOR_FORMAT_ARGB8888;
        image.header.w = image.header.h = ExternalTaskArt::MarkSide;
        image.header.stride = ExternalTaskArt::MarkSide * sizeof(uint32_t);
        image.data_size = image.header.stride * image.header.h;
        image.data = reinterpret_cast<const uint8_t*>(pixels);
    }
    return &image;
}

inline lv_obj_t* addPanelImage(lv_obj_t* parent, Id id) {
    const auto* src = panelImage(id);
    if (!src) return nullptr;
    auto* image = lv_image_create(parent);
    if (image) {
        lv_image_set_src(image, src);
        lv_obj_clear_flag(image, LV_OBJ_FLAG_CLICKABLE);
    }
    return image;
}
} // namespace Assistants
