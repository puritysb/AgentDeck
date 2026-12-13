#if os(macOS)
import Darwin
import XCTest
@testable import AgentDeck

/// Regression guard for the #327 serial ownership model.
///
/// The 2026-09-13 incident: the Node daemon went latency-silent at host load
/// 600–800, the macOS app promoted a fallback daemon on 9121 and opened the
/// same USB boards — two readers on one TTY steal each other's bytes instead
/// of failing cleanly, and two flashes corrupted. The guard this pins is a
/// truth table decided on every 10 s poll cycle:
///
///   1. a live suspension (the Swift twin of the Node flash lease — the
///      sandbox cannot read ~/.agentdeck, so it arrives over HTTP) keeps every
///      port closed, and expiry is enforced on read, never by a timer;
///   2. the LOWEST live daemon port in the window owns serial, so a fallback
///      hub defers to the incumbent and releases ports it grabbed earlier;
///   3. everything else owns the ports as before.
final class SerialOwnershipGuardTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_789_000_000)

    // MARK: sibling deferral

    func testFallbackPortDefersToCanonicalSibling() {
        // The incident topology: this app fell back to 9121 while the Node
        // daemon still answered on 9120.
        let d = ESP32Serial.ownershipDecision(ownPort: 9121, siblingPort: 9120, suspendedUntil: nil, now: now)
        XCTAssertEqual(d, .deferToSibling)
    }

    func testCanonicalDaemonKeepsSerialAgainstHigherPortSibling() {
        // Symmetric rule: the incumbent on 9120 is the owner; a sibling that
        // somehow lives on a HIGHER port defers to it, not the other way.
        let d = ESP32Serial.ownershipDecision(ownPort: 9120, siblingPort: 9121, suspendedUntil: nil, now: now)
        XCTAssertEqual(d, .own)
    }

    func testNoSiblingOrUnknownPortOwns() {
        XCTAssertEqual(ESP32Serial.ownershipDecision(ownPort: 9120, siblingPort: nil, suspendedUntil: nil, now: now), .own)
        // Own port unknown (0) → the sibling gate is skipped, never inverted
        // into a deferral for a daemon that cannot know better.
        XCTAssertEqual(ESP32Serial.ownershipDecision(ownPort: 0, siblingPort: 9120, suspendedUntil: nil, now: now), .own)
    }

    // MARK: suspension (the in-memory flash lease)

    func testSuspensionBeatsSiblingAndOwnership() {
        // A flash lease outranks topology: the flasher owns the ports, no
        // matter which daemon is canonical.
        let until = now.addingTimeInterval(60)
        XCTAssertEqual(
            ESP32Serial.ownershipDecision(ownPort: 9121, siblingPort: 9120, suspendedUntil: until, now: now),
            .suspended
        )
        XCTAssertEqual(
            ESP32Serial.ownershipDecision(ownPort: 9120, siblingPort: nil, suspendedUntil: until, now: now),
            .suspended
        )
    }

    func testExpiredSuspensionReadsAsExpiredOnReadNotByTimer() {
        // Expiry is enforced where the lease is read: a stale lease must stop
        // being true with nothing running to end it (CLI killed mid-flash).
        let expired = now.addingTimeInterval(-1)
        XCTAssertEqual(
            ESP32Serial.ownershipDecision(ownPort: 9121, siblingPort: nil, suspendedUntil: expired, now: now),
            .own
        )
    }

    // MARK: suspend/resume semantics on the actor

    func testSuspendClampsAndNeverShortensALiveLease() async {
        let serial = ESP32Serial()
        let (until, _) = await serial.suspendSerial(seconds: 10_000, reason: "test")
        // Clamped to the Node lease ceiling (900s = 15 min).
        XCTAssertLessThanOrEqual(until.timeIntervalSinceNow, 900 + 5, "seconds must clamp to 900")
        XCTAssertGreaterThan(until.timeIntervalSinceNow, 0)

        let (until2, _) = await serial.suspendSerial(seconds: 1, reason: "test")
        XCTAssertGreaterThanOrEqual(until2, until.addingTimeInterval(-1),
                                    "a second suspension must never shorten a live lease")

        // Resume is idempotent and reports the prior state both times.
        let was = await serial.resumeSerial()
        XCTAssertTrue(was)
        let wasAgain = await serial.resumeSerial()
        XCTAssertFalse(wasAgain)
    }
}

/// The USB vendor gate in front of port detection: a CDC-ACM port the name
/// patterns accept is still never opened when its vendor is known and not an
/// ESP32 serial bridge (an LG monitor's "USB Controls" reset its display link
/// on AgentDeck JSON). Mirror of the Node `ESP32 serial USB vendor gate` suite.
final class ESP32SerialVendorGateTests: XCTestCase {
    func testESP32SerialBridgesAreAllowed() {
        for vendorID in [0x303A, 0x1A86, 0x10C4, 0x2886] {
            XCTAssertTrue(ESP32Serial.esp32USBVendorIDs.contains(vendorID))
            XCTAssertTrue(ESP32Serial.isAllowedSerialVendor(vendorID))
        }
    }

    func testForeignVendorIsRejected() {
        XCTAssertFalse(ESP32Serial.isAllowedSerialVendor(0x043E))  // LG Electronics
        XCTAssertFalse(ESP32Serial.isAllowedSerialVendor(0x05AC))  // Apple
    }

    func testUnresolvedVendorKeepsPatternOnlyBehavior() {
        XCTAssertTrue(ESP32Serial.isAllowedSerialVendor(nil))
    }

    func testSupportedVendorSet() {
        XCTAssertEqual(ESP32Serial.esp32USBVendorIDs, [0x303A, 0x1A86, 0x10C4, 0x2886])
    }
}

final class NativeCDCIdentificationTests: XCTestCase {
    private let cdc = ESP32Serial.DetectedPort(path: "/dev/cu.usbmodem8301", registryID: 41)
    private let uart = ESP32Serial.DetectedPort(path: "/dev/cu.wchusbserial1", registryID: 42)

    func testUnidentifiedCDCClosesAndSkipsTheSameUSBServiceUntilReplug() async throws {
        let serial = ESP32Serial()
        let sockets = try makeSocketPair()
        defer { Darwin.close(sockets.peer) }
        let openedAt = ContinuousClock.now
        await serial.registerOpenedDescriptor(candidate: cdc, descriptor: sockets.serial, now: openedAt)
        XCTAssertEqual(readAvailable(sockets.peer), [#"{"type":"device_info_request"}"#])

        // Raw traffic or a malformed identification must not release normal
        // traffic or keep the port open beyond the identification deadline.
        await serial.handleReadData(port: cdc.path, data: "boot log\n{\"type\":\"device_info\",\"board\":\"\"}\n")
        await serial.broadcast(["type": "display_state", "displayOn": true])
        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(31)))
        XCTAssertEqual(readAvailable(sockets.peer), [#"{"type":"device_info_request"}"#])
        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(34)))
        XCTAssertEqual(readAvailable(sockets.peer), [#"{"type":"device_info_request"}"#])
        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(44)))
        XCTAssertEqual(readAvailable(sockets.peer), [])
        let beforeDeadline = await serial.connectionCount
        XCTAssertEqual(beforeDeadline, 1)

        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(45)))
        let afterDeadline = await serial.connectionCount
        XCTAssertEqual(afterDeadline, 0)
        // Another thread can reuse the closed descriptor number before
        // this task resumes. The retained nonblocking peer sees EOF only
        // after the original endpoint closes (an open idle peer gives EAGAIN).
        var byte: UInt8 = 0
        XCTAssertEqual(Darwin.read(sockets.peer, &byte, 1), 0)

        let stillPluggedIn = await serial.portsEligibleForOpen([cdc, uart])
        XCTAssertEqual(stillPluggedIn, [uart])
        let unknownRegistry = ESP32Serial.DetectedPort(path: cdc.path)
        let registryUnavailable = await serial.portsEligibleForOpen([unknownRegistry])
        XCTAssertTrue(registryUnavailable.isEmpty)

        // A quick replug can reuse the BSD path without an intervening poll.
        let replugged = ESP32Serial.DetectedPort(path: cdc.path, registryID: 43)
        let afterQuickReplug = await serial.portsEligibleForOpen([replugged])
        XCTAssertEqual(afterQuickReplug, [replugged])
        await serial.stop()
    }

    func testObservedRemovalClearsExclusionWhenRegistryIdentityIsUnavailable() async throws {
        let serial = ESP32Serial()
        let sockets = try makeSocketPair()
        defer { Darwin.close(sockets.peer) }
        let port = ESP32Serial.DetectedPort(path: cdc.path)
        let openedAt = ContinuousClock.now
        await serial.registerOpenedDescriptor(candidate: port, descriptor: sockets.serial, now: openedAt)
        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(45)))

        let stillPluggedIn = await serial.portsEligibleForOpen([port])
        XCTAssertTrue(stillPluggedIn.isEmpty)
        _ = await serial.portsEligibleForOpen([])
        let afterReplug = await serial.portsEligibleForOpen([port])
        XCTAssertEqual(afterReplug, [port])
        await serial.stop()
    }

    func testReplacementSerialModuleRetainsRejectionUntilUSBServiceChanges() async throws {
        // Isolate the synthetic attachment from other cases using the shared
        // production store in this app process.
        let port = ESP32Serial.DetectedPort(path: "/dev/cu.usbmodem790-test", registryID: 79)
        let original = SerialModule(daemonPort: 19440)
        let sockets = try makeSocketPair()
        defer { Darwin.close(sockets.peer) }
        let openedAt = ContinuousClock.now
        await original.serial.registerOpenedDescriptor(candidate: port, descriptor: sockets.serial, now: openedAt)
        await original.serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(45)))
        await original.stop()

        let replacement = SerialModule(daemonPort: 9120)
        let stillPluggedIn = await replacement.serial.portsEligibleForOpen([port])
        XCTAssertTrue(stillPluggedIn.isEmpty)

        let replugged = ESP32Serial.DetectedPort(path: port.path, registryID: 80)
        let afterReplug = await replacement.serial.portsEligibleForOpen([replugged])
        XCTAssertEqual(afterReplug, [replugged])
    }

    func testIdentifiedCDCAndUnidentifiedUARTKeepSendingAfterCDCDeadline() async throws {
        let serial = ESP32Serial()
        let cdcSockets = try makeSocketPair()
        let uartSockets = try makeSocketPair()
        defer {
            Darwin.close(cdcSockets.peer)
            Darwin.close(uartSockets.peer)
        }
        let openedAt = ContinuousClock.now
        await serial.registerOpenedDescriptor(candidate: cdc, descriptor: cdcSockets.serial, now: openedAt)
        await serial.registerOpenedDescriptor(candidate: uart, descriptor: uartSockets.serial, now: openedAt)
        _ = readAvailable(cdcSockets.peer)
        _ = readAvailable(uartSockets.peer)

        await serial.handleReadData(port: cdc.path, data: "{\"type\":\"device_info\",\"board\":\"round_amoled\"}\n")
        await serial.sendHeartbeat(at: openedAt.advanced(by: .seconds(46)))
        let count = await serial.connectionCount
        XCTAssertEqual(count, 2)
        XCTAssertTrue(readAvailable(cdcSockets.peer).contains(#"{"type":"keepalive"}"#))
        XCTAssertTrue(readAvailable(uartSockets.peer).contains(#"{"type":"keepalive"}"#))
        await serial.stop()
    }

    // Exercise real descriptor teardown and outgoing bytes without opening any
    // of the Mac's serial devices or starting discovery in the test runner.
    private func makeSocketPair() throws -> (serial: Int32, peer: Int32) {
        var descriptors = [Int32](repeating: -1, count: 2)
        guard socketpair(AF_UNIX, SOCK_STREAM, 0, &descriptors) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
        for fd in descriptors {
            if fcntl(fd, F_SETFL, O_NONBLOCK) == -1 {
                let error = POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                for descriptor in descriptors { Darwin.close(descriptor) }
                throw error
            }
        }
        return (descriptors[0], descriptors[1])
    }

    private func readAvailable(_ socket: Int32) -> [String] {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = Darwin.read(socket, &bytes, bytes.count)
        guard count > 0 else { return [] }
        return String(decoding: bytes.prefix(count), as: UTF8.self).split(separator: "\n").map(String.init)
    }
}
#endif
