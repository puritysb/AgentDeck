#include <cassert>
#include <string>
#include "net/ota_reply.h"

namespace {
bool wifi, serial;
std::string writes;
constexpr char ack[] = R"({"type":"esp32_ota_ack","stage":"chunk"})";
}

namespace Net {
bool wsConnected() { return wifi; }
bool serialConnected() { return serial; }
void wsSend(const char* frame) {
    assert(std::string(frame) == ack);
    writes += 'W';
}
void serialWriteJsonLine(const char* frame, SerialLine kind) {
    assert(std::string(frame) == ack && kind == SerialLine::Normal);
    writes += 'S';
}
}

int main() {
    // The host has released the USB port so the radio can wake for OTA.
    wifi = true;
    for (int i = 0; i < 64; ++i) Net::sendOtaReply(ack);
    assert(writes == std::string(64, 'W'));

    writes.clear();
    serial = true;
    Net::sendOtaReply(ack);
    assert(writes == "WS");  // no USB backpressure ahead of the network ACK
    wifi = false;
    Net::sendOtaReply(ack);
    assert(writes == "WSS");
    serial = false;
    Net::sendOtaReply(ack);
    assert(writes == "WSS");
}
