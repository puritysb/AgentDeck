#pragma once

#include "serial_client.h"
#include "ws_client.h"

namespace Net {

// WiFi OTA releases the USB port. Writing every chunk ACK to an unread
// HWCDC endpoint can block for seconds and outlast the daemon's serial hold.
// serialLoop marks the link live before parsing even the first USB request.
inline void sendOtaReply(const char* buf) {
    if (wsConnected()) wsSend(buf);
    if (serialConnected()) serialWriteJsonLine(buf);
}

}  // namespace Net
