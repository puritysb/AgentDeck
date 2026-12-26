#pragma once

#include <cstddef>

namespace Protocol {

namespace detail {
void parseTrustedMessage(const char* json, size_t length);
}

// Both transports enter here. An unbound WiFi peer must never reach the
// parser, including the provisioning handlers that can authorize a later OTA.
inline bool parseMessage(const char* json, size_t length, bool trusted) {
    if (!trusted) return false;
    detail::parseTrustedMessage(json, length);
    return true;
}

/**
 * Emit device_info (board / version / buildHash / wifi) on every available
 * transport. Serial-attached boards answer device_info_request with this; a
 * WiFi-only board (e.g. TRMNL 7.5") calls it on WS connect so the daemon can
 * register the device without a USB cable.
 */
void announceDeviceInfo();

}  // namespace Protocol
