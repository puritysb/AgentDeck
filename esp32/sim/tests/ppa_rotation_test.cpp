// Host tests for "may the P4 rotate this block in hardware?" (ui/ppa_rotation.h).
#include <cassert>
#include "ui/ppa_rotation.h"

int main() {
    using PpaRotation::mayStall;

    // Seen by the reporter of espressif/esp-idf#19023: these four never returned...
    assert(mayStall(368, 66) && mayStall(364, 67) && mayStall(46, 4) && mayStall(46, 2));
    // ...and this one ran a thousand times.
    assert(!mayStall(600, 40));

    // Full-width strips: the usual eight rows stay in hardware, a short last one does not.
    assert(!mayStall(1280, 8) && !mayStall(1280, 6));
    assert(mayStall(1280, 5) && mayStall(1280, 1));

    // A block that fits in one unit has no leftover, however small it is.
    assert(!mayStall(1, 1) && !mayStall(16, 64));
    assert(mayStall(17, 1) && mayStall(1, 65));
    return 0;
}
