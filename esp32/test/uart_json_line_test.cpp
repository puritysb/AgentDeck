#include "net/uart_json_line.h"
#include <cassert>
#include <string>

struct LoggingUart {
    std::string output;
    void write(const uint8_t* bytes, size_t length) {
        output.append(reinterpret_cast<const char*>(bytes), length);
        // Another task gets the UART immediately after every write.
        output += "[Conn] overlay status=1\n";
    }
};

struct BufferedUart {
    std::string output;
    size_t pending = 0;
    size_t drains = 0;
    void write(const uint8_t* bytes, size_t length) {
        assert(length && pending + length <= 32);
        pending += length;
        output.append(reinterpret_cast<const char*>(bytes), length);
    }
    void drain(uint32_t ms) {
        assert(ms >= 5 && pending == (drains ? 32 : 1));
        pending = 0;
        ++drains;
    }
};

int main() {
    LoggingUart uart;
    std::string frame = R"({"type":"device_info","pad":")" + std::string(900, 'x') + R"("})";
    std::string buffer = frame;
    buffer.append("\0!", 2);
    Net::writeUartJsonLine(uart, buffer.data());
    assert(uart.output == frame + "\n[Conn] overlay status=1\n");
    assert(buffer == frame + std::string("\0!", 2));

    // A terminator exactly on a chunk boundary must neither be lost nor
    // followed by another drain. Include grown device_info frames too.
    for (size_t n : {0, 1, 30, 31, 32, 33, 63, 64, 831, 832, 896, 1100}) {
        BufferedUart port;
        const std::string stale(32, '!');
        port.output = stale;
        std::string text(n, 'x');
        text.append("\0!", 2);
        const std::string original = text;
        Net::writeTc001JsonLine(port, text.data(), [&](uint32_t ms) { port.drain(ms); });
        assert(port.output == stale + "\n" + std::string(n, 'x') + "\n");
        assert(port.drains == 1 + n / 32 && port.pending != 0);
        assert(text == original);
    }
}
