#pragma once
#include <WebSocketsClient.h>
#include <WiFiClientSecure.h>
#include <mbedtls/x509_crt.h>
#include "ws_auth_recovery.h"
#include "wifi_bridge_binding.h"
#include "../util/memory.h"

// arduinoWebSockets' verbose trace includes the entire Authorization header.
#ifndef NODEBUG_WEBSOCKETS
#error "AgentDeck requires WebSocket handshake logging to be disabled"
#endif

class AuthWebSocketsClient : public WebSocketsClient {
    // The network task closes the socket before freeing or replacing this record.
    const WifiBridgeBinding::Record* active = nullptr;

    static uint64_t utcNow() {
        const time_t now = time(nullptr);
        struct tm value{};
        return now > 0 && gmtime_r(&now, &value) ? DeviceControl::utcKey(value) : 0;
    }

public:
    WsAuthRecovery authentication;

    static bool parseAuthority(const WifiBridgeBinding::Record& record, uint64_t& start, uint64_t& end) {
        // One mbedTLS certificate context (bounded by a 2 KiB DER) on boot
        // or USB import, not on every retry. Save no permanent static DRAM.
        auto root = makeUniqueNoThrow<mbedtls_x509_crt>();
        if (!root) { Serial.println("[TLS] CA allocation failed"); return false; }
        mbedtls_x509_crt_init(root.get());
        auto cleanup = makeScopedCleanup([&] { mbedtls_x509_crt_free(root.get()); });
        if (mbedtls_x509_crt_parse(root.get(), reinterpret_cast<const unsigned char*>(record.ca),
                                   strlen(record.ca) + 1) != 0 || root->next) return false;
        start = DeviceControl::dateKey(root->valid_from);
        end = DeviceControl::dateKey(root->valid_to);
        return start && end >= start;
    }

    bool boundTo(const WifiBridgeBinding::Record* record) const {
        return active && active == record && _client.ssl && _client.isSSL &&
               authentication.permits({record->ip, record->port(), record->token},
                                      {active->ip, active->port(), active->token});
    }

    // The library's loop() creates and reconnects its own socket, then sends
    // the upgrade immediately. Own the connect step instead so every upgrade,
    // including retries, is sent only on the exact socket we just authenticated.
    bool connectPinned(const WifiBridgeBinding::Record& record, uint64_t start, uint64_t end) {
        IPAddress address;
        const auto now = utcNow();
        if (authentication.required || !record.valid() || !address.fromString(record.ip) ||
            !now || now < start || now > end) return false;
        // One SDK client per connection. WebSocketsClient assumes ownership
        // after the checks below and deletes it on disconnect.
        auto client = makeUniqueNoThrow<WiFiClientSecure>();
        if (!client) { Serial.println("[TLS] Client allocation failed"); return false; }
        client->setHandshakeTimeout(5);
#if ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0)
        client->setConnectionTimeout(WEBSOCKETS_TCP_TIMEOUT);
#else
        client->setTimeout(WEBSOCKETS_TCP_TIMEOUT / 1000);
#endif
        // Connect to the exact USB-provisioned address, with independent
        // SNI/hostname verification and a private trust anchor.
        if (!DeviceControl::authenticate(*client, address, record, start, end, utcNow)) return false;

        beginSslWithCA(record.hostname, record.port(), DeviceControl::path, record.ca, "");
        setExtraHeaders(""); // remove the library's default Origin: file://
        char header[sizeof("Bearer ") + DeviceControl::tokenLength];
        snprintf(header, sizeof(header), "Bearer %s", record.token);
        setAuthorization(header);
        if (_client.plainAuthorization != header || _client.cUrl != DeviceControl::path ||
            _host != record.hostname || _client.extraHeaders.length()) {
            setAuthorization("");
            return false;
        }
        _client.ssl = client.release();
        _client.tcp = _client.ssl;
        active = &record;
        connectedCb();
        setAuthorization("");
        return _client.ssl != nullptr;
    }

    void pollPinned() {
        if (!clientIsConnected(&_client)) return;
        handleClientData();
        // The parser may discard cCode on its next read (end of headers).
        authentication.httpStatus(_client.cCode);
        if (_client.status == WSC_CONNECTED) {
            handleHBPing();
            handleHBTimeout(&_client);
        }
    }

    void drop() {
        active = nullptr;
        disconnect();
        _CA_cert = nullptr;
    }

protected:
    void messageReceived(WSclient_t* client, WSopcode_t opcode, uint8_t* payload, size_t length, bool fin) override {
        if (opcode == WSop_close) authentication.closeFrame(payload, length);
        else WebSocketsClient::messageReceived(client, opcode, payload, length, fin);
    }
    void clientDisconnect(WSclient_t* client) override {
        authentication.httpStatus(client->cCode);
        WebSocketsClient::clientDisconnect(client, nullptr);
    }

private:
    // Prevent accidental use of the library's independent reconnect path.
    using WebSocketsClient::loop;
};
