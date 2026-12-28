#if os(macOS)
import Foundation

enum DotPresentation {
    /// The Node and Swift hosts replay shared/dot-report-priority-vectors.json.
    /// A newly prepared request has no evidence of work and cannot hide a wait.
    static func prioritized(_ requests: [DotBriefing], now: Int) -> [DotBriefing] {
        func priority(_ request: DotBriefing) -> Int {
            guard let report = request.report else { return 3 }
            let frame = DotSurfaceSnapshot(configured: true, hosting: true, reportState: report.state,
                                           reportedAt: report.receivedAt, expiresAt: request.expiresAt)
            switch frame.phase(at: now) {
            case 3: return 0
            case 2: return 1
            default: return 2
            }
        }
        return requests.sorted { a, b in
            let left = priority(a), right = priority(b)
            if left != right { return left < right }
            let aTime = a.report?.receivedAt ?? 0, bTime = b.report?.receivedAt ?? 0
            if aTime != bTime { return aTime > bTime }
            if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
            return a.id.utf8.lexicographicallyPrecedes(b.id.utf8)
        }
    }

    static func resultCards(_ requests: [DotBriefing], now: Int) -> [[String: Any]] {
        requests.filter { ($0.report != nil || !($0.interactions ?? []).isEmpty) && $0.createdAt + DotLimits.retentionMs > now }
            .sorted { max($0.report?.receivedAt ?? 0, $0.interactions?.last?.receivedAt ?? 0) > max($1.report?.receivedAt ?? 0, $1.interactions?.last?.receivedAt ?? 0) }.prefix(DotLimits.feedReports).map { request in
                let report = request.report
                func clean(_ value: String, bytes: Int) -> String {
                    let text = String(String.UnicodeScalarView(value.unicodeScalars.filter { $0.properties.generalCategory != .control && $0.properties.generalCategory != .format }))
                    var result = ""
                    for scalar in text.unicodeScalars { if result.utf8.count + scalar.utf8.count > bytes { break }; result.unicodeScalars.append(scalar) }
                    return result
                }
                let edge = request.interactions?.last
                let question = edge?.label ?? report?.summary ?? "No report"
                let stamp = edge?.receivedAt ?? report?.receivedAt ?? request.createdAt
                let context = edge.map { [clean($0.summary, bytes: 96), ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: Double(stamp) / 1000)), "Dot report; target unverified"] }
                    ?? ["Last report: \(report?.state ?? "unknown")", ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: Double(stamp) / 1000)), "Profile: \(clean(request.profile, bytes: 80))"]
                return ["cardId": "module:dot:\(request.id)", "actionClass": "info", "module": [
                    "module": "dot", "title": "DOT", "question": clean(question, bytes: 160),
                    "context": context
                ]]
            }
    }
}
@DaemonActor
extension DotHost {
    func resultCards(now: Int) -> [[String: Any]] { DotPresentation.resultCards(snapshot().reports, now: now) }
}
#endif
