import XCTest
@testable import AgentDeck

/// Replays shared/session-web-link-vectors.json, the file the Node suite
/// replays, so both daemons hand the island the same web link.
final class SessionWebLinkRulesTests: XCTestCase {
    func testEveryVectorMatchesTheNodeSSOT() throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/session-web-link-vectors.json")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        XCTAssertEqual(SessionWebLinkRules.hermesDashboardSessionsURL, root["hermesDashboardSessionsUrl"] as? String)
        let cases = try XCTUnwrap(root["openClaw"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 0)
        for c in cases {
            let gateway = try XCTUnwrap(c["gateway"] as? String)
            XCTAssertEqual(SessionWebLinkRules.openClawControlUiURL(gatewayURL: gateway, sessionKey: c["key"] as? String)?.absoluteString,
                           c["expected"] as? String, c["name"] as? String ?? "")
        }
    }
}
