#if os(macOS)
// ESP32Serial.swift — USB serial communication with ESP32 devices
// Ported from bridge/src/esp32-serial.ts

import Foundation
import Darwin
import IOKit
import IOKit.serial
import os

/// Thread-safe token to signal read threads to stop.
/// Shared between actor (invalidate) and read dispatch queue (check).
final class ReadToken: @unchecked Sendable {
    private let lock = NSLock()
    private var _active = true
    var isActive: Bool { lock.withLock { _active } }
    func invalidate() { lock.withLock { _active = false } }
}

/// Thread-safe cancellation marker for blocking serial open/config attempts.
final class OpenAttemptToken: @unchecked Sendable {
    private let lock = NSLock()
    private var _active = true
    var isActive: Bool { lock.withLock { _active } }
    func invalidate() { lock.withLock { _active = false } }
}

final class SerialStatusShadow: @unchecked Sendable {
    private let lock = NSLock()
    private var value: [String: Any] = ["available": true, "connections": [] as [Any]]

    func update(_ next: [String: Any]) {
        lock.withLock { value = next }
    }

    func snapshot() -> [String: Any] {
        lock.withLock { value }
    }
}

/// Manages USB serial connections to ESP32 devices (CH340/CP210x/native USB).
/// Newline-delimited JSON protocol, heartbeat, WiFi provisioning.
actor ESP32Serial {
    // Port detection patterns
    private static let portPatterns: [NSRegularExpression] = {
        ["/dev/cu\\.usbserial-\\d+", "/dev/cu\\.wchusbserial\\d+", "/dev/cu\\.usbmodem\\d+"].compactMap {
            try? NSRegularExpression(pattern: $0)
        }
    }()
    private static let excludePatterns = ["Bluetooth", "WLAN"]

    /// USB vendor IDs of the serial bridges AgentDeck boards use: Espressif
    /// native USB (0x303A), WCH CH340/CH9102 (0x1A86), Silicon Labs CP210x
    /// (0x10C4), Seeed XIAO (0x2886). macOS names every CDC-ACM device `cu.usbmodem…`, so the
    /// patterns above also match third-party hardware — an LG monitor's "USB
    /// Controls" interface (0x043E, `cu.usbmodem807NT…`) resets its
    /// USB-C/DisplayPort link after a few KB of JSON, re-enumerates and is
    /// reopened on the next poll. A port whose vendor is known and not listed
    /// is never opened; an unresolved vendor keeps the pattern-only behavior.
    /// Generated from shared `ESP32_USB_VENDOR_IDS`.
    // ESP32-USB-VENDORS:BEGIN (generated from shared/src/esp32-boards.ts)
    static let esp32USBVendorIDs: Set<Int> = [0x303a, 0x1a86, 0x10c4, 0x2886]
    // ESP32-USB-VENDORS:END

    static func isAllowedSerialVendor(_ vendorID: Int?) -> Bool {
        guard let vendorID else { return true }
        return esp32USBVendorIDs.contains(vendorID)
    }

    struct DetectedPort: Equatable, Sendable {
        let path: String
        var registryID: UInt64? = nil

        var isNativeCDC: Bool { path.hasPrefix("/dev/cu.usbmodem") }
    }

    /// Serial modules are recreated when the Swift daemon rebinds. Keep failed
    /// attachments for the lifetime of the host app, independently of any open
    /// file descriptors or daemon port.
    final class UnidentifiedCDCPorts: Sendable {
        private let rejected = OSAllocatedUnfairLock(initialState: [String: DetectedPort]())

        func record(_ port: DetectedPort) {
            rejected.withLock { $0[port.path] = port }
        }

        func eligiblePorts(_ detected: [DetectedPort]) -> [DetectedPort] {
            rejected.withLock { rejected in
                guard !rejected.isEmpty else { return detected }
                let byPath = Dictionary(uniqueKeysWithValues: detected.map { ($0.path, $0) })
                rejected = rejected.filter { path, previous in
                    guard let current = byPath[path] else { return false }
                    // A quick replug can reuse the path between polls. If the
                    // registry ID is unavailable, wait for observed removal.
                    guard let previousID = previous.registryID, let currentID = current.registryID else {
                        return true
                    }
                    return previousID == currentID
                }
                return detected.filter { rejected[$0.path] == nil }
            }
        }
    }

    struct SerialConnection: Identifiable {
        let id = UUID()
        let port: String
        let fd: Int32
        var writeHandle: FileHandle?
        var readHandle: FileHandle?
        var connected = true
        var registryID: UInt64?
        var identificationDeadline: ContinuousClock.Instant?
        var isAwaitingIdentification: Bool {
            identificationDeadline != nil && !ESP32Serial.hasIdentified(deviceInfo)
        }
        var readBuffer = ""
        var deviceInfo: DeviceInfo?
        var deviceInfoCapturedAt: Date?
        var provisionSent = false
        /// When this daemon last wrote a `wifi_provision` here (epoch ms; 0 = not
        /// on this connection).
        var wifiProvisionSentAt = 0
        /// The board's `wifi_provision_ack` to that provision; cleared by each new one.
        var wifiProvisionAck: WifiProvisionAck?
        /// How many `wifi_provision`s here still owe an ack: the board answers in
        /// order and names none, so an ack that arrives while a later one is owed
        /// answers an earlier provision.
        var wifiProvisionAckLedger = ESP32WifiProvisionRules.AckLedger()
        /// Pairing token most recently pushed over THIS connection, so a re-arm
        /// costs one write per board per token rather than one per device_info
        /// frame. Connection-scoped, not port-keyed: a reconnect must re-arm,
        /// because the board on the other end may have rebooted or been swapped.
        var authTokenSent: String?
        /// Whether this board answered `auth_provision` — i.e. its firmware is
        /// new enough to be re-armed by it. Absence is what triggers the legacy
        /// WiFi-provision fallback.
        var authProvisionAcked = false
        let readToken = ReadToken()
        var openedAt = ContinuousClock.now
        var lastReadAt: Date?
        var lastWriteAt: Date?
        var deviceInfoRequestsSent = 0
        var needsLineReset = false
        var writeBackpressureCount = 0
        /// While set and in the future, non-JSON serial lines from this port
        /// are logged verbatim — opened by a panic marker line so crash
        /// backtraces land in the daemon log instead of being discarded.
        var panicLogUntil: Date?
        var panicLogLines = 0
    }

    struct DeviceInfo {
        var board: String?
        var version: String?
        var protocolRevision: Int?
        var wifiConfigured: Bool?
        var wifiConnected: Bool?
        var wifiRadioParked: Bool?
        /// Credential id stored with the board's WiFi credentials ("" = none;
        /// nil = firmware that predates it). Decides provisioning only and is
        /// never published: with the pairing token it tests WiFi password guesses.
        var wifiCredId: String?
        var repaintCount: Int?
        var fullRefreshCount: Int?
        var usageCodex5H: Int?
        var usageCodex7D: Int?
    }

    /// A board's `device_info`, as this daemon keeps it.
    static func deviceInfo(message msg: [String: Any]) -> DeviceInfo {
        DeviceInfo(
            board: msg["board"] as? String,
            version: msg["version"] as? String,
            protocolRevision: msg["protocolRevision"] as? Int,
            wifiConfigured: msg["wifiConfigured"] as? Bool,
            wifiConnected: msg["wifiConnected"] as? Bool,
            wifiRadioParked: msg["wifiRadioParked"] as? Bool,
            wifiCredId: msg["wifiCredId"] as? String,
            repaintCount: msg["repaintCount"] as? Int,
            fullRefreshCount: msg["fullRefreshCount"] as? Int,
            usageCodex5H: msg["usageCodex5H"] as? Int,
            usageCodex7D: msg["usageCodex7D"] as? Int
        )
    }

    /// A board's answer to a `wifi_provision`, as it said it
    /// (Node parity: `WifiProvisionAckRecord` in bridge/src/esp32-serial.ts).
    struct WifiProvisionAck: Equatable, Sendable {
        let success: Bool
        /// Whether the board joined the network (true) or only saved the
        /// credentials for when it leaves USB (false: the serial-primary boards).
        /// nil when the firmware predates the field: its `success` may then mean
        /// either, and its `ip` may be an address from an earlier join.
        let joined: Bool?
        /// The address the board reports; "" when it gave none.
        let ip: String
        /// The board's reason for a failure, e.g. `connection failed`; "" on success.
        let error: String
        /// When the daemon read the ack (epoch ms).
        let at: Int

        init(success: Bool, joined: Bool?, ip: String, error: String, at: Int) {
            self.success = success
            self.joined = joined
            self.ip = ip
            self.error = error
            self.at = at
        }

        /// The ack as `wifi_provision_ack` reports it: only a JSON `true` is a
        /// success, only a JSON boolean says whether the board joined, and each
        /// text field is a string or nothing.
        init(message msg: [String: Any], at: Int) {
            self.init(
                success: ESP32Serial.isJSONTrue(msg["success"]),
                joined: ESP32Serial.jsonBool(msg["joined"]),
                ip: ESP32Serial.boardText(msg["ip"], maxUTF16: 45),
                error: ESP32Serial.boardText(msg["error"], maxUTF16: 80),
                at: at)
        }

        var json: [String: Any] {
            ["success": success, "joined": joined.map { $0 as Any } ?? NSNull(), "ip": ip, "error": error, "at": at]
        }

        /// The log line (Node parity: `describeWifiProvisionAck`). It says
        /// connected only for a board that says it joined.
        var logLine: String {
            guard success else { return "WiFi failed: \(error.isEmpty ? "unknown" : error)" }
            switch joined {
            case true?: return ip.isEmpty ? "WiFi connected \u{2713}" : "WiFi connected: \(ip) \u{2713}"
            case false?: return "WiFi credentials saved; the board joins when it leaves USB"
            case nil: return "WiFi credentials accepted"
            }
        }
    }

    /// What a provision fan-out did with one live serial connection
    /// (Node parity: `WifiProvisionOutcome`).
    struct WifiProvisionOutcome: Equatable, Sendable {
        let port: String
        /// "" until a board identified over this connection.
        let board: String
        let sent: Bool
        let reason: String

        var json: [String: Any] { ["port": port, "board": board, "sent": sent, "reason": reason] }
    }

    /// One live serial board as `GET /esp32/wifi` shows it
    /// (Node parity: `WifiSetupBoardRow`).
    struct WifiSetupBoardRow: Equatable, Sendable {
        let port: String
        /// "" until a board identified over this connection.
        let board: String
        let wifiConnected: Bool?
        let wifiRadioParked: Bool?
        /// Whether the board's stored credential id is the id of the configured
        /// credentials. nil when that cannot be told: firmware that predates the
        /// id, no configured credentials, or no device_info on this connection.
        /// The id itself is never served (with the token it tests password guesses).
        let holdsCredentials: Bool?
        /// When this daemon last wrote a `wifi_provision` here; 0 = not on this connection.
        let provisionedAt: Int
        let ack: WifiProvisionAck?

        init(port: String, board: String, wifiConnected: Bool?, wifiRadioParked: Bool?,
             holdsCredentials: Bool?, provisionedAt: Int, ack: WifiProvisionAck?) {
            self.port = port
            self.board = board
            self.wifiConnected = wifiConnected
            self.wifiRadioParked = wifiRadioParked
            self.holdsCredentials = holdsCredentials
            self.provisionedAt = provisionedAt
            self.ack = ack
        }

        init(port: String, deviceInfo: DeviceInfo?, expectedCredId: String?,
             provisionedAt: Int, ack: WifiProvisionAck?) {
            var holds: Bool?
            if let reported = deviceInfo?.wifiCredId, let expected = expectedCredId, !expected.isEmpty {
                holds = reported == expected
            }
            self.init(
                port: port, board: deviceInfo?.board ?? "", wifiConnected: deviceInfo?.wifiConnected,
                wifiRadioParked: deviceInfo?.wifiRadioParked, holdsCredentials: holds,
                provisionedAt: provisionedAt, ack: ack)
        }

        var json: [String: Any] {
            [
                "port": port,
                "board": board,
                "wifiConnected": wifiConnected.map { $0 as Any } ?? NSNull(),
                "wifiRadioParked": wifiRadioParked.map { $0 as Any } ?? NSNull(),
                "holdsCredentials": holdsCredentials.map { $0 as Any } ?? NSNull(),
                "provisionedAt": provisionedAt,
                "ack": ack.map { $0.json as Any } ?? NSNull(),
            ]
        }
    }

    /// Whether a decoded JSON value is the literal `true`. A cast to `Bool`
    /// also accepts the number 1, which Node's `=== true` refuses.
    nonisolated static func isJSONTrue(_ value: Any?) -> Bool {
        jsonBool(value) == true
    }

    /// A decoded JSON boolean, or nil for anything else: the number 1 is not
    /// `true` here, as in Node's `typeof value === 'boolean'`.
    nonisolated static func jsonBool(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }

    /// A string a board reported, stripped of C0 controls and DEL and clipped
    /// to `maxUTF16` UTF-16 units without splitting a surrogate pair; "" for
    /// anything but a string (Node parity: `boardText`).
    nonisolated static func boardText(_ value: Any?, maxUTF16: Int) -> String {
        guard let text = value as? String else { return "" }
        var kept = String.UnicodeScalarView()
        var units = 0
        for scalar in text.unicodeScalars where scalar.value >= 0x20 && scalar.value != 0x7F {
            let width = scalar.utf16.count
            if units + width > maxUTF16 { break }
            kept.append(scalar)
            units += width
        }
        return String(kept)
    }

    /// Now as integer epoch ms, the shape every stamp takes on the wire.
    nonisolated static func epochMsNow() -> Int {
        Int((Date().timeIntervalSince1970 * 1000).rounded(.down))
    }

    private struct PortFailure {
        let error: String
        let isPermanent: Bool  // true for EACCES (Operation not permitted)
        var failCount: Int
        var lastAttempt: Date
    }

    private var connections: [SerialConnection] = []
    private var pollTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var lastDetectedPorts: [String] = []
    private var lastOpenError: String?
    private var lastReadError: String?
    private var lastWriteError: String?
    private var failedPorts: [String: PortFailure] = [:]
    private var openingPorts: [String: OpenAttemptToken] = [:]
    /// Set by `stop()`, cleared by `start()`. Port opens run on a DETACHED task
    /// that `stop()` cannot await, so one can land after the bridge is torn down;
    /// without this gate it would register a connection and start a read loop on
    /// a dead module that nobody will ever stop again (each daemon restart cycle
    /// stranded another generation of readers holding the port's FD).
    private var isStopped = false
    /// Ports skipped for a foreign USB vendor, so each is logged once.
    private var skippedForeignPorts: Set<String> = []
    private let unidentifiedCDCPorts: UnidentifiedCDCPorts

    init(unidentifiedCDCPorts: UnidentifiedCDCPorts = UnidentifiedCDCPorts()) {
        self.unidentifiedCDCPorts = unidentifiedCDCPorts
    }

    // MARK: - Sibling ownership guard (#327)
    //
    // The 2026-09-13 incident: the Node daemon went latency-silent under host
    // load 600–800, the macOS app promoted a fallback daemon on 9121 and opened
    // the same USB boards — two readers on one TTY steal each other's bytes
    // instead of failing cleanly, and two flashes corrupted. Two gates below,
    // re-checked on every 10 s poll cycle so ownership self-heals in both
    // directions without coordination:
    //
    //   1. suspension — the Swift twin of bridge/src/esp32-flash-lease.ts. The
    //      sandboxed daemon cannot read `~/.agentdeck`, so the lease arrives
    //      over HTTP (`/esp32/serial/suspend`) and lives in memory. Expiry is
    //      enforced on read, never by a timer (same rule as the Node lease
    //      file: a timer on a sleeping laptop fires late and extends the
    //      suspension past what was promised).
    //   2. sibling deferral — the LOWEST live daemon port in the window owns
    //      serial. A fallback daemon (this app on 9121 while a Node daemon
    //      answers on 9120) keeps its hub but never touches a serial port the
    //      incumbent may hold, and releases its own if the incumbent returned
    //      while we held ports. Symmetric on both daemons, no handshake.

    /// In-memory lease: serial stays closed until this instant.
    private var suspendedUntil: Date?
    /// This daemon's HTTP port; 0 = unknown → the sibling gate is skipped.
    private var ownDaemonPort = 0

    enum SerialOwnershipDecision: Equatable {
        /// Lease active — ports stay closed.
        case suspended
        /// A live sibling daemon on a lower port owns serial.
        case deferToSibling
        /// Open/poll as usual.
        case own
    }

    /// The truth table as a pure function so the policy is unit-testable
    /// without ports, probes or actors.
    static func ownershipDecision(
        ownPort: Int,
        siblingPort: Int?,
        suspendedUntil: Date?,
        now: Date = Date()
    ) -> SerialOwnershipDecision {
        if let until = suspendedUntil, now < until { return .suspended }
        if let siblingPort, ownPort > 0, siblingPort < ownPort { return .deferToSibling }
        return .own
    }

    func setOwnDaemonPort(_ port: Int) {
        ownDaemonPort = port
    }

    private func currentOwnershipDecision() async -> SerialOwnershipDecision {
        // Expired-on-read: a stale lease stops being true without anything
        // running to end it (a CLI killed mid-flash recovers on its own).
        if let until = suspendedUntil, Date() >= until { suspendedUntil = nil }
        var siblingPort: Int?
        if ownDaemonPort > 0 {
            siblingPort = await SessionRegistry.shared.scanForDaemonPort(excluding: [ownDaemonPort])
        }
        return Self.ownershipDecision(
            ownPort: ownDaemonPort,
            siblingPort: siblingPort,
            suspendedUntil: suspendedUntil
        )
    }

    /// Suspend serial ownership: close every port NOW and keep them closed
    /// until `seconds` elapse. Ports this daemon already holds still block a
    /// flasher, so refusing to OPEN is only half of it (the Node lease
    /// releases its ports for the same reason). A second suspension never
    /// shortens a live one.
    func suspendSerial(seconds: Int, reason: String) -> (until: Date, released: Int) {
        let clamped = max(1, min(900, seconds))
        let until = Date().addingTimeInterval(TimeInterval(clamped))
        let effective = max(suspendedUntil ?? .distantPast, until)
        suspendedUntil = effective
        let released = connections.count
        if released > 0 {
            DaemonLogger.shared.info("ESP32 serial suspended (\(reason)) — released \(released) port(s) until \(effective)")
        } else {
            DaemonLogger.shared.info("ESP32 serial suspended (\(reason)) until \(effective)")
        }
        closeAllConnections()
        return (effective, released)
    }

    /// Ports deliberately kept closed for one board, by port → expiry. A board
    /// driven over USB parks its WiFi radio; a WiFi OTA closes only that
    /// board's port so it rejoins WiFi (Node: holdESP32SerialBoard). In
    /// memory: a daemon restart drops every hold.
    private var boardHoldUntil: [String: Date] = [:]

    /// Close the serial port carrying `board` and keep it closed for
    /// `seconds`. Returns the held port, or nil when no connection carries it.
    func holdBoard(_ board: String, seconds: TimeInterval, reason: String) -> String? {
        guard let idx = connections.firstIndex(where: { $0.deviceInfo?.board == board }) else { return nil }
        let conn = connections.remove(at: idx)
        boardHoldUntil[conn.port] = Date().addingTimeInterval(seconds)
        conn.readToken.invalidate()
        try? conn.writeHandle?.close()
        DaemonLogger.shared.info("ESP32 holding serial port \(conn.port) (\(board)) closed for \(Int(seconds))s: \(reason)")
        publishStatusShadow()
        return conn.port
    }

    /// End a hold early; the next poll reopens the port if it is still present.
    func releaseHold(port: String) {
        boardHoldUntil.removeValue(forKey: port)
    }

    /// Idempotent by contract: resuming when nothing is suspended is a
    /// success (the CLI calls this from a `finally`).
    func resumeSerial() -> Bool {
        let was = suspendedUntil != nil
        suspendedUntil = nil
        if was { DaemonLogger.shared.info("ESP32 serial resumed — ownership re-check on next poll") }
        return was
    }

    private var provisionFingerprintsByPort: [String: String] = [:]
    private let statusShadow = SerialStatusShadow()
    private static let permanentBlockDuration: TimeInterval = 300  // 5 minutes
    private static let serialOpenTimeoutSec: TimeInterval = 3
    /// Blocking serial opens run here so they can never be starved by
    /// cooperative-pool or actor load. Concurrent: one wedged device must not
    /// block every other port's open behind it. See `beginOpenPort`.
    private static let openQueue = DispatchQueue(
        label: "esp32.open",
        qos: .userInitiated,
        attributes: .concurrent
    )
    private static let deviceInfoRetryDelay: Duration = .seconds(30)
    // Leave room for the existing boot grace, two heartbeat retries and a reply.
    private static let cdcIdentificationWindow: Duration = .seconds(45)
    private static let deviceInfoRequest = #"{"type":"device_info_request"}"#
    // An identified connection that read before but has been RX-silent this
    // long is half-open: the board hung/rebooted badly or the CH340 RX path
    // wedged, while writes keep landing in the kernel buffer so no write error
    // ever closes it. Recycle so the poll loop reopens the port — the reopen's
    // DTR/RTS toggle resets the board (self-heal). Safe ONLY because the
    // heartbeat sends a keepalive every cycle and the firmware acks each one
    // (~3s cadence): 180s = ~60 missed acks. Mirrors UART_SILENT_READ_TIMEOUT_MS
    // in bridge/src/esp32-serial.ts.
    private static let silentReadTimeoutSec: TimeInterval = 180
    private static let writeBackpressureRetryLimit = 100
    private static let writeBackpressureRetryUsec: useconds_t = 20_000
    private static let writeBackpressureDisconnectThreshold = 15

    /// Thread-safe queue for incoming serial data (read thread → actor)
    private struct PendingRead: @unchecked Sendable {
        let port: String
        let token: ReadToken
        let data: String
    }
    private let pendingReadsLock = NSLock()
    nonisolated(unsafe) private var pendingReads: [PendingRead] = []
    nonisolated(unsafe) private var pendingTelemetryBoards: Set<String> = []

    private nonisolated func enqueuePendingRead(port: String, token: ReadToken, data: String) {
        pendingReadsLock.lock()
        pendingReads.append(PendingRead(port: port, token: token, data: data))
        pendingReadsLock.unlock()
    }

    private func drainPendingReads() {
        pendingReadsLock.lock()
        let reads = pendingReads
        pendingReads.removeAll()
        pendingReadsLock.unlock()
        for r in reads where r.token.isActive {
            if r.data.hasPrefix("<<READ_ERR:") {
                let details = String(r.data.dropFirst("<<READ_ERR:".count).dropLast(2))
                markReadFailure(port: r.port, message: "read failed on \(r.port): \(details)")
            } else {
                handleReadData(port: r.port, data: r.data)
            }
        }
    }
    private static let transientMaxBackoff: TimeInterval = 60
    // A USB-serial bridge that keeps FAILING TO OPEN (timeout or errno, not a
    // one-off) is almost certainly hardware-wedged (e.g. a CH340 termios wedge)
    // that no software open can recover — only a physical power-cycle can. Yet
    // every open() attempt toggles DTR/RTS and RESETS the attached board, so
    // retrying such a port on the 60s transient cap reboots an otherwise-healthy
    // board once a minute. After this many consecutive open failures, escalate
    // the backoff to the permanent-block cadence (5 min) so the reset-poking
    // becomes rare while the port still self-heals once the bridge is
    // power-cycled and finally opens. See memory ips10-wedged-ch340-daemon-reset-poke.
    private static let openFailureEscalationThreshold = 4

    /// Backoff before re-attempting to open a port that failed to open.
    ///
    /// Every `open()` toggles DTR/RTS and RESETS the attached board, so a port
    /// that keeps failing to open (a wedged CH340, a stuck bridge) must not be
    /// retried on a tight cadence or it reboots an otherwise-healthy board. The
    /// transient cadence ramps by consecutive `failCount`: 1→10s, 2→20s, 3→40s,
    /// 4→80s, 5→160s, 6+→300s — the exponential cap rises from
    /// `transientMaxBackoff` (60s) to `permanentBlockDuration` (5 min) once
    /// `failCount` reaches `openFailureEscalationThreshold`, so 300s is only
    /// reached at the 6th failure (not immediately at the 4th). Permanent
    /// failures (EACCES) use the flat 5-min block. Pure + `nonisolated` so the
    /// cadence is unit-tested independently of the poll loop.
    nonisolated static func openFailureBackoff(failCount: Int, isPermanent: Bool) -> TimeInterval {
        if isPermanent { return permanentBlockDuration }
        let cap = failCount >= openFailureEscalationThreshold ? permanentBlockDuration : transientMaxBackoff
        return min(10.0 * pow(2.0, Double(failCount - 1)), cap)
    }

    nonisolated(unsafe) private var stateProvider: (() -> [String: Any]?)?
    nonisolated(unsafe) private var usageProvider: (() -> [String: Any]?)?
    nonisolated(unsafe) private var sessionsListProvider: (() -> [String: Any]?)?
    nonisolated(unsafe) private var displayStateProvider: (() -> [String: Any])?
    nonisolated(unsafe) private var initialStateProvider: (() -> [[String: Any]])?
    var onMessage: (@Sendable (String, [String: Any]) -> Void)?

    var connectionCount: Int { connections.filter(\.connected).count }

    nonisolated func cachedStatusSnapshot() -> [String: Any] {
        statusShadow.snapshot()
    }

    func statusSnapshot() -> sending [String: Any] {
        let snapshot = makeStatusSnapshot()
        statusShadow.update(snapshot)
        return statusShadow.snapshot()
    }

    private func publishStatusShadow() {
        statusShadow.update(makeStatusSnapshot())
    }

    private func makeStatusSnapshot() -> [String: Any] {
        let connectedPorts = Set(connections.filter(\.connected).map(\.port))
        return [
            "available": true,
            "connectionCount": connections.filter(\.connected).count,
            "detectedPorts": lastDetectedPorts,
            "openingPorts": Array(openingPorts.keys).sorted(),
            "lastOpenError": lastOpenError as Any,
            "lastReadError": lastReadError as Any,
            "lastWriteError": lastWriteError as Any,
            "portFailures": failedPorts.filter { !connectedPorts.contains($0.key) }.mapValues { failure in
                [
                    "error": failure.error,
                    "isPermanent": failure.isPermanent,
                    "failCount": failure.failCount,
                    "lastAttempt": Int(failure.lastAttempt.timeIntervalSince1970 * 1000),
                ] as [String: Any]  
            },
            "connections": connections.map { conn in
                [
                    "port": conn.port,
                    "connected": conn.connected,
                    "provisionSent": conn.provisionSent,
                    "lastReadAt": conn.lastReadAt.map { Int($0.timeIntervalSince1970 * 1000) } as Any,
                    "lastWriteAt": conn.lastWriteAt.map { Int($0.timeIntervalSince1970 * 1000) } as Any,
                    "deviceInfoRequestsSent": conn.deviceInfoRequestsSent,
                    "deviceInfoCapturedAt": conn.deviceInfoCapturedAt.map { Int($0.timeIntervalSince1970 * 1000) } as Any,
                    "writeBackpressureCount": conn.writeBackpressureCount,
                    "deviceInfo": [
                        "board": conn.deviceInfo?.board as Any,
                        "version": conn.deviceInfo?.version as Any,
                        "protocolRevision": conn.deviceInfo?.protocolRevision as Any,
                        "wifiConfigured": conn.deviceInfo?.wifiConfigured as Any,
                        "wifiConnected": conn.deviceInfo?.wifiConnected as Any,
                        "repaintCount": conn.deviceInfo?.repaintCount as Any,
                        "fullRefreshCount": conn.deviceInfo?.fullRefreshCount as Any,
                        "usageCodex5H": conn.deviceInfo?.usageCodex5H as Any,
                        "usageCodex7D": conn.deviceInfo?.usageCodex7D as Any,
                    ] as [String: Any],
                ] as [String: Any]
            },
        ]
    }

    nonisolated func setStateProviderFn(_ provider: @escaping () -> [String: Any]?) { stateProvider = provider }
    nonisolated func setUsageProviderFn(_ provider: @escaping () -> [String: Any]?) { usageProvider = provider }
    nonisolated func setSessionsListProviderFn(_ provider: @escaping () -> [String: Any]?) { sessionsListProvider = provider }
    nonisolated func setDisplayStateProviderFn(_ provider: @escaping () -> [String: Any]) { displayStateProvider = provider }
    nonisolated func setInitialStateProviderFn(_ provider: @escaping () -> [[String: Any]]) { initialStateProvider = provider }
    func setOnMessage(_ handler: @escaping @Sendable (String, [String: Any]) -> Void) { onMessage = handler }

    // MARK: - Lifecycle

    private var drainTask: Task<Void, Never>?

    func start() {
        isStopped = false
        pollTask = Task { [weak self] in
            await self?.pollForDevices()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                await self?.pollForDevices()
            }
        }

        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                await self?.sendHeartbeat()
            }
        }

        // Drain incoming serial data every 100ms
        drainTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                await self?.drainPendingReads()
            }
        }

        DaemonLogger.shared.debug("ESP32", "Serial bridge started")
        publishStatusShadow()
    }

    func stop() async {
        isStopped = true
        pollTask?.cancel()
        heartbeatTask?.cancel()
        drainTask?.cancel()
        // Wait for tasks to actually finish so no in-flight pollForDevices() opens new ports
        await pollTask?.value
        await heartbeatTask?.value
        await drainTask?.value
        pollTask = nil
        heartbeatTask = nil
        drainTask = nil
        closeAllConnections()
        DaemonLogger.shared.debug("ESP32", "Serial bridge stopped")
    }

    /// Wake recovery — full stop + restart to avoid FD leaks
    func handleWake() async {
        DaemonLogger.shared.info("ESP32 serial wake recovery — closing \(connections.count) stale connection(s)")
        await stop()
        // Delay 2s to let USB bus stabilize after wake
        try? await Task.sleep(for: .seconds(2))
        start()
    }

    /// Close all connections, invalidate read tokens, release FDs
    private func closeAllConnections() {
        // Cancel in-flight opens FIRST. `beginOpenPort` runs the blocking open on
        // a detached task, so one can still be mid-flight here; invalidating the
        // token makes `openSerialDescriptor` bail out to `.cancelled`, and
        // clearing the map makes `finishOpenPort`'s identity guard close any
        // descriptor that still slipped through. Leaving these in place is what
        // let an open complete after "Serial bridge stopped" and strand a reader.
        for token in openingPorts.values { token.invalidate() }
        openingPorts.removeAll()

        for conn in connections {
            conn.readToken.invalidate()
            try? conn.writeHandle?.close()
            // readHandle is the same FileHandle — no separate close needed
        }
        connections.removeAll()
        failedPorts.removeAll()
        lastOpenError = nil
        lastReadError = nil
        lastWriteError = nil
        publishStatusShadow()
    }

    // MARK: - Broadcast

    /// Forward events matching SERIAL_FORWARDED_EVENTS to all connected ESP32
    func broadcast(_ event: [String: Any]) {
        guard !connections.isEmpty else { return }
        guard let type = event["type"] as? String,
              Self.serialForwardedEvents.contains(type) else { return }

        for i in connections.indices where connections[i].connected {
            sendEvent(event, to: &connections[i])
        }
        publishStatusShadow()
    }

    /// One event to the board on `port`, shaped like a broadcast frame: the
    /// reply to a request that board made over its own line.
    @discardableResult
    func sendEvent(_ event: [String: Any], toPort port: String) -> Bool {
        guard let i = connections.firstIndex(where: { $0.port == port && $0.connected }) else { return false }
        let sent = sendEvent(event, to: &connections[i])
        publishStatusShadow()
        return sent
    }

    /// Send `wifi_provision` to every connected board that does not already
    /// hold it, comparing each against the credential id this very message
    /// carries. Build `msg` with `wifiProvisionMessage` at send time.
    func sendWifiProvisionToAll(_ msg: [String: Any]) -> Int {
        provisionBoards(msg, manual: false).filter(\.sent).count
    }

    /// The provision fan-out, reporting every live connection (Node parity:
    /// `provisionSerialBoards`): the automatic path (a board's device_info) and
    /// an operator's request (`POST /esp32/wifi`, `manual`), which the shared
    /// decision lets through a provision already sent on the connection and
    /// through old firmware's legacy rule.
    func provisionBoards(_ msg: [String: Any], manual: Bool) -> [WifiProvisionOutcome] {
        guard JSONSerialization.isValidJSONObject(msg),
              let data = try? JSONSerialization.data(withJSONObject: msg),
              let json = String(data: data, encoding: .utf8) else { return [] }
        let fingerprint = Self.provisionFingerprint(for: msg)
        let live = connections.indices.filter { connections[$0].connected }
        let plan = Self.wifiProvisionPlan(
            live.map {
                ProvisionView(port: connections[$0].port, connected: true,
                              provisionSent: connections[$0].provisionSent,
                              deviceInfo: connections[$0].deviceInfo)
            },
            msg: msg,
            fingerprintsByPort: provisionFingerprintsByPort,
            manual: manual)
        var outcomes: [WifiProvisionOutcome] = []
        for entry in plan {
            let i = live[entry.index]
            var sent = false
            if entry.send {
                sendToConnection(&connections[i], json: json)
                if connections[i].connected {
                    markWifiProvisionWritten(&connections[i], credId: msg["credId"] as? String ?? "")
                    provisionFingerprintsByPort[connections[i].port] = fingerprint
                    sent = true
                }
            }
            outcomes.append(WifiProvisionOutcome(
                port: connections[i].port, board: connections[i].deviceInfo?.board ?? "",
                sent: sent, reason: entry.reason))
        }
        publishStatusShadow()
        return outcomes
    }

    /// Every live serial board, judged against the credential id of the
    /// configured credentials (Node parity: `wifiSetupBoards`).
    func wifiSetupBoards(expectedCredId: String?) -> [WifiSetupBoardRow] {
        connections.filter(\.connected).map {
            WifiSetupBoardRow(port: $0.port, deviceInfo: $0.deviceInfo, expectedCredId: expectedCredId,
                              provisionedAt: $0.wifiProvisionSentAt, ack: $0.wifiProvisionAck)
        }
    }

    private func markWifiProvisionWritten(_ conn: inout SerialConnection, credId: String) {
        Self.markWifiProvisionWritten(&conn, now: Self.epochMsNow(), credId: credId)
    }

    /// Stamp a provision write (Node parity: `writeWifiProvision`, after its send).
    nonisolated static func markWifiProvisionWritten(_ conn: inout SerialConnection, now: Int, credId: String = "") {
        conn.provisionSent = true
        conn.wifiProvisionSentAt = now
        conn.wifiProvisionAckLedger = ESP32WifiProvisionRules.ackWritten(
            conn.wifiProvisionAckLedger, now: now, credId: credId)
        // The previous answer described the previous credentials.
        conn.wifiProvisionAck = nil
    }

    /// Keep a board's `wifi_provision_ack` as the answer to the latest
    /// provision, unless it names an earlier one or a later provision is still
    /// owed one (Node parity: `recordWifiProvisionAck`).
    nonisolated static func recordWifiProvisionAck(_ conn: inout SerialConnection, message: [String: Any], now: Int) {
        let answer = ESP32WifiProvisionRules.ackAnswered(
            conn.wifiProvisionAckLedger, ackCredId: message["credId"] as? String ?? "")
        conn.wifiProvisionAckLedger = answer.ledger
        guard answer.latest else { return }
        conn.wifiProvisionAck = WifiProvisionAck(message: message, at: now)
    }

    /// What the fan-out reads from one connection.
    struct ProvisionView {
        let port: String
        let connected: Bool
        let provisionSent: Bool
        let deviceInfo: DeviceInfo?
    }

    /// What the fan-out decides for the connection at `index`.
    struct ProvisionPlanEntry: Equatable {
        let index: Int
        let send: Bool
        let reason: String
    }

    /// Each connection's decision for this `wifi_provision`, compared against
    /// the credential id the message itself carries.
    static func wifiProvisionPlan(
        _ views: [ProvisionView], msg: [String: Any], fingerprintsByPort: [String: String],
        manual: Bool = false
    ) -> [ProvisionPlanEntry] {
        let fingerprint = provisionFingerprint(for: msg)
        let expectedCredId = msg["credId"] as? String
        return views.enumerated().map { i, view in
            let decision = ESP32WifiProvisionRules.decision(wifiProvisionInput(
                connected: view.connected,
                provisionSent: view.provisionSent,
                deviceInfo: view.deviceInfo,
                expectedCredId: expectedCredId,
                manual: manual))
            let legacySent = fingerprintsByPort[view.port] == fingerprint
            return ProvisionPlanEntry(
                index: i,
                send: shouldSendWifiProvision(decision, legacyFingerprintSent: legacySent),
                reason: decision.reason)
        }
    }

    /// Which connections (indices) an automatic `wifi_provision` goes to.
    static func wifiProvisionTargets(
        _ views: [ProvisionView], msg: [String: Any], fingerprintsByPort: [String: String]
    ) -> [Int] {
        wifiProvisionPlan(views, msg: msg, fingerprintsByPort: fingerprintsByPort)
            .filter(\.send).map(\.index)
    }

    /// A `wifi_provision` for one send. The credential id comes from the token
    /// placed in the same message, so a board stores the id beside exactly the
    /// credentials and token that produced it; build it per send, since the
    /// token can change under a running daemon (Node: buildWifiProvision in
    /// bridge/src/esp32-wifi-cred.ts).
    static func wifiProvisionMessage(
        ssid: String, password: String, bridgeIP: String, bridgePort: Int, authToken: String
    ) -> [String: Any] {
        var msg: [String: Any] = [
            "type": "wifi_provision",
            "ssid": ssid,
            "password": password,
            "bridgeIp": bridgeIP,
            "bridgePort": bridgePort,
            "authToken": authToken,
        ]
        if let credId = ESP32WifiProvisionRules.credId(authToken: authToken, ssid: ssid, password: password) {
            msg["credId"] = credId
        }
        return msg
    }

    /// One connection as the shared provisioning decision reads it
    /// (`ESP32WifiProvisionRules`, generated from shared/src/esp32-wifi-provision.ts).
    /// This daemon never re-sends to a radio-up IPS10: `auth_provision` carries
    /// the endpoint, and on that board a provision re-joins the AP.
    static func wifiProvisionInput(
        connected: Bool, provisionSent: Bool, deviceInfo: DeviceInfo?, expectedCredId: String?,
        manual: Bool = false
    ) -> ESP32WifiProvisionRules.Input {
        ESP32WifiProvisionRules.Input(
            connected: connected,
            provisionSent: provisionSent,
            board: deviceInfo?.board,
            wifiConfigured: deviceInfo?.wifiConfigured,
            wifiConnected: deviceInfo?.wifiConnected,
            wifiRadioParked: deviceInfo?.wifiRadioParked,
            wifiCredId: deviceInfo?.wifiCredId,
            expectedCredId: expectedCredId,
            refreshIps10Endpoint: false,
            manual: manual)
    }

    /// The shared decision, except where it fell back to the rule that predates
    /// the credential id (old firmware, or no id to offer). There this daemon
    /// keeps its own rule — once per port per credential set per app lifetime —
    /// rather than Node's "leave a board reporting saved credentials alone",
    /// which would stop changed credentials reaching boards that persist a
    /// provision. An id decision needs no fingerprint: a board that reports
    /// holding these credentials is not re-sent them, and one that reports
    /// otherwise really needs them.
    static func shouldSendWifiProvision(
        _ decision: ESP32WifiProvisionRules.Decision, legacyFingerprintSent: Bool
    ) -> Bool {
        decision.legacy ? !legacyFingerprintSent : decision.send
    }

    /// Push the current pairing token to every serial-attached board that is
    /// not already holding it (Node parity: `sendAuthProvisionToAll`).
    ///
    /// Deliberately separate from `sendWifiProvisionToAll` on both axes: it is
    /// not gated on the WiFi auto-provision setting, and it does not skip a
    /// board whose radio is up. That skip is right for credentials — re-joining
    /// an AP fights the firmware's own radio policy — and wrong for the token,
    /// which is exactly what an online board can be missing while the daemon
    /// closes it 4001 on every dial. USB serial is the authoritative credential
    /// channel because it is the one that still works when authentication is
    /// what is broken.
    /// Returns the ports actually written, so the caller can watch for an ack
    /// and fall back for firmware that predates this message.
    func sendAuthProvisionToAll(token: String, bridgeIP: String, bridgePort: Int) -> [String] {
        guard !token.isEmpty else { return [] }
        let msg: [String: Any] = [
            "type": "auth_provision",
            "authToken": token,
            "bridgeIp": bridgeIP,
            "bridgePort": bridgePort,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: msg),
              let json = String(data: data, encoding: .utf8) else { return [] }

        var armed: [String] = []
        for i in connections.indices {
            guard connections[i].connected else { continue }
            // No device_info yet means we have not confirmed an AgentDeck board
            // on this tty; a credential is not something to write speculatively.
            guard Self.hasIdentified(connections[i].deviceInfo) else { continue }
            if connections[i].authTokenSent == token { continue }
            sendToConnection(&connections[i], json: json)
            guard connections[i].connected else { continue }
            connections[i].authTokenSent = token
            armed.append(connections[i].port)
        }
        return armed
    }

    func noteAuthProvisionAck(port: String) {
        guard let i = connections.firstIndex(where: { $0.port == port }) else { return }
        connections[i].authProvisionAcked = true
    }

    /// Legacy re-arm for firmware that predates `auth_provision`: the one
    /// message it does understand. Costs a WiFi re-associate, so the caller
    /// only reaches here after the board stayed silent.
    func sendLegacyProvisionIfUnacked(port: String, _ msg: [String: Any]) -> Bool {
        guard let i = connections.firstIndex(where: { $0.port == port && $0.connected }),
              Self.shouldSendLegacyRearm(acked: connections[i].authProvisionAcked,
                                         deviceInfo: connections[i].deviceInfo),
              let data = try? JSONSerialization.data(withJSONObject: msg),
              let json = String(data: data, encoding: .utf8) else { return false }
        sendToConnection(&connections[i], json: json)
        guard connections[i].connected else { return false }
        markWifiProvisionWritten(&connections[i], credId: msg["credId"] as? String ?? "")
        return true
    }

    /// The legacy re-arm skips the credential-id decision, so it goes only to
    /// firmware that reports no id. Firmware that knows `wifiCredId` also knows
    /// `auth_provision`: its silence is a lost frame, not old firmware, and a
    /// full provision would wake a parked radio for credentials it already
    /// holds (Node parity: `shouldSendLegacyRearm`).
    static func shouldSendLegacyRearm(acked: Bool, deviceInfo: DeviceInfo?) -> Bool {
        guard !acked, hasIdentified(deviceInfo) else { return false }
        return deviceInfo?.wifiCredId == nil
    }

    /// A board has identified when its `device_info` named one; an empty name
    /// does not count (Node parity: `!conn.deviceInfo?.board`, and the
    /// generated provisioning rules).
    nonisolated static func hasIdentified(_ deviceInfo: DeviceInfo?) -> Bool {
        guard let board = deviceInfo?.board else { return false }
        return !board.isEmpty
    }

    /// Send display state (on/off) to all connected ESP32 devices.
    /// Called by IOKit display sleep/wake handlers.
    // A `sendDisplayState(displayOn:)` helper used to live here. It built the
    // event without the `dim` object, which boards read as legacy full-off — so
    // reviving it would have silently downgraded every serial board's dim
    // setting. It had no callers: the live paths (broadcast fan-out and the
    // on-connect snapshot in DaemonServer) both send `dim`. Removed rather than
    // fixed so the trap cannot be re-armed by an innocent-looking call.

    // MARK: - Port Detection

    private func detectPorts() -> [DetectedPort]? {
        // Pure-Swift port enumeration. Previously shelled out to `ls` via
        // /bin/sh; App Store guideline 2.5.2 disallows spawning external
        // interpreters and `FileManager.contentsOfDirectory` gives us the
        // same result with no subprocess. Works identically in the CLI
        // build — there's no reason to keep the shell path.
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(atPath: "/dev") else {
            return nil
        }
        let candidates = entries
            .filter { $0.hasPrefix("cu.") }
            .map { "/dev/\($0)" }
            .filter { port in
                guard !Self.excludePatterns.contains(where: { port.localizedCaseInsensitiveContains($0) }) else { return false }
                let range = NSRange(port.startIndex..., in: port)
                return Self.portPatterns.contains { $0.firstMatch(in: port, range: range) != nil }
            }
        guard !candidates.isEmpty else { return [] }

        // Never open a port whose USB vendor is known to be something else.
        let registry = Self.serialRegistryByPort()
        return candidates
            .compactMap { port -> DetectedPort? in
                let entry = registry[port]
                let vendorID = entry?.vendorID
                if Self.isAllowedSerialVendor(vendorID) {
                    skippedForeignPorts.remove(port)
                    return DetectedPort(path: port, registryID: entry?.id)
                }
                if skippedForeignPorts.insert(port).inserted {
                    DaemonLogger.shared.info(
                        "ESP32 serial \(port) skipped: USB vendor \(String(format: "0x%04x", vendorID ?? 0)) is not an ESP32 serial bridge"
                    )
                }
                return nil
            }
            .sorted { a, b in
                let ap = Self.portPriority(a.path)
                let bp = Self.portPriority(b.path)
                return ap == bp ? a.path < b.path : ap < bp
            }
    }

    /// Callout path → serial service ID and the USB ancestor's vendor.
    private static func serialRegistryByPort() -> [String: (id: UInt64?, vendorID: Int?)] {
        var iterator: io_iterator_t = 0
        guard IOServiceGetMatchingServices(
            kIOMainPortDefault, IOServiceMatching(kIOSerialBSDServiceValue), &iterator
        ) == KERN_SUCCESS else { return [:] }
        defer { IOObjectRelease(iterator) }

        var entries: [String: (id: UInt64?, vendorID: Int?)] = [:]
        var service = IOIteratorNext(iterator)
        while service != 0 {
            if let path = IORegistryEntryCreateCFProperty(
                service, kIOCalloutDeviceKey as CFString, kCFAllocatorDefault, 0
            )?.takeRetainedValue() as? String {
                let vendorID = IORegistryEntrySearchCFProperty(
                    service, kIOServicePlane, "idVendor" as CFString, kCFAllocatorDefault,
                    IOOptionBits(kIORegistryIterateRecursively | kIORegistryIterateParents)
                ) as? Int
                var id: UInt64 = 0
                let result = IORegistryEntryGetRegistryEntryID(service, &id)
                entries[path] = (result == KERN_SUCCESS ? id : nil, vendorID)
            }
            IOObjectRelease(service)
            service = IOIteratorNext(iterator)
        }
        return entries
    }

    private static func portPriority(_ port: String) -> Int {
        if port.contains("wchusbserial") || port.contains("usbserial") { return 0 }
        if port.contains("usbmodem") { return 1 }
        return 2
    }

    func portsEligibleForOpen(_ detected: [DetectedPort]) -> [DetectedPort] {
        unidentifiedCDCPorts.eligiblePorts(detected)
    }

    private func pollForDevices() async {
        // Ownership gate (#327) — decided BEFORE any port is touched. When a
        // sibling daemon on a lower port is alive, or a suspension is in
        // force, ports we already hold are also released: the incumbent
        // (lower port) owns the boards, and a lease means a flasher does.
        switch await currentOwnershipDecision() {
        case .suspended, .deferToSibling:
            if !connections.isEmpty || !openingPorts.isEmpty {
                DaemonLogger.shared.info("ESP32 releasing serial ports — another daemon owns them or a flash lease is active")
                closeAllConnections()
            }
            publishStatusShadow()
            return
        case .own:
            break
        }

        // Prune disconnected. Retire each one explicitly rather than just
        // dropping the struct: the read loop holds the FileHandle strongly for
        // its whole lifetime, so `closeOnDealloc` cannot fire while the loop
        // runs, and the loop only exits on an invalidated token. Every current
        // disconnect site already invalidates, but a future one that forgets
        // would leak a spinning reader plus its FD with no other symptom.
        for i in connections.indices.reversed() where !connections[i].connected {
            if connections[i].isAwaitingIdentification {
                rejectUnidentifiedCDC(at: i)
            } else {
                let conn = connections.remove(at: i)
                conn.readToken.invalidate()
                try? conn.writeHandle?.close()
            }
        }

        // Keep previous exclusions if enumeration failed.
        guard let detected = detectPorts() else {
            publishStatusShadow()
            return
        }
        lastDetectedPorts = detected.map(\.path)
        // A wedged bridge stays enumerated, so a port VANISHING from the
        // detected set means it was physically unplugged / power-cycled / driver
        // re-enumerated — cases where the wedge may well be gone. Drop its
        // failure record so a re-plug retries immediately instead of inheriting
        // the escalated (5-min) delay above, even when macOS re-enumerates it
        // under the same device name. Trade-off: a device that flaps in and out
        // of enumeration (bad contact) resets its failCount each time and never
        // escalates; that's accepted because making a genuine re-plug wait up to
        // 5 min is the worse user-recovery outcome. Revisit with a grace period
        // only if enumeration false-negatives are observed in the field.
        if !failedPorts.isEmpty {
            let detected = Set(lastDetectedPorts)
            failedPorts = failedPorts.filter { detected.contains($0.key) }
        }
        let now = Date()
        boardHoldUntil = boardHoldUntil.filter { $0.value > now }
        publishStatusShadow()

        for candidate in portsEligibleForOpen(detected) {
            let port = candidate.path
            // Skip if already connected
            if connections.contains(where: { $0.port == port }) { continue }
            if boardHoldUntil[port] != nil { continue }
            if openingPorts[port] != nil { continue }

            // Check failure blocklist. openFailureBackoff() is the single,
            // unit-tested source of the retry cadence (see its doc): it escalates
            // a wedged port toward a 5-min block so we stop DTR-resetting the
            // board every minute.
            if let failure = failedPorts[port] {
                let backoff = Self.openFailureBackoff(failCount: failure.failCount, isPermanent: failure.isPermanent)
                if now.timeIntervalSince(failure.lastAttempt) < backoff { continue }
            }

            beginOpenPort(candidate)
        }
    }

    // MARK: - Port Open

    private enum SerialOpenResult: Sendable {
        case opened(Int32)
        case failed(Int32, String)
        case cancelled
    }

    private func beginOpenPort(_ candidate: DetectedPort) {
        let port = candidate.path
        // Close any existing connection to the same port first (prevents FD leak on restart/wake race)
        if let existingIdx = connections.firstIndex(where: { $0.port == port }) {
            let old = connections.remove(at: existingIdx)
            old.readToken.invalidate()
            try? old.writeHandle?.close()
            DaemonLogger.shared.debug("ESP32", "Closed stale connection to \(port) before reopening")
        }

        let token = OpenAttemptToken()
        openingPorts[port] = token

        // The open itself is fast — `open()` + `tcsetattr` measured at 10-13ms
        // across CDC and CH340 ports. What used to time out was never the work:
        // the attempt ran as a `.utility` cooperative-pool task and reported back
        // by hopping onto @DaemonActor, while the timeout below hopped onto the
        // SAME actor at default priority. An actor dispatches its queue by
        // PRIORITY, not FIFO, so under daemon load the timer job preempted a
        // completion that had been ready for seconds, and a board that opened in
        // 10ms was recorded as an open failure. Measured 2026-08-30: only 4-6 of
        // 11 attached boards survived a daemon start, and WHICH ones was random
        // per launch — the giveaway that this is scheduling, not hardware. The
        // orphaned descriptor then sat open (lsof: offset 0t0, several per port)
        // until the late completion finally ran and closed it.
        //
        // So: run the blocking open on our own queue, never the cooperative pool,
        // and make the completion strictly outrank its own timeout. The queue is
        // concurrent on purpose — a single wedged device must not hold the other
        // ten behind it, which is the whole reason the timeout exists.
        Self.openQueue.async { [weak self, token] in
            let result = Self.openSerialDescriptor(port, token: token)
            guard let self else {
                // Nobody left to hand the descriptor to; don't strand it.
                if case .opened(let fd) = result { Darwin.close(fd) }
                return
            }
            Task(priority: .userInitiated) {
                await self.finishOpenPort(candidate: candidate, token: token, result: result)
            }
        }

        Task(priority: .utility) { [weak self, token] in
            try? await Task.sleep(for: .seconds(Self.serialOpenTimeoutSec))
            await self?.markOpenTimedOut(port: port, token: token)
        }
    }

    private func finishOpenPort(candidate: DetectedPort, token: OpenAttemptToken, result: SerialOpenResult) {
        let port = candidate.path
        guard openingPorts[port] === token, !isStopped else {
            if case .opened(let fd) = result {
                Darwin.close(fd)
            }
            // Clear only OUR entry: the guard may have failed because a newer
            // attempt now owns the slot, and dropping that would let a duplicate
            // open through.
            if openingPorts[port] === token { openingPorts.removeValue(forKey: port) }
            publishStatusShadow()
            return
        }
        openingPorts.removeValue(forKey: port)

        switch result {
        case .opened(let descriptor):
            failedPorts.removeValue(forKey: port)
            registerOpenedDescriptor(candidate: candidate, descriptor: descriptor)
        case .failed(let errNo, let message):
            recordOpenFailure(port: port, errNo: errNo, message: message)
        case .cancelled:
            break
        }
        publishStatusShadow()
    }

    private func markOpenTimedOut(port: String, token: OpenAttemptToken) {
        guard openingPorts[port] === token else { return }
        token.invalidate()
        openingPorts.removeValue(forKey: port)

        let message = "serial open timed out after \(Self.serialOpenTimeoutSec)s"
        let existing = failedPorts[port]
        let count = (existing?.failCount ?? 0) + 1
        failedPorts[port] = PortFailure(error: message, isPermanent: false, failCount: count, lastAttempt: Date())
        lastOpenError = "failed to open serial handle for \(port): \(message)"
        DaemonLogger.shared.throttledDebug(
            "ESP32",
            key: "open-timeout:\(port)",
            "Timed out opening serial: \(port) [attempt \(count)]",
            minInterval: 30
        )
        publishStatusShadow()
    }

    func registerOpenedDescriptor(
        candidate: DetectedPort, descriptor: Int32, now: ContinuousClock.Instant = .now
    ) {
        let port = candidate.path
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        let writeHandle = handle
        let readHandle = handle

        var conn = SerialConnection(port: port, fd: descriptor, writeHandle: writeHandle, readHandle: readHandle)
        conn.openedAt = now
        conn.registryID = candidate.registryID
        if candidate.isNativeCDC {
            conn.identificationDeadline = now.advanced(by: Self.cdcIdentificationWindow)
        }

        DaemonLogger.shared.info("ESP32 opened: \(port) [\(port.contains("usbmodem") ? "CDC" : "UART")]")

        lastOpenError = nil
        lastReadError = nil
        // IMPORTANT: append to connections array BEFORE starting read thread,
        // otherwise handleReadData won't find the connection by port name
        connections.append(conn)
        guard let readHandle = conn.readHandle else {
            DaemonLogger.shared.throttledDebug("ESP32", key: "missing-read:\(port)", "No read handle for \(port), skipping", minInterval: 60)
            return
        }
        startReading(port: port, handle: readHandle, fd: conn.fd, token: conn.readToken)

        // Send the initial burst only after the read loop is active so CDC
        // ports can drain the response path before larger payloads arrive.
        // Do NOT send state here: device_info has not identified the board yet,
        // so payload shaping is generic, and the response handler would send
        // the same burst again. On T-Display Pro that double burst overruns the
        // native CDC endpoint and the later 559-byte frame fails with ENXIO.
        // handleReadData sends the one shaped snapshot after device_info.
        if let idx = connections.firstIndex(where: { $0.port == port }) {
            sendDeviceInfoRequest(to: &connections[idx])
        }
        publishStatusShadow()
    }

    private func recordOpenFailure(port: String, errNo: Int32, message: String) {
        let isPermanent = (errNo == EACCES)
        let existing = failedPorts[port]
        let count = (existing?.failCount ?? 0) + 1
        failedPorts[port] = PortFailure(error: message, isPermanent: isPermanent, failCount: count, lastAttempt: Date())

        if isPermanent {
            if count == 1 {
                DaemonLogger.shared.error("ESP32: Permission denied opening \(port) - serial entitlement missing or App Sandbox. Suppressing for 5 min.")
            }
        } else {
            DaemonLogger.shared.throttledDebug(
                "ESP32",
                key: "open-fail:\(port):\(message)",
                "Failed to open serial: \(port) (\(message)) [attempt \(count)]",
                minInterval: 30
            )
        }

        lastOpenError = "failed to open serial handle for \(port): \(message)"
        publishStatusShadow()
    }

    private nonisolated static func openSerialDescriptor(_ port: String, token: OpenAttemptToken) -> SerialOpenResult {
        // O_NONBLOCK needed to avoid blocking on DCD during open; cleared after termios config
        let descriptor = open(port, O_RDWR | O_NOCTTY | O_NONBLOCK)
        guard descriptor >= 0 else {
            let errNo = errno
            let message = String(cString: strerror(errNo))
            return .failed(errNo, message)
        }

        guard token.isActive else {
            Darwin.close(descriptor)
            return .cancelled
        }

        // Configure termios: raw mode, blocking read
        var options = termios()
        tcgetattr(descriptor, &options)
        guard token.isActive else {
            Darwin.close(descriptor)
            return .cancelled
        }
        cfmakeraw(&options)
        options.c_cflag |= UInt(CLOCAL | CREAD)
        options.c_cflag &= ~UInt(HUPCL)  // Match Node serial bridge: don't drop DTR on close/reopen.
        cfsetispeed(&options, speed_t(B115200))
        cfsetospeed(&options, speed_t(B115200))
        withUnsafeMutablePointer(to: &options.c_cc) { ptr in
            let cc = UnsafeMutableRawPointer(ptr).assumingMemoryBound(to: UInt8.self)
            cc[Int(VMIN)] = 1   // block until 1+ byte available
            cc[Int(VTIME)] = 0
        }
        tcsetattr(descriptor, TCSANOW, &options)
        guard token.isActive else {
            Darwin.close(descriptor)
            return .cancelled
        }
        tcflush(descriptor, TCIOFLUSH)
        // Keep O_NONBLOCK set — matches pyserial behavior (read returns EAGAIN when no data)

        guard token.isActive else {
            Darwin.close(descriptor)
            return .cancelled
        }
        return .opened(descriptor)
    }

    private func startReading(port: String, handle: FileHandle, fd: Int32, token: ReadToken) {
        // Use a dedicated thread for serial reading — FileHandle.readabilityHandler
        // uses dispatch sources which don't reliably trigger for serial port fds.
        // Read on a dispatch queue — poll fd with O_NONBLOCK
        let readQueue = DispatchQueue(label: "esp32.read.\(port)", qos: .default)
        readQueue.async { [weak self, handle] in
            _ = handle  // Retain the FileHandle for the entire reader lifetime.
            let bufSize = 1024
            let buf = UnsafeMutablePointer<UInt8>.allocate(capacity: bufSize)
            defer { buf.deallocate() }

            while token.isActive {
                let n = Darwin.read(fd, buf, bufSize)
                if n > 0 {
                    if let str = String(bytes: UnsafeBufferPointer(start: buf, count: n), encoding: .utf8) {
                        self?.enqueuePendingRead(port: port, token: token, data: str)
                    }
                } else if n < 0 {
                    let errNo = errno
                    if errNo == EAGAIN || errNo == EWOULDBLOCK {
                        Thread.sleep(forTimeInterval: 0.05)
                        continue
                    }
                    DaemonLogger.shared.throttledDebug("ESP32", key: "read-exit:\(port):\(errNo)", "Read exit \(port): errno=\(errNo)", minInterval: 30)
                    let errText = String(cString: strerror(errNo))
                    self?.enqueuePendingRead(port: port, token: token, data: "<<READ_ERR:errno=\(errNo) \(errText)>>")
                    break
                } else {
                    Thread.sleep(forTimeInterval: 0.05)
                }
            }
        }
    }

    // ESP32 crash output is plain text on the same UART/CDC stream as the
    // JSON protocol. These markers open a capture window so the whole dump
    // (register dump lines don't individually match) is logged before the
    // board reboots.
    private static let panicMarkers = [
        "guru meditation", "backtrace:", "register dump", "abort() was called",
        "assert failed", "stack smashing", "stack canary",
        "debug exception reason", "elf file sha256", "rebooting...",
    ]
    private static let panicCaptureWindowSec: TimeInterval = 10
    private static let panicCaptureMaxLines = 200

    private func capturePanicLine(idx: Int, line: String) {
        let now = Date()
        let inWindow = connections[idx].panicLogUntil.map { now < $0 } ?? false
        let lowered = line.lowercased()
        let isMarker = Self.panicMarkers.contains { lowered.contains($0) }
        guard inWindow || isMarker else { return }
        if isMarker {
            // (Re)open the window on every marker — "Rebooting..." after the
            // dump keeps the bootloader reset-cause lines in scope too.
            connections[idx].panicLogUntil = now.addingTimeInterval(Self.panicCaptureWindowSec)
            if !inWindow { connections[idx].panicLogLines = 0 }
        }
        guard connections[idx].panicLogLines < Self.panicCaptureMaxLines else { return }
        connections[idx].panicLogLines += 1
        DaemonLogger.shared.info("ESP32 panic capture \(connections[idx].port): \(line)")
    }

    private func markReadFailure(port: String, message: String) {
        lastReadError = message
        if let idx = connections.firstIndex(where: { $0.port == port }) {
            connections[idx].readToken.invalidate()
            connections[idx].connected = false
        }
        publishStatusShadow()
    }

    func handleReadData(port: String, data: String) {
        guard let idx = connections.firstIndex(where: { $0.port == port }) else { return }
        connections[idx].lastReadAt = Date()
        failedPorts.removeValue(forKey: port)
        lastReadError = nil
        connections[idx].readBuffer += data
        // Normalize CR/CRLF to LF — ESP32 Serial.println() sends \r\n,
        // cfmakeraw disables ICRNL so \r arrives as-is
        connections[idx].readBuffer = connections[idx].readBuffer
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        while let newlineIdx = connections[idx].readBuffer.firstIndex(of: "\n") {
            let line = String(connections[idx].readBuffer[..<newlineIdx]).trimmingCharacters(in: .whitespaces)
            connections[idx].readBuffer = String(connections[idx].readBuffer[connections[idx].readBuffer.index(after: newlineIdx)...])

            guard line.hasPrefix("{") else {
                // Not protocol JSON — usually boot/debug chatter, but ESP32
                // crash dumps arrive on this stream too. Capture those.
                capturePanicLine(idx: idx, line: line)
                continue
            }
            guard let jsonData = line.data(using: .utf8),
                  let msg = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
                  let type = msg["type"] as? String else { continue }

            DaemonLogger.shared.sampledDebug("ESP32", key: "recv:\(port):\(type)", every: 20, "← \(port): \(type)")

            if type == "device_info" {
                let deviceInfo = Self.deviceInfo(message: msg)
                if connections[idx].identificationDeadline != nil {
                    // A partial frame or a frame without a board name cannot
                    // admit a CDC connection or undo an established identity.
                    guard Self.hasIdentified(deviceInfo) else { continue }
                }
                let hadDeviceInfo = connections[idx].deviceInfo != nil
                connections[idx].deviceInfo = deviceInfo
                connections[idx].deviceInfoCapturedAt = Date()
                failedPorts.removeValue(forKey: port)
                if !hadDeviceInfo {
                    sendInitialState(to: &connections[idx])
                }
                publishStatusShadow()
            }
            guard !connections[idx].isAwaitingIdentification else { continue }
            if type == "wifi_provision_ack" {
                Self.recordWifiProvisionAck(&connections[idx], message: msg, now: Self.epochMsNow())
            }

            onMessage?(port, msg)
        }

        // Prevent buffer bloat
        if connections[idx].readBuffer.count > 8192 {
            connections[idx].readBuffer = ""
        }
    }

    // MARK: - Heartbeat

    /// Missing providers supply no snapshot; a present empty usage snapshot
    /// still retires old values. Provider-specific quota fields never gate it.
    nonisolated static func heartbeatEvents(
        state: [String: Any]?, usage: [String: Any]?,
        sessions: [String: Any]?, display: [String: Any]?
    ) -> [[String: Any]] {
        [state, usage, sessions, display].compactMap { $0 }
    }

    func sendHeartbeat(at instant: ContinuousClock.Instant = .now) {
        drainPendingReads()
        guard !connections.isEmpty else { return }

        // Read any final reply before enforcing the CDC identification deadline.
        // A rejected USB attachment stays excluded when the next poll runs.
        let now = Date()
        for i in connections.indices.reversed() where connections[i].connected {
            if let deadline = connections[i].identificationDeadline,
               connections[i].isAwaitingIdentification, instant >= deadline {
                rejectUnidentifiedCDC(at: i)
                continue
            }
            if connections[i].deviceInfo == nil,
               instant - connections[i].openedAt >= Self.deviceInfoRetryDelay {
                let port = connections[i].port
                if connections[i].deviceInfoRequestsSent < 3 {
                    DaemonLogger.shared.throttledDebug(
                        "ESP32",
                        key: "device-info-retry:\(port)",
                        "\(port): device_info not received yet — retrying request",
                        minInterval: 30
                    )
                    sendDeviceInfoRequest(to: &connections[i])
                }
            }
        }

        // Half-open recycle: a connection that has read before but has been
        // RX-silent past silentReadTimeoutSec is a zombie — the board can no
        // longer be reached and no write error will ever close the FD. Drop it
        // here; pollForDevices() (10s cadence) reopens the port, and the
        // reopen's DTR/RTS toggle resets the board. CDC connections awaiting
        // identification use their own deadline above.
        for i in connections.indices.reversed() where connections[i].connected {
            guard !connections[i].isAwaitingIdentification,
                  let lastReadAt = connections[i].lastReadAt else { continue }
            let readAge = now.timeIntervalSince(lastReadAt)
            if readAge > Self.silentReadTimeoutSec {
                let conn = connections[i]
                DaemonLogger.shared.info("ESP32 half-open serial (RX silent \(Int(readAge))s, writes healthy): \(conn.port) — recycling")
                conn.readToken.invalidate()
                try? conn.writeHandle?.close()
                connections.remove(at: i)
            }
        }

        // Re-send complete snapshots even when Claude quota is absent. A
        // USB-only board receives usage here, independently of WS broadcasts.
        for event in Self.heartbeatEvents(
            state: stateProvider?(), usage: usageProvider?(),
            sessions: sessionsListProvider?(), display: displayStateProvider?()
        ) {
            for i in connections.indices where connections[i].connected {
                sendEvent(event, to: &connections[i])
            }
        }

        // Sample after state/usage delivery so device telemetry can confirm
        // the newly-sent values. Coalesce requests while the serial actor is busy.
        let requestedBoards = pendingReadsLock.withLock {
            let pending = pendingTelemetryBoards
            pendingTelemetryBoards.removeAll()
            return pending
        }
        for i in connections.indices where connections[i].connected {
            if let board = connections[i].deviceInfo?.board, requestedBoards.contains(board) {
                sendDeviceInfoRequest(to: &connections[i])
            }
        }

        // Keepalive EVERY cycle, not only when no other data went out. The
        // firmware acks ONLY keepalive lines (heartbeat_ack) — state/usage/
        // sessions payloads produce no reply — so this is the sole periodic
        // board→host liveness signal. Sending it only on idle meant an active
        // daemon generated zero reads from healthy boards, which would make
        // the half-open recycle above reset every board each timeout window.
        let keepalive = "{\"type\":\"keepalive\"}"
        for i in connections.indices where connections[i].connected {
            sendToConnection(&connections[i], json: keepalive)
        }
        publishStatusShadow()
    }

    private func rejectUnidentifiedCDC(at index: Int) {
        let conn = connections.remove(at: index)
        unidentifiedCDCPorts.record(DetectedPort(path: conn.port, registryID: conn.registryID))
        conn.readToken.invalidate()
        try? conn.writeHandle?.close()
        DaemonLogger.shared.info("ESP32 released unidentified native USB serial port \(conn.port) until reconnect")
    }

    // MARK: - Serial Helpers

    private enum SerialWriteResult {
        case success
        case backpressure(String, partial: Bool)
        case hardFailure(String)
    }

    /// Read existing firmware telemetry through the owning serial connection.
    /// No second reader, port open, reset or arbitrary device command is needed.
    nonisolated func requestDeviceTelemetry(board: String) {
        pendingReadsLock.withLock {
            if pendingTelemetryBoards.count < 16 { pendingTelemetryBoards.insert(board) }
        }
    }


    private func sendDeviceInfoRequest(to conn: inout SerialConnection) {
        conn.deviceInfoRequestsSent += 1
        sendToConnection(&conn, json: Self.deviceInfoRequest)
    }

    private func sendInitialState(to conn: inout SerialConnection) {
        guard let events = initialStateProvider?() else { return }
        for event in events {
            if conn.deviceInfo == nil, (event["type"] as? String) == "usage_update" {
                continue
            }
            sendEvent(event, to: &conn)
        }
    }

    @discardableResult
    private func sendEvent(_ event: [String: Any], to conn: inout SerialConnection) -> Bool {
        guard !conn.isAwaitingIdentification,
              let type = event["type"] as? String,
              Self.serialForwardedEvents.contains(type) else { return false }
        let prepared = Self.prepareForSerial(event, deviceInfo: conn.deviceInfo)
        guard let data = try? JSONSerialization.data(withJSONObject: prepared),
              let json = String(data: data, encoding: .utf8) else { return false }
        sendToConnection(&conn, json: json)
        return true
    }

    private func sendToConnection(_ conn: inout SerialConnection, json: String) {
        guard conn.connected, conn.writeHandle != nil,
              !conn.isAwaitingIdentification || json == Self.deviceInfoRequest else { return }
        let hadLineReset = conn.needsLineReset
        let prefix = conn.needsLineReset ? "\n" : ""
        let payload = Array((prefix + json + "\n").utf8)
        switch writePayload(payload, to: conn.fd) {
        case .success:
            conn.needsLineReset = false
            conn.writeBackpressureCount = 0
            conn.lastWriteAt = Date()
            lastWriteError = nil
            failedPorts.removeValue(forKey: conn.port)
        case .backpressure(let message, let partial):
            conn.needsLineReset = hadLineReset || partial
            conn.writeBackpressureCount += 1
            lastWriteError = "write backpressure for \(conn.port): \(message)"
            DaemonLogger.shared.throttledDebug(
                "ESP32",
                key: "write-backpressure:\(conn.port)",
                "\(conn.port): \(message); keeping connection open",
                minInterval: 30
            )
            if conn.writeBackpressureCount >= Self.writeBackpressureDisconnectThreshold {
                let failCount = (failedPorts[conn.port]?.failCount ?? 0) + 1
                let failure = "\(message) after \(conn.writeBackpressureCount) consecutive write stall(s)"
                conn.readToken.invalidate()
                conn.connected = false
                try? conn.writeHandle?.close()
                failedPorts[conn.port] = PortFailure(
                    error: failure,
                    isPermanent: false,
                    failCount: failCount,
                    lastAttempt: Date()
                )
                lastWriteError = "write failed for \(conn.port): \(failure)"
                DaemonLogger.shared.debug("ESP32", "\(conn.port): closing stalled serial connection for reconnect")
            }
        case .hardFailure(let message):
            conn.readToken.invalidate()
            conn.connected = false
            try? conn.writeHandle?.close()
            failedPorts[conn.port] = PortFailure(
                error: message,
                isPermanent: false,
                failCount: (failedPorts[conn.port]?.failCount ?? 0) + 1,
                lastAttempt: Date()
            )
            lastWriteError = "write failed for \(conn.port): \(message)"
        }
    }

    private func writePayload(_ payload: [UInt8], to fd: Int32) -> SerialWriteResult {
        var offset = 0
        var retryCount = 0
        let chunkSize = 128
        while offset < payload.count {
            let bytesToWrite = min(payload.count - offset, chunkSize)
            let written = payload.withUnsafeBufferPointer { buffer in
                Darwin.write(
                    fd,
                    buffer.baseAddress!.advanced(by: offset),
                    bytesToWrite
                )
            }
            if written > 0 {
                offset += written
                retryCount = 0
                if offset < payload.count {
                    usleep(10_000) // 10ms delay between chunks to let ESP32 RX buffer drain
                }
                continue
            }

            let errNo = errno
            if (written < 0 && (errNo == EAGAIN || errNo == EWOULDBLOCK)) || written == 0 {
                if retryCount < Self.writeBackpressureRetryLimit {
                    retryCount += 1
                    usleep(Self.writeBackpressureRetryUsec)
                    continue
                }
                return .backpressure(
                    "write stalled after \(offset) of \(payload.count) bytes, errno=\(errNo)",
                    partial: offset > 0
                )
            }

            return .hardFailure("write returned \(written), wrote \(offset) of \(payload.count), errno=\(errNo)")
        }
        return .success
    }

    static func provisionFingerprint(for msg: [String: Any]) -> String {
        let ssid = msg["ssid"] as? String ?? ""
        let password = msg["password"] as? String ?? ""
        let bridgeIp = msg["bridgeIp"] as? String ?? ""
        let bridgePort = msg["bridgePort"] as? Int ?? 0
        return "\(ssid)|\(password.hashValue)|\(bridgeIp)|\(bridgePort)"
    }

    /// Strip fields ESP32 doesn't need (reduce payload for small RX buffers)
    /// Shrink + strip a broadcast event into the lean payload a small ESP32
    /// display can actually buffer. Static + keyed on `DeviceInfo?` so BOTH the
    /// USB-serial path (SerialConnection) and the WiFi-WS path (cachedWifiEsp32)
    /// run the exact same transform — no drift. Mirrors bridge/src/esp32-serial.ts
    /// `prepareForSerial`.
    static func prepareForSerial(_ event: [String: Any], deviceInfo: DeviceInfo?) -> [String: Any] {
        var e = event
        let type = event["type"] as? String

        // Global strips — large metadata daemon has but small devices don't use
        e.removeValue(forKey: "modelCatalog")
        e.removeValue(forKey: "ollamaStatus")
        e.removeValue(forKey: "tokenStatus")

        if type == "usage_update" {
            e.removeValue(forKey: "extraUsageEnabled")
            e.removeValue(forKey: "extraUsageMonthlyLimit")
            e.removeValue(forKey: "extraUsageUsedCredits")
            e.removeValue(forKey: "extraUsageUtilization")
            e.removeValue(forKey: "costSpent")
            e.removeValue(forKey: "costLimit")
            e.removeValue(forKey: "sessionPercent")
            e.removeValue(forKey: "resetTime")
            e.removeValue(forKey: "resetDate")
        } else if type == "state_update" {
            e.removeValue(forKey: "agentCapabilities")
            e.removeValue(forKey: "billingType")
            e.removeValue(forKey: "remoteUrl")
            e.removeValue(forKey: "moduleHealth")
            e.removeValue(forKey: "subscriptions")
            e.removeValue(forKey: "options")
            e.removeValue(forKey: "suggestedPrompt")
            e.removeValue(forKey: "question")
            e.removeValue(forKey: "pairingUrl")
            e.removeValue(forKey: "gatewayDeviceId")
            e.removeValue(forKey: "gatewayAuthRequestId")
            e.removeValue(forKey: "gatewayAuthMessage")
            e.removeValue(forKey: "voiceAssistantText")
            e.removeValue(forKey: "voiceAssistantResponseText")
            // Keep gatewayAvailable and gatewayHasError — ESP32 needs them for crayfish rendering
        } else if type == "timeline_event" || type == "timeline_history" {
            // Cap timeline text to the firmware's byte-sized TimelineEntry buffers
            // (raw[120]/detail[200]/projectName[40]). Uncapped, the board's strncpy
            // does the cut — mid-UTF-8 for 한글/CJK — and the card/ticker renders a
            // broken trailing glyph. Mirrors the Node bridge `stamp` shrink
            // (bridge/src/esp32-serial.ts). `localHm` is already stamped at source
            // (daemonTimelineEntryDict).
            func shrinkEntry(_ entry: [String: Any]) -> [String: Any] {
                var o = entry
                o["raw"] = limitUtf8Bytes(entry["raw"], 119)
                if entry["detail"] != nil { o["detail"] = limitUtf8Bytes(entry["detail"], 199) }
                if entry["projectName"] != nil { o["projectName"] = limitUtf8Bytes(entry["projectName"], 39) }
                return o
            }
            if type == "timeline_event" {
                if let entry = e["entry"] as? [String: Any] { e["entry"] = shrinkEntry(entry) }
            } else if let entries = e["entries"] as? [[String: Any]] {
                // The firmware ring keeps at most 64 rows (TIMELINE_MAX_ENTRIES),
                // but the row cap alone is not enough: a busy afternoon of CJK
                // entries made the 64-row frame ~37 KB — far past the boards'
                // 4 KB line buffer, so serial firmware discarded it silently and
                // the WiFi WS client on heap-tight boards dropped the socket,
                // reconnected, got the same frame, and flapped forever. Budget
                // the shipped history by BYTES, newest first, so the frame
                // always fits what a board can actually ingest.
                e["entries"] = Self.budgetTimelineEntries(entries.suffix(64).map(shrinkEntry))
            }
        }
        return shapeSessionsList(e, type: type, deviceInfo: deviceInfo, sessionCap: Self.serialSessionsCap)
    }

    /// Node parity: SERIAL_SESSIONS_CAP in bridge/src/esp32-serial.ts.
    static let serialSessionsCap = 10

    /// Total byte budget for a shipped timeline_history frame. The smallest
    /// board line buffer is 4096 (util/line_buffer defaults; TRMNL 7.5" is 8192)
    /// — anything larger is discarded whole on-device, so shipping it is pure
    /// waste at best and a WS-client killer at worst.
    static let timelineHistoryByteBudget = 3500

    /// Keep the NEWEST entries whose summed JSON size fits the byte budget,
    /// preserving chronological order for the ones that survive.
    static func budgetTimelineEntries(_ entries: [[String: Any]]) -> [[String: Any]] {
        var kept: [[String: Any]] = []
        var total = 0
        for entry in entries.reversed() {
            guard let data = try? JSONSerialization.data(withJSONObject: entry) else { continue }
            // +1 for the array comma; the envelope overhead lives in the
            // budget's headroom (4096 - 3500).
            if total + data.count + 1 > timelineHistoryByteBudget { break }
            total += data.count + 1
            kept.append(entry)
        }
        return kept.reversed()
    }

    /// Fair per-agentType session pick under the cap — a direct port of
    /// `roundRobinByAgentType` (bridge/src/esp32-serial.ts): one session per
    /// agent type per round, alive-then-active first within each type, so a
    /// burst of observed Claude sessions can't evict the codex/opencode rows.
    static func roundRobinByAgentType(_ sessions: [[String: Any]], cap: Int) -> [[String: Any]] {
        guard sessions.count > cap else { return sessions }

        var groups: [String: [[String: Any]]] = [:]
        var order: [String] = []
        for s in sessions {
            let key = s["agentType"] as? String ?? ""
            if groups[key] == nil { groups[key] = []; order.append(key) }
            groups[key]!.append(s)
        }

        func rank(_ s: [String: Any]) -> Int {
            let alive = ((s["alive"] as? Bool) ?? false) ? 1 : 0
            let state = s["state"] as? String ?? ""
            let active = (!state.isEmpty && state != "idle") ? 1 : 0
            return alive * 2 + active
        }
        for key in order {
            // Stable for ties — enumerate to keep the original index as the
            // secondary sort key (Swift's sort is not guaranteed stable).
            groups[key] = groups[key]!.enumerated()
                .sorted { a, b in
                    let ra = rank(a.element), rb = rank(b.element)
                    return ra != rb ? ra > rb : a.offset < b.offset
                }
                .map { $0.element }
        }

        var result: [[String: Any]] = []
        var progressed = true
        while result.count < cap && progressed {
            progressed = false
            for key in order {
                guard !groups[key]!.isEmpty else { continue }
                result.append(groups[key]!.removeFirst())
                progressed = true
                if result.count >= cap { break }
            }
        }
        return result
    }

    // BEGIN GENERATED COMPACT SESSION LABELS — bridge/generate-compact-session-labels.mjs
    // Source SHA256: 8bc55d65347d5d8ead6d5b4b29a5e13af92e4bce56026baf4513ac9b41f1b6cd
    nonisolated static func compactSessionLabels(_ rows: [(id: String, name: String)], board: String? = nil) -> [String: String] {
        let cap = board == "ttgo_t_display" ? 12 : 32
        func compact(_ value: String) -> String {
            var output = "", used = 0
            for scalar in value.unicodeScalars {
                let part = String(scalar), size = String(scalar).utf8.count
                if used + size > cap { break }
                output += part; used += size
            }
            return output
        }
        var groups: [String: [String]] = [:]
        for row in rows {
            let base = compact(row.name.isEmpty ? "Session" : row.name)
            if !(groups[base] ?? []).contains(row.id) { groups[base, default: []].append(row.id) }
        }
        var labels: [String: String] = [:]
        for (base, members) in groups {
            let ids = members.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
            for (index, id) in ids.enumerated() {
                labels[id] = ids.count > 1 ? "\(base) #\(index + 1)" : base
            }
        }
        return labels
    }
    // END GENERATED COMPACT SESSION LABELS

    // BEGIN GENERATED IPS10 ROSTER — bridge/generate-ips10-roster.mjs
    // Source SHA256: 2db0d200789870c7b53b86629b27d3702f3025661d590cf7446fe0273c2e8c0c
    nonisolated static func ips10RosterIndices(total: Int, attention: Int, cap: Int, nowMs: Double) -> [Int] {
        guard cap > 0, total > 0 else { return [] }
        if total <= cap { return Array(0..<total) }
        let pinned = min(attention, 3, cap - 1)
        let slots = cap - pinned, remaining = total - pinned
        let phase = Int(max(0, nowMs) / 60000)
        let offset = (phase * slots) % remaining
        return Array(0..<pinned) + (0..<slots).map { pinned + (offset + $0) % remaining }
    }
    // END GENERATED IPS10 ROSTER

    /// IPS10 roster: generated bounded selection kernel, stable within each
    /// minute. Up to three attention rows stay pinned; every other row rotates.
    static func stableCardRoster(_ sessions: [[String: Any]], cap: Int, nowMs: Double = Date().timeIntervalSince1970 * 1000) -> [[String: Any]] {
        let alive = sessions.filter { ($0["alive"] as? Bool) ?? true }
        guard alive.count > cap else { return alive }
        let isAwaiting: ([String: Any]) -> Bool = { ($0["state"] as? String)?.hasPrefix("awaiting") == true }
        let awaiting = alive.filter(isAwaiting)
        let formatter = ISO8601DateFormatter()
        func started(_ s: [String: Any]) -> Double {
            guard let raw = s["startedAt"] as? String, let d = formatter.date(from: raw) else { return 0 }
            return d.timeIntervalSince1970
        }
        let rest = alive.filter { !isAwaiting($0) }.enumerated()
            .sorted { a, b in
                let sa = started(a.element), sb = started(b.element)
                return sa != sb ? sa > sb : a.offset < b.offset
            }
            .map(\.element)
        let ordered = awaiting.sorted { (($0["id"] as? String) ?? "") < (($1["id"] as? String) ?? "") } + rest
        let picked = ips10RosterIndices(total: ordered.count, attention: awaiting.count, cap: cap, nowMs: nowMs).map { ordered[$0] }
        return picked.sorted { (($0["id"] as? String) ?? "") < (($1["id"] as? String) ?? "") }
    }

    private static func shapeSessionsList(_ event: [String: Any], type: String?, deviceInfo: DeviceInfo?, sessionCap: Int) -> [String: Any] {
        var e = event
        if type == "sessions_list" {
            e.removeValue(forKey: "assistants")
            e.removeValue(forKey: "externalTasks")
            // Per-session fields the device needs, with serial-size caps. Mirrors the Node
            // bridge's prepareForSerial map (bridge/src/esp32-serial.ts) so the App-Store Swift
            // daemon drives the same IPS10 D1 cards + pixel-office (project pods, desks, real
            // option buttons) even when no CLI daemon is running. Dead sessions excluded.
            func lim(_ v: Any?, _ n: Int) -> String { limitUtf8Bytes(v, n) }
            if let sessions = e["sessions"] as? [[String: Any]] {
                // Cap the roster like Node (SERIAL_SESSIONS_CAP=10,
                // roundRobinByAgentType). Uncapped, an afternoon of many
                // observed Claude sessions pushed the frame past the boards'
                // 4 KB line buffer: serial firmware silently discards the
                // line (stale cards), but the WiFi WS client CLOSES on it —
                // the chronic connect→choke→reconnect flap of every
                // WiFi-only board whenever session count was high.
                let aliveSessions = sessions.filter { s in (s["alive"] as? Bool) ?? true }
                let isIps10 = deviceInfo?.board == "ips_10"
                // IPS10 pages stay stable for a minute, then visit the next cohort.
                if isIps10 || aliveSessions.count > sessionCap {
                    e["rosterRotating"] = isIps10 && aliveSessions.count > sessionCap
                    if aliveSessions.count > sessionCap { e["total"] = aliveSessions.count }
                }
                e["sessions"] = (isIps10
                    ? Self.stableCardRoster(aliveSessions, cap: sessionCap)
                    : Self.roundRobinByAgentType(aliveSessions, cap: sessionCap))
                    .map { s -> [String: Any] in
                        var o: [String: Any] = [
                            "id": lim(s["id"], 31),
                            "projectName": lim(s["projectName"], 39),
                            "modelName": lim(s["modelName"], 31),
                            "agentType": lim(s["agentType"], 15),
                            "state": lim(s["state"], 19),
                            "alive": s["alive"] ?? true,
                            "currentTool": lim(s["currentTool"], 39),
                            // Clean per-session one-liner ("Editing auth.ts") from the
                            // shared activity pipeline — glance surfaces (TRMNL 7.5" cards,
                            // XTeink X3/X4 rows) render this instead of the raw tool name.
                            // Without it the device falls back to "Bash". Mirrors the Node
                            // bridge serial map (bridge/src/esp32-serial.ts activity cap 79).
                            "activity": lim(s["activity"], 79),
                            "ciPhase": CiWaitVisual.compactPhase(s["waitingOn"] as? [String: Any]),
                            "promptType": lim(s["promptType"], 19),
                            "question": lim(s["question"], 159)
                        ]
                        for (key, value) in DeviceControllerRules.compactCapabilities(s) { o[key] = value }
                        if let request = s["requestId"] as? String, !request.isEmpty { o["requestId"] = lim(request, 39) }
                        // Managed-session permission mode — knob INTENT label.
                        if let pm = s["permissionMode"] as? String, !pm.isEmpty {
                            o["permissionMode"] = lim(pm, 19)
                        }
                        if let count = BackgroundDevicePolicy.decode(s["backgroundTaskCount"]) {
                            o["backgroundTaskCount"] = count
                        }
                        if let p = s["port"] { o["port"] = p }
                        if let es = s["elapsedSec"] { o["elapsedSec"] = es }
                        if let op = s["options"] { o["options"] = op }
                        // IPS10-only additive census. Old firmware ignores it;
                        // other boards keep their byte-for-byte baseline fields.
                        if deviceInfo?.board == "ips_10", let c = s["subagents"] as? [String: Any],
                           let active = c["active"] as? Int, let peak = c["peak"] as? Int,
                           let completed = c["completed"] as? Int,
                           (0...65535).contains(active), (0...65535).contains(peak), (0...65535).contains(completed) {
                            o["subagents"] = ["active": active, "peak": peak, "completed": completed]
                        }
                        // Coordination census: workers spawned that still run +
                        // background jobs the session waits on (Node parity).
                        if deviceInfo?.board == "ips_10", let k = s["coordination"] as? [String: Any],
                           let jobs = k["backgroundJobs"] as? Int, let spawned = k["spawnedActive"] as? Int,
                           (0...65535).contains(jobs), (0...65535).contains(spawned) {
                            o["coordination"] = ["backgroundJobs": jobs, "spawnedActive": spawned]
                        }
                        // Daemon-computed latest milestone (TIMELINE parity for the
                        // IPS10 cards). Omitted when absent — empty strings would
                        // cost ~50 bytes/session on the 4KB serial line budget.
                        let lastText = lim(s["lastEventText"], 99)
                        if !lastText.isEmpty {
                            o["lastEventText"] = lastText
                            let lastTask = lim(s["lastEventTask"], 39)
                            if !lastTask.isEmpty { o["lastEventTask"] = lastTask }
                            let lastHm = lim(s["lastEventHm"], 5)
                            if !lastHm.isEmpty { o["lastEventHm"] = lastHm }
                        }
                        return o
                    }
            }
        }

        if type == "sessions_list", deviceInfo?.board == "ips_10",
           JSONSerialization.isValidJSONObject(e),
           let bytes = try? JSONSerialization.data(withJSONObject: e),
           bytes.count > Self.timelineHistoryByteBudget,
           let rows = e["sessions"] as? [[String: Any]] {
            e["sessions"] = rows.map { row in
                var baseline = row
                baseline.removeValue(forKey: "subagents")
                baseline.removeValue(forKey: "coordination")
                return baseline
            }
        }

        if type == "sessions_list", let raw = event["sessions"] as? [[String: Any]],
           var rows = e["sessions"] as? [[String: Any]] {
            let labels = Self.compactSessionLabels(raw.filter { ($0["alive"] as? Bool) != false }.map { s in
                (id: s["id"] as? String ?? "", name: ProjectNameResolver.compactProjectName(
                    s["projectName"] as? String ?? "", cwd: s["cwd"] as? String))
            }, board: deviceInfo?.board)
            for i in rows.indices {
                guard let original = raw.first(where: { Self.limitUtf8Bytes($0["id"], 31) == rows[i]["id"] as? String }),
                      let label = labels[original["id"] as? String ?? ""], label != rows[i]["projectName"] as? String else { continue }
                rows[i]["displayName"] = Self.limitUtf8Bytes(label, 39)
                e["sessions"] = rows
                if !JSONSerialization.isValidJSONObject(e)
                    || ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
                    rows[i].removeValue(forKey: "displayName")
                }
            }
            e["sessions"] = rows
        }

        // Before the ESP32 has identified itself, keep the first burst lean.
        // CDC devices are the ones that have been stalling on the initial
        // payload, so strip the high-volume fields until device_info lands.
        if deviceInfo == nil, type == "state_update" {
            e.removeValue(forKey: "moduleHealth")
            e.removeValue(forKey: "subscriptions")
            e.removeValue(forKey: "voiceAssistantState")
            e.removeValue(forKey: "voiceAssistantText")
            e.removeValue(forKey: "voiceAssistantResponseText")
            e.removeValue(forKey: "pairingUrl")
            e.removeValue(forKey: "gatewayDeviceId")
            e.removeValue(forKey: "gatewayAuthRequestId")
            e.removeValue(forKey: "gatewayAuthMessage")
            e.removeValue(forKey: "remoteUrl")
        }
        if type == "sessions_list" {
            e.removeValue(forKey: "dot")
            #if AGENTDECK_DOT_PREVIEW
            if let raw = event["dot"] as? [String: Any], JSONSerialization.isValidJSONObject(raw),
               let bytes = try? JSONSerialization.data(withJSONObject: raw),
               let dot = try? JSONDecoder().decode(DotSurfaceSnapshot.self, from: bytes), dot.configured {
                let now = Int(Date().timeIntervalSince1970 * 1000)
                var compact: [String: Any] = ["configured": true, "hosting": dot.hosting,
                    "reportState": dot.reportState as Any? ?? NSNull(), "reportedAt": dot.reportedAt as Any? ?? NSNull(),
                    "expiresAt": dot.expiresAt as Any? ?? NSNull(), "code": dot.phase(at: now),
                    "validForMs": dot.validForMs ?? 0]
                if let appearance = dot.appearance?.compactDictionary { compact["appearance"] = appearance }
                if let relation = dot.relation, relation.evidence == "dot_report" {
                    compact["relation"] = ["kind": relation.kind, "direction": relation.direction, "stage": relation.stage,
                        "target": relation.target.map { Self.limitUtf8Bytes($0, DotAppearanceRules.relationBytes) } as Any? ?? NSNull(),
                        "receivedAt": relation.receivedAt, "evidence": "dot_report"]
                }
                e["dot"] = compact
                if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
                    compact.removeValue(forKey: "appearance"); e["dot"] = compact
                    if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
                        compact.removeValue(forKey: "relation"); e["dot"] = compact
                    }
                }
            }
            if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget,
               let dot = e["dot"] as? [String: Any] {
                e["dot"] = ["configured": true, "hosting": dot["hosting"] ?? false, "code": dot["code"] ?? 7, "validForMs": dot["validForMs"] ?? 0]
                if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget { e.removeValue(forKey: "dot") }
            }
            #endif
        }
        // Deck artwork never displaces an actionable row. Drop the tiny tiles
        // first, then the optional signals if even the phases do not fit.
        if type == "sessions_list", let advertised = event["assistants"] {
            let rows = DeckAssistant.fromWire(advertised)
            e["assistants"] = rows.map { $0.wire(compact: true) }
            if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
                e["assistants"] = rows.map { ["id": $0.id, "phase": $0.phase] }
                if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
                    e.removeValue(forKey: "assistants")
                }
            }
        }
        if type == "sessions_list" {
            var items = ExternalTaskSnapshot.fromWire(event["externalTasks"]).map { $0.wire(readOnly: true) }
            while !items.isEmpty {
                e["externalTasks"] = ["version": 1, "items": items] as [String: Any]
                if ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) <= Self.timelineHistoryByteBudget { break }
                e.removeValue(forKey: "externalTasks")
                items.removeLast()
            }
        }
        if type == "sessions_list", let rows = e["sessions"] as? [[String: Any]],
           ((try? JSONSerialization.data(withJSONObject: e).count) ?? Int.max) > Self.timelineHistoryByteBudget {
            if rows.count > 1 { return shapeSessionsList(event, type: type, deviceInfo: deviceInfo, sessionCap: rows.count - 1) }
            if !rows.isEmpty {
                var row = rows[0]
                row["options"] = [[String: Any]](); row["question"] = ""; row["requestId"] = ""; row["controllerAnswerable"] = false
                e["sessions"] = [row]
            }
        }
        if Self.needsLegacyCodexAppAlias(deviceInfo) {
            e = Self.aliasCodexAppAgentTypes(e) as? [String: Any] ?? e
        }
        return e
    }

    private static func parseDeviceInfo(from data: String) -> DeviceInfo? {
        for line in data
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .split(separator: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard trimmed.hasPrefix("{"),
                  let jsonData = trimmed.data(using: .utf8),
                  let msg = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any],
                  (msg["type"] as? String) == "device_info" else { continue }
            return deviceInfo(message: msg)
        }
        return nil
    }

    private static func needsLegacyCodexAppAlias(_ deviceInfo: DeviceInfo?) -> Bool {
        guard deviceInfo?.board == "round_amoled" else { return false }
        // Round AMOLED v0.1.0 predates codex-app and falls back to the
        // Claude creature for unknown agent types. Newer firmware advertises
        // protocolRevision 2 / v0.1.1 and can render codex-app directly.
        if (deviceInfo?.protocolRevision ?? 0) >= 2 { return false }
        return !isVersion(deviceInfo?.version, atLeast: "0.1.1")
    }

    private static func isVersion(_ version: String?, atLeast minimum: String) -> Bool {
        guard let version else { return false }
        let lhs = version.split(separator: ".").map { Int($0) ?? 0 }
        let rhs = minimum.split(separator: ".").map { Int($0) ?? 0 }
        let count = max(lhs.count, rhs.count)
        for idx in 0..<count {
            let l = idx < lhs.count ? lhs[idx] : 0
            let r = idx < rhs.count ? rhs[idx] : 0
            if l != r { return l > r }
        }
        return true
    }

    private static func aliasCodexAppAgentTypes(_ value: Any) -> Any {
        if let dict = value as? [String: Any] {
            var mapped: [String: Any] = [:]
            for (key, child) in dict {
                if key == "agentType", (child as? String) == "codex-app" {
                    mapped[key] = "codex-cli"
                } else {
                    mapped[key] = aliasCodexAppAgentTypes(child)
                }
            }
            return mapped
        }
        if let array = value as? [Any] {
            return array.map { aliasCodexAppAgentTypes($0) }
        }
        return value
    }

    /// Truncate to a UTF-8 BYTE budget on a character boundary. Firmware buffers
    /// are byte-sized (`char raw[120]` …); the old `String.prefix(n)` counted
    /// Characters, so n=39 한글 graphemes could still be 117 bytes — the board's
    /// strncpy then cut mid-sequence and the panel drew a broken glyph. Mirrors
    /// the Node bridge `limitString` (bridge/src/esp32-serial.ts).
    nonisolated static func limitUtf8Bytes(_ v: Any?, _ maxBytes: Int) -> String {
        guard let s = v as? String else { return "" }
        if s.utf8.count <= maxBytes { return s }
        var out = ""
        var used = 0
        for ch in s {
            let n = String(ch).utf8.count
            if used + n > maxBytes { break }
            out.append(ch)
            used += n
        }
        return out
    }

    // MARK: - Constants

    static let serialForwardedEvents: Set<String> = [
        "state_update", "usage_update", "sessions_list",
        "connection", "display_state",
        "timeline_event", "timeline_history"
    ]

    // MARK: - WiFi-WS ESP32 (Node parity)

    /// Reconstruct a `DeviceInfo` from a cached WiFi-ESP32 device dict
    /// (`cachedWifiEsp32[...].devices.first`) so the WiFi path feeds
    /// `prepareForSerial` the same board/version/protocolRevision context the
    /// USB-serial path gets — keeps per-board caps and legacy aliases identical.
    static func wifiDeviceInfo(_ dict: [String: Any]?) -> DeviceInfo? {
        guard let dict, let board = dict["board"] as? String else { return nil }
        return DeviceInfo(
            board: board,
            version: dict["version"] as? String,
            protocolRevision: dict["protocolRevision"] as? Int,
            wifiConfigured: nil,
            wifiConnected: nil,
            repaintCount: dict["repaintCount"] as? Int,
            fullRefreshCount: dict["fullRefreshCount"] as? Int)
    }

    /// The payload a WiFi-WS ESP32 *display* board should receive for a broadcast
    /// event, or `nil` to drop it (not display-forwardable). A WiFi board is a
    /// display client, not a dashboard: it gets the same whitelisted +
    /// `prepareForSerial`-shrunk stream as a USB-serial board, never the full
    /// dashboard fanout (which overran its buffer over 2.4 GHz and flapped the
    /// socket every few seconds). Mirrors the `esp32 eventTransformer` in
    /// bridge/src/daemon-server.ts.
    static func wifiEsp32Forward(_ event: [String: Any], deviceInfo: DeviceInfo?) -> [String: Any]? {
        guard let type = event["type"] as? String, serialForwardedEvents.contains(type) else { return nil }
        return prepareForSerial(event, deviceInfo: deviceInfo)
    }
}
#endif
