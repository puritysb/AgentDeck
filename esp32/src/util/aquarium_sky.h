#pragma once

#include "../ui/terrarium/terrarium_rules_generated.h"
#include <stdio.h>
#include <string.h>

// Trivial storage: DashboardState resets via memset. No clock or heap required.
namespace Aquarium {
struct Sky {
    uint8_t phase, season, weather;
    bool known;

    void caption(char* out, size_t length) const {
        using namespace TerrariumRules;
        if (!known) { if (length) out[0] = 0; return; }
        snprintf(out, length, "%s / %s%s%s", SkySeasonNames[season], SkyPhases[phase],
                 weather ? " / " : "", weather ? SkyWeatherNames[weather] : "");
    }
};

struct SkyAnchor {
    Sky sky;
    uint32_t received;
    void observe(const char* stamp, uint32_t now) {
        using namespace TerrariumRules;
        if (!stamp || strlen(stamp) != 3) return;
        const uint8_t p = stamp[0] - '0', s = stamp[1] - '0', w = stamp[2] - '0';
        if (p >= sizeof(SkyPhaseInk)/sizeof(*SkyPhaseInk) ||
            s >= sizeof(SkySeasonInk)/sizeof(*SkySeasonInk) ||
            w >= sizeof(SkyWeatherInk)/sizeof(*SkyWeatherInk)) return;
        sky = {p, s, w, true};
        received = now;
    }
    Sky current(uint32_t now) const {
        return now - received < TerrariumRules::SkyLeaseMs ? sky : Sky{};
    }
};
}
