#pragma once
#include <cstddef>
#include <cstring>
#include "device_control.h"

namespace Protocol {
enum class Source { USB, SecureSocket };

inline bool permits(Source source, const char* type) {
    if (source == Source::USB) return true;
    // The dashboard socket grants no provisioning, firmware update, media
    // or hardware management authority. Unknown events are not commands.
    return !std::strcmp(type, "connection") || !std::strcmp(type, "sessions_list") ||
           !std::strcmp(type, "usage_update") || !std::strcmp(type, "display_state");
}

namespace detail {
void parseTrustedMessage(const char* json, size_t length, Source source);
}

// Transport is supplied by the receiving code, never by a frame field.
inline bool parseMessage(const char* json, size_t length, Source source, bool trusted) {
    if (!trusted) return false;
    detail::parseTrustedMessage(json, length, source);
    return true;
}

/** Announce device_info on the available transports. */
void announceDeviceInfo();
}  // namespace Protocol
