#if os(macOS)
// LocalTrustWiringTests.swift — the same-machine trust rule as this daemon
// applies it, not only as LocalTrustRules evaluates it. LocalTrustVectorsTests
// drives the evaluator and HttpAccessPolicyTests takes `isLocal` as an input,
// so reverting the HTTP policy to plain same-machine trust, or deleting the
// WebSocket handshake's Origin check, used to leave the whole suite green.

import Foundation
import Network
import XCTest
@testable import AgentDeck

/// The HTTP access policy through `DaemonServer.accessPolicyResponse`, the
/// function the installed policy calls.
final class DaemonAccessPolicyWiringTests: XCTestCase {
    private func request(_ head: String, from remoteIP: String = "127.0.0.1", ownerVerified: Bool = true) -> HTTPServer.HTTPRequest {
        var parsed = HTTPServer.parseHTTPRequest(Data((head + "\r\n\r\n").utf8), remoteIP: remoteIP)
        parsed.peerOwnedByUser = ownerVerified
        return parsed
    }

    private func decision(_ request: HTTPServer.HTTPRequest) -> HTTPServer.HTTPResponse? {
        DaemonServer.accessPolicyResponse(for: request, daemonPort: 9120)
    }

    func testALocalProgramKeepsSameMachineTrust() {
        XCTAssertNil(decision(request("POST /hooks/Stop HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nContent-Type: application/json")))
        XCTAssertNil(decision(request("GET /status HTTP/1.1\r\nHost: localhost:9120")))
        XCTAssertNil(decision(request("POST /apme/vibe HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nOrigin: http://127.0.0.1:9120")),
                     "the dashboard this daemon serves posts with its own origin")
    }

    func testOnlyVerifiedLocalOwnerCanRequestHandover() {
        for path in ["/shutdown", "/stand-down", "/stand-down/commit"] {
            let head = "POST \(path) HTTP/1.1\r\nHost: localhost:9120"
            XCTAssertNil(decision(request(head)))
            XCTAssertEqual(decision(request(head, ownerVerified: false))?.status, 401)
        }
    }

    func testNodeHealthProofBindsBodyNonceAndConnection() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("n-9120.key")
        let nonce = "01234567-89ab-cdef-0123-456789abcdef"
        let proof = "vFhFmss4C2/Vn4PKqixBcwUfU/TKpfR9QnoBapO93Hg="
        let body = Data("{}".utf8)
        let challenge = OwnerVerifiedHealth.Challenge(port: 9120, client: 54321, nonce: nonce, directory: dir)
        XCTAssertFalse(challenge.verifies(body, proof: proof))
        try Data((0..<32).map(UInt8.init)).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertTrue(challenge.verifies(body, proof: proof))
        XCTAssertFalse(challenge.verifies(Data("[]".utf8), proof: proof))
        XCTAssertFalse(OwnerVerifiedHealth.Challenge(port: 9120, client: 54322, nonce: nonce, directory: dir).verifies(body, proof: proof))
        XCTAssertFalse(OwnerVerifiedHealth.Challenge(port: 9120, client: 54321, nonce: UUID().uuidString, directory: dir).verifies(body, proof: proof))
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
        XCTAssertFalse(challenge.verifies(body, proof: proof))
    }

    func testLoopbackWithoutAccountProofGetsOnlyPublicHealth() throws {
        let status = request("GET /status HTTP/1.1\r\nHost: 127.0.0.1:9120", ownerVerified: false)
        XCTAssertEqual(decision(status)?.status, 401)
        let health = request("GET /health HTTP/1.1\r\nHost: 127.0.0.1:9120", ownerVerified: false)
        let response = try XCTUnwrap(decision(health))
        let body = try XCTUnwrap(response.body.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        XCTAssertEqual(body["authRequired"] as? Bool, true)
        XCTAssertNil(body["pairingToken"])
    }

    func testCodexOtelCredentialOnlyAdmitsTrustedLoopbackTracePosts() {
        let credential = CodexOtelAuthorization.credential(pairingToken: AuthManager.shared.token)
        let field = "\(CodexOtelAuthorization.header): \(credential)"
        let trusted = "Host: 127.0.0.1:9120"
        func trace(_ fields: String, method: String = "POST", path: String = "/otel/v1/traces",
                   address: String = "127.0.0.1") -> HTTPServer.HTTPResponse? {
            decision(request("\(method) \(path) HTTP/1.1\r\n\(trusted)\r\n\(fields)",
                             from: address, ownerVerified: false))
        }
        XCTAssertNil(trace(field))
        XCTAssertEqual(trace("")?.status, 401)
        XCTAssertEqual(trace(field, method: "GET")?.status, 401)
        XCTAssertEqual(trace(field, path: "/status")?.status, 401)
        XCTAssertEqual(trace(field, address: "192.0.2.10")?.status, 401)
        XCTAssertEqual(trace(field + "\r\nOrigin: https://untrusted.example")?.status, 401)
    }

    func testHandoverKeyIsAccountPrivateAndRemovedOnTeardown() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let key = try XCTUnwrap(LocalHandoverKey.create(port: 9120, directory: directory))
        let file = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil).first)
        let properties = try FileManager.default.attributesOfItem(atPath: file.path)
        XCTAssertEqual(properties[.posixPermissions] as? Int, 0o600)
        let proof = try String(contentsOf: file, encoding: .utf8)
        XCTAssertTrue(key.matches(proof))
        XCTAssertFalse(key.matches(String(repeating: "g", count: proof.count)))
        key.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    }

    func testAWebPageOnThisMachineIsAnsweredAsALanPeer() throws {
        let post = try XCTUnwrap(decision(request(
            "POST /hooks/Stop HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nOrigin: https://evil.example")))
        XCTAssertEqual(post.status, 401, "a cross-origin POST from a page needs the token")

        let rebound = try XCTUnwrap(decision(request("GET /status HTTP/1.1\r\nHost: rebind.example:9120")))
        XCTAssertEqual(rebound.status, 401, "a rebinding page is a LAN peer")

        // The one route a LAN peer reaches answers it without the token.
        let health = try XCTUnwrap(decision(request("GET /health HTTP/1.1\r\nHost: rebind.example:9120")))
        XCTAssertEqual(health.status, 200)
        let body = try XCTUnwrap(health.body.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        XCTAssertNil(body["pairingToken"], "a rebinding page must not read the token off /health")
    }

    func testOnlyHeaderAuthorizesALoopbackCallerWithoutOwnerProof() {
        let token = AuthManager.shared.token
        let query = request("GET /status?token=\(token) HTTP/1.1\r\nHost: 127.0.0.1:9120", ownerVerified: false)
        XCTAssertEqual(decision(query)?.status, 401)
        let header = request("GET /status HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nAuthorization: Bearer \(token)", ownerVerified: false)
        XCTAssertNil(decision(header))
        let device = request("GET /status?token=addev1.invalid HTTP/1.1\r\nHost: 127.0.0.1:9120", ownerVerified: true)
        XCTAssertEqual(decision(device)?.status, 401)
    }

    func testNetworkPeerCannotUseFleetCredentialOrAnOpenWindowOverPlaintext() async throws {
        let bearer = AuthManager.shared.token
        _ = await PairingWindowStore.shared.open()
        for path in ["/status", "/pair", "/pair/open", "/shutdown"] {
            let peer = request("POST \(path) HTTP/1.1\r\nHost: localhost:9120\r\nAuthorization: Bearer \(bearer)", from: "192.0.2.10")
            XCTAssertEqual(decision(peer)?.status, 401)
        }
        await PairingWindowStore.shared.close()
        let health = request("GET /health HTTP/1.1\r\nHost: localhost:9120\r\nAuthorization: Bearer \(bearer)", from: "192.0.2.10")
        let body = try XCTUnwrap(decision(health)?.body)
        XCTAssertFalse(String(decoding: body, as: UTF8.self).contains("pairingToken"))
        XCTAssertFalse(AuthManager.isLoopbackPeer("192.0.2.10"))
        XCTAssertTrue(AuthManager.isLoopbackPeer("::ffff:127.0.0.1"))
    }

}

/// The WebSocket handshake over a real socket: `handleWebSocketUpgrade` is
/// private and takes an NWConnection, so the listener is the only way in.
final class WebSocketUpgradeTrustTests: XCTestCase {
    private func startServer() async throws -> (WebSocketServer, UInt16) {
        let server = WebSocketServer()
        for port in UInt16(19460)..<UInt16(19490) {
            do {
                try await server.start(port: port, loopbackOnly: true)
                return (server, port)
            } catch NWError.posix(.EADDRINUSE) {
                continue
            }
        }
        throw XCTSkip("no free loopback port for the handshake test")
    }

    /// Sends one upgrade request from 127.0.0.1 and returns the status line.
    private func handshakeStatus(port: UInt16, extraHeaders: String) async throws -> String {
        let task = URLSession.shared.streamTask(withHostName: "127.0.0.1", port: Int(port))
        task.resume()
        defer { task.cancel() }
        let head = "GET / HTTP/1.1\r\nHost: 127.0.0.1:\(port)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            + "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\(extraHeaders)\r\n"
        try await task.write(Data(head.utf8), timeout: 5)
        let (data, _) = try await task.readData(ofMinLength: 12, maxLength: 4096, timeout: 5)
        let text = String(decoding: data ?? Data(), as: UTF8.self)
        return text.components(separatedBy: "\r\n").first ?? ""
    }

    func testAWebPageOnThisMachineIsRefusedAtTheHandshake() async throws {
        let (server, port) = try await startServer()
        let page = try await handshakeStatus(port: port, extraHeaders: "Origin: https://evil.example\r\n")
        let program = try await handshakeStatus(port: port, extraHeaders: "")
        let ownPage = try await handshakeStatus(port: port, extraHeaders: "Origin: http://127.0.0.1:\(port)\r\n")
        await server.stop()
        XCTAssertTrue(page.hasPrefix("HTTP/1.1 401"), "a page without the token gets no socket: \(page)")
        XCTAssertTrue(program.hasPrefix("HTTP/1.1 101"), "a local program keeps same-machine trust: \(program)")
        XCTAssertTrue(ownPage.hasPrefix("HTTP/1.1 101"), "a page this server served keeps it too: \(ownPage)")
    }

    func testOnlyTheHeadersAskForAnUpgrade() {
        let hook = "POST /hooks/Stop HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nContent-Type: application/json\r\n\r\n"
            + #"{"last_assistant_message":"send Upgrade: websocket and Connection: Upgrade"}"#
        XCTAssertFalse(WebSocketServer.isWebSocketUpgrade(Data(hook.utf8)),
                       "a hook body quoting the header is an ordinary POST")
        let upgrade = "GET / HTTP/1.1\r\nHost: 127.0.0.1:9120\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n"
        XCTAssertTrue(WebSocketServer.isWebSocketUpgrade(Data(upgrade.utf8)))
    }
}
#endif
