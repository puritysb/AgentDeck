#pragma once
#include "device_control.h"
#include <type_traits>

namespace WifiBridgeBinding {
enum class Read { Missing, Ready, Unavailable };
constexpr uint8_t version = 2; // v1 contained a fleet token and no server identity.
constexpr char beginCA[] = "-----BEGIN CERTIFICATE-----\n";
constexpr char endCA[] = "\n-----END CERTIFICATE-----\n";

// This byte-aligned record is committed as one NVS blob. Neither discovery
// nor a partial update can splice an endpoint, certificate and credential.
struct Record {
    uint8_t format = version;
    uint8_t portHigh = 0, portLow = 0;
    char ip[16] = {};
    char hostname[DeviceControl::maxHostname + 1] = {};
    char token[DeviceControl::tokenLength + 1] = {};
    uint8_t pin[32] = {};
    char ca[sizeof(beginCA) - 1 + DeviceControl::maxCaBase64 + sizeof(endCA)] = {};

    uint16_t port() const { return (uint16_t(portHigh) << 8) | portLow; }
    bool valid() const {
        using namespace DeviceControl;
        if (format != version || !validPort(port()) || !std::memchr(ip, 0, sizeof(ip)) ||
            !std::memchr(hostname, 0, sizeof(hostname)) || token[tokenLength] ||
            !std::memchr(ca, 0, sizeof(ca)) || !validAddress(ip) || !validHostname(hostname) ||
            !validToken(token) || std::strncmp(ca, beginCA, sizeof(beginCA) - 1)) return false;
        const char* text = ca + sizeof(beginCA) - 1;
        const size_t n = std::strcspn(text, "\n");
        if (!n || n > maxCaBase64 || n % 4 || std::strcmp(text + n, endCA)) return false;
        size_t padding = 0;
        for (size_t i = 0; i < n; ++i) {
            const char c = text[i];
            if (c == '=') {
                if (++padding > 2) return false;
            } else if (padding || !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                    (c >= '0' && c <= '9') || c == '+' || c == '/')) return false;
        }
        return n * 3 / 4 - padding <= maxCaDer;
    }
    bool assign(const char* host, uint16_t p, const char* name, const char* credential,
                const char* caDer, const char* sha256) {
        using namespace DeviceControl;
        if (!validAddress(host) || !validPort(p) || !validHostname(name) || !validToken(credential) ||
            !caDer || std::strlen(caDer) > maxCaBase64 || !sha256 || std::strlen(sha256) != 64) return false;
        for (size_t i = 0; i < sizeof(pin); ++i) {
            const int hi = hexDigit(sha256[2*i]), lo = hexDigit(sha256[2*i+1]);
            if (hi < 0 || lo < 0) return false;
            pin[i] = uint8_t(hi * 16 + lo);
        }
        portHigh = uint8_t(p >> 8); portLow = uint8_t(p);
        std::strcpy(ip, host);
        std::strcpy(hostname, name);
        std::strcpy(token, credential);
        std::strcpy(ca, beginCA);
        std::strcat(ca, caDer);
        std::strcat(ca, endCA);
        return valid();
    }
};
static_assert(std::is_trivially_copyable<Record>::value && alignof(Record) == 1 &&
              sizeof(Record) <= 3200, "NVS device binding layout");

inline Read decode(Read marker, uint8_t format, Read blob, const Record& binding, size_t bytesRead) {
    if (marker == Read::Missing && blob == Read::Missing) return Read::Missing;
    if (marker != Read::Ready || format != version || blob != Read::Ready) return Read::Unavailable;
    return bytesRead == sizeof(binding) && binding.valid() ? Read::Ready : Read::Unavailable;
}
} // namespace WifiBridgeBinding
