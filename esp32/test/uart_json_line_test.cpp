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

int main() {
    LoggingUart uart;
    std::string frame = R"({"type":"device_info","pad":")" + std::string(900, 'x') + R"("})";
    std::string buffer = frame;
    buffer.append("\0!", 2);
    Net::writeUartJsonLine(uart, buffer.data());
    assert(uart.output == frame + "\n[Conn] overlay status=1\n");
    assert(buffer == frame + std::string("\0!", 2));
}
