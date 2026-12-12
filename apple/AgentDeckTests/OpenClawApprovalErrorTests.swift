#if os(macOS)
import XCTest
@testable import AgentDeck

private extension OpenClawAdapter {
    func displayedApprovalForTest() -> (instance: String?, question: String?) {
        let row = currentPendingApproval()
        return (row?["promptInstanceId"] as? String, row?["question"] as? String)
    }
}

/// Behavior gate for the generated "is this approval gone?" predicate
/// (`OpenClawApprovalRules.generated.swift`).
///
/// It replays shared/openclaw-approval-error-vectors.json — the same file
/// vitest replays against the TS SSOT — because the decision it encodes is one
/// both daemons must make identically: either may hold 9120, and a ghost PERM
/// that only one of them clears is a deck the user cannot answer on whichever
/// daemon won.
final class OpenClawApprovalErrorTests: XCTestCase {

    func testRepeatedApprovalTitleCannotRetargetAnOldPress() async throws {
        let adapter = OpenClawAdapter(gatewayUrl: "ws://127.0.0.1:9")
        for kind in ["exec", "plugin"] {
            let event = kind + ".approval.requested"
            await adapter.receiveGatewayEventForTesting(event, payload: ["id": "first"])
            let first = await adapter.displayedApprovalForTest()
            let instance = try XCTUnwrap(first.instance)
            await adapter.receiveGatewayEventForTesting(event, payload: ["id": "second"])
            let second = await adapter.displayedApprovalForTest()
            XCTAssertNotEqual(instance, second.instance)
            let question = try XCTUnwrap(second.question)
            let accepted = await adapter.submitApproval(instance: instance, question: question, index: 0)
            XCTAssertFalse(accepted)
            await adapter.receiveGatewayEventForTesting(kind + ".approval.resolved", payload: ["id": "second"])
        }
    }

    func testExpiredApprovalsCannotReplaceLiveAttention() async {
        let adapter = OpenClawAdapter(gatewayUrl: "ws://127.0.0.1:9")
        for kind in ["exec", "plugin"] {
            await adapter.receiveGatewayEventForTesting("\(kind).approval.requested", payload: ["id": "live"])
            let live = await adapter.activeApprovalId()
            XCTAssertEqual(live, "live")
            await adapter.receiveGatewayEventForTesting("\(kind).approval.requested", payload: [
                "id": "expired", "expiresAtMs": Date().timeIntervalSince1970 * 1000,
            ])
            let retained = await adapter.activeApprovalId()
            XCTAssertEqual(retained, "live")
            await adapter.receiveGatewayEventForTesting("\(kind).approval.resolved", payload: ["id": "live"])
        }
    }

    func testExpiryBoundaryKeepsUnknownAndLiveRequests() {
        for expiry in [99.0, 100.0] {
            XCTAssertNil(OpenClawApprovalRules.parse(["id": "x", "expiresAtMs": expiry], nowMs: 100))
            XCTAssertNil(OpenClawPluginApprovalRules.parse(["id": "x", "expiresAtMs": expiry], nowMs: 100))
        }
        XCTAssertNotNil(OpenClawApprovalRules.parse(["id": "x", "expiresAtMs": 101], nowMs: 100))
        XCTAssertNotNil(OpenClawPluginApprovalRules.parse(["id": "x"], nowMs: 100))
    }

    func testDefaultScopesCanObserveOtherConnectionsApprovals() {
        XCTAssertEqual(OpenClawApprovalRules.operatorScopes(granted: nil),
                       ["operator.admin", "operator.approvals", "operator.read"])
        XCTAssertEqual(OpenClawApprovalRules.operatorScopes(granted: []), [])
    }

    func testExistingRestrictedDeviceGrantIsPreserved() {
        XCTAssertEqual(OpenClawApprovalRules.operatorScopes(granted: ["operator.read"]),
                       ["operator.read"])
    }

    func testApprovalHeadlineMatchesSharedVectors() throws {
        struct Row: Decodable { let name, command, summary: String; let cwd: String? }
        struct File: Decodable { let vectors: [Row] }
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/openclaw-approval-summary-vectors.json")
        let rows = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).vectors
        XCTAssertGreaterThan(rows.count, 20)
        for row in rows {
            XCTAssertEqual(OpenClawApprovalRules.summarize(command: row.command, cwd: row.cwd), row.summary, row.name)
        }
    }

    private struct Vector: Decodable {
        let name: String
        let error: [String: JSONValue]
        let gone: Bool
    }

    /// Minimal JSON value so the vector file can carry the real frame shapes
    /// (a nested `details.reason`, and a `details` that is deliberately a
    /// string) without a bespoke decoder per case.
    private enum JSONValue: Decodable {
        case string(String)
        case object([String: JSONValue])
        case other

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let s = try? container.decode(String.self) { self = .string(s); return }
            if let o = try? container.decode([String: JSONValue].self) { self = .object(o); return }
            self = .other
        }

        var anyValue: Any {
            switch self {
            case .string(let s): return s
            case .object(let o): return o.mapValues { $0.anyValue }
            case .other: return NSNull()
            }
        }
    }

    func testMatchesSharedVectors() throws {
        let vectorsURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // AgentDeckTests/
            .deletingLastPathComponent()   // apple/
            .deletingLastPathComponent()   // repo root
            .appendingPathComponent("shared/openclaw-approval-error-vectors.json")
        let data = try Data(contentsOf: vectorsURL)
        struct File: Decodable { let vectors: [Vector] }
        let vectors = try JSONDecoder().decode(File.self, from: data).vectors
        XCTAssertGreaterThanOrEqual(vectors.count, 10, "vector file too small to be a gate")
        XCTAssertTrue(vectors.contains { $0.gone }, "vectors must cover the gone direction")
        XCTAssertTrue(vectors.contains { !$0.gone }, "vectors must cover the not-gone direction")
        for v in vectors {
            let error = v.error.mapValues { $0.anyValue }
            XCTAssertEqual(
                OpenClawApprovalRules.isApprovalGoneError(error), v.gone, v.name)
        }
    }

    /// Absence of an error is not an answer — nothing to abandon.
    func testNilErrorClaimsNothing() {
        XCTAssertFalse(OpenClawApprovalRules.isApprovalGoneError(nil))
        XCTAssertFalse(OpenClawApprovalRules.isApprovalGoneError([:]))
    }
}
#endif
