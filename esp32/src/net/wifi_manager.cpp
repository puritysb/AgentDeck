#include "wifi_manager.h"
#include "mdns_discovery.h"
#include "wifi_cred_id_store.h"
#include "wifi_bridge_binding.h"
#include "state/agent_state.h"
#include <WiFi.h>
#include <WiFiManager.h>
#include <Preferences.h>
#include <esp_wifi.h>
#include <nvs.h>
#include "config.h"

// ESP32-P4 boards reach Wi-Fi through an ESP32-C6 running ESP-Hosted.
#if defined(BOARD_IPS10) || defined(BOARD_WAVESHARE_P4_86)
#define AGENTDECK_HOSTED_RADIO 1
#include <esp_netif_net_stack.h>
#include <lwip/netif.h>
#include "sta_netif_guard.h"
#endif

static WiFiManager wm;
static char ipBuf[16] = {0};
static bool portalActive = false;
static bool wifiWasConnected = false;
static bool radioParked = false;

// Daemon-provisioned store ("adwifi"). The namespace and the pairing-token key
// are board-agnostic — every board has to be able to remember its credential
// across a reboot (see `wifiSaveAuthToken`) — while the rest of the store stays
// with the two boards whose WiFi bring-up is power-sensitive.
namespace {
constexpr const char* WIFI_PREFS_NS = "adwifi";
constexpr const char* WIFI_PREFS_BRIDGE_TOKEN = "bridge_token";
constexpr const char* WIFI_PREFS_BRIDGE_IP = "bridge_ip";
constexpr const char* WIFI_PREFS_BRIDGE_PORT = "bridge_port";
constexpr const char* WIFI_PREFS_BINDING = "pair_binding";
constexpr const char* WIFI_PREFS_BINDING_MARKER = "pair_bound";
using BridgeBinding = WifiBridgeBinding::Record<sizeof(g_state.bridgeIp),sizeof(g_state.authToken)>;
bool pairingStoreUnavailable = false;
WifiBridgeBinding::Read readBridgeBinding(BridgeBinding& binding) {
    nvs_handle_t handle;
    const esp_err_t opened = nvs_open(WIFI_PREFS_NS,NVS_READONLY,&handle);
    if (opened == ESP_ERR_NVS_NOT_FOUND) return WifiBridgeBinding::Read::Missing;
    if (opened != ESP_OK) return WifiBridgeBinding::Read::Unavailable;
    uint8_t marker=0;
    const auto mark=nvs_get_u8(handle,WIFI_PREFS_BINDING_MARKER,&marker);
    size_t bytes = sizeof(binding.bytes);
    const esp_err_t read = nvs_get_blob(handle,WIFI_PREFS_BINDING,binding.bytes,&bytes);
    nvs_close(handle);
    const auto status=[](esp_err_t value) { return value == ESP_OK ? WifiBridgeBinding::Read::Ready : value == ESP_ERR_NVS_NOT_FOUND ? WifiBridgeBinding::Read::Missing : WifiBridgeBinding::Read::Unavailable; };
    return WifiBridgeBinding::decode(status(mark),marker,status(read),binding,bytes);
}
// Which provision the stored credentials came from (net/wifi_cred_id_store.h).
// Board-agnostic like the token: every board reports it.
constexpr const char* WIFI_PREFS_CRED_ID = "cred_id";

struct PrefsCredIdBackend {
    bool load(char* out, size_t outLen) {
        // Plain nvs, not Preferences: this runs on every device_info, and
        // Preferences logs an error for a missing namespace or key, which is
        // what a board that was never provisioned has.
        nvs_handle_t handle;
        if (nvs_open(WIFI_PREFS_NS, NVS_READONLY, &handle) != ESP_OK) return false;
        size_t len = outLen;
        const bool found = nvs_get_str(handle, WIFI_PREFS_CRED_ID, out, &len) == ESP_OK;
        nvs_close(handle);
        return found;
    }
    bool save(const char* id) {
        Preferences prefs;
        if (!prefs.begin(WIFI_PREFS_NS, false)) {
            Serial.println("[WiFi] Credential id save failed: Preferences open failed");
            return false;
        }
        const bool ok = id[0] == '\0'
            ? (!prefs.isKey(WIFI_PREFS_CRED_ID) || prefs.remove(WIFI_PREFS_CRED_ID))
            : prefs.putString(WIFI_PREFS_CRED_ID, id) > 0;
        prefs.end();
        if (!ok) Serial.println("[WiFi] Credential id save failed");
        return ok;
    }
};
// Stateless, so each call site builds a temporary: nothing in static DRAM.
using CredIdStore = WifiCredId::Store<PrefsCredIdBackend>;
}  // namespace

#if defined(BOARD_IPS10) || defined(BOARD_T_DISPLAY_PRO) || \
    defined(BOARD_NM_EPD_420) || defined(BOARD_LILYGO_EPD47)
#define AGENTDECK_PERSISTED_WIFI 1
#endif

#if defined(BOARD_IPS10) || defined(BOARD_NM_EPD_420) || defined(BOARD_LILYGO_EPD47)
#define AGENTDECK_USB_PROVISIONED_WIFI_BOOT 1
#endif

#if defined(AGENTDECK_PERSISTED_WIFI)
// The credential/endpoint keys owned by IPS10 (hosted C6 radio) and the
// T-Display-S3-Pro strip (WiFi join concurrent with display bring-up tripped
// the brownout detector on the camera unit, 2026-07-27).
namespace {
constexpr const char* WIFI_PREFS_SSID = "ssid";
constexpr const char* WIFI_PREFS_PASSWORD = "password";
constexpr size_t IPS10_SSID_MAX = 64;
constexpr size_t IPS10_PASSWORD_MAX = 128;

bool loadIps10ProvisionedWifi(char* ssid, size_t ssidLen, char* password, size_t passwordLen) {
    if (!ssid || !password || ssidLen == 0 || passwordLen == 0) return false;
    ssid[0] = '\0';
    password[0] = '\0';

    Preferences prefs;
    if (!prefs.begin(WIFI_PREFS_NS, true)) return false;
    size_t ssidBytes = prefs.getString(WIFI_PREFS_SSID, ssid, ssidLen);
    size_t passwordBytes = prefs.getString(WIFI_PREFS_PASSWORD, password, passwordLen);
    prefs.end();

    ssid[ssidLen - 1] = '\0';
    password[passwordLen - 1] = '\0';
    return ssidBytes > 0 && passwordBytes > 0 && ssid[0] != '\0' && password[0] != '\0';
}

bool saveIps10ProvisionedWifi(const char* ssid, const char* password) {
    if (!ssid || !password || ssid[0] == '\0' || password[0] == '\0') return false;

    Preferences prefs;
    if (!prefs.begin(WIFI_PREFS_NS, false)) {
        Serial.println("[WiFi] IPS10 credential save failed: Preferences open failed");
        return false;
    }
    const bool ssidSaved = prefs.putString(WIFI_PREFS_SSID, ssid) > 0;
    const bool passwordSaved = prefs.putString(WIFI_PREFS_PASSWORD, password) > 0;
    prefs.end();
    return ssidSaved && passwordSaved;
}

// The adwifi store is what these boards join first, so it is what the
// credential id describes. `credId` == nullptr: a re-join, id left alone.
// False when nothing was saved, including when the old id could not be
// cleared first.
bool saveProvisionedWifi(const char* ssid, const char* password, const char* credId) {
    if (!CredIdStore().beforeWrite(credId)) {
        Serial.println("[WiFi] Credential id not cleared — credentials not saved");
        return false;
    }
    const bool saved = saveIps10ProvisionedWifi(ssid, password);
    CredIdStore().afterWrite(credId, saved);
    return saved;
}
}  // namespace
#endif

// Every WIFI_OFF goes through here. On Arduino 3 it destroys the default
// netifs, and the mDNS responder must be gone before they are
// (mdns_discovery.cpp).
static void radioOff() {
    Net::mdnsStop();
    WiFi.mode(WIFI_OFF);
}

#if defined(AGENTDECK_HOSTED_RADIO)
namespace {
// The radio side of net/sta_netif_guard.h.
struct HostedStation {
    static bool added() {
        const auto* n = static_cast<const struct netif*>(esp_netif_get_netif_impl(WiFi.STA.netif()));
        return n != nullptr && n->input != nullptr;
    }
    // Arduino sets this bit from its own STA_START handler, which runs after IDF's.
    static bool startHandled() { return WiFi.STA.started(); }
    static bool finishStart() {
        uint8_t mac[6];
        if (esp_wifi_get_mac(WIFI_IF_STA, mac) != ESP_OK) return false;
        esp_netif_t* sta = WiFi.STA.netif();
        esp_netif_set_mac(sta, mac);
        esp_netif_action_start(sta, WIFI_EVENT, WIFI_EVENT_STA_START, nullptr);
        return true;
    }
    static void sleep(uint32_t ms) { delay(ms); }
};
}  // namespace
#endif

// Turn the radio on as a station. False only on the ESP32-P4 boards, when their
// C6 did not bring it up: joining anyway crashes the board (#920).
static bool startStation() {
    bool on = WiFi.mode(WIFI_STA);
#if defined(AGENTDECK_HOSTED_RADIO)
    if (!on) on = WiFi.mode(WIFI_STA);  // one lost reply does not mean a dead C6
#endif
    // Disable modem power-save: with PS on, classic ESP32 WiFi stalls periodically
    // (TCP connect timeouts, resets, WS drops within seconds of connecting).
    WiFi.setSleep(false);
#if defined(AGENTDECK_HOSTED_RADIO)
    HostedStation station;
    if (!on || !StaNetif::ready(station)) {
        Serial.println("[WiFi] The C6 radio did not start. Wi-Fi stays off; USB still works. "
                       "Check the ESP-Hosted versions (docs/esp32.md)");
        return false;
    }
#else
    (void)on;
#endif
    return true;
}

namespace Net {

void wifiInit() {
    if (!startStation()) {
        portalActive = false;
        return;
    }

    // Non-blocking portal mode: if no saved credentials, starts AP
    // but returns immediately so serial can still work
    wm.setConfigPortalBlocking(false);
    wm.setConnectTimeout(8);
    wm.setConfigPortalTimeout(0);  // Portal stays open until configured
    wm.setTitle("AgentDeck");
    // Firmware updates use the paired daemon WS protocol, not the portal's HTTP updater.
    // Fixed stack pointers at initialization; WiFiManager retains menu IDs, not this array.
    const char* portalMenu[] = {"wifi", "info", "exit"};
    wm.setMenu(portalMenu, static_cast<uint8_t>(sizeof(portalMenu) / sizeof(portalMenu[0])));
    wm.setShowInfoUpdate(false);
    // Credentials typed into the portal do not come from a provision. Fires
    // on the portal's save, before WiFiManager writes them.
    wm.setPreSaveConfigCallback([]() { CredIdStore().forget(); });

#if defined(AGENTDECK_USB_PROVISIONED_WIFI_BOOT)
    // USB-provisioned boards do not broadcast a captive portal. On IPS10 that
    // avoids hosted-C6 power/reset pressure; on pull e-ink it avoids burning a
    // battery while nobody is looking and bypasses WiFiManager's asynchronous
    // callback race on Arduino 3. Connect saved daemon credentials if present,
    // otherwise leave the radio off until USB provisioning.
    wm.setEnableConfigPortal(false);
    // Cold-path stack buffers: bounded to WiFi SSID/password limits and discarded
    // before the render loop. Avoid Arduino String heap churn on IPS10 boot.
    char savedSsid[IPS10_SSID_MAX] = {0};
    char savedPassword[IPS10_PASSWORD_MAX] = {0};
#if defined(AGENTDECK_DEFER_BOOT_WIFI_JOIN)
    // Boot parked. The network task's RadioPark decision restores the radio
    // (joining these saved credentials) only if USB serial stays silent past
    // the boot grace — a desk unit on USB never spends the association, and
    // the network task is not blocked for the 10 s connect timeout before it
    // has polled serial once.
    portalActive = false;
    radioParked = true;
    radioOff();
    Serial.printf("[WiFi] Boot join deferred to the serial verdict (saved creds: %s)\n",
                  loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword,
                                           sizeof(savedPassword)) ? "yes" : "no");
    return;
#endif
    if (loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword, sizeof(savedPassword))) {
        Serial.printf("[WiFi] Saved daemon credentials found: SSID=%s\n", savedSsid);
        if (wifiConnectWith(savedSsid, savedPassword)) {
            return;
        }
        Serial.println("[WiFi] Saved daemon credentials failed");
    }
#if defined(BOARD_IPS10)
    if (wm.autoConnect()) {            // tries saved creds only; false if none/unreachable
        IPAddress ip = WiFi.localIP();
        snprintf(ipBuf, sizeof(ipBuf), "%d.%d.%d.%d", ip[0], ip[1], ip[2], ip[3]);
        Serial.printf("[WiFi] Connected: %s\n", ipBuf);
        configTzTime("UTC", "pool.ntp.org", "time.google.com");
        Serial.println("[WiFi] NTP sync started (UTC)");
        wifiWasConnected = true;
        portalActive = false;
        return;
    }
#endif
    Serial.println("[WiFi] No saved creds — radio OFF (no AP portal; provision via daemon)");
    portalActive = false;
    radioOff();
    return;
#endif

#if defined(BOARD_T_DISPLAY_PRO)
    // Never join during boot bring-up: WiFi association concurrent with the
    // display/backlight init browned out the 3.3 V rail on the camera unit
    // (E BOD reboot loop, 2026-07-27 — a self-sustaining crash cycle, since
    // every reboot retried the join). The radio stays OFF here; the deferred
    // join in networkTask brings WiFi up only once USB serial has had its
    // chance and stayed silent (wall/battery deployments), and never on a
    // brownout-reset boot. No SoftAP portal on this board either — it is
    // daemon-provisioned like the IPS10.
    wm.setEnableConfigPortal(false);
    portalActive = false;
    radioOff();
    Serial.println("[WiFi] Boot join deferred — radio off until the serial verdict");
    return;
#endif

    // Try auto-connect with saved credentials
    if (wm.autoConnect(AP_SSID)) {
        IPAddress ip = WiFi.localIP();
        snprintf(ipBuf, sizeof(ipBuf), "%d.%d.%d.%d", ip[0], ip[1], ip[2], ip[3]);
        Serial.printf("[WiFi] Connected: %s\n", ipBuf);
        // Sync NTP so time(nullptr) works for reset time parsing
        configTzTime("UTC", "pool.ntp.org", "time.google.com");
        Serial.println("[WiFi] NTP sync started (UTC)");
        wifiWasConnected = true;
        portalActive = false;
    } else {
        if (wm.getWiFiIsSaved()) {
            // Saved credentials that did not join now (AP down, out of range)
            // are still the ones the id describes.
            Serial.printf("[WiFi] Saved network unreachable — AP portal active: %s\n", AP_SSID);
        } else {
            Serial.printf("[WiFi] No saved credentials — AP portal active: %s\n", AP_SSID);
            CredIdStore().forget();  // nothing stored for an id to describe
        }
        Serial.println("[WiFi] Connect to AP and visit 192.168.4.1 to configure");
        portalActive = true;
    }
}

void wifiLoop() {
    if (portalActive) {
        wm.process();

        // Check if user configured WiFi via portal
        if (WiFi.isConnected() && !wifiWasConnected) {
            IPAddress ip = WiFi.localIP();
            snprintf(ipBuf, sizeof(ipBuf), "%d.%d.%d.%d", ip[0], ip[1], ip[2], ip[3]);
            Serial.printf("[WiFi] Connected via portal: %s\n", ipBuf);
            configTzTime("UTC", "pool.ntp.org", "time.google.com");
            Serial.println("[WiFi] NTP sync started (UTC)");
            wifiWasConnected = true;
            portalActive = false;
        }
    }
}

bool wifiConnected() {
    return WiFi.isConnected();
}

bool wifiConfigured() {
    if (WiFi.SSID().length() > 0) return true;
#if defined(AGENTDECK_PERSISTED_WIFI)
    // Deferred-save provisions count as configured — this is what stops the
    // daemon's auto-provision from re-sending credentials every identify.
    char savedSsid[IPS10_SSID_MAX] = {0};
    char savedPassword[IPS10_PASSWORD_MAX] = {0};
    return loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword, sizeof(savedPassword));
#else
    return false;
#endif
}

void wifiSetRadioParked(bool parked) {
    if (parked) {
        radioParked = true;
        wifiWasConnected = false;
#if defined(BOARD_IPS10) || defined(BOARD_WAVESHARE_P4_86)
        // ESP32-P4 reaches WiFi through an ESP32-C6 running ESP-Hosted over
        // SDIO. WiFi.mode(WIFI_OFF) tears that transport down all the way
        // through hostedDeinitWiFi(). If a final RX packet is still in flight,
        // the C6 can enqueue into buffers that the P4 just destroyed and trip
        // sdio_rx_get_buffer/sdio_push_data_to_queue assertions.
        //
        // A serial-primary P4 only needs network traffic quiesced; it does
        // not need the hosted transport destroyed. Disassociate the STA while
        // leaving ESP-Hosted initialized. radioParked suppresses mDNS/WS work
        // in main.cpp, so the disconnected link stays quiet until USB drops.
        Net::mdnsStop();
        if (WiFi.getMode() != WIFI_OFF && WiFi.isConnected()) {
            // WiFiSTAClass takes (wifioff, eraseap, timeoutLength). The
            // two-argument form would convert the timeout into eraseap=true.
            if (!WiFi.disconnect(false, false, 1000)) {
                Serial.println("[WiFi] P4 STA quiesce timed out; hosted transport kept alive");
            }
        }
#else
        radioOff();
#endif
    } else {
        radioParked = false;
#if !defined(BOARD_IPS10)
        if (!startStation()) return;
        // SNTP retries on its own once the association lands. A board that
        // booted parked has never started it, and WebSocket usage frames carry
        // ISO reset times that only render against a synced clock.
        configTzTime("UTC", "pool.ntp.org", "time.google.com");
#if defined(AGENTDECK_PERSISTED_WIFI)
        // A provision deferred while parked lives only in the "adwifi" store,
        // not in the WiFi driver's own NVS config that reconnect() replays.
        {
            char savedSsid[IPS10_SSID_MAX] = {0};
            char savedPassword[IPS10_PASSWORD_MAX] = {0};
            if (loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword,
                                         sizeof(savedPassword))) {
                WiFi.persistent(true);
                WiFi.begin(savedSsid, savedPassword);
                return;
            }
        }
#endif
#if defined(AGENTDECK_DEFER_BOOT_WIFI_JOIN)
        // Never provisioned: nothing to join, so do not leave an idle STA
        // powered. The next wifi_provision brings the radio up itself.
        if (WiFi.SSID().length() == 0) {
            radioOff();
            return;
        }
#endif
#else
        // ESP-Hosted does not reliably reconnect from WIFI_OFF with a bare
        // WiFi.reconnect(). Normally the IPS10 transport remained initialized
        // while parked; startStation() is then a harmless no-op. It also covers
        // the cold boot path where no saved credentials caused wifiInit() to
        // turn the transport fully off.
        if (!startStation()) return;
        char savedSsid[IPS10_SSID_MAX] = {0};
        char savedPassword[IPS10_PASSWORD_MAX] = {0};
        if (loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword, sizeof(savedPassword))) {
            if (!wifiConnectWith(savedSsid, savedPassword)) {
                Serial.println("[WiFi] IPS10 radio restored but saved credentials failed");
            }
            return;
        }
#endif
        WiFi.reconnect();
    }
}

bool wifiRadioParked() {
    return radioParked;
}

bool wifiConnectWith(const char* ssid, const char* password, const char* credId, bool* refused) {
    if (refused) *refused = false;
#if !defined(AGENTDECK_PERSISTED_WIFI)
    // The driver's own NVS config is what this board rejoins, so it is what
    // the credential id describes (net/wifi_cred_id_store.h has the order).
    // Refused before the radio is touched: a parked radio stays parked.
    if (!CredIdStore().beforeWrite(credId)) {
        Serial.println("[WiFi] Credential id not cleared — credentials not written");
        if (refused) *refused = true;
        return false;
    }
#endif
    Serial.printf("[WiFi] Connecting to %s...\n", ssid);

    // IPS10 may have turned the hosted C6 radio fully off when no saved creds
    // existed at boot. Re-enter STA mode explicitly before a daemon provision.
    radioParked = false;
    if (!startStation()) return false;

    // Disconnect from current network (if any)
    WiFi.disconnect(false);
    delay(100);

    // Daemon provisioning must survive restart/OTA; WiFi.begin only writes
    // credentials to flash when persistent mode is enabled.
    WiFi.persistent(true);
#if defined(AGENTDECK_PERSISTED_WIFI)
    WiFi.begin(ssid, password);
#else
    // persistent() is read only when the driver starts, and WiFiManager
    // leaves it false: a radio restarted after a portal join (park, unpark)
    // keeps its config in RAM. Set the storage on the running driver.
    const bool flashStorage = esp_wifi_set_storage(WIFI_STORAGE_FLASH) == ESP_OK;
    const bool begun = WiFi.begin(ssid, password) != WL_CONNECT_FAILED;
    // Written now, whether or not the join below succeeds.
    CredIdStore().afterWrite(credId, flashStorage && begun);
#endif

    // Wait up to 10 seconds for connection
    uint32_t start = millis();
    while (!WiFi.isConnected() && (millis() - start < 10000)) {
        delay(250);
    }

    if (WiFi.isConnected()) {
        IPAddress ip = WiFi.localIP();
        snprintf(ipBuf, sizeof(ipBuf), "%d.%d.%d.%d", ip[0], ip[1], ip[2], ip[3]);
        Serial.printf("[WiFi] Connected via provision: %s\n", ipBuf);
        // Start NTP
        configTzTime("UTC", "pool.ntp.org", "time.google.com");
        Serial.println("[WiFi] NTP sync started (UTC)");
        wifiWasConnected = true;
        portalActive = false;
#if defined(AGENTDECK_PERSISTED_WIFI)
        saveProvisionedWifi(ssid, password, credId);
#endif
        return true;
    }

    Serial.printf("[WiFi] Failed to connect to %s\n", ssid);
    return false;
}

bool wifiSaveProvisionedCredentials(const char* ssid, const char* password, const char* credId) {
#if defined(AGENTDECK_PERSISTED_WIFI)
    return saveProvisionedWifi(ssid, password, credId);
#else
    (void)ssid;
    (void)password;
    (void)credId;
    return false;
#endif
}

bool wifiLoadCredId(char* out, size_t outLen) {
    if (!out || outLen == 0) return false;
    CredIdStore().load(out, outLen);
    return out[0] != '\0';
}

#if defined(BOARD_T_DISPLAY_PRO)
bool wifiTryDeferredJoin() {
    // Called from networkTask once serial has had its chance and stayed
    // silent. Blocking for up to the connect timeout — acceptable, since a
    // dead serial link means nothing else is being serviced.
    if (WiFi.getMode() == WIFI_OFF) {
        WiFi.mode(WIFI_STA);
        WiFi.setSleep(false);
    }
    char savedSsid[IPS10_SSID_MAX] = {0};
    char savedPassword[IPS10_PASSWORD_MAX] = {0};
    if (loadIps10ProvisionedWifi(savedSsid, sizeof(savedSsid), savedPassword, sizeof(savedPassword))) {
        Serial.printf("[WiFi] Deferred join: daemon credentials for %s\n", savedSsid);
        if (wifiConnectWith(savedSsid, savedPassword)) return true;
    }
    if (wm.autoConnect()) {  // legacy WiFiManager storage (pre-adwifi provisions)
        IPAddress ip = WiFi.localIP();
        snprintf(ipBuf, sizeof(ipBuf), "%d.%d.%d.%d", ip[0], ip[1], ip[2], ip[3]);
        Serial.printf("[WiFi] Deferred join connected: %s\n", ipBuf);
        configTzTime("UTC", "pool.ntp.org", "time.google.com");
        wifiWasConnected = true;
        portalActive = false;
        return true;
    }
    // Nothing to join (or AP unreachable) — back to radio-off quiet.
    radioOff();
    return false;
}
#endif

void wifiSaveAuthToken(const char* token) {
    // A caller with no token to offer must not be able to erase the one this
    // board was provisioned with. Endpoint self-heal (DHCP drift) legitimately
    // rewrites ip/port while knowing nothing about credentials, and discovery
    // stopped carrying the token entirely in GitHub #145 — so an empty
    // argument means "leave it alone", never "clear it". Only provisioning,
    // which is handed a real token, replaces it.
    if (!token || token[0] == '\0') return;

    Preferences prefs;
    if (!prefs.begin(WIFI_PREFS_NS, false)) {
        Serial.println("[WiFi] Auth token save failed: Preferences open failed");
        return;
    }
    prefs.putString(WIFI_PREFS_BRIDGE_TOKEN, token);
    prefs.end();
}

bool wifiLoadAuthToken(char* token, size_t tokenLen) {
    if (!token || !tokenLen) return false;
    token[0] = '\0';
    BridgeBinding binding;
    const auto status = readBridgeBinding(binding);
    if (status == WifiBridgeBinding::Read::Unavailable) { pairingStoreUnavailable=true; return false; }
    if (status == WifiBridgeBinding::Read::Ready) {
        if (strlen(binding.token()) >= tokenLen) { pairingStoreUnavailable=true; return false; }
        snprintf(token,tokenLen,"%s",binding.token()); return token[0] != '\0';
    }
    // Unfenced legacy token, used only to detect a missing endpoint at startup.
    nvs_handle_t handle;
    const auto opened=nvs_open(WIFI_PREFS_NS,NVS_READONLY,&handle);
    if (opened == ESP_ERR_NVS_NOT_FOUND) return false;
    if (opened != ESP_OK) { pairingStoreUnavailable=true; return false; }
    size_t size=tokenLen; const auto read=nvs_get_str(handle,WIFI_PREFS_BRIDGE_TOKEN,token,&size); nvs_close(handle);
    if (read != ESP_OK) { token[0]='\0'; if (read != ESP_ERR_NVS_NOT_FOUND) pairingStoreUnavailable=true; return false; }
    return token[0] != '\0';
}

bool wifiSaveProvisionedBridge(const char* ip, uint16_t port, const char* token) {
    BridgeBinding binding;
    if (!binding.assign(ip,port,token)) return false;
    BridgeBinding existing;
    if (readBridgeBinding(existing) == WifiBridgeBinding::Read::Ready && memcmp(existing.bytes,binding.bytes,sizeof(binding.bytes)) == 0) return true;
    nvs_handle_t handle;
    if (nvs_open(WIFI_PREFS_NS,NVS_READWRITE,&handle) != ESP_OK) return false;
    // Persist the fence first. Interrupted or missing snapshots must never
    // resurrect separate legacy token/endpoint keys after this upgrade.
    bool saved=nvs_set_u8(handle,WIFI_PREFS_BINDING_MARKER,1) == ESP_OK && nvs_commit(handle) == ESP_OK;
    if (saved) saved=nvs_set_blob(handle,WIFI_PREFS_BINDING,binding.bytes,sizeof(binding.bytes)) == ESP_OK;
    if (saved) saved=nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    if (!saved) { Serial.println("[WiFi] Pairing binding not saved"); return false; }
    pairingStoreUnavailable=false;
    // Compatibility mirrors follow the authoritative atomic blob, never lead it.
    wifiSaveAuthToken(token);
    return true;
}

bool wifiLoadProvisionedBridge(char* ip, size_t ipLen, uint16_t* port, char* token, size_t tokenLen) {
    if (!ip || !port || !token || !ipLen || !tokenLen) return false;
    ip[0]='\0';token[0]='\0';*port=0;
    BridgeBinding binding;
    auto status=readBridgeBinding(binding);
    if (status == WifiBridgeBinding::Read::Unavailable) { pairingStoreUnavailable=true; return false; }
    if (status == WifiBridgeBinding::Read::Missing) {
        // Migrate an older complete endpoint/token tuple once. Missing endpoint
        // plus a remembered token stays unbound and needs trusted provisioning.
        nvs_handle_t handle;
        const auto opened=nvs_open(WIFI_PREFS_NS,NVS_READONLY,&handle);
        if (opened == ESP_ERR_NVS_NOT_FOUND) return false;
        if (opened != ESP_OK) { pairingStoreUnavailable=true; return false; }
        char oldIp[sizeof(g_state.bridgeIp)]={},oldToken[sizeof(g_state.authToken)]={};
        size_t hostBytes=sizeof(oldIp),tokenBytes=sizeof(oldToken);uint16_t oldPort=0;
        const auto host=nvs_get_str(handle,WIFI_PREFS_BRIDGE_IP,oldIp,&hostBytes);
        const auto endpoint=nvs_get_u16(handle,WIFI_PREFS_BRIDGE_PORT,&oldPort);
        const auto credential=nvs_get_str(handle,WIFI_PREFS_BRIDGE_TOKEN,oldToken,&tokenBytes);
        nvs_close(handle);
        if ((host != ESP_OK && host != ESP_ERR_NVS_NOT_FOUND) || (endpoint != ESP_OK && endpoint != ESP_ERR_NVS_NOT_FOUND) || (credential != ESP_OK && credential != ESP_ERR_NVS_NOT_FOUND)) { pairingStoreUnavailable=true; return false; }
        if (host != ESP_OK || endpoint != ESP_OK || !binding.assign(oldIp,oldPort,oldToken)) return false;
        if (!wifiSaveProvisionedBridge(binding.ip(),binding.port(),binding.token())) { pairingStoreUnavailable=true; return false; }
    }
    if (strlen(binding.ip()) >= ipLen || strlen(binding.token()) >= tokenLen) { pairingStoreUnavailable=true; return false; }
    snprintf(ip,ipLen,"%s",binding.ip());snprintf(token,tokenLen,"%s",binding.token());*port=binding.port();
    return true;
}

bool wifiPairingStoreUnavailable() { return pairingStoreUnavailable; }

void wifiReset() {
    CredIdStore().forget();  // before the credentials it describes are erased
    Net::mdnsStop();  // resetSettings() turns WiFi off on its way to the restart
    wm.resetSettings();
    ESP.restart();
}

const char* wifiLocalIP() {
    return ipBuf;
}

int wifiRssiDbm() {
    return WiFi.RSSI();
}

}  // namespace Net
