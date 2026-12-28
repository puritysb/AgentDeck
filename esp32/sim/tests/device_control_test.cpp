#include "net/wifi_bridge_binding.h"
#include <cassert>
#include <cstring>

struct Date { int year, mon, day, hour, min, sec; };
struct Certificate { Date valid_from, valid_to; const Certificate* next; };

// SDK fixture. Only the six-argument overload can connect to a provisioned
// address while verifying a separate DNS name and the supplied private CA.
struct Client {
    const Certificate* chain;
    bool trusted;
    bool readable;
    uint8_t digest;
    int calls;
    int connect(int address, uint16_t port, const char* host, const char* ca, const char* cert, const char* key) {
        ++calls;
        assert(address == 17 && port == 9443 && !std::strcmp(host, "agent.example"));
        assert(!std::strcmp(ca, "private-ca") && !cert && !key);
        return trusted;
    }
    const Certificate* getPeerCertificate() const { return chain; }
    bool getFingerprintSHA256(uint8_t* out) const {
        std::memset(out, digest, 32);
        return readable;
    }
};

int main() {
    Certificate intermediate{{2026, 1, 2, 3, 4, 5}, {2027, 1, 2, 3, 4, 5}, nullptr};
    Certificate leaf{{2026, 1, 1, 0, 0, 0}, {2027, 3, 1, 0, 0, 0}, &intermediate};
    std::tm now{};
    now.tm_year = 126; now.tm_mon = 0; now.tm_mday = 2;
    now.tm_hour = 3; now.tm_min = 4; now.tm_sec = 5;
    assert(DeviceControl::utcKey(now) == DeviceControl::dateKey(intermediate.valid_from));
    assert(!DeviceControl::current<Certificate>(nullptr, DeviceControl::utcKey(now)));
    assert(!DeviceControl::current(&leaf, 0));
    assert(!DeviceControl::current(&leaf, 20260102030404ULL));
    assert(DeviceControl::current(&leaf, DeviceControl::utcKey(now)));
    assert(DeviceControl::current(&leaf, 20270102030405ULL));
    assert(!DeviceControl::current(&leaf, 20270102030406ULL));
    WifiBridgeBinding::Record binding;
    binding.portHigh = 9443 >> 8; binding.portLow = 9443 & 255;
    std::strcpy(binding.hostname,"agent.example");
    std::strcpy(binding.ca,"private-ca");
    std::memset(binding.pin, 1, sizeof(binding.pin));
    Client client{&leaf, true, true, 1, 0};
    const uint64_t first = DeviceControl::dateKey(intermediate.valid_from);
    const uint64_t last = DeviceControl::dateKey(intermediate.valid_to);
    auto authenticated = [&]() {
        return DeviceControl::authenticate(client, 17, binding, first, last, [&] { return first; });
    };
    assert(!DeviceControl::authenticate(client, 17, binding, first, last, [] { return 0ULL; }));
    assert(client.calls == 0);
    assert(authenticated());
    client.trusted = false; assert(!authenticated()); // CA or hostname rejected
    client.trusted = true; client.readable = false; assert(!authenticated());
    client.readable = true; client.digest = 2; assert(!authenticated()); // different leaf on retry
    client.digest = 1; client.chain = nullptr; assert(!authenticated());
    client.chain = &leaf;
    int ticks = 0;
    assert(!DeviceControl::authenticate(client, 17, binding, first, last, [&] {
        return ++ticks == 1 ? last : last + 1; // expires during handshake
    }));
    leaf.valid_to.year = 2026;
    assert(!DeviceControl::current(&leaf, 20260901000000ULL));
    assert(!DeviceControl::authenticate(client, 17, binding, first, last, [] { return 20260901000000ULL; }));
}
