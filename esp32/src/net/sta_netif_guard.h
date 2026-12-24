#pragma once
#include <cstdint>

// Is it safe to join a network? For ESP32-P4 boards, whose radio is an ESP32-C6.
//
// IDF adds the station interface to lwIP in its STA_START handler, right after
// asking the C6 for the MAC. When that request times out, the handler returns and
// nothing tries again. The next association still marks the interface up, and the
// first packet then calls its null input function. That was the boot loop in
// #920, with ESP-Hosted 3.x on the C6 and 2.x on the P4.
namespace StaNetif {

// Covers one ESP-Hosted request that times out (5 s) inside the handler.
constexpr uint32_t START_WAIT_MS = 8000;
constexpr uint32_t POLL_MS = 50;

// Radio: added()         the interface is in lwIP
//        startHandled()  IDF's STA_START handler has returned
//        finishStart()   do what the handler skipped; false if the C6 is silent
//        sleep(ms)
template <typename Radio>
bool ready(Radio& radio) {
    for (uint32_t waited = 0; !radio.added() && !radio.startHandled(); waited += POLL_MS) {
        if (waited >= START_WAIT_MS) return false;
        radio.sleep(POLL_MS);
    }
    // Finish only after the handler returned: lwIP asserts if both add it.
    return radio.added() || (radio.finishStart() && radio.added());
}

}  // namespace StaNetif
