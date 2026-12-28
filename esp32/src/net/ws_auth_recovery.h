#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>
#include "transport_auth_policy.generated.h"
#include "device_control.h"

// No allocation or credential erasure. Network silence and non-auth closes are
// unknown, not evidence of an invalid token. Only trusted provisioning retries
// the same rejected credential; discovery never authorizes a pairing change.
struct WsAuthRecovery {
    // Both tuples are owned exclusively by the network task.
    struct Binding {
        const char* host;
        uint16_t port;
        const char* token;
        bool complete() const { return DeviceControl::validAddress(host) && DeviceControl::validPort(port) && DeviceControl::validToken(token); }
    };

    // A fresh board has no trusted endpoint. An old, tokenless mDNS record
    // must not grant access to provisioning or any other protocol handler.
    bool required = true;

    bool permits(Binding trusted, Binding socket) const {
        return !required && trusted.complete() && socket.complete() &&
            trusted.port == socket.port && std::strcmp(trusted.host, socket.host) == 0 &&
            std::strcmp(trusted.token, socket.token) == 0;
    }

    void closeFrame(const uint8_t* payload, size_t length) {
        if (payload && length >= 2 &&
            ((uint16_t(payload[0]) << 8) | payload[1]) == TransportAuthPolicy::websocketUnauthorized) required = true;
    }
    void httpStatus(uint16_t code) {
        if (code == TransportAuthPolicy::httpUnauthorized) required = true;
    }
    void provisioned(Binding trusted) { required = !trusted.complete(); }
};
