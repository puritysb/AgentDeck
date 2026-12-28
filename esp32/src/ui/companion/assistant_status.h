#pragma once
#include "../../state/assistant_snapshot.h"
#include "../product_palette.generated.h"
#include <stdio.h>

namespace Assistants {
inline uint32_t color(Phase phase) {
    switch (phase) {
        case Working:
        case Opening:
        case Waiting: return ProductPalette::UiCyan;
        case Answered: return ProductPalette::UiOk;
        case InputRequested:
        case Blocked: return ProductPalette::UiAttn;
        case Failed:
        case Error: return ProductPalette::UiError;
        default: return ProductPalette::UiIdle;
    }
}

inline void summary(const Snapshot* snapshot, char* dest, size_t size) {
    size_t used = 0;
    if (size) dest[0] = 0;
    for (uint8_t i = 0; i < count(snapshot) && used < size; ++i) {
        const auto& item = snapshot->items[i];
        const int n = snprintf(dest + used, size - used, "%s%s %s", i ? " / " : "", item.name(), item.label());
        if (n < 0) break;
        used += size_t(n);
    }
    if (snapshot && snapshot->hidden && used < size) {
        snprintf(dest + used, size - used, " +%u", unsigned(snapshot->hidden));
    }
}
}
