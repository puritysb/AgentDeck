#if os(macOS)
// ApmeActivityHistory.swift — rebuildable Swift/CLI activity projection.
//
// Source APME databases stay private to their daemon tier. This file exchanges
// only the small dashboard projection over authenticated loopback HTTP and
// persists it as a disposable cache in the owning tier's data directory.

import CryptoKit
import Foundation

/// Native APME callers can present a legacy credential only to our fixed
/// loopback HTTP endpoint. WebKit uses the server's owner check separately.
enum ApmeLoopbackHTTP {
    private static func permits(_ url: URL) -> Bool {
        guard let port = url.port, (1...65535).contains(port),
              url.absoluteString.hasPrefix("http://127.0.0.1:\(port)/apme/"),
              url.host == "127.0.0.1", url.user == nil, url.password == nil, url.fragment == nil,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.queryItems?.contains(where: { $0.name == "token" }) != true else { return false }
        return true
    }

    static func request(_ url: URL, token: String) throws -> URLRequest {
        guard permits(url), !DeviceCredentialRules.reserved(token), !token.isEmpty,
              token.utf8.allSatisfy({ (33...126).contains($0) }) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }

    static func session(timeout: TimeInterval) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        config.connectionProxyDictionary = [:]
        return DashboardTransport.session(config, profile: nil)
    }

    static func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        guard let url = request.url, permits(url) else { throw URLError(.badURL) }
        let session = Self.session(timeout: request.timeoutInterval)
        defer { session.invalidateAndCancel() }
        return try await session.data(for: request, delegate: session.delegate as? DashboardTransport)
    }
}

enum ApmeActivityHistory {
    static let schema = "agentdeck-activity/v1"
    private static let maxRows = 500
    private static let handoverGapMs = 5 * 60 * 1000
    private static let cacheLock = NSLock()

    struct Row: Codable, Equatable, Sendable {
        var originKey: String
        var agentType: String
        var sessionId: String
        var taskIndex: Int
        var projectName: String?
        var modelId: String?
        var task: String
        var startedAt: Int
        var endedAt: Int?
        var durationMs: Int
        var turnCount: Int
        var inputTokens: Int?
        var outputTokens: Int?
        var costUsd: Double?
        var overallScore: Double?
        var provenance: [String]
        var request: String?
        var result: String?
        var reply: String?
        var evaluation: String?
        var evaluatedAt: Int?
        var measuredTurns: Int?
        var turnUsage: [[Int]]?
    }

    struct AgentSummary: Codable, Equatable, Sendable {
        var agentType: String
        var taskCount: Int
        var durationMs: Int
        var firstAt: Int
        var lastAt: Int
    }

    struct Snapshot: Codable, Equatable, Sendable {
        var schema: String
        var capturedAt: Int
        var rows: [Row]
        var agents: [AgentSummary]

        var dictionary: [String: Any] {
            guard let data = try? JSONEncoder().encode(self),
                  let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { return ["schema": schema, "capturedAt": capturedAt, "rows": [], "agents": []] }
            return value
        }
    }

    static func snapshot(store: ApmeStore, includeReply: Bool = false) -> Snapshot {
        makeSnapshot(rows: localRows(store: store, includeReply: includeReply) + loadPeerRows())
    }

    static func makeSnapshot(rows: [Row]) -> Snapshot {
        let merged = merge(rows: rows)
        return Snapshot(
            schema: schema,
            capturedAt: nowMs(),
            rows: merged,
            agents: summarize(rows: merged)
        )
    }

    static func localRows(store: ApmeStore, includeReply: Bool = false) -> [Row] {
        store.activityRows(limit: maxRows, includeReply: includeReply).compactMap { item in
            guard let type = item["agentType"] as? String, let sid = item["sessionId"] as? String,
                  let index = item["taskIndex"] as? Int, let start = item["startedAt"] as? Int else { return nil }
            let agent = canonicalAgent(type)
            let session = canonicalSession(agentType: agent, value: sid)
            let prompt = normalizeTask(item["firstPrompt"] as? String ?? "")
            let summary = normalizeTask(item["summary"] as? String ?? "")
            let label = summary.isEmpty ? prompt : summary
            return Row(
                originKey: originKey(agentType: agent, sessionId: session, taskIndex: index, firstPrompt: prompt),
                agentType: agent, sessionId: session, taskIndex: index,
                projectName: item["projectName"] as? String, modelId: item["modelId"] as? String,
                task: String((label.isEmpty ? "(task details unavailable)" : label).prefix(500)),
                startedAt: start, endedAt: item["endedAt"] as? Int,
                durationMs: item["durationMs"] as? Int ?? 0, turnCount: item["turnCount"] as? Int ?? 0,
                inputTokens: item["inputTokens"] as? Int, outputTokens: item["outputTokens"] as? Int,
                costUsd: item["costUsd"] as? Double, overallScore: item["overallScore"] as? Double,
                provenance: ["swift"], request: TaskTitleRules.deriveTaskTitle(prompt),
                result: summary.isEmpty ? nil : String(summary.prefix(500)),
                reply: (item["reply"] as? String).map(normalizeTask),
                evaluation: item["evaluation"] as? String, evaluatedAt: item["evaluatedAt"] as? Int,
                measuredTurns: item["measuredTurns"] as? Int,
                turnUsage: (item["turnUsageJson"] as? String).flatMap {
                    try? JSONDecoder().decode([[Int]].self, from: Data($0.utf8))
                })
        }
    }

    static func merge(rows: [Row], limit: Int = maxRows) -> [Row] {
        var merged: [Row] = []
        // Sort a recovered Stop by the actual turn opening, not receipt time.
        let chronological = rows.map { row -> Row in
            guard let start = ledger(row)?.first?.first, start < row.startedAt else { return row }
            var normalized = row
            normalized.startedAt = start
            return normalized
        }
        for row in chronological.sorted(by: {
            $0.startedAt == $1.startedAt ? $0.originKey < $1.originKey : $0.startedAt < $1.startedAt
        }) {
            if let index = merged.firstIndex(where: { sameActivity($0, row) }) {
                merged[index] = mergePair(merged[index], row)
            } else {
                merged.append(row)
            }
        }
        return Array(merged.sorted {
            let lhs = $0.endedAt ?? $0.startedAt
            let rhs = $1.endedAt ?? $1.startedAt
            return lhs == rhs ? $0.originKey < $1.originKey : lhs > rhs
        }.prefix(limit))
    }

    static func originKey(agentType: String, sessionId: String, taskIndex: Int, firstPrompt: String) -> String {
        let agent = canonicalAgent(agentType)
        let session = canonicalSession(agentType: agent, value: sessionId)
        let input = "\(agent)\0\(session)\0\(taskIndex)\0\(normalizeTask(firstPrompt))"
        let digest = SHA256.hash(data: Data(input.utf8)).map { String(format: "%02x", $0) }.joined()
        return "activity:v1:\(digest.prefix(24))"
    }

    static func syncFromPeer(port: Int, token: String) async -> Bool {
        guard let snapshot = await fetchSnapshot(port: port, token: token) else { return false }
        savePeerRows(snapshot.rows)
        return true
    }

    /// Read the owner daemon's already-merged projection. Both the menu-bar
    /// summary and peer handover use this one bounded loopback request so they
    /// cannot drift on auth, schema validation, timeouts, or payload limits.
    static func fetchSnapshot(port: Int, token: String, recent: Bool = false) async -> Snapshot? {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        components.port = port
        components.path = "/apme/activity"
        if recent { components.queryItems = [URLQueryItem(name: "recent", value: "1")] }
        guard let url = components.url, var request = try? ApmeLoopbackHTTP.request(url, token: token) else { return nil }
        request.timeoutInterval = 2.5
        guard let (data, response) = try? await ApmeLoopbackHTTP.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              data.count <= 5 * 1024 * 1024,
              let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data),
              snapshot.schema == schema
        else { return nil }

        return snapshot
    }

    private static func summarize(rows: [Row]) -> [AgentSummary] {
        var groups: [String: AgentSummary] = [:]
        for row in rows {
            let lastAt = row.endedAt ?? row.startedAt
            if var value = groups[row.agentType] {
                value.taskCount += 1
                value.durationMs += row.durationMs
                value.firstAt = min(value.firstAt, row.startedAt)
                value.lastAt = max(value.lastAt, lastAt)
                groups[row.agentType] = value
            } else {
                groups[row.agentType] = AgentSummary(
                    agentType: row.agentType,
                    taskCount: 1,
                    durationMs: row.durationMs,
                    firstAt: row.startedAt,
                    lastAt: lastAt
                )
            }
        }
        return groups.values.sorted {
            $0.durationMs == $1.durationMs ? $0.agentType < $1.agentType : $0.durationMs > $1.durationMs
        }
    }

    private static func sameActivity(_ a: Row, _ b: Row) -> Bool {
        if a.originKey == b.originKey {
            let aEnd = a.endedAt ?? a.startedAt
            let bEnd = b.endedAt ?? b.startedAt
            return a.startedAt <= bEnd + handoverGapMs && b.startedAt <= aEnd + handoverGapMs
        }
        guard a.agentType == b.agentType,
              a.sessionId == b.sessionId,
              a.taskIndex == b.taskIndex
        else { return false }
        let aEnd = a.endedAt ?? a.startedAt
        let bEnd = b.endedAt ?? b.startedAt
        return a.startedAt <= bEnd + handoverGapMs && b.startedAt <= aEnd + handoverGapMs
    }

    // Mirror activity-history.ts. Never add task aggregates on cache replay.
    private static func ledger(_ row: Row) -> [[Int]]? {
        guard let turns = row.turnUsage, !turns.isEmpty, turns.count == row.turnCount,
              turns.allSatisfy({ t in
                  t.count == 4 && t[0] >= 0 && t[1] >= t[0] && t[2] >= -1 && t[3] >= -1
                      && t.allSatisfy { $0 <= Int.max / 2 / turns.count }
              }),
              turns.reduce(0, { $0 + max(0, $1[2]) }) == (row.inputTokens ?? 0),
              turns.reduce(0, { $0 + max(0, $1[3]) }) == (row.outputTokens ?? 0)
        else { return nil }
        return turns
    }

    private static func joinUsage(_ a: Row, _ b: Row, into out: inout Row) {
        guard let left = ledger(a), let right = ledger(b) else { return }
        var turns: [[Int]] = []
        for t in (left + right).sorted(by: { $0[0] < $1[0] }) {
            if let prev = turns.last, t[0] == prev[0] {
                if t[2] + t[3] > prev[2] + prev[3] { turns[turns.count - 1] = t }
            } else if let prev = turns.last, t[0] < prev[1] {
                return // Ambiguous overlap. Keep the conservative rollup.
            } else { turns.append(t) }
        }
        func total(_ axis: Int) -> Int? {
            turns.contains { $0[axis] >= 0 } ? turns.reduce(0) { $0 + max(0, $1[axis]) } : nil
        }
        out.turnUsage = turns
        out.turnCount = turns.count
        out.inputTokens = total(2)
        out.outputTokens = total(3)
        out.durationMs = turns.reduce(0) { $0 + ($1[1] - $1[0]) }
        out.measuredTurns = turns.filter { $0[2] >= 0 && $0[3] >= 0 }.count
        let first = left[0][0] == right[0][0] ? (left.count <= right.count ? a : b)
            : left[0][0] < right[0][0] ? a : b
        out.request = first.request ?? a.request ?? b.request
        // A late judge on the first fragment cannot supersede the final turn.
        let delta = left[left.count - 1][0] - right[right.count - 1][0]
        if delta != 0 {
            let latest = delta > 0 ? a : b
            out.reply = latest.reply
            out.overallScore = latest.overallScore
            out.result = latest.result
            out.task = latest.task
            out.evaluation = latest.evaluation
            out.evaluatedAt = latest.evaluatedAt
            out.endedAt = latest.endedAt
        }
        out.costUsd = turns.count == left.count ? a.costUsd : turns.count == right.count ? b.costUsd : nil
    }

    private static func mergePair(_ a: Row, _ b: Row) -> Row {
        let rich = quality(b) > quality(a) ? b : a
        let other = rich == a ? b : a
        let endedAt = [a.endedAt, b.endedAt].compactMap { $0 }.max()
        let startedAt = min(a.startedAt, b.startedAt)
        var out = rich
        out.originKey = min(a.originKey, b.originKey)
        out.projectName = rich.projectName ?? other.projectName
        out.modelId = rich.modelId ?? other.modelId
        if out.task.isEmpty { out.task = other.task }
        out.startedAt = startedAt
        out.endedAt = endedAt
        // These are summed turn-working intervals; never reconstruct duration
        // from merged wall-clock bounds (which include user think time).
        out.durationMs = max(a.durationMs, b.durationMs)
        out.turnCount = max(a.turnCount, b.turnCount)
        let usage = (other.measuredTurns ?? 0) > (rich.measuredTurns ?? 0)
            || (rich.inputTokens == nil && rich.outputTokens == nil)
            || (rich.inputTokens == 0 && rich.outputTokens == 0
                && ((other.inputTokens ?? 0) > 0 || (other.outputTokens ?? 0) > 0)) ? other : rich
        out.inputTokens = usage.inputTokens
        out.outputTokens = usage.outputTokens
        out.costUsd = usage.costUsd
        let newer = (b.evaluatedAt ?? 0) > (a.evaluatedAt ?? 0)
        let verdict = b.overallScore != nil && (a.overallScore == nil || newer)
            ? b : a.overallScore != nil ? a : newer ? b : rich
        out.request = rich.request ?? other.request
        out.result = verdict.result
        out.reply = rich.reply ?? other.reply
        out.evaluation = verdict.evaluation
        out.evaluatedAt = verdict.evaluatedAt
        out.overallScore = verdict.overallScore
        out.measuredTurns = usage.measuredTurns
        out.turnUsage = ledger(usage) ?? (other.turnCount == usage.turnCount ? ledger(other) : nil)
        if let result = verdict.result { out.task = result }
        joinUsage(a, b, into: &out)
        out.provenance = Array(Set(a.provenance + b.provenance)).sorted()
        return out
    }

    private static func quality(_ row: Row) -> Int {
        (row.task.isEmpty || row.task == "(task details unavailable)" ? 0 : 4)
            + (row.endedAt == nil ? 0 : 2)
            + (row.modelId == nil ? 0 : 1)
            + (row.overallScore == nil ? 0 : 1)
            + (row.inputTokens == nil && row.outputTokens == nil && row.costUsd == nil ? 0 : 1)
    }

    private static func canonicalAgent(_ value: String) -> String {
        let v = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if v == "codex" || v == "codex-app" { return "codex-cli" }
        if v == "open-code" { return "opencode" }
        return v.isEmpty ? "unknown" : v
    }

    private static func canonicalSession(agentType: String, value: String) -> String {
        var result = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefixes = agentType == "codex-cli" ? ["codex:"]
            : agentType == "opencode" ? ["opencode:"] : []
        for prefix in prefixes where result.lowercased().hasPrefix(prefix) {
            result = String(result.dropFirst(prefix.count))
        }
        return result.isEmpty ? "unknown" : result
    }

    private static func normalizeTask(_ value: String) -> String {
        String(value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ").prefix(2_000))
    }

    private static func cacheURL() -> URL {
        AuthManager.agentDeckDir.appendingPathComponent("apme-peer-activity.json")
    }

    private static func loadPeerRows() -> [Row] {
        cacheLock.withLock {
            guard let data = try? Data(contentsOf: cacheURL()),
                  let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data),
                  snapshot.schema == schema
            else { return [] }
            return Array(snapshot.rows.prefix(maxRows))
        }
    }

    private static func savePeerRows(_ rows: [Row]) {
        cacheLock.withLock {
            let merged = merge(rows: loadPeerRowsUnlocked() + rows).map { row in
                var cached = row
                cached.reply = nil
                return cached
            }
            let snapshot = Snapshot(schema: schema, capturedAt: nowMs(), rows: merged, agents: summarize(rows: merged))
            guard let data = try? JSONEncoder().encode(snapshot) else { return }
            let directory = AuthManager.agentDeckDir
            try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let target = cacheURL()
            let temp = directory.appendingPathComponent("apme-peer-activity.\(UUID().uuidString).tmp")
            do {
                try data.write(to: temp, options: .atomic)
                _ = try FileManager.default.replaceItemAt(target, withItemAt: temp)
            } catch {
                // replaceItemAt requires an existing destination. First sync
                // takes the simple atomic-write path; a failed temp is removed.
                try? data.write(to: target, options: .atomic)
                try? FileManager.default.removeItem(at: temp)
            }
        }
    }

    private static func loadPeerRowsUnlocked() -> [Row] {
        guard let data = try? Data(contentsOf: cacheURL()),
              let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data),
              snapshot.schema == schema else { return [] }
        return Array(snapshot.rows.prefix(maxRows))
    }

    private static func nowMs() -> Int {
        Int(Date().timeIntervalSince1970 * 1000)
    }
}
#endif
