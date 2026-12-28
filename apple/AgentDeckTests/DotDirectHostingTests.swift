#if os(macOS)
import XCTest
import SwiftUI
import AppKit
import RealityKit
@testable import AgentDeck

final class DotDirectHostingTests: XCTestCase {
    func testLocalListenerServesHTTPWithoutTLSIdentity() async throws {
        try await Task { @DaemonActor in
            let listener = DotHTTPSListener()
            // Separate concurrent XCTest hosts without touching production ports.
            let port = UInt16(20000 + ProcessInfo.processInfo.processIdentifier % 30000)
            try listener.start(identity: nil, port: port, loopbackOnly: true) { request in
                .init(status: request.target == "/probe" ? 200 : 404, body: Data("local-ok".utf8))
            }
            defer { listener.stop() }
            for _ in 0..<100 {
                if listener.isReady { break }
                try await Task.sleep(for: .milliseconds(20))
            }
            XCTAssertTrue(listener.isReady, listener.state)
            var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/probe")!)
            request.timeoutInterval = 3
            let (data, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            XCTAssertEqual(String(data: data, encoding: .utf8), "local-ok")
        }.value
    }

    func testLocalPublicOAuthRequiresConsentPKCEAndLoopbackCallback() async throws {
        try await Task { @DaemonActor in
            let origin = "http://127.0.0.1:9476", callback = "http://127.0.0.1:38472/callback"
            let config = DotOAuthConfiguration(origin: origin, clientID: DotLocalMCP.clientId, secret: "", redirectURI: callback, local: true)
            let auth = try DotOAuth(config: config, data: nil) { _ in }
            XCTAssertFalse(DotOAuth.localRedirect("http://192.168.1.2:38472/callback"))
            XCTAssertFalse(DotOAuth.localRedirect(callback + "?next=evil"))
            let verifier = String(repeating: "v", count: 64)
            let ticket = try auth.begin(["client_id": config.clientID, "redirect_uri": callback, "resource": origin, "response_type": "code", "scope": "agentdeck:read agentdeck:report", "state": "test", "code_challenge_method": "S256", "code_challenge": dotDigest(verifier)])
            XCTAssertNil(try auth.redirect(ticket))
            try auth.decide(ticket, approve: true)
            let redirect = URLComponents(string: try XCTUnwrap(auth.redirect(ticket)))!
            let code = redirect.queryItems!.first { $0.name == "code" }!.value!
            var params = ["client_id": config.clientID, "resource": origin, "redirect_uri": callback, "grant_type": "authorization_code", "code": code, "code_verifier": "wrong"]
            XCTAssertThrowsError(try auth.exchange(params)); params["code_verifier"] = verifier
            let tokens = try auth.exchange(params)
            let access = tokens["access_token"] as! String
            let grant = try XCTUnwrap(auth.authenticate(access)); try auth.revokeGrant(grant.id)
            XCTAssertNil(auth.authenticate(access))
        }.value
    }

    /// Replays shared/dot-oauth-client-vectors.json, the file the Node host's suite also replays.
    func testLoopbackClientRulesMatchTheNodeVectors() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/dot-oauth-client-vectors.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let redirects = try XCTUnwrap(root["registeredRedirects"] as? [[String: Any]])
        let matches = try XCTUnwrap(root["metadataMatches"] as? [[String: Any]])
        let documents = try XCTUnwrap(root["metadataURLs"] as? [[String: Any]])
        XCTAssertFalse(redirects.isEmpty || matches.isEmpty || documents.isEmpty)
        for c in redirects { XCTAssertEqual(DotOAuth.clientRedirect(c["value"] as! String), c["valid"] as! Bool, c["name"] as! String) }
        for c in matches {
            XCTAssertEqual(DotOAuth.metadataRedirectMatches(c["registered"] as! [String], c["requested"] as! String), c["valid"] as! Bool, c["name"] as! String)
        }
        for c in documents { XCTAssertEqual(DotOAuth.metadataURL(c["value"] as! String), c["valid"] as! Bool, c["name"] as! String) }
        for c in try XCTUnwrap(root["clientNames"] as? [[String: Any]]) {
            XCTAssertEqual(DotOAuth.clientName(c["input"] is NSNull ? nil : c["input"]), c["expected"] as! String, c["name"] as! String)
        }
    }

    func testLoopbackHostNeverGrantsSubscriptionToAnyClientKind() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/dot-oauth-client-vectors.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(root["loopbackScopes"] as? [[String: Any]])
        try await Task { @DaemonActor in
            let origin = "http://127.0.0.1:9476", callback = "http://127.0.0.1:4000/callback"
            let config = DotOAuthConfiguration(origin: origin, clientID: DotLocalMCP.clientId, secret: "", redirectURI: "http://127.0.0.1:1455/callback", local: true)
            let auth = try DotOAuth(config: config, data: nil) { _ in }
            let registered = try XCTUnwrap(try auth.register(["redirect_uris": [callback]])["client_id"] as? String)
            for client in [DotLocalMCP.clientId, registered] {
                for c in cases {
                    let params = ["client_id": client, "redirect_uri": callback, "resource": origin, "response_type": "code", "scope": c["scope"] as! String,
                                  "state": "s", "code_challenge_method": "S256", "code_challenge": dotDigest(String(repeating: "v", count: 64))]
                    if c["valid"] as! Bool { XCTAssertNoThrow(try auth.begin(params), c["name"] as! String) }
                    else { XCTAssertThrowsError(try auth.begin(params), c["name"] as! String) }
                }
            }
            XCTAssertThrowsError(try auth.register(["redirect_uris": [callback], "scope": "agentdeck:subscribe"]))
        }.value
    }

    func testMetadataFetcherRefusesRedirectsOversizedBodiesAndSlowHosts() async throws {
        try await Task { @DaemonActor in
            let listener = DotHTTPSListener()
            let port = UInt16(20000 + (ProcessInfo.processInfo.processIdentifier + 7) % 30000)
            try listener.start(identity: nil, port: port, loopbackOnly: true) { request in
                switch request.target {
                case "/redirect": return .init(status: 302, headers: ["Location": "/ok"])
                case "/big": return .init(body: Data(repeating: 0x61, count: DotOAuthLimits.metadataBytes + 1))
                case "/missing": return .init(status: 404)
                case "/slow": try? await Task.sleep(for: .milliseconds(1500)); return .init(body: Data("{}".utf8))
                default: return .init(body: Data("{\"client_id\":\"x\"}".utf8))
                }
            }
            defer { listener.stop() }
            for _ in 0..<100 where !listener.isReady { try await Task.sleep(for: .milliseconds(20)) }
            XCTAssertTrue(listener.isReady, listener.state)
            let base = "http://127.0.0.1:\(port)"
            let fetched = try await DotOAuth.fetchDocument(URL(string: base + "/ok")!)
            XCTAssertEqual(fetched, Data("{\"client_id\":\"x\"}".utf8))
            for path in ["/redirect", "/big", "/missing"] {
                do { _ = try await DotOAuth.fetchDocument(URL(string: base + path)!); XCTFail("accepted \(path)") } catch {}
            }
            let started = Date()
            do { _ = try await DotOAuth.fetchDocument(URL(string: base + "/slow")!, deadlineMs: 300); XCTFail("accepted slow host") } catch {}
            XCTAssertLessThan(Date().timeIntervalSince(started), 1.2)
        }.value
    }

    func testRegisterRouteRequiresJSONBoundedBodyAndNoBrowserOrigin() async throws {
        try await Task { @DaemonActor in
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let origin = "http://127.0.0.1:19476"
            let oauthConfig = DotOAuthConfiguration(origin: origin, clientID: DotLocalMCP.clientId, secret: "", redirectURI: "http://127.0.0.1:1455/callback", local: true)
            let config = DotHostConfiguration(origin: origin, port: 19476, oauth: oauthConfig)
            let auth = try DotOAuth(config: oauthConfig, data: nil) { _ in }
            let spec = try Data(contentsOf: try XCTUnwrap(Bundle.main.url(forResource: "dot-mcp-contract", withExtension: "json")))
            let store = try DotMCPStore(file: directory.appendingPathComponent("requests.json"), contract: spec, access: { _ in true })
            let host = DotHost()
            func post(_ body: String, headers: [String: String] = ["content-type": "application/json"]) async -> DotHTTPResponse {
                await host.serveForTesting(config: config, oauth: auth, store: store,
                    .init(method: "POST", target: "/oauth/register", headers: ["host": "127.0.0.1:19476"].merging(headers) { _, b in b }, body: Data(body.utf8)))
            }
            func error(_ response: DotHTTPResponse) -> String? { (try? JSONSerialization.jsonObject(with: response.body) as? [String: Any])?["error"] as? String }
            let valid = "{\"client_name\":\"Codex\",\"redirect_uris\":[\"http://127.0.0.1:51816/callback\"]}"
            let created = await post(valid)
            XCTAssertEqual(created.status, 201)
            XCTAssertEqual((try JSONSerialization.jsonObject(with: created.body) as? [String: Any])?["token_endpoint_auth_method"] as? String, "none")
            let form = await post(valid, headers: ["content-type": "application/x-www-form-urlencoded"])
            let browser = await post(valid, headers: ["content-type": "application/json", "origin": "https://evil.example"])
            let rebound = await post(valid, headers: ["content-type": "application/json", "host": "evil.example"])
            let oversized = await post("{\"redirect_uris\":[],\"pad\":\"" + String(repeating: "x", count: DotOAuthLimits.registrationBytes) + "\"}")
            let malformed = await post("{"), foreign = await post("{\"redirect_uris\":[\"https://evil.example/cb\"]}")
            XCTAssertEqual(form.status, 400); XCTAssertEqual(browser.status, 403); XCTAssertEqual(rebound.status, 403); XCTAssertEqual(oversized.status, 400)
            XCTAssertEqual(error(malformed), "invalid_client_metadata")
            XCTAssertEqual(error(foreign), "invalid_redirect_uri")
            let metadata = await host.serveForTesting(config: config, oauth: auth, store: store,
                .init(method: "GET", target: "/.well-known/oauth-protected-resource", headers: ["host": "127.0.0.1:19476"], body: Data()))
            XCTAssertEqual((try JSONSerialization.jsonObject(with: metadata.body) as? [String: Any])?["scopes_supported"] as? [String], DotLocalMCP.advertisedScopes)
        }.value
    }

    func testRegisteredLoopbackClientNeedsConsentAndOwnsItsCodesRefreshesAndRevocation() async throws {
        try await Task { @DaemonActor in
            let origin = "http://127.0.0.1:9476", callback = "http://127.0.0.1:51816/callback/us-sGnlul-Ab"
            let config = DotOAuthConfiguration(origin: origin, clientID: DotLocalMCP.clientId, secret: "", redirectURI: "http://127.0.0.1:1455/callback", local: true)
            var persisted = Data()
            let auth = try DotOAuth(config: config, data: nil) { persisted = $0 }
            let metadata = auth.metadata()
            XCTAssertEqual(metadata["registration_endpoint"] as? String, origin + "/oauth/register")
            XCTAssertEqual(metadata["client_id_metadata_document_supported"] as? Bool, true)
            XCTAssertEqual(metadata["scopes_supported"] as? [String], ["agentdeck:read", "agentdeck:report"])
            for bad: [String: Any] in [[:], ["redirect_uris": ["http://127.0.0.1/callback"]], ["redirect_uris": ["https://evil.example/callback"]]] {
                XCTAssertThrowsError(try auth.register(bad))
            }
            for bad: [String: Any] in [["token_endpoint_auth_method": "client_secret_basic"], ["grant_types": ["client_credentials"]], ["scope": "agentdeck:device"]] {
                XCTAssertThrowsError(try auth.register(bad.merging(["redirect_uris": [callback]]) { a, _ in a }))
            }
            let client = try auth.register(["client_name": "Codex\u{7}", "redirect_uris": [callback], "token_endpoint_auth_method": "none"])
            let clientID = try XCTUnwrap(client["client_id"] as? String)
            XCTAssertEqual(client["client_name"] as? String, "Codex"); XCTAssertNil(client["client_secret"])
            let verifier = String(repeating: "v", count: 64)
            @DaemonActor func begin(_ id: String, _ redirect: String) throws -> String {
                try auth.begin(["client_id": id, "redirect_uri": redirect, "resource": origin, "response_type": "code", "scope": "agentdeck:read agentdeck:report",
                                "state": "s", "code_challenge_method": "S256", "code_challenge": dotDigest(verifier)])
            }
            XCTAssertThrowsError(try begin(clientID, "http://127.0.0.1:51817/callback/us-sGnlul-Ab"))
            XCTAssertThrowsError(try begin(clientID, "http://127.0.0.1:1455/callback"))
            let ticket = try begin(clientID, callback)
            XCTAssertEqual(auth.requests().first?.clientKind, .registered)
            XCTAssertTrue(auth.grants().isEmpty)
            try auth.decide(ticket, approve: true)
            let code = URLComponents(string: try XCTUnwrap(auth.redirect(ticket)))!.queryItems!.first { $0.name == "code" }!.value!
            var params = ["client_id": DotLocalMCP.clientId, "resource": origin, "redirect_uri": callback, "grant_type": "authorization_code", "code": code, "code_verifier": verifier]
            XCTAssertThrowsError(try auth.exchange(params)); params["client_id"] = clientID
            let tokens = try auth.exchange(params)
            let grant = try XCTUnwrap(auth.authenticate(tokens["access_token"] as! String))
            XCTAssertEqual(grant.client, clientID)
            let refresh = tokens["refresh_token"] as! String
            let foreign = ["client_id": DotLocalMCP.clientId, "resource": origin, "grant_type": "refresh_token", "refresh_token": refresh]
            XCTAssertThrowsError(try auth.exchange(foreign))
            try auth.revoke(["client_id": DotLocalMCP.clientId, "token": refresh])
            XCTAssertNotNil(auth.grant(grant.id))
            let next = try auth.exchange(foreign.merging(["client_id": clientID]) { _, b in b })
            try auth.revoke(["client_id": clientID, "token": next["refresh_token"] as! String])
            XCTAssertNil(auth.grant(grant.id))
            let restarted = try DotOAuth(config: config, data: persisted) { _ in }
            XCTAssertNoThrow(try restarted.begin(["client_id": clientID, "redirect_uri": callback, "resource": origin, "response_type": "code",
                "scope": "agentdeck:read", "state": "s", "code_challenge_method": "S256", "code_challenge": dotDigest(verifier)]))
        }.value
    }

    func testMetadataDocumentClientIsFetchedOnlyFromAllowListedHostsAndMatchesAnyLoopbackPort() async throws {
        try await Task { @DaemonActor in
            let origin = "http://127.0.0.1:9476", id = "https://chatgpt.com/oauth/codex/us-sGnlul-Ab/client.json"
            let config = DotOAuthConfiguration(origin: origin, clientID: DotLocalMCP.clientId, secret: "", redirectURI: "http://127.0.0.1:1455/callback", local: true)
            final class Served: @unchecked Sendable { var body: [String: Any] = [:]; var fetched: [URL] = [] }
            let served = Served()
            let document: [String: Any] = ["client_id": id, "client_name": "Codex", "token_endpoint_auth_method": "none", "grant_types": ["authorization_code", "refresh_token"],
                                           "response_types": ["code"], "redirect_uris": ["http://127.0.0.1/callback/us-sGnlul-Ab", "http://localhost/callback/us-sGnlul-Ab"]]
            served.body = document
            var now = 1_000
            let auth = try DotOAuth(config: config, data: nil, clock: { now }, fetchMetadata: { url in
                served.fetched.append(url); return try JSONSerialization.data(withJSONObject: served.body)
            }) { _ in }
            let verifier = String(repeating: "v", count: 64), redirect = "http://127.0.0.1:52065/callback/us-sGnlul-Ab"
            @DaemonActor func begin(_ client: String, _ callback: String) throws -> String {
                try auth.begin(["client_id": client, "redirect_uri": callback, "resource": origin, "response_type": "code", "scope": "agentdeck:read agentdeck:report",
                                "state": "s", "code_challenge_method": "S256", "code_challenge": dotDigest(verifier)])
            }
            try await auth.prepare("https://evil.example/client.json")
            try await auth.prepare("http://127.0.0.1:9476/client.json")
            XCTAssertTrue(served.fetched.isEmpty)
            try await auth.prepare(id); try await auth.prepare(id)
            XCTAssertEqual(served.fetched.count, 1)
            XCTAssertThrowsError(try begin(id, "http://127.0.0.1:52065/callback/other"))
            let ticket = try begin(id, redirect)
            XCTAssertEqual(auth.requests().first?.clientKind, .metadata)
            try auth.decide(ticket, approve: true)
            let code = URLComponents(string: try XCTUnwrap(auth.redirect(ticket)))!.queryItems!.first { $0.name == "code" }!.value!
            let tokens = try auth.exchange(["client_id": id, "resource": origin, "redirect_uri": redirect, "grant_type": "authorization_code", "code": code, "code_verifier": verifier])
            XCTAssertNotNil(auth.authenticate(tokens["access_token"] as! String))
            now += DotOAuthLimits.metadataCacheMs
            XCTAssertThrowsError(try begin(id, redirect))
            for bad in [["client_id": id + "x"], ["token_endpoint_auth_method": "client_secret_basic"], ["redirect_uris": ["https://evil.example/callback"]], ["grant_types": ["implicit"]]] {
                served.body = document.merging(bad) { _, b in b }
                do { try await auth.prepare(id); XCTFail("accepted \(bad)") } catch {}
            }
        }.value
    }
    func testLocalRequestPersistsWithoutSubscriptionAndNeverDeliversWebhook() async throws {
        try await Task { @DaemonActor in
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let specURL = try XCTUnwrap(Bundle.main.url(forResource: "dot-mcp-contract", withExtension: "json"))
            let spec = try Data(contentsOf: specURL), file = directory.appendingPathComponent("requests.json")
            var deliveries = 0
            let store = try DotMCPStore(file: file, contract: spec, access: { _ in true }) { _, _, _ in deliveries += 1; return .init(status: 200, body: Data()) }
            XCTAssertThrowsError(try store.create(owner: "owner", profile: "desk", context: "shared", key: "remote"))
            try store.create(owner: "owner", profile: "desk", context: "shared", key: "local", local: true)
            try await store.deliver()
            XCTAssertEqual(deliveries, 0)
            XCTAssertEqual(store.requests().first?.delivery, "local")
            let requestID = try XCTUnwrap(store.requests().first?.id)
            let result = try await store.rpc(grant: .init(id: "owner", scopes: DotOAuth.scopes, expiresAt: Int.max, revoked: false),
                method: "tools/call", params: ["name": "get_request", "arguments": ["requestId": requestID]])
            XCTAssertEqual((result["structuredContent"] as? [String: Any])?["delivery"] as? String, "local")
            let restarted = try DotMCPStore(file: file, contract: spec, access: { _ in true })
            XCTAssertEqual(restarted.requests().first?.delivery, "local")
            try restarted.revoke("owner"); XCTAssertTrue(restarted.requests().isEmpty)
        }.value
    }
    @MainActor
    func testCompanionPreviewRendersReportedStates() throws {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        func snapshot(_ status: String, age: Int = 0) -> DotSurfaceSnapshot {
            DotSurfaceSnapshot(configured: true, hosting: true, authorized: true,
                               reportState: status, reportedAt: now - age, expiresAt: now + DotLimits.requestMs)
        }
        XCTAssertEqual(DotAppearanceRules.displayLabels, [
            "Awaiting activity", "Host stopped", "Working", "Needs you", "Completed",
            "Failed", "Old report", "Unknown", "Not linked",
        ])
        XCTAssertEqual(DotAppearanceRules.displayLabels.map { $0.uppercased() }, DotAppearanceRules.labels)
        let view = VStack(alignment: .leading, spacing: 12) {
            DotSurfaceView(snapshot: snapshot("working"))
            DotSurfaceView(snapshot: snapshot("needs_attention"))
            DotSurfaceView(snapshot: snapshot("working", age: DotLimits.reportFreshMs))
        }.padding(24).background(DesignTokens.Ink.s900).environment(\.colorScheme, .dark)
        let renderer = ImageRenderer(content: view); renderer.scale = 2
        let image = try XCTUnwrap(renderer.cgImage)
        XCTAssertGreaterThan(image.width, 300); XCTAssertGreaterThan(image.height, 300)
        let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try png.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("agentdeck-dot-companion-preview.png"))
    }
    @MainActor
    func testPortableCompanionUsesWaterResidentAndTimelineRowGrammar() throws {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        let frame = DotSurfaceSnapshot(configured: true, hosting: true, reportState: "working", reportedAt: now)
        let view = VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 32) {
                ForEach(["working", "needs_attention", "completed", "failed"], id: \.self) { state in
                    let dot = DotSurfaceSnapshot(configured: true, hosting: true, reportState: state, reportedAt: now)
                    DotHabitatView(snapshot: dot, animationPaused: true).frame(width: 70, height: 76)
                }
            }
            Text("TIMELINE").font(.custom("JetBrainsMono-Regular", size: 10)).foregroundStyle(.secondary)
            DotSurfaceView(snapshot: frame, style: .timeline)
        }.padding(24).frame(width: 480).background(DesignTokens.Ink.s900)
            .environment(\.colorScheme, .dark)
        let renderer = ImageRenderer(content: view); renderer.scale = 2
        let image = try XCTUnwrap(renderer.cgImage)
        XCTAssertGreaterThan(image.width, 600)
        let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try png.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("agentdeck-dot-water-timeline.png"))
    }

    func testUpperWaterCurrentClosesAndFreezesOutsideReportedWork() {
        let start = DotHabitatRules.offset(seconds: 3, working: true, motion: true)
        let end = DotHabitatRules.offset(seconds: 3 + DotHabitatRules.periodSeconds, working: true, motion: true)
        XCTAssertEqual(start.x, end.x, accuracy: 0.000001)
        XCTAssertEqual(start.y, end.y, accuracy: 0.000001)
        XCTAssertEqual(DotHabitatRules.offset(seconds: 3, working: true, motion: false).x, 0)
        XCTAssertEqual(DotHabitatRules.offset(seconds: 3, working: false, motion: true).y, 0)
    }

    @MainActor
    func testPearlUsesCommonResidentLayoutLabelsAndShellWithoutInventingASession() throws {
        let now=1800000000000
        let frame=DotSurfaceSnapshot(configured:true,hosting:true,reportState:"working",reportedAt:now,expiresAt:now+DotLimits.requestMs)
        let native=AquariumResidents();native.dotNow={now};native.animate=false
        native.syncDot(frame);native.sync(TerrariumState(),aspect:1.6)
        let resident=try XCTUnwrap(native.root.findEntity(named:"session|habitat:dot"))
        XCTAssertEqual(native.presentedCount,1)
        XCTAssertNotNil(resident.findEntity(named:"label"))
        XCTAssertNotNil(native.root.findEntity(named:"shared-shell-home"))
        XCTAssertEqual(AquariumResidents.sessionID(for:try XCTUnwrap(resident.findEntity(named:"pearl"))),"habitat:dot")
        XCTAssertEqual(AquariumResident.project(TerrariumState()).count,0,"A presentation peer never fabricates an observed coding session")
        XCTAssertTrue(DotAquariumResident.contains(resident))
        native.syncDot(nil);native.sync(TerrariumState(),aspect:1.6);native.step(0)
        XCTAssertNil(native.root.findEntity(named:"session|habitat:dot"))
    }
    @MainActor
    func testClockExpiryReturnsPearlWhileRetainingItsConfiguredHouse() throws {
        var now=1800000000000
        let frame=DotSurfaceSnapshot(configured:true,hosting:true,reportState:"working",reportedAt:now,expiresAt:now+DotLimits.requestMs)
        let native=AquariumResidents();native.dotNow={now};native.animate=false
        native.syncDot(frame);native.sync(TerrariumState(),aspect:1.6)
        let resident=try XCTUnwrap(native.root.findEntity(named:"session|habitat:dot"))
        XCTAssertTrue(try XCTUnwrap(resident.findEntity(named:"body")).isEnabled)
        now += DotLimits.reportFreshMs
        native.step(0)
        XCTAssertFalse(try XCTUnwrap(resident.findEntity(named:"body")).isEnabled)
        XCTAssertNotNil(native.root.findEntity(named:"shared-shell-home"))
        XCTAssertEqual(native.presentedCount,1)
        let pearl=DotAquariumResident()
        XCTAssertEqual(pearl.root.position,.zero,"Geometry never owns a second layout or animation clock")
    }
    @MainActor
    func testRelationshipPreviewShowsDirectionAndUnverifiedTarget() throws {
        let now = 1800000000000
        let events = [
            DotInteractionEvent(relationId: "r1", sequence: 1, kind: "delegation", direction: "dot_to_agent", stage: "requested", targetRef: "codex-session-ref", summary: "Run the targeted tests", evidence: "dot_report", receivedAt: now),
            DotInteractionEvent(relationId: "r2", sequence: 1, kind: "result", direction: "agent_to_dot", stage: "completed", targetRef: nil, summary: "Result received — target acknowledgement has not been verified", evidence: "dot_report", receivedAt: now - DotLimits.reportFreshMs)
        ]
        let view = DotInteractionView(events: events, now: now).padding(24).frame(width: 540)
            .background(DesignTokens.Ink.s900).environment(\.colorScheme, .dark)
        let renderer = ImageRenderer(content: view); renderer.scale = 2
        let image = try XCTUnwrap(renderer.cgImage)
        let png = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try png.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("agentdeck-dot-relations-preview.png"))
    }
    func testDeckSnapshotIsSeparateBoundedAndExpiresWithoutLeakingContext() throws {
        let now = 1800000000000
        var row = DotBriefing(id: "request", owner: "private-owner", profile: "desk", key: "k", fingerprint: "h", context: "private-context", capturedAt: now, createdAt: now, expiresAt: now + DotLimits.requestMs, eventId: "e", subscriptionId: "s", delivery: "accepted", attempts: 1, nextAttemptAt: now)
        row.report = .init(sequence: 1, state: "working", summary: "private-summary", receivedAt: now)
        var snapshot = DotHostSnapshot(hosting: true, available: true, status: "Listening", origin: "https://private.example", clientID: "private-client", consents: [], grants: [], reports: [row])
        let value = try XCTUnwrap(snapshot.deckSnapshot(now: now))
        XCTAssertEqual(Set(value.keys), ["configured", "hosting", "authorized", "reportState", "reportedAt", "expiresAt", "code", "validForMs"])
        XCTAssertEqual(value["reportState"] as? String, "working")
        XCTAssertEqual(value["authorized"] as? Bool, false)
        XCTAssertEqual(value["code"] as? Int, 8)
        let encoded = String(data: try JSONSerialization.data(withJSONObject: value), encoding: .utf8)!
        XCTAssertFalse(encoded.contains("private"))
        XCTAssertEqual(snapshot.deckSnapshot(now: now + DotLimits.reportFreshMs)?["reportState"] as? String, "stale")
        snapshot.hosting = false
        XCTAssertEqual(snapshot.deckSnapshot(now: now)?["hosting"] as? Bool, false)
        snapshot.origin = ""; XCTAssertNil(snapshot.deckSnapshot(now: now))
    }
    @MainActor
    func testNativeDeckPreviewDoesNotInferAPluginKeyFromHosting() throws {
        var state = DashboardState()
        state.bridgeConnected = true
        state.state = .idle
        state.siblingSessions = [SessionInfo(id: "s", port: 0, projectName: "Chat", agentType: "hermes", state: "idle")]
        var selection = DevicePreviewSelection(agent: .claudeCode, state: .processing, sessionCount: 1, device: .d200hDeck)
        func layout(_ source: DashboardState) throws -> [String] {
            selection.live = LivePreviewData.from(source)
            let input = try XCTUnwrap(liveD200HInput(for: selection))
            return D200HLayoutModel.buildSessionDeck(input, view: .init(mode: .list)).map(\.label)
        }
        let original = try layout(state)
        state.dot = DotSurfaceSnapshot(configured: true, hosting: true, authorized: true)
        XCTAssertEqual(try layout(state), original)
    }

    func testRequestDraftIsBoundToExplicitlySelectedGrantAndNeedsBothScopes() {
        let now = 1800000000000
        let a = DotGrant(id: "A", scopes: ["agentdeck:read", "agentdeck:report"], expiresAt: now + 1, revoked: false)
        let b = DotGrant(id: "B", scopes: ["agentdeck:read"], expiresAt: now + 1, revoked: false)
        var host = DotHostSnapshot(hosting: true, available: true, status: "Listening", origin: "local",
                                   clientID: "", consents: [], grants: [a,b], reports: [])
        var draft = DotRequestDraft()
        draft.reconcile(host.grants)
        XCTAssertEqual(draft.grantID, "")
        draft.grantID = "A"
        draft.context = "private A"
        draft.profile = "profile A"
        XCTAssertTrue(draft.canSend(host, now: now))
        XCTAssertFalse(draft.canSend(host, now: now + 1))
        host.hosting = false
        XCTAssertFalse(draft.canSend(host, now: now))
        host.hosting = true
        draft.grantID = "B"
        XCTAssertEqual(draft.context, "")
        XCTAssertEqual(draft.profile, "desk")
        draft.context = "private B"
        XCTAssertFalse(draft.canSend(host, now: now))
        draft.grantID = "A"
        XCTAssertEqual(draft.context, "private A")
        draft.reconcile([b])
        XCTAssertEqual(draft.grantID, "")
        XCTAssertEqual(draft.context, "")
        draft.grantID = "A"
        XCTAssertEqual(draft.context, "")
    }

    func testDotDeckAndNodeUseSamePriorityAcrossOverlappingRequests() throws {
        struct Report: Decodable { let state: String; let receivedAt: Int }
        struct Request: Decodable { let id: String; let createdAt, expiresAt: Int; let report: Report? }
        struct Vector: Decodable { let name: String; let now: Int; let requests: [Request]; let expected: [String] }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("shared/dot-report-priority-vectors.json")
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        XCTAssertFalse(vectors.isEmpty)
        for vector in vectors {
            let requests = vector.requests.map { item in
                DotBriefing(id: item.id, owner: "owner", profile: "desk", key: "key", fingerprint: "hash",
                            context: "", capturedAt: item.createdAt, createdAt: item.createdAt, expiresAt: item.expiresAt,
                            eventId: "event", subscriptionId: "sub", delivery: "local", attempts: 0, nextAttemptAt: item.createdAt,
                            report: item.report.map { DotReport(sequence: 1, state: $0.state, summary: "private", receivedAt: $0.receivedAt) })
            }
            let ordered = DotPresentation.prioritized(requests, now: vector.now)
            XCTAssertEqual(ordered.map(\.id), vector.expected, vector.name)
            let host = DotHostSnapshot(hosting: true, available: true, status: "", origin: "local", clientID: "",
                                       consents: [], grants: [], reports: requests)
            let surface = try XCTUnwrap(host.deckSnapshot(now: vector.now))
            XCTAssertEqual(surface["reportedAt"] as? Int, ordered.first?.report?.receivedAt, vector.name)
            XCTAssertNil(surface["summary"])
        }
    }

    func testCompanionNeverInfersWorkFromDeliveryOrAppPresence() {
        let now = 1800000000000
        var request = DotBriefing(id: "request", owner: "owner", profile: "desk", key: "key", fingerprint: "hash", context: "", capturedAt: now, createdAt: now, expiresAt: now + DotLimits.requestMs, eventId: "event", subscriptionId: "sub", delivery: "accepted", attempts: 1, nextAttemptAt: now)
        var frame = DotSurfaceSnapshot(configured: true, hosting: true, authorized: true, expiresAt: request.expiresAt)
        XCTAssertEqual(frame.phase(at: now), 0)
        frame.hosting = false
        XCTAssertEqual(frame.phase(at: now), 1)
        frame.hosting = true
        frame.authorized = false
        XCTAssertEqual(frame.phase(at: now), 8)
        frame.authorized = true
        frame.reportedAt = now
        frame.reportState = "working"
        XCTAssertEqual(frame.phase(at: now), 2)
        XCTAssertEqual(frame.phase(at: now + DotLimits.reportFreshMs), 6)
        XCTAssertEqual(frame.phase(at: now - 1), 7)
        frame.reportState = "needs_attention"
        XCTAssertEqual(frame.phase(at: now), 3)
        frame.reportState = "completed"
        XCTAssertEqual(frame.phase(at: now), 4)
        request.report = DotReport(sequence: 1, state: "completed", summary: "private", receivedAt: now)
        XCTAssertTrue(frame.matches(request))
        frame.expiresAt = now + 1
        XCTAssertFalse(frame.matches(request))
        let cards = DotPresentation.resultCards([request], now: now)
        XCTAssertEqual(cards.count, 1)
        XCTAssertEqual(cards[0]["actionClass"] as? String, "info")
        let module = cards[0]["module"] as! [String: Any]
        XCTAssertEqual(module["module"] as? String, "dot")
        XCTAssertNil(module["choices"]); XCTAssertNil(cards[0]["session"])
        XCTAssertTrue(DotPresentation.resultCards([request], now: now + DotLimits.retentionMs).isEmpty)
        frame.reportState = "future-state"
        XCTAssertEqual(frame.phase(at: now), 7)
    }
    func testStrictHTTPFramingRejectsSmugglingAndOversizedBodies() {
        for text in ["POST /mcp HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\nContent-Length: 1\r\n\r\n",
                     "POST /mcp HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
                     "POST /mcp HTTP/1.1\r\nHost: a\r\nContent-Length: 999999\r\n\r\n",
                     "POST /mcp HTTP/1.1\r\nHost: a\r\nContent-Length: 0\r\n\r\nGET /shutdown HTTP/1.1\r\n\r\n"] {
            if case .invalid = DotHTTPSListener.parse(Data(text.utf8)) {} else { XCTFail("Accepted ambiguous framing") }
        }
        if case .incomplete = DotHTTPSListener.parse(Data("POST /mcp HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\n\r\n{".utf8)) {} else { XCTFail("Partial body accepted") }
        if case .ready(let request) = DotHTTPSListener.parse(Data("POST /mcp HTTP/1.1\r\nHost: a\r\nContent-Length: 2\r\n\r\n{}".utf8)) {
            XCTAssertEqual(request.body, Data("{}".utf8))
        } else { XCTFail("Valid request rejected") }
    }
    func testStandardWebhookSignatureMatchesNodeFixture() throws {
        let secret = "whsec_" + Data(repeating: 42, count: 32).base64EncodedString()
        XCTAssertEqual(try DotWebhook.signature(id: "evt_fixture", seconds: 1800000000,
            body: Data("{\"message\":\"한글\"}".utf8), secret: secret), "v1,mpo/HT/96w/PI9fx85wkEVVSPkOY1r33niQM+tp2y7s=")
    }
    func testCallbackValidationAndChunkedFraming() throws {
        for address in ["127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.169.254", "192.168.1.1", "203.0.113.1", "::1", "::ffff:8.8.8.8", "fc00::1", "2001:db8::1", "2002:0808:0808::1"] { XCTAssertFalse(DotWebhook.isPublic(address), address) }
        for address in ["8.8.8.8", "2606:4700::1111"] { XCTAssertTrue(DotWebhook.isPublic(address)) }
        XCTAssertThrowsError(try DotWebhook.callbackURL("https://user:pass@example.com"))
        XCTAssertThrowsError(try DotWebhook.callbackURL("http://example.com"))
        let reply = try DotWebhook.parseReply(Data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n".utf8))
        XCTAssertEqual(reply.body, Data("{}".utf8))
        XCTAssertThrowsError(try DotWebhook.parseReply(Data("HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\n{}".utf8)))
    }
    func testOAuthConsentPKCERefreshReplayAndPersistence() async throws {
        try await Task { @DaemonActor in
            var persisted: Data?
            var now = 1800000000000
            let config = DotOAuthConfiguration(origin: "https://agentdeck.example", clientID: "registered-test-client", secret: String(repeating: "s", count: 43), redirectURI: "https://chatgpt.com/connector_platform_oauth_redirect")
            let verifier = String(repeating: "v", count: 64)
            let auth = try DotOAuth(config: config, data: nil, clock: { now }) { persisted = $0 }
            let input = ["client_id": config.clientID, "redirect_uri": config.redirectURI, "resource": config.origin, "response_type": "code", "scope": "agentdeck:read agentdeck:report agentdeck:subscribe", "state": "original", "code_challenge_method": "S256", "code_challenge": dotDigest(verifier)]
            let ticket = try auth.begin(input)
            XCTAssertNil(try auth.redirect(ticket)); XCTAssertTrue(auth.grants().isEmpty)
            try auth.decide(ticket, approve: true)
            let redirect = URLComponents(string: try XCTUnwrap(auth.redirect(ticket)))!
            XCTAssertEqual(redirect.queryItems?.first(where: { $0.name == "iss" })?.value, config.origin)
            let code = redirect.queryItems!.first(where: { $0.name == "code" })!.value!
            var params = ["client_id": config.clientID, "client_secret": config.secret, "grant_type": "authorization_code", "resource": config.origin, "code": code, "redirect_uri": config.redirectURI, "code_verifier": "wrong"]
            XCTAssertThrowsError(try auth.exchange(params)); params["code_verifier"] = verifier
            let tokens = try auth.exchange(params)
            XCTAssertThrowsError(try auth.exchange(params))
            let access = tokens["access_token"] as! String, refresh = tokens["refresh_token"] as! String
            XCTAssertNotNil(auth.authenticate(access))
            XCTAssertFalse(String(data: persisted!, encoding: .utf8)!.contains(refresh))
            let restarted = try DotOAuth(config: config, data: persisted, clock: { now }) { persisted = $0 }
            XCTAssertNotNil(restarted.authenticate(access))
            now += DotOAuthLimits.accessMs
            XCTAssertNil(restarted.authenticate(access))
            let renew = ["client_id": config.clientID, "client_secret": config.secret, "grant_type": "refresh_token", "resource": config.origin, "refresh_token": refresh]
            let replacement = try restarted.exchange(renew)
            XCTAssertNotNil(restarted.authenticate(replacement["access_token"] as! String))
            XCTAssertThrowsError(try restarted.exchange(renew))
            XCTAssertNil(restarted.authenticate(replacement["access_token"] as! String))
        }.value
    }
    func testNativeSubscriptionToReportRoundTripAndRestart() async throws {
        try await Task { @DaemonActor in
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let specURL = try XCTUnwrap(Bundle.main.url(forResource: "dot-mcp-contract", withExtension: "json"))
            let spec = try Data(contentsOf: specURL), file = directory.appendingPathComponent("requests.json")
            var active = true, delivered: [Data] = []
            let grant = DotGrant(id: "owner", scopes: DotOAuth.scopes, expiresAt: Int.max, revoked: false)
            let store = try DotMCPStore(file: file, contract: spec, access: { _ in active }) { _, data, _ in
                let object = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                if let challenge = object["challenge"] as? String { return .init(status: 200, body: try JSONSerialization.data(withJSONObject: ["challenge": challenge])) }
                delivered.append(data); return .init(status: 202, body: Data())
            }
            let secret = "whsec_" + Data(repeating: 42, count: 32).base64EncodedString()
            let subscription: [String: Any] = ["name": "agentdeck.briefing.requested", "arguments": ["integrationId": "desk"], "delivery": ["mode": "webhook", "url": "https://receiver.example/callback", "secret": secret], "cursor": NSNull()]
            _ = try await store.rpc(grant: grant, method: "events/subscribe", params: subscription)
            try store.create(owner: grant.id, profile: "desk", context: "사용자가 공유한 문맥", key: "press-1")
            try store.create(owner: grant.id, profile: "desk", context: "사용자가 공유한 문맥", key: "press-1")
            XCTAssertEqual(store.requests().count, 1)
            try await store.deliver(); XCTAssertEqual(delivered.count, 1)
            let id = try XCTUnwrap(store.requests().first?.id)
            let claim = try await store.rpc(grant: grant, method: "tools/call", params: ["name": "claim_request", "arguments": ["requestId": id, "idempotencyKey": "claim"]])
            let attempt = (claim["structuredContent"] as! [String: Any])["attemptId"] as! String
            let edge: [String: Any] = ["requestId": id, "attemptId": attempt, "idempotencyKey": "edge-1", "relationId": "delegation-1",
                "sequence": 1, "kind": "delegation", "direction": "dot_to_agent", "stage": "requested", "targetRef": "codex-session-ref", "summary": "Run tests"]
            @DaemonActor func reportEdge(_ value: [String: Any]) async throws -> [String: Any] {
                try await store.rpc(grant: grant, method: "tools/call", params: ["name": "report_interaction", "arguments": value])
            }
            let first = try await reportEdge(edge)
            XCTAssertNil(first["isError"])
            _ = try await reportEdge(edge)
            XCTAssertEqual(store.requests().first?.interactions?.count, 1)
            var invalid = edge; invalid["evidence"] = "agent_acknowledgement"
            do { _ = try await reportEdge(invalid); XCTFail("Accepted forged provenance") } catch {}
            invalid = edge; invalid["idempotencyKey"] = "rebind"; invalid["sequence"] = 2; invalid["targetRef"] = "other"
            let rejected = try await reportEdge(invalid); XCTAssertEqual(rejected["isError"] as? Bool, true)
            var done = edge; done["idempotencyKey"] = "edge-2"; done["sequence"] = 2; done["stage"] = "completed"
            _ = try await reportEdge(done)
            invalid = done; invalid["idempotencyKey"] = "resurrect"; invalid["sequence"] = 3; invalid["stage"] = "running"
            let resurrected = try await reportEdge(invalid); XCTAssertEqual(resurrected["isError"] as? Bool, true)
            XCTAssertNil(store.requests().first?.report)
            XCTAssertEqual(store.requests().first?.interactions?.last?.evidence, "dot_report")
            let cards = DotPresentation.resultCards(store.requests(), now: Int(Date().timeIntervalSince1970 * 1000))
            XCTAssertEqual(cards.first?["actionClass"] as? String, "info")
            XCTAssertTrue((cards.first?["module"] as? [String: Any])?["question"] as? String != nil)
            let args: [String: Any] = ["requestId": id, "attemptId": attempt, "sequence": 1, "idempotencyKey": "report", "state": "completed", "summary": "완료 보고"]
            _ = try await store.rpc(grant: grant, method: "tools/call", params: ["name": "report_update", "arguments": args])
            _ = try await store.rpc(grant: grant, method: "tools/call", params: ["name": "report_update", "arguments": args])
            XCTAssertEqual(store.requests().first?.report?.summary, "완료 보고")
            XCTAssertEqual(delivered.count, 1, "A report must never create another event")
            let restart = try DotMCPStore(file: file, contract: spec, access: { _ in active })
            XCTAssertEqual(restart.requests().first?.report?.sequence, 1)
            XCTAssertEqual(restart.requests().first?.interactions?.map(\.stage), ["requested", "completed"])
            let saved = try Data(contentsOf: file)
            let corrupt = String(data: saved, encoding: .utf8)!.replacingOccurrences(of: "dot_report", with: "agent_acknowledgement")
            try Data(corrupt.utf8).write(to: file)
            XCTAssertThrowsError(try DotMCPStore(file: file, contract: spec, access: { _ in true }))
            try saved.write(to: file)
            active = false; try restart.maintenance(); XCTAssertTrue(restart.requests().isEmpty)
        }.value
    }
    func testNativeSchemaRejectsBooleansAndFractionalTimestamps() async throws {
        try await Task { @DaemonActor in
            XCTAssertThrowsError(try DotSchema.validate(true, ["type": "integer"]))
            XCTAssertThrowsError(try DotSchema.validate(1.5, ["type": "integer"]))
            XCTAssertThrowsError(try DotSchema.validate(["requestId": "x", "extra": 1], ["type": "object", "properties": ["requestId": ["type": "string"]], "required": ["requestId"], "additionalProperties": false]))
        }.value
    }
    @MainActor
    func testAquariumUsesOneFaceWhenTheFullPortraitFollowsTheCompactAsset() async throws {
        let source = try XCTUnwrap(Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVR4nGO4JMn1nwEEGRj+gwEASPEJ7YV4WrYAAAAASUVORK5CYII="))
        let asset = try await DotAppearanceStore.normalizeImage(source)
        var compact = asset
        compact.png = nil
        let aquarium = AquariumResidents()
        aquarium.animate = false
        var frame = DotSurfaceSnapshot(configured: true, hosting: true, appearance: compact)
        aquarium.syncDot(frame)
        aquarium.sync(TerrariumState(), aspect: 1.6)
        func verify(portrait: Bool) throws {
            let pearl = try XCTUnwrap(aquarium.root.findEntity(named: "resident_dot"))
            XCTAssertEqual(try XCTUnwrap(pearl.findEntity(named: "pearl-portrait")).isEnabled, portrait)
            XCTAssertEqual(try XCTUnwrap(pearl.findEntity(named: "pearl")).isEnabled, !portrait)
            XCTAssertEqual(DotAppearanceRules.contour.count, 64)
            XCTAssertLessThan(try XCTUnwrap(DotAppearanceRules.contour.min()), 0.91)
            XCTAssertNotNil(Data(base64Encoded: DotAppearanceRules.defaultPngBase64))
            let eyes = pearl.children.filter { $0.name == "pearl-eye" }
            XCTAssertEqual(eyes.count, 2)
            XCTAssertTrue(eyes.allSatisfy { $0.isEnabled != portrait })
        }
        XCTAssertEqual(try XCTUnwrap(compact.dashboardImage).width, DotAppearanceRules.glyphSize)
        try verify(portrait: true)
        frame.appearance = asset
        aquarium.syncDot(frame)
        XCTAssertNotNil(asset.dashboardImage)
        try verify(portrait: true)
        frame.appearance = nil
        aquarium.syncDot(frame)
        try verify(portrait: false)
    }

    func testCharacterNormalizationIsBoundedAndPreservesTopLeftOrientation() async throws {
        let source = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVR4nGO4JMn1nwEEGRj+gwEASPEJ7YV4WrYAAAAASUVORK5CYII=")!
        let asset = try await DotAppearanceStore.normalizeImage(source)
        XCTAssertEqual(asset.version, DotAppearanceRules.version)
        XCTAssertNotNil(asset.portrait)
        let rgba = [UInt8](try XCTUnwrap(asset.glyph))
        XCTAssertEqual(rgba.count, DotAppearanceRules.glyphBytes)
        let topLeft = (1 * DotAppearanceRules.glyphSize + 1) * 4
        XCTAssertGreaterThan(rgba[topLeft], rgba[topLeft + 1])
        XCTAssertGreaterThan(rgba[topLeft], rgba[topLeft + 2])
        let bottomLeft = (14 * DotAppearanceRules.glyphSize + 1) * 4
        XCTAssertGreaterThan(rgba[bottomLeft + 2], rgba[bottomLeft])
        do {
            _ = try await DotAppearanceStore.normalizeImage(Data("<svg/>".utf8))
            XCTFail("SVG is not a permitted character")
        } catch { }
        var corrupted = asset; corrupted.rgba = "bad"
        XCTAssertNil(corrupted.glyph)
    }
    func testRemoteDotDecoderAndPixelOverlayStaySeparateFromSessions() throws {
        let now = Int(Date().timeIntervalSince1970 * 1000)
        let source = Data("{\"type\":\"sessions_list\",\"sessions\":[],\"dot\":{\"configured\":true,\"hosting\":true,\"reportState\":\"working\",\"reportedAt\":NOW,\"expiresAt\":LATER}}".replacingOccurrences(of: "NOW", with: String(now)).replacingOccurrences(of: "LATER", with: String(now + 10000)).utf8)
        let event = try JSONDecoder().decode(SessionsListEvent.self, from: source)
        XCTAssertEqual(event.sessions.count, 0)
        XCTAssertEqual(event.dot?.effectiveCode, 2)
        let plain = Data(repeating: 13, count: 64 * 64 * 3)
        let painted = DotPixelOverlay.paint(plain, width: 64, dot: event.dot, now: now)
        XCTAssertEqual(painted.prefix(64 * 10 * 3), plain.prefix(64 * 10 * 3))
        XCTAssertNotEqual(painted, plain)
        XCTAssertNotEqual(DotPixelOverlay.paint(Data(repeating: 13, count: 11 * 11 * 3), width: 11, dot: event.dot,anchorX:5,anchorY:5,bodySize:9,beacon:true), Data(repeating: 13, count: 11 * 11 * 3))
        let legacy = try JSONDecoder().decode(SessionsListEvent.self, from: Data("{\"type\":\"sessions_list\",\"sessions\":[]}".utf8))
        XCTAssertNil(legacy.dot)
    }

    func testDefaultPortraitKeepsTwoSymmetricEyesOnSmallPanels() throws {
        for side in 5...DotAppearanceRules.panelGlyphSize {
            let rgba = try XCTUnwrap(DotPixelOverlay.glyphs[side])
            let eyes = Set((0..<(side * side)).filter { rgba[$0 * 4 + 3] != 0 && rgba[$0 * 4] < 60 })
            XCTAssertFalse(eyes.isEmpty)
            for i in eyes {
                let x = i % side
                XCTAssertGreaterThan(abs(2 * x - side + 1), 1)
                XCTAssertTrue(eyes.contains(i - x + side - 1 - x))
            }
        }
    }

    func testMatrixPearlUsesResidentHomeAndRetainsClosedShell() throws {
        let now=1800000000000
        let quiet=DotSurfaceSnapshot(configured:true,hosting:true)
        for width in [32,64] {
            let plain=Data(repeating:13,count:width*width*3)
            let ready=DotPixelOverlay.paint(plain,width:width,dot:quiet,now:now)
            var stopped=quiet; stopped.hosting=false
            let closed=DotPixelOverlay.paint(plain,width:width,dot:stopped,now:now)
            XCTAssertNotEqual(ready,plain)
            XCTAssertNotEqual(closed,plain)
            XCTAssertNotEqual(ready,closed)
            XCTAssertEqual(ready.prefix(width*10*3),plain.prefix(width*10*3))
            var removed=quiet; removed.configured=false
            XCTAssertEqual(DotPixelOverlay.paint(plain,width:width,dot:removed,now:now),plain)
            let size=max(DotAppearanceRules.pixelMinSize,width/DotAppearanceRules.pixelSizeDivisor)
            let pixels=[UInt8](DotPixelOverlay.paint(plain,width:width,dot:quiet,now:now,anchorX:16,anchorY:16,bodySize:size,beacon:true))
            for eye in [5,10] {
                let x=16-size/2+Int((Double(eye*(size-1))/15).rounded())
                let y=16-size/2+Int((Double(5*(size-1))/15).rounded())
                XCTAssertLessThan(pixels[(y*width+x)*3],60)
            }
        }
    }

}
#endif
