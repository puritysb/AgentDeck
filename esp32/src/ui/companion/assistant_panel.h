#pragma once
#include "assistant_status.h"
#include "task_marks.generated.h"

namespace Assistants {
// Keep an actual session above a tab on boards with a single metrics area.
// Read under the state lock, retain pointers to literals only.
struct ReportLine {
    const char* name;
    const char* label;
    Phase phase;
    uint8_t number, count, hidden;
};

inline ReportLine metrics(const Snapshot* data, bool connected, bool hasSession, uint32_t now) {
    if (!connected || hasSession || !count(data)) return {};
    const uint8_t index = (now / 4000) % data->count;
    const auto& peer = data->items[index];
    return {peer.name(), peer.label(), peer.phase, uint8_t(index + 1), data->count, data->hidden};
}

inline const uint32_t* panelPixels(Id id) {
    return id < ExternalBase ? nullptr : ExternalTaskArt::panel(unsigned(id - ExternalBase));
}

// Only LCDs need the larger native mark. Keep the RGB332 tile on the wire
// for matrices and for legacy apps which supply their own portraits.
template<typename Pixel>
inline void panelGlyph(const Peer& peer, int x, int y, int size, uint32_t textColor, Pixel pixel) {
    const auto* pixels = panelPixels(peer.id);
    if (!pixels) {
        glyph(peer, x, y, size, textColor,
              [&](int px, int py, uint32_t rgb) { pixel(px, py, rgb, 255); });
        return;
    }
    const int side = ExternalTaskArt::MarkSide;
    for (int dy = 0; dy < size; ++dy) {
        const uint32_t* row = pixels + ((2 * dy + 1) * side / (2 * size)) * side;
        for (int dx = 0; dx < size; ++dx) {
            const uint32_t argb = row[(2 * dx + 1) * side / (2 * size)];
            if (argb >> 24) pixel(x + dx, y + dy, argb & 0x00ffffffu, argb >> 24);
        }
    }
}

// Reserve room for the whole pair and its short arrival, not just the first
// icon. A lower usage panel on round displays often occupies the old 2/3 row.
struct Placement {
    int left, top, size, step;
};
template<typename Clear>
inline bool placeGroup(uint8_t count, int width, int height, Clear clear, Placement& out) {
    if (!count || count > Capacity) return false;
    const int edge = width < height ? width : height;
    const int size = edge < 200 ? 24 : 32;
    const int step = size + (edge < 200 ? 14 : 32);
    const int span = size + (count - 1) * step;
    const int left = (width - span) / 2;
    if (left < 4) return false;
    const int centers[] = { 50, 40, 60, 32, 68 };
    for (int pct : centers) {
        const int y = height * pct / 100 - size / 2;
        if (y < 5 || y + size + 15 > height) continue;
        if (clear(left - 4, y - 5, span + 8, size + 20)) {
            out = {left, y, size, step};
            return true;
        }
    }
    return false;
}

// An arriving provider rises into its seat once. State updates do not restart
// the entrance. Only a real work signal adds a slight vertical drift.
struct Entrance {
    float progress;
    uint8_t key;

    int offset(const Peer& peer, float dt, float wave) {
        const uint8_t next = uint8_t(peer.id) + 1;
        if (key != next) { key = next; progress = 0; }
        progress += dt * 2.5f;
        if (progress > 1) progress = 1;
        const float rest = 1 - progress;
        const float lift = peer.phase == Working ? wave * 2.0f * progress : 0;
        return int(8 * rest * rest + lift);
    }
};
} // namespace Assistants
