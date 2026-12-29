#include <cassert>
#include <cstring>
#include <string>
#include "net/wifi_bridge_binding.h"

using WifiBridgeBinding::Read;
using Binding = WifiBridgeBinding::Record;
constexpr char credential[] = "addev1.0123456789abcdef0123456789abcdef."
    "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
constexpr char pin[] = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
constexpr char ca[] = "ZmFrZQ=="; // syntactic fixture only, TLS parses the certificate independently
int main() {
    Binding binding;
    assert(!binding.valid());
    assert(binding.assign("192.0.2.1", 9443, "deck.example", credential, ca, pin));
    assert(binding.valid() && binding.port() == 9443 && binding.pin[0] == 1 && binding.pin[31] == 239);
    assert(!std::strcmp(binding.ip,"192.0.2.1"));
    assert(!std::strcmp(binding.token,credential));
    assert(!std::strcmp(binding.ca, "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n"));
    const uint8_t v = WifiBridgeBinding::version;
    const size_t n = sizeof(binding);
    assert(WifiBridgeBinding::decode(Read::Ready,v,Read::Ready,binding,n)==Read::Ready);
    assert(WifiBridgeBinding::decode(Read::Missing,0,Read::Missing,binding,0)==Read::Missing);
    assert(WifiBridgeBinding::decode(Read::Ready,v,Read::Missing,binding,0)==Read::Unavailable);
    assert(WifiBridgeBinding::decode(Read::Missing,0,Read::Ready,binding,n)==Read::Unavailable);
    assert(WifiBridgeBinding::decode(Read::Unavailable,0,Read::Ready,binding,n)==Read::Unavailable);
    // Neither a legacy marker nor an interrupted replacement is usable.
    assert(WifiBridgeBinding::decode(Read::Ready,1,Read::Ready,binding,n)==Read::Unavailable);
    assert(WifiBridgeBinding::decode(Read::Ready,0,Read::Ready,binding,n)==Read::Unavailable);
    assert(WifiBridgeBinding::decode(Read::Ready,v,Read::Ready,binding,n-1)==Read::Unavailable);
    Binding restored;
    std::memcpy(&restored, &binding, n);
    assert(restored.valid() && restored.port() == 9443 && !std::strcmp(restored.ip, binding.ip) &&
           !std::strcmp(restored.hostname, binding.hostname) && !std::strcmp(restored.token, credential) &&
           !std::memcmp(restored.pin, binding.pin, sizeof(restored.pin)));
    restored.format = 1; assert(!restored.valid());
    restored = binding; std::memset(restored.ip, '1', sizeof(restored.ip)); assert(!restored.valid());
    restored = binding; std::memset(restored.hostname, 'a', sizeof(restored.hostname)); assert(!restored.valid());
    restored = binding; std::memset(restored.ca, 'A', sizeof(restored.ca)); assert(!restored.valid());
    restored = binding; restored.token[DeviceControl::tokenLength] = '0'; assert(!restored.valid());
    for (const char* ip : {"", "0.0.0.0", "127.0.0.1", "255.255.255.255", "192.0.2.256", "1.2.3", "1.2.3.4/x", "1.01.1.1"})
        assert(!restored.assign(ip,9443,"deck.example",credential,ca,pin));
    for (const char* host : {"", "-bad", "bad-", "bad..test", "bad\r\nHeader", "deck.example:443", "one/two"})
        assert(!restored.assign("192.0.2.1",9443,host,credential,ca,pin));
    for (int port : {0,443,9120,9121,9139})
        assert(!restored.assign("192.0.2.1",port,"deck.example",credential,ca,pin));
    for (const char* token : {"", "old-credential", "addev1.bad", "test\r\nX-A: 1"})
        assert(!restored.assign("192.0.2.1",9443,"deck.example",token,ca,pin));
    for (const char* bad : {"", "abc", "===a", "====", "evil\npem!", "AAAA\n-----END CERTIFICATE-----\n"})
        assert(!restored.assign("192.0.2.1",9443,"deck.example",credential,bad,pin));
    assert(!restored.assign("192.0.2.1",9443,"deck.example",credential,ca,"ffff"));
    assert(!restored.assign("192.0.2.1",9443,"deck.example",credential,ca,std::string(64, 'G').c_str()));
    assert(!restored.assign("192.0.2.1",9443,"deck.example",credential,std::string(2732,'A').c_str(),pin));
    assert(restored.assign("192.0.2.1",9443,"deck.example",credential,(std::string(2731,'A')+"=").c_str(),pin));
}
