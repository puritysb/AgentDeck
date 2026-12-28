#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <ctime>

// Mirrors shared/src/device-credentials.ts. Discovery and the legacy fleet
// token are not trust roots. Only an operator-provisioned binding can dial.
namespace DeviceControl {
constexpr char path[] = "/device/control";
constexpr char provision[] = "device_provision";
constexpr char prefix[] = "addev1.";
constexpr size_t tokenLength = 104;
constexpr size_t maxCaDer = 2048;
constexpr size_t maxHostname = 253;
constexpr size_t maxProvisionBytes = 4094;
constexpr size_t maxCaBase64 = ((maxCaDer + 2) / 3) * 4;

inline int hexDigit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

inline bool validToken(const char* s) {
    if (!s || std::strlen(s) != tokenLength || std::strncmp(s, prefix, sizeof(prefix) - 1)) return false;
    for (size_t i = sizeof(prefix) - 1; i < tokenLength; ++i) {
        if (i == sizeof(prefix) - 1 + 32 ? s[i] != '.' : hexDigit(s[i]) < 0) return false;
    }
    return true;
}

inline bool validAddress(const char* s) {
    if (!s) return false;
    for (int i = 0; i < 4; ++i) {
        int n = 0, digits = 0;
        while (*s >= '0' && *s <= '9') {
            if (++digits > 3 || (digits > 1 && n == 0)) return false;
            n = n * 10 + *s++ - '0';
        }
        if (digits == 0 || n > 255 || (!i && (n == 0 || n == 127 || n >= 224))) return false;
        if (*s++ != (i == 3 ? '\0' : '.')) return false;
    }
    return true;
}

inline bool validHostname(const char* name) {
    if (!name || !*name || std::strlen(name) > maxHostname) return false;
    size_t label = 0;
    for (const char* p = name; ; ++p) {
        const char c = *p;
        if (c == '.' || !c) {
            if (!label || p[-1] == '-') return false;
            if (!c) return true;
            label = 0;
        } else {
            if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || (c == '-' && label))) return false;
            if (++label > 63) return false;
        }
    }
}

inline bool validPort(uint16_t port) {
    return port >= 1024 && (port < 9120 || port > 9139);
}

// Arduino builds may omit MBEDTLS_HAVE_TIME_DATE. Explicitly check the CA
// and every certificate presented on this connection against the UTC clock.
template<class Date> inline uint64_t dateKey(const Date& d) {
    return ((((uint64_t(d.year) * 100 + d.mon) * 100 + d.day) * 100 + d.hour) * 100 + d.min) * 100 + d.sec;
}
inline uint64_t utcKey(const std::tm& d) {
    return ((((uint64_t(d.tm_year + 1900) * 100 + d.tm_mon + 1) * 100 + d.tm_mday) * 100 +
        d.tm_hour) * 100 + d.tm_min) * 100 + d.tm_sec;
}
template<class Certificate> inline bool current(const Certificate* cert, uint64_t now) {
    if (!cert) return false;
    for (; cert; cert = cert->next) {
        if (dateKey(cert->valid_from) > now || now > dateKey(cert->valid_to)) return false;
    }
    return true;
}
// No upgrade header is constructed until the SDK has authenticated the
// provisioned DNS name on this socket and that same peer passes both checks.
template<class Client, class Address, class Binding, class Clock>
inline bool authenticate(Client& client, const Address& address, const Binding& record,
                         uint64_t start, uint64_t end, Clock clock) {
    const auto now = clock();
    if (!now || now < start || now > end ||
        !client.connect(address, record.port(), record.hostname, record.ca, nullptr, nullptr)) return false;
    uint8_t fingerprint[32] = {};
    const auto verifiedAt = clock();
    return verifiedAt >= start && verifiedAt <= end && current(client.getPeerCertificate(), verifiedAt) &&
           client.getFingerprintSHA256(fingerprint) && !std::memcmp(fingerprint, record.pin, sizeof(fingerprint));
}
} // namespace DeviceControl
