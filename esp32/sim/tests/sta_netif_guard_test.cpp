// Host tests for the ESP32-P4 "may we join?" guard (net/sta_netif_guard.h).
#include <cassert>
#include "net/sta_netif_guard.h"

struct FakeRadio {
    uint32_t handledAtMs;       // when IDF's STA_START handler returns
    bool handlerAdds;           // whether that handler got the MAC
    bool macAnswers;            // whether the C6 answers our own MAC request
    uint32_t now = 0;
    bool inLwip = false;
    int finishes = 0;

    bool startHandled() {
        if (now < handledAtMs) return false;
        if (handlerAdds) inLwip = true;
        return true;
    }
    bool added() { startHandled(); return inLwip; }
    bool finishStart() {
        ++finishes;
        assert(startHandled() && !inLwip);  // never while the handler may still add it
        inLwip = macAnswers;
        return macAnswers;
    }
    void sleep(uint32_t ms) { now += ms; }
};

int main() {
    constexpr uint32_t NEVER = UINT32_MAX;

    // A healthy C6: no extra request.
    FakeRadio healthy{20, true, true};
    assert(StaNetif::ready(healthy) && healthy.finishes == 0 && healthy.now <= 100);

    // Already up, as after a radio park: answers at once.
    FakeRadio up{0, true, true};
    assert(StaNetif::ready(up) && up.now == 0);

    // One lost MAC reply on a matched pair: finish the start and join.
    FakeRadio lostReply{5000, false, true};
    assert(StaNetif::ready(lostReply) && lostReply.finishes == 1);

    // #920: the C6 still does not answer, so do not join.
    FakeRadio silent{5000, false, false};
    assert(!StaNetif::ready(silent) && silent.finishes == 1);

    // The start event never came: give up in bounded time, and touch nothing.
    FakeRadio noEvent{NEVER, false, true};
    assert(!StaNetif::ready(noEvent) && noEvent.finishes == 0);
    assert(noEvent.now == StaNetif::START_WAIT_MS);
}
