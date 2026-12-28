#include <cassert>
#include <cstring>
#include "net/mdns_policy.h"
#include "net/protocol.h"
#include "net/wifi_bridge_binding.h"
#include "net/ws_auth_recovery.h"

using Binding = WsAuthRecovery::Binding;

// Stop at the real dispatch boundary. No Arduino JSON, flash driver or board
// is needed to prove which frames can reach the firmware's handlers.
static unsigned parsed = 0;
void Protocol::detail::parseTrustedMessage(const char* data, size_t length, Source source) {
    assert(source == Source::USB || source == Source::SecureSocket);
    assert(data && std::strlen(data) == length);
    ++parsed;
}

static void checkWifiFrames(const WsAuthRecovery& state, Binding trusted, Binding socket, bool expected) {
    const char* frames[] = {
        R"({"type":"esp32_ota_begin"})", R"({"type":"esp32_ota_chunk"})",
        R"({"type":"esp32_ota_end"})", R"({"type":"esp32_ota_abort"})",
        R"({"type":"auth_provision"})", R"({"type":"wifi_provision"})",
        R"({"type":"state_update"})"
    };
    for (const char* frame : frames) {
        const unsigned before = parsed;
        assert(Protocol::parseMessage(frame, std::strlen(frame), Protocol::Source::SecureSocket, state.permits(trusted, socket)) == expected);
        assert(parsed == before + (expected ? 1u : 0u));
    }
}

int main() {
    WsAuthRecovery state;
    const Binding empty{"", 0, ""};
    const Binding advertised{"192.0.2.1", 9120, ""};
    const Binding paired{"192.0.2.1", 9443, "addev1.0123456789abcdef0123456789abcdef."
        "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef"};
    assert(state.required);
    MdnsPolicy::Choice discovered(nullptr, 0);
    discovered.consider(0, advertised.host, advertised.port, true);
    assert(discovered.selected() == 0);  // even an unambiguous hint is not authority
    checkWifiFrames(state, empty, advertised, false);
    checkWifiFrames(state, paired, paired, false);  // no trusted provision yet

    // A previous version could save a syntactically valid tokenless endpoint.
    const Binding old{"192.0.2.1", 9120, "legacy-fleet"};
    state.provisioned(old);
    assert(state.required);
    checkWifiFrames(state, old, old, false);
    state.provisioned({"", paired.port, paired.token});
    assert(state.required);
    state.provisioned({paired.host, 0, paired.token});
    assert(state.required);

    // USB provisioning remains available on factory boards. A complete
    // binding unlocks only its exact endpoint and credential.
    const char usb[] = R"({"type":"auth_provision"})";
    assert(Protocol::parseMessage(usb, sizeof(usb) - 1, Protocol::Source::USB, true));
    state.provisioned(paired);
    assert(!state.required);
    checkWifiFrames(state, paired, paired, true);
    checkWifiFrames(state, paired, advertised, false);
    checkWifiFrames(state, paired, {"192.0.2.2", paired.port, paired.token}, false);
    checkWifiFrames(state, paired, {paired.host, 9121, paired.token}, false);

    const uint8_t normal[] = {0x03, 0xe8};
    const uint8_t unauthorized[] = {0x0f, 0xa1};
    const uint8_t other[] = {0x0f, 0xa2};
    state.closeFrame(nullptr, 2); state.closeFrame(unauthorized, 1);
    state.closeFrame(normal, 2); state.httpStatus(0); state.httpStatus(101); state.httpStatus(403);
    assert(!state.required);
    state.closeFrame(unauthorized, 2); assert(state.required);
    state.closeFrame(normal, 2); state.httpStatus(200); assert(state.required);
    checkWifiFrames(state, paired, paired, false);
    state.provisioned(paired); assert(!state.required);
    state.httpStatus(401); assert(state.required);
    checkWifiFrames(state, paired, paired, false);
    const Binding rotated{paired.host, paired.port, "addev1.0123456789abcdef0123456789abcdef."
        "2234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef"};
    state.provisioned(rotated); state.closeFrame(other, 2); assert(!state.required);
    checkWifiFrames(state, rotated, paired, false);
    checkWifiFrames(state, rotated, rotated, true);
    state.provisioned(empty);
    checkWifiFrames(state, empty, rotated, false);
}
