#if os(macOS)
// DaemonServer.swift — Main daemon orchestrator
// Ported from bridge/src/daemon-server.ts — FULL wiring of all modules
//
// Runs in two modes:
//   1. In-process (no CLI present) — owns port 9120, serves pairing/device
//      I/O to iPads, Pixoo, ESP32, D200H. Session count is effectively zero
//      because the Swift daemon does not spawn PTYs (see DaemonService.swift
//      header for the role split).
//   2. External-proxy (CLI is running) — the CLI binds 9120 first; this
//      DaemonServer never starts. DaemonService instead transitions to
//      `isUsingExternalDaemon = true` and the Swift app becomes a WS client
//      of the CLI daemon. Hardware rows are shown only from the external
//      daemon's `state_update.moduleHealth` payload.
//
// Gateway flags (`gatewayAvailable`, `gatewayConnected`, `gatewayHasError`)
// on broadcast events mean:
//   - gatewayAvailable: OpenClaw process reachable on localhost:18789.
//                       Drives topology row visibility.
//   - gatewayConnected: OpenClaw Gateway authenticated (shared token
//                       accepted). Drives crayfish creature rendering
//                       across Mac UI, Android, ESP32 firmware, Pixoo64.
//   - gatewayHasError:  Auth attempt failed or protocol error — surfaces
//                       SICK crayfish + error row in topology.

import Foundation
import CoreFoundation
import CryptoKit
import IOKit
import IOKit.ps
import Network


// Keep the standalone relay's WebSocket transport independent of dashboard
// metadata. Only the daemon interprets advertised task capabilities.
extension WebSocketConnection {
    /// Authentication and role are independent. A local publisher is not
    /// necessarily a dashboard. A display cannot upgrade itself to control.
    @discardableResult
    func noteTaskClientType(_ type: String?) -> Bool {
        guard let type, !isTaskRelay else { return false }
        if ExternalTaskArt.displayClients.contains(type) {
            markTaskDisplay()
            return true
        }
        return ExternalTaskArt.dashboardClients.contains(type)
    }
}

/// Each local deck owns its own advertisement. Closing the newest connection
/// restores a still-connected deck's previous signal for the same assistant.
struct DeckAssistantRegistry {
    private var clients: [(id: UUID, rows: [DeckAssistant])] = []

    var snapshot: [DeckAssistant] {
        var latest: [String: DeckAssistant] = [:]
        for client in clients {
            for row in client.rows { latest[row.id] = row }
        }
        return DeckAssistant.ids.compactMap { latest[$0] }
    }

    mutating func register(_ cmd: [String: Any], connection: UUID, localOwner: Bool, surface: Bool) -> Bool {
        guard localOwner, !surface, cmd["surface"] == nil,
              let client = cmd["clientType"] as? String,
              client == "streamdeck-plugin" || client == "ulanzi-plugin" else {
            return remove(connection)
        }
        let rows = DeckAssistant.fromWire(cmd["assistants"])
        if let value = cmd["assistants"], (value as? [Any])?.count != rows.count { return false }
        let before = snapshot
        clients.removeAll { $0.id == connection }
        if !rows.isEmpty { clients.append((connection, rows)) }
        return before != snapshot
    }

    mutating func remove(_ connection: UUID) -> Bool {
        guard let index = clients.firstIndex(where: { $0.id == connection }) else { return false }
        let before = snapshot
        clients.remove(at: index)
        return before != snapshot
    }

    static func forRemoteDashboard(_ event: [String: Any]) -> [String: Any] {
        guard let tasks = event["externalTasks"] else { return event }
        var projection = event
        let items = ExternalTaskSnapshot.fromWire(tasks).map { $0.wire(readOnly: true) }
        projection["externalTasks"] = ["version": 1, "items": items] as [String: Any]
        return projection
    }

    static func forSurface(_ event: [String: Any]) -> [String: Any] {
        var projection = event
        projection.removeValue(forKey: "assistants")
        projection.removeValue(forKey: "externalTasks")
        return projection
    }
}

private struct SwiftWeatherConfig {
    let latitude: Double
    let longitude: Double
    let place: String?
    let timeZone: String
}


private struct SwiftWeatherDayAccumulator {
    var temperatures: [Double] = []
    var precipitationMm: Double = 0
    var symbol = "fair_day"
}

/// Open-data producer for portable readers. Apple Weather stays inside the
/// Apple app; a seven-day redistributable/offline feed uses MET Norway under
/// its own attribution and cache contract.
@DaemonActor
private final class SwiftPortableMetWeatherProvider {
    private let cacheURL = AgentDeckPaths.baseDirectory.appendingPathComponent("portable-weather-cache-v1.json")
    private var cached: [String: Any]?
    private var cachedKey = ""
    private var fetchedAt: TimeInterval = 0
    private var refreshAt: TimeInterval = 0
    private var lastModified: String?

    init() {
        guard let data = try? Data(contentsOf: cacheURL),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let snapshot = root["snapshot"] as? [String: Any] else { return }
        cached = snapshot
        cachedKey = root["key"] as? String ?? ""
        fetchedAt = (root["fetchedAt"] as? NSNumber)?.doubleValue ?? 0
        refreshAt = (root["refreshAt"] as? NSNumber)?.doubleValue ?? 0
        lastModified = root["lastModified"] as? String
    }

    func get(_ config: SwiftWeatherConfig, now: Date = Date()) async -> [String: Any]? {
        let key = String(format: "%.3f,%.3f:%@", config.latitude, config.longitude, config.timeZone)
        if key == cachedKey, let cached, now.timeIntervalSince1970 < refreshAt { return cached }
        do {
            var components = URLComponents(string: "https://api.met.no/weatherapi/locationforecast/2.0/compact")
            components?.queryItems = [
                URLQueryItem(name: "lat", value: String(format: "%.3f", config.latitude)),
                URLQueryItem(name: "lon", value: String(format: "%.3f", config.longitude)),
            ]
            guard let url = components?.url else { return nil }
            var request = URLRequest(url: url, timeoutInterval: 5)
            request.setValue("AgentDeck/1.0 (+https://github.com/puritysb/AgentDeck)", forHTTPHeaderField: "User-Agent")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if key == cachedKey, let lastModified {
                request.setValue(lastModified, forHTTPHeaderField: "If-Modified-Since")
            }
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
            if http.statusCode == 304, key == cachedKey, let cached {
                refreshAt = now.timeIntervalSince1970 + 30 * 60
                persist()
                return cached
            }
            guard (200..<300).contains(http.statusCode),
                  let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw URLError(.badServerResponse)
            }
            let snapshot = normalize(root, config: config, now: now)
            cached = snapshot
            cachedKey = key
            fetchedAt = now.timeIntervalSince1970
            refreshAt = max(fetchedAt, Self.httpDate(http.value(forHTTPHeaderField: "Expires"))?.timeIntervalSince1970
                ?? fetchedAt + 30 * 60)
            lastModified = http.value(forHTTPHeaderField: "Last-Modified")
            persist()
            return snapshot
        } catch {
            if key == cachedKey, let cached,
               let valid = (cached["validUntil"] as? NSNumber)?.doubleValue,
               valid >= now.timeIntervalSince1970 * 1000 { return cached }
            DaemonLogger.shared.error("[Weather] MET Norway fetch failed: \(error.localizedDescription)")
            return nil
        }
    }

    private func normalize(_ root: [String: Any], config: SwiftWeatherConfig, now: Date) -> [String: Any] {
        let properties = root["properties"] as? [String: Any] ?? [:]
        let meta = properties["meta"] as? [String: Any] ?? [:]
        let rawPoints = Array((properties["timeseries"] as? [[String: Any]] ?? []).prefix(24 * 7 + 12))
        let iso = ISO8601DateFormatter()
        let issued = (meta["updated_at"] as? String).flatMap(iso.date(from:)) ?? now
        let issuedAt = Int(issued.timeIntervalSince1970 * 1000)
        let dayFormatter = DateFormatter(); dayFormatter.locale = Locale(identifier: "en_US_POSIX")
        dayFormatter.timeZone = TimeZone(identifier: config.timeZone); dayFormatter.dateFormat = "yyyy-MM-dd"
        let hm = DateFormatter(); hm.locale = Locale(identifier: "en_US_POSIX")
        hm.timeZone = TimeZone(identifier: config.timeZone); hm.dateFormat = "HH:mm"

        var points: [(date: Date, raw: [String: Any])] = []
        var daysByDate: [String: SwiftWeatherDayAccumulator] = [:]
        var dayOrder: [String] = []
        for raw in rawPoints {
            guard let value = raw["time"] as? String, let date = iso.date(from: value) else { continue }
            points.append((date, raw))
            let key = dayFormatter.string(from: date)
            if daysByDate[key] == nil { daysByDate[key] = SwiftWeatherDayAccumulator(); dayOrder.append(key) }
            var day = daysByDate[key]!
            if let temp = Self.temperature(raw) { day.temperatures.append(temp) }
            let period = Self.period(raw)
            day.precipitationMm += ((period["details"] as? [String: Any])?["precipitation_amount"] as? NSNumber)?.doubleValue ?? 0
            if let symbol = (period["summary"] as? [String: Any])?["symbol_code"] as? String,
               day.symbol == "fair_day" || Self.isWet(raw) { day.symbol = symbol }
            daysByDate[key] = day
        }
        let days: [[String: Any]] = dayOrder.prefix(7).compactMap { key in
            guard let day = daysByDate[key] else { return nil }
            let code = Self.wmo(day.symbol)
            var out: [String: Any] = ["date": key, "code": code, "summary": Self.summary(code)]
            if let low = day.temperatures.min(), let high = day.temperatures.max() {
                out["minC"] = Int(low.rounded()); out["maxC"] = Int(high.rounded())
            }
            if day.precipitationMm > 0 { out["precipitationMm"] = (day.precipitationMm * 10).rounded() / 10 }
            return out
        }

        var cues: [[String: Any]] = []
        var index = 0
        while index < points.count && cues.count < 8 {
            if !Self.isWet(points[index].raw) { index += 1; continue }
            let start = points[index].date
            var end = start.addingTimeInterval(TimeInterval(Self.periodHours(points[index].raw) * 3600))
            var amount = 0.0
            var snow = false
            while index < points.count, Self.isWet(points[index].raw) {
                let period = Self.period(points[index].raw)
                amount += ((period["details"] as? [String: Any])?["precipitation_amount"] as? NSNumber)?.doubleValue ?? 0
                let symbol = (period["summary"] as? [String: Any])?["symbol_code"] as? String ?? ""
                snow = snow || symbol.contains("snow") || symbol.contains("sleet")
                end = points[index].date.addingTimeInterval(TimeInterval(Self.periodHours(points[index].raw) * 3600))
                index += 1
            }
            if end <= now { continue }
            let kind = snow ? "snow.start" : "precipitation.start"
            let startsAt = Int(start.timeIntervalSince1970 * 1000)
            let notifyAt = startsAt - 30 * 60 * 1000
            var cue: [String: Any] = [
                "id": "\(kind):\(startsAt / 3_600_000)", "revision": 1, "kind": kind,
                "severity": amount >= 5 ? "warning" : "notice",
                "displayAt": max(issuedAt, startsAt - 3 * 3_600_000),
                "startsAt": startsAt,
                "endsAt": Int(end.timeIntervalSince1970 * 1000),
                "expiresAt": Int(end.timeIntervalSince1970 * 1000),
                "title": "\(snow ? "Snow" : "Rain") around \(hm.string(from: start))",
                "detail": "\((amount * 10).rounded() / 10) mm forecast",
            ]
            if notifyAt > Int(now.timeIntervalSince1970 * 1000) { cue["notifyAt"] = notifyAt }
            cues.append(cue)
        }

        let current = points.first(where: { $0.date >= now }) ?? points.first
        let code = Self.wmo(current.map { Self.symbol($0.raw) } ?? "fair_day")
        let valid = points.last.map {
            $0.date.addingTimeInterval(TimeInterval(Self.periodHours($0.raw) * 3600))
        } ?? issued
        var out: [String: Any] = [
            "code": code, "summary": Self.summary(code), "issuedAt": issuedAt,
            "validUntil": Int(valid.timeIntervalSince1970 * 1000), "timeZone": config.timeZone,
            "days": days, "cues": cues,
            "source": ["id": "met-no", "displayName": "MET Norway",
                       "attributionText": "Data from MET Norway", "attributionUrl": "https://api.met.no/",
                       "modified": true],
        ]
        if let temp = current.flatMap({ Self.temperature($0.raw) }) { out["tempC"] = Int(temp.rounded()) }
        if let place = config.place { out["place"] = place }
        if let today = days.first { out["todayMinC"] = today["minC"]; out["todayMaxC"] = today["maxC"] }
        if days.count > 1 { out["tomorrow"] = days[1] }
        if let first = cues.first,
           let startsAt = (first["startsAt"] as? NSNumber)?.doubleValue,
           let endsAt = (first["endsAt"] as? NSNumber)?.doubleValue {
            out["rain"] = ["startHm": hm.string(from: Date(timeIntervalSince1970: startsAt / 1000)),
                           "endHm": hm.string(from: Date(timeIntervalSince1970: endsAt / 1000))]
        }
        return out
    }

    private static func period(_ raw: [String: Any]) -> [String: Any] {
        let data = raw["data"] as? [String: Any] ?? [:]
        return data["next_1_hours"] as? [String: Any] ?? data["next_6_hours"] as? [String: Any] ?? [:]
    }
    private static func periodHours(_ raw: [String: Any]) -> Int {
        let data = raw["data"] as? [String: Any] ?? [:]
        return data["next_1_hours"] != nil ? 1 : 6
    }
    private static func temperature(_ raw: [String: Any]) -> Double? {
        let data = raw["data"] as? [String: Any]
        let instant = data?["instant"] as? [String: Any]
        let details = instant?["details"] as? [String: Any]
        return (details?["air_temperature"] as? NSNumber)?.doubleValue
    }
    private static func symbol(_ raw: [String: Any]) -> String {
        ((period(raw)["summary"] as? [String: Any])?["symbol_code"] as? String) ?? "fair_day"
    }
    private static func isWet(_ raw: [String: Any]) -> Bool {
        let p = period(raw)
        let amount = ((p["details"] as? [String: Any])?["precipitation_amount"] as? NSNumber)?.doubleValue ?? 0
        return amount >= 0.05 || symbol(raw).range(of: "rain|snow|sleet", options: .regularExpression) != nil
    }
    private static func wmo(_ symbol: String) -> Int {
        if symbol.contains("thunder") { return 95 }; if symbol.contains("snow") || symbol.contains("sleet") { return 75 }
        if symbol.contains("rainshowers") { return 81 }; if symbol.contains("rain") { return 63 }
        if symbol.contains("fog") { return 45 }; if symbol.contains("cloudy") { return 3 }
        if symbol.contains("partlycloudy") { return 2 }; if symbol.contains("fair") { return 1 }; return 0
    }
    private static func summary(_ code: Int) -> String {
        switch code { case 0: "Clear"; case 1, 2: "Fair"; case 3: "Cloudy"; case 45: "Fog"
        case 63, 81: "Rain"; case 75: "Snow"; case 95: "Storm"; default: "Cloudy" }
    }
    private static func httpDate(_ value: String?) -> Date? {
        guard let value else { return nil }
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0); formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return formatter.date(from: value)
    }
    private func persist() {
        guard let cached else { return }
        var root: [String: Any] = ["key": cachedKey, "fetchedAt": fetchedAt,
                                  "refreshAt": refreshAt, "snapshot": cached]
        if let lastModified { root["lastModified"] = lastModified }
        guard JSONSerialization.isValidJSONObject(root),
              let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return }
        try? data.write(to: cacheURL, options: .atomic)
    }
}

extension Notification.Name {
    static let pixooSettingsChanged = Notification.Name("dev.agentdeck.pixooSettingsChanged")
    /// Posted by IDotMatrixSheet after the user adds/removes/edits an iDotMatrix
    /// device so the BLE module hot-reloads without waiting for the 5s poll.
    static let idotmatrixSettingsChanged = Notification.Name("dev.agentdeck.idotmatrixSettingsChanged")
    /// Posted by TimeboxSheet after the user adds/removes/edits a BLE Timebox
    /// device so the BLE module hot-reloads without waiting for the 5s poll.
    static let timeboxSettingsChanged = Notification.Name("dev.agentdeck.timeboxSettingsChanged")
    /// Posted by AppPreferences after the user changes the display-sleep dim
    /// setting. DaemonServer refreshes `cachedDimConfig` and, if the display
    /// is already asleep, re-broadcasts so devices re-dim to the new level live.
    static let displaySettingsChanged = Notification.Name("dev.agentdeck.displaySettingsChanged")
}

enum CodexHookIdentity {
    /// Codex hook payloads are documented to expose `session_id` and a
    /// thread id under one of several keys (`thread-id`, `thread_id`,
    /// `codex.thread_id`, …). In mixed Codex Desktop / companion-task
    /// environments some turn-scoped hooks have arrived with short numeric
    /// values in BOTH fields — promoting them creates nameless
    /// `codex:8`/`codex:11` rows that survive in `pushedSessionsById` and
    /// render as ghost cloud creatures alongside the real thread.
    /// Apply `isDurableSessionId` to every candidate (thread key first,
    /// `session_id` fallback) so only proper UUID-shaped thread ids become
    /// session rows.
    static func sessionKey(from json: [String: Any]) -> String? {
        if let existing = threadIdSessionKey(from: json) {
            return existing
        }
        guard let raw = (json["session_id"] as? String).flatMap({ $0.isEmpty ? nil : $0 }) else {
            return nil
        }
        let normalized = raw.hasPrefix("codex:") ? String(raw.dropFirst("codex:".count)) : raw
        guard isDurableSessionId(normalized) else { return nil }
        return "codex:\(normalized)"
    }

    static func threadIdSessionKey(from json: [String: Any]) -> String? {
        for key in ["thread-id", "thread_id", "threadId", "codex.thread_id", "thread.id"] {
            if let value = json[key] as? String, !value.isEmpty {
                let normalized = value.hasPrefix("codex:") ? String(value.dropFirst("codex:".count)) : value
                guard isDurableSessionId(normalized) else { continue }
                return "codex:\(normalized)"
            }
        }
        return nil
    }

    static func isDurableSessionId(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 12 else { return false }
        guard trimmed.rangeOfCharacter(from: CharacterSet.decimalDigits.inverted) != nil else {
            return false
        }
        return true
    }
}

/// Remembers which Codex event instances were ingested, so the twin delivered
/// by a second hook command within `CodexHookHarness.replayWindow` is dropped.
struct CodexHookReplayMemory {
    private var seen: [String: Date] = [:]
    private let capacity = 2048

    /// True when this is the first delivery of the instance (and records it).
    mutating func admit(_ fingerprint: String, now: Date) -> Bool {
        if let at = seen[fingerprint], now.timeIntervalSince(at) <= CodexHookHarness.replayWindow {
            return false
        }
        seen[fingerprint] = now
        if seen.count > capacity {
            seen = seen.filter { now.timeIntervalSince($0.value) <= CodexHookHarness.replayWindow }
        }
        return true
    }
}

/// Codex Desktop's ambient-suggestions threads are not the user's work.
///
/// When the desktop app refreshes `~/.codex/ambient-suggestions/<hash>/
/// ambient-suggestions.json` it runs two internal prompts on throw-away
/// threads — no rollout, no row in Codex's own `threads` table; hook `cwd` `/`
/// (2026-09-11) or the user's own project (2026-09-29) — and the user-global
/// lifecycle hooks still fire for them. The prompt text is the only durable
/// signature. The same threads export OTel spans too, so the OTel path
/// consults `codexAmbientThreads` before it opens a row. Mirror of
/// bridge/src/codex-ambient-hooks.ts; both suites replay
/// shared/codex-ambient-vectors.json.
enum CodexAmbientHookRules {
    static let promptSignatures: [NSRegularExpression] = [
        // The live prompt opens with a Markdown heading (`# Overview`); the
        // heading marker is optional so a stripped copy still matches.
        "^\\s*(?:#+\\s*)?Overview\\s+Generate 0 to 3 hyperpersonalized suggestions\\b",
        "^\\s*You are an expert at upholding safety and compliance standards for Codex ambient suggestions\\b",
        "^\\s*This is an app-generated request for a suggested next user message\\.\\s+The user did not write this message\\.(?:\\s|$)",
    ].map { try! NSRegularExpression(pattern: $0, options: [.caseInsensitive]) }

    /// Prompt text as Codex hooks carry it: `prompt`, some builds
    /// `user_prompt`, else `message.content` (mirror of Node `codexHookPromptText`).
    static func promptText(_ json: [String: Any]) -> String {
        if let s = json["prompt"] as? String { return s }
        if let s = json["user_prompt"] as? String { return s }
        if let m = json["message"] as? [String: Any], let s = m["content"] as? String { return s }
        return ""
    }

    static func isAmbientPrompt(_ prompt: Any?) -> Bool {
        guard let text = prompt as? String,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        let range = NSRange(text.startIndex..., in: text)
        return promptSignatures.contains { $0.firstMatch(in: text, options: [], range: range) != nil }
    }

    /// Codex's own memory-consolidation agent (`memory_consolidate_global`)
    /// runs with its cwd in `$CODEX_HOME/memories` and fires the user-global
    /// hooks; it is not the user's work (mirror of Node `isCodexBackgroundCwd`,
    /// replayed from `shared/codex-ambient-vectors.json`).
    static func isBackgroundCwd(_ cwd: Any?, codexHome: String? = ProcessInfo.processInfo.environment["CODEX_HOME"]) -> Bool {
        guard let raw = cwd as? String, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        func trimmed(_ value: String) -> String {
            var path = value.replacingOccurrences(of: "\\", with: "/")
            while path.hasSuffix("/") { path.removeLast() }
            return path
        }
        let path = trimmed(raw)
        if let codexHome, !codexHome.isEmpty {
            let store = trimmed(codexHome) + "/memories"
            if path == store || path.hasPrefix(store + "/") { return true }
        }
        let components = path.split(separator: "/", omittingEmptySubsequences: true)
        return zip(components, components.dropFirst()).contains { $0 == ".codex" && $1 == "memories" }
    }
}

/// Thread ids identified as ambient-suggestions threads. Every later hook on
/// such an id (tool/stop hooks carry no prompt) is background too; an id that
/// falls silent for `ttl` is forgotten.
struct CodexAmbientThreads {
    static let ttl: TimeInterval = 30 * 60
    private var lastSeenAt: [String: Date] = [:]

    mutating func isAmbient(_ sessionId: String, now: Date = Date()) -> Bool {
        lastSeenAt = lastSeenAt.filter { now.timeIntervalSince($0.value) <= Self.ttl }
        guard lastSeenAt[sessionId] != nil else { return false }
        lastSeenAt[sessionId] = now
        return true
    }

    mutating func mark(_ sessionId: String, now: Date = Date()) {
        lastSeenAt[sessionId] = now
    }

    var count: Int { lastSeenAt.count }
}

enum CodexRolloutResponseReader {
    // Mirror handoverPrompt in codex-rollout-response.ts. A late Stop for
    // a turn completed before takeover must never create another run.
    static func handoverPrompt(_ lines: [String], boot: Int) -> (prompt: String, start: Int)? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var prompt: String?
        var afterBoot = false
        for line in lines.reversed() {
            guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  let stamp = row["timestamp"] as? String, let date = iso.date(from: stamp),
                  let p = row["payload"] as? [String: Any] else { return nil }
            let ts = Int((date.timeIntervalSince1970 * 1000).rounded())
            if row["type"] as? String == "event_msg" {
                let event = p["type"] as? String
                if event == "task_started" {
                    guard ts < boot, afterBoot, let prompt, !prompt.isEmpty else { return nil }
                    return (prompt, ts)
                }
                if event == "turn_aborted" || (event == "task_complete" && ts < boot) { return nil }
                if event == "token_count", p["info"] is [String: Any], ts >= boot { afterBoot = true }
            }
            if row["type"] as? String == "response_item", p["role"] as? String == "user", prompt == nil {
                guard let items = p["content"] as? [[String: Any]],
                      let text = items.first(where: { $0["type"] as? String == "input_text" })?["text"] as? String,
                      ts < boot, !text.hasPrefix("# AGENTS.md") else { return nil }
                prompt = text
            }
        }
        return nil
    }

    // Explicit island detail only. Peer caches omit replies, so match the
    // native final answer inside this exact turn, never the session's latest.
    static func islandReply(session: String, start: Int, end: Int) async -> String? {
        await Task.detached(priority: .utility) {
            func read(_ root: URL?) -> String? {
                guard let file = locateRollout(sessionId: session, sessionsRoot: root),
                      let lines = tailLines(atPath: file.path, maxBytes: ApmeReviewRules.usageTailBytes)
                else { return nil }
                return finalAnswer(lines, start: start, end: end)
            }
            return AppPreferences.shared.withCodexDirectoryAccess {
                read($0.appendingPathComponent("sessions", isDirectory: true))
            } ?? read(nil)
        }.value
    }

    static func finalAnswer(_ lines: [String], start: Int, end: Int) -> String? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for line in lines.reversed() {
            guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  let stamp = row["timestamp"] as? String, let date = iso.date(from: stamp) else { continue }
            let ts = Int((date.timeIntervalSince1970 * 1000).rounded())
            guard ts >= start else { break }
            guard ts <= end, row["type"] as? String == "response_item",
                  let p = row["payload"] as? [String: Any], p["role"] as? String == "assistant",
                  p["phase"] as? String == "final_answer",
                  let parts = p["content"] as? [[String: Any]] else { continue }
            let answer = parts.filter { $0["type"] as? String == "output_text" }
                .compactMap { $0["text"] as? String }.joined(separator: " ")
            return answer.isEmpty ? nil : String(answer.prefix(480))
        }
        return nil
    }

    // Match usageFromTail in the Node reader. Only a bounded, complete
    // active-turn window can be charged to the currently open task.
    static func usageFromTail(_ lines: [String], codex: Bool, startedAt: Int) -> (input: Int, output: Int)? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        var seen = Set<String>()
        var input = 0, output = 0
        for line in lines.reversed() {
            guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { return nil }
            guard let stamp = row["timestamp"] as? String,
                  let date = iso.date(from: stamp) ?? plain.date(from: stamp) else { continue }
            let type = row["type"] as? String
            let payload = row["payload"] as? [String: Any]
            let event = payload?["type"] as? String
            let message = row["message"] as? [String: Any]
            let boundary = codex ? type == "event_msg" && event == "task_started"
                : type == "user" && message?["content"] is String
            if Int((date.timeIntervalSince1970 * 1000).rounded()) < startedAt || boundary {
                return input + output > 0 ? (input, output) : nil
            }
            guard codex ? (type == "event_msg" && event == "token_count") : type == "assistant" else { continue }
            let info = payload?["info"] as? [String: Any]
            let totals = info?["total_token_usage"] as? [String: Any]
            let key = codex ? (totals?["total_tokens"] as? Int).map(String.init) : message?["id"] as? String
            guard let usage = (codex ? info?["last_token_usage"] : message?["usage"]) as? [String: Any],
                  let key, seen.insert(key).inserted else { continue }
            guard let i = usage["input_tokens"] as? Int, let o = usage["output_tokens"] as? Int else { return nil }
            let write = codex ? 0 : usage["cache_creation_input_tokens"] as? Int ?? 0
            let read = codex ? 0 : usage["cache_read_input_tokens"] as? Int ?? 0
            guard [i, o, write, read].allSatisfy({ (0...Int(Int32.max)).contains($0) }) else { return nil }
            input += i + write + read
            output += o
            guard input + output <= Int(Int32.max) else { return nil }
        }
        return nil
    }

    private static let maxDayDirs = 30
    private static let tailBytes = 128 * 1024

    /// The rollout's latest `turn_context` payload — Codex's own record of the
    /// turn's model, effort, sandbox and collaboration mode (#463).
    static func latestTurnContext(sessionId: String, sessionsRoot: URL? = nil) -> [String: Any]? {
        guard let file = locateRollout(sessionId: sessionId, sessionsRoot: sessionsRoot) else { return nil }
        return ObservedAgentSettings.latestTurnContext(inRolloutTail: readTail(file, maxBytes: tailBytes))
    }

    static func approvalReviewer(sessionId: String, transcriptPath: String?, turnId: String?, sessionsRoot: URL? = nil) -> String? {
        let file = transcriptPath.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
            ?? locateRollout(sessionId: sessionId, sessionsRoot: sessionsRoot)
        guard let file else { return nil }
        return CodexApprovalFileReader.reviewer(file: file, turnId: turnId,
            deadline: ContinuousClock().now.advanced(by: .milliseconds(CodexApprovalHoldRules.readTimeoutMs)))
    }

    static func lastAgentMessage(sessionId: String, sessionsRoot: URL? = nil) -> String? {
        latestTurn(sessionId: sessionId, sessionsRoot: sessionsRoot).text
    }

    /// How the latest turn ended (Node `codexTurnOutcomeFromRolloutPath`). The
    /// scan stops where the turn began: a failed turn has no reply of its own,
    /// and reading on would return the previous turn's.
    static func latestTurn(sessionId: String, sessionsRoot: URL? = nil, path: String? = nil,
                           since: Int? = nil, requireCompletion: Bool = false) -> (text: String?, failed: Bool) {
        guard let file = path.map({ URL(fileURLWithPath: $0) }) ?? locateRollout(sessionId: sessionId, sessionsRoot: sessionsRoot)
        else { return (nil, false) }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func trimmed(_ value: Any?) -> String? {
            let text = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : text
        }
        var failed = false
        for rawLine in readTail(file, maxBytes: tailBytes).split(separator: "\n", omittingEmptySubsequences: true).reversed() {
            guard let data = rawLine.data(using: .utf8),
                  let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  record["type"] as? String == "event_msg",
                  let payload = record["payload"] as? [String: Any] else { continue }
            if let since {
                guard let raw = record["timestamp"] as? String,
                      let date = iso.date(from: raw) ?? ISO8601DateFormatter().date(from: raw) else { continue }
                if date.timeIntervalSince1970 * 1000 < Double(since) { break }
            }
            if requireCompletion && payload["type"] as? String != "task_complete" { continue }
            switch payload["type"] as? String {
            case "task_started", "user_message":
                return (nil, failed)
            case "error":
                failed = failed || trimmed(payload["message"]) != nil
            case "task_complete":
                let failure = payload["error"] as? [String: Any]
                failed = failed || trimmed(failure?["message"]) != nil
                if let text = trimmed(payload["last_agent_message"]) { return (text, failed) }
            case "agent_message":
                if let text = trimmed(payload["message"]) { return (text, failed) }
            default: break
            }
        }
        return (nil, failed)
    }

    // The first line carries payload.base_instructions — the agent's full
    // system prompt — so it is measured at 18–22 KB on a real store
    // (2026-09-01, 20 rollouts; max 21,736 bytes). An 8 KB window truncated
    // every real first line and the truncation guard correctly answered
    // "no claim", which read as TUI downstream. 128 KB matches tailBytes.
    private static let headBytes = ObservedAgentRules.codexMetadataHeadBytes

    /// Whether the rollout's `session_meta` names a desktop originator.
    ///
    /// The rollout's FIRST line is `session_meta`, and `payload.originator`
    /// names the process that opened the session — measured values on a real
    /// store: "Codex Desktop", "codex-tui", "codex_cli_rs", "codex_vscode",
    /// "codex_exec". The predicate mirrors the Node daemon's
    /// (`bridge/src/hook-codex-sessions.ts`): case-insensitive contains
    /// "desktop". `nil` means "could not read", never "not desktop" — the
    /// caller retries later rather than caching a guess.
    static func originatorIsDesktop(sessionId: String, sessionsRoot: URL? = nil) -> Bool? {
        guard let originator = sessionMeta(sessionId: sessionId, sessionsRoot: sessionsRoot)?.originator else { return nil }
        return originator.lowercased().contains("desktop")
    }

    /// The rollout's `session_meta` head: who opened the session and where.
    /// `nil` means "could not read" — no file yet, or a first line longer
    /// than the head window — never a claim about the run.
    static func sessionMeta(sessionId: String, sessionsRoot: URL? = nil) -> CodexRolloutSessionMeta? {
        guard let file = locateRollout(sessionId: sessionId, sessionsRoot: sessionsRoot),
              let handle = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: headBytes), !data.isEmpty else { return nil }
        let lineData = data.prefix(while: { $0 != 0x0A })
        // No newline inside the window and the window is full: the first line
        // is truncated mid-JSON, so make no claim rather than parse a prefix.
        if lineData.count == data.count, data.count == headBytes { return nil }
        guard let record = try? JSONSerialization.jsonObject(with: Data(lineData)) as? [String: Any],
              record["type"] as? String == "session_meta",
              let payload = record["payload"] as? [String: Any] else { return nil }
        return CodexRolloutSessionMeta(
            originator: payload["originator"] as? String,
            cwd: payload["cwd"] as? String,
            isSubagent: subagentVerdict(payload: payload, sessionId: sessionId))
    }

    /// A missing/malformed head is unknown, so a partial first write can retry
    /// rather than permanently caching a guessed standalone identity.
    static func subagentVerdict(payload: [String: Any], sessionId: String) -> Bool? {
        let bare = normalizedSessionId(sessionId)
        guard payload["id"] as? String == bare else { return nil }
        return ObservedAgentRules.codexSessionMetaSubagentVerdict(payload)
    }

    private static func normalizedSessionId(_ sessionId: String) -> String {
        sessionId.hasPrefix("codex:")
            ? String(sessionId.dropFirst("codex:".count))
            : sessionId
    }

    static func locateRollout(sessionId: String, sessionsRoot: URL? = nil) -> URL? {
        let normalized = normalizedSessionId(sessionId)
        guard normalized.range(of: #"^[0-9a-fA-F-]{8,}$"#, options: .regularExpression) != nil else {
            return nil
        }
        let root = sessionsRoot ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".codex")
            .appendingPathComponent("sessions")
        let suffix = "-\(normalized).jsonl"
        var checked = 0
        for year in numericDescending(contentsOf: root) {
            let yearURL = root.appendingPathComponent(year, isDirectory: true)
            for month in numericDescending(contentsOf: yearURL) {
                let monthURL = yearURL.appendingPathComponent(month, isDirectory: true)
                for day in numericDescending(contentsOf: monthURL) {
                    checked += 1
                    if checked > maxDayDirs { return nil }
                    let dayURL = monthURL.appendingPathComponent(day, isDirectory: true)
                    for name in safeContents(of: dayURL) {
                        if name.hasPrefix("rollout-"), name.hasSuffix(suffix) {
                            return dayURL.appendingPathComponent(name, isDirectory: false)
                        }
                    }
                }
            }
        }
        return nil
    }

    private static func numericDescending(contentsOf url: URL) -> [String] {
        safeContents(of: url)
            .filter { $0.range(of: #"^\d+$"#, options: .regularExpression) != nil }
            .sorted { (Int($0) ?? 0) > (Int($1) ?? 0) }
    }

    private static func safeContents(of url: URL) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []
    }

    /// A rollout's last `maxBytes` as whole lines, or nil when the file cannot
    /// be opened — unreadable is "no information", never an empty rollout.
    static func tailLines(atPath path: String, maxBytes: Int) -> [String]? {
        let url = URL(fileURLWithPath: path)
        guard let probe = try? FileHandle(forReadingFrom: url) else { return nil }
        try? probe.close()
        return readTail(url, maxBytes: maxBytes)
            .split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
    }

    private static func readTail(_ url: URL, maxBytes: Int) -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        let offset = size > UInt64(maxBytes) ? size - UInt64(maxBytes) : 0
        do {
            try handle.seek(toOffset: offset)
            // Strict decoding drops the whole window when the offset splits a
            // character — see TailDecoder.
            return TailDecoder.decode(handle.readDataToEndOfFile(), seekedPastStart: offset > 0) ?? ""
        } catch {
            return ""
        }
    }
}

/// Tail-reader for Claude Code's transcript JSONL (`transcript_path` on every
/// hook payload). The Claude counterpart of `CodexRolloutResponseReader`:
/// when a Stop hook arrives without `last_assistant_message` (~18% reliable),
/// or a session dies mid-turn and its close is synthesized at eviction /
/// session_end, the transcript tail is the authoritative source of the turn's
/// final assistant text — the same source the Node daemon reads
/// (`lastAssistantTextFromTranscript`). Sandboxed (App Store) builds can't
/// read `~/.claude`; every access is guarded and callers degrade to a plain
/// close row.
enum ClaudeTranscriptTailReader {
    private static let tailBytes = 256 * 1024

    /// The last assistant text message in the transcript, with its timestamp
    /// (epoch ms; 0 when the record has no parseable timestamp). Reads only
    /// the file tail. nil when the file is unreadable or has no assistant
    /// text in the tail window.
    static func lastAssistantText(transcriptPath: String) -> (text: String, tsMs: Double)? {
        guard !transcriptPath.isEmpty else { return nil }
        let url = URL(fileURLWithPath: transcriptPath)
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        let offset = size > UInt64(tailBytes) ? size - UInt64(tailBytes) : 0
        guard (try? handle.seek(toOffset: offset)) != nil else { return nil }
        // Korean/CJK transcripts split a character at the offset far more often
        // than not, and a strict decode would throw away the entire tail — which
        // on this path means the turn loses its assistant text and closes as a
        // plain row. See TailDecoder.
        let text = TailDecoder.decode(handle.readDataToEndOfFile(), seekedPastStart: offset > 0) ?? ""
        guard !text.isEmpty else { return nil }
        let isoFractional = ISO8601DateFormatter()
        isoFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let isoPlain = ISO8601DateFormatter()
        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: true).reversed() {
            guard let data = rawLine.data(using: .utf8),
                  let record = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  record["type"] as? String == "assistant",
                  let message = record["message"] as? [String: Any],
                  let content = message["content"] as? [[String: Any]] else { continue }
            let textParts = content.compactMap { block -> String? in
                guard block["type"] as? String == "text",
                      let t = block["text"] as? String,
                      !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                return t
            }
            guard !textParts.isEmpty else { continue }
            var tsMs: Double = 0
            if let iso = record["timestamp"] as? String,
               let date = isoFractional.date(from: iso) ?? isoPlain.date(from: iso) {
                tsMs = date.timeIntervalSince1970 * 1000
            }
            return (textParts.joined(separator: "\n\n"), tsMs)
        }
        return nil
    }
}

/// Host-local "HH:MM" now — the `localHm` convention, for `display_state.hostHm`.
/// Stamped wherever a display_state dict is built so every re-sync carries
/// the clock at ITS send time (Node parity: display-dim.ts `hostLocalHm`).
/// E-ink boards print it as their "as of HH:MM" band; a serial-primary board
/// parks its radio and has no other wall clock.
func displayStateHostHm(_ now: Date = Date()) -> String {
    let c = Calendar.current.dateComponents([.hour, .minute], from: now)
    return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
}

/// ESP32 heartbeat callbacks run from the `ESP32Serial` actor, not from the
/// daemon's `@MainActor` context. Store serial-facing event snapshots here so
/// heartbeat code never reaches back into `DaemonServer` actor state.
private final class SerialEventSnapshot: @unchecked Sendable {
    private let lock = NSLock()
    private var stateEvent: [String: Any]?
    private var usageEvent: [String: Any]?
    private var sessionsEvent: [String: Any]?
    private var timelineSeedEntries: [[String: Any]] = []
    private var atmosphere = ""
    func setAtmosphere(_ stamp: String) {
        lock.lock()
        atmosphere = stamp
        lock.unlock()
    }

    private var displayOn = true
    private var displayDim: [String: Any] = ["enabled": true, "mode": "off", "level": 10]

    func setStateEvent(_ event: [String: Any]?) {
        lock.lock()
        stateEvent = event
        lock.unlock()
    }

    func setSessionsEvent(_ event: [String: Any]?) {
        lock.lock()
        sessionsEvent = event
        lock.unlock()
    }

    func setUsageEvent(_ event: [String: Any]?) {
        lock.lock()
        usageEvent = event
        lock.unlock()
    }

    func setTimelineSeedEntries(_ entries: [[String: Any]]) {
        lock.lock()
        timelineSeedEntries = entries
        lock.unlock()
    }

    func setDisplayOn(_ value: Bool) {
        lock.lock()
        displayOn = value
        lock.unlock()
    }

    func setDisplayDim(_ value: [String: Any]) {
        lock.lock()
        displayDim = value
        lock.unlock()
    }

    func currentStateEvent() -> [String: Any]? {
        lock.lock()
        defer { lock.unlock() }
        return stateEvent
    }

    func currentSessionsEvent() -> [String: Any]? {
        lock.lock()
        defer { lock.unlock() }
        return sessionsEvent
    }

    func currentUsageEvent() -> [String: Any]? {
        lock.lock()
        defer { lock.unlock() }
        return usageEvent
    }

    func currentDisplayStateEvent() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return ["type": "display_state", "displayOn": displayOn, "dim": displayDim,
                "hostHm": displayStateHostHm(), "aquariumSky": atmosphere]
    }

    func initialEvents() -> [[String: Any]] {
        lock.lock()
        let state = stateEvent
        let usage = usageEvent
        let sessions = sessionsEvent
        lock.unlock()

        var events: [[String: Any]] = []
        if let state { events.append(state) }
        if let usage { events.append(usage) }
        // A newly-connected serial board (or one that reconnected across a
        // daemon handoff) must receive the current session roster in its
        // on-connect snapshot — otherwise it renders "no active sessions" until
        // the next unrelated sessions_list change happens to broadcast.
        if let sessions { events.append(sessions) }
        // Seed the last few timeline rows so a freshly (re)connected board's
        // ticker/cards show the real latest milestones instead of an empty
        // ring (Node parity: daemon-server.ts serial initial set). Kept small —
        // the single line must stay well under the 4KB serial RX buffer on
        // non-TRMNL 7.5" boards; per-entry raw/detail caps are applied by
        // prepareForSerial at send time.
        lock.lock()
        let seed = timelineSeedEntries.suffix(6)
        lock.unlock()
        if !seed.isEmpty {
            events.append(["type": "timeline_history", "entries": Array(seed)])
        }
        events.append(currentDisplayStateEvent())
        return events
    }
}

/// Sendable snapshot of judge backend status for /health endpoint.
/// Matches CLI daemon's `JudgeBackendStatus` interface.
struct JudgeBackendStatus: Sendable {
    let backend: String
    let status: String
    let model: String?
    let endpoint: String?
    let checkedAt: Int
    let reason: String?
}

struct LocalSessionOrigin: Sendable {
    let identity: ProcessEnumerator.LocalProcessIdentity
    let iTermSessionID: String?
}

struct LocalWorkspaceHook: Sendable {
    let pid: Int
    let iTermSessionID: String?

    init?(request: HTTPServer.HTTPRequest, daemonPort: Int) {
        guard let pid = Int(request.headers["x-agentdeck-pid"] ?? ""), pid > 1,
              request.peerOwnedByUser,
              request.headers["origin"] == nil,
              LocalTrust.verdict(for: request, port: daemonPort) == .trusted else { return nil }
        self.pid = pid
        iTermSessionID = request.headers["x-agentdeck-iterm-session"].flatMap {
            (1...128).contains($0.utf8.count) ? $0 : nil
        }
    }
}

/// The daemon runs on its own executor, NOT the main actor.
///
/// It used to be `@MainActor` — inherited from the file's first commit, when
/// this was 894 lines — which meant SwiftUI rendering and daemon service
/// shared one executor. A saturated main runloop (a Debug build's Terrarium
/// animation under Metal API Validation was enough) starved the daemon:
/// `/health` went unanswered for 5s and the log stalled for 24 minutes while
/// the process stayed alive.
///
/// Nothing here needs the main thread: no ObservableObject, no @Published, no
/// AppKit/SwiftUI imports. The one UI touchpoint is `handleReviewRun`, which
/// hops to `ReviewPanelPresenter` explicitly.
///
/// See `DaemonActor` for why the daemon's isolation is a global actor rather
/// than making this type an `actor`.
@DaemonActor
final class DaemonServer: InProcessDaemonRuntime {
    struct SurfaceRuntimeError: Error, Equatable {
        let status: Int
        let code: String
        let message: String
    }

    struct SurfaceRuntimeIdentity: Equatable {
        let clientId: String
        let clientVersion: String
        let productId: String
        let profile: String
        let capabilities: [String]
        let board: String
        let updateChannel: String
    }

    struct SurfaceRuntimeNegotiation: Equatable {
        let clientId: String
        let clientVersion: String
        let productId: String
        let profile: String
        let capabilities: [String]
    }

    nonisolated static let surfaceProfileCapabilities: [String: Set<String>] = [
        "dashboard-live/v1": [
            "sessions.read", "usage.read", "timeline.read", "display-state.read",
        ],
        "companion-control/v1": [
            "sessions.read", "usage.read", "session.focus", "permission.decide",
            "prompt.select", "session.prompt", "session.interrupt", "session.escape", "review.run",
        ],
        "portable-reader/v1": [
            "feed.pull", "feed.conditional", "outbox.push", "glance.read",
            "weather.snapshot.read", "weather.cues.display", "weather.cues.notify",
            "learning.pack.read", "learning.pack.update",
            "font.pack.read", "font.pack.update",
            "ota.feed", "ota.resume-206", "device.telemetry",
            // Deliberately no inbox.ws until a public invalidation runtime exists.
        ],
        "display-only/v1": [
            "sessions.read", "usage.read", "timeline.read", "display-state.read",
        ],
    ]

    nonisolated static var swiftPortableCapabilities: Set<String> {
        surfaceProfileCapabilities["portable-reader/v1"] ?? []
    }

    // BEGIN GENERATED-SSOT-MIRROR: shared/src/esp32-boards.ts
    // Gated by shared/src/__tests__/esp32-boards.test.ts. Swift cannot import a
    // TypeScript workspace module, so this exact product allow-list is a
    // generated-mirror boundary, never an independently edited board catalog.
    nonisolated static let surfaceFirmwareBoards: Set<String> = [
        "86box", "ips_35", "round_amoled", "ips_10", "waveshare_p4_86", "trmnl_75",
        "nm_epd_420", "lilygo_epd47", "ttgo_t_display", "ulanzi_tc001", "t_embed",
        "t_display_pro", "esp32_c6_147",
    ]
    // END GENERATED-SSOT-MIRROR: shared/src/esp32-boards.ts

    /// Wire board ids that firmware already in the field still reports. Mirrors
    /// `LEGACY_BOARD_IDS` in shared/src/esp32-boards.ts, and sits OUTSIDE the
    /// generated block because it is not part of the board catalog: a flashed
    /// board keeps saying what it was built as until it takes an OTA, so a
    /// rename that moved only the canonical id would refuse every deployed unit.
    nonisolated static let legacySurfaceFirmwareBoards: Set<String> = ["inkdeck"]

    /// Shared bounded-body contract for SD-backed reader assets. The firmware
    /// asks for 64 KiB so its main input loop runs between responses; clamps
    /// match the Node pull-OTA provider and reject neither older nor newer
    /// cooperative clients.
    nonisolated static func boundedSurfaceAssetSegment(
        _ bytes: Data, requestedFrom: Int, requestedLimit: Int?
    ) -> (from: Int, data: Data) {
        let from = requestedFrom > 0 ? min(requestedFrom, bytes.count) : 0
        let defaultLimit = 256 * 1024
        let limit = requestedLimit.map { max(32 * 1024, min($0, 512 * 1024)) } ?? defaultLimit
        let end = min(from + limit, bytes.count)
        return (from, bytes.subdata(in: from..<end))
    }

    nonisolated static func validateSurfaceProduct(
        productId: String, profile: String, board: String?, updateChannel: String?
    ) -> SurfaceRuntimeError? {
        let allowedBoards: Set<String>
        switch productId {
        case "io.pocketdaily.reader":
            allowedBoards = ["xteink_x3", "xteink_x4"]
        case "dev.agentdeck.dashboard-firmware":
            allowedBoards = surfaceFirmwareBoards.union(legacySurfaceFirmwareBoards)
        default:
            return .init(status: 422, code: "surface_product_unsupported",
                         message: "Surface product is not registered")
        }
        guard profile == "portable-reader/v1" else {
            return .init(status: 409, code: "surface_product_profile_mismatch",
                         message: "Surface product and profile do not match")
        }
        if let board, !allowedBoards.contains(board) {
            return .init(status: 409, code: "surface_product_board_mismatch",
                         message: "Surface product and board do not match")
        }
        if let updateChannel, updateChannel != "stable" {
            return .init(status: 409, code: "surface_product_channel_mismatch",
                         message: "Surface product and update channel do not match")
        }
        return nil
    }

    nonisolated private static func validSurfaceToken(_ value: String, max: Int = 128) -> Bool {
        guard !value.isEmpty, value.utf8.count <= max,
              value.first?.isLetter == true || value.first?.isNumber == true else { return false }
        return value.allSatisfy { $0.isLetter || $0.isNumber || $0 == "." || $0 == "_" || $0 == "-" }
    }

    /// Parse the all-or-nothing HTTP declaration. `nil` is the legacy baseline;
    /// a declaration with one missing member fails closed rather than widening.
    nonisolated static func parseSurfaceHTTPIdentity(
        headers: [String: String],
        query: [String: String] = [:],
        requiredCapability: String
    ) -> Result<SurfaceRuntimeIdentity?, SurfaceRuntimeError> {
        let names = [
            "agentdeck-surface-protocol", "agentdeck-surface-profile",
            "agentdeck-client-id", "agentdeck-client-version", "agentdeck-product-id",
            "agentdeck-capabilities", "agentdeck-board", "agentdeck-update-channel",
        ]
        let values = names.map { headers[$0]?.trimmingCharacters(in: .whitespacesAndNewlines) }
        let present = values.compactMap { $0 }.count
        if present == 0 { return .success(nil) }
        guard present == names.count else {
            return .failure(.init(status: 400, code: "surface_identity_incomplete",
                                  message: "All eight AgentDeck Surface identity headers are required"))
        }
        guard values[0] == "1" else {
            return .failure(.init(status: 426, code: "surface_protocol_unsupported",
                                  message: "Surface protocol \(values[0] ?? "") is not supported"))
        }
        guard let profile = values[1], surfaceProfileCapabilities[profile] != nil else {
            return .failure(.init(status: 406, code: "surface_profile_unsupported",
                                  message: "Surface profile is not supported"))
        }
        guard profile == "portable-reader/v1" else {
            return .failure(.init(status: 406, code: "surface_profile_route_mismatch",
                                  message: "This HTTP route requires portable-reader/v1"))
        }
        let clientId = values[2]!, clientVersion = values[3]!, productId = values[4]!
        let board = values[6]!, updateChannel = values[7]!
        guard validSurfaceToken(clientId), validSurfaceToken(clientVersion, max: 96),
              validSurfaceToken(productId), validSurfaceToken(board, max: 96),
              validSurfaceToken(updateChannel, max: 48) else {
            return .failure(.init(status: 400, code: "surface_identity_invalid",
                                  message: "Surface identity contains a malformed token"))
        }
        if let error = validateSurfaceProduct(productId: productId, profile: profile,
                                              board: board, updateChannel: updateChannel) {
            return .failure(error)
        }
        let offered = values[5]!.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        let known = surfaceProfileCapabilities[profile] ?? []
        let granted = offered.filter { known.contains($0) }.reduce(into: [String]()) {
            if !$0.contains($1) { $0.append($1) }
        }
        guard granted.contains(requiredCapability) else {
            return .failure(.init(status: 403, code: "surface_capability_required",
                                  message: "Capability \"\(requiredCapability)\" was not granted"))
        }
        for (key, expected) in [("productId", productId), ("board", board), ("updateChannel", updateChannel)] {
            if let repeated = query[key], repeated != expected {
                return .failure(.init(status: 409, code: "surface_query_identity_mismatch",
                                      message: "Query \(key) does not match Surface identity"))
            }
        }
        return .success(.init(clientId: clientId, clientVersion: clientVersion,
                              productId: productId, profile: profile, capabilities: granted,
                              board: board, updateChannel: updateChannel))
    }

    nonisolated static func negotiateSurface(_ offer: [String: Any])
        -> Result<SurfaceRuntimeNegotiation, SurfaceRuntimeError> {
        guard (offer["protocol"] as? NSNumber)?.intValue == 1 else {
            return .failure(.init(status: 426, code: "surface_protocol_unsupported",
                                  message: "Surface protocol is not supported"))
        }
        guard let clientId = offer["clientId"] as? String,
              let clientVersion = offer["clientVersion"] as? String,
              let productId = offer["productId"] as? String,
              validSurfaceToken(clientId), validSurfaceToken(clientVersion, max: 96),
              validSurfaceToken(productId) else {
            return .failure(.init(status: 400, code: "surface_identity_invalid",
                                  message: "Surface client identity is malformed"))
        }
        let profiles = offer["profiles"] as? [[String: Any]] ?? []
        guard let selected = profiles.first(where: {
            guard let id = $0["id"] as? String else { return false }
            return surfaceProfileCapabilities[id] != nil
        }), let profile = selected["id"] as? String else {
            return .failure(.init(status: 406, code: "surface_profile_unsupported",
                                  message: "No offered Surface profile is supported"))
        }
        if profile == "portable-reader/v1",
           let error = validateSurfaceProduct(productId: productId, profile: profile,
                                              board: nil, updateChannel: nil) {
            return .failure(error)
        }
        let offered = selected["capabilities"] as? [String] ?? []
        let known = surfaceProfileCapabilities[profile] ?? []
        let granted = offered.filter { known.contains($0) }.reduce(into: [String]()) {
            if !$0.contains($1) { $0.append($1) }
        }
        return .success(.init(clientId: clientId, clientVersion: clientVersion, productId: productId,
                              profile: profile, capabilities: granted))
    }

    nonisolated static func surfaceAllowsEvent(
        negotiation: SurfaceRuntimeNegotiation, eventType: String
    ) -> Bool {
        switch eventType {
        case "surface_welcome", "connection", "device_info_request":
            return true
        case "sessions_list":
            return negotiation.capabilities.contains("sessions.read")
        case "usage_update":
            return negotiation.capabilities.contains("usage.read")
        case "timeline_event", "timeline_history":
            return negotiation.capabilities.contains("timeline.read")
        case "display_state":
            return negotiation.capabilities.contains("display-state.read")
        case "review_status", "review_result":
            return negotiation.capabilities.contains("review.run")
        default:
            // Internal state/APME/voice/layout events are not part of a public
            // Surface profile. Negotiated clients fail closed; headerless
            // legacy sockets continue through the unchanged broadcast path.
            return false
        }
    }

    /// Nil means the command is outside the public command plane and is
    /// rejected for every negotiated profile. Legacy clients remain unchanged.
    nonisolated static func surfaceCapabilityForCommand(_ command: [String: Any]) -> String? {
        switch command["type"] as? String {
        case "query_usage": return "usage.read"
        case "query_session_timeline": return "timeline.read"
        case "focus_session", "clear_session_focus": return "session.focus"
        case "permission_decision", "respond": return "permission.decide"
        case "select_option", "navigate_option": return "prompt.select"
        case "send_prompt": return "session.prompt"
        case "interrupt": return "session.interrupt"
        case "escape": return "session.escape"
        case "review_run": return "review.run"
        case "session_command":
            guard let inner = command["command"] as? [String: Any] else { return nil }
            switch inner["type"] as? String {
            case "respond", "select_option": return "prompt.select"
            case "send_prompt": return "session.prompt"
            case "interrupt": return "session.interrupt"
            case "escape": return "session.escape"
            default: return nil
            }
        default: return nil
        }
    }

    nonisolated let port: UInt16
    private let preferredStartupPort: UInt16
    /// Network posture (Settings → Local server). Resolved once at init so the
    /// bind address, the Bonjour advertisement, the module set, and the
    /// startup log cannot disagree — Node parity: `resolveDaemonPosture()`.
    nonisolated let posture: DaemonPosture
    let sessionId = UUID().uuidString
    var onShutdown: (() -> Void)?
    /// Invoked when a CLI (Node) daemon POSTs `/stand-down` to take over the
    /// canonical port. Wired to `DaemonService.standDownForTakeover()`.
    var onStandDownRequested: (() -> Void)?
    private let wsServer = WebSocketServer()
    private let httpServer = HTTPServer()
    private let stateMachine = StateMachine()
    private let registry = SessionRegistry.shared
    /// Shutdown can interleave with any startup await on the daemon actor.
    /// Once stopped, this instance must never bind or start another subsystem.
    private let observationStartedAt = Int(Date().timeIntervalSince1970 * 1000)
    private var startupStopped = false
    private var powerObservation: DaemonPowerObservation?
    private var wakeRecoveryTask: Task<Void, Never>?
    private(set) var systemWakeRecoveries = 0
    private var registeredDaemonInfo: DaemonInfo?
    private let auth = AuthManager.shared
    private let portableWeather = SwiftPortableMetWeatherProvider()
    private lazy var pocketAutonomy = PocketAutonomy(stateURL: AgentDeckPaths.pocketAutonomyJson,
        onError: { DaemonLogger.shared.error($0) })
    private let surfaceFirmware = SwiftSurfaceFirmwareStore(baseDirectory: AgentDeckPaths.baseDirectory)
    // A failed load must be distinguishable from "no pack bundled": a bare
    // `try?` here made a corrupt bundle / digest mismatch silently serve 503
    // forever with nothing in the log saying why. `resourceMissing` is the
    // legitimate not-bundled case and stays quiet-ish; every other throw is a
    // shipped-but-broken pack and logs as an error.
    private let surfaceLearningPack: SwiftSurfaceLearningPack? = {
        do {
            return try SwiftSurfaceLearningPack.load()
        } catch SwiftSurfaceLearningPack.ValidationError.resourceMissing {
            DaemonLogger.shared.info("[Surface] no learning pack bundled")
            return nil
        } catch {
            DaemonLogger.shared.error("[Surface] learning pack failed to load: \(error)")
            return nil
        }
    }()
    private let surfaceFontPack: SwiftSurfaceFontPack? = {
        do {
            return try SwiftSurfaceFontPack.load()
        } catch SwiftSurfaceFontPack.ValidationError.resourceMissing {
            DaemonLogger.shared.info("[Surface] no font pack bundled")
            return nil
        } catch {
            DaemonLogger.shared.error("[Surface] font pack failed to load: \(error)")
            return nil
        }
    }()
    private var surfaceNegotiations: [UUID: SurfaceRuntimeNegotiation] = [:]
    // A newly authenticated connection may still negotiate a public Surface
    // or become a relay. Opt it in only after a known dashboard/board hello.
    private var taskReaders = Set<UUID>()
    private var assistantRegistry = DeckAssistantRegistry()
    private var externalTasks = ExternalTaskRegistry()
    private var externalTabs: [UUID: WebSocketConnection] = [:]
    private var surfaceOutboxLedger: [String: [String: Any]] = [:]
    private var surfaceOutboxOrder: [String] = []
    private var configurationStore: DaemonConfigurationStore { DaemonConfigurationStore(directory: AgentDeckPaths.baseDirectory, order: sessionOrderStore) }
    private var checkpointStore: DaemonCheckpointStore?
    private var recoveryDirectory: URL?
    private var recoverySession: DaemonRecoverySession?
    private var recoveryInitializing = false
    private var checkpointLease: (id: String, until: Date)?
    private var handoverPreparing: Bool { checkpointLease.map { Date() < $0.until } ?? false }
    private var rejectsMutations: Bool { startupStopped || handoverPreparing }

    private func ensureCheckpoint() throws {
        guard checkpointStore == nil else { return }
        if recoverySession == nil, let recoveryDirectory {
            recoverySession = try DaemonRecoverySession(shared: recoveryDirectory, directory: AgentDeckPaths.baseDirectory)
        }
        let store = try DaemonCheckpointStore(directory: AgentDeckPaths.baseDirectory, pocket: pocketAutonomy, configuration: configurationStore, recovery: recoverySession)
        surfaceOutboxLedger.removeAll(); surfaceOutboxOrder.removeAll()
        for receipt in store.restoredReceipts {
            surfaceOutboxLedger[receipt.key] = ["status": receipt.status]
            surfaceOutboxOrder.append(receipt.key)
        }
        checkpointStore = store
    }
    private func checkpointPayload(sealed: Bool = false) throws -> String {
        try ensureCheckpoint()
        let receipts = surfaceOutboxOrder.compactMap { key -> DaemonReceipt? in
            guard let status = surfaceOutboxLedger[key]?["status"] as? String else { return nil }
            return DaemonReceipt(key: key, status: status)
        }
        return try checkpointStore!.capture(receipts: receipts, sealed: sealed)
    }
    private struct SurfaceFeedClientState {
        var client: String
        var board: String?
        var productId: String?
        var clientId: String?
        var clientVersion: String?
        var profile: String?
        var pulls = 0
        var firstPullAt: Int64 = 0
        var lastPullAt: Int64 = 0
        var lastNextPullSec = 1800
        var lastBattPct: Int?
        var lastBattMv: Int?
        var lastRssiDbm: Int?
        var unchangedCount = 0
    }
    private var surfaceFeedClients: [String: SurfaceFeedClientState] = [:]
    private var recentSurfaceFeedPulls: [[String: Any]] = []

    // Modules
    private let moduleManager = ModuleManager()
    private let displayMonitor = DisplayMonitor()
    private let gatewayProbe = GatewayProbe()
    /// Stays `@MainActor`: this is the one collaborator with a real reason to
    /// be there (AVAudioEngine / SFSpeechRecognizer / AVSpeechSynthesizer).
    /// Reached with `await`; its callbacks hop back to the daemon.
    /// Created on the main actor during `startServices` — a `@MainActor`
    /// stored property cannot be initialized from the daemon's init.
    @MainActor private var voiceAssistant: DaemonVoiceAssistant?
    /// Host push-to-talk for deck surfaces (Stream Deck / D200H) — Node
    /// `voice`-command parity. Same main-actor hosting rationale as
    /// `voiceAssistant`: AVFoundation state lives on the main actor.
    @MainActor private var pttVoice: DaemonPttVoice?
    /// One capture at a time — PTT models a single held/toggled key.
    private var pttBusy = false
    /// Session the in-flight capture targets (device-sent id form).
    private var pttTargetSessionId = ""
    /// Session whose next chat_response should be spoken (bare-uuid form),
    /// with the arming time for the staleness cutoff.
    private var pttArmedSessionId: String?
    private var pttArmedAt: TimeInterval = 0
    private let openCodeObserver = OpenCodeObserver()
    private let timelineRelay: TimelineRelay
    private let focusRelay: SessionFocusRelay
    private let timelineStore = DaemonTimelineStore()
    /// Live timeline rows for observed Kiro sessions — Kiro emits no hooks, so
    /// nothing else would ever fill its strip. See the class doc.
    private let kiroTimelineFeed = KiroTimelineFeed()
    /// Transcript-derived APME state for Kiro CLI, which emits no lifecycle
    /// hooks. Entries are bounded by the observer's current live-session set.
    private var kiroApmeSessions: Set<String> = []
    private var kiroApmeResponseBySession: [String: String] = [:]
    private let logStream = BridgeLogStream()
    private let usageAPI = UsageAPIClient.shared
    private let codexAccountUsage = CodexAccountUsageClient()
    private var serialModule: SerialModule?
    private var pixooModule: PixooModule?
    private var pixooSettingsObserver: NSObjectProtocol?
    private var idotMatrixModule: IDotMatrixModule?
    private var idotmatrixSettingsObserver: NSObjectProtocol?
    private var timeboxModule: TimeboxModule?
    private var timeboxSettingsObserver: NSObjectProtocol?
    private var displaySettingsObserver: NSObjectProtocol?
    private var adbModule: AdbModule?

    // APME
    private var apmeStore: ApmeStore?
    private var apmeCollector: ApmeCollector?        // Claude/Codex/OpenCode hooks
    private var apmeCollectorGateway: ApmeCollector? // OpenClaw gateway (separate to avoid activeHookSession collision)
    private var apmeCollectorKiro: ApmeCollector?    // passive transcript feed (separate for the same reason)
    private var apmeRunner: ApmeRunner?
    private var apmeEvalTimerTask: Task<Void, Never>?
    /// Slow display_state heartbeat — see startDisplayStateResync().
    private var displayStateResyncTask: Task<Void, Never>?

    // Gateway
    private var gatewayAdapter: OpenClawAdapter?
    private var gatewayConnecting = false
    private var cachedGatewayHasError = false
    private var cachedGatewayConnected = false
    /// Wall-clock moment the OpenClaw gateway transitioned to "connected".
    /// Used as the virtual `openclaw-gateway` session's `startedAt` so the
    /// menubar's relative-time chip reads as elapsed-since-connect rather
    /// than the previous 1970-epoch placeholder (which rendered as a
    /// nonsense "20582d"). Cleared on disconnect so the chip disappears
    /// instead of freezing on the prior connect timestamp.
    private var gatewayConnectedAt: Date?
    /// Consecutive probe failures before committing to "unavailable".
    /// Requires 2 consecutive misses (≈10s) before triggering disconnect
    /// so transient glitches don't flash "Not configured" in the UI.
    private var gatewayProbeFailCount = 0
    private static let gatewayProbeDisconnectThreshold = 2
    private var cachedGatewayAuthStatus: String = "gateway_not_found"
    private var cachedGatewayAuthRequestId: String?
    private var cachedGatewayAuthMessage: String?
    /// Locally-generated Gateway identity (Ed25519 public-key SHA-256 hex).
    /// Surfaced in state_update so dashboards can render "approve this
    /// deviceId in OpenClaw Web UI" when pairing is still pending.
    private var cachedGatewayDeviceId: String?

    // Gateway session state — updated ONLY from OpenClaw adapter events.
    // Never written by Claude Code hook events so the two don't cross-contaminate.
    // The shared `stateMachine` tracks Claude Code / hook-driven sessions only.
    private var gatewaySessionState: String = "idle" {
        // A change here is the Gateway acting: it becomes the hub frame's
        // driver (mirror of the Node hub's `noteGateway`). Disconnect resets
        // the value AND clears the driver right after (see onConnectionChanged).
        didSet { if oldValue != gatewaySessionState { hubDriver = .gateway } }
    }
    /// Who last moved the hub's global frame — see `hubFrameAgentType`.
    private enum HubStateDriver { case none, hook, gateway }
    private var hubDriver: HubStateDriver = .none
    private var gatewayCurrentTool: String? = nil
    private var gatewayModelName: String? = nil
    /// Wire form of the exec approval the Gateway is blocked on, mirrored here
    /// from the adapter event so the (synchronous) sessions-list builder can put
    /// it on the virtual row. Cleared on resolve, on any turn end, and on
    /// disconnect — the Gateway emits no `resolved` event for the last two, so
    /// nothing else would ever take the prompt off the deck.
    private var submittedGatewayInstance: String?
    private var gatewayPendingApproval: [String: Any]? = nil

    // State caches
    private var antigravitySnapshot = AntigravityScan(reason: "not_configured")
    private var antigravityNativeIDs: Set<String> = []
    private var antigravitySessionPollTask: Task<Void, Never>?
    /// Antigravity background task ids last seen running, per conversation,
    /// with the CI-wait token each opened (Node: `AntigravityBackgroundFeed`).
    private var antigravityBackgroundKnown: [String: [String: Int?]] = [:]
    private var cachedSessionStorage: [DaemonSessionEntry] = []
    private var cachedSessions: [DaemonSessionEntry] {
        get {
            guard !antigravityNativeIDs.isEmpty else { return cachedSessionStorage }
            let authorized = AntigravitySessionSettings.accessGate.accepts(antigravitySnapshot.grantRevision)
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            let visible = authorized ? Set(antigravitySnapshot.known.filter { $0.isAdmissible(nowMs: now) }.map { "observed:antigravity:" + $0.conversationId }) : []
            return cachedSessionStorage.filter { !antigravityNativeIDs.contains($0.id) || visible.contains($0.id) || pushedSessionsById[$0.id] != nil }
        }
        set { cachedSessionStorage = newValue }
    }
    private let serialEventSnapshot = SerialEventSnapshot()

    /// Sessions advertised over WS via `session_push_register` from CLI
    /// session bridges. Kept separate from `cachedSessions` so that
    /// `refreshSessions()` — which sources entries from the filesystem
    /// registry — can merge both without clobbering push-based registrations.
    ///
    /// Why this exists: the App Store Swift daemon and the Node CLI use
    /// different data dirs (group container vs `~/.agentdeck`) and the
    /// sandbox blocks Swift from reading `~/.agentdeck/sessions.json`. CLI
    /// session bridges therefore can't be discovered via filesystem — they
    /// register themselves over the daemon WS. Without this map the Swift
    /// daemon stays at 0 sessions even when `agentdeck claude` is running,
    /// which shows up as empty `sessions_list` broadcasts and blank
    /// terrariums on every surface.
    private var pushedSessionsById: [String: DaemonSessionEntry] = [:]
    /// Daemon-persisted sort pins for observed sessions (#273). Loaded once
    /// here; every mutation persists synchronously (see SessionOrderStore —
    /// the Swift store reads/writes the same session-order.json as the Node
    /// daemon, so pins survive a handover in either direction).
    private let sessionOrderStore = SessionOrderStore().load()
    /// Sessions with a held PreToolUse gate: updateSessionHookState must not
    /// overwrite their awaiting_permission overlay from parallel tool hooks
    /// while the device decision is pending (≤ hold timeout).
    private var heldGateSessionIds: Set<String> = []
    /// Open Codex device-approval holds: session key → the requestId devices
    /// answer (CodexApprovalHoldRules). A held session is also in
    /// `heldGateSessionIds` until its hold is released.
    private var codexHoldRequestBySession: [String: String] = [:]
    private struct PendingCodexApprovalProbe {
        let held: Bool
        let peer: HTTPPeerCloseSignal?
        var liveHold: Bool { held && peer?.isClosed != true }
    }
    private var codexApprovalProbes: [String: [UUID: PendingCodexApprovalProbe]] = [:]

    private func beginCodexApprovalProbe(_ sid: String, held: Bool = false) -> UUID {
        let token = UUID()
        codexApprovalProbes[sid, default: [:]][token] = .init(held: held, peer: held ? HTTPRequestContext.peerClose : nil)
        return token
    }

    private func finishCodexApprovalProbe(_ sid: String, _ token: UUID) {
        codexApprovalProbes[sid]?.removeValue(forKey: token)
        if codexApprovalProbes[sid]?.isEmpty == true { codexApprovalProbes.removeValue(forKey: sid) }
    }

    /// A structured direct-Claude AskUserQuestion wait.
    ///
    /// One call may carry up to four question groups while SessionInfo has room
    /// for one, so every group is kept here and presented in sequence —
    /// flattening them into a single index space would let a press aimed at
    /// group 1 select an option of group 2. `toolUseId` stays daemon-local: it
    /// is Claude's completion key, not an answer channel, and exposing it as
    /// `requestId` would make devices render a binary Allow/Deny over a
    /// multiple-choice question.
    struct PendingAsk {
        struct Group {
            let question: String
            let options: [[String: AnyCodable]]
            let promptType: String?
        }
        let toolUseId: String
        let groups: [Group]
        var activeIndex: Int = 0
        var answers: [(question: String, label: String)] = []
        /// Set while this daemon holds the question's PreToolUse open for a
        /// device answer (the ask-gate). Nil means display-only: the picker is
        /// on the user's own screen and only they can answer it.
        var gateRequestId: String?
        var promptInstanceId = UUID().uuidString

        var activeGroup: Group? { groups.indices.contains(activeIndex) ? groups[activeIndex] : nil }
    }
    private var pendingAskBySession: [String: PendingAsk] = [:]
    /// Per session: when the next ask-gate press will be accepted. Answering is
    /// irreversible (it resolves the agent's hook) and a grouped prompt
    /// advances on each one, so a bouncing key must not answer two questions.
    private var askPressGuardUntil: [String: Date] = [:]
    /// Read-only child lifecycle state. Child agents never become
    /// DaemonSessionEntry rows and never participate in steering/approval.
    ///
    /// This is also the SOURCE for a parent's `subagents` census on
    /// `sessions_list` — deliberately not derived back out of the timeline
    /// rows it emits, because those rows are lossy by design (a dispatch burst
    /// folds into one row, and the bounded buffer evicts) and a census read
    /// from them counts near zero in exactly the fan-out it describes.
    /// Mirrors `bridge/src/subagent-timeline.ts`.
    private struct ActiveSubagentTimeline {
        let startedAt: Double
        let label: String
    }
    /// Per-parent census. `peak` and `completed` are wave-scoped: they reset
    /// when the last child of a fan-out exits, so the next dispatch reports its
    /// own width rather than a running total.
    private struct SubagentCensus {
        var active: [String: ActiveSubagentTimeline] = [:]
        var peak: Int = 0
        var completed: Int = 0
        var lastCompletedAt: Double?
        var burstId: String?
        var burstStartedAt: Double = 0
        var burstCount: Int = 0
        var burstLabels: [String] = []
    }
    private var subagentCensus: [String: SubagentCensus] = [:]
    /// Cross-session coordination (spawned workers, peer messages, background
    /// jobs) — the second census axis beside `subagentCensus`. Fed by the hook
    /// pid header + hook payloads, reconciled against `sysctl` every 5 s.
    private let coordinationTracker = CoordinationTracker()
    /// Background work every agent keeps running after its turn, keyed by the
    /// bare session id (shared/src/background-work.ts). Claude, Codex and the
    /// generic `<agent>_background_*` hooks all feed this one tracker.
    private var backgroundWork = BackgroundWorkTracker()
    /// Codex background terminals, read from the rollout after each turn and
    /// polled while any remain (Codex's hooks carry no task list).
    private var codexBackgroundTerminals = CodexBackgroundTerminals()
    private var codexBackgroundPollTask: Task<Void, Never>?
    private lazy var relayHub: DaemonRelayHub = {
        let hub = DaemonRelayHub(instanceId: sessionId)
        hub.onChange = { [weak self] in self?.scheduleSessionsListBroadcast() }
        return hub
    }()
    private var relayUplink: DaemonRelayUplink?
    private var relayPollTask: Task<Void, Never>?
    private let ciWaits = CiWaitTracker()
    private let githubCI = GitHubCIProvider()
    private var githubCIPollTask: Task<Void, Never>?
    private var coordinationTickTask: Task<Void, Never>?
    private var subagentBurstSeq = 0
    /// Children starting within this window fold into ONE dispatch row. Per
    /// child would be honest and unreadable: a buffer shared by every session
    /// cannot absorb eight starts plus eight stops per wave without evicting
    /// the turns they belong to.
    private static let subagentBurstWindowMs: Double = 10_000

    // Observed-session attention: ordinary permission prompts remain
    // Notification-driven. AskUserQuestion is the safe exception because its
    // PreToolUse payload contains the real question/options/tool_use_id; it is
    // rendered as display-only awaiting_option and cleared by its matching
    // PostToolUse/Failure. Neither path fabricates a requestId.

    // Debounce state for tool-boundary sessions_list broadcasts. State /
    // question transitions never ride this — see scheduleSessionsListBroadcast.
    private var lastSessionsListBroadcastAt: Date = .distantPast
    private var pendingSessionsListFlushTask: Task<Void, Never>?
    private static let sessionsListDebounceSeconds: TimeInterval = 2

    /// Coalesces `broadcastStateUpdate()` for high-frequency volunteer-roster
    /// churn (WiFi ESP32 boards flapping under 2.4 GHz congestion). Without
    /// this, every board connect/disconnect drove a full-state rebuild +
    /// all-client fan-out, so N flapping boards amplified into a broadcast
    /// storm that pinned the daemon's CPU and stole airtime from the very
    /// boards that were dropping — a self-sustaining loop. Mirrors the
    /// `scheduleSessionsListBroadcast` window.
    private var lastStateBroadcastAt: Date = .distantPast
    private var pendingStateBroadcastTask: Task<Void, Never>?
    private static let stateBroadcastCoalesceSeconds: TimeInterval = 0.5

    /// Flap damping for the WiFi ESP32 roster. arduinoWebSockets closes the
    /// old socket ~3 s before opening the next (disconnect-then-begin), so a
    /// close-driven eviction would broadcast "board gone" then "board back"
    /// on every reconnect cycle. Defer eviction by `wifiEsp32EvictGrace`; a
    /// reconnect of the same board+ip within the window cancels it, so steady
    /// flapping produces zero roster broadcasts. Keyed by board+ip identity —
    /// Node parity: `bridge/src/daemon-server.ts` keys `wifiEsp32Devices` the
    /// same way and never broadcasts on churn.
    private var pendingWifiEsp32Evictions: [String: Task<Void, Never>] = [:]
    // Keep the topology stable across a brief weak-RF reconnect. Ten seconds
    // covered the normal arduinoWebSockets disconnect-then-begin cycle, but
    // no-PSRAM ESP32-C3 readers on a marginal 2.4 GHz link can need 10–30 s
    // before their replacement socket registers. Retaining only the roster
    // identity is cheap and does not route events to the closed connection.
    private static let wifiEsp32EvictGrace: TimeInterval = 45

    /// Last hook-event wall-clock timestamp per pushed session, keyed on
    /// sessionId. Used to evict sessions whose Claude Code process died
    /// without delivering a `session_end` hook — Claude Code's Stop/End
    /// hooks are ~18% reliable, so without a TTL sweep the sessions list
    /// accumulates ghost entries whose creatures keep swimming (or
    /// "floating") indefinitely. A fresh start-like hook from the same
    /// sessionId resurrects the entry; see `handleHookEvent` and
    /// `evictStaleHookSessions`.
    private var lastHookAtByPushedSession: [String: Date] = [:]

    /// Codex lifecycle hooks can miss the final Stop/turnEnd signal, especially
    /// when the event source is a short-lived companion task. Track the last
    /// processing progress separately so a no-tool Codex row can fall back to
    /// idle without waiting for the much longer session eviction TTL.
    private var codexProcessingTouchedAtBySession: [String: Date] = [:]

    /// Wall-clock timestamp of the last terminal Codex event (`codex_stop`,
    /// `codex_turn_complete`, OTel `turnEnd`) per session. Each Claude Code
    /// rescue/stop-gate run spawns a fresh codex thread (single-turn
    /// "Companion Task") that finishes in 30 s – 2 min; the global
    /// a long silence window then keeps each finished thread
    /// visible as its own creature for several minutes after it died, so a
    /// burst of 5 companion tasks shows up as 5 simultaneous codex creatures.
    /// We evict ended threads after `codexPostTerminalTTL` instead, while
    /// keeping the longer no-hook TTL as a safety net for never-terminated
    /// zombies. Cleared only on explicit new-turn signals so late tool/stream
    /// callbacks from a finished turn cannot reanimate the row.
    private var lastTerminalCodexEventBySession: [String: Date] = [:]

    /// The Codex OTel stream's currently-serviced `turnId` per session — the
    /// anchor that stops a *late* `turnEnd` span from drifting onto the wrong
    /// turn. Set when an OTel `turnStart` establishes a turn's identity;
    /// INVALIDATED whenever a hook opens a fresh turn (`appendCodexChatStart`)
    /// so a stale `turnEnd` carrying the PREVIOUS turnId no longer matches.
    /// Root cause it guards: a turn-#1 `turnEnd` arriving ~3 s after its own
    /// hook stop — once prompt #2 was already open — closed #2 with an empty
    /// payload (heuristic chat_end, no chat_response) and marked the session
    /// finished, so #2's real answer was discarded as a late event (Stop
    /// drift / lost turn anchor). See the `.turnEnd` OTel case for the guard.
    private var codexOtelTurnIdBySession: [String: String] = [:]
    private var codexObservationOwnership = CodexObservationOwnership()
    private var codexOtelSynthesizedSessionIds: Set<String> = []
    private lazy var codexOtelSubagentFilter: CodexOtelSubagentFilter = {
        let filter = CodexOtelSubagentFilter { threadId in
            await Task.detached(priority: .utility) {
                // Scope begins and ends in the worker containing the read;
                // dispatch never waits for bookmark resolution or filesystem I/O.
                AppPreferences.shared.withCodexDirectoryAccess { dir -> Bool? in
                    CodexRolloutResponseReader.sessionMeta(
                        sessionId: threadId,
                        sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))?.isSubagent
                } ?? CodexRolloutResponseReader.sessionMeta(sessionId: threadId)?.isSubagent
            }.value
        }
        filter.onSubagent = { [weak self] threadId in
            guard let self else { return }
            let sid = "codex:\(threadId)"
            guard self.codexOtelSynthesizedSessionIds.remove(sid) != nil else { return }
            self.retractCodexThreadState(sessionId: sid, bareId: threadId)
        }
        return filter
    }()

    /// Open-turn chat_start anchor per Claude Code session: noted on every
    /// UserPromptSubmit, claimed by the turn's Stop hook so chat_response /
    /// chat_end stamp `startedAt` with the turn they belong to (the merge
    /// anchor every timeline client backs-scans for). Replaced the FIFO
    /// queue (Codex review #8 lineage): one lost Stop hook left an orphaned
    /// queue head, and every later Stop then popped the previous turn's
    /// anchor — responses mis-merged or rendered standalone from then on.
    /// The tracker keeps only the most recent unclaimed chat_start (Node
    /// daemon backscan parity) so a lost Stop self-heals on the next
    /// prompt. Access only through `noteClaudeChatStart(sid:ts:)`,
    /// `claimClaudeOpenTurnAnchor(sid:)` and `clearClaudeTurnAnchor(sid:)`.
    /// Backing storage is the reusable `ChatTurnAnchorTracker` struct so
    /// the anchor mechanics are unit-testable without spinning the daemon.
    private var claudeTurnAnchors = ChatTurnAnchorTracker()

    /// Bounded topic prefix (≤80 chars) extracted from the last Claude Code
    /// prompt per session. Mirrors the Node bridge's `ccLastPromptText` use
    /// in `emitCompletion` but stores only the already-extracted topic — not
    /// the full prompt — so we never retain unbounded sensitive user input
    /// in memory. Cleared on chat_end, session_end, and stale eviction so a
    /// later Stop without a fresh UserPromptSubmit cannot reuse a stale
    /// label from a different turn.
    private var claudeLastPromptTopicBySession: [String: String] = [:]
    /// Last `transcript_path` seen per Claude session (every Claude hook
    /// carries it). Lets a force-close at eviction — where no fresh hook
    /// payload exists — recover the turn's final assistant text from the
    /// transcript tail (`ClaudeTranscriptTailReader`) instead of dropping the
    /// result on the floor. Cleared on session_end and stale eviction.
    private var claudeTranscriptPathBySession: [String: String] = [:]
    /// Codex mirror of `claudeTurnAnchors` — same open-turn anchor
    /// semantics. Access through the codex-prefixed note/claim helpers.
    private var codexTurnAnchors = ChatTurnAnchorTracker()
    private var codexLastPromptTopicBySession: [String: String] = [:]
    private var codexCurrentToolBySession: [String: String] = [:]

    /// OpenCode mirror of `claudeTurnAnchors` — same open-turn anchor
    /// semantics, fed by the `opencode_*` observer-plugin hooks.
    private var openCodeTurnAnchors = ChatTurnAnchorTracker()
    private var openCodeLastPromptTopicBySession: [String: String] = [:]
    private var openCodeLastResponseBySession: [String: String] = [:]
    /// `hermes_*` observer admission + process lifetime (HermesObserverGate).
    private var hermesGate = HermesObserverGate()
    private var deviceSecurity: DeviceSecurityManager?

    /// Codex threads that re-engaged after a terminal event (second prompt on
    /// the same thread id). Companion tasks are single-turn by construction,
    /// so re-engagement is the one signal that cleanly separates a long-lived
    /// interactive `codex` CLI session from an ephemeral rescue thread —
    /// interactive threads skip the post-terminal fast evict and get
    /// the ordinary silence window. Survives eviction (the whole point);
    /// cleared on `session_end`.
    private var codexInteractiveSessionIds: Set<String> = []

    /// Terminal timestamps preserved across eviction (eviction moves
    /// `lastTerminalCodexEventBySession[sid]` here instead of dropping it).
    /// Consulted by the mid-turn resurrection gate; pruned after
    /// `codexTerminalTombstoneTTL`, cleared by explicit new-turn signals.
    private var codexTerminalTombstoneBySession: [String: Date] = [:]

    /// Last non-empty projectName resolved for a Codex thread. Timeline rows
    /// emitted after the session entry was evicted (late Stop hooks, rollout
    /// responses) fall back to this so chat_response/chat_end never lose
    /// their `[project]` attribution to the `[Codex CLI]` agent-tag fallback.
    /// Kept across eviction; cleared on `session_end`, size-capped as a
    /// runaway backstop.
    private var codexProjectNameBySession: [String: String] = [:]

    /// TTL for hook-driven pushed sessions. 3 minutes balances tolerating
    /// long "user is thinking" pauses against clearing ghost entries within
    /// the same coffee break. When a hook arrives after this window, the
    /// `session_start` synthesis path will recreate the entry.
    private nonisolated static let pushedSessionStaleTTL: TimeInterval = 180

    /// A working Codex row with no tool running and no progress has probably
    /// missed its Stop. A long command is silent too, so a running tool gets
    /// the longer bound.
    private static let codexNoToolProcessingIdleTTL = DaemonParityRules.staleTurnSeconds
    private static let codexToolProcessingIdleTTL = DaemonParityRules.sessionSilentSeconds

    /// Evict a Codex session this many seconds after its last terminal event
    /// (`codex_stop`, `codex_turn_complete`, OTel `turnEnd`). Companion-task
    /// bursts otherwise stack up under the 180 s no-hook TTL — 60 s is the
    /// shortest window that still leaves room for a follow-up prompt to
    /// re-engage the same thread without forcing a fresh `codex_session_start`.
    private static let codexPostTerminalTTL = DaemonParityRules.codexFinishedSeconds

    /// Every hook-observed session is a conversation that can be quiet for a
    /// long time: one tool call longer than a few minutes emits nothing.
    private nonisolated static let claudeInteractiveIdleTTL = DaemonParityRules.sessionSilentSeconds

    /// How long an evicted Codex thread's terminal timestamp survives as a
    /// tombstone. Mid-turn events (`codex_tool_start`/`codex_tool_end`) may
    /// resurrect an unknown session ONLY when no tombstone exists — a live
    /// turn whose row was reaped mid-thinking has none, a finished companion
    /// task's leftover callbacks do.
    private static let codexTerminalTombstoneTTL: TimeInterval = 60 * 60

    /// Singleton row used when Codex OTLP spans have a trace id but no durable
    /// thread id. Keep this in sync with CodexTelemetryModule's fallback id.
    /// `nonisolated` so `hasRealCodexSession(in:)` (also nonisolated) and the
    /// XCTest target — which run off the main actor — can read the literal
    /// without a Swift 6 strict-concurrency violation. The value is an
    /// immutable `let`, so the relaxation is pure compile-time visibility.
    nonisolated private static let codexAnonymousOtelSessionId = "codex:otel-active"
    nonisolated private static let codexCliAgentType = "codex-cli"
    nonisolated private static let codexAppAgentType = "codex-app"
    nonisolated private static let codexAppFallbackProjectName = "Codex App"

    /// Desktop-vs-TUI verdicts per hook session id, from the rollout head's
    /// `session_meta.originator`. The head is written once at session open and
    /// never changes, so a verdict caches forever; a MISS (rollout not located
    /// yet, or a truncated first line) is retried, but not on every tool event
    /// of a busy turn — locateRollout walks day directories.
    private var codexDesktopBySession: [String: Bool] = [:]
    private var codexOriginatorMissAt: [String: Double] = [:]
    private static let codexOriginatorRetrySeconds: Double = 60
    /// Headless `codex exec` runs folded under the session that launched
    /// them — see CodexExecChildren.swift. Hooks consult it before any parent
    /// pipeline; the coordination tick resolves and completes children from
    /// the process table.
    private var codexExecChildren = CodexExecChildRegistry()

    /// The agent type a hook-observed Codex session row should carry.
    ///
    /// Codex Desktop fires the same `codex_*` lifecycle hooks as the TUI, and
    /// this daemon stamped every one of them `codex-cli` — while the Node
    /// daemon reads `session_meta.originator` and labels `codex-app`
    /// (`bridge/src/hook-codex-sessions.ts`), so the same session wore a
    /// different badge depending on which daemon owned the port. Timeline
    /// rows stay `codex-cli` on both daemons; only the session row is scoped.
    private func codexObservedAgentType(sessionId: String) -> String {
        if let desktop = codexDesktopBySession[sessionId] {
            return desktop ? Self.codexAppAgentType : Self.codexCliAgentType
        }
        let now = Date().timeIntervalSince1970
        if let missedAt = codexOriginatorMissAt[sessionId],
           now - missedAt < Self.codexOriginatorRetrySeconds {
            return Self.codexCliAgentType
        }
        // Sandboxed builds reach ~/.codex only through the user-granted
        // security-scoped bookmark — the default home resolves to the app
        // CONTAINER there, and a rollout that exists on disk reads as absent
        // (measured 2026-09-01: a session whose rollout said "Codex Desktop"
        // stayed codex-cli until this read moved inside the scope). The READ
        // must happen inside the closure: the security scope opens around
        // `body` and closes when it returns, so a URL carried out of it is a
        // path without access. With no bookmark, fall through to the real
        // home for unsandboxed contexts.
        var bookmarkSeen = false
        let desktopVerdict = AppPreferences.shared.withCodexDirectoryAccess { dir -> Bool? in
            bookmarkSeen = true
            return CodexRolloutResponseReader.originatorIsDesktop(
                sessionId: sessionId,
                sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))
        } ?? CodexRolloutResponseReader.originatorIsDesktop(sessionId: sessionId)
        if let desktop = desktopVerdict {
            codexDesktopBySession[sessionId] = desktop
            codexOriginatorMissAt.removeValue(forKey: sessionId)
            DaemonLogger.shared.debug(
                "Hook", "Codex originator for \(sessionId): desktop=\(desktop) bookmark=\(bookmarkSeen)")
            return desktop ? Self.codexAppAgentType : Self.codexCliAgentType
        }
        // Logged because a silent miss is indistinguishable from a TUI verdict
        // on every surface, and this read has already failed silently twice
        // (container-home root, then a URL carried out of its security scope).
        DaemonLogger.shared.debug(
            "Hook", "Codex originator for \(sessionId): unreadable (bookmark=\(bookmarkSeen)); assuming TUI for \(Int(Self.codexOriginatorRetrySeconds))s")
        codexOriginatorMissAt[sessionId] = now
        return Self.codexCliAgentType
    }

    /// Session id of the most recent hook event that carried one. Used to
    /// stamp state_update broadcasts so dashboard clients can attribute
    /// timeline entries + primary-creature state to the right session
    /// when multiple claude sessions are running concurrently.
    private var currentHookSessionId: String?
    /// Codex Desktop ambient-suggestions thread ids — see CodexAmbientHookRules.
    private var codexAmbientThreads = CodexAmbientThreads()
    /// Codex hook instances already ingested (#490): the twin a second hook
    /// command delivers is dropped. See `CodexHookHarness`.
    private var codexHookReplay = CodexHookReplayMemory()
    /// Session explicitly focused by the user. Kept separate from
    /// `currentHookSessionId` so a new hook from another session does not
    /// move the dashboard's visual selection halo.
    private var userFocusedSessionId: String?
    private var cachedModelCatalog: [[String: Any]] = []
    private var cachedOllamaStatus: [String: Any]?
    /// Cached serial module snapshot — `buildModuleHealthSync` can't
    /// `await` SerialModule.statusSnapshot() (the module is async because
    /// ESP32Serial is an actor), so we pre-fetch into this cache via a
    /// 5s poll. Without this, every state_update arrived with
    /// `serial: {available: true}` and no `connections` array, hiding
    /// every ESP32 board from the Dashboard USB serial section even
    /// though `/health` HTTP showed them correctly via the async path.
    private var cachedSerialStatus: [String: Any]?

    /// Stream Deck plugin self-registration. The Elgato plugin sends a
    /// `client_register` WS command right after connect with the physical
    /// devices it sees — we cache that here so the Dashboard's Downstream
    /// rail can render a Stream Deck row without having to duplicate
    /// Elgato's device enumeration. `connectionId` lets us evict the
    /// entry the moment the plugin's WS closes (see
    /// `handleClientDisconnect`); `updatedAt` is the TTL safety net for
    /// the kill -9 / OS crash cases where we never get a close frame.
    private struct StreamDeckRegistration {
        var connectionId: UUID
        var devices: [[String: Any]]
        var updatedAt: Date
    }
    private var cachedStreamDeck: StreamDeckRegistration?
    /// Wi-Fi WebSocket e-ink panels (XTeink X3 …) that registered as
    /// `clientType:"eink-device"`. Same volunteer-roster + evict-on-close model
    /// as `cachedStreamDeck`. Keyed by WS connection so several panels on the LAN
    /// each survive independently and are evicted the moment their own WS closes.
    private var cachedEinkDevices: [UUID: StreamDeckRegistration] = [:]
    /// Android dashboard apps (tablet / e-ink launcher) connected over Wi-Fi WS
    /// that registered as `clientType:"android-dashboard"`. Same volunteer-roster
    /// + evict-on-close model as `cachedEinkDevices` — without this a WiFi-
    /// connected tablet is an anonymous consumer with no topology row (ADB
    /// classification only covers USB-bridged devices, and only on the CLI tier).
    private var cachedAndroidDashboards: [UUID: StreamDeckRegistration] = [:]
    /// TUI dashboards (`agentdeck dashboard`) that registered as
    /// `clientType:"tui"`. Same volunteer-roster + evict-on-close model.
    private var cachedTuiDashboards: [UUID: StreamDeckRegistration] = [:]
    /// WiFi-WS ESP32 boards. The firmware announces `device_info` right after
    /// its WebSocket connects (nothing requests it over WS — see
    /// esp32/src/net/ws_client.cpp), so we capture that frame as the board's
    /// registration. Devices array holds the pruned device_info payload
    /// (board / ip / version / buildHash). Evicted on close + TTL like the
    /// other volunteer rosters.
    private var cachedWifiEsp32: [UUID: StreamDeckRegistration] = [:]
    /// Live WS connection objects for WiFi ESP32 boards, keyed like
    /// `cachedWifiEsp32`. OTA needs to write frames to a specific board's
    /// socket; every other roster consumer only reads the registration dict.
    private var wifiEsp32Conns: [UUID: WebSocketConnection] = [:]
    /// WiFi OTA driver (esp32_ota_begin/chunk/end over the board's WS) —
    /// Node-daemon parity for `POST /esp32/ota`. Wired in setupWifiOta().
    private let esp32Ota = ESP32WifiOtaManager()
    /// Foundation Models per-session activity summaries, keyed by session id.
    /// `sig` invalidates the cache when the session's tool/state/question changes.
    /// Filled asynchronously; the next sessions_list broadcast surfaces it.
    private var sessionActivityCache: [String: (sig: String, summary: String)] = [:]
    private var sessionActivityInflight: Set<String> = []
    /// Connections registered as the Ulanzi Studio plugin. Presence of at
    /// least one connection is the daemon's D200H connectivity signal.
    private var ulanziPluginConnectionIds = Set<UUID>()
    private var activeWSConnectionIds = Set<UUID>()
    private static let streamDeckStaleTTL: TimeInterval = 120
    private var cachedMlxResidency: [String: Any] = ["known": false, "models": [] as [String]]
    private var cachedMlxModels: [String] = []
    private var cachedMlxModelCatalog: [String] = []
    private var cachedJudgeBackendStatus: JudgeBackendStatus?

    // Backoff state for local LLM discovery. Probe functions read/update these;
    // the polling task reads `nextInterval` on every iteration so the sleep
    // stretches exponentially while the service is absent (e.g. right after a
    // PC restart before `ollama serve` / mlx is up). See plan
    // unified-dreaming-gray.md + memory/bug_local_llm_probe_no_backoff.md.
    private var ollamaFailureCount: Int = 0
    private var ollamaNextInterval: TimeInterval = 5
    private var mlxFailureCount: Int = 0
    private var mlxNextInterval: TimeInterval = 5
    private static let probeBaseInterval: TimeInterval = 5
    private static let probeMaxInterval: TimeInterval = 300
    private static let probeStaleThreshold = 3
    private var cachedDisplayOn = true
    /// Resolved display-sleep dim instruction, read from settings.json
    /// (`displaySleepDim`). Defaults reproduce legacy behavior: dim enabled,
    /// full-off. Refreshed on startup and on `.displaySettingsChanged`.
    private var cachedDimConfig: (enabled: Bool, mode: String, level: Int) = (true, "off", 10)
    private var cachedGatewayAvailable = false
    private var cachedPairingUrl: String?
    private var lastStateEvent: [String: Any]?
    private var cachedApiUsage: ApiUsageData?
    /// Codex ChatGPT auth metadata relayed by an unsandboxed sibling bridge.
    /// The App Store daemon cannot read `~/.codex/auth.json` directly, but a
    /// user-started terminal bridge can read it and include the non-secret
    /// plan/expiry fields in `usage_update`. Cache those fields so subsequent
    /// daemon-owned state/usage broadcasts keep the subscription row alive.
    private var relayedCodexAuthStatus: CodexAuthStatus?
    private var lastApiFetchTime: Date = .distantPast
    private static let usageStaleTTL: TimeInterval = 600  // 10 minutes
    private var apiUsageStale = false
    /// Diagnostic receipt only. Claude's status-line document has neither an
    /// account identity nor a quota observation timestamp, so receipt cannot
    /// establish current account usage (including after idle rerenders/resets).
    private var claudeStatuslineReceipt: (receivedAtMs: Double, sessionId: String?)?
    /// Where the Claude 5h/7d numbers in `cachedApiUsage` came from:
    /// "relay" (a sibling bridge's account reading) or "oauth".
    private var claudeUsageSource: String?
    /// Last live OAuth-family observation time, retained for diagnostics.
    private var lastOAuthFamilyFetchTime: Date = .distantPast

    // Anthropic Admin API (Console) usage — independent from subscription
    // OAuth path above. User pastes an admin API key in Settings and the
    // daemon polls `/v1/organizations/usage_report/messages` for today +
    // last 30 days. Cache 10 min TTL, identical stale semantics.
    private var cachedAdminApiUsage: AnthropicAdminUsage?
    private var lastAdminApiFetchTime: Date = .distantPast
    private var adminApiPollTask: Task<Void, Never>?
    private static let adminApiPollInterval: TimeInterval = 600  // 10 minutes
    private var zaiUsagePollTask: Task<Void, Never>?
    private static let zaiUsagePollInterval: TimeInterval = 60  // 1 minute
    /// True when cachedApiUsage was synced from relay's already-adjusted values
    private var apiUsagePreAdjusted = false
    private var oauthConnected = false

    // Voice TTS flow: track previous state for PROCESSING→IDLE detection
    private var previousDaemonState: AgentState?

    // Voice assistant state cache for piggybacking on state_update
    private var cachedVoiceAssistantState: String = "disabled"
    private var cachedVoiceAssistantText: String?
    private var cachedVoiceAssistantResponseText: String?

    // Network monitoring
    private var networkMonitor: NWPathMonitor?
    private var lastKnownIP: String?
    private var networkDebounceTask: Task<Void, Never>?

    // App Nap guard. A backgrounded menubar (LSUIElement) daemon with the display
    // asleep is a prime App Nap target — macOS suspends the process and the
    // NWListener stops accepting, so a device request (Stream Deck plugin, iOS
    // companion, serial/Pixoo push) times out and the surface goes stale.
    // Holding a userInitiatedAllowingIdleSystemSleep activity keeps the listener
    // responsive while the Mac is awake; the trailing …AllowingIdleSystemSleep
    // still lets the Mac sleep normally (no laptop-drain).
    private let backgroundActivity = DaemonProcessActivity()

    // Polling tasks
    private var sessionPollTask: Task<Void, Never>?
    private var usagePollTask: Task<Void, Never>?
    private var ollamaPollTask: Task<Void, Never>?
    private var mlxPollTask: Task<Void, Never>?
    private var judgeBackendPollTask: Task<Void, Never>?
    private var gatewayPollTask: Task<Void, Never>?
    private var gatewayHealthTask: Task<Void, Never>?
    private var usageTickTask: Task<Void, Never>?
    private var initialUsageTask: Task<Void, Never>?
    private var antigravityPollTask: Task<Void, Never>?

    // Antigravity cache
    private var cachedAntigravityStatus: AntigravityStatus?

    // MARK: - Init

    init(port: Int?, debug: Bool, posture: DaemonPosture = .open, preferredStartupPort: Int? = nil, recoveryDirectory: URL? = nil) async throws {
        try Task.checkCancellation()
        self.recoveryDirectory = recoveryDirectory
        self.posture = posture
        self.timelineRelay = TimelineRelay(selfPort: port ?? SessionRegistry.defaultPort)
        self.focusRelay = SessionFocusRelay()

        let requestedPort = port ?? SessionRegistry.defaultPort
        self.preferredStartupPort = UInt16(preferredStartupPort ?? requestedPort)
        var resolvedPort = UInt16(requestedPort)

        // Singleton guard — only when using default port
        if port == nil {
            if let existing = registry.readDaemonInfo() {
                let health = await registry.probeDaemonHealth(port: existing.port)
                try Task.checkCancellation()
                if let health,
                   health["mode"] as? String == "daemon" {
                    DaemonLogger.shared.info("Daemon already running on port \(existing.port) (PID \(existing.pid))")
                    throw DaemonError.alreadyRunning(port: existing.port)
                }
                let bindable = await registry.isPortBindable(existing.port)
                try Task.checkCancellation()
                if !bindable {
                    DaemonLogger.shared.info("Daemon registry exists on port \(existing.port) but health probe is not ready yet; treating as startup race")
                    throw DaemonError.alreadyRunning(port: existing.port)
                }
                DaemonLogger.shared.debug("Daemon", "Stale daemon.json found for PID \(existing.pid) on port \(existing.port); removing")
                registry.removeDaemonInfo()
            }
            if let existing = registry.findExistingDaemon() {
                let health = await registry.probeDaemonHealth(port: existing.port)
                try Task.checkCancellation()
                if let health,
                   health["mode"] as? String == "daemon" {
                    DaemonLogger.shared.info("Daemon already running on port \(existing.port)")
                    throw DaemonError.alreadyRunning(port: existing.port)
                }
                let bindable = await registry.isPortBindable(existing.port)
                try Task.checkCancellation()
                if !bindable {
                    DaemonLogger.shared.info("Daemon session entry exists on port \(existing.port) but health probe is not ready yet; treating as startup race")
                    throw DaemonError.alreadyRunning(port: existing.port)
                }
                DaemonLogger.shared.debug("Daemon", "Stale daemon session entry found for \(existing.id) on port \(existing.port); deregistering")
                registry.deregister(existing.id)
            }
            // Port-scan fallback: a sibling daemon (e.g. the Node CLI daemon)
            // may be alive on a fallback port (9121-9139) while its
            // daemon.json sits in a data dir this sandboxed process can't
            // read (`~/.agentdeck` vs the group container). Without this scan
            // the app would bind 9120 and two daemons would coexist.
            // `requestedPort` is excluded — it gets its own probe below.
            let scannedPort = await registry.scanForDaemonPort(excluding: [requestedPort])
            try Task.checkCancellation()
            if let scannedPort {
                DaemonLogger.shared.info("Daemon discovered via port scan on \(scannedPort) — connecting as client")
                throw DaemonError.alreadyRunning(port: scannedPort)
            }
            let health = await registry.probeDaemonHealth(port: requestedPort)
            try Task.checkCancellation()
            if let health {
                // Another user's daemon on this port is neither a hub to join
                // nor one to evict — take a port of our own instead. Deciding
                // it HERE and not at the connect site matters: `alreadyRunning`
                // is what sends the app into client mode, and a refusal made
                // afterwards would bounce straight back into this initializer
                // once a second, forever.
                if health["mode"] as? String == "daemon",
                   LocalPeerOwnership.isForeignDaemon(health: health) {
                    DaemonLogger.shared.info("Port \(requestedPort) is held by another user's daemon — taking a port of our own")
                    let alt = await registry.findAvailablePort()
                    try Task.checkCancellation()
                    if let alt {
                        resolvedPort = UInt16(alt)
                    } else {
                        throw DaemonError.noPortAvailable
                    }
                } else if health["mode"] as? String == "daemon" {
                    throw DaemonError.alreadyRunning(port: requestedPort)
                }
                let alt = await registry.findAvailablePort()
                try Task.checkCancellation()
                if let alt {
                    resolvedPort = UInt16(alt)
                } else {
                    throw DaemonError.noPortAvailable
                }
            }
            // No health response ⇒ nobody is serving the requested port, so keep
            // it and let NWListener make the final call.
            //
            // There used to be a raw bind()+listen() pre-check here that fell back
            // to an alt port when it reported "not bindable". It reported that
            // every single time: 97 occurrences in one log against 0 recoveries,
            // on a port `lsof` showed as completely free — and NWListener then
            // bound that same port successfully moments later. A probe that never
            // says yes is a constant, not a signal, and branching on it moved the
            // daemon to 9121 on every launch. That in turn wrote 9121 into
            // daemon.json and advertised it over mDNS while the listener ended up
            // on 9120, so the app's own dashboard and the iOS companion searched
            // the wrong port and sat on "Searching for AgentDeck…" forever.
            //
            // The pre-check was also redundant. A genuine conflict still has two
            // defenses that work: the /health probe above (plain HTTP, unaffected
            // by whatever blocks the raw socket) detects a real daemon and hands
            // over to client mode, and a real EADDRINUSE from NWListener lands in
            // handleStartupBindFailure → retryOrFallback, which re-probes for an
            // external daemon, clears same-bundle zombies via SquatterCleaner, and
            // only then backs off to an alternate port.
        }

        self.port = resolvedPort
        self.cachedPairingUrl = auth.getWsUrl(port: Int(resolvedPort))
    }

    // MARK: - Start (non-blocking)

    /// Register a handler for fatal listener failures (e.g. EADDRINUSE after bind).
    /// Should be called before `startServices()`.
    func setListenerFailedHandler(_ handler: @escaping @Sendable (Error) -> Void) async {
        await wsServer.setListenerFailedHandler(handler)
    }

    /// Setters for the lifecycle callbacks. These mirror
    /// `setListenerFailedHandler` — the daemon runs on `DaemonActor`, so
    /// `DaemonService` (which is `@MainActor`) cannot assign the stored
    /// properties directly.
    func setShutdownHandler(_ handler: (@Sendable () -> Void)?) {
        onShutdown = handler
    }

    func setStandDownRequestedHandler(_ handler: (@Sendable () -> Void)?) {
        onStandDownRequested = handler
    }

    #if AGENTDECK_DOT_PREVIEW
    private let dotOwnership = UUID()
    #endif

    private func checkStartupActive() throws {
        try Task.checkCancellation()
        guard !startupStopped else { throw DaemonError.startupStopped }
    }

    func startServices(reclaimingPort: Bool, onDashboardReady: (@Sendable () async -> Void)? = nil) async throws {
        try checkStartupActive()
        try await backgroundActivity.start {
            try await self.startServicesHoldingActivity(reclaimingPort: reclaimingPort, onDashboardReady: onDashboardReady)
        }
    }

    private func startServicesHoldingActivity(reclaimingPort: Bool, onDashboardReady: (@Sendable () async -> Void)?) async throws {
        #if AGENTDECK_DOT_PREVIEW
        DotHost.shared.owned(by: dotOwnership)
        do { try DotHost.shared.resumeIfEnabled() } catch { DaemonLogger.shared.error("Dot configuration could not be loaded") }
        #endif
        // 0. Initialize APME store + collector + runner
        let store = ApmeStore()
        let storeOpened = await store.openWithTimeout()
        try checkStartupActive()
        if storeOpened {
            apmeStore = store
            let collector = ApmeCollector(store: store)
            apmeCollector = collector
            let gatewayCollector = ApmeCollector(store: store)
            apmeCollectorGateway = gatewayCollector
            let kiroCollector = ApmeCollector(store: store)
            apmeCollectorKiro = kiroCollector
            // Runner wraps the judge pipeline. In Phase 1 the only backend
            // is Apple Foundation Models (on-device, zero-config). If it's
            // unavailable (Intel Mac, Apple Intelligence off), turn_judge
            // evals silently skip — collector still records everything.
            let runner = ApmeRunner(store: store)
            apmeRunner = runner
            collector.runner = runner
            gatewayCollector.runner = runner
            kiroCollector.runner = runner

            // Wire task lifecycle → timeline. The collector mints task_start /
            // task_end DaemonTimelineEntry rows on TodoWrite-complete /
            // /clear / session_end. The closure persists them via the same
            // path as chat/tool rows: append to the on-disk store and push
            // through the live WS broadcast (`claudeCodeEntryDict` carries
            // the new taskId/boundarySignal keys added in F1). Without this
            // the dashboard never sees a task_end and the leading task icon
            // spins forever after `/clear`. Mirrors emitTimeline in
            // bridge/src/apme/index.ts:72-103.
            let timelineEmit: (DaemonTimelineEntry) -> Void = { [weak self] entry in
                guard let self else { return }
                Task { await self.timelineStore.add(entry) }
                self.broadcastRaw([
                    "type": "timeline_event",
                    "entry": self.claudeCodeEntryDict(entry),
                ] as [String: Any])
            }
            collector.emitTimelineEntry = timelineEmit
            gatewayCollector.emitTimelineEntry = timelineEmit

            // Phase 6 cutover (default OFF): when AGENTDECK_TIMELINE_PROJECTION=1,
            // the timeline becomes a projection of the SessionSample — locally
            // emitted chat/tool rows are suppressed and re-derived from sample
            // events (added with bypassSuppression). Mirrors the bridge wiring.
            if ProcessInfo.processInfo.environment["AGENTDECK_TIMELINE_PROJECTION"] == "1" {
                Task { await self.timelineStore.setSuppressLocalChatTool(true) }
                let projectedEmit: (DaemonTimelineEntry) -> Void = { [weak self] entry in
                    guard let self else { return }
                    Task { await self.timelineStore.add(entry, bypassSuppression: true) }
                    self.broadcastRaw([
                        "type": "timeline_event",
                        "entry": self.claudeCodeEntryDict(entry),
                    ] as [String: Any])
                }
                collector.emitProjectedTimelineEntry = projectedEmit
                gatewayCollector.emitProjectedTimelineEntry = projectedEmit
                DaemonLogger.shared.info("[APME] timeline projection ENABLED — chat/tool rows derive from SessionSample")
            }

            // Register the eval-result broadcaster. Mirrors the TS daemon's
            // `apme.runner.onResult` handler in bridge/src/daemon-server.ts
            // (lines 902-974). Persists turn-level outcome/composite, emits
            // apmeEval WS events, and appends ★ eval_result timeline entries.
            Task { [weak self] in
                await runner.onResult { [weak self] result in
                    guard let self else { return }
                    Task { @DaemonActor in
                        self.handleApmeResult(result)
                    }
                }
            }

            // Register the task-evaluated handler. When the task_judge writes
            // its rollup (5–30 s after the original task_end emit), upsert the
            // existing `task_end` timeline row by taskId so dashboard task
            // headers gain a score + outcome badge without a duplicate row.
            // Mirrors `runner.onTaskEvaluated` wiring in
            // bridge/src/apme/index.ts.
            Task { [weak self] in
                await runner.onTaskEvaluated { [weak self] event in
                    guard let self else { return }
                    // The actor listener runs in a nonisolated context but
                    // both `broadcastRaw` and `claudeCodeEntryDict` live on
                    // the main actor — hop via `Task { @MainActor in ... }`
                    // for parity with the `onResult` wiring above.
                    Task { @DaemonActor in
                        let signalLabel: String
                        switch event.boundarySignal {
                        case "todo_complete": signalLabel = "TODO done"
                        case "clear":         signalLabel = "/clear"
                        case "session_end":   signalLabel = "Session end"
                        case "manual":        signalLabel = "Manual"
                        case "idle_gap":      signalLabel = "Idle gap"
                        default:              signalLabel = "Task end"
                        }
                        let durationSec = max(0, (event.endedAt - event.startedAt) / 1000)
                        // Same "<signal> · <N> turns · <duration>" text as the
                        // collector's initial task_end emit — the upsert
                        // REPLACES raw, so dropping the turn count here would
                        // strip it from the header the moment the judge lands.
                        var rawParts = [signalLabel]
                        if let turns = event.turns, turns > 0 {
                            rawParts.append(turns == 1 ? "1 turn" : "\(turns) turns")
                        }
                        rawParts.append(DaemonTimelineStore.formatDurationSec(durationSec))
                        let updated = DaemonTimelineEntry(
                            ts: Double(event.endedAt),
                            type: "task_end",
                            raw: rawParts.joined(separator: " · "),
                            agentType: event.agentType,
                            projectName: event.projectName,
                            sessionId: event.sessionId,
                            startedAt: Double(event.startedAt),
                            endedAt: Double(event.endedAt),
                            runId: event.runId,
                            taskId: event.taskId,
                            boundarySignal: event.boundarySignal,
                            taskScore: event.compositeScore,
                            taskOutcome: event.outcome,
                            taskCategory: event.taskCategory,
                            taskSummary: event.summary
                        )
                        Task { await self.timelineStore.upsert(updated) }
                        self.broadcastRaw([
                            "type": "timeline_event",
                            "entry": self.claudeCodeEntryDict(updated),
                            "upsert": true,
                        ] as [String: Any])
                    }
                }
            }

            let fmReady = ApmeJudgeFoundationModels.isAvailable
            DaemonLogger.shared.info("APME enabled — data will be logged to \(store.dbPath); judge=\(fmReady ? "foundationModels ready" : ApmeJudgeFoundationModels.unavailableReason)")
        }

        // 1. Setup HTTP routes + Bonjour, then start unified server
        await setupHTTPRoutes(using: httpServer)
        try checkStartupActive()
        setupWifiOta()
        await wsServer.setHTTPHandler(httpServer)
        try checkStartupActive()

        // Bonjour mDNS advertisement on the same listener.
        // Security (issue #145): the TXT record must never carry the pairing
        // token — mDNS is multicast, so a TXT token hands the credential to
        // every device on the network segment. Companions pair via QR /
        // manual URL instead. Keep in lockstep with bridge/src/mdns.ts.
        // Skipped under the loopback posture: advertising a 127.0.0.1-bound
        // listener would be noise for a service nobody on the segment can
        // reach (republishBonjour no-ops on the nil service).
        if posture.advertisesOnLAN {
            // Identity comes from the mdns-identity SSOT via MdnsAdvertisement
            // — this call site is scanned by MdnsAdvertisementTests, because a
            // literal here once drifted from the SSOT for the whole life of
            // the feature while every drift gate stayed green.
            await wsServer.setBonjourService(
                MdnsAdvertisement.service(port: port, lanIP: AuthManager.getLanIP()))
            try checkStartupActive()
        }

        // Await listener `.ready` — throws on bind failure (EADDRINUSE etc).
        // Registry writes must NOT happen before this succeeds.
        recoveryInitializing = true
        try await ListenerStartupRecovery.start(
            port: Int(port), preferredPort: Int(preferredStartupPort), reclaimingPort: reclaimingPort,
            validate: { try self.checkStartupActive() }
        ) { timeout in
            try await self.wsServer.start(port: self.port, loopbackOnly: self.posture.loopbackOnly,
                                          startupTimeout: timeout)
        }
        try checkStartupActive()
        do {
            try await httpServer.startOwnerSocket(port: port) { [wsServer] connection in
                Task { await wsServer.handleOwnerConnection(connection) }
            }
        } catch {
            DaemonLogger.shared.error("Local handover socket unavailable")
        }
        try checkStartupActive()
        DaemonLogger.shared.info(posture.describe(port: port))
        // Recover before device modules start. Only the bound owner may publish.
        if recoveryDirectory == nil {
            let selected = try await MainActor.run { try RecoveryFolderSettings.shared.directory() }
            try checkStartupActive()
            recoveryDirectory = selected
        }
        if recoveryDirectory != nil { _ = try checkpointPayload() }
        recoveryInitializing = false

        // 2. Register session (only after listener is actually bound)
        let entry = DaemonSessionEntry(
            id: sessionId, port: Int(port),
            pid: Int(ProcessInfo.processInfo.processIdentifier),
            projectName: "daemon", agentType: "daemon",
            startedAt: ISO8601DateFormatter().string(from: Date())
        )
        registry.register(entry)
        let daemonInfo = DaemonInfo(
            port: Int(port),
            pid: Int(ProcessInfo.processInfo.processIdentifier),
            startedAt: ISO8601DateFormatter().string(from: Date()),
            httpPort: nil,
            instanceId: sessionId
        )
        registry.writeDaemonInfo(daemonInfo)
        registeredDaemonInfo = daemonInfo

        // 3. Setup WS handlers
        await setupWSHandlers()
        try checkStartupActive()

        // 4. Wire state machine
        stateMachine.onStateChanged = { [weak self] oldState, newState in
            self?.handleStateChanged()
        }

        // 5. Start timeline store
        await timelineStore.start()
        try checkStartupActive()
        // Seed the per-session milestone caches + board timeline ring from the
        // persisted store so device cards are meaningful immediately after a
        // daemon restart (not just after the next live milestone).
        await seedBoardTimelineCaches()
        try checkStartupActive()
        // Orphan task_start reaper. The dashboard's `timelineIsInFlightTask`
        // gate spins the leading task icon until a matching `task_end` with
        // the same `taskId` appears in the visible siblings — but a previous
        // daemon process can leave the on-disk timeline with `task_start`
        // rows whose `task_end` was never emitted (force-quit, hook
        // delivery race, closeTask early-return because the active task
        // was already cleared). On startup, walk the persisted entries
        // and upsert a synthetic `task_end` for every orphan so the
        // restored UI doesn't lie about in-flight work that ended with
        // the prior process. `boundarySignal="interrupted"` keeps the row
        // distinguishable from real closes (todo_complete / clear /
        // session_end / idle_gap) in case it ends up downstream of the
        // tuner or judge.
        await reapOrphanTaskStarts()
        try checkStartupActive()

        // 6. Start display monitor
        loadDisplaySleepDimFromSettings()
        serialEventSnapshot.setDisplayDim(currentDimDict())
        await displayMonitor.setOnStateChanged { [weak self] displayOn in
            Task { @DaemonActor in
                guard let self else { return }
                self.cachedDisplayOn = displayOn
                self.serialEventSnapshot.setDisplayOn(displayOn)
                self.serialEventSnapshot.setDisplayDim(self.currentDimDict())
                self.broadcastRaw([
                    "type": "display_state",
                    "displayOn": displayOn,
                    "dim": self.currentDimDict(),
                    "hostHm": displayStateHostHm(),
                ] as [String: Any])
                if displayOn {
                    DaemonLogger.shared.info("Display wake — recovering modules and state")
                    // Atomic refresh-then-broadcast: refreshSessions() updates
                    // cachedSessions from the live registry AND broadcasts.
                    // Calling broadcastSessionsList() here directly (after a
                    // discard-only registry.listActive()) would publish the
                    // pre-sleep cachedSessions snapshot — stale.
                    Task {
                        await self.refreshSessions()
                        // Display wake keeps live transports. IOKit system wake
                        // owns device recovery in handleSystemWake().
                    }
                    self.broadcastStateUpdate()
                }
            }
        }
        await displayMonitor.start()
        try checkStartupActive()

        // The listener, handlers and restored timeline are usable now. Slow
        // device discovery must not pin the dashboard to a retired fallback port.
        try checkStartupActive()
        await onDashboardReady?()
        try checkStartupActive()

        // 7. Start device modules
        DaemonLogger.shared.info("startServices: step7 startDeviceModules begin")
        try await startDeviceModules()
        try checkStartupActive()
        DaemonLogger.shared.info("startServices: step7 startDeviceModules done")

        // 8. Start timeline relay (subscribes to sibling WS)
        await timelineRelay.setEventHandler { [weak self] event in
            let box = SendableDict(event)
            Task { @DaemonActor in
                self?.handleRelayedEvent(box.value)
            }
        }
        try checkStartupActive()
        await timelineRelay.start()
        try checkStartupActive()
        DaemonLogger.shared.info("startServices: step8 timelineRelay done")

        // 8b. Set up focus relay event callback — merge daemon metadata before broadcasting
        await focusRelay.setBroadcast { [weak self] (box: SendableDict) in
            Task { @DaemonActor in
                guard let self else { return }
                var event = box.value
                // Host probes are authoritative even when a focused session bridge
                // runs an older version. Its model catalog cannot replace residency.
                if ["state_update", "usage_update"].contains(event["type"] as? String ?? "") {
                    event["mlxModels"] = self.cachedMlxModels
                    event["mlxResidency"] = self.cachedMlxResidency
                    event["ollamaStatus"] = self.cachedOllamaStatus
                }
                if (event["type"] as? String) == "state_update" {
                    // Preserve daemon-level metadata that session bridges don't have
                    if event["modelCatalog"] == nil, !self.cachedModelCatalog.isEmpty {
                        event["modelCatalog"] = self.cachedModelCatalog
                    }
                    event["gatewayAvailable"] = self.cachedGatewayAvailable
                    event["gatewayConnected"] = self.cachedGatewayConnected
                    event["gatewayAuthStatus"] = self.cachedGatewayAuthStatus
                    if let requestId = self.cachedGatewayAuthRequestId { event["gatewayAuthRequestId"] = requestId }
                    if let message = self.cachedGatewayAuthMessage { event["gatewayAuthMessage"] = message }
                    if event["ollamaStatus"] == nil, let cached = self.cachedOllamaStatus {
                        event["ollamaStatus"] = cached
                    }
                    // Inject focused session's ID so clients can dedup the promoted
                    // session from the siblings list (prevents duplicate creatures).
                    let focusedId = await self.focusRelay.focusedSessionId
                    if let fid = focusedId {
                        event["sessionId"] = fid
                        event["focusedSessionId"] = self.userFocusedSessionId == fid ? fid : ""
                    }

                    event["mlxResidency"] = self.cachedMlxResidency
                    event["mlxModels"] = self.cachedMlxModels
                    // Always override mlxModels with daemon's filtered cache — sibling bridges may
                    // run older/unfiltered code that leaks nanoLLaVA into the list, causing flicker.
                    if !self.cachedMlxModels.isEmpty {
                        event["mlxModels"] = self.cachedMlxModels
                        event["mlxModelCatalog"] = self.cachedMlxModelCatalog
                    } else {
                        event["mlxModels"] = [] as [String]
                        event.removeValue(forKey: "mlxModelCatalog")
                    }
                }
                self.broadcastRaw(event)
            }
        }

        try checkStartupActive()

        // 8c. Sync daemon usage cache when relay receives usage_update (prevents oscillation)
        await focusRelay.setOnUsageRelayed { [weak self] (box: SendableDict) in
            Task { @DaemonActor in
                guard let self else { return }
                let usage = box.value
                self.updateRelayedCodexAuthStatus(from: usage)
                // Sync rate-limit values (already adjusted by bridge's adjustUsagePercent)
                if let current = self.cachedApiUsage,
                   usage["fiveHourPercent"] is NSNumber || usage["sevenDayPercent"] is NSNumber {
                    self.cachedApiUsage = Self.syncRelayedClaudeUsage(current, usage)
                    self.apiUsagePreAdjusted = true
                }
            }
        }

        DaemonLogger.shared.info("startServices: step8c focusRelay done")

        // 9. Start polling
        try checkStartupActive()
        restoreObservedSessions()
        startAllPolling()
        DaemonLogger.shared.info("startServices: step9 startAllPolling done")

        // 10. Initial delayed usage fetch
        initialUsageTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            await self?.fetchUsageRelayed()
        }

        DaemonLogger.shared.info("startServices: step10 initialUsageTask scheduled")
        deviceSecurity = DeviceSecurityManager(loopbackOnly: posture.loopbackOnly) { [weak self] in
            guard let self else { return (sessions: [], usage: [:], display: nil) }
            return (sessions: self.buildSessionsListEvent()["sessions"] ?? [], usage: self.buildUsageEvent() ?? [:],
                    display: self.serialEventSnapshot.currentDisplayStateEvent())
        }
        do { try await deviceSecurity?.start() }
        catch { DaemonLogger.shared.error("Scoped device TLS unavailable; existing fleet transport remains active") }
        try checkStartupActive()


        // 11. Claude Code hooks — HookInstaller now requires explicit user
        // consent (App Store guideline 2.5.2). This call is a no-op unless
        // the user opted in via Settings → "Enable Claude Code Hooks…".
        // On the main actor, like 11b: the installer writes @Published
        // AppPreferences fields, and a write from this actor drives the
        // App scene's MenuBarExtra update off the main thread, which AppKit
        // aborts on (NSStatusItem setVisible:, 9401 on a 9121→9120 reclaim).
        try await MainActor.run {
            try Task.checkCancellation()
            HookInstaller.installIfNeeded()
        }
        try checkStartupActive()
        if AppPreferences.shared.hookInstallConsent != .accepted {
            DaemonLogger.shared.info("startServices: step11 HookInstaller skipped (no consent)")
        } else {
            DaemonLogger.shared.info("startServices: step11 HookInstaller done")
        }

        // 11b. Codex observation — same consent model as the Claude
        // hook installer above. We call this on every daemon startup
        // so the OTel `endpoint` baked into ~/.codex/config.toml stays
        // in sync with whichever httpPort the daemon actually bound to
        // (the preferred port can be taken by another process and
        // `DaemonServer` falls back within 9120-9139). Without this,
        // a Codex turn started after a fallback-startup would push
        // OTel spans to a stale port and the dashboard would go dark.
        try await MainActor.run {
            try Task.checkCancellation()
            CodexConfigInstaller.installIfNeeded(daemonHttpPort: Int(port))
        }
        try checkStartupActive()
        if AppPreferences.shared.codexConfigConsent != .accepted {
            DaemonLogger.shared.info("startServices: step11b CodexConfigInstaller skipped (no consent)")
        } else {
            DaemonLogger.shared.info("startServices: step11b CodexConfigInstaller done")
        }

        // 12. Voice assistant
        // The @DaemonActor callback bodies are built HERE, in the daemon's own
        // isolation, before hopping to the main actor. Building them inside
        // `MainActor.run` makes each inner `Task { @DaemonActor in ... }`
        // capture the main-actor region's strong `self`, which Xcode 26.3's
        // region analysis rejects as a cross-actor send (26.6 accepts it —
        // the release CI pins 26.3).
        let voiceSendPrompt: @Sendable (String) -> Void = { [weak self] text in
            Task { @DaemonActor in
                guard let self else { return }
                // Route to gateway or session bridge
                if let gw = self.gatewayAdapter {
                    await gw.sendRPC(method: "chat.send", params: ["message": text])
                    // From IDLE only, as Node does: since #545 the table also
                    // accepts a prompt from DISCONNECTED, and a Gateway prompt
                    // sent while its link is down has no Stop coming to end it.
                    if self.stateMachine.state == .idle {
                        _ = self.stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
                    }
                    self.broadcastStateUpdate()
                } else {
                    self.forwardCommandToSession(AgentCommand.sendPrompt(text: text).dictionary)
                }
            }
        }
        let voiceStateChanged: @Sendable (DaemonVoiceAssistant.State, String?, String?) -> Void = { [weak self] state, text, responseText in
            Task { @DaemonActor in
                guard let self else { return }
                // Cache voice state for piggybacking on state_update
                self.cachedVoiceAssistantState = state.rawValue
                self.cachedVoiceAssistantText = text
                self.cachedVoiceAssistantResponseText = responseText
                self.broadcastRaw([
                    "type": "voice_assistant_state",
                    "state": state.rawValue,
                    "deviceId": "mac-builtin",
                    "text": text as Any,
                    "responseText": responseText as Any,
                ])
                // Also trigger state_update so all clients get voice state
                self.broadcastStateUpdate()
            }
        }
        let voiceWakeWord: @Sendable (String, TimeInterval) -> Void = { [weak self] deviceId, timestamp in
            Task { @DaemonActor in
                self?.broadcastRaw([
                    "type": "wake_word_detected",
                    "deviceId": deviceId,
                    "timestamp": timestamp,
                ])
            }
        }
        try await MainActor.run { [weak self] in
            try Task.checkCancellation()
            guard let self else { return }
            let voiceAssistant = DaemonVoiceAssistant()
            self.voiceAssistant = voiceAssistant
            voiceAssistant.sendPrompt = voiceSendPrompt
            voiceAssistant.onStateChanged = voiceStateChanged
            voiceAssistant.onWakeWordDetected = voiceWakeWord
            _ = voiceAssistant.start()
        }
        try checkStartupActive()
        DaemonLogger.shared.info("startServices: step12 voiceAssistant done")

        // 12.5. OpenCode observer — opt-in (Settings → Integrations, default
        // OFF ⇒ zero probes). Read-only SSE client to a user-run
        // `opencode serve`; updates merge into pushedSessionsById via the
        // same contract as the Codex OTel path.
        openCodeObserver.start(callbacks: OpenCodeObserver.Callbacks(
            onUpdate: { [weak self] update in
                self?.handleOpenCodeObserverUpdate(update)
            },
            onDisconnect: { [weak self] in
                self?.handleOpenCodeObserverDisconnect()
            },
            onKeepalive: { [weak self] in
                self?.touchOpenCodeSessions()
            }
        ))

        // 13. System sleep/wake handling — immediate cleanup on wake
        // Use Darwin notification (IOKit power assertion) — works without AppKit
        let observation = await MainActor.run { [weak self] in
            DaemonPowerObservation { [weak self] in
                Task { @DaemonActor [weak self] in self?.handleSystemWake() }
            }
        }
        guard !startupStopped else { await observation.stop(); return }
        powerObservation = observation

        // 14. Network change detection — WiFi/VPN/IP changes trigger Bonjour re-publish + module recovery
        lastKnownIP = AuthManager.getLanIP()
        let monitor = NWPathMonitor()
        self.networkMonitor = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @DaemonActor [weak self] in
                guard let self else { return }
                self.networkDebounceTask?.cancel()
                self.networkDebounceTask = Task {
                    try? await Task.sleep(for: .seconds(2))  // 2s debounce
                    guard !Task.isCancelled else { return }

                    if path.status == .satisfied {
                        let newIP = AuthManager.getLanIP()
                        let ipChanged = newIP != self.lastKnownIP
                        if ipChanged {
                            DaemonLogger.shared.info("Network changed — IP: \(self.lastKnownIP ?? "none") → \(newIP ?? "none")")
                            self.lastKnownIP = newIP
                            // Full wake: re-advertise Bonjour, reconnect modules, re-sync timelines
                            await self.wsServer.republishBonjour()
                            await self.moduleManager.wakeAll()
                            await self.timelineRelay.sync()
                            self.broadcastStateUpdate()
                        } else {
                            // IP unchanged — likely WiFi flicker during display sleep or
                            // transient route change. Skip module churn; just refresh timeline
                            // relay (lightweight, drops dead sibling subscriptions).
                            DaemonLogger.shared.debug("Network", "Path update (IP unchanged, skipping wake)")
                            await self.timelineRelay.sync()
                        }
                    } else {
                        DaemonLogger.shared.info("Network unsatisfied — waiting for recovery")
                    }
                }
            }
        }
        monitor.start(queue: DispatchQueue(label: "dev.agentdeck.networkmonitor"))

        DaemonLogger.shared.info("Daemon running on port \(port) — all modules wired")
    }

    // MARK: - Device Modules

    /// Re-broadcast the current display state on a slow cadence.
    ///
    /// The sleep/wake edge is the only other source, so a dropped or missed
    /// edge is unrecoverable without this: a panel that blanked on sleep and
    /// never saw the wake would stay dark until something else happened to
    /// change. Node carries the same heartbeat (daemon-server.ts) for exactly
    /// this reason. Cheap — a handful of bytes per client per interval, and
    /// every consumer already de-dupes on an unchanged signature.
    private var deviceReading = AquariumReading()
    private var deviceWeatherKey = ""
    private var nextDeviceWeather = Date.distantPast

    private func refreshDisplaySky() async {
        let config = weatherConfig()
        let key = config.map { "\($0.latitude),\($0.longitude),\($0.timeZone)" } ?? ""
        if key != deviceWeatherKey || Date() >= nextDeviceWeather {
            var reading = AquariumReading()
            if let config {
                reading.southern = config.latitude < 0
                if let report = await portableWeather.get(config) {
                    reading.source = "met-no"
                    reading.code = report["code"] as? Int
                    reading.issuedAt = (report["issuedAt"] as? NSNumber)?.doubleValue
                    reading.validUntil = (report["validUntil"] as? NSNumber)?.doubleValue
                }
            }
            guard !Task.isCancelled else { return }
            deviceReading = reading
            deviceWeatherKey = key
            nextDeviceWeather = Date().addingTimeInterval(Double(TerrariumRules.skyRefreshMs) / 1000)
        }
        let stamp = AquariumSky(date: Date(), reading: deviceReading).displayStamp
        serialEventSnapshot.setAtmosphere(stamp)
        await pixooModule?.setAtmosphere(stamp)
        await idotMatrixModule?.setAtmosphere(stamp)
        await timeboxModule?.setAtmosphere(stamp)
    }

    private func startDisplayStateResync() {
        displayStateResyncTask?.cancel()
        let snapshot = serialEventSnapshot
        displayStateResyncTask = Task { @DaemonActor [weak self] in
            while !Task.isCancelled {
                await self?.refreshDisplaySky()
                guard !Task.isCancelled else { return }
                self?.broadcastRaw(snapshot.currentDisplayStateEvent())
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    private func startDeviceModules() async throws {
        try checkStartupActive()
        let portInt = Int(port)

        // mDNS: Bonjour is attached to unified WebSocketServer listener — no separate module needed

        // Posture gate (Settings → Local server): a module the posture forbids
        // is never constructed, registered, or given observers — deny-by-default
        // via DaemonPosture.allowsModule, so a module added below and forgotten
        // in the posture rules fails safe as "off" in the restricted postures
        // (Node parity: `{ ...allModulesOff(), <permitted> }`).

        // ADB (reverse tunnel only; D200H is handled by the Ulanzi Studio plugin)
        let adb: AdbModule? = posture.allowsModule("adb") ? AdbModule(daemonPort: portInt) : nil
        if let adb {
            adb.commandHandler = { [weak self] cmd in
                Task { @DaemonActor in self?.handleCommand(cmd) }
            }
            self.adbModule = adb
            moduleManager.register(adb)
        }

        // Serial (ESP32)
        let serial: SerialModule? = posture.allowsModule("serial") ? SerialModule(daemonPort: portInt) : nil
        if let serial {
            self.serialModule = serial
            moduleManager.register(serial)

            // ESP32 state providers — initial state on connect + heartbeat
            let serialEventSnapshot = serialEventSnapshot
            serial.serial.setStateProviderFn { serialEventSnapshot.currentStateEvent() }
            serial.serial.setUsageProviderFn { serialEventSnapshot.currentUsageEvent() }
            serial.serial.setSessionsListProviderFn { serialEventSnapshot.currentSessionsEvent() }
            serial.serial.setDisplayStateProviderFn { serialEventSnapshot.currentDisplayStateEvent() }
            serial.serial.setInitialStateProviderFn { serialEventSnapshot.initialEvents() }

            // Wire external client count (ESP32 serial connections count as clients for polling guards)
            await wsServer.setExternalClientCountProvider { await serial.serial.connectionCount }
            try checkStartupActive()
        }

        // Pixoo
        let pixoo: PixooModule? = posture.allowsModule("pixoo") ? PixooModule() : nil
        if let pixoo {
            self.pixooModule = pixoo
            moduleManager.register(pixoo)
            await pixoo.setOnStateChanged { [weak self] in
                Task { @DaemonActor [weak self] in
                    self?.broadcastStateUpdate()
                }
            }
            try checkStartupActive()
            pixooSettingsObserver = NotificationCenter.default.addObserver(
                forName: .pixooSettingsChanged, object: nil, queue: .main
            ) { _ in
                Task { await pixoo.reloadFromSettingsExternal() }
            }
        }

        // iDotMatrix (Bluetooth LE — native CoreBluetooth, App Store legal)
        let idotmatrix: IDotMatrixModule? = posture.allowsModule("idotmatrix") ? IDotMatrixModule() : nil
        if let idotmatrix {
            self.idotMatrixModule = idotmatrix
            moduleManager.register(idotmatrix)
            await idotmatrix.setOnStateChanged { [weak self] in
                Task { @DaemonActor [weak self] in
                    self?.broadcastStateUpdate()
                }
            }
            try checkStartupActive()
            idotmatrixSettingsObserver = NotificationCenter.default.addObserver(
                forName: .idotmatrixSettingsChanged, object: nil, queue: .main
            ) { _ in
                Task { await idotmatrix.reloadFromSettingsExternal() }
            }
        }

        // Timebox Mini (BLE — native CoreBluetooth, App Store legal).
        let timebox: TimeboxModule? = posture.allowsModule("timebox") ? TimeboxModule() : nil
        if let timebox {
            self.timeboxModule = timebox
            moduleManager.register(timebox)
            await timebox.setOnStateChanged { [weak self] in
                Task { @DaemonActor [weak self] in
                    self?.broadcastStateUpdate()
                }
            }
            try checkStartupActive()
            timeboxSettingsObserver = NotificationCenter.default.addObserver(
                forName: .timeboxSettingsChanged, object: nil, queue: .main
            ) { _ in
                Task { await timebox.reloadFromSettingsExternal() }
            }
        }

        // Display-sleep dim setting changed: refresh cache and, if the display
        // is already asleep, re-broadcast the current state so devices re-dim
        // to the new level/mode without waiting for a wake/sleep cycle.
        displaySettingsObserver = NotificationCenter.default.addObserver(
            forName: .displaySettingsChanged, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @DaemonActor in
                guard let self else { return }
                self.loadDisplaySleepDimFromSettings()
                self.serialEventSnapshot.setDisplayDim(self.currentDimDict())
                if !self.cachedDisplayOn {
                    self.broadcastRaw([
                        "type": "display_state",
                        "displayOn": false,
                        "dim": self.currentDimDict(),
                        "hostHm": displayStateHostHm(),
                    ] as [String: Any])
                }
            }
        }

        // Seed the passive BLE projections before their first render. Existing
        // sessions establish a baseline, and restored results retain their real
        // timestamps. Do not wait for an unrelated state change to leave SYNC.
        if idotmatrix != nil || timebox != nil {
            let history = await timelineStore.getAll() // Store is bounded; projection filters result rows before capping.
            try checkStartupActive()
            let rosterSeed = SendableDict(buildSessionsListEvent())
            let historySeed = SendableDict([
                "type": "timeline_history",
                "entries": history.map { Self.daemonTimelineEntryDict($0) },
            ])
            if let idotmatrix {
                await idotmatrix.handleEvent(rosterSeed.value)
                try checkStartupActive()
                await idotmatrix.handleEvent(historySeed.value)
                try checkStartupActive()
            }
            if let timebox {
                await timebox.handleEvent(rosterSeed.value)
                try checkStartupActive()
                await timebox.handleEvent(historySeed.value)
                try checkStartupActive()
            }
        }

        // Start all
        await moduleManager.startAll { !self.startupStopped }
        try checkStartupActive()
        DaemonLogger.shared.info("startDeviceModules: moduleManager.startAll done")

        // Seed initial state so serial heartbeat has data from the start
        // (without this, lastStateEvent is nil until first WS client or hook event)
        lastStateEvent = buildFullStateEvent(agentType: hubFrameAgentType())
        DaemonLogger.shared.info("startDeviceModules: seed state done")

        // Wire serial broadcast hook
        let serialRef = serial
        let pixooRef = pixoo
        let idotmatrixRef = idotmatrix
        let timeboxRef = timebox
        // The on-connect display_state seed lives in handleClientConnect's burst,
        // NOT here. setConnectHandler assigns a single stored property, so calling
        // it again silently replaced setupWSHandlers' handler — which is the one
        // that sends `connection: connected` and the whole initial state burst.
        // Clients then connected, received only display_state, and never saw the
        // connection event, so the dashboard sat on "Searching for AgentDeck…"
        // while its socket was in fact open.
        startDisplayStateResync()

        await wsServer.onBroadcast { [weak self] data in
            guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }

            // Mirror creature agent state in local state machine for metadata persistence
            if let type = json["type"] as? String, type == "state_update" {
                let jsonBox = SendableDict(json)
                Task { @DaemonActor in
                    guard let self else { return }
                    let json = jsonBox.value
                    if let model = json["model"] as? String ?? json["modelName"] as? String {
                        self.stateMachine.modelName = model
                    }
                    if let project = json["projectName"] as? String {
                        self.stateMachine.projectName = project
                    }
                    if let effort = json["effortLevel"] as? String {
                        self.stateMachine.effortLevel = effort
                    }
                }
            }

            adb?.handleBroadcast(json)
            serialRef?.wireBroadcast(json)
            // PixooModule is an actor — hop onto its executor via a Task.
            // Box `json` through SendableDict so the Task closure doesn't
            // capture a non-Sendable `[String: Any]`. Broadcast ordering
            // matches Task launch order because the actor serializes
            // incoming calls.
            if let pixooRef {
                let pixooEventBox = SendableDict(json)
                Task { await pixooRef.handleEvent(pixooEventBox.value) }
            }
            // iDotMatrix module is also an actor — same SendableDict boxing.
            if let idotmatrixRef {
                let idmEventBox = SendableDict(json)
                Task { await idotmatrixRef.handleEvent(idmEventBox.value) }
            }
            // Timebox (BLE) module is also an actor — same SendableDict boxing.
            if let timeboxRef {
                let timeboxEventBox = SendableDict(json)
                Task { await timeboxRef.handleEvent(timeboxEventBox.value) }
            }
        }
        try checkStartupActive()
        DaemonLogger.shared.info("startDeviceModules: wsServer.onBroadcast done")

        // Everything below wires the ESP32 serial channel; in a posture with
        // no serial module there is nothing left to do.
        guard let serial else { return }

        // Wire the ESP32 serial message handler. ONE handler: `setOnMessage`
        // replaces rather than adds, so everything the serial channel drives
        // shares it. It used to live inside the `autoProvision` branch below,
        // which also silently took the device→daemon command channel and the
        // credential re-arm with it whenever this machine had no WiFi config.
        let lanIp = AuthManager.getLanIP() ?? "127.0.0.1"
        // The WiFi config is read on each device_info rather than once here, so
        // credentials saved after startup (POST /esp32/wifi from the Wi-Fi
        // sheet, or a Node daemon writing a shared file while this one stood
        // down) apply without a restart.
        let daemonPort = Int(port)
        await serial.serial.setOnMessage { [weak self] portPath, msg in
            guard let self else { return }
            guard let type = msg["type"] as? String else { return }
            // A request with a reply: answer the board that asked, on its own
            // line, shaped like every other serial frame. As a forwarded
            // command it reached `handleCommand`, which has no case for it, so
            // a board on USB (the knob's History view) never got its rows.
            // Node parity: setSerialTimelineQueryHandler.
            if type == "query_session_timeline" {
                guard let rawSid = msg["sessionId"] as? String, !rawSid.isEmpty else { return }
                let since = msg["since"] as? Double
                Task { @DaemonActor [weak self] in
                    guard let self else { return }
                    let reply = SendableDict(await self.sessionTimelineReply(rawSid, since: since, board: true))
                    await self.serialModule?.serial.sendEvent(reply.value, toPort: portPath)
                }
                return
            }
            // Device→daemon command channel over serial. A board whose WiFi is
            // parked (serial-primary) still steers; without this its taps were
            // dropped by the device_info-only parser.
            // Node parity: setSerialCommandSink in bridge/src/esp32-serial.ts.
            if Self.serialForwardableCommands.contains(type) {
                let box = SendableDict(msg)
                Task { @DaemonActor [weak self] in
                    self?.handleCommand(box.value)
                }
                return
            }
            if type == "auth_provision_ack" {
                Task { await self.serialModule?.serial.noteAuthProvisionAck(port: portPath) }
                return
            }
            if type == "wifi_provision_ack" {
                // ESP32Serial keeps the ack for GET /esp32/wifi; this is the log line.
                DaemonLogger.shared.info("ESP32 \(ESP32Serial.WifiProvisionAck(message: msg, at: 0).logLine) (\(portPath))")
                return
            }
            guard type == "device_info" else { return }
            let wifiConfig = WifiConfigManager.current()
            let autoProvision = wifiConfig?.autoProvision == true

            // Keep every serial-attached board armed with the token this daemon
            // serves — regardless of the auto-provision setting, and regardless
            // of whether the board's radio is up. A board that is online but
            // holding a credential we no longer accept is closed 4001 on every
            // dial, and serial is the only channel left to fix it over.
            Task {
                let armed = await self.serialModule?.serial.sendAuthProvisionToAll(
                    token: AuthManager.shared.token, bridgeIP: lanIp, bridgePort: daemonPort) ?? []
                if !armed.isEmpty {
                    DaemonLogger.shared.info("Pairing token armed on \(armed.count) ESP32 connection(s); trigger port \(portPath)")
                }
                // Firmware that predates `auth_provision` drops it silently, and
                // silence is the only signal we get. Give it a moment, then fall
                // back to the one message it does understand. It costs a WiFi
                // re-associate, hence: once per connection per token, only after the
                // silence, and only with auto-provisioning on (it carries the
                // user's WiFi credentials).
                guard !armed.isEmpty, autoProvision, let config = wifiConfig else { return }
                try? await Task.sleep(for: .milliseconds(Self.legacyRearmGraceMilliseconds))
                // The credentials as they are now, not as they were before the grace.
                let rearmConfig = WifiConfigManager.current() ?? config
                let legacy = SendableDict(ESP32Serial.wifiProvisionMessage(
                    ssid: rearmConfig.ssid, password: rearmConfig.password,
                    bridgeIP: lanIp, bridgePort: daemonPort, authToken: AuthManager.shared.token))
                for armedPort in armed {
                    let sent = await self.serialModule?.serial
                        .sendLegacyProvisionIfUnacked(port: armedPort, legacy.value) ?? false
                    if sent {
                        DaemonLogger.shared.info("\(armedPort): firmware predates auth_provision — re-armed over the legacy WiFi provision path")
                    }
                }
            }

            if autoProvision, let config = wifiConfig, msg["wifiConnected"] as? Bool != true {
                Task {
                    // Built per send, from the token served now: each board is
                    // compared against the credential id this message carries.
                    let provision = SendableDict(ESP32Serial.wifiProvisionMessage(
                        ssid: config.ssid, password: config.password,
                        bridgeIP: lanIp, bridgePort: daemonPort, authToken: AuthManager.shared.token))
                    let sent = await self.serialModule?.serial.sendWifiProvisionToAll(provision.value) ?? 0
                    if sent > 0 {
                        DaemonLogger.shared.info("WiFi provision sent to \(sent) ESP32 connection(s); trigger port \(portPath)")
                    }
                }
            }
        }
        try checkStartupActive()
    }

    // MARK: - HTTP Routes

    /// Pure decision core of the LAN access policy (issue #145) — nil allows
    /// the request through to route dispatch; a response short-circuits.
    /// Unauthenticated LAN peers get exactly one route: a minimal GET /health
    /// with no pairingToken, no module inventory, no session state.
    /// Static + input-only so XCTest can cover the deny matrix without a
    /// listener (HttpAccessPolicyTests).
    /// - Parameter pairingWindowOpen: whether the operator is holding a pairing
    ///   window open right now. `false` must be indistinguishable from "no such
    ///   route" — a closed daemon answering `/pair` differently from `/nonsense`
    ///   would tell a LAN peer that somebody is pairing, which is precisely the
    ///   moment worth attacking.
    nonisolated static func httpAccessResponse(
        method: String, path: String, isLocal: Bool, tokenValid: Bool, daemonPort: UInt16,
        pairingWindowOpen: Bool = false
    ) -> HTTPServer.HTTPResponse? {
        if isLocal || tokenValid { return nil }
        if method == "GET", path == "/health" {
            return .json([
                "status": "ok", "mode": "daemon", "port": Int(daemonPort),
                "authRequired": true, "isSwift": true, "daemonRelay": true,
            ])
        }
        // The one path by which an unauthenticated LAN peer can obtain the
        // pairing token, and only while a window is open. `nil` hands it to the
        // registered POST /pair route below.
        if method == "POST", path == "/pair", pairingWindowOpen { return nil }
        return .json(["error": "Unauthorized — pairing token required for LAN access"], status: 401)
    }

    /// The access policy as the server installs it, short of the pairing
    /// window's async read: who counts as same-machine, who carries a
    /// credential, then `httpAccessResponse`. Kept here rather than in the
    /// closure so a test of it is a test of the wiring
    /// (`DaemonAccessPolicyWiringTests`).
    private func handleDeviceSecurity(_ request: HTTPServer.HTTPRequest) async -> HTTPServer.HTTPResponse {
        guard let deviceSecurity else { return .json(["error": "daemon_initializing"], status: 503) }
        let trusted = request.peerOwnedByUser && LocalTrust.verdict(for: request, port: Int(port)) == .trusted
        return await deviceSecurity.handle(request, trustedLocalOwner: trusted)
    }
    private func deviceSecurityStatus() -> SendableDict {
        SendableDict(deviceSecurity?.status ?? ["version": 1, "state": "initializing"])
    }

    nonisolated static func accessPolicyResponse(
        for request: HTTPServer.HTTPRequest, daemonPort: UInt16, pairingWindowOpen: Bool
    ) -> HTTPServer.HTTPResponse? {
        if DeviceCredentialRules.reserved(request.queryParams["token"] ?? "") ||
            DeviceCredentialRules.reserved((request.headers["authorization"] ?? "").replacingOccurrences(of: "Bearer ", with: "", options: .anchored)) {
            return .json(["error": "Use the secure device endpoint"], status: 401)
        }
        let sameMachine = AuthManager.shared.isLocalConnection(request.remoteIP)
        // A web page in a browser here connects from this machine too; its
        // Host and Origin tell it from a local program (LocalTrust). A page
        // is answered as a network peer would be.
        let localTrust = sameMachine
            ? LocalTrust.verdict(for: request, port: Int(daemonPort)) : nil
        let isLocal = request.peerOwnedByUser && localTrust == .trusted
        var tokenValid = false
        if let t = request.queryParams["token"], AuthManager.shared.validateToken(t) { tokenValid = true }
        if !tokenValid, let auth = request.headers["authorization"], auth.hasPrefix("Bearer "),
           AuthManager.shared.validateToken(String(auth.dropFirst("Bearer ".count))) { tokenValid = true }
        // An operator-approved peer is authenticated; it simply carries its
        // credential as an address rather than a token (PairingKnockStore).
        // Folded in here rather than as a third parameter so
        // httpAccessResponse stays the pure truth table its test drives —
        // "authenticated" is one input, however the peer earned it. An
        // approval names a device on the network: none was ever granted to
        // a web page on this machine.
        let otelAuthorized = request.headers[CodexOtelAuthorization.header] != nil && CodexOtelAuthorization.permits(
            request, localTrust: localTrust == .trusted, pairingToken: AuthManager.shared.token
        )
        let authenticated = otelAuthorized || tokenValid || (!sameMachine && PairingKnockStore.shared.isApproved(
            ip: request.remoteIP,
            deviceId: request.headers[PairingCodeRules.DEVICE_ID_HEADER], credentialGeneration: AuthManager.shared.credentialGeneration))
        if let localTrust, localTrust != .trusted, !authenticated {
            LocalTrust.logRefusal(surface: "HTTP", verdict: localTrust, headers: request.headers)
        }
        if let denied = httpAccessResponse(
            method: request.method, path: request.path,
            isLocal: isLocal, tokenValid: authenticated, daemonPort: daemonPort,
            pairingWindowOpen: pairingWindowOpen) {
            return denied
        }
        let localOwnerRoute = request.path.hasPrefix("/pair/")
            || (request.method == "POST" && ["/shutdown", "/stand-down", "/stand-down/commit"].contains(request.path))
        if localOwnerRoute && (!request.peerOwnedByUser || localTrust != .trusted) {
            return .json(["error": "local_operator_required"], status: 403)
        }
        return nil
    }

    /// A request body as a JSON object, or empty when there is nothing usable.
    ///
    /// Empty rather than nil on purpose for the pairing routes: an unparseable
    /// body is a malformed submission, not a guess, and must not spend one of the
    /// operator's five attempts. `jsonObject` throws (it does not raise), so
    /// `try?` is the correct tool here — unlike `data(withJSONObject:)`, which
    /// raises an ObjC exception `try?` cannot catch.
    nonisolated static func jsonBody(_ body: Data?) -> [String: Any] {
        guard let body, !body.isEmpty else { return [:] }
        return ((try? JSONSerialization.jsonObject(with: body)) as? [String: Any]) ?? [:]
    }

    /// `GET` / `POST /esp32/wifi` as the routes answer them; the token check
    /// and the daemon's dependencies are injected so XCTest drives this very
    /// handler (ESP32WifiSetupTests). nil deps = the server is going away.
    nonisolated static func esp32WifiRouteResponse(
        _ request: HTTPServer.HTTPRequest,
        validateToken: (String) -> Bool,
        deps: () async -> ESP32WifiSetup.Deps?
    ) async -> HTTPServer.HTTPResponse {
        guard ESP32WifiSetup.authorized(
            remoteAddress: request.remoteIP, authorization: request.headers["authorization"],
            validateToken: validateToken) else {
            return wifiSetupResponse(ESP32WifiSetup.refusal())
        }
        let isPost = request.method == "POST"
        let body: Any? = isPost ? ESP32WifiSetup.parseBody(request.body) : nil
        if isPost, body == nil {
            return wifiSetupResponse(ESP32WifiSetup.Response(status: 400, body: ["ok": false, "error": "invalid-body"]))
        }
        guard let deps = await deps() else {
            return .json(["ok": false, "error": "daemon unavailable"], status: 503)
        }
        guard isPost else { return wifiSetupResponse(await ESP32WifiSetup.status(deps)) }
        let result = await ESP32WifiSetup.apply(body: body, deps: deps)
        if result.status == 200, let boards = result.body["boards"] as? [[String: Any]] {
            let sent = boards.filter { $0["sent"] as? Bool == true }.count
            DaemonLogger.shared.info("ESP32 WiFi credentials updated; provision sent to \(sent) of \(boards.count) serial board(s)")
        }
        return wifiSetupResponse(result)
    }

    nonisolated static func wifiSetupResponse(_ result: ESP32WifiSetup.Response) -> HTTPServer.HTTPResponse {
        let json = HTTPServer.HTTPResponse.json(result.body, status: result.status)
        var headers = json.headers
        headers["Cache-Control"] = "no-store"
        return HTTPServer.HTTPResponse(status: json.status, headers: headers, body: json.body)
    }

    /// What `/esp32/wifi` reads and drives, resolved per request: the token can
    /// change under a running daemon (Node: `esp32WifiSetupDeps`).
    func esp32WifiSetupDeps(port: UInt16) -> ESP32WifiSetup.Deps {
        let serial = serialModule?.serial
        return ESP32WifiSetup.Deps(
            loadConfig: { WifiConfigManager.current() },
            saveConfig: { try WifiConfigManager.save($0) },
            serialRunning: { serial != nil },
            boards: { await serial?.wifiSetupBoards(expectedCredId: $0) ?? [] },
            provision: { msg, manual in await serial?.provisionBoards(msg.value, manual: manual) ?? [] },
            authToken: { AuthManager.shared.token },
            bridgeIP: { AuthManager.getLanIP() ?? "127.0.0.1" },
            bridgePort: Int(port))
    }

    private func weatherConfig() -> SwiftWeatherConfig? {
        guard let data = try? Data(contentsOf: AgentDeckPaths.settingsJson),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let weather = root["weather"] as? [String: Any],
              let lat = (weather["lat"] as? NSNumber)?.doubleValue,
              let lon = (weather["lon"] as? NSNumber)?.doubleValue,
              (-90...90).contains(lat), (-180...180).contains(lon) else { return nil }
        let zone = (weather["timeZone"] as? String).flatMap(TimeZone.init(identifier:))?.identifier
            ?? TimeZone.current.identifier
        return SwiftWeatherConfig(latitude: lat, longitude: lon,
                                  place: weather["place"] as? String, timeZone: zone)
    }

    private let calendarContext = CalendarProvider.shared
    private let calendarOwner = UUID()
    private var glanceFontData: Data?

    private func glanceFrameResponse(identity: SurfaceRuntimeIdentity?, query: [String: String], now: Date = Date()) async -> HTTPServer.HTTPResponse {
        guard !startupStopped else { return .json(["error": "daemon stopping"], status: 503) }
        let weather: [String: Any]?
        if let config = weatherConfig() { weather = await portableWeather.get(config, now: now) }
        else { weather = nil }
        guard !startupStopped else { return .json(["error": "daemon stopping"], status: 503) }
        let schedule = await calendarContext.snapshot(nowMs: now.timeIntervalSince1970 * 1000, owner: calendarOwner)
        guard !startupStopped else { return .json(["error": "daemon stopping"], status: 503) }
        let glance = GlanceSnapshot.build(
            sessions: buildSessionsListEvent()["sessions"] as? [[String: Any]] ?? [],
            usage: buildUsageEvent(), weather: weather, events: calendarContext.events(schedule)?.map(\.wire))
        do {
            if glanceFontData == nil { glanceFontData = try GlanceFrame.fontData() }
            let geometry = GlanceFrame.geometry(board: identity?.board ?? query["board"] ?? "xteink_x3",
                width: query["w"], height: query["h"])
            let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = .current; f.dateFormat = "HH:mm"
            let frame = try GlanceFrame.render(glance: glance, serverHm: f.string(from: now), geometry: geometry, fonts: glanceFontData!)
            guard calendarContext.accepts(schedule) else { return .json(["error": "calendar configuration changed"], status: 503) }
            var headers = ["X-Frame-Width": String(frame.width), "X-Frame-Height": String(frame.height),
                           "X-Frame-Sig": frame.sig, "Cache-Control": "no-store"]
            if query["sig"] == frame.sig { return .init(status: 304, headers: headers, body: Data()) }
            let png = query["format"] == "png"
            headers["Content-Type"] = png ? "image/png" : "application/octet-stream"
            return .init(status: 200, headers: headers, body: try png ? frame.png() : frame.packed)
        } catch {
            return .json(["error": "Glance frame rendering failed"], status: 500)
        }
    }

    // The native WeatherKit result stays in the Mac HUD. This route shares
    // the portable MET cache without registering a dashboard as a reader.
    private func aquariumWeatherResponse() async -> HTTPServer.HTTPResponse {
        var body: [String: Any] = [:]
        if let config = weatherConfig() {
            body["southern"] = config.latitude < 0
            if let snapshot = await portableWeather.get(config),
               let code = snapshot["code"], let issued = snapshot["issuedAt"], let valid = snapshot["validUntil"] {
                body["source"] = "met-no"
                body["code"] = code
                body["issuedAt"] = issued
                body["validUntil"] = valid
            }
        }
        return .init(status: 200, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"],
                     body: try? JSONSerialization.data(withJSONObject: body))
    }

    private func portableWeatherFeedResponse(
        identity: SurfaceRuntimeIdentity?, echoSig: String?, now: Date = Date()
    ) async -> HTTPServer.HTTPResponse {
        guard !startupStopped, !handoverPreparing else { return .json(["error": "daemon stopping"], status: 503) }
        do { try ensureCheckpoint() }
        catch { return .json(["error": "checkpoint persistence unavailable"], status: 503) }
        let config = weatherConfig()
        let snapshot: [String: Any]?
        if let config { snapshot = await portableWeather.get(config, now: now) }
        else { snapshot = nil }
        guard !startupStopped else { return .json(["error": "daemon stopping"], status: 503) }
        var glance: [String: Any] = [:]
        if var snapshot {
            if identity != nil {
                if identity?.capabilities.contains("weather.snapshot.read") != true {
                    snapshot.removeValue(forKey: "days")
                } else if let days = snapshot["days"] as? [[String: Any]], days.count >= 2 {
                    snapshot["days"] = days.prefix(5).map { day in
                        var projected: [String: Any] = [:]
                        for key in ["date", "code", "minC", "maxC", "rainProbability"] {
                            if let value = day[key] { projected[key] = value }
                        }
                        return projected
                    }
                    snapshot.removeValue(forKey: "tomorrow")
                }
                if identity?.capabilities.contains("weather.cues.display") != true {
                    snapshot.removeValue(forKey: "cues")
                } else if identity?.capabilities.contains("weather.cues.notify") != true,
                          var cues = snapshot["cues"] as? [[String: Any]] {
                    cues = cues.map { cue in
                        var projected = cue; projected.removeValue(forKey: "notifyAt"); return projected
                    }
                    snapshot["cues"] = cues
                }
                // Provider metadata is useful on rich dashboards but the
                // portable reader negotiated bounded weather values, not a
                // provider-detail page.
                snapshot.removeValue(forKey: "source")
            }
            glance["weather"] = snapshot
        }

        let schedule = await calendarContext.snapshot(nowMs: now.timeIntervalSince1970 * 1000, owner: calendarOwner)
        guard !startupStopped else { return .json(["error": "daemon stopping"], status: 503) }
        if let events = calendarContext.events(schedule), !events.isEmpty { glance["events"] = events.map(\.wire) }
        let sessions = buildSessionsListEvent()["sessions"] as? [[String: Any]] ?? []
        var cards: [[String: Any]] = []
        if identity != nil, !sessions.isEmpty {
            let attention = sessions.filter {
                (($0["state"] as? String)?.hasPrefix("awaiting") == true) || $0["requestId"] != nil
            }.count
            let context = sessions.prefix(4).map { session -> String in
                let project = session["projectName"] as? String ?? session["agentType"] as? String ?? "session"
                let state = session["state"] as? String ?? "idle"
                let activity = session["currentTool"] as? String ?? state
                return Self.trimSurfaceUTF8("\(project) — \(activity)", maxBytes: 96)
            }
            cards.append([
                "cardId": "module:thread:open", "actionClass": "info",
                "module": [
                    "module": "thread", "title": "THREAD",
                    "question": attention > 0
                        ? "\(attention) of \(sessions.count) threads need you"
                        : "\(sessions.count) thread\(sessions.count == 1 ? "" : "s") open",
                    "context": context,
                ] as [String: Any],
            ])
        }

        #if AGENTDECK_DOT_PREVIEW
        cards.append(contentsOf: DotHost.shared.resultCards(now: Int(now.timeIntervalSince1970 * 1000)))
        #endif
        let settings = (try? Data(contentsOf: AgentDeckPaths.settingsJson))
            .flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] } ?? [:]
        pocketAutonomy.configure(settings["pocketAutonomy"] as? [String: Any] ?? [:])
        cards.append(contentsOf: pocketAutonomy.cards(
            sessions: sessions, glance: glance, now: now.timeIntervalSince1970 * 1000))
        let signed: [String: Any] = ["cards": cards, "glance": glance]
        let signedData = (try? JSONSerialization.data(withJSONObject: signed, options: [.sortedKeys])) ?? Data()
        let sig = SHA256.hash(data: signedData).prefix(8).map { String(format: "%02x", $0) }.joined()
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .current; formatter.dateFormat = "HH:mm"
        var feed: [String: Any] = [
            "type": "card_feed", "rev": 1, "serverTime": Int(now.timeIntervalSince1970 * 1000),
            "serverHm": formatter.string(from: now), "nextPullSec": 1800, "deckSig": sig, "cards": cards,
        ]
        let conditional = identity == nil || identity?.capabilities.contains("feed.conditional") == true
        if conditional, echoSig == sig {
            feed["unchanged"] = true
            feed["cards"] = []
        } else if !glance.isEmpty, identity == nil || identity?.capabilities.contains("glance.read") == true {
            feed["glance"] = glance
        }
        if let identity, identity.capabilities.contains("ota.feed") {
            let otaIdentity = SwiftSurfaceFirmwareStore.Identity(
                productId: identity.productId, board: identity.board, updateChannel: identity.updateChannel)
            if let advert = await surfaceFirmware.advert(
                identity: otaIdentity, board: identity.board, clientVersion: identity.clientVersion
            ) {
                feed["fw"] = [
                    "productId": otaIdentity.productId, "board": otaIdentity.board,
                    "updateChannel": otaIdentity.updateChannel, "size": advert.size, "md5": advert.md5,
                ] as [String: Any]
                // OTA-first bootstrap: the durable reader deck can wait; the
                // resumable image must be discovered before a large content body.
                feed["cards"] = []
                feed["unchanged"] = true
                feed.removeValue(forKey: "glance")
            }
        }
        if feed["fw"] == nil, let identity,
           identity.productId == "io.pocketdaily.reader",
           identity.capabilities.contains("learning.pack.update"),
           let pack = surfaceLearningPack {
            feed["learningPack"] = [
                "id": pack.advert.id, "version": pack.advert.version,
                "format": pack.advert.format, "size": pack.advert.size,
                "md5": pack.advert.md5, "licenseSpdx": pack.advert.licenseSpdx,
            ] as [String: Any]
        }
        if feed["fw"] == nil, let identity,
           identity.productId == "io.pocketdaily.reader",
           identity.capabilities.contains("font.pack.update"),
           let pack = surfaceFontPack {
            feed["fontPack"] = [
                "id": pack.advert.id, "version": pack.advert.version,
                "format": pack.advert.format, "size": pack.advert.size,
                "md5": pack.advert.md5, "licenseSpdx": pack.advert.licenseSpdx,
            ] as [String: Any]
        }
        guard !startupStopped, !handoverPreparing, calendarContext.accepts(schedule) else { return .json(["error": "daemon or calendar configuration changed"], status: 503) }
        // Conditional pulls and OTA-first envelopes do not expose any new card.
        // Count only cards in a full response, just as the Node producer does.
        if feed["unchanged"] as? Bool != true {
            pocketAutonomy.observeDelivery(feed["cards"] as? [[String: Any]] ?? [],
                now: now.timeIntervalSince1970 * 1000, board: identity?.board)
        }
        do { _ = try checkpointPayload() }
        catch { return .json(["error": "checkpoint persistence unavailable"], status: 503) }
        return .json(feed)
    }

    nonisolated static func trimSurfaceUTF8(_ value: String, maxBytes: Int) -> String {
        guard value.utf8.count > maxBytes else { return value }
        var out = ""
        var used = 0
        for character in value {
            let bytes = String(character).utf8.count
            if used + bytes > maxBytes - 1 { break }
            out.append(character); used += bytes
        }
        return out.trimmingCharacters(in: .whitespaces) + "."
    }

    private func acceptsSurfaceAction(_ action: String, session: DaemonSessionEntry) -> Bool {
        let ask = pendingAskBySession[session.id]
        let options = (ask?.gateRequestId != nil && ask?.activeGroup != nil)
            || canAnswerOpenCodeQuestion(sessionId: session.id)
        if session.controlMode == "observed", session.agentType == "opencode", !isOpenCodePolling(session.id) {
            return false
        }
        return promptDelivery(for: session.id).acceptsOutbox(action, session: session, liveOptions: options)
    }

    private func applySurfaceOutboxDecision(_ decision: [String: Any]) -> [String: Any] {
        let cardId = decision["cardId"] as? String ?? ""
        let action = decision["action"] as? String ?? ""
        let supported: Set<String> = [
            "permission_decision", "select_option", "respond", "send_prompt", "dismiss", "card_choice",
        ]
        func result(_ status: String, _ reason: String? = nil) -> [String: Any] {
            var value: [String: Any] = ["cardId": cardId, "status": status]
            if let reason { value["reason"] = reason }
            return value
        }
        guard !cardId.isEmpty, supported.contains(action) else {
            return result("rejected", "malformed decision")
        }

        // ageSec changes on every retry, so it is deliberately excluded from
        // the daemon-lifetime idempotency key.
        guard let key = DaemonCheckpointStore.receiptKey(decision) else { return result("rejected", "malformed decision") }
        if var prior = surfaceOutboxLedger[key] { prior["cardId"] = cardId; return prior }

        let outcome: [String: Any]
        if action == "dismiss" {
            outcome = result("applied")
        } else if action == "card_choice" {
            if cardId.hasPrefix("module:thread:") {
                outcome = result("rejected", "module 'thread' takes no choices")
            } else if cardId.hasPrefix("module:") {
                let answer = pocketAutonomy.apply(decision, now: Date().timeIntervalSince1970 * 1000)
                outcome = result(answer["status"] as? String ?? "error", answer["reason"] as? String)
            } else {
                outcome = result("rejected", "not a module card id")
            }
        } else if action == "permission_decision" {
            guard let requestId = decision["requestId"] as? String, !requestId.isEmpty,
                  let value = decision["decision"] as? String, value == "allow" || value == "deny" else {
                return rememberSurfaceOutbox(key: key, result: result("rejected", "requestId and decision required"))
            }
            guard let target = cachedSessions.first(where: { $0.requestId == requestId }) else {
                return rememberSurfaceOutbox(key: key, result: result("expired", "permission gate no longer pending"))
            }
            guard acceptsSurfaceAction(action, session: target) else {
                return rememberSurfaceOutbox(key: key, result: result("rejected", "session does not support this action"))
            }
            handleCommand(["type": "permission_decision", "requestId": requestId, "decision": value])
            outcome = result("applied")
        } else {
            let sessionId = (decision["sessionId"] as? String)
                ?? (cardId.hasPrefix("session:") ? String(cardId.dropFirst("session:".count)) : nil)
            guard let sessionId, let session = cachedSessions.first(where: { $0.id == sessionId }) else {
                return rememberSurfaceOutbox(key: key, result: result("unknown_card", "session not in current roster"))
            }
            // A receipt is terminal for the offline reader. Do not acknowledge
            // a command that has no route, even if the session is still visible.
            if !acceptsSurfaceAction(action, session: session) {
                return rememberSurfaceOutbox(key: key, result: result("rejected", "session does not support this action"))
            }
            if action == "select_option" || action == "respond" {
                guard session.state?.hasPrefix("awaiting") == true || session.requestId != nil else {
                    return rememberSurfaceOutbox(key: key, result: result("expired", "session is no longer awaiting"))
                }
                if let echo = decision["question"] as? String, !echo.isEmpty,
                   let current = session.question, echo != current {
                    return rememberSurfaceOutbox(key: key, result: result("expired", "prompt changed since the decision was recorded"))
                }
                if action == "select_option" {
                    guard let value = decision["index"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
                          value.doubleValue.isFinite, value.doubleValue >= 0,
                          let index = Int(exactly: value.doubleValue) else {
                        return rememberSurfaceOutbox(key: key, result: result("rejected", "index required"))
                    }
                    handleCommand(["type": "select_option", "index": index, "sessionId": sessionId,
                                   "question": decision["question"] as Any])
                } else {
                    guard let value = decision["value"] as? String, !value.isEmpty else {
                        return rememberSurfaceOutbox(key: key, result: result("rejected", "value required"))
                    }
                    handleCommand(["type": "session_command", "sessionId": sessionId,
                                   "command": ["type": "respond", "value": value,
                                               "question": decision["question"] as Any]])
                }
                outcome = result("applied")
            } else {
                guard let text = decision["text"] as? String, !text.isEmpty else {
                    return rememberSurfaceOutbox(key: key, result: result("rejected", "text required"))
                }
                handleCommand(["type": "session_command", "sessionId": sessionId,
                               "command": ["type": "send_prompt", "text": text]])
                outcome = result("applied")
            }
        }
        return rememberSurfaceOutbox(key: key, result: outcome)
    }

    private func rememberSurfaceOutbox(key: String, result: [String: Any]) -> [String: Any] {
        if surfaceOutboxLedger[key] == nil { surfaceOutboxOrder.append(key) }
        surfaceOutboxLedger[key] = result
        while surfaceOutboxOrder.count > DaemonParityRules.receiptLimit {
            surfaceOutboxLedger.removeValue(forKey: surfaceOutboxOrder.removeFirst())
        }
        return result
    }

    private func recordSurfaceFeedPull(
        remoteIP: String, identity: SurfaceRuntimeIdentity?, query: [String: String],
        response: HTTPServer.HTTPResponse
    ) {
        let key = identity?.clientId ?? remoteIP
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        var state = surfaceFeedClients[key] ?? SurfaceFeedClientState(client: remoteIP)
        state.client = remoteIP
        state.board = identity?.board ?? query["board"] ?? state.board
        state.productId = identity?.productId ?? state.productId
        state.clientId = identity?.clientId ?? state.clientId
        state.clientVersion = identity?.clientVersion ?? state.clientVersion
        state.profile = identity?.profile ?? state.profile
        state.pulls += 1
        if state.firstPullAt == 0 { state.firstPullAt = now }
        state.lastPullAt = now
        if let batt = Int(query["batt"] ?? ""), (0...100).contains(batt) { state.lastBattPct = batt }
        if let mv = Int(query["mv"] ?? ""), (1..<10_000).contains(mv) { state.lastBattMv = mv }
        if let rssi = Int(query["rssi"] ?? ""), (-120 ..< 0).contains(rssi) { state.lastRssiDbm = rssi }
        let payload = response.body.flatMap {
            (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any]
        }
        state.lastNextPullSec = (payload?["nextPullSec"] as? NSNumber)?.intValue ?? 1800
        let unchanged = payload?["unchanged"] as? Bool == true
        if unchanged { state.unchangedCount += 1 }
        surfaceFeedClients[key] = state

        var event: [String: Any] = [
            "client": remoteIP, "at": now, "cards": (payload?["cards"] as? [Any])?.count ?? 0,
            "nextPullSec": state.lastNextPullSec,
        ]
        if let value = state.board { event["board"] = value }
        if let value = state.productId { event["productId"] = value }
        if let value = state.clientVersion { event["clientVersion"] = value }
        if unchanged { event["unchanged"] = true }
        if let value = state.lastBattPct { event["battPct"] = value }
        if let value = state.lastBattMv { event["battMv"] = value }
        if let value = state.lastRssiDbm { event["rssiDbm"] = value }
        recentSurfaceFeedPulls.append(event)
        if recentSurfaceFeedPulls.count > 32 { recentSurfaceFeedPulls.removeFirst() }
    }

    private func surfaceFeedClientPayloads() -> [[String: Any]] {
        surfaceFeedClients.values.sorted { $0.lastPullAt > $1.lastPullAt }.map { state in
            var value: [String: Any] = [
                "client": state.client, "pulls": state.pulls,
                "firstPullAt": state.firstPullAt, "lastPullAt": state.lastPullAt,
                "lastNextPullSec": state.lastNextPullSec,
                "unchangedCount": state.unchangedCount,
            ]
            if let v = state.board { value["board"] = v }
            if let v = state.productId { value["productId"] = v }
            if let v = state.clientId { value["clientId"] = v }
            if let v = state.clientVersion { value["clientVersion"] = v }
            if let v = state.profile { value["profile"] = v }
            if let v = state.lastBattPct { value["lastBattPct"] = v }
            if let v = state.lastBattMv { value["lastBattMv"] = v }
            if let v = state.lastRssiDbm { value["lastRssiDbm"] = v }
            return value
        }
    }

    /// Route registration is separate from service startup so integration tests
    /// can exercise the real handlers without registry, device or hook changes.
    func setupHTTPRoutes(using httpServer: HTTPServer) async {
        let daemonPort = self.port
        // Captured by value: posture is immutable for the server's lifetime,
        // and a `self?`-with-fallback read inside the /health closure would
        // fail OPEN (report the permissive posture) exactly when the server
        // is going away.
        let posture = self.posture

        // LAN default-deny (issue #145, Node http-auth-gate.ts parity): a
        // request that is neither same-machine nor token-bearing reaches
        // exactly one route — a minimal GET /health with no pairingToken, no
        // module inventory, no session state. Everything else 401s before
        // route dispatch (stream routes included — see HTTPServer.handle).
        PairingWindowStore.shared.setCredentialGeneration { AuthManager.shared.credentialGeneration }
        await httpServer.setCredentialGeneration { AuthManager.shared.credentialGeneration }
        await httpServer.setAccessPolicy { [weak self] request in
            let pairingOpen = await PairingWindowStore.shared.isOpen()
            if let denied = Self.accessPolicyResponse(for: request, daemonPort: daemonPort, pairingWindowOpen: pairingOpen) { return denied }
            if let self, await self.recoveryInitializing { return .json(["error": "recovery_initializing"], status: 503) }
            if request.method == "POST", !["/shutdown", "/stand-down", "/stand-down/commit"].contains(request.path) {
                guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
                let stopping = await self.rejectsMutations
                if stopping { return .json(["error": "daemon stopping"], status: 503) }
            }
            return nil
        }

        for path in ["/device-security/status", "/device-security/devices", "/device-security/identity"] {
            await httpServer.get(path) { [weak self] request in
                guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
                return await self.handleDeviceSecurity(request)
            }
        }
        for path in ["/device-security/install", "/device-security/start", "/device-security/issue", "/device-security/revoke", "/device-security/seal"] {
            await httpServer.post(path) { [weak self] request in
                guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
                return await self.handleDeviceSecurity(request)
            }
        }

        // ── Pairing code ──────────────────────────────────────────────────
        // POST /pair is reachable unauthenticated ONLY while the operator holds
        // a window open (see the access policy above); the three operator routes
        // sit behind the normal gate, so they are same-machine or token-bearing.
        // A remote peer able to open its own window would be granting itself a
        // credential.
        await httpServer.post("/pair") { request in
            let body = Self.jsonBody(request.body)
            let result = await PairingWindowStore.shared.redeem(
                submitted: body["code"] as? String,
                ip: request.remoteIP,
                name: body["name"] as? String,
                kind: body["kind"] as? String,
                // Live read so a token handover reaches a device pairing now.
                mintToken: { AuthManager.shared.token }
            )
            if result.outcome == .accepted, let token = result.token {
                return .json(["token": token, "port": Int(daemonPort)], status: 200)
            }
            return .json([
                "error": result.outcome.rawValue,
                "attemptsRemaining": result.attemptsRemaining,
            ], status: result.status)
        }

        await httpServer.post("/pair/open") { request in
            let body = Self.jsonBody(request.body)
            let ttlMs = body["ttlMs"] as? Double
            let opened = await PairingWindowStore.shared.open(
                ttl: ttlMs.map { $0 / 1000 },
                redemptions: (body["redemptions"] as? NSNumber)?.intValue
            )
            return .json([
                "code": opened.code,
                "expiresAt": Int(opened.expiresAt.timeIntervalSince1970 * 1000),
                "redemptions": opened.redemptions,
            ])
        }

        await httpServer.get("/pair/status") { _ in
            .json(await PairingWindowStore.shared.status().value)
        }

        await httpServer.post("/pair/close") { _ in
            await PairingWindowStore.shared.close()
            return .json(["open": false])
        }

        // ── Operator approval ─────────────────────────────────────────────
        // The other half of pairing, and the half a camera-less device can
        // actually complete: instead of the DEVICE proving it knows a secret,
        // the operator points at a peer that is already knocking. These sit
        // behind the normal gate like the window routes above — a remote peer
        // able to approve itself would be granting itself a credential.
        await httpServer.get("/pair/knocks") { _ in
            let knocks = PairingKnockStore.shared.knocks()
            let approvals = PairingKnockStore.shared.approvals(credentialGeneration: AuthManager.shared.credentialGeneration)
            return .json([
                "knocks": knocks.map {
                    [
                        "key": $0.key,
                        "ip": $0.ip,
                        "deviceId": $0.deviceId ?? "",
                        "attempts": $0.attempts,
                        "firstSeen": Int($0.firstSeen.timeIntervalSince1970 * 1000),
                        "lastSeen": Int($0.lastSeen.timeIntervalSince1970 * 1000),
                        "staleToken": $0.staleToken,
                    ]
                },
                "approved": approvals.map {
                    [
                        "key": $0.key,
                        "deviceId": $0.deviceId ?? "",
                        "lastIP": $0.lastIP,
                        "approvedAt": Int($0.approvedAt.timeIntervalSince1970 * 1000),
                    ]
                },
            ])
        }

        await httpServer.post("/pair/approve") { request in
            guard let key = Self.jsonBody(request.body)["key"] as? String, !key.isEmpty else {
                return .json(["error": "key required"], status: 400)
            }
            PairingKnockStore.shared.approve(key: key, credentialGeneration: HTTPRequestContext.credentialGeneration)
            DaemonLogger.shared.info("WS: operator approved \(key)")
            return .json(["approved": key])
        }

        await httpServer.post("/pair/revoke") { request in
            guard let key = Self.jsonBody(request.body)["key"] as? String, !key.isEmpty else {
                return .json(["error": "key required"], status: 400)
            }
            PairingKnockStore.shared.revoke(key: key)
            DaemonLogger.shared.info("WS: operator revoked \(key)")
            return .json(["revoked": key])
        }

        // Dismiss is not a denylist — see PairingKnockStore.dismiss for why an
        // IP-keyed block would be theatre. It clears the row; the peer may knock
        // again and reappear.
        await httpServer.post("/pair/dismiss") { request in
            guard let key = Self.jsonBody(request.body)["key"] as? String, !key.isEmpty else {
                return .json(["error": "key required"], status: 400)
            }
            PairingKnockStore.shared.dismiss(key: key)
            return .json(["dismissed": key])
        }

        await httpServer.post("/pair/rotate") { [weak self] request in
            guard request.peerOwnedByUser,
                  LocalTrust.verdict(for: request, port: Int(daemonPort)) == .trusted else { return .json(["error": "local_operator_required"], status: 403) }
            let body = Self.jsonBody(request.body)
            guard let confirmed = body["confirm"] as? NSNumber,
                  CFGetTypeID(confirmed) == CFBooleanGetTypeID(), confirmed.boolValue,
                  let floor = PairingCredentialRules.revision(body["minimumRevision"]) else { return .json(["error": "invalid_rotation"], status: 400) }
            do {
                await PairingWindowStore.shared.close()
                let state = try await AuthManager.shared.rotate(minimumRevision: floor)
                await self?.wsServer.reauthenticateClients()
                var response = HTTPServer.HTTPResponse.json(["rotated": true, "scope": PairingCredentialRules.rotationScope, "globalRevocation": PairingCredentialRules.globalRevocation, "pairingRetirement": state.retirement.json])
                response.permitsCredentialChange = true
                // Flush the rotation receipt before retiring plain HTTP/SSE
                // sockets, including the one carrying this request.
                response.afterSend = { [weak self] in
                    Task { await self?.wsServer.reauthenticateClients(includeHTTP: true) }
                    Task { @MainActor in CodexConfigInstaller.installIfNeeded(daemonHttpPort: Int(daemonPort)) }
                }
                return response
            } catch { return .json(["error": "rotation_not_confirmed_read_owner_before_retry"], status: 409) }
        }

        await httpServer.get("/health") { [weak self] request in
            let health = await self?.buildModuleHealth().value ?? ["state": "disconnected"]
            let state = health["state"] as? String ?? "disconnected"
            // Surface focused session's model + effort on /health so sibling
            // bridges and external dashboards can mirror them without a
            // separate state_update subscription.
            let focus: (model: String?, effort: String?) = await DaemonActor.run { [weak self] in
                (self?.stateMachine.modelName, self?.stateMachine.effortLevel)
            }
            // Get judge backend status as Sendable value
            let judgeBackend = await DaemonActor.run { [weak self] in self?.cachedJudgeBackendStatus }
            // Account usage source and diagnostic-only status-line receipt.
            let claudeUsage = await DaemonActor.run { [weak self] in self?.claudeUsageHealth() }
            let calendar = await DaemonActor.run { [weak self] in
                SendableDict(self?.calendarContext.diagnostics() ?? ["status": "disabled"])
            }
            let deviceSecurityStatus = await self?.deviceSecurityStatus()
            let credentials = AuthManager.shared.credentials
            let shareCredentials = request.peerOwnedByUser
                && LocalTrust.verdict(for: request, port: Int(daemonPort)) == .trusted
                && AuthManager.shared.rotationAvailable
            var payload: [String: Any] = [
                "status": "ok", "mode": "daemon", "port": daemonPort,
                "pid": ProcessInfo.processInfo.processIdentifier,
                "uptime": ProcessInfo.processInfo.systemUptime,
                "state": state,
                "calendar": calendar.value,
                "pairingToken": shareCredentials ? credentials.token as Any : NSNull(),
                "pairingRetirement": shareCredentials ? credentials.retirement.json as Any : NSNull(),
                "pairingRotation": AuthManager.shared.rotationAvailable,
                "deviceSecurity": deviceSecurityStatus?.value ?? ["version": 1, "state": "initializing"],
                "modules": health["modules"] as Any,
                "isSwift": true, "daemonRelay": true,
                // Node parity: `agentdeck qr`/`pair` read this to warn instead
                // of printing a dead LAN URL against a loopback-only daemon.
                // Full-health payload only — the unauthenticated LAN /health
                // (httpAccessResponse) stays minimal.
                "posture": posture.healthDict,
                // The Hermes observer plugin posts only to a receiver that
                // declares it (older daemons would mint Claude rows).
                "hermesObserver": 1,
            ]
            if let m = focus.model { payload["modelName"] = m }
            if let e = focus.effort { payload["effortLevel"] = e }
            if let cu = claudeUsage {
                payload["claudeUsage"] = [
                    "source": cu.source ?? NSNull(),
                    "statuslineReceivedAt": cu.receivedAtMs ?? NSNull(),
                    "statuslineAge": cu.age,
                    "statuslineSession": cu.session ?? NSNull(),
                    "lastOAuthFetchAt": cu.lastOAuthFamilyMs ?? NSNull(),
                    "statuslineLive": cu.live,
                ] as [String: Any]
            }
            // Add APME/MLX backend status for parity with CLI daemon
            if let jb = judgeBackend {
                var judgeStatus: [String: Any] = [
                    "backend": jb.backend,
                    "status": jb.status,
                    "checkedAt": jb.checkedAt
                ]
                if let model = jb.model { judgeStatus["model"] = model }
                if let endpoint = jb.endpoint { judgeStatus["endpoint"] = endpoint }
                if let reason = jb.reason { judgeStatus["reason"] = reason }
                payload["apme"] = [
                    "enabled": true,
                    "judgeBackend": judgeStatus
                ]
            }
            return .json(payload)
        }

        // Setup status (Node daemon-server.ts parity). The Ulanzi Studio
        // Property Inspector is a webview on a foreign origin, so its setup
        // stepper reads this instead of /health: same discovery fields plus the
        // session state word, and deliberately NO pairingToken — a payload a
        // browser page may read cross-origin must carry no secret. Still behind
        // the LAN access policy: unauthenticated remote peers get 401.
        //
        // `sessions` is the count the deck shows and `claudeHooks` whether Claude
        // Code reports here: the panel used to read "no session" off the state
        // word, which says `disconnected` whenever no managed session is focused
        // — i.e. over a deck full of observed sessions (Ulanzi QA, 2026-10-19).
        // Shape pinned for both daemons by shared/setup-status-contract.json.
        await httpServer.get("/setup-status") { [weak self] _ in
            let health = await self?.buildModuleHealth().value ?? ["state": "disconnected"]
            let sessions = await self?.setupStatusSessionCount()
            let hooks = await self?.setupStatusClaudeHooks() ?? "unknown"
            return HTTPServer.HTTPResponse.json(Self.setupStatusPayload(
                port: Int(daemonPort),
                state: health["state"] as? String ?? "disconnected",
                sessions: sessions,
                claudeHooks: hooks
            )).allowingAnyOrigin()
        }

        await httpServer.get(TerrariumRules.skyPath) { [weak self] _ in
            guard let self else { return .json(["error": "unavailable"], status: 503) }
            return await self.aquariumWeatherResponse()
        }
        await httpServer.get("/dashboard/providers") { [weak self] _ in
            guard let self else { return .json(["error": "unavailable"], status: 503) }
            return await self.providerDisplayResponse(nil)
        }
        await httpServer.post("/dashboard/providers") { [weak self] request in
            guard let self else { return .json(["error": "unavailable"], status: 503) }
            return await self.providerDisplayResponse(Self.jsonBody(request.body))
        }

        // Normal authenticated HTTP gate applies; returns only request status.
        // Fresh firmware values and their capture time are exposed in /health.
        await httpServer.get("/esp32/serial/telemetry") { [weak self] request in
            guard let self, let board = request.queryParams["board"], !board.isEmpty else {
                return .json(["error": "board required"], status: 400)
            }
            // Serial writes may be busy with another board; the HTTP request
            // must not inherit that device's I/O wait. Read capture time to
            // verify completion instead of treating enqueue as a board reply.
            let serial = await self.serialModule?.serial
            serial?.requestDeviceTelemetry(board: board)
            return .json(["queued": true], status: 202)
        }

        await httpServer.get("/antigravity/observation") { [weak self] request in
            let bearer = request.headers["authorization"].flatMap { $0.hasPrefix("Bearer ") ? String($0.dropFirst(7)) : nil }
            guard AuthManager.shared.validateToken(bearer ?? request.queryParams["token"] ?? "") else { return .json(["error": "Unauthorized"], status: 401) }
            guard let self else { return .json(["error": "unavailable"], status: 503) }
            return await self.antigravityObservationResponse()
        }

        await httpServer.get("/status") { [weak self] _ in
            let payload = await self?.buildStatusPayload().value
                ?? ["status": "error", "error": "daemon unavailable"]
            return .json(payload)
        }

        await httpServer.get("/usage") { [weak self] _ in
            let usage = await self?.buildUsageEndpointPayload().value
            return .json([
                "status": "ok",
                "usage": usage?["usage"] as Any,
                "fetchedAt": usage?["fetchedAt"] as? Int ?? 0,
            ] as [String: Any])
        }

        // Surface Card Feed. Swift authors its own bounded THREAD digest and
        // MET Norway glance, while sharing the same conditional/OTA envelope
        // as the Node daemon.
        await httpServer.get("/glance-frame") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            switch Self.parseSurfaceHTTPIdentity(headers: request.headers, query: request.queryParams, requiredCapability: "glance.read") {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(let identity):
                return await self.glanceFrameResponse(identity: identity, query: request.queryParams)
            }
        }

        await httpServer.get("/feed") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let identity: SurfaceRuntimeIdentity?
            switch Self.parseSurfaceHTTPIdentity(
                headers: request.headers, query: request.queryParams, requiredCapability: "feed.pull"
            ) {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(let parsed):
                identity = parsed // nil = legacy; non-nil = validated portable-reader/v1
            }
            let response = await self.portableWeatherFeedResponse(
                identity: identity, echoSig: request.queryParams["sig"])
            await self.recordSurfaceFeedPull(
                remoteIP: request.remoteIP, identity: identity,
                query: request.queryParams, response: response)
            return response
        }

        await httpServer.get("/learning/pack") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let identity: SurfaceRuntimeIdentity
            switch Self.parseSurfaceHTTPIdentity(
                headers: request.headers, query: request.queryParams,
                requiredCapability: "learning.pack.read"
            ) {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(nil):
                return .json([
                    "error": "surface_identity_required",
                    "message": "Learning-pack delivery requires all Surface identity headers",
                ], status: 400)
            case .success(let parsed?): identity = parsed
            }
            guard identity.productId == "io.pocketdaily.reader" else {
                return .json([
                    "error": "surface_learning_product_mismatch",
                    "message": "This learning pack is registered for Pocket Daily Reader",
                ], status: 409)
            }
            guard let pack = self.surfaceLearningPack else {
                return .json(["error": "learning_pack_unavailable"], status: 503)
            }
            guard pack.matchesRequest(
                id: request.queryParams["id"], version: request.queryParams["version"]) else {
                return .json(["error": "learning_pack_not_found"], status: 404)
            }
            let segment = Self.boundedSurfaceAssetSegment(
                pack.bytes,
                requestedFrom: Int(request.queryParams["from"] ?? "") ?? 0,
                requestedLimit: Int(request.queryParams["limit"] ?? "")
            )
            var headers = [
                "Content-Type": "application/vnd.pocketdaily.learning-pack",
                "X-Learning-Pack-MD5": pack.advert.md5,
                "X-Learning-Pack-License": pack.advert.licenseSpdx,
                "Cache-Control": "no-store",
            ]
            if segment.from > 0 {
                headers["Content-Range"] = segment.data.isEmpty
                    ? "bytes */\(pack.bytes.count)"
                    : "bytes \(segment.from)-\(segment.from + segment.data.count - 1)/\(pack.bytes.count)"
            }
            // Content-Length and Connection are appended by
            // HTTPServer.formatHTTPResponse for EVERY response — setting them
            // here again shipped both headers twice, which is an RFC 9110
            // violation strict clients refuse.
            return HTTPServer.HTTPResponse(status: 200, headers: headers, body: segment.data)
        }

        await httpServer.get("/fonts/pack") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let identity: SurfaceRuntimeIdentity
            switch Self.parseSurfaceHTTPIdentity(
                headers: request.headers, query: request.queryParams,
                requiredCapability: "font.pack.read"
            ) {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(nil):
                return .json([
                    "error": "surface_identity_required",
                    "message": "Font-pack delivery requires all Surface identity headers",
                ], status: 400)
            case .success(let parsed?): identity = parsed
            }
            guard identity.productId == "io.pocketdaily.reader" else {
                return .json([
                    "error": "surface_font_product_mismatch",
                    "message": "This font pack is registered for Pocket Daily Reader",
                ], status: 409)
            }
            guard let pack = self.surfaceFontPack else {
                return .json(["error": "font_pack_unavailable"], status: 503)
            }
            guard pack.matchesRequest(
                id: request.queryParams["id"], version: request.queryParams["version"]) else {
                return .json(["error": "font_pack_not_found"], status: 404)
            }
            let segment = Self.boundedSurfaceAssetSegment(
                pack.bytes,
                requestedFrom: Int(request.queryParams["from"] ?? "") ?? 0,
                requestedLimit: Int(request.queryParams["limit"] ?? "")
            )
            var headers = [
                "Content-Type": "application/vnd.pocketdaily.cpfont",
                "X-Font-Pack-MD5": pack.advert.md5,
                "X-Font-Pack-License": pack.advert.licenseSpdx,
                "Cache-Control": "no-store",
            ]
            if segment.from > 0 {
                headers["Content-Range"] = segment.data.isEmpty
                    ? "bytes */\(pack.bytes.count)"
                    : "bytes \(segment.from)-\(segment.from + segment.data.count - 1)/\(pack.bytes.count)"
            }
            return HTTPServer.HTTPResponse(status: 200, headers: headers, body: segment.data)
        }

        await httpServer.post("/outbox") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let identity: SurfaceRuntimeIdentity?
            switch Self.parseSurfaceHTTPIdentity(
                headers: request.headers, query: request.queryParams, requiredCapability: "outbox.push"
            ) {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(let parsed): identity = parsed
            }
            let body = Self.jsonBody(request.body)
            let board = body["board"] as? String ?? "unknown"
            if let identity, board != identity.board {
                return .json([
                    "error": "surface_outbox_board_mismatch",
                    "message": "Outbox board does not match Surface identity",
                ], status: 409)
            }
            guard let decisions = body["decisions"] as? [[String: Any]] else {
                return .json(["ok": false, "error": "decisions array is required"], status: 400)
            }
            let decisionBoxes = decisions.map(SendableDict.init)
            let resultBoxes: [SendableDict]? = await DaemonActor.run {
                guard !self.startupStopped, !self.handoverPreparing else { return nil }
                do {
                    try self.ensureCheckpoint()
                    let results = decisionBoxes.map { SendableDict(self.applySurfaceOutboxDecision($0.value)) }
                    _ = try self.checkpointPayload()
                    self.pocketAutonomy.flush()
                    return results
                } catch { return nil }
            }
            guard let resultBoxes else { return .json(["error": "daemon stopping"], status: 503) }
            let results = resultBoxes.map(\.value)
            return .json(["ok": true, "results": results] as [String: Any])
        }

        await httpServer.get("/devices") { [weak self] _ in
            let devices = await self?.buildDevicesPayload().value ?? ["devices": []]
            return .json(devices)
        }

        await httpServer.get("/diag") { [weak self] request in
            let tail = Int(request.queryParams["tail"] ?? "") ?? 200
            let diag = await self?.buildDiagPayload(tail: max(1, min(tail, 1000))).value ?? ["error": "daemon unavailable"]
            return .json(diag)
        }

        await httpServer.post("/shutdown") { [weak self] _ in
            Task { @DaemonActor in await self?.shutdown() }
            return .json(["status": "shutting_down"])
        }

        // Takeover handshake: a CLI (Node) daemon that wants the canonical port
        // (full Tier-2 feature set) POSTs here first. We yield the port and
        // become a client of the incoming daemon. Ack immediately; the actual
        // stand-down runs async so the caller can proceed to bind.
        await httpServer.post("/stand-down") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            guard request.headers[DaemonParityRules.configurationHandoverHeader] == String(DaemonParityRules.configurationVersion) else {
                return .json(["error": "configuration_handover_unsupported"], status: 412)
            }
            return await self.prepareStandDown(transactional: request.headers["x-agentdeck-checkpoint"] == "1")
        }
        await httpServer.post("/stand-down/commit") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let body = Self.jsonBody(request.body)
            return await self.commitStandDown(lease: body["lease"] as? String, id: body["checkpointId"] as? String)
        }

        // Serial suspend / resume (USB flashing) — Node parity with
        // daemon-server.ts. The sandboxed Swift daemon cannot read
        // `~/.agentdeck`'s flash-lease file, so this HTTP pair is the only
        // channel a flashing CLI has to stop THIS daemon opening or
        // DTR-resetting boards mid-write (#327: a Swift fallback holding
        // serial while the Node lease only binds Node is what corrupted two
        // flashes at load 600–800). The lease lives in memory with expiry
        // enforced on read, so a CLI killed mid-flash recovers with nothing
        // running. Same-machine callers pass the normal auth gate.
        await httpServer.post("/esp32/serial/suspend") { [weak self] request in
            guard let self else {
                return .json(["ok": false, "error": "daemon unavailable"], status: 500)
            }
            var seconds = 120
            var reason = "usb flash"
            if let body = request.body,
               let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] {
                if let s = json["seconds"] as? Int { seconds = s }
                if let r = json["reason"] as? String, !r.isEmpty { reason = r }
            }
            let moduleHolder: SerialModule? = await DaemonActor.run { [weak self] in self?.serialModule }
            guard let serial = moduleHolder else {
                // No module → no ports to release; answer ok so a caller's
                // sweep does not treat an inactive serial layer as a refusal.
                return .json([
                    "ok": true, "seconds": seconds, "released": 0,
                    "note": "serial module inactive",
                ] as [String: Any])
            }
            let (until, released) = await serial.suspend(seconds: seconds, reason: reason)
            return .json([
                "ok": true,
                "until": until.timeIntervalSince1970 * 1000,
                "seconds": seconds,
                "released": released,
            ] as [String: Any])
        }
        await httpServer.post("/esp32/serial/resume") { [weak self] _ in
            guard let self else {
                return .json(["ok": false, "error": "daemon unavailable"], status: 500)
            }
            let resumeModule: SerialModule? = await DaemonActor.run { [weak self] in self?.serialModule }
            let was = await resumeModule?.resume() ?? false
            return .json(["ok": true, "wasSuspended": was])
        }

        // ESP32 WiFi credentials (Node parity: `/esp32/wifi` in daemon-server.ts).
        // Loopback plus the token as a bearer, like Node's /integrations/zai:
        // the WiFi password never crosses the LAN. The Wi-Fi sheet and
        // `agentdeck wifi-setup` call this on whichever daemon holds the port,
        // and ESP32WifiSetup.swift answers in the shape both daemons share.
        await httpServer.get("/esp32/wifi") { [weak self] request in
            await Self.esp32WifiRouteResponse(
                request, validateToken: { AuthManager.shared.validateToken($0) },
                deps: { await self?.esp32WifiSetupDeps(port: daemonPort) })
        }
        await httpServer.post("/esp32/wifi") { [weak self] request in
            await Self.esp32WifiRouteResponse(
                request, validateToken: { AuthManager.shared.validateToken($0) },
                deps: { await self?.esp32WifiSetupDeps(port: daemonPort) })
        }

        // WiFi OTA push to a connected ESP32 board (Node parity:
        // POST /esp32/ota in daemon-server.ts). Body:
        //   { target, firmwarePath? , firmwareB64? }
        // `firmwarePath` is tried first (CLI sends it); the sandbox denies
        // reads outside the container, so callers hitting the Swift daemon
        // fall back to inlining the image as `firmwareB64` (the CLI does this
        // automatically on the firmware_unreadable error).
        await httpServer.post("/esp32/ota") { [weak self] request in
            guard let self else {
                return .json(["ok": false, "error": "daemon unavailable"], status: 500)
            }
            guard let body = request.body,
                  let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
                  let target = json["target"] as? String, !target.isEmpty else {
                return .json(["ok": false, "error": "target is required"], status: 400)
            }

            let firmware: Data
            if let b64 = json["firmwareB64"] as? String {
                guard let decoded = Data(base64Encoded: b64), !decoded.isEmpty else {
                    return .json(["ok": false, "error": "firmwareB64 is not valid base64"], status: 400)
                }
                firmware = decoded
            } else if let path = json["firmwarePath"] as? String, !path.isEmpty {
                guard request.peerOwnedByUser,
                      LocalTrust.verdict(for: request, port: Int(daemonPort)) == .trusted else {
                    return .json(["ok": false, "error": "local_operator_required"], status: 403)
                }
                guard let read = FileManager.default.contents(atPath: path), !read.isEmpty else {
                    // Distinctive token — the CLI retries with firmwareB64 on it.
                    return .json([
                        "ok": false,
                        "error": "firmware_unreadable: \(path) (sandboxed daemon cannot read outside its container — resend with firmwareB64)",
                    ], status: 422)
                }
                firmware = read
            } else {
                return .json(["ok": false, "error": "firmwarePath or firmwareB64 is required"], status: 400)
            }

            if json["stage"] as? Bool == true {
                let tuple = [json["productId"] as? String, json["board"] as? String,
                             json["updateChannel"] as? String]
                let present = tuple.compactMap { $0 }.filter { !$0.isEmpty }.count
                if present != 0 && present != 3 {
                    return .json([
                        "ok": false, "error": "surface_stage_identity_incomplete",
                        "message": "productId, board, and updateChannel are required together",
                    ], status: 400)
                }
                if present == 0 && (target == "xteink_x3" || target == "xteink_x4") {
                    return .json([
                        "ok": false, "error": "surface_stage_identity_required",
                        "message": "XTeink pull OTA requires productId, board, and updateChannel",
                    ], status: 400)
                }
                let identity: SwiftSurfaceFirmwareStore.Identity?
                if present == 3 {
                    let productId = tuple[0]!, board = tuple[1]!, channel = tuple[2]!
                    if let error = Self.validateSurfaceProduct(
                        productId: productId, profile: "portable-reader/v1",
                        board: board, updateChannel: channel
                    ) {
                        return .json(["ok": false, "error": error.code, "message": error.message],
                                     status: error.status)
                    }
                    identity = .init(productId: productId, board: board, updateChannel: channel)
                } else {
                    identity = nil
                }
                do {
                    let result = try await self.surfaceFirmware.stage(
                        firmware: firmware, target: target, identity: identity)
                    let pullSeen = await DaemonActor.run {
                        self.surfaceFeedClients.values.contains { $0.board == result.board }
                    }
                    return .json([
                        "ok": true, "staged": true, "board": result.board,
                        "bytes": result.bytes, "md5": result.md5, "pullSeen": pullSeen,
                    ] as [String: Any])
                } catch SwiftSurfaceFirmwareStore.StoreError.targetMismatch {
                    return .json([
                        "ok": false, "error": "surface_stage_target_mismatch",
                        "message": "Stage target does not match OTA identity board",
                    ], status: 409)
                } catch {
                    return .json(["ok": false, "error": error.localizedDescription], status: 500)
                }
            }

            do {
                let result = try await self.esp32Ota.performOta(target: target, firmware: firmware)
                return .json([
                    "ok": true,
                    "target": result.target,
                    "board": result.board,
                    "bytes": result.bytes,
                    "chunks": result.chunks,
                    "reconnectResends": result.reconnectResends,
                    "md5": result.md5,
                ] as [String: Any])
            } catch {
                let message = (error as? ESP32WifiOtaManager.OtaError)?.errorDescription
                    ?? error.localizedDescription
                return .json(["ok": false, "error": message], status: 500)
            }
        }

        await httpServer.get("/esp32/fw") { [weak self] request in
            guard let self else { return .json(["error": "daemon unavailable"], status: 503) }
            let identity: SurfaceRuntimeIdentity?
            switch Self.parseSurfaceHTTPIdentity(
                headers: request.headers, query: request.queryParams, requiredCapability: "ota.feed"
            ) {
            case .failure(let error):
                return .json(["error": error.code, "message": error.message], status: error.status)
            case .success(let parsed): identity = parsed
            }
            if identity == nil,
               request.queryParams["productId"] != nil || request.queryParams["updateChannel"] != nil {
                return .json([
                    "error": "surface_identity_required",
                    "message": "Product-aware OTA requires all Surface identity headers",
                ], status: 400)
            }
            let board = identity?.board ?? request.queryParams["board"] ?? ""
            let otaIdentity = identity.map {
                SwiftSurfaceFirmwareStore.Identity(
                    productId: $0.productId, board: $0.board, updateChannel: $0.updateChannel)
            }
            let from = Int(request.queryParams["from"] ?? "") ?? 0
            let limit = Int(request.queryParams["limit"] ?? "")
            do {
                let segment = try await self.surfaceFirmware.segment(
                    identity: otaIdentity, board: board, requestedFrom: from, requestedLimit: limit)
                let negotiated206 = identity?.capabilities.contains("ota.resume-206") == true
                let status = segment.from > 0 && negotiated206 ? 206 : 200
                var headers = [
                    "Content-Type": "application/octet-stream",
                    "X-FW-MD5": segment.md5,
                    "Cache-Control": "no-store",
                ]
                if segment.from > 0 {
                    headers["Content-Range"] = segment.data.isEmpty
                        ? "bytes */\(segment.total)"
                        : "bytes \(segment.from)-\(segment.from + segment.data.count - 1)/\(segment.total)"
                }
                return HTTPServer.HTTPResponse(status: status, headers: headers, body: segment.data)
            } catch SwiftSurfaceFirmwareStore.StoreError.notStaged {
                return .json([
                    "error": "firmware_not_staged",
                    "message": otaIdentity.map {
                        "Nothing staged for \($0.productId)/\($0.board)/\($0.updateChannel)"
                    } ?? "Nothing staged for legacy board \"\(board)\"",
                ], status: 404)
            } catch SwiftSurfaceFirmwareStore.StoreError.corruptStage {
                return .json(["error": "firmware_stage_corrupt"], status: 500)
            } catch {
                return .json(["error": error.localizedDescription], status: 500)
            }
        }

        // Manual APME task-close endpoint — mirrors the Node bridge
        // POST /task/close route. Drives `closeTaskExternal` on the Swift
        // collector. Body: { sessionId?: string, signal?: "manual",
        // outcome?: "success"|"fail"|"partial"|"abandoned" }. The
        // sessionId defaults to the daemon's active APME session id (which
        // for the App Store build is the daemon meta-session — collector
        // currently tracks a single active task per process).
        await httpServer.post("/task/close") { [weak self] request in
            guard let self else { return .json(["error": "daemon offline"], status: 503) }
            var signal = "manual"
            var outcome: String? = nil
            var sessionId: String? = nil
            if let body = request.body,
               let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                if let s = json["signal"] as? String { signal = s }
                if let o = json["outcome"] as? String,
                   ["success", "fail", "partial", "abandoned"].contains(o) {
                    outcome = o
                }
                if let sid = json["sessionId"] as? String, !sid.isEmpty { sessionId = sid }
            }
            // Single isolated call — see closeApmeTaskExternal for why the two
            // collector reads must not be split across a suspension.
            let result = await self.closeApmeTaskExternal(
                sessionId: sessionId,
                boundarySignal: signal,
                outcome: outcome
            )
            var responseBody: [String: Any] = ["closed": result.closed, "signal": signal, "source": result.where]
            if let outcome = outcome { responseBody["outcome"] = outcome }
            return .json(responseBody, status: result.closed ? 200 : 404)
        }

        // Daemon-persisted sort pins for observed sessions (#273) — mirror of
        // the Node daemon's GET/POST /sessions/order. `agentdeck order
        // set|clear|list` posts here when the Swift daemon owns the port;
        // response shapes are byte-compatible with the Node route so the CLI
        // never branches on which daemon answered. Behind the normal LAN gate
        // like every route above (same-machine CLI needs no token).
        await httpServer.get("/configuration/pixoo") { [weak self] _ in
            guard let self else { return .json(["error": "configuration unavailable"], status: 503) }
            return await self.pixooConfigurationResponse()
        }
        await httpServer.post("/configuration/recovery") { [weak self] request in
            guard let self else { return .json(["error": "unavailable"], status: 503) }
            guard request.peerOwnedByUser,
                  LocalTrust.verdict(for: request, port: Int(daemonPort)) == .trusted else { return .json(["error": "local_operator_required"], status: 403) }
            return await self.configureRecovery(request.body)
        }
        await httpServer.post("/configuration/pixoo") { [weak self] request in
            guard let self else { return .json(["error": "configuration unavailable"], status: 503) }
            return await self.updatePixooConfiguration(request.body)
        }
        await httpServer.get("/sessions/order") { [weak self] _ in
            let payload = await self?.sessionOrderListPayload()
            return .json(payload?.value ?? ["pins": []])
        }
        await httpServer.post("/sessions/order") { [weak self] request in
            guard let self else { return .json(["error": "daemon offline"], status: 503) }
            var sessionId: String? = nil
            var weight: Any? = nil
            var clear = false
            if let body = request.body,
               let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                if let s = json["sessionId"] as? String { sessionId = s }
                weight = json["weight"]
                clear = json["clear"] as? Bool == true
            }
            let result = await self.handleSessionOrderMutation(
                sessionId: sessionId, weight: weight, clear: clear)
            return .json(result.body.value, status: result.status)
        }

        await httpServer.post("/hook") { [weak self] request in
            guard let body = request.body,
                  let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else {
                return .json(["status": "error"], status: 400)
            }
            Task { @DaemonActor in await self?.handleHookEvent(json) }
            return .json(["status": "ok"])
        }

        // Claude Code status-line relay — the installed status line POSTs
        // Claude's whole status document and the daemon keeps only diagnostic
        // receipt metadata, never account quota. Same-machine only: the
        // access policy already 401s a LAN peer without a token, and a
        // token-bearing peer has no business feeding this daemon a quota
        // reading either. The body crosses as Sendable `Data`; parsing happens
        // inside the actor hop (see /hooks/* below).
        await httpServer.post(ClaudeStatuslineRules.route) { [weak self] request in
            guard request.peerOwnedByUser else {
                return .json(["error": "Unauthorized — same-machine only"], status: 401)
            }
            let bodyData = request.body ?? Data()
            guard let self else { return .json(["received": true, "applied": false]) }
            let outcome = await self.ingestClaudeStatusline(bodyData)
            return .json(["received": true, "applied": outcome.applied, "broadcast": outcome.broadcast])
        }

        // Claude Code hooks POST to /hooks/:eventName (event name in URL path).
        // Prefix match: /hooks/* captures all hook events.
        await httpServer.post("/hooks/*") { [weak self] request in
            // "/hooks/PreToolUse" → "PreToolUse". Body crosses as Sendable `Data`;
            // deserialization happens inside the MainActor hop so `[String: Any]`
            // never crosses an isolation boundary as a closure parameter (Swift 6
            // sending check). See `daemon-entry-dict-roundtrip` memory.
            let rawName = String(request.path.dropFirst("/hooks/".count))
            let bodyData = request.body ?? Data()
            // `X-AgentDeck-Pid: $PPID` — the posting shell's parent, i.e. the
            // agent process. The only session→process link this daemon has.
            let hookPid = Int(request.headers["x-agentdeck-pid"] ?? "")
            let workspace = LocalWorkspaceHook(request: request, daemonPort: Int(daemonPort))
            guard let self else { return .json(["received": true]) }
            // Codex device approval (opt-in): the hold handler's twin of the
            // notification, answered by the hold alone and never ingested —
            // the notification handler already was (CodexApprovalHoldRules).
            if rawName == "codex_permission_request",
               let budget = request.headers[CodexApprovalHoldRules.header] {
                return await self.holdCodexApproval(body: bodyData, budgetHeader: budget)
            }
            // A Codex payload on a Claude endpoint is never a Claude steering
            // call (#490): no PreToolUse gate, no Stop directive — the queued
            // deck command would be handed to Codex. Ingest it (re-routed in
            // handleHookEvent) and answer with nothing.
            if rawName == "PreToolUse" || rawName == "Stop",
               let payload = (try? JSONSerialization.jsonObject(with: bodyData)) as? [String: Any],
               CodexHookHarness.isCodexPayload(payload) {
                Task { [weak self] in
                    await self?.handleHookPost(rawName: rawName, body: bodyData, pid: hookPid, workspace: workspace)
                }
                return .text("")
            }
            if rawName == "PreToolUse" {
                // Steering channel (mirror of the Node daemon): the response may
                // carry a soft-STOP deny or be HELD for a device approval — but
                // ONLY for calls the precision guards in ObservedSteering verified
                // Claude would genuinely prompt for (mode gate, never-prompt/
                // prompt-prone sets, allowlist prediction with positive-readability
                // proof, learned session auto-approvals, connected-client check).
                // Everything uncertain returns an empty body → Claude's normal
                // permission flow, zero added latency. The old always-hold gate
                // (removed 2026-05 for false attention) must never come back.
                // handleHookPost runs inline (not fire-and-forget) so the gate's
                // awaiting overlay writes AFTER the tool_start state update.
                await self.handleHookPost(rawName: rawName, body: bodyData, pid: hookPid, workspace: workspace)
                return await self.steerPreToolUse(body: bodyData)
            }
            if rawName == "Stop" {
                // Turn-end directive queue: empty body ends the turn normally;
                // a queued deck command returns {decision:"block", reason} so
                // Claude continues with it. Ordered inline like PreToolUse.
                await self.handleHookPost(rawName: rawName, body: bodyData, pid: hookPid, workspace: workspace)
                return await self.steerStop(body: bodyData)
            }
            Task { [weak self] in
                await self?.handleHookPost(rawName: rawName, body: bodyData, pid: hookPid, workspace: workspace)
            }
            return .json(["received": true])
        }
        startCoordinationTick()

        // OpenCode observer-plugin steering: the plugin long-polls here and
        // executes returned commands via its in-process SDK client (abort /
        // prompt injection). Mirror of the Node daemon's /opencode/commands.
        await httpServer.get("/opencode/commands") { request in
            guard let sid = request.queryParams["sid"], !sid.isEmpty else {
                return .json(["error": "sid required"], status: 400)
            }
            let wait = Double(request.queryParams["wait"] ?? "25") ?? 25
            let peerClose = HTTPRequestContext.peerClose
            await self.noteOpenCodeQuestionPoll(rawSessionId: sid)
            let commands = await OpenCodeCommandQueue.shared.poll(
                sessionId: sid, waitSeconds: wait, peerClose: peerClose)
            if peerClose?.isClosed == true {
                await OpenCodeCommandQueue.shared.requeue(sessionId: sid, commands: commands)
                return .json(["commands": [[String: Any]]()])
            }
            let payload: [[String: Any]] = commands.map { c in
                var d: [String: Any] = ["type": c.type]
                if let t = c.text { d["text"] = t }
                if let p = c.permissionId { d["permissionId"] = p }
                if let r = c.response { d["response"] = r }
                if let id = c.questionId { d["questionId"] = id }
                if let answers = c.answers { d["answers"] = answers }
                return d
            }
            return .json(["commands": payload])
        }

        await httpServer.get("/sse") { _ in
            .text("event: connected\ndata: {}\n\n")
        }

        // Pixoo endpoints
        await httpServer.get("/pixoo/preview") { [weak self] _ in
            guard let self else { return .text("No frame available", status: 204) }
            return await self.pixooPngResponse()
        }

        // The frame and its stream are readable from any origin, as the Node
        // daemon's are: a rendered terrarium image carries no secret.
        await httpServer.get("/pixoo/frame") { [weak self] _ in
            guard let self else {
                return HTTPServer.HTTPResponse.text("No frame available", status: 204).allowingAnyOrigin()
            }
            return await self.pixooFrameResponse().allowingAnyOrigin()
        }

        await httpServer.stream("/pixoo/stream") { [weak self] _, conn in
            guard let self else {
                let raw = Data((HTTPServer.formatHTTPHeaders(status: 503, headers: [
                    "Content-Type": "text/plain", HTTPServer.allowAnyOriginHeader: "*",
                ]) + "Connection: close\r\n\r\nPreview unavailable").utf8)
                conn.send(raw) { _ in conn.cancel() }
                return
            }
            await self.streamPixooFrames(on: conn)
        }

        await httpServer.get("/pixoo") { [weak self] _ in
            guard let self else { return .text("Preview unavailable", status: 503) }
            return await self.pixooPreviewResponse()
        }

        // APME routes
        if let store = apmeStore {
            await ApmeHttpRoutes.register(on: httpServer, store: store)
        }

        // Codex OTel HTTP exporter target. Codex (when registered via
        // CodexConfigInstaller) POSTs OTLP/HTTP JSON spans here, which we
        // translate into per-session state transitions on the same
        // pushedSessionsById table the /hooks/* path uses. Body crosses
        // as Sendable `Data`; deserialization happens inside the
        // MainActor hop so `[String: Any]` never crosses an isolation
        // boundary as a closure parameter.
        await CodexOtelRoutes.register(on: httpServer) { [weak self] body in
            Task { @DaemonActor in await self?.handleCodexTrace(body) }
        }
    }

    private func pixooFrameResponse() -> HTTPServer.HTTPResponse {
        guard let rgb = pixooModule?.currentFrame(),
              let bmp = Self.rgbToBmp(rgb, width: 64, height: 64) else {
            return .text("No frame available", status: 204)
        }
        return HTTPServer.HTTPResponse(
            status: 200,
            headers: [
                "Content-Type": "image/bmp",
                "Cache-Control": "no-store",
            ],
            body: bmp
        )
    }

    private func pixooPngResponse() -> HTTPServer.HTTPResponse {
        guard let rgb = pixooModule?.currentFrame(),
              let png = Self.rgbToPng(rgb, width: 64, height: 64) else {
            return .text("No frame available", status: 204)
        }
        return HTTPServer.HTTPResponse(
            status: 200,
            headers: [
                "Content-Type": "image/png",
                "Cache-Control": "no-store",
            ],
            body: png
        )
    }

    private func pixooPreviewResponse() -> HTTPServer.HTTPResponse {
        let html = Self.pixooPreviewHtml()
        return HTTPServer.HTTPResponse(
            status: 200,
            headers: ["Content-Type": "text/html; charset=utf-8"],
            body: Data(html.utf8)
        )
    }

    private func streamPixooFrames(on conn: HTTPServer.StreamConnection) async {
        let header = HTTPServer.formatHTTPHeaders(status: 200, headers: [
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            HTTPServer.allowAnyOriginHeader: "*",
        ]) + "\r\n"

        let sentHeader = await Self.send(conn, data: Data(header.utf8))
        guard sentHeader else {
            conn.cancel()
            return
        }

        var lastFrameHash: Int?
        while true {
            let frame = await DaemonActor.run { pixooModule?.currentFrame() }
            if let frame, let bmp = Self.rgbToBmp(frame, width: 64, height: 64) {
                let frameHash = bmp.hashValue
                if frameHash != lastFrameHash {
                    lastFrameHash = frameHash
                    let payload = "event: frame\ndata: \(bmp.base64EncodedString())\n\n"
                    let ok = await Self.send(conn, data: Data(payload.utf8))
                    if !ok { break }
                }
            } else {
                let ok = await Self.send(conn, data: Data(":heartbeat\n\n".utf8))
                if !ok { break }
            }

            try? await Task.sleep(for: .milliseconds(250))
        }

        conn.cancel()
    }

    nonisolated private static func send(_ conn: HTTPServer.StreamConnection, data: Data) async -> Bool {
        await withCheckedContinuation { continuation in
            conn.send(data) { ok in continuation.resume(returning: ok) }
        }
    }

    nonisolated private static func rgbToBmp(_ rgb: Data, width: Int, height: Int) -> Data? {
        let expectedLength = width * height * 3
        guard rgb.count == expectedLength else { return nil }

        let rowBytes = width * 3
        let rowPadding = (4 - (rowBytes % 4)) % 4
        let paddedRowBytes = rowBytes + rowPadding
        let imageSize = paddedRowBytes * height
        let fileSize = 54 + imageSize

        var buffer = Data(count: fileSize)

        buffer.withUnsafeMutableBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }

            base[0] = 0x42
            base[1] = 0x4D
            writeLE32(UInt32(fileSize), to: base, offset: 2)
            writeLE32(54, to: base, offset: 10)
            writeLE32(40, to: base, offset: 14)
            writeLE32(UInt32(width), to: base, offset: 18)
            writeLE32(UInt32(height), to: base, offset: 22)
            writeLE16(1, to: base, offset: 26)
            writeLE16(24, to: base, offset: 28)
            writeLE32(UInt32(imageSize), to: base, offset: 34)

            rgb.withUnsafeBytes { sourceBuffer in
                guard let src = sourceBuffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                for y in 0..<height {
                    let srcRow = (height - 1 - y) * rowBytes
                    let dstRow = 54 + (y * paddedRowBytes)
                    for x in 0..<width {
                        let srcIndex = srcRow + (x * 3)
                        let dstIndex = dstRow + (x * 3)
                        base[dstIndex] = src[srcIndex + 2]
                        base[dstIndex + 1] = src[srcIndex + 1]
                        base[dstIndex + 2] = src[srcIndex]
                    }
                }
            }
        }

        return buffer
    }

    nonisolated private static func writeLE16(_ value: UInt16, to base: UnsafeMutablePointer<UInt8>, offset: Int) {
        base[offset] = UInt8(value & 0x00ff)
        base[offset + 1] = UInt8((value >> 8) & 0x00ff)
    }

    nonisolated private static func writeLE32(_ value: UInt32, to base: UnsafeMutablePointer<UInt8>, offset: Int) {
        base[offset] = UInt8(value & 0x000000ff)
        base[offset + 1] = UInt8((value >> 8) & 0x000000ff)
        base[offset + 2] = UInt8((value >> 16) & 0x000000ff)
        base[offset + 3] = UInt8((value >> 24) & 0x000000ff)
    }

    /// Encode raw RGB bytes to PNG (no CoreGraphics dependency).
    /// Uses zlib (Foundation's built-in compression) for IDAT deflate.
    nonisolated private static func rgbToPng(_ rgb: Data, width: Int, height: Int) -> Data? {
        let expectedLength = width * height * 3
        guard rgb.count == expectedLength else { return nil }

        // Build raw IDAT payload: filter byte (0) + RGB row data for each row
        let rowBytes = width * 3
        var rawIDAT = Data(capacity: height * (1 + rowBytes))
        rgb.withUnsafeBytes { src in
            guard let base = src.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for y in 0..<height {
                rawIDAT.append(0) // filter: None
                rawIDAT.append(UnsafeBufferPointer(start: base + y * rowBytes, count: rowBytes))
            }
        }

        // Compress with zlib deflate
        guard let compressed = try? (rawIDAT as NSData).compressed(using: .zlib) as Data else { return nil }

        // Build PNG file
        var png = Data()

        // PNG signature
        png.append(contentsOf: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

        // IHDR chunk
        var ihdr = Data()
        ihdr.appendBE32(UInt32(width))
        ihdr.appendBE32(UInt32(height))
        ihdr.append(8)  // bit depth
        ihdr.append(2)  // color type: RGB
        ihdr.append(0)  // compression
        ihdr.append(0)  // filter
        ihdr.append(0)  // interlace
        png.appendPNGChunk(type: [0x49, 0x48, 0x44, 0x52], data: ihdr)

        // IDAT chunk (zlib-wrapped: CMF + FLG header + deflate + Adler32)
        var idat = Data()
        idat.append(0x78)  // CMF: deflate, window size 32K
        idat.append(0x01)  // FLG: no dict, check bits
        idat.append(compressed)
        // Adler-32 checksum of uncompressed data
        let adler = adler32(rawIDAT)
        idat.appendBE32(adler)
        png.appendPNGChunk(type: [0x49, 0x44, 0x41, 0x54], data: idat)

        // IEND chunk
        png.appendPNGChunk(type: [0x49, 0x45, 0x4E, 0x44], data: Data())

        return png
    }

    nonisolated private static func adler32(_ data: Data) -> UInt32 {
        var a: UInt32 = 1
        var b: UInt32 = 0
        data.withUnsafeBytes { buffer in
            guard let bytes = buffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for i in 0..<data.count {
                a = (a + UInt32(bytes[i])) % 65521
                b = (b + a) % 65521
            }
        }
        return (b << 16) | a
    }

    nonisolated private static func pixooPreviewHtml() -> String {
        """
        <!DOCTYPE html>
        <html lang="en">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>Pixoo Preview</title>
        <style>
        *{box-sizing:border-box}
        body{margin:0;min-height:100vh;background:#09090b;color:#e4e4e7;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;align-items:center;justify-content:center}
        .wrap{display:flex;flex-direction:column;gap:14px;align-items:center;padding:24px}
        h1{margin:0;font-size:13px;letter-spacing:0.12em;text-transform:uppercase;color:#a1a1aa}
        .frame{width:320px;height:320px;border-radius:18px;border:1px solid #27272a;background:#000;box-shadow:0 20px 60px rgba(0,0,0,0.45);image-rendering:pixelated}
        .meta{font-size:12px;color:#a1a1aa}
        </style>
        </head>
        <body>
        <div class="wrap">
        <h1>Pixoo 64x64 Preview</h1>
        <img id="frame" class="frame" alt="Pixoo frame" width="320" height="320">
        <div class="meta" id="meta">Waiting for first frame...</div>
        </div>
        <script>
        const img = document.getElementById('frame');
        const meta = document.getElementById('meta');
        let frameNumber = 0;
        let fallbackTimer = null;
        async function refresh() {
          const url = '/pixoo/frame?ts=' + Date.now();
          const res = await fetch(url, { cache: 'no-store' });
          if (res.status === 204) {
            meta.textContent = 'No frame available yet';
            return;
          }
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const blob = await res.blob();
          img.src = URL.createObjectURL(blob);
          frameNumber += 1;
          meta.textContent = 'Frames loaded: ' + frameNumber;
        }
        function startPolling(reason) {
          if (fallbackTimer) return;
          meta.textContent = reason;
          refresh().catch(err => {
            meta.textContent = 'Preview error: ' + (err && err.message ? err.message : err);
          });
          fallbackTimer = setInterval(() => {
            refresh().catch(err => {
              meta.textContent = 'Preview error: ' + (err && err.message ? err.message : err);
            });
          }, 250);
        }
        if (window.EventSource) {
          const es = new EventSource('/pixoo/stream');
          es.addEventListener('frame', e => {
            img.src = 'data:image/bmp;base64,' + e.data;
            frameNumber += 1;
            meta.textContent = 'Frames loaded: ' + frameNumber + ' (SSE)';
          });
          es.onerror = () => {
            es.close();
            startPolling('SSE unavailable, using polling preview');
          };
        } else {
          startPolling('EventSource unavailable, using polling preview');
        }
        </script>
        </body>
        </html>
        """
    }

    private func buildUsageEndpointPayload() -> SendableDict {
        SendableDict([
            "usage": buildUsageEvent().map { event in
                var payload = event
                payload.removeValue(forKey: "type")
                return payload
            } as Any,
            "fetchedAt": cachedApiUsage == nil ? 0 : Int(lastApiFetchTime.timeIntervalSince1970 * 1000),
        ])
    }

    private func buildStatusPayload() async -> SendableDict {
        let sessionPayloads = buildSessionsListEvent()["sessions"] as? [[String: Any]] ?? []
        let registrySessions = SessionRegistry.shared.listActive().map {
            [
                "id": $0.id,
                "port": $0.port,
                "projectName": $0.projectName,
                "agentType": $0.agentType as Any,
            ] as [String: Any]
        }
        let health = await buildModuleHealth().value
        return SendableDict([
            "status": "ok",
            "sessions": sessionPayloads,
            "registrySessions": registrySessions,
            "daemon": ["port": Int(port)],
            "modules": health["modules"] as Any,
        ])
    }

    private func buildDevicesPayload() async -> SendableDict {
        var devices: [[String: Any]] = []

        if let serialModule {
            let serial = await serialModule.statusSnapshot()
            devices.append([
                "type": "esp32_serial",
                "detectedPorts": serial["detectedPorts"] as Any,
                "connections": serial["connections"] as Any,
                "lastOpenError": serial["lastOpenError"] as Any,
                "lastReadError": serial["lastReadError"] as Any,
                "lastWriteError": serial["lastWriteError"] as Any,
            ])
        }

        if let adbModule {
            let adb = adbModule.statusSnapshot()
            devices.append([
                "type": "adb",
                "devices": adb["devices"] as Any,
                "reverseReadyCount": adb["reverseReadyCount"] as Any,
                "lastError": adb["lastError"] as Any,
            ])
        }

        if let pixooModule {
            let pixoo = pixooModule.statusSnapshot()
            devices.append([
                "type": "pixoo",
                "deviceIps": pixoo["deviceIps"] as Any,
                "configuredDeviceCount": pixoo["configuredDeviceCount"] as Any,
                "hasFrame": pixoo["hasFrame"] as Any,
                "lastPushError": pixoo["lastPushError"] as Any,
            ])
        }

        if let idotMatrixModule {
            let idotMatrix = idotMatrixModule.statusSnapshot()
            devices.append([
                "type": "idotmatrix",
                "configuredDeviceCount": idotMatrix["configuredDeviceCount"] as Any,
                "connected": idotMatrix["connected"] as Any,
                "deviceName": idotMatrix["deviceName"] as Any,
                "lastError": idotMatrix["lastError"] as Any,
                "statusReason": idotMatrix["statusReason"] as Any,
                "displayDimmed": idotMatrix["displayDimmed"] as Any,
                "hasFrame": idotMatrix["hasFrame"] as Any,
                "lastPushAtMs": idotMatrix["lastPushAtMs"] as Any,
            ])
        }

        if let timeboxModule {
            let timebox = timeboxModule.statusSnapshot()
            devices.append([
                "type": "timebox",
                "configuredDeviceCount": timebox["configuredDeviceCount"] as Any,
                "connected": timebox["connected"] as Any,
                "deviceName": timebox["deviceName"] as Any,
                "lastError": timebox["lastError"] as Any,
                "statusReason": timebox["statusReason"] as Any,
                "displayDimmed": timebox["displayDimmed"] as Any,
                "hasFrame": timebox["hasFrame"] as Any,
                "lastPushAtMs": timebox["lastPushAtMs"] as Any,
            ])
        }

        if !ulanziPluginConnectionIds.isEmpty {
            devices.append([
                "type": "d200h",
                "connected": true,
                "driver": "ulanzi-plugin",
            ])
        }

        if let wifiEsp32 = wifiEsp32HealthSnapshot() {
            devices.append([
                "type": "esp32-wifi",
                "devices": wifiEsp32["devices"] as Any,
            ])
        }

        devices.append([
            "type": "card-feed",
            "clients": surfaceFeedClientPayloads(),
            "recent": Array(recentSurfaceFeedPulls.suffix(8).reversed()),
            "pocketAutonomy": pocketAutonomy.diagnostics(),
        ])

        if !cachedTuiDashboards.isEmpty {
            devices.append([
                "type": "tui",
                "devices": cachedTuiDashboards.values.flatMap { $0.devices },
            ])
        }

        return SendableDict(["devices": devices])
    }

    private func buildDiagPayload(tail: Int) async -> SendableDict {
        let modules = await buildModuleHealth().value["modules"] as? [String: Any] ?? [:]
        let recentLog = await DaemonLogger.shared.recentLines(limit: tail)
        return SendableDict([
            "status": "ok",
            "state": stateMachine.state.rawValue,
            "sessionId": sessionId,
            "gatewayConnected": cachedGatewayConnected,
            "gatewayAvailable": cachedGatewayAvailable,
            "logStreamRunning": await logStream.isRunning,
            "modules": modules,
            "recentLog": recentLog,
        ])
    }

    // MARK: - WebSocket Handlers

    private func setupWSHandlers() async {
        await wsServer.setCommandHandler { [weak self] cmd, conn in
            let box = SendableDict(cmd)
            Task { @DaemonActor in self?.handleWSCommand(box.value, from: conn) }
        }

        await wsServer.setConnectHandler { [weak self] conn in
            Task { @DaemonActor in self?.handleClientConnect(conn) }
        }

        await wsServer.setDisconnectHandler { [weak self] conn in
            Task { @DaemonActor in self?.handleClientDisconnect(conn) }
        }
    }

    /// WS-only entry point. Intercepts commands that need the originating
    /// connection's identity (`client_register`, so we can evict the
    /// registration when that exact connection closes); everything else
    /// falls through to the connection-agnostic `handleCommand`. Module
    /// callers (ADB, D200H) keep using `handleCommand` directly.
    struct DecisionHistory {
        private var receipts: [(id: String, digest: SHA256.Digest, status: PromptDecisionResult.Status)] = []

        mutating func decide(id: String, binding: Data, consume: () -> PromptDecisionResult.Status) -> PromptDecisionResult.Status {
            let digest = SHA256.hash(data: binding)
            if let prior = receipts.first(where: { $0.id == id }) {
                return prior.digest == digest ? prior.status : .rejected
            }
            let status = consume()
            if receipts.count >= 64 { receipts.removeFirst() }
            receipts.append((id, digest, status))
            return status
        }
    }
    private var decisionHistory: [UUID: DecisionHistory] = [:]

    private func handlePromptDecision(_ cmd: [String: Any], from conn: WebSocketConnection) {
        guard activeWSConnectionIds.contains(conn.id), !startupStopped, !handoverPreparing,
              let sid = cmd["sessionId"] as? String, !sid.isEmpty,
              let instance = cmd["promptInstanceId"] as? String, !instance.isEmpty,
              let id = cmd["decisionId"] as? String, !id.isEmpty else { return }
        var history = decisionHistory[conn.id] ?? DecisionHistory()
        var status = PromptDecisionResult.Status.rejected
        if let question = cmd["question"] as? String, !question.isEmpty,
           let number = cmd["index"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
           let index = number as? Int,
           let binding = try? JSONEncoder().encode([sid, instance, question, String(index)]) {
            status = history.decide(id: id, binding: binding) {
                if sid == "openclaw-gateway" {
                    guard let gw = gatewayAdapter, let approval = gatewayPendingApproval,
                          approval["promptInstanceId"] as? String == instance,
                          let live = approval["question"] as? String, live.utf8.elementsEqual(question.utf8)
                    else { return .expired }
                    guard let options = approval["options"] as? [[String: Any]],
                          options.contains(where: { $0["index"] as? Int == index }) else { return .rejected }
                    guard submittedGatewayInstance != instance else { return .expired }
                    submittedGatewayInstance = instance
                    Task {
                        let started = await gw.submitApproval(instance: instance, question: question, index: index)
                        if !started && submittedGatewayInstance == instance { submittedGatewayInstance = nil }
                    }
                    return .submitted
                }
                if sid.hasPrefix(Self.openCodeSessionPrefix) {
                    guard let wait = openCodeWaits[sid]?.first, wait.instance == instance,
                          canAnswerOpenCodeQuestion(sessionId: sid), let row = pushedSessionsById[sid],
                          let live = row.question, live.utf8.elementsEqual(question.utf8) else { return .expired }
                    let selection: [String: Any] = ["type": "select_option", "index": index, "question": question]
                    if wait.kind == "permission" {
                        guard let rid = row.requestId,
                              let decision = OpenCodeDevicePermission.decision(command: selection, question: live)
                        else { return .rejected }
                        handleCommand(["type": "permission_decision", "requestId": rid, "decision": decision])
                    } else {
                        answerOpenCodeQuestion(sessionId: sid, command: selection)
                    }
                    return openCodeWaits[sid]?.first?.sending == true ? .submitted : .rejected
                }
                guard let ask = pendingAskBySession[sid], let rid = ask.gateRequestId,
                      ask.promptInstanceId == instance, let group = ask.activeGroup,
                      group.question.utf8.elementsEqual(question.utf8) else { return .expired }
                return recordAsk(sessionId: sid, ask: ask, rid: rid, command: [
                    "type": "select_option", "question": question, "index": index,
                ])
            }
        }
        decisionHistory[conn.id] = history
        let event: [String: Any] = ["type": "prompt_decision_result", "sessionId": sid,
            "promptInstanceId": instance, "decisionId": id, "status": status.rawValue]
        if let data = event.jsonData { conn.send(data) }
    }

    private func setTaskReader(_ conn: WebSocketConnection, enabled: Bool, refresh: Bool) {
        guard enabled, !conn.isTaskRelay, surfaceNegotiations[conn.id] == nil else {
            taskReaders.remove(conn.id)
            return
        }
        // If the connect burst already ran, do not wait for the next turn.
        guard taskReaders.insert(conn.id).inserted || refresh,
              !externalTasks.snapshot.isEmpty || !assistantRegistry.snapshot.isEmpty,
              let data = frameForClient(buildSessionsListEvent(), conn)?.jsonData else { return }
        conn.send(data)
    }

    private func taskClient(_ conn: WebSocketConnection) -> Bool {
        conn.localIntegrationClient && surfaceNegotiations[conn.id] == nil && !relayHub.contains(conn.id)
    }

    private func removeIntegrations(_ id: UUID) {
        externalTabs.removeValue(forKey: id)
        let removedTask = externalTasks.remove(id)
        if assistantRegistry.remove(id) || removedTask { broadcastSessionsList() }
    }

    private func handleExternalTask(_ cmd: [String: Any], from conn: WebSocketConnection) {
        guard taskClient(conn) else { return }
        if cmd["type"] as? String == "external_task_update" {
            let accepted = externalTasks.update(cmd, owner: conn.id, now: Int64(Self.backgroundNowMs()))
            var ack: [String: Any] = ["type": "external_task_ack", "version": 1, "accepted": accepted]
            if accepted {
                ack["revision"] = cmd["revision"]
                if let provider = cmd["provider"] as? String, ExternalTaskArt.providers[provider]?.tab == true {
                    externalTabs[conn.id] = conn
                }
                broadcastSessionsList()
            }
            if let data = ack.jsonData { conn.send(data) }
        } else if taskReaders.contains(conn.id),
                  let target = externalTasks.target(cmd), let host = externalTabs[target.owner],
                  taskClient(host), let data = target.frame.jsonData {
            host.send(data)
        }
    }

    private func handleWSCommand(_ cmd: [String: Any], from conn: WebSocketConnection) {
        guard !startupStopped, !handoverPreparing, !conn.isDisconnected else { return }
        if let type = cmd["type"] as? String, type == "external_task_update" || type == "external_task_focus" {
            handleExternalTask(cmd, from: conn)
            return
        }
        if cmd["type"] as? String == "client_register" {
            let wasInteractive = taskClient(conn)
            let knownReader = conn.noteTaskClientType(cmd["clientType"] as? String)
            setTaskReader(conn, enabled: knownReader && cmd["surface"] == nil,
                          refresh: wasInteractive && !taskClient(conn))
            if !taskClient(conn) || cmd["surface"] != nil {
                removeIntegrations(conn.id)
            } else if externalTabs.removeValue(forKey: conn.id) != nil && externalTasks.remove(conn.id) {
                broadcastSessionsList()
            }
            handleClientRegister(cmd, from: conn)
            return
        }
        // Relay frames only arrive after the existing WS authentication gate.
        // A negotiated Surface cannot upgrade itself into a relay worker.
        if surfaceNegotiations[conn.id] == nil,
           relayHub.handle(cmd, socket: conn.id, send: { [weak conn] frame in
               if let data = DaemonRelayRules.data(frame) { conn?.send(data) }
           }) {
            if cmd["type"] as? String == "relay_hello", relayHub.contains(conn.id) {
                conn.markTaskRelay()
                taskReaders.remove(conn.id)
                removeIntegrations(conn.id)
            }
            return
        }
        if relayHub.contains(conn.id) { return }
        if let surface = surfaceNegotiations[conn.id] {
            let type = cmd["type"] as? String ?? ""
            let permitted: Bool
            if type == "device_info" {
                permitted = surface.capabilities.contains("device.telemetry")
            } else if let capability = Self.surfaceCapabilityForCommand(cmd) {
                permitted = surface.capabilities.contains(capability)
            } else {
                permitted = false
            }
            guard permitted else {
                let failure: [String: Any] = [
                    "type": "surface_error", "error": "surface_capability_required",
                    "message": "Command \"\(type)\" is outside the negotiated Surface capability set",
                ]
                if let data = failure.jsonData { conn.send(data) }
                return
            }
        }
        if cmd["type"] as? String == "prompt_decision" {
            handlePromptDecision(cmd, from: conn)
            return
        }
        // The catalog is request-scoped and can be large. Reply only on this
        // authenticated requesting socket, never into every ESP32/serial feed.
        if cmd["type"] as? String == "query_session_settings" || cmd["type"] as? String == "set_session_setting" {
            handleSessionSettingsCommand(cmd, from: conn)
            return
        }
        // WiFi-WS ESP32 boards self-identify with a spontaneous `device_info`
        // frame on connect (and re-announce on device_info_request). Capture it
        // so the topology can show WiFi-only boards — Node-daemon parity with
        // `registerWifiEsp32` in bridge/src/daemon-server.ts.
        if cmd["type"] as? String == "device_info" {
            let wasInteractive = taskClient(conn)
            conn.markEsp32()
            removeIntegrations(conn.id)
            handleWifiEsp32DeviceInfo(cmd, from: conn)
            setTaskReader(conn, enabled: (cmd["board"] as? String)?.isEmpty == false, refresh: wasInteractive)
            return
        }
        // WiFi OTA acks/errors from a board mid-transfer — routed by otaId.
        if esp32Ota.handleReply(cmd) {
            return
        }
        // Per-session timeline poll: reply (to this requester only) with the
        // session's recent entries so a device that connected mid-session can fill
        // its Detail view without waiting for live events.
        if cmd["type"] as? String == "query_session_timeline" {
            guard let rawSid = cmd["sessionId"] as? String, !rawSid.isEmpty else { return }
            let since = cmd["since"] as? Double
            Task { @DaemonActor [weak self] in
                guard let self else { return }
                let reply = await self.sessionTimelineReply(rawSid, since: since, board: self.isBoardClient(conn))
                // A board gets the frame size it can take, as in its connect
                // burst; a full 16-row reply could overrun its 4 KB buffer.
                if let data = self.frameForClient(reply, conn)?.jsonData { conn.send(data) }
            }
            return
        }
        handleCommand(cmd)
    }

    // MARK: - Client Connect

    private func handleClientConnect(_ conn: WebSocketConnection) {
        activeWSConnectionIds.insert(conn.id)
        // ISOLATION INVARIANT: this burst suspends repeatedly (the 100 ms
        // pacing sleeps plus timelineStore/usage fetches), and the connection
        // can die — and `handleClientDisconnect` can run to completion — during
        // ANY of them. Every suspension is therefore followed by a
        // `guard !conn.isDisconnected`. If you add an `await` here, add the
        // guard too before touching per-connection state; sends to a dead
        // conn are harmless, but registration writes after one are exactly the
        // leak `handleClientRegister` documents.
        Task { @DaemonActor [weak self] in
            guard let self = self else { return }

            // WiFi-WS ESP32 boards get the lean, serial-style snapshot: each heavy
            // frame shrunk via prepareForSerial (or dropped if not display-
            // forwardable). Re-checked per send because the board's `device_info`
            // self-announce lands during these 100 ms gaps; once cached, this
            // shrinks the payload instead of blasting the full dashboard state that
            // used to overrun the board's buffer and flap the socket.
            @DaemonActor func esp32Shaped(_ event: [String: Any]) -> Data? {
                self.frameForClient(event, conn)?.jsonData
            }

            @DaemonActor func surfaceAllows(_ event: [String: Any]) -> Bool {
                guard let negotiation = self.surfaceNegotiations[conn.id] else { return true }
                let eventType = event["type"] as? String ?? ""
                return Self.surfaceAllowsEvent(negotiation: negotiation, eventType: eventType)
            }

            let connectionEvent: [String: Any] = [
                "type": "connection",
                "status": "connected",
                "sessionId": self.sessionId,
            ]
            if let data = connectionEvent.jsonData { conn.send(data) }

            try? await Task.sleep(for: .milliseconds(100))
            guard !conn.isDisconnected else { return }

            // A Surface offer arrives immediately after the socket opens. The
            // first 100 ms grace preserves legacy connection timing while
            // allowing a portable reader to opt out of the private dashboard
            // burst. Its authoritative content remains HTTP Feed.
            if self.surfaceNegotiations[conn.id]?.profile == "portable-reader/v1" {
                return
            }

            let stateEvent = self.buildFullStateEvent(agentType: self.hubFrameAgentType())
            self.lastStateEvent = stateEvent
            if surfaceAllows(stateEvent), let data = esp32Shaped(stateEvent) { conn.send(data) }

            try? await Task.sleep(for: .milliseconds(100))
            guard !conn.isDisconnected else { return }

            // Sessions list
            let sessionsEvent = self.buildSessionsListEvent()
            if surfaceAllows(sessionsEvent), let data = esp32Shaped(sessionsEvent) { conn.send(data) }

            try? await Task.sleep(for: .milliseconds(100))
            guard !conn.isDisconnected else { return }

            // Current display state. Only the sleep/wake *edge* broadcasts this,
            // so without it a client that connects while the host is asleep
            // renders at full brightness until the next edge, and one that missed
            // the wake edge stays blank indefinitely. The serial path has always
            // carried it in its initial set (SerialEventSnapshot.initialEvents);
            // the WS burst did not. Node sends it on connect for the same reason.
            let displayEvent = self.serialEventSnapshot.currentDisplayStateEvent()
            if surfaceAllows(displayEvent), let data = esp32Shaped(displayEvent) { conn.send(data) }

            try? await Task.sleep(for: .milliseconds(100))
            guard !conn.isDisconnected else { return }

            // Timeline history snapshot — dashboards only. Node-daemon parity
            // (bridge-core's connect burst always pushes `timeline_history`,
            // empty included, because clients REPLACE their local store on it).
            // Without this an Android dashboard attached to the Swift daemon (a)
            // started with an empty timeline and (b) never flipped its
            // "receivingBridgeTimeline" suppression flag, so its client-side
            // StateTimelineGenerator kept fabricating "Connected"/"Prompt
            // sent"/tool rows that no Apple surface shows. ESP32 display boards
            // are skipped: they match the USB-serial initial set
            // (state/usage/sessions/display), which never includes a 100-entry
            // timeline dump — the largest single frame and the one that most
            // reliably overran their buffer and flapped the socket.
            //
            // The board test is `isEsp32` (tagged from the upgrade URL), NOT
            // "has it registered yet": a board announces device_info only after
            // its WS opens, so it is still unregistered when this step runs
            // ~300 ms into the burst. Keying the branch on registration sent
            // those boards the raw 100-entry dump (measured: 115 KB — 28× the
            // 4 KB line buffer), which killed the socket BEFORE the announce
            // arrived; the board then reconnected, lost the race again, and
            // never once reached the registered branch. That self-perpetuating
            // loop is the round_amoled 5-second flap.
            if self.cachedWifiEsp32[conn.id] == nil && !conn.isEsp32 {
                let recentEntries = await self.timelineStore.getRecent(100)
                let historyEvent: [String: Any] = [
                    "type": "timeline_history",
                    "entries": recentEntries.map { Self.daemonTimelineEntryDict($0) },
                ]
                if surfaceAllows(historyEvent), let data = historyEvent.jsonData { conn.send(data) }

                try? await Task.sleep(for: .milliseconds(100))
                guard !conn.isDisconnected else { return }
            } else {
                // ESP32 display board: give it the SHRUNK history
                // (prepareForSerial caps entries to the 64-row firmware ring and
                // byte-caps raw/detail) so its cards/ticker are meaningful right
                // after (re)connect instead of waiting for the next milestone.
                let historyEvent: [String: Any] = [
                    "type": "timeline_history",
                    "entries": self.recentTimelineForBoards,
                ]
                if surfaceAllows(historyEvent), let data = esp32Shaped(historyEvent) { conn.send(data) }

                try? await Task.sleep(for: .milliseconds(100))
                guard !conn.isDisconnected else { return }
            }

            // Usage
            let usageEvent = self.buildUsageEvent()
            if let ue = usageEvent, surfaceAllows(ue), let data = esp32Shaped(ue) { conn.send(data) }

            // Fetch usage if stale
            if self.cachedApiUsage == nil || Date().timeIntervalSince(self.lastApiFetchTime) > 300 {
                await self.fetchUsageRelayed()
            }
        }
    }

    /// Evict per-connection caches the moment the WS closes. Today the
    /// only such cache is the Stream Deck plugin's `client_register`
    /// roster — without this the row would survive until
    /// `evictStaleClientRegistrations` (120 s TTL) catches up. The TTL
    /// stays as the safety net for kill -9 / OS crash cases where the
    /// close frame never arrives.
    private func handleClientDisconnect(_ conn: WebSocketConnection) {
        relayHub.drop(conn.id)
        decisionHistory.removeValue(forKey: conn.id)
        activeWSConnectionIds.remove(conn.id)
        taskReaders.remove(conn.id)
        surfaceNegotiations.removeValue(forKey: conn.id)
        removeIntegrations(conn.id)
        if let sd = cachedStreamDeck, sd.connectionId == conn.id {
            cachedStreamDeck = nil
            DaemonLogger.shared.debug("Daemon", "Evicted streamdeck registration: WS closed")
            scheduleStateBroadcast()
        }
        if cachedEinkDevices.removeValue(forKey: conn.id) != nil {
            DaemonLogger.shared.debug("Daemon", "Evicted eink-device registration: WS closed")
            scheduleStateBroadcast()
        }
        if cachedAndroidDashboards.removeValue(forKey: conn.id) != nil {
            DaemonLogger.shared.debug("Daemon", "Evicted android-dashboard registration: WS closed")
            scheduleStateBroadcast()
        }
        if cachedTuiDashboards.removeValue(forKey: conn.id) != nil {
            DaemonLogger.shared.debug("Daemon", "Evicted tui registration: WS closed")
            scheduleStateBroadcast()
        }
        wifiEsp32Conns.removeValue(forKey: conn.id)
        if let removed = cachedWifiEsp32.removeValue(forKey: conn.id),
           let dev = removed.devices.first {
            // Flap damping: a board reopens its socket ~3 s after FIN, so do
            // NOT broadcast "board gone" here. Schedule a grace-window eviction
            // that a reconnect cancels — steady flapping stays silent, and only
            // a board that stays gone actually drops off the topology.
            let board = dev["board"] as? String ?? ""
            let identity = wifiEsp32Identity(board: board, ip: dev["ip"] as? String)
            if !wifiEsp32IdentityPresent(identity) {
                pendingWifiEsp32Evictions[identity]?.cancel()
                pendingWifiEsp32Evictions[identity] = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(Self.wifiEsp32EvictGrace))
                    guard !Task.isCancelled, let self else { return }
                    self.pendingWifiEsp32Evictions[identity] = nil
                    guard !self.wifiEsp32IdentityPresent(identity) else { return }
                    DaemonLogger.shared.debug("Daemon", "Evicted wifi-esp32 registration (board gone): \(identity)")
                    self.scheduleStateBroadcast()
                }
            }
        }
        if ulanziPluginConnectionIds.remove(conn.id) != nil {
            if ulanziPluginConnectionIds.isEmpty {
                DaemonLogger.shared.debug("Daemon", "Ulanzi plugin disconnected — D200H offline")
            }
            broadcastStateUpdate()
        }
    }

    // MARK: - Session push (from CLI session bridges via WS)

    /// Register a CLI session bridge's advertised identity. The session
    /// bridge lives outside the sandbox (Node process, `~/.agentdeck` world)
    /// and the sandbox blocks the Swift daemon from reading its sessions.json;
    /// this WS-pushed registration is the sole discovery path. Duplicate
    /// registrations for the same `sessionId` just update the existing entry
    /// (idempotent — session bridges re-register on WS reconnect).
    private func handleSessionPushRegister(_ cmd: [String: Any]) {
        guard let sessionId = cmd["sessionId"] as? String,
              let port = cmd["port"] as? Int else {
            DaemonLogger.shared.debug("Daemon", "session_push_register missing sessionId or port: \(cmd)")
            return
        }
        let agentType = cmd["agentType"] as? String
        let projectName = cmd["projectName"] as? String ?? ""
        // Dict-payload coercion: JSON-derived dicts hold NSNumber, tests may
        // hold native Int.
        let weight = (cmd["weight"] as? NSNumber)?.intValue ?? cmd["weight"] as? Int
        let entry = Self.mergedPushRegisterEntry(
            existing: pushedSessionsById[sessionId],
            sessionId: sessionId,
            port: port,
            agentType: agentType,
            projectName: projectName,
            weight: weight
        )
        evictCodexAnonymousIfNeeded(forIncomingSid: sessionId, agentType: entry.agentType)
        pushedSessionsById[sessionId] = entry
        DaemonLogger.shared.debug("Daemon", "session_push_register: \(sessionId) port=\(port) agent=\(agentType ?? "?")")

        // Merge into cachedSessions immediately so the next sessions_list
        // broadcast reflects the new session without waiting for a probe tick.
        upsertIntoCachedSessions(entry)
        broadcastSessionsList()
    }

    /// Update state/modelName for a previously-registered push session.
    /// Silently ignored when the sessionId isn't known — session bridges
    /// race the initial register vs first state event and push_state may
    /// arrive before the first register.
    private func handleSessionPushState(_ cmd: [String: Any]) {
        guard let sessionId = cmd["sessionId"] as? String else { return }
        guard var entry = pushedSessionsById[sessionId] else {
            DaemonLogger.shared.debug("Daemon", "session_push_state: unknown sessionId \(sessionId)")
            return
        }
        // Recreate-for-projectName FIRST (the struct's `projectName` is a
        // `let`), THEN apply the per-push fields. The old order applied the
        // fields first and the recreate silently dropped them — every push
        // that carried a projectName wiped state/modelName/effortLevel.
        if let projectName = cmd["projectName"] as? String, !projectName.isEmpty,
           projectName != entry.projectName {
            entry = DaemonSessionEntry(
                id: entry.id,
                port: entry.port,
                pid: entry.pid,
                projectName: projectName,
                agentType: entry.agentType,
                tmuxSession: entry.tmuxSession,
                tty: entry.tty,
                parentTty: entry.parentTty,
                startedAt: entry.startedAt,
                weight: entry.weight  // carry the --weight pin through the recreate
            )
        }
        if let state = cmd["state"] as? String { entry.state = state }
        if let modelName = cmd["modelName"] as? String { entry.modelName = modelName }
        if let effortLevel = cmd["effortLevel"] as? String { entry.effortLevel = effortLevel }
        if let permissionMode = cmd["permissionMode"] as? String { entry.permissionMode = permissionMode }
        evictCodexAnonymousIfNeeded(forIncomingSid: sessionId, agentType: entry.agentType)
        pushedSessionsById[sessionId] = entry

        upsertIntoCachedSessions(entry)
        broadcastSessionsList()
    }

    /// Insert-or-update a session entry in `cachedSessions`, preserving sort
    /// order. Used by both `handleSessionPushRegister` and `handleSessionPushState`.
    private func upsertIntoCachedSessions(_ entry: DaemonSessionEntry) {
        // Order-pin overlay (#273) lands here so a hook-minted observed row
        // (session_start → this path) carries its pin immediately instead of
        // waiting for the next refreshSessions pass. Precedence per the store:
        // observed rows without their own weight only.
        let pinned = sessionOrderStore.apply(to: entry)
        cachedSessions.removeAll { $0.id == pinned.id }
        cachedSessions.append(pinned)
        cachedSessions = DashboardDataRules.sortSessions(cachedSessions)
    }

    // MARK: - Session order pins (#273)

    private func configureRecovery(_ data: Data?) async -> HTTPServer.HTTPResponse {
        guard !rejectsMutations else { return .json(["error": "recovery_unavailable"], status: 503) }
        do {
            guard let data, data.count <= 4096,
                  let body = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let enabled = body["enabled"] as? NSNumber, CFGetTypeID(enabled) == CFBooleanGetTypeID() else {
                return .json(["error": "invalid_recovery_configuration"], status: 400)
            }
            if enabled.boolValue {
                guard let grant = try await MainActor.run(body: { try RecoveryFolderSettings.shared.directory(requireConsent: false) }),
                      body["path"] as? String == grant.path, !rejectsMutations else { return .json(["error": "folder_consent_required"], status: 403) }
                let next = try DaemonRecoverySession(shared: grant, directory: AgentDeckPaths.baseDirectory)
                let store = try DaemonCheckpointStore(directory: AgentDeckPaths.baseDirectory, pocket: pocketAutonomy, configuration: configurationStore, recovery: next)
                recoveryDirectory = grant; recoverySession = next; checkpointStore = store
                surfaceOutboxLedger.removeAll(); surfaceOutboxOrder.removeAll()
                for receipt in store.restoredReceipts { surfaceOutboxLedger[receipt.key] = ["status": receipt.status]; surfaceOutboxOrder.append(receipt.key) }
                try writeRecoveryConsent(grant, enabled: true)
            } else {
                if let recoveryDirectory { try writeRecoveryConsent(recoveryDirectory, enabled: false) }
                recoveryDirectory = nil; recoverySession = nil; checkpointStore = nil
            }
            _ = try checkpointPayload()
            await pixooModule?.reloadFromSettingsExternal(); broadcastSessionsList()
            return .json(["enabled": recoverySession != nil])
        } catch { return .json(["error": "recovery_unavailable"], status: 503) }
    }
    private func writeRecoveryConsent(_ directory: URL, enabled: Bool) throws {
        guard let head = try DaemonRecoveryStore(directory: directory).load() else { throw DaemonRecoveryStore.Failure.invalid }
        try JSONSerialization.data(withJSONObject: ["version": DaemonParityRules.recoveryVersion, "enabled": enabled, "store": head.store])
            .write(to: directory.appendingPathComponent(DaemonParityRules.recoveryConsentFile), options: .atomic)
    }

    private func pixooConfigurationResponse() -> HTTPServer.HTTPResponse {
        do {
            try ensureCheckpoint()
            let value = try configurationStore.pixoo()
            let raw = try JSONSerialization.jsonObject(with: DaemonConfigurationRules.data(value))
            return .json(["configuration": raw, "revision": value.revision])
        } catch { return .json(["error": "configuration_unavailable"], status: 503) }
    }
    private func updatePixooConfiguration(_ data: Data?) async -> HTTPServer.HTTPResponse {
        guard !rejectsMutations else { return .json(["error": "configuration_unavailable"], status: 503) }
        do {
            _ = try checkpointPayload()
            guard let data, data.count <= DaemonParityRules.configurationMaxBodyBytes,
                  let body = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .json(["error": "invalid_pixoo_configuration"], status: 400) }
            let current = try configurationStore.pixoo()
            guard body["revision"] as? String == current.revision else { return .json(["error": "configuration_changed"], status: 409) }
            guard let value = try? DaemonConfigurationRules.pixoo(body["configuration"]) else { return .json(["error": "invalid_pixoo_configuration"], status: 400) }
            try configurationStore.save(value)
            _ = try checkpointPayload()
            await pixooModule?.reloadFromSettingsExternal()
            return pixooConfigurationResponse()
        } catch { return .json(["error": "configuration_unavailable"], status: 503) }
    }

    /// `GET /sessions/order` payload — identical shape to the Node daemon.
    /// Boxed in `SendableDict` to cross the actor boundary into the
    /// @concurrent route closure (Swift 6: `[String: Any]` is not Sendable).
    private func sessionOrderListPayload() -> SendableDict {
        SendableDict(["pins": sessionOrderStore.list()])
    }

    /// `POST /sessions/order` mutation. Response bodies mirror the Node
    /// daemon exactly — the `agentdeck order` CLI posts to whichever daemon
    /// owns the port and must not care which implementation answered.
    /// The body is `SendableDict`-boxed for the same actor-crossing reason.
    private func handleSessionOrderMutation(
        sessionId: String?, weight: Any?, clear: Bool
    ) -> (body: SendableDict, status: Int) {
        guard !rejectsMutations else { return (SendableDict(["error": "configuration unavailable"]), 503) }
        do { _ = try checkpointPayload() } catch { return (SendableDict(["error": "configuration unavailable"]), 503) }
        guard let rawId = sessionId?.trimmingCharacters(in: .whitespaces), !rawId.isEmpty else {
            return (SendableDict(["error": "sessionId required"]), 400)
        }
        // Same semantics as the Node route: explicit clear, JSON null, or a
        // (valid) weight of 0 all mean "remove the pin" — 0 is the default
        // sort band, so pinning it is a no-op spelled as a clear.
        let wantsClear = clear || weight is NSNull || SessionOrderRules.parseWeight(weight) == 0
        var parsedWeight: Int? = nil
        if !wantsClear {
            parsedWeight = SessionOrderRules.parseWeight(weight)
            if parsedWeight == nil {
                return (SendableDict([
                    "error": "weight must be an integer between \(SessionWeightRules.min) and \(SessionWeightRules.max) (or clear it with weight 0)",
                ]), 400)
            }
        }
        // Resolve against the observed rows the dashboards actually show.
        let observedIds = cachedSessions.filter { $0.controlMode == "observed" }.map(\.id)
        switch SessionOrderRules.resolveTarget(rawId, knownIds: observedIds) {
        case .ambiguous(let candidates):
            return (SendableDict([
                "error": "session id prefix is ambiguous — it matches \(candidates.count) live sessions",
                "matches": candidates,
            ]), 400)
        case .resolved(let id):
            guard (try? DaemonConfigurationRules.parse(["version": 1, "pins": [["id": ObservedAgentRules.rawSessionId(id), "weight": 1, "updatedAt": 0, "lastSeenAt": 0]], "pixoo": ["devices": [], "autoDiscover": false]])) != nil else { return (SendableDict(["error": "sessionId invalid"]), 400) }
            if wantsClear {
                let had = sessionOrderStore.clear(id)
                do { try sessionOrderStore.persistNow(); _ = try checkpointPayload() } catch { return (SendableDict(["error": "configuration unavailable"]), 503) }
                broadcastSessionsList()
                return (SendableDict(["cleared": true, "hadPin": had, "sessionId": id]), 200)
            }
            // parsedWeight is non-nil here: the !wantsClear branch above
            // already rejected everything parseWeight could not handle.
            let applied = sessionOrderStore.set(id, weight: parsedWeight ?? 0)
            do { try sessionOrderStore.persistNow(); _ = try checkpointPayload() } catch { return (SendableDict(["error": "configuration unavailable"]), 503) }
            broadcastSessionsList()
            return (SendableDict(["sessionId": id, "weight": applied ?? 0]), 200)
        }
    }

    /// Drop every per-session map entry keyed on `sessionId`. Mirrors the
    /// `session_end` cleanup so the anonymous-OTel evict path leaves no
    /// stale `processing`-touched / chat-topic / current-tool residue
    /// behind. Caller decides whether to broadcast.
    private func purgeCodexSessionState(_ sessionId: String) {
        ciWaits.forget(ObservedAgentRules.rawSessionId(sessionId))
        pushedSessionsById.removeValue(forKey: sessionId)
        cachedSessions.removeAll { $0.id == sessionId }
        codexProcessingTouchedAtBySession.removeValue(forKey: sessionId)
        lastTerminalCodexEventBySession.removeValue(forKey: sessionId)
        codexTerminalTombstoneBySession.removeValue(forKey: sessionId)
        codexInteractiveSessionIds.remove(sessionId)
        codexProjectNameBySession.removeValue(forKey: sessionId)
        clearCodexTurnAnchor(sid: sessionId)
        codexOtelTurnIdBySession.removeValue(forKey: sessionId)
        codexOtelSynthesizedSessionIds.remove(sessionId)
        codexLastPromptTopicBySession.removeValue(forKey: sessionId)
        codexCurrentToolBySession.removeValue(forKey: sessionId)
        lastHookAtByPushedSession.removeValue(forKey: sessionId)
    }

    /// Merge one `session_push_register` frame into the (optional) existing
    /// entry for that session. This is the sole discovery path for a Node CLI
    /// session's identity — the sandbox blocks reading its sessions.json — so
    /// every field the frame can carry must survive re-registration.
    ///
    /// Weight rule (mirrors the repo's wire-optional-field convention):
    /// explicit value > absent > retain. A frame that carries `weight` updates
    /// it — including an explicit 0, which is how a pin is reset; a frame
    /// without the key (legacy sender) preserves the existing entry's weight.
    /// Values clamp to the documented range at this ingestion boundary.
    /// `nonisolated` so XCTest can exercise the Node-session → Swift-daemon
    /// register shape directly.
    nonisolated static func mergedPushRegisterEntry(
        existing: DaemonSessionEntry?,
        sessionId: String,
        port: Int,
        agentType: String?,
        projectName: String,
        weight: Int?
    ) -> DaemonSessionEntry {
        var entry = existing ?? DaemonSessionEntry(
            id: sessionId,
            port: port,
            pid: 0, // CLI does not send pid; liveness is inferred from /health probes
            projectName: projectName,
            agentType: agentType,
            tmuxSession: nil,
            tty: nil,
            parentTty: nil,
            startedAt: nil
        )
        // Update mutable fields on re-register (port drift, agent type change).
        if entry.port != port || entry.agentType != agentType || entry.projectName != projectName {
            entry = DaemonSessionEntry(
                id: sessionId,
                port: port,
                pid: 0,
                projectName: projectName,
                agentType: agentType,
                tmuxSession: entry.tmuxSession,
                tty: entry.tty,
                parentTty: entry.parentTty,
                startedAt: entry.startedAt,
                weight: entry.weight
            )
        }
        if let weight { entry.weight = SessionWeightRules.clamp(weight) }
        return entry
    }

    /// Returns true when at least one real (non-anonymous) Codex session is
    /// being tracked. `nonisolated` so XCTest can call it directly without
    /// hopping onto the main actor.
    nonisolated static func hasRealCodexSession(in entries: [String: DaemonSessionEntry]) -> Bool {
        for (sid, entry) in entries {
            if sid == codexAnonymousOtelSessionId { continue }
            if entry.agentType == codexCliAgentType || entry.agentType == codexAppAgentType { return true }
        }
        return false
    }

    /// Drop the OTel anonymous placeholder (`codex:otel-active`) only when a
    /// real-thread-id Codex App entry is about to be inserted. CLI hook
    /// sessions are a different source and must coexist with the Codex App
    /// observation row.
    private func evictCodexAnonymousIfNeeded(forIncomingSid sid: String, agentType: String?) {
        guard agentType == Self.codexAppAgentType else { return }
        guard sid != Self.codexAnonymousOtelSessionId else { return }
        guard pushedSessionsById[Self.codexAnonymousOtelSessionId] != nil else { return }
        purgeCodexSessionState(Self.codexAnonymousOtelSessionId)
    }

    // MARK: - Commands

    /// ISOLATION INVARIANT: this function must stay SYNCHRONOUS.
    ///
    /// The "must run BEFORE …" comments below describe straight-line control
    /// flow with early returns, not async ordering — their atomicity is free
    /// only as long as no suspension point exists between the interception
    /// branches and the gateway-consume block at the bottom. Adding an `await`
    /// anywhere in this function reopens the race where the OpenClaw adapter
    /// swallows a command that was meant for a session bridge or an observed
    /// Claude session. If a branch needs async work, hand it to a `Task` rather
    /// than making this function `async`.
    /// Device clients with narrow id buffers (ESP32 `SessionInfo.id[32]`) echo
    /// back session ids truncated by prepareForSerial's 31-char cap — observed
    /// ids (`observed:claude:<uuid>`, 52 chars) always exceed it, so an
    /// exact-match lookup silently dropped their commands. Restore the full id
    /// by unique-prefix match against the known roster; an ambiguous prefix
    /// stays as-is rather than guessing. Node twin:
    /// `bridge/src/session-id-resolve.ts` (`resolveSessionIdPrefix`).
    private func resolveDeviceSessionId(_ raw: String) -> String {
        guard !raw.isEmpty else { return raw }
        var known = Set<String>(["openclaw-gateway"])
        known.formUnion(pushedSessionsById.keys)
        known.formUnion(cachedSessions.map { $0.id })
        known.formUnion(relayHub.allKnownIds)
        if known.contains(raw) { return raw }
        let matches = known.filter { $0.hasPrefix(raw) }
        return matches.count == 1 ? matches[matches.startIndex] : raw
    }

    /// The reply to a `query_session_timeline`, for whichever transport asked:
    /// a WebSocket client, or a board on USB through the serial handler.
    private func sessionTimelineReply(_ rawSid: String, since: Double?, board: Bool) async -> [String: Any] {
        let sid = resolveDeviceSessionId(rawSid)
        let entries = await timelineStore.historyForSession(sid, since: since)
        return Self.sessionTimelineReplyFrame(requested: rawSid, resolved: sid, board: board,
                                              entries: entries.map { claudeCodeEntryDict($0) })
    }

    /// A board gets back the id it SENT. It matches the reply against that id
    /// (the T-Embed knob `strcmp`s its `scrubSessionId[32]`), and board ids
    /// arrive cut to 31 bytes, so echoing the resolved 36-char UUID or 52-char
    /// observed id made it discard every reply. Board shaping trims the rows
    /// before its byte budget. Node parity: `buildSessionTimelineReply`.
    nonisolated static func sessionTimelineReplyFrame(
        requested: String, resolved: String, board: Bool, entries: [[String: Any]]
    ) -> [String: Any] {
        ["type": "timeline_history", "sessionId": board ? requested : resolved, "entries": entries]
    }

    private func isBoardClient(_ conn: WebSocketConnection) -> Bool {
        cachedWifiEsp32[conn.id] != nil || conn.isEsp32
    }

    /// A frame addressed to one WebSocket client: a board gets the serial-size
    /// frame (or nil, for an event it never displays), anything else the frame
    /// as built.
    private func frameForClient(_ event: [String: Any], _ conn: WebSocketConnection) -> [String: Any]? {
        let privateReader = taskReaders.contains(conn.id)
            && surfaceNegotiations[conn.id] == nil && !relayHub.contains(conn.id)
        let event = privateReader ? event : DeckAssistantRegistry.forSurface(event)
        guard let reg = cachedWifiEsp32[conn.id] else {
            // Not registered yet — but a board tagged in its upgrade
            // URL is still an ESP32: shape (or drop) from frame zero.
            // The unshaped full-state frame used to land here when the
            // burst won the race against the board's device_info and
            // choked its 4 KB line buffer into a reconnect loop.
            if conn.isEsp32 { return ESP32Serial.wifiEsp32Forward(event, deviceInfo: nil) }
            return conn.localIntegrationClient ? event : DeckAssistantRegistry.forRemoteDashboard(event)
        }
        return ESP32Serial.wifiEsp32Forward(event, deviceInfo: ESP32Serial.wifiDeviceInfo(reg.devices.first))
    }

    private func handleCommand(_ cmd: [String: Any]) {
        guard !startupStopped, !handoverPreparing else { return }
        guard let type = cmd["type"] as? String else { return }
        DaemonLogger.shared.debug("Daemon", "cmd: \(type)")
        // Normalize a device-truncated sessionId ONCE at the entry point so
        // every downstream branch (session_command, select_option,
        // focus_session, review_run, observed steering) sees the full id.
        var cmd = cmd
        if let rawSid = cmd["sessionId"] as? String, !rawSid.isEmpty {
            cmd["sessionId"] = resolveDeviceSessionId(rawSid)
        }

        // Resolve relay ownership before any local/gateway fallback. A stale
        // remote focus is consumed rather than steering a local focused agent.
        if relayHub.route(cmd, focused: userFocusedSessionId, local: cachedSessions.map { sessionToDict($0) }) { return }
        let localControlIds = Set(cachedSessions.map { $0.id }).union(pushedSessionsById.keys)
        if DaemonRelayRules.rejectsLocalFallback(cmd, focused: userFocusedSessionId, local: localControlIds) { return }

        // Host push-to-talk is the daemon's own capability (host mic +
        // speakers) — claim it before any adapter/gateway routing, mirroring
        // the Node daemon's interception in handleDeviceCommand.
        if type == "voice" {
            handleHostVoicePtt(cmd)
            return
        }

        // Session bridge self-registration — must run BEFORE the gateway
        // adapter dispatch so that a gateway-driven mode doesn't swallow
        // the push. Mirrors the `onRawMessage` interception used by the
        // Node daemon in `bridge/src/daemon-server.ts`.
        if type == "session_push_register" {
            handleSessionPushRegister(cmd)
            return
        }
        if type == "session_push_state" {
            handleSessionPushState(cmd)
            return
        }

        // Permission decision: FIRST try the observed-session PreToolUse gate
        // (ObservedSteering, reinstated 2026-07 with precision guards); when
        // the requestId isn't a held gate, fall back to the OpenClaw
        // exec-approval path.
        if type == "permission_decision" {
            guard let requestId = cmd["requestId"] as? String,
                  let decision = cmd["decision"] as? String,
                  decision == "allow" || decision == "deny" else { return }
            // OpenCode permission ("ocperm:<rawSid>:<permissionID>"): route
            // through the observer-plugin queue. Once it is queued, clear the
            // row optimistically so devices drop the gate without waiting for
            // permission.replied. A full queue dropped the answer, so the row
            // keeps its prompt and devices are re-armed to answer again (#618).
            if requestId.hasPrefix("ocperm:") {
                let rest = requestId.dropFirst("ocperm:".count)
                if let sep = rest.firstIndex(of: ":") {
                    let rawSid = String(rest[rest.startIndex..<sep])
                    let permId = String(rest[rest.index(after: sep)...])
                    let rowId = Self.openCodeSessionPrefix + rawSid
                    guard !rawSid.isEmpty, !permId.isEmpty,
                          pushedSessionsById[rowId]?.requestId == requestId,
                          canAnswerOpenCodeQuestion(sessionId: rowId),
                          let wait = openCodeWaits[rowId]?.first, wait.kind == "permission", wait.id == permId else { return }
                    openCodeWaits[rowId]?.markSending(id: permId)
                    broadcastSessionsList()
                    Task {
                        let queued = await OpenCodeCommandQueue.shared.enqueue(
                            sessionId: rawSid,
                            command: .init(type: "permission_respond", text: nil,
                                           permissionId: permId, response: decision))
                        guard openCodeWaits[rowId]?.first?.instance == wait.instance else { return }
                        guard queued else {
                            openCodeWaits[rowId]?.consume(event: "opencode_permission_asked", id: permId,
                                title: wait.title, answerable: wait.answerable, replyFailed: true)
                            DaemonLogger.shared.info(
                                "[OpenCode] permission \(requestId) not queued: command queue full")
                            broadcastSessionsList()
                            return
                        }
                        if let entry = Self.openCodeRowAfterQueuedPermission(
                            pushedSessionsById[rowId], requestId: requestId) {
                            pushedSessionsById[rowId] = entry
                            upsertIntoCachedSessions(entry)
                            broadcastSessionsList()
                        }
                    }
                }
                return
            }
            let gw = gatewayAdapter
            Task {
                if await ObservedSteering.shared.resolveGate(requestId: requestId, decision: decision) != nil {
                    return // held route handler resumes + clears the overlay
                }
                // Only the OpenClaw approval this id names. Falling through on
                // any id resolved whichever approval was up — so a late press
                // for an answered Codex hold or Claude gate approved it.
                if let gw, await gw.resolvePendingApproval(requestId: requestId, decision: decision) {
                    return
                }
                DaemonLogger.shared.info("permission_decision: no gate or approval for request \(requestId), nothing resolved")
            }
            return
        }

        // Peripheral primitive from a sensor-bearing board (t_embed NFC etc.):
        // log + relay to dashboard clients (Node parity; boards never get it
        // back — peripheral_event is not display-forwardable).
        if type == "peripheral_event" {
            let kind = cmd["kind"] as? String ?? "?"
            let detail = (cmd["uid"] as? String) ?? (cmd["code"] as? String) ?? ""
            DaemonLogger.shared.debug("Daemon", "peripheral_event: \(kind) \(detail)")
            broadcastRaw(cmd)
            return
        }

        // Independent on-demand review (REVIEW deck button). Judges the
        // session's TRAJECTORY with Apple Intelligence — no git, no cwd
        // access, no agent control, so every session type qualifies. Must
        // also run before the gateway-consume block below.
        if type == "review_run" {
            if let sessionId = cmd["sessionId"] as? String, !sessionId.isEmpty {
                handleReviewRun(sessionId: sessionId)
            }
            return
        }

        // Observed-Claude session_command: steer through hook primitives
        // (soft STOP / turn-end queue / gate resolution). Must run BEFORE the
        // gateway block below — when the OpenClaw adapter is alive it consumes
        // or swallows everything except a small passlist, and these commands
        // must reach the observed session, not OpenClaw.
        if type == "session_command",
           let sessionId = cmd["sessionId"] as? String,
           let innerCommand = cmd["command"] as? [String: Any],
           let target = pushedSessionsById[sessionId],
           target.controlMode == "observed", target.agentType == "claude-code" {
            handleObservedClaudeCommand(sessionId: sessionId, command: innerCommand)
            return
        }

        // Observed OpenCode session_command: steer directly through the
        // observer plugin's command queue (immediate abort / prompt
        // injection via the in-process SDK). Queue key = raw OpenCode
        // session id (hook rows use it bare; observer rows carry the
        // "opencode:" prefix).
        if type == "session_command",
           let sessionId = cmd["sessionId"] as? String,
           let innerCommand = cmd["command"] as? [String: Any],
           let target = pushedSessionsById[sessionId],
           target.controlMode == "observed", target.agentType == "opencode" {
            let rawSid = sessionId.hasPrefix(Self.openCodeSessionPrefix)
                ? String(sessionId.dropFirst(Self.openCodeSessionPrefix.count))
                : sessionId
            let innerType = innerCommand["type"] as? String ?? ""
            let text = innerCommand["text"] as? String
            if innerType == "select_option", openCodeWaits[sessionId]?.first?.kind == "question" {
                answerOpenCodeQuestion(sessionId: sessionId, command: innerCommand)
                return
            }
            // respond/select_option answer a pending permission gate
            // (requestId "ocperm:<rawSid>:<permissionID>" on the row).
            if innerType == "respond" || innerType == "select_option",
               let rid = target.requestId, rid.hasPrefix("ocperm:") {
                let decision: String
                if innerType == "select_option" {
                    guard let value = OpenCodeDevicePermission.decision(command: innerCommand, question: target.question) else { return }
                    decision = value
                } else {
                    let value = ((innerCommand["value"] as? String) ?? "").lowercased()
                    guard ["y", "yes", "n", "no"].contains(value) else { return }
                    decision = ["y", "yes"].contains(value) ? "allow" : "deny"
                }
                handleCommand([
                    "type": "permission_decision",
                    "requestId": rid,
                    "decision": decision,
                ])
                return
            }
            Task {
                if innerType == "interrupt" || innerType == "escape" {
                    await OpenCodeCommandQueue.shared.enqueue(
                        sessionId: rawSid, command: .init(type: "interrupt", text: nil))
                } else if innerType == "send_prompt", let text, !text.isEmpty {
                    await OpenCodeCommandQueue.shared.enqueue(
                        sessionId: rawSid, command: .init(type: "send_prompt", text: text))
                }
            }
            return
        }

        if type == "select_option", let sid = (cmd["sessionId"] as? String) ?? userFocusedSessionId,
           openCodeWaits[sid]?.first?.kind == "question" {
            answerOpenCodeQuestion(sessionId: sid, command: cmd)
            return
        }

        // Observed Codex: a deck's Allow / Deny keys answer a held approval
        // with an option press on the session — inside session_command (the
        // Stream Deck) or bare with its sessionId (multi-up panels) — never
        // with permission_decision. Ahead of the focused-session fallback
        // below, which hands a bare press to a focused Claude session. With no
        // hold open the routes below take the command as before.
        if let sessionId = cmd["sessionId"] as? String {
            let press: [String: Any]? = type == "session_command" ? cmd["command"] as? [String: Any]
                : type == "select_option" ? cmd : nil
            if let press, answerCodexApproval(sessionId: sessionId, command: press) { return }
        }

        // `client_register` is intercepted in `handleWSCommand` (it needs
        // the originating WS connection identity for close-driven eviction).
        // Module callers (ADB, D200H) never send it.

        // Session-scoped commands are NEVER OpenClaw's to consume: a device
        // answering a named session (select_option{sessionId}) must reach the
        // session routing below — the gateway swallowing it as an
        // exec-approval ate device taps. Node parity: bridge/src/daemon-server.ts.
        let sessionScopedCmd: Bool = {
            guard let sid = cmd["sessionId"] as? String else { return false }
            return !sid.isEmpty && sid != "openclaw-gateway"
        }()

        // The OpenClaw row's session_command carries its command wrapped. The
        // gateway block below consumes only bare commands and returned on the
        // wrapper, so a deck prompt or dictation aimed at the Gateway row was
        // dropped without a trace. Unwrap it for the Gateway (Node parity:
        // bridge/src/daemon-server.ts hands the inner command to the adapter).
        if type == "session_command",
           (cmd["sessionId"] as? String) == PromptDelivery.gatewaySessionId {
            guard var inner = cmd["command"] as? [String: Any], gatewayAdapter != nil else {
                DaemonLogger.shared.info(
                    "session_command -> \(PromptDelivery.gatewaySessionId) not delivered (gateway_unavailable)")
                return
            }
            // A bare command must not name a session, or it would be routed
            // back here as session-scoped instead of to the Gateway.
            inner.removeValue(forKey: "sessionId")
            handleCommand(inner)
            return
        }

        // Agent-native setting switches (#463) are answered here, never
        // consumed by the gateway's generic command block below.
        if type == "query_session_settings" || type == "set_session_setting" {
            // These commands require a requesting WS identity. Module callers
            // cannot initiate a settings write or receive the large catalog.
            return
        }

        // Gateway adapter handles command if alive
        if !sessionScopedCmd, let gw = gatewayAdapter {
            let cmdBox = SendableDict(cmd)
            switch type {
            // Device presses carry an option index or a shortcut, never a
            // Gateway decision — forwarding the raw command as RPC params (which
            // this did) sent `{type:"respond", value:"y"}` and no `decision` at
            // all, so the Gateway rejected it and the approval stayed pending.
            case "respond": Task { await gw.resolvePendingApproval(command: cmdBox.value) }
                _ = stateMachine.transition(trigger: "user_response", source: .user); broadcastStateUpdate()
            case "interrupt": Task { await gw.sendRPC(method: "chat.abort", params: [:]) }
                _ = stateMachine.transition(trigger: "interrupt", source: .user); broadcastStateUpdate()
            case "select_option": Task { await gw.resolvePendingApproval(command: cmdBox.value) }
                _ = stateMachine.transition(trigger: "user_selection", source: .user); broadcastStateUpdate()
            // `chat.send` takes `message`; the device command carries `text`
            // (the wake path already sends it this way). Forwarding the raw
            // command left `message` out, so a deck prompt never arrived.
            case "send_prompt":
                let text = (cmd["text"] as? String) ?? ""
                Task { await gw.sendRPC(method: "chat.send", params: ["message": text]) }
                // IDLE only — see `voiceSendPrompt`.
                if stateMachine.state == .idle {
                    _ = stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
                }
                broadcastStateUpdate()
            case "escape": Task { await gw.sendRPC(method: "chat.abort", params: [:]) }
                _ = stateMachine.transition(trigger: "interrupt", source: .user); broadcastStateUpdate()
            default: break
            }
            if type != "switch_agent" && type != "query_usage" && type != "focus_session"
                && type != "clear_session_focus" { return }
        }

        switch type {
        case "focus_session":
            if let sessionId = cmd["sessionId"] as? String {
                focusSession(sessionId)
            }
            return
        case "clear_session_focus":
            clearSessionFocus()
            return
        case "session_command":
            guard let sessionId = cmd["sessionId"] as? String,
                  let innerCommand = cmd["command"] as? [String: Any] else { return }
            let sessions = cachedSessions
            guard let targetSession = sessions.first(where: { $0.id == sessionId }) else {
                DaemonLogger.shared.debug("Daemon", "session_command: session \(sessionId) not found")
                return
            }
            userFocusedSessionId = sessionId
            broadcastStateUpdate()
            let cmdBox = SendableDict(innerCommand)
            let focusLocally = isLocalObservedSession(targetSession)
            // Observed Claude and OpenCode were steered above; an observed
            // session that reaches this point has no command path in this app.
            // The focus relay ignores commands for it, so say so instead of
            // leaving the press indistinguishable from one that landed.
            if focusLocally {
                let agent = pushedSessionsById[sessionId]?.agentType ?? "unknown"
                DaemonLogger.shared.info(
                    "session_command \(innerCommand["type"] as? String ?? "?") -> \(sessionId.prefix(32)) "
                    + "not delivered (no command path for an observed \(agent) session in this app)")
            }
            Task {
                if focusLocally {
                    await self.focusRelay.focusLocal(sessionId: sessionId)
                } else {
                    await self.focusRelay.focus(sessionId: sessionId)
                }
                try? await Task.sleep(for: .milliseconds(100))
                // To this session only — the focus may have moved meanwhile (#632).
                _ = await self.focusRelay.routeCommand(cmdBox.value, to: sessionId)
            }
            return
        case "respond", "interrupt", "escape", "select_option", "send_prompt", "navigate_option", "switch_mode":
            // Bare-command fallback for an observed-focused Claude session
            // (older device clients send unwrapped commands after
            // focus_session; focusLocal used to swallow them silently).
            if let fid = userFocusedSessionId,
               let target = pushedSessionsById[fid],
               target.controlMode == "observed", target.agentType == "claude-code",
               type != "navigate_option", type != "switch_mode" {
                handleObservedClaudeCommand(sessionId: fid, command: cmd)
                return
            }
            // Session-scoped option select from a multi-up panel (IPS10 D1 mosaic):
            // any awaiting cell can be answered, not just the focused one. Focus the
            // named session first, then route a plain select_option to its bridge.
            if type == "select_option",
               let sessionId = cmd["sessionId"] as? String,
               let observedTarget = pushedSessionsById[sessionId],
               observedTarget.controlMode == "observed", observedTarget.agentType == "claude-code" {
                // Observed cell on a multi-up panel: index 0/1 answers the
                // held gate (allow/deny); there is no bridge to focus.
                handleObservedClaudeCommand(sessionId: sessionId, command: cmd)
                return
            }
            if type == "select_option",
               let sessionId = cmd["sessionId"] as? String,
               let target = cachedSessions.first(where: { $0.id == sessionId }) {
                userFocusedSessionId = sessionId
                broadcastStateUpdate()
                let inner = SendableDict(["type": "select_option", "index": cmd["index"] ?? 0])
                let focusLocally = isLocalObservedSession(target)
                Task {
                    if focusLocally {
                        await self.focusRelay.focusLocal(sessionId: sessionId)
                    } else {
                        await self.focusRelay.focus(sessionId: sessionId)
                    }
                    try? await Task.sleep(for: .milliseconds(100))
                    _ = await self.focusRelay.routeCommand(inner.value, to: sessionId)
                }
                return
            }
            // Route to focused session if available, otherwise legacy forwarding
            let cmdBox = SendableDict(cmd)
            Task {
                let routed = await self.focusRelay.routeCommand(cmdBox.value)
                if !routed {
                    await DaemonActor.run { self.forwardCommandToSession(cmdBox.value) }
                }
            }
            // Update local state machine
            switch type {
            case "respond":
                if stateMachine.state == .awaitingPermission || stateMachine.state == .awaitingDiff {
                    _ = stateMachine.transition(trigger: "user_response", source: .user); broadcastStateUpdate()
                }
            case "select_option":
                if stateMachine.state == .awaitingOption {
                    _ = stateMachine.transition(trigger: "user_selection", source: .user); broadcastStateUpdate()
                }
            case "interrupt":
                _ = stateMachine.transition(trigger: "interrupt", source: .user); broadcastStateUpdate()
            default: break
            }
            return
        case "query_usage":
            Task { await self.refreshZaiUsage() }
            Task {
                await codexAccountUsage.refresh(credential: usageAPI.codexUsageCredential(), force: true)
                await fetchUsageRelayed()
                await DaemonActor.run { self.broadcastUsage() }
            }
        case "switch_agent":
            userFocusedSessionId = nil
            Task { await focusRelay.unfocus() }
            handleSwitchAgent(cmd["agent"] as? String ?? "")
        case "utility":
            let action = cmd["action"] as? String ?? ""
            let value = cmd["value"] as? Int
            Task { @MainActor in UtilityProxy().handleCommand(action, value: value) }
        default:
            DaemonLogger.shared.debug("Daemon", "Unknown command: \(type)")
        }
    }

    private func focusSession(_ sessionId: String) {
        if !cachedSessions.contains(where: { $0.id == sessionId }), relayHub.allKnownIds.contains(sessionId) {
            userFocusedSessionId = sessionId
            Task { await focusRelay.unfocus() }
            broadcastStateUpdate()
            return
        }
        if sessionId == "openclaw-gateway", cachedGatewayConnected || cachedGatewayHasError {
            userFocusedSessionId = sessionId
            Task { await focusRelay.unfocus() }
            broadcastStateUpdate()
            return
        }

        guard let session = cachedSessions.first(where: { $0.id == sessionId }) else {
            DaemonLogger.shared.debug("Daemon", "focus_session ignored stale session \(sessionId)")
            return
        }

        userFocusedSessionId = sessionId
        broadcastStateUpdate()

        if isLocalObservedSession(session) {
            Task { await focusRelay.focusLocal(sessionId: sessionId) }
        } else {
            Task { await focusRelay.focus(sessionId: sessionId) }
        }
    }

    private func clearSessionFocus() {
        userFocusedSessionId = nil
        Task { await focusRelay.unfocus() }
        broadcastStateUpdate()
    }

    private func isLocalObservedSession(_ session: DaemonSessionEntry) -> Bool {
        session.port == Int(port) || session.pid == 0
    }

    /// Undo the session row and APME run a background Codex thread's
    /// `codex_session_start` created before its prompt identified it.
    /// Also undoes a row the thread's OTel spans opened first — those can land
    /// before the identifying hook.
    private func retractCodexAmbientThread(sessionId sid: String, json: [String: Any], reason: String = "ambient-suggestions") {
        DaemonLogger.shared.info("Codex \(reason) thread \(sid.prefix(14)): not the user's work, its hooks are not recorded")
        retractCodexThreadState(sessionId: sid, bareId: (json["session_id"] as? String) ?? "")
    }

    /// Undo everything a Codex thread's hooks created before it was
    /// classified as not-a-session (ambient suggestion thread, headless
    /// child): its row, its hub-driver identity, its APME run.
    private func retractCodexThreadState(sessionId sid: String, bareId bare: String) {
        codexOtelTurnIdBySession.removeValue(forKey: sid)
        codexOtelSynthesizedSessionIds.remove(sid)
        if pushedSessionsById.removeValue(forKey: sid) != nil {
            cachedSessions.removeAll { $0.id == sid }
            lastHookAtByPushedSession.removeValue(forKey: sid)
            broadcastSessionsList()
        }
        if currentHookSessionId == sid { currentHookSessionId = nil; if hubDriver == .hook { hubDriver = .none } }
        // The collector keys Codex runs by the enriched payload's session id;
        // try the hook's key and the bare id so neither form leaves a run behind.
        for key in Set([sid, bare]) where !key.isEmpty {
            apmeCollector?.discardRun(sessionId: key)
        }
    }

    // MARK: - Headless codex exec children (CodexExecChildren.swift)

    private static func codexBareId(_ sessionId: String) -> String {
        sessionId.hasPrefix("codex:") ? String(sessionId.dropFirst("codex:".count)) : sessionId
    }

    /// The rollout head, read inside the sandbox's security scope when there
    /// is one — the same discipline as `codexObservedAgentType`.
    private func codexRolloutSessionMeta(sessionId: String) -> CodexRolloutSessionMeta? {
        let bare = Self.codexBareId(sessionId)
        return AppPreferences.shared.withCodexDirectoryAccess { dir -> CodexRolloutSessionMeta? in
            CodexRolloutResponseReader.sessionMeta(
                sessionId: bare,
                sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))
        } ?? CodexRolloutResponseReader.sessionMeta(sessionId: bare)
    }

    private func codexRolloutLastMessage(sessionId: String) -> String? {
        let bare = Self.codexBareId(sessionId)
        let text = AppPreferences.shared.withCodexDirectoryAccess { dir -> String? in
            CodexRolloutResponseReader.lastAgentMessage(
                sessionId: bare,
                sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))
        } ?? CodexRolloutResponseReader.lastAgentMessage(sessionId: bare)
        return Self.nonEmptyString(text)
    }

    /// Sessions this daemon knows a pid for — the launchers a headless run may
    /// descend from. Claude sessions register theirs through the hook header.
    private func codexExecPeers() -> [CodexExecPeer] {
        coordinationTracker.mergePeers([]).map { CodexExecPeer(sessionId: $0.sessionId, pid: $0.pid) }
    }

    /// Background-job role of the Claude process that posted this hook, or nil
    /// when the hook names no pid or the process cannot be read (unknown never
    /// drops or retires anything). Synchronous on purpose: SessionStart is
    /// posted fire-and-forget, and an `await` here (the first suspension point
    /// in `handleHookEvent`) let the same session's UserPromptSubmit overtake
    /// it, after which the resumed session_start reset the row to idle and
    /// split the turn. A spare's SessionStart fires the moment it boots,
    /// usually before the 5 s tick, so a miss reads that one pid directly.
    private func claudeBackgroundRole(_ json: [String: Any]) -> ClaudeBackgroundJobRules.Role? {
        guard let pid = (json["agentdeck_pid"] as? Int) ?? (json["agentdeck_pid"] as? NSNumber)?.intValue,
              pid > 1 else { return nil }
        if let role = ClaudeBackgroundJobRules.role(pid: pid, in: lastProcessTable) { return role }
        guard let row = ProcessEnumerator.processRow(pid: pid) else { return nil }
        let parent = ProcessEnumerator.processRow(pid: row.ppid)
        return ClaudeBackgroundJobRules.role(command: row.command, parentCommand: parent?.command)
    }

    /// The window a background job was forked from stays alive as a host shell
    /// and never posts SessionEnd, so its row would sit idle for the 30-min
    /// interactive TTL beside the job that now carries the conversation. Only
    /// an idle row is retired: a row still working or awaiting is not provably
    /// the parked one (a `--resume … --fork-session` can leave both running).
    private func retireParkedClaudeSession(_ rawId: String, continuedAs newId: String?) {
        guard let (sid, entry) = pushedSessionsById.first(where: { $0.key.lowercased() == rawId }),
              entry.agentType == "claude-code",
              entry.state == nil || entry.state == "idle",
              !claudeTurnAnchors.hasOpenTurn(sid: sid) else { return }
        // The parked identity is finished, not abandoned: close its run now
        // rather than leave it to the reaper.
        apmeCollector?.handleHook(event: "session_end", data: ["session_id": sid, "agent_type": "claude-code"])
        pushedSessionsById.removeValue(forKey: sid)
        cachedSessions.removeAll { $0.id == sid }
        lastHookAtByPushedSession.removeValue(forKey: sid)
        clearClaudeTurnAnchor(sid: sid)
        claudeLastPromptTopicBySession.removeValue(forKey: sid)
        claudeTranscriptPathBySession.removeValue(forKey: sid)
        if currentHookSessionId == sid { currentHookSessionId = newId }
        if userFocusedSessionId == sid { userFocusedSessionId = newId }
        DaemonLogger.shared.debug("Hook", "Claude session \(sid) moved to background job \(newId ?? "?"); parked window row retired")
        broadcastSessionsList()
    }


    /// Returns true when the hook belongs to a child (attached or pending) and
    /// the caller must stop.
    private func gateCodexExecChild(event: String, json: [String: Any], sessionId: String) async -> Bool {
        let cwd = (json["cwd"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        var verdict = codexExecChildren.noteHook(
            event: event,
            sessionId: sessionId,
            cwd: cwd,
            processes: lastProcessTable,
            peers: codexExecPeers(),
            now: Date().timeIntervalSince1970,
            sessionMeta: { codexRolloutSessionMeta(sessionId: sessionId) }
        )
        // The table the tick holds is up to 5 s old and a run that started
        // since is not in it. One fresh sysctl read (once per session)
        // attaches the child before its first hook mints a row.
        if verdict.wantsFreshTable {
            let fresh = await Task.detached(priority: .utility) { ProcessEnumerator.processTable() }.value
            if !fresh.isEmpty {
                lastProcessTable = fresh
                verdict = codexExecChildren.noteHook(
                    event: event, sessionId: sessionId, cwd: cwd,
                    processes: fresh, peers: codexExecPeers(),
                    now: Date().timeIntervalSince1970,
                    sessionMeta: { codexRolloutSessionMeta(sessionId: sessionId) }
                )
            }
        }
        guard verdict.childOnly else { return false }
        // Owned by hooks either way: `codex exec` exports its OTel spans in one
        // batch at exit, which must not synthesize a row for the thread the
        // roster deliberately left out.
        codexOtelSynthesizedSessionIds.remove(sessionId)
        codexObservationOwnership.receiveHook(event: event, sessionId: sessionId, now: Date())
        let inline = Self.nonEmptyString(json["last_assistant_message"])
        await applyCodexExecChildEvents(verdict.events, inlineSummary: inline)
        return true
    }

    private func codexExecChildrenTick(table: [ProcessEnumerator.ProcessRow]) async {
        let events = codexExecChildren.reconcile(
            processes: table, peers: codexExecPeers(), now: Date().timeIntervalSince1970)
        await applyCodexExecChildEvents(events, inlineSummary: nil)
    }

    private func applyCodexExecChildEvents(_ events: [CodexExecChildEvent], inlineSummary: String?) async {
        for event in events {
            switch event {
            case .attached(let child):
                await attachCodexExecChild(child)
            case .stopped(let child):
                await completeCodexExecChild(child, inlineSummary: inlineSummary)
            }
        }
    }

    private func codexExecChildPayload(_ child: CodexExecChild) -> [String: Any] {
        var payload: [String: Any] = [
            "session_id": child.parentSessionId,
            "agent_id": Self.codexBareId(child.sessionId),
            "agent_type": "codex exec",
        ]
        // The topic directory is the one thing that tells twelve siblings
        // apart when the run said nothing.
        if let cwd = child.cwd, let topic = Self.nonEmptyString(URL(fileURLWithPath: cwd).lastPathComponent) {
            payload["task_subject"] = topic
        }
        return payload
    }

    /// Retract whatever the child's first hooks minted, then open it on the
    /// parent's census exactly as a hook-declared child is.
    private func attachCodexExecChild(_ child: CodexExecChild) async {
        // A prompt row its early hooks put on the strip would otherwise spin
        // until the idle eviction closed it.
        if codexTurnAnchors.hasOpenTurn(sid: child.sessionId) {
            appendCodexChatEnd(json: [:], sessionId: child.sessionId, interrupted: true)
        }
        retractCodexThreadState(sessionId: child.sessionId, bareId: Self.codexBareId(child.sessionId))
        let parentType = pushedSessionsById[child.parentSessionId]?.agentType ?? "claude-code"
        let topic = child.cwd.map { " (\(URL(fileURLWithPath: $0).lastPathComponent))" } ?? ""
        DaemonLogger.shared.info(
            "codex exec \(Self.codexBareId(child.sessionId).prefix(8)) is a child of \(parentType) \(child.parentSessionId.prefix(8))\(topic)")
        _ = await handleSubagentTimelineHook(
            event: "subagent_start", json: codexExecChildPayload(child), sessionId: child.parentSessionId)
    }

    private func completeCodexExecChild(_ child: CodexExecChild, inlineSummary: String?) async {
        var payload = codexExecChildPayload(child)
        if let summary = inlineSummary ?? codexRolloutLastMessage(sessionId: child.sessionId) {
            payload["last_assistant_message"] = summary
        }
        _ = await handleSubagentTimelineHook(
            event: "subagent_stop", json: payload, sessionId: child.parentSessionId)
    }

    private func handleSwitchAgent(_ target: String) {
        if target == "openclaw", cachedGatewayConnected {
            let event = buildFullStateEvent(agentType: "openclaw")
            lastStateEvent = event
            broadcastRaw(event)
        } else if target == "claude-code" {
            let event = buildFullStateEvent(agentType: "daemon")
            lastStateEvent = event
            broadcastRaw(event)
        }
    }

    // MARK: - Hook Events

    /// Collapse child/team lifecycle into existing Timeline row types.
    /// Cross-session coordination evidence a hook carries on its own. Mirrors
    /// the hook half of bridge/src/coordination-evidence.ts: the receiver's
    /// `<cross-session-message>` envelope (sender pid → session through the
    /// pushed-session table) and the sender's `SendMessage` tool input.
    private func noteCoordinationEvidence(event: String, json: [String: Any], sessionId: String?) {
        guard let sid = sessionId else { return }
        if event == "session_end" { coordinationTracker.forget(sessionId: sid); return }
        if let pid = json["agentdeck_pid"] as? Int {
            coordinationTracker.registerPid(sessionId: sid, pid: pid, processes: lastProcessTable)
        }
        // Raw hook names: Claude posts `UserPromptSubmit` / `PostToolUse`, the
        // agent-neutral observers post `*_user_prompt_submit` / `*_tool_end`.
        let isPrompt = event == "UserPromptSubmit" || event.hasSuffix("user_prompt_submit")
        let isToolEnd = event == "PostToolUse" || event.hasSuffix("tool_end")
        var relation: CoordinationRelation?
        if isPrompt, let prompt = json["prompt"] as? String {
            relation = coordinationTracker.noteMessageIn(sessionId: sid, prompt: prompt)
        } else if isToolEnd {
            relation = coordinationTracker.noteToolCall(
                sessionId: sid, toolName: json["tool_name"] as? String, toolInput: json["tool_input"] as? [String: Any])
        }
        if let relation {
            persistRelation(relation)
            broadcastSessionsList()
        }
    }

    private func persistRelation(_ r: CoordinationRelation) {
        apmeCollector?.noteRelation(
            sessionId: r.sessionId, relation: r.relation, direction: r.direction, phase: r.phase,
            peerSessionId: r.peerSessionId, peerName: r.peerName, evidence: r.evidence, detail: r.detail,
            ts: r.ts, key: r.key, messageIntent: r.messageIntent, messageFingerprint: r.messageFingerprint,
            peerIdentity: r.peerIdentity)
    }

    /// The process table the last tick read; reused by `registerPid` so a hook
    /// arriving between ticks can still walk a wrapper shell up to its agent.
    private var lastProcessTable: [ProcessEnumerator.ProcessRow] = []

    /// Driven by its own timer, never by an observer edge: a background job
    /// appearing or a spawned worker exiting changes the process table
    /// without changing anything a session observer would notice. `sysctl`
    /// runs off the actor; the reconcile runs on it.
    private func startCoordinationTick() {
        coordinationTickTask?.cancel()
        coordinationTickTask = Task { @DaemonActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                guard let self else { return }
                let table = await Task.detached(priority: .utility) { ProcessEnumerator.processTable() }.value
                self.lastProcessTable = table
                await self.codexExecChildrenTick(table: table)
                self.sweepDepartedHermes()
                let peers = self.coordinationTracker.mergePeers([])
                guard !peers.isEmpty else { continue }
                let rels = self.coordinationTracker.observe(table, peers: peers)
                guard !rels.isEmpty else { continue }
                for r in rels { self.persistRelation(r) }
                self.broadcastSessionsList()
            }
        }
    }

    /// Returning true means the caller must stop: child hooks are never parent
    /// session state, approval, command, or APME input.
    private func handleSubagentTimelineHook(
        event: String,
        json: [String: Any],
        sessionId: String?
    ) async -> Bool {
        let lifecycleEvents: Set<String> = [
            "subagent_start", "subagent_stop",
            "codex_subagent_start", "codex_subagent_stop",
            // OpenCode's Task tool runs a child session (`parentID`); the
            // observer plugin reports it as the parent's subagent.
            "opencode_subagent_start", "opencode_subagent_stop",
            "task_completed", "teammate_idle",
        ]
        let agentId = (json["agent_id"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let hasChildIdentity = agentId?.isEmpty == false
        guard lifecycleEvents.contains(event) || hasChildIdentity else { return false }

        // Child tool churn is intentionally omitted; start + final report is
        // the glanceable activity contract. Every other child hook and idle
        // metadata are consumed without a row.
        if hasChildIdentity
            && event != "subagent_start" && event != "subagent_stop"
            && event != "codex_subagent_start" && event != "codex_subagent_stop"
            && event != "opencode_subagent_start" && event != "opencode_subagent_stop"
            && event != "task_completed" {
            return true
        }
        if event == "teammate_idle" { return true }

        let sid = sessionId
            ?? (json["session_id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? "daemon-hook"
        let provider = event.hasPrefix("codex_")
            ? "codex-cli"
            : (pushedSessionsById[sid]?.agentType ?? "claude-code")
        let project = Self.nonEmptyString(pushedSessionsById[sid]?.projectName)
            ?? Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json))
        let clean: (Any?) -> String? = { value in
            guard let raw = value as? String else { return nil }
            let collapsed = raw
                .components(separatedBy: .whitespacesAndNewlines)
                .filter { !$0.isEmpty }
                .joined(separator: " ")
            return collapsed.isEmpty ? nil : collapsed
        }
        let rawLabel = clean(json["agent_type"])
            ?? clean(json["teammate_name"])
            ?? "Subagent"
        let label = String((rawLabel.lowercased() == "general-purpose" ? "General" : rawLabel).prefix(28))
        let identity = agentId
            ?? clean(json["task_id"])
            ?? "anonymous"
        let now = Date().timeIntervalSince1970 * 1000
        sweepSubagentCensus(now: now)

        if event == "subagent_start" || event == "codex_subagent_start" || event == "opencode_subagent_start" {
            var census = subagentCensus[sid] ?? SubagentCensus()
            // Open a burst, or join the one still open.
            if census.burstId == nil || now - census.burstStartedAt > Self.subagentBurstWindowMs {
                subagentBurstSeq += 1
                census.burstId = "burst:\(sid):\(subagentBurstSeq)"
                census.burstStartedAt = now
                census.burstCount = 0
                census.burstLabels = []
            }
            census.burstCount += 1
            if !census.burstLabels.contains(label) { census.burstLabels.append(label) }
            census.active[identity] = ActiveSubagentTimeline(startedAt: now, label: label)
            census.peak = max(census.peak, census.active.count)
            subagentCensus[sid] = census

            var entry = DaemonTimelineEntry(
                // Anchored at the burst's first child so a growing fan-out
                // updates in place instead of walking down the strip.
                ts: census.burstStartedAt,
                type: "tool_exec",
                raw: Self.subagentBurstRaw(count: census.burstCount, labels: census.burstLabels),
                detail: nil,
                approvalId: nil,
                status: nil,
                agentType: provider,
                repeatCount: nil,
                automated: nil
            )
            entry.sessionId = sid
            entry.projectName = project
            entry.startedAt = census.burstStartedAt
            entry.summaryKind = "progress"
            entry.subagentId = census.burstId
            await timelineStore.upsert(entry, bypassSuppression: true)
            apmeCollector?.noteSubagentLifecycle(
                sessionId: sid,
                id: identity,
                name: Self.subagentHandle(label: label, agentId: agentId),
                phase: "started",
                ts: Int(now)
            )
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(entry),
                "upsert": true,
            ])
            // A child starting is the only thing that moves the parent's
            // census, and it moves nothing else — without this the count sits
            // stale until some unrelated event refreshes the list, which for an
            // idle parent waiting on eight children is never.
            broadcastSessionsList()
            return true
        }

        if event == "task_completed" {
            let subject = clean(json["task_subject"]) ?? clean(json["task_description"])
            let summary = subject.flatMap(TimelineSummarizer.extractTopicHint) ?? subject ?? "Completed"
            // A teammate name is the one thing that makes this a TEAM event;
            // the ordinary TaskCreate/TaskUpdate checklist carries none, and
            // calling that "Team Subagent" invented a worker (2026-09-06: six
            // finished "Subagent" branches on a session that ran no children).
            let teammate = clean(json["teammate_name"]).map { String($0.prefix(28)) }
            let taskLabel = teammate.map { "Team \($0)" } ?? "Task done"
            var entry = DaemonTimelineEntry(
                ts: now,
                type: "tool_resolved",
                raw: "\(taskLabel) · \(String(summary.prefix(96)))",
                detail: nil,
                approvalId: nil,
                status: nil,
                agentType: provider,
                repeatCount: nil,
                automated: nil
            )
            entry.sessionId = sid
            entry.projectName = project
            entry.endedAt = now
            entry.summaryKind = subject == nil ? "none" : "heuristic"
            await timelineStore.add(entry, bypassSuppression: true)
            // Observation-only, as an `info` annotation — never a `subagent`
            // completion the collaboration lens would draw as a child branch.
            apmeCollector?.noteInfo(
                sessionId: sid,
                label: teammate == nil ? "task_completed" : "team_task_completed",
                detail: summary,
                ts: Int(now)
            )
            broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)])
            return true
        }

        // Claude's internal fork queries (e.g. prompt suggestions) emit a
        // stop with an explicitly empty type, but never a start. They must
        // not inflate the worker census or the parent's APME trajectory.
        // Preserve typed orphan stops, legacy absent types, and known children.
        if Self.isUnstartedClaudeInternalStop(
            event: event, agentType: json["agent_type"],
            hasActiveChild: subagentCensus[sid]?.active[identity] != nil
        ) {
            return true
        }
        var census = subagentCensus[sid] ?? SubagentCensus()
        let active = census.active.removeValue(forKey: identity)
        census.completed += 1
        census.lastCompletedAt = now
        // A wave that has fully drained closes its burst, so the next dispatch
        // reports its own width rather than continuing this one.
        if census.active.isEmpty {
            census.burstId = nil
            census.burstCount = 0
            census.burstLabels = []
        }
        subagentCensus[sid] = census

        let response = clean(json["last_assistant_message"])
        // NOT "Completed". That string is what a child reporting nothing looked
        // like, and beside a session whose other eleven children were still
        // running it read as "the work is done" — the single most misleading
        // row on the strip. Say what happened: it ended, and it said nothing.
        let summary = response.flatMap(TimelineSummarizer.extractTopicHint)
            ?? response
            ?? "ended · no summary"
        let handle = Self.subagentHandle(label: active?.label ?? label, agentId: agentId)
        let elapsedSec = active.map { Int(((now - $0.startedAt) / 1000).rounded()) } ?? 0
        let duration = elapsedSec > 0 ? " · \(DaemonTimelineStore.formatDurationSec(elapsedSec))" : ""
        var entry = DaemonTimelineEntry(
            ts: now,
            type: "tool_resolved",
            raw: "Subagent \(handle)\(duration) · \(String(summary.prefix(96)))",
            detail: nil,
            approvalId: nil,
            status: nil,
            agentType: provider,
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sid
        entry.projectName = project
        entry.startedAt = active?.startedAt
        entry.endedAt = now
        entry.summaryKind = response == nil ? "none" : "heuristic"
        entry.subagentId = "child:\(sid):\(identity)"
        await timelineStore.add(entry, bypassSuppression: true)
        apmeCollector?.noteSubagentLifecycle(
            sessionId: sid,
            id: identity,
            name: handle,
            phase: "completed",
            ts: Int(now),
            startedAt: active.map { Int($0.startedAt) },
            summary: summary
        )
        broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)])
        broadcastSessionsList()
        return true
    }

    nonisolated static func isUnstartedClaudeInternalStop(
        event: String, agentType: Any?, hasActiveChild: Bool
    ) -> Bool {
        event == "subagent_stop" && agentType as? String == "" && !hasActiveChild
    }

    /// Expire children whose stop never arrived, so a lost hook cannot pin a
    /// parent at "running" forever. The census row itself survives: a session
    /// that once had children keeps reporting an explicit zero.
    private func sweepSubagentCensus(now: Double) {
        let cutoff = now - (6 * 60 * 60 * 1000)
        for (sid, var census) in subagentCensus {
            census.active = census.active.filter { $0.value.startedAt >= cutoff }
            if census.active.isEmpty && census.burstId != nil {
                census.burstId = nil
                census.burstCount = 0
                census.burstLabels = []
            }
            subagentCensus[sid] = census
        }
    }

    /// The parent's live census, or nil when this session never had a child.
    /// Never fold "no children ever" into `active: 0`: clients merge
    /// retain-on-absent, so a field that disappears when the last child exits
    /// pins its last count on the row forever.
    func subagentSummary(for sessionId: String) -> [String: Any]? {
        guard let census = subagentCensus[sessionId] else { return nil }
        var out: [String: Any] = [
            "active": census.active.count,
            "peak": census.peak,
            "completed": census.completed,
        ]
        if let last = census.lastCompletedAt { out["lastCompletedAt"] = Self.wireEpochMs(last) }
        return out
    }

    /// Twelve children of one workflow all report the same `agent_type`, so the
    /// type alone names none of them. The suffix is the child's own id — the
    /// only thing that differs.
    static func subagentHandle(label: String, agentId: String?) -> String {
        guard let agentId else { return label }
        let short = String(agentId.filter { $0.isLetter || $0.isNumber }.suffix(4)).lowercased()
        return short.isEmpty ? label : "\(label)#\(short)"
    }

    static func subagentBurstRaw(count: Int, labels: [String]) -> String {
        let shown = labels.prefix(2).joined(separator: ", ")
            + (labels.count > 2 ? " +\(labels.count - 2)" : "")
        return count > 1
            ? "Subagent ×\(count) dispatched · \(shown)"
            : "Subagent \(shown) · dispatched"
    }


    private func handleHookEvent(_ incoming: [String: Any], workspace: LocalWorkspaceHook? = nil) async {
        guard let postedEvent = incoming["event"] as? String else { return }
        DaemonLogger.shared.debug("Hook", "Received: \(postedEvent)")

        // Harness identity comes from the payload, not the endpoint (#490): a
        // Codex payload under an unprefixed name is the `codex_*` event it is,
        // and one Codex event instance delivered by two hook commands is
        // ingested once. Below this point nothing may read it as Claude.
        var json = incoming
        let event: String
        switch CodexHookHarness.route(event: postedEvent, json: incoming) {
        case .drop:
            DaemonLogger.shared.debug("Hook", "Codex payload on \(postedEvent) has no Codex route; not ingested")
            return
        case .codex(let routed):
            event = routed
            json["event"] = routed
        case .asPosted:
            event = postedEvent
        }
        if event.hasPrefix("codex_"),
           let fingerprint = CodexHookHarness.fingerprint(event: event, json: json),
           !codexHookReplay.admit(fingerprint, now: Date()) {
            DaemonLogger.shared.debug("Hook", "Codex \(event) already ingested from another hook command; twin dropped")
            return
        }
        if event == "opencode_stop" {
            if json["execution_outcome"] as? String == "interrupted" { json["interrupted"] = true }
            if json["execution_outcome"] as? String == "failed" { json["aborted"] = true }
        }
        // Generic `<agent>_background_*` hooks (and each agent's session-reset
        // and child-stop events) feed the shared background-work tracker. The
        // three background events mean nothing else, so they stop here.
        if let op = BackgroundWorkHooks.op(event, payload: json),
           BackgroundWorkHooks.apply(op, to: &backgroundWork, now: Self.backgroundNowMs()) {
            broadcastSessionsList()
        }
        if BackgroundWorkHooks.isEvent(event) { return }

        // Hermes has its own small lifecycle (handleHermesHook). It must not
        // enter the generic pipeline below, whose unknown-event fallback mints
        // Claude rows.
        if event.hasPrefix("hermes_") {
            handleHermesHook(event: event, json: json)
            return
        }

        // opencode_* lifecycle hooks (posted by AgentDeck's OpenCode observer
        // plugin, hooks/src/opencode-install.ts) ride the same observed-
        // session pipeline as codex_*: session ids are namespaced
        // `opencode:<id>` (so hook rows converge with the SSE observer's
        // rows), and the APME boundary below normalizes both prefixes into the
        // same agent-neutral lifecycle the collector already understands.
        let isOpenCodeEvent = event.hasPrefix("opencode_")

        // Per-session id extraction. The global state_machine transitions
        // below remain for backwards compatibility with surfaces that read
        // the aggregate state (menubar badge, D200H). The authoritative
        // per-session state lives on `pushedSessionsById` entries so that
        // multi-session terrariums render each creature independently —
        // without this a Stop in one session drags the other session's
        // creature to idle too, because the terrarium falls back to global
        // state when session.state is nil.
        //
        // Codex lifecycle hooks document `session_id` as the current thread,
        // but some turn-scoped companion events have surfaced short numeric
        // values there. Route Codex ids through CodexHookIdentity so only
        // durable thread ids become `codex:<id>` session rows.
        let isCodexEvent = event.hasPrefix("codex_")
        let sessionId = Self.hookSessionId(event: event, json: json)
        var approvalProbe: UUID?
        if isCodexEvent, let sessionId {
            if event == "codex_permission_request" { approvalProbe = beginCodexApprovalProbe(sessionId) }
            else if CodexApprovalHoldRules.releasingEvents.contains(event) || event == "codex_session_start"
                || codexApprovalProbes[sessionId]?.values.contains(where: { $0.liveHold }) != true {
                codexApprovalProbes.removeValue(forKey: sessionId)
            }
        }
        defer { if let sessionId, let approvalProbe { finishCodexApprovalProbe(sessionId, approvalProbe) } }


        if isOpenCodeEvent, let sessionId {
            // Hooks own control and state once seen. SSE cannot refresh or
            // overwrite that row, including on disconnect.
            _ = openCodeOwnership.claimHook(sessionId)
            if event == "opencode_stop" || event == "opencode_user_prompt_submit" || event == "opencode_session_end" {
                openCodeWaits.removeValue(forKey: sessionId)
            }
        }

        // Claude Code background jobs (ClaudeBackgroundJobRules): a spare's
        // startup SessionStart is a pool process warming up — no row, no
        // timeline, no APME run. A job forked from a window's conversation is
        // that conversation moved to the background; the parked window emits
        // no more hooks, so its idle row is retired instead of lingering.
        if event == "session_start", !isCodexEvent, !isOpenCodeEvent,
           let role = claudeBackgroundRole(json) {
            if ClaudeBackgroundJobRules.isSpareStartup(source: json["source"], role: role) {
                DaemonLogger.shared.debug("Hook", "Claude background spare \(sessionId ?? "?"): not a conversation, SessionStart dropped")
                return
            }
            if case .job(let forkedFrom?) = role, forkedFrom != sessionId?.lowercased() {
                retireParkedClaudeSession(forkedFrom, continuedAs: sessionId)
            }
        }

        // Background snapshots describe parent session work even on SubagentStop.
        // Read before the child-only return; this never changes turn/APME state.
        let backgroundEvent = ["stop": "Stop", "stop_failure": "StopFailure",
            "subagent_stop": "SubagentStop", "notification": "Notification",
            "session_start": "SessionStart", "session_end": "SessionEnd"][event] ?? event
        if ClaudeBackgroundTasks.note(backgroundEvent, payload: json, into: &backgroundWork) { broadcastSessionsList() }
        if event.hasPrefix("codex_") {
            if codexBackgroundTerminals.note(event, payload: json, io: codexBackgroundIO(),
                                             work: &backgroundWork, now: Self.backgroundNowMs()) {
                broadcastSessionsList()
            }
            armCodexBackgroundPoll()
        }

        // PermissionRequest is not a human-wait signal: headless denials and
        // automatic hook/SDK answers take this path too. It stays observation-only.
        if event == "permission_request" {
            if let sessionId = Self.hookSessionId(event: event, json: json), pushedSessionsById[sessionId] != nil {
                let toolInput = json["tool_input"] as? [String: Any]
                let question = Self.claudeGateQuestion(tool: json["tool_name"] as? String ?? "", toolInput: toolInput)
                showClaudePermissionPrompt(sessionId: sessionId, signal: .permissionRequest, question: question)
            }
            return
        }

        // Child lifecycle is telemetry-only. Consume it before resurrection,
        // state, APME, and steering bookkeeping so a child's tool hooks can
        // never alter or request approval through the parent session.
        if await handleSubagentTimelineHook(event: event, json: json, sessionId: sessionId) {
            return
        }

        if !isCodexEvent, !isOpenCodeEvent, let sessionId,
           !claudeAttentionLifecycle.admit(
            event: event == "notification" && Self.isPermissionNotification(
                notificationType: json["notification_type"] as? String, message: json["message"] as? String ?? "")
                ? "PermissionNotification" : event, sessionId: sessionId) { return }

        // Codex Desktop ambient-suggestions threads fire the user-global hooks
        // for prompts the user never typed. Drop them before session, state,
        // timeline and APME bookkeeping see them, and retract what the thread's
        // `codex_session_start` (~90 ms earlier, not yet identifiable) created.
        if isCodexEvent, let sid = sessionId {
            let now = Date()
            if codexAmbientThreads.isAmbient(sid, now: now) { return }
            // The memory agent is identifiable on its first hook (its cwd), so
            // no hook has created anything yet — but its OTel spans may have.
            if CodexAmbientHookRules.isBackgroundCwd(json["cwd"] ?? json["project_path"]) {
                codexAmbientThreads.mark(sid, now: now)
                retractCodexAmbientThread(sessionId: sid, json: json, reason: "memory-consolidation")
                return
            }
            if event == "codex_user_prompt_submit",
               CodexAmbientHookRules.isAmbientPrompt(CodexAmbientHookRules.promptText(json)) {
                codexAmbientThreads.mark(sid, now: now)
                retractCodexAmbientThread(sessionId: sid, json: json)
                return
            }
        }

        // A headless `codex exec` launched by another observed session is
        // that session's child, not a session: its hooks drive the parent's
        // subagent census and nothing else. While its parent is unresolved
        // the hooks are held out rather than let through — a row minted now
        // would have to be retracted five seconds later.
        if isCodexEvent, let sid = sessionId, await gateCodexExecChild(event: event, json: json, sessionId: sid) {
            return
        }

        if isCodexEvent, let sessionId {
            codexOtelSynthesizedSessionIds.remove(sessionId)
            codexObservationOwnership.receiveHook(event: event, sessionId: sessionId, now: Date())
        }

        // Resurrection: Claude Code only fires `session_start` once per
        // claude process lifetime. If the AgentDeck daemon restarts mid-
        // session, the next event from that ongoing process (tool_start,
        // user_prompt_submit, stop, notification) is the first hook we
        // see — without an entry, `updateSessionHookState` would no-op
        // and the sessions list would stay empty until the user killed
        // and restarted every claude. Synthesize a minimal entry on any
        // non-end event when the sessionId is unknown; the subsequent
        // per-event `updateSessionHookState` then sets the right state.
        // Codex mid-turn events may resurrect an unknown session ONLY when no
        // terminal tombstone exists: a live turn whose row was reaped by the
        // idle-observation TTL mid-thinking keeps streaming tool events with
        // no terminal record, while a finished companion task's leftover
        // callbacks always trail a codex_stop/turnEnd tombstone. Without this
        // gate an actively-working `codex` CLI session stayed invisible from
        // the moment of eviction until the user's NEXT prompt.
        let codexMidTurnResurrection = isCodexEvent
            && Self.shouldIgnorePostTerminalCodexProgressEvent(event)
            && sessionId.map {
                codexTerminalTombstoneBySession[$0] == nil
                    && lastTerminalCodexEventBySession[$0] == nil
            } == true
        if let sessionId,
           Self.shouldSynthesizeUnknownHookSession(event: event, isCodexEvent: isCodexEvent)
               || codexMidTurnResurrection,
           pushedSessionsById[sessionId] == nil {
            // Codex hooks use the `codex_*` event prefix and synthesize
            // sessionIds as `codex:<thread-id>`; tag those entries with
            // the matching agentType so creature renderers downstream
            // (Pixoo, D200H, Terrarium, SessionListPanel) pick the Codex
            // brand instead of mis-painting them as Claude Code.
            let resurrectedAgentType = isCodexEvent ? codexObservedAgentType(sessionId: sessionId)
                : isOpenCodeEvent ? "opencode"
                : "claude-code"
            let resurrectedProjectName = Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json))
                ?? (isCodexEvent ? codexProjectNameBySession[sessionId] : nil)
                ?? (isOpenCodeEvent ? Self.openCodeFallbackProjectName : "")
            var entry = DaemonSessionEntry(
                id: sessionId,
                port: Int(port),
                pid: 0,
                projectName: resurrectedProjectName,
                agentType: resurrectedAgentType,
                tmuxSession: nil,
                tty: nil,
                parentTty: nil,
                startedAt: ISO8601DateFormatter().string(from: Date())
            )
            entry.state = "idle"
            entry.controlMode = "observed"
            pushedSessionsById[sessionId] = entry
            upsertIntoCachedSessions(entry)
            DaemonLogger.shared.debug("Hook", "Resurrected session entry for \(sessionId) on \(event)")
            // Intentionally no broadcast here — the event's own
            // updateSessionHookState (or session_start path) will broadcast.
        }

        if shouldIgnorePostTerminalCodexProgress(sessionId: sessionId, event: event) {
            DaemonLogger.shared.debug("Hook", "Ignored late Codex progress event \(event) for finished session \(sessionId ?? "(nil)")")
            return
        }

        // For every agent's prompt boundary, run the APME collector BEFORE the switch's
        // `appendClaudeCodeChatStart` so the chat row can be tagged with the
        // task it belongs to — consecutive prompts then nest under one task
        // header instead of each reading as a separate task. Only this event is
        // hoisted; every other event keeps the post-switch collector call below
        // so, e.g., `session_end`'s `task_end` still emits after the turn's
        // `chat_end` (natural order). `apmeHandledEarly` prevents a double-run.
        let normalizedApmeHook = Self.normalizeApmeObservedHook(
            event: event,
            json: apmeEnrichedHookPayload(json: json, sessionId: sessionId),
            sessionId: sessionId
        )
        if event == "codex_stop", let sessionId, let hook = normalizedApmeHook,
           let collector = apmeCollector, !collector.hasRun(sessionId), json["synthetic_stop"] as? Bool != true {
            let bare = Self.codexBareId(sessionId)
            let read: (URL?) -> [String]? = { root in
                guard let file = CodexRolloutResponseReader.locateRollout(sessionId: bare, sessionsRoot: root) else { return nil }
                return CodexRolloutResponseReader.tailLines(atPath: file.path, maxBytes: ApmeReviewRules.usageTailBytes)
            }
            let scoped = AppPreferences.shared.withCodexDirectoryAccess { read($0.appendingPathComponent("sessions", isDirectory: true)) }
            if let lines = scoped ?? read(nil),
               let recovered = CodexRolloutResponseReader.handoverPrompt(lines, boot: observationStartedAt) {
                var payload = hook.payload
                payload["prompt"] = recovered.prompt
                collector.handleHook(event: "user_prompt_submit", data: payload, recoveredStart: recovered.start)
            }
        }
        var apmeHandledEarly = false
        if normalizedApmeHook?.event == "user_prompt_submit", let hook = normalizedApmeHook {
            if hook.payload["agent_type"] as? String == "codex-cli", let sessionId,
               let collector = apmeCollector, collector.activeTurnStartedAt(sessionId: sessionId) != nil {
                let prior = codexReply(sessionId: sessionId, json: json, requireCompletion: true)
                if let text = prior.text {
                    collector.setTurnResponse(text, sessionId: sessionId)
                    collector.handleHook(event: "stop", data: ["session_id": sessionId, "synthetic_stop": true])
                }
            }
            apmeCollector?.handleHook(event: hook.event, data: hook.payload)
            apmeHandledEarly = true
        }

        // Remember the session's transcript path (every Claude hook carries
        // one) so an eviction-time force-close — which has no fresh hook
        // payload — can still recover the turn's final text from the
        // transcript tail.
        if let sessionId, !isCodexEvent, !isOpenCodeEvent,
           let tp = json["transcript_path"] as? String, !tp.isEmpty {
            claudeTranscriptPathBySession[sessionId] = tp
        }

        // A held Codex approval waits inside one turn. The turn ending (Ctrl+C,
        // stop, a new prompt) releases it before the state below is applied —
        // the hold would otherwise keep `updateSessionHookState` out.
        if isCodexEvent, let sessionId, codexHoldRequestBySession[sessionId] != nil,
           CodexApprovalHoldRules.releasingEvents.contains(event) {
            await releaseCodexHold(sessionId: sessionId)
        }

        if event.hasPrefix("opencode_"), let sessionId, var entry = pushedSessionsById[sessionId] {
            entry.controllerInput = json["observer_only"] as? Bool != true
            pushedSessionsById[sessionId] = entry
        }

        switch event {
        case "codex_session_start":
            _ = stateMachine.transition(trigger: "session_start", source: .hook)
            let projectName = ProjectNameResolver.projectName(fromHookPayload: json)
            if !projectName.isEmpty { stateMachine.projectName = projectName }
            if let sessionId {
                let codexAgentType = codexObservedAgentType(sessionId: sessionId)
                var entry: DaemonSessionEntry
                if let existing = pushedSessionsById[sessionId] {
                    entry = existing
                    if entry.projectName.isEmpty && !projectName.isEmpty { entry.projectName = projectName }
                } else {
                    entry = DaemonSessionEntry(
                        id: sessionId,
                        port: Int(port),
                        pid: 0,
                        projectName: projectName,
                        agentType: codexAgentType,
                        tmuxSession: nil,
                        tty: nil,
                        parentTty: nil,
                        startedAt: ISO8601DateFormatter().string(from: Date())
                    )
                }
                entry.agentType = codexAgentType
                entry.state = entry.state ?? "idle"
                entry.controlMode = "observed"
                pushedSessionsById[sessionId] = entry
                upsertIntoCachedSessions(entry)
                codexRegisterNewTurnSignal(sessionId: sessionId)
                broadcastSessionsList()
            }
        case "session_start":
            if let sessionId {
                pendingAskBySession.removeValue(forKey: sessionId)
                askPressGuardUntil.removeValue(forKey: sessionId)
            }
            _ = stateMachine.transition(trigger: "session_start", source: .hook)
            let projectName = ProjectNameResolver.projectName(fromHookPayload: json)
            if !projectName.isEmpty { stateMachine.projectName = projectName }
            // App Store standalone: hook POST is the only Claude Code session
            // signal (sandbox blocks sessions.json; no WS push arrives without
            // the external Node bridge). Synthesize an entry keyed on Claude's
            // session_id so dashboards populate — a later session_push_register
            // with the same id merges cleanly via upsertIntoCachedSessions.
            //
            // agentType MUST be "claude-code" — it's the canonical value every
            // downstream creature renderer allowlists (Pixoo Swift/Node, plugin,
            // Android). Using bare "claude" here made hook-only sessions invisible
            // on every surface except the macOS Terrarium (which uses a denylist).
            if let sessionId {
                var entry = DaemonSessionEntry(
                    id: sessionId,
                    port: Int(port),
                    pid: 0,
                    projectName: projectName,
                    agentType: "claude-code",
                    tmuxSession: nil,
                    tty: nil,
                    parentTty: nil,
                    startedAt: ISO8601DateFormatter().string(from: Date()),
                    // Same-id coexistence with session_push_register (a managed
                    // bridge whose hook was misrouted here, or a resume): this
                    // overwrite must not zero a --weight pin the register carried.
                    weight: pushedSessionsById[sessionId]?.weight
                )
                entry.state = "idle"
                entry.controlMode = "observed"
                pushedSessionsById[sessionId] = entry
                upsertIntoCachedSessions(entry)
                broadcastSessionsList()
            }
        case "user_prompt_submit":
            if let sessionId {
                pendingAskBySession.removeValue(forKey: sessionId)
                askPressGuardUntil.removeValue(forKey: sessionId)
            }
            _ = stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
            // Steering: the user re-engaged in the terminal — a pending soft
            // STOP is moot and queued deck directives are superseded.
            if let sessionId {
                Task { @DaemonActor [weak self] in
                    if await ObservedSteering.shared.clearOnUserPrompt(sessionId: sessionId) {
                        self?.updateObservedBadges(sessionId: sessionId, stopRequested: false, queued: 0)
                    }
                }
            }
            updateSessionHookState(sessionId: sessionId, state: "processing")
            // Timeline: user's question opens a chat turn so the dashboard
            // renders Claude Code activity alongside OpenClaw/OpenCode. Before
            // this, only tool_start/tool_end entries appeared (via OpenClaw
            // path) and Claude Code conversations looked empty on the timeline.
            // The collector already ran (apmeHandledEarly) so the session's
            // active task reflects the task THIS prompt belongs to — tag the
            // row with it so follow-up prompts nest under one task header.
            // MUST be the session-scoped lookup: the legacy `activeTaskId`
            // var returns whichever session most recently opened, which under
            // concurrent sessions stamped another session's taskId here
            // (cross-session subtree contamination).
            appendClaudeCodeChatStart(json: json, sessionId: sessionId, taskId: apmeCollector?.activeTaskId(sessionId: sessionId))
        case "stop":
            if let sessionId {
                pendingAskBySession.removeValue(forKey: sessionId)
                askPressGuardUntil.removeValue(forKey: sessionId)
            }
            _ = stateMachine.transition(trigger: "stop", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "idle", clearTool: true)
            // Timeline: close the turn. `last_assistant_message` is the hook
            // payload field Claude Code populates (~18% reliable per DEV log
            // note) — when present we emit a chat_response; otherwise just
            // chat_end. Tool-only turns fall through to empty chat_end.
            appendClaudeCodeChatEnd(json: json, sessionId: sessionId)
        case "session_end":
            if Self.hubDisconnectsOnSessionEnd(endedSessionId: sessionId, liveSessionIds: hubLiveSessionIds) {
                _ = stateMachine.transition(trigger: "session_end", source: .hook)
            }
            if let sessionId {
                observedHookProcessIDs.removeValue(forKey: sessionId)
                let expiredEntry = pushedSessionsById[sessionId]
                let isCodex = expiredEntry.map { Self.isCodexSession(sessionId: sessionId, entry: $0) } ?? false
                if isCodex {
                    if codexTurnAnchors.hasOpenTurn(sid: sessionId) {
                        appendCodexChatEnd(json: json, sessionId: sessionId, interrupted: true)
                    }
                } else {
                    if claudeTurnAnchors.hasOpenTurn(sid: sessionId) {
                        // Real payload (not [:]) — SessionEnd carries
                        // transcript_path, letting the force-close recover the
                        // turn's final text from the transcript tail.
                        appendClaudeCodeChatEnd(json: json, sessionId: sessionId, interrupted: true)
                    }
                }

                pushedSessionsById.removeValue(forKey: sessionId)
                cachedSessions.removeAll { $0.id == sessionId }
                codexProcessingTouchedAtBySession.removeValue(forKey: sessionId)
                lastTerminalCodexEventBySession.removeValue(forKey: sessionId)
                codexTerminalTombstoneBySession.removeValue(forKey: sessionId)
                codexInteractiveSessionIds.remove(sessionId)
                codexProjectNameBySession.removeValue(forKey: sessionId)
                clearCodexTurnAnchor(sid: sessionId)
                codexLastPromptTopicBySession.removeValue(forKey: sessionId)
                codexCurrentToolBySession.removeValue(forKey: sessionId)
                clearClaudeTurnAnchor(sid: sessionId)
                claudeLastPromptTopicBySession.removeValue(forKey: sessionId)
                claudeTranscriptPathBySession.removeValue(forKey: sessionId)
                pendingAskBySession.removeValue(forKey: sessionId)
                Task { await ObservedSteering.shared.clearSession(sessionId: sessionId) }
                broadcastSessionsList()
            }
        case "tool_start":
            stateMachine.currentTool = json["tool_name"] as? String
            stateMachine.toolInput = json["tool_input"] as? String
            // A tool START proves a turn is running (the table's `tool_activity`
            // rows; Node `recoverProcessingFromToolActivity('start')`): it
            // reopens a hub another session's end dropped, and recovers a
            // dropped prompt. Awaiting states keep their own exits.
            if stateMachine.state == .idle || stateMachine.state == .disconnected {
                _ = stateMachine.transition(trigger: "tool_activity", source: .hook)
            }
            if let sessionId,
               let ask = Self.askUserQuestionGroups(from: json),
               pushedSessionsById[sessionId] != nil {
                pendingAskBySession[sessionId] = PendingAsk(
                    toolUseId: ask.toolUseId, groups: ask.groups)
                projectPendingAsk(sessionId: sessionId)
                DaemonLogger.shared.debug(
                    "Hook",
                    "AskUserQuestion awaiting_option set for \(sessionId) tool=\(ask.toolUseId) groups=\(ask.groups.count)"
                )
                broadcastSessionsList()
            } else if sessionId.map({ pendingAskBySession[$0] != nil }) != true {
                updateSessionHookState(
                    sessionId: sessionId,
                    state: "processing",
                    currentTool: json["tool_name"] as? String
                )
            }
        case "tool_end", "tool_failure":
            stateMachine.currentTool = nil; stateMachine.toolInput = nil
            if event == "tool_end" { stateMachine.toolCalls += 1 }
            // Steering learner: a PostToolUse right after an undecided gate
            // release with no permission_prompt Notification in between means
            // Claude auto-approved the call — never hold that signature again.
            if event == "tool_end", let sessionId {
                let tool = json["tool_name"] as? String
                let toolUseId = json["tool_use_id"] as? String
                Task { await ObservedSteering.shared.noteToolEnd(sessionId: sessionId, tool: tool, toolUseId: toolUseId) }
            }
            if let sessionId,
               json["tool_name"] as? String == "AskUserQuestion",
               let pendingId = pendingAskBySession[sessionId]?.toolUseId,
               json["tool_use_id"] as? String == pendingId {
                pendingAskBySession.removeValue(forKey: sessionId)
                DaemonLogger.shared.debug(
                    "Hook",
                    "AskUserQuestion awaiting_option cleared by \(event) for \(sessionId) tool=\(pendingId)"
                )
                updateSessionHookState(sessionId: sessionId, state: "processing", clearTool: true)
            } else if sessionId.map({ pendingAskBySession[$0] != nil }) != true {
                // Stay "processing" between tool boundaries — `stop` drops the
                // session back to idle when the turn finishes.
                updateSessionHookState(sessionId: sessionId, state: "processing", clearTool: true)
            }
        case "notification":
            // Display-only attention: Claude emits a Notification hook with
            // `notification_type: "permission_prompt"` only when it actually
            // renders a permission prompt to the user (auto-approved tools fire
            // PreToolUse but never a permission Notification — the failure mode
            // that killed the old PreToolUse gate). The hook carries free-text
            // `message` and no structured options, so we surface
            // "awaiting + question" only; every surface renders the
            // respond-in-terminal path (no fabricated Allow/Deny, no requestId).
            // Cleared naturally by the next tool/stop/prompt hook via
            // updateSessionHookState; 180s evictStaleHookSessions is the backstop.
            let message = json["message"] as? String ?? ""
            let notificationType = json["notification_type"] as? String
            if Self.isPermissionNotification(notificationType: notificationType, message: message), let sessionId,
               pushedSessionsById[sessionId] != nil {
                // Steering learner: a genuine terminal prompt appeared — recent
                // undecided gate releases were real prompts, learn nothing.
                Task { await ObservedSteering.shared.notePermissionPromptShown(sessionId: sessionId) }
                // AskUserQuestion emits this generic permission notification
                // after its structured PreToolUse, a held gate owns its
                // requestId, and PermissionRequest already showed this prompt
                // with its tool: the Notification replaces none of them.
                showClaudePermissionPrompt(sessionId: sessionId, signal: .notification, question: message)
            }
        case "codex_user_prompt_submit":
            _ = stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "processing")
            appendCodexChatStart(json: json, sessionId: sessionId)
            // Re-engage: a new prompt on a thread that previously hit
            // codex_stop should not still be reaped by codexPostTerminalTTL,
            // and marks the thread interactive (multi-turn ≠ companion task).
            if let sessionId { codexRegisterNewTurnSignal(sessionId: sessionId) }
        case "codex_tool_start":
            stateMachine.currentTool = json["tool_name"] as? String
            stateMachine.toolInput = json["tool_input"] as? String
            appendCodexToolEvent(json: json, sessionId: sessionId, completed: false)
            updateSessionHookState(
                sessionId: sessionId,
                state: "processing",
                currentTool: json["tool_name"] as? String
            )
        case "codex_tool_end":
            stateMachine.currentTool = nil
            stateMachine.toolInput = nil
            stateMachine.toolCalls += 1
            appendCodexToolEvent(json: json, sessionId: sessionId, completed: true)
            updateSessionHookState(sessionId: sessionId, state: "processing", clearTool: true)
        case "codex_stop":
            _ = stateMachine.transition(trigger: "stop", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "idle", clearTool: true)
            appendCodexChatEnd(json: json, sessionId: sessionId)
            // Stamp terminal time so codexPostTerminalTTL can reap the
            // ephemeral companion-task entry well before pushedSessionStaleTTL.
            if let sessionId { lastTerminalCodexEventBySession[sessionId] = Date() }
        case "codex_permission_request":
            let reviewer = await codexApprovalReviewer(json: json)
            guard let sessionId, let approvalProbe,
                  codexApprovalProbes[sessionId]?[approvalProbe] != nil else { break }
            // PermissionRequest runs before reviewer routing. Only confirmed
            // user review proves a human wait; automatic and unknown evidence
            // must not create Attention or intercept the approval flow.
            // The next lifecycle hook on the session ends the wait:
            // an approval runs the tool, a denial or Ctrl+C ends the turn, a
            // new prompt supersedes it — all of which pass through
            // updateSessionHookState and overwrite the state. A held device
            // approval owns the prompt and its button until it is released, so
            // a parallel call's notification must not swap the question.
            if codexHoldRequestBySession[sessionId] == nil,
               CodexApprovalHoldRules.needsHuman(reviewer) {
                showCodexApprovalPrompt(
                    sessionId: sessionId, question: Self.codexPermissionQuestion(json), requestId: nil)
            } else if codexHoldRequestBySession[sessionId] == nil,
                      pushedSessionsById[sessionId]?.state == "awaiting_permission" {
                updateSessionHookState(sessionId: sessionId, state: "processing")
            }
        case "codex_interrupt":
            // The user's Ctrl+C on an active turn: no Stop follows, so close
            // the turn here as interrupted (the APME normalization above
            // stamps `interrupted` for the collector).
            _ = stateMachine.transition(trigger: "stop", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "idle", clearTool: true)
            appendCodexChatEnd(json: json, sessionId: sessionId, interrupted: true)
            if let sessionId { lastTerminalCodexEventBySession[sessionId] = Date() }
        case "codex_turn_complete":
            // Codex notify currently emits exactly one event per turn:
            // `agent-turn-complete`. There's no matching `turn_start` on
            // the notify channel — OTel covers progress in-flight; notify
            // just confirms the close. Treat it like Claude's `stop`:
            // global processing → idle, per-session idle, count the turn.
            //
            // The resurrection path above already populated agentType +
            // projectName when this is the first time we've seen the
            // thread; here we only need to make sure agentType is right
            // (notify can race ahead of the OTel turn_start span when
            // both signals are configured).
            if let sessionId, var entry = pushedSessionsById[sessionId] {
                entry.agentType = codexObservedAgentType(sessionId: sessionId)
                pushedSessionsById[sessionId] = entry
                upsertIntoCachedSessions(entry)
            }
            _ = stateMachine.transition(trigger: "stop", source: .hook)
            stateMachine.toolCalls += 1
            updateSessionHookState(sessionId: sessionId, state: "idle", clearTool: true)
            appendCodexChatEnd(json: json, sessionId: sessionId)
            if let sessionId { lastTerminalCodexEventBySession[sessionId] = Date() }
        case "opencode_session_start":
            _ = stateMachine.transition(trigger: "session_start", source: .hook)
            if let sessionId {
                let resolved = Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json))
                let existing = pushedSessionsById[sessionId]
                // Keep a richer existing label (the SSE observer prefers the
                // session title) over the hook's cwd-derived one; only the
                // "OpenCode" display fallback is upgradeable.
                let projectName = Self.nonEmptyString(existing?.projectName)
                    .flatMap { $0 == Self.openCodeFallbackProjectName ? nil : $0 }
                    ?? resolved
                    ?? Self.openCodeFallbackProjectName
                var entry = existing ?? DaemonSessionEntry(id: sessionId, port: Int(port), pid: 0,
                    projectName: projectName, agentType: "opencode", tmuxSession: nil, tty: nil,
                    parentTty: nil, startedAt: ISO8601DateFormatter().string(from: Date()))
                entry.projectName = projectName
                entry.controllerInput = json["observer_only"] as? Bool != true
                entry.state = entry.state ?? "idle"
                entry.controlMode = "observed"
                pushedSessionsById[sessionId] = entry
                upsertIntoCachedSessions(entry)
                broadcastSessionsList()
            }
        case "opencode_user_prompt_submit":
            _ = stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "processing")
            appendOpenCodeChatStart(json: json, sessionId: sessionId)
        case "opencode_tool_start":
            stateMachine.currentTool = json["tool_name"] as? String
            stateMachine.toolInput = json["tool_input"] as? String
            appendOpenCodeToolEvent(json: json, sessionId: sessionId, completed: false)
            updateSessionHookState(
                sessionId: sessionId,
                state: "processing",
                currentTool: json["tool_name"] as? String
            )
        case "opencode_tool_end":
            stateMachine.currentTool = nil
            stateMachine.toolInput = nil
            stateMachine.toolCalls += 1
            appendOpenCodeToolEvent(json: json, sessionId: sessionId, completed: true)
            updateSessionHookState(sessionId: sessionId, state: "processing", clearTool: true)
        case "opencode_stop":
            _ = stateMachine.transition(trigger: "stop", source: .hook)
            updateSessionHookState(sessionId: sessionId, state: "idle", clearTool: true)
            appendOpenCodeChatEnd(json: json, sessionId: sessionId)
        case "opencode_session_end":
            if let sessionId { observedHookProcessIDs.removeValue(forKey: sessionId) }
            // The current observer plugin never posts this (session teardown
            // is TTL-evicted) — accepted for forward-compatibility.
            if Self.hubDisconnectsOnSessionEnd(endedSessionId: sessionId, liveSessionIds: hubLiveSessionIds) {
                _ = stateMachine.transition(trigger: "session_end", source: .hook)
            }
            if let sessionId {
                if openCodeTurnAnchors.hasOpenTurn(sid: sessionId) {
                    appendOpenCodeChatEnd(json: json, sessionId: sessionId, interrupted: true)
                }
                pushedSessionsById.removeValue(forKey: sessionId)
                cachedSessions.removeAll { $0.id == sessionId }
                openCodeTurnAnchors.clear(sid: sessionId)
                openCodeLastPromptTopicBySession.removeValue(forKey: sessionId)
                openCodeLastResponseBySession.removeValue(forKey: sessionId)
                broadcastSessionsList()
            }
        default: break
        }
        if let sessionId,
           isOpenCodeEvent || isCodexEvent || pushedSessionsById[sessionId]?.agentType == "claude-code",
           pushedSessionsById[sessionId] != nil,
           let pid = json["agentdeck_pid"] as? Int, pid > 1 {
            observedHookProcessIDs[sessionId] = pid
        }
        if let sessionId, pushedSessionsById[sessionId] != nil {
            if event == "session_start" || event == "codex_session_start" {
                localSessionOrigins.removeValue(forKey: sessionId)
            }
            if let workspace {
                let previous = localSessionOrigins[sessionId]
                let identity = ProcessEnumerator.localProcess(pid: workspace.pid)?.identity
                let samePID = identity != nil && previous?.identity == identity
                let iTermSessionID = workspace.iTermSessionID ?? (samePID ? previous?.iTermSessionID : nil)
                if !samePID || previous?.iTermSessionID != iTermSessionID {
                    localSessionOrigins[sessionId] = ProcessEnumerator.localProcess(pid: workspace.pid).map {
                        LocalSessionOrigin(identity: $0.identity, iTermSessionID: iTermSessionID)
                    }
                }
            }
        }
        if let sessionId, !isOpenCodeEvent {
            noteObservedAgentSettings(event: event, json: json, sessionId: sessionId, isCodex: isCodexEvent)
        }
        if isOpenCodeEvent, let sessionId {
            applyOpenCodeWait(sessionId: sessionId, event: event,
                id: (json["permission_id"] as? String) ?? (json["question_id"] as? String),
                title: json["title"] as? String, answerable: json["observer_only"] as? Bool != true,
                prompt: OpenCodeDeviceQuestion.parse(json["questions"]),
                questionAnswerable: json["question_answerable"] as? Bool == true,
                replyFailed: json["reply_failed"] as? Bool == true)
        }


        // APME: Claude, Codex and OpenCode all cross one agent-neutral
        // lifecycle boundary. The source-specific switch above still owns
        // session/timeline behaviour; the collector only sees normalized
        // session_start / prompt / tool / stop / session_end events. Running
        // prompt boundaries early lets their timeline rows receive the newly
        // opened task id. Storage's existing duplicate-turn guard and
        // UNIQUE(task_id, dedup_key) collapse hook/SSE echoes inside one DB.
        if !apmeHandledEarly, let hook = normalizedApmeHook {
            Self.stampApmeStopIdentity(hook, collector: apmeCollector)
            if (hook.event == "stop" || hook.event == "session_end"), let sessionId, let collector = apmeCollector,
               let start = collector.activeTurnStartedAt(sessionId: sessionId),
               let agent = hook.payload["agent_type"] as? String, agent == "codex-cli" || agent == "claude-code" {
                let codex = agent == "codex-cli"
                let path = Self.nonEmptyString(json["transcript_path"])
                let read: (URL?) -> [String]? = { root in
                    let file = path ?? (codex ? CodexRolloutResponseReader.locateRollout(
                        sessionId: Self.codexBareId(sessionId), sessionsRoot: root)?.path : nil)
                    return file.flatMap { CodexRolloutResponseReader.tailLines(atPath: $0, maxBytes: ApmeReviewRules.usageTailBytes) }
                }
                let scoped = codex ? AppPreferences.shared.withCodexDirectoryAccess {
                    read($0.appendingPathComponent("sessions", isDirectory: true))
                } : nil
                if let lines = scoped ?? read(nil),
                   let usage = CodexRolloutResponseReader.usageFromTail(lines, codex: codex, startedAt: start) {
                    collector.addUsageIncrement(inputTokens: usage.input, outputTokens: usage.output,
                                                costUsd: nil, sessionId: sessionId)
                }
            }
            apmeCollector?.handleHook(event: hook.event, data: hook.payload)
        }
        // Coordination evidence carried BY the hook itself (the Node daemon's
        // `CoordinationTracker` hook half): a received cross-session envelope
        // and a SendMessage call. Process-table evidence (spawned workers,
        // background jobs) is Node-only — the sandboxed daemon has no ps.
        noteCoordinationEvidence(event: event, json: json, sessionId: sessionId)
        if let sid = sessionId {
            // The generated tracker normalizes every supported source family.
            // A local Codex-only mapping previously discarded OpenCode waits.
            let rawSid = ObservedAgentRules.rawSessionId(sid)
            let now = Self.wireEpochMs(Date().timeIntervalSince1970 * 1000)
            if ciWaits.note(rawSid, event: event, json: json, now: now) {
                let wait = ciWaits.snapshot(rawSid, now: now)
                var entry = DaemonTimelineEntry(ts: Double(now), type: "scheduled",
                    raw: wait == nil ? "CI wait ended · result unconfirmed" : "CI wait requested",
                    detail: nil, approvalId: nil, status: nil,
                    agentType: isCodexEvent ? "codex-cli" : isOpenCodeEvent ? "opencode" : "claude-code", repeatCount: nil, automated: nil)
                entry.sessionId = rawSid
                entry.summaryKind = "none"
                if await timelineStore.add(entry, bypassSuppression: true) {
                    broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)])
                }
                broadcastSessionsList()
            }
        }


        // Attribute the next state_update + timeline entries to the session
        // that fired this hook: remember the sessionId, and mirror the
        // session's projectName onto the global StateMachine so downstream
        // timeline generators (client-side StateTimelineGenerator) label
        // events with the correct project. Without this the global
        // projectName stays stuck on whichever session most recently fired
        // `session_start`, so cross-session interleaving mislabels entries.
        if let sessionId {
            lastHookAtByPushedSession[sessionId] = Date()
            currentHookSessionId = sessionId
            hubDriver = .hook
            if let proj = pushedSessionsById[sessionId]?.projectName, !proj.isEmpty {
                stateMachine.projectName = proj
            }
        }
        if event == "session_end", let sessionId {
            lastHookAtByPushedSession.removeValue(forKey: sessionId)
            codexProcessingTouchedAtBySession.removeValue(forKey: sessionId)
            if currentHookSessionId == sessionId { currentHookSessionId = nil; if hubDriver == .hook { hubDriver = .none } }
            // Every child the session had ends with it — a lost SubagentStop
            // must not pin "+N" on a row that no longer exists. Children are
            // keyed by the BARE session uuid; codex/opencode rows carry a
            // prefix, so drop both spellings.
            subagentCensus.removeValue(forKey: sessionId)
            subagentCensus.removeValue(forKey: ObservedAgentRules.rawSessionId(sessionId))
        }

        broadcastStateUpdate()
    }

    /// Handle a `client_register` announcement from a rich UI surface
    /// (currently: Elgato Stream Deck plugin). Updates `cachedStreamDeck`
    /// with the device roster the plugin claims to drive so the Dashboard
    /// Downstream rail can render a Stream Deck row. The conn id is stored
    /// so `handleClientDisconnect` can evict the entry the moment that
    /// exact WS closes; only `streamdeck-plugin` is recognized for now,
    /// future client types slot in here.
    private func handleClientRegister(_ cmd: [String: Any], from conn: WebSocketConnection) {
        // Refuse registrations from a connection that has already
        // closed. Network.framework can deliver a final data packet
        // and the FIN in the same receive callback, which schedules a
        // `handleClientRegister` Task and a `handleClientDisconnect`
        // Task back-to-back. Swift concurrency does not guarantee
        // FIFO ordering across independent MainActor Tasks, so the
        // disconnect can run first — leaving us about to write a
        // registration that nothing will ever evict (no further close
        // events come for a dead conn, so it would survive until the
        // 120 s TTL). The synchronous `markDisconnected` flag set in
        // the WS receive callback prevents that regardless of which
        // order the Tasks land in.
        if conn.isDisconnected {
            DaemonLogger.shared.debug("Daemon", "client_register dropped: WS already closed")
            return
        }
        if let offer = cmd["surface"] as? [String: Any] {
            switch Self.negotiateSurface(offer) {
            case .success(let negotiation):
                surfaceNegotiations[conn.id] = negotiation
                let welcome: [String: Any] = [
                    "type": "surface_welcome", "protocol": 1,
                    "profile": negotiation.profile,
                    "capabilities": negotiation.capabilities,
                    "serverVersion": AppMetadata.current.version,
                ]
                if let data = welcome.jsonData { conn.send(data) }
                DaemonLogger.shared.debug(
                    "Daemon",
                    "Surface negotiated \(negotiation.profile) client=\(negotiation.clientId) product=\(negotiation.productId)"
                )
            case .failure(let error):
                let failure: [String: Any] = [
                    "type": "surface_error", "error": error.code, "message": error.message,
                ]
                if let data = failure.jsonData { conn.send(data) }
                conn.close()
                return
            }
        }
        if assistantRegistry.register(cmd, connection: conn.id,
                                      localOwner: conn.localIntegrationClient && !relayHub.contains(conn.id),
                                      surface: surfaceNegotiations[conn.id] != nil) {
            broadcastSessionsList()
        }
        guard let clientType = cmd["clientType"] as? String else { return }
        switch clientType {
        case "mac-dashboard", "ios-dashboard":
            break // Registered above. Neither dashboard advertises physical devices.
        case "streamdeck-plugin":
            let devices = (cmd["devices"] as? [[String: Any]]) ?? []
            cachedStreamDeck = StreamDeckRegistration(
                connectionId: conn.id,
                devices: devices,
                updatedAt: Date()
            )
            DaemonLogger.shared.debug("Daemon", "client_register streamdeck-plugin devices=\(devices.count)")
            broadcastStateUpdate()
        case "eink-device":
            // Wi-Fi WebSocket e-ink panel (XTeink X3 …). Pure self-rendered LAN
            // client like an ESP32 board — it just volunteers its roster so the
            // dashboard can show an E-ink row. Evicted when this WS closes.
            let devices = (cmd["devices"] as? [[String: Any]]) ?? []
            cachedEinkDevices[conn.id] = StreamDeckRegistration(
                connectionId: conn.id,
                devices: devices,
                updatedAt: Date()
            )
            DaemonLogger.shared.debug("Daemon", "client_register eink-device devices=\(devices.count)")
            broadcastStateUpdate()
        case "android-dashboard":
            // Android dashboard app (tablet / e-ink launcher) over Wi-Fi WS —
            // volunteers its device identity so the topology can show an
            // Android row on both tiers (ADB covers only USB + CLI daemon).
            let devices = (cmd["devices"] as? [[String: Any]]) ?? []
            cachedAndroidDashboards[conn.id] = StreamDeckRegistration(
                connectionId: conn.id,
                devices: devices,
                updatedAt: Date()
            )
            DaemonLogger.shared.debug("Daemon", "client_register android-dashboard devices=\(devices.count)")
            broadcastStateUpdate()
        case "tui":
            // `agentdeck dashboard` terminal client — volunteers its host name
            // so the topology can show a TUI row while the terminal is open.
            let devices = (cmd["devices"] as? [[String: Any]]) ?? []
            cachedTuiDashboards[conn.id] = StreamDeckRegistration(
                connectionId: conn.id,
                devices: devices,
                updatedAt: Date()
            )
            DaemonLogger.shared.debug("Daemon", "client_register tui devices=\(devices.count)")
            broadcastStateUpdate()
        case "ulanzi-plugin":
            // Ulanzi Studio is the sole D200H driver. Its WebSocket presence is
            // the device-health signal surfaced to every dashboard client.
            let wasAbsent = ulanziPluginConnectionIds.isEmpty
            if ulanziPluginConnectionIds.insert(conn.id).inserted {
                if wasAbsent {
                    DaemonLogger.shared.debug("Daemon", "client_register ulanzi-plugin — D200H connected")
                }
                broadcastStateUpdate()
            }
        default:
            DaemonLogger.shared.debug("Daemon", "client_register ignored clientType=\(clientType)")
        }
    }

    /// Register a WiFi-WS ESP32 board from its spontaneous `device_info`
    /// announcement. Keyed by WS connection like the other volunteer rosters —
    /// evicted the moment the board's socket closes, TTL as the safety net.
    /// Keep identity plus operator-visible diagnostics. A battery e-ink board
    /// may only ever announce over WiFi during its wake window, so dropping
    /// refresh counters here would make Swift-daemon evaluation impossible.
    private func handleWifiEsp32DeviceInfo(_ cmd: [String: Any], from conn: WebSocketConnection) {
        if conn.isDisconnected { return }
        guard let board = cmd["board"] as? String, !board.isEmpty else { return }
        var info: [String: Any] = ["board": board]
        for key in ["productId", "productName", "surfaceProfile", "sourceProvider", "updateChannel"] {
            if let value = cmd[key] as? String, !value.isEmpty { info[key] = value }
        }
        if let protocolMajor = cmd["surfaceProtocol"] as? Int { info["surfaceProtocol"] = protocolMajor }
        if let ip = cmd["ip"] as? String, !ip.isEmpty { info["ip"] = ip }
        if let version = cmd["version"] as? String { info["version"] = version }
        if let hash = cmd["buildHash"] as? String { info["buildHash"] = hash }
        if let rev = cmd["protocolRevision"] as? Int { info["protocolRevision"] = rev }
        // OTA capability flags — the /esp32/ota precheck reads these from the
        // registration (Node parity: registerWifiEsp32 keeps them too).
        if let ota = cmd["otaSupported"] as? Bool { info["otaSupported"] = ota }
        if let slot = cmd["otaSlotSize"] as? Int { info["otaSlotSize"] = slot }
        if let reason = cmd["otaReason"] as? String { info["otaReason"] = reason }
        if let count = cmd["repaintCount"] as? Int { info["repaintCount"] = count }
        if let count = cmd["fullRefreshCount"] as? Int { info["fullRefreshCount"] = count }
        let identity = wifiEsp32Identity(board: board, ip: info["ip"] as? String)
        let identityPresent = wifiEsp32IdentityPresent(identity)
        cachedWifiEsp32[conn.id] = StreamDeckRegistration(
            connectionId: conn.id,
            devices: [info],
            updatedAt: Date()
        )
        wifiEsp32Conns[conn.id] = conn
        // A reconnect that lands within the flap-damp grace cancels the pending
        // eviction: the board never really left, so no roster broadcast. Keyed
        // by board+ip so a fresh connection id doesn't read as a new device.
        if let pending = pendingWifiEsp32Evictions[identity] {
            pending.cancel()
            pendingWifiEsp32Evictions[identity] = nil
            DaemonLogger.shared.throttledDebug(
                "Daemon", key: "wifi-esp32-reconnect-\(identity)",
                "WiFi ESP32 reconnected: \(board) @ \(info["ip"] as? String ?? "no-ip")",
                minInterval: 30)
            return
        }
        // Genuinely new board+ip identity → topology changed. Coalesced so a
        // burst of first-time connects still collapses into one broadcast.
        if !identityPresent {
            DaemonLogger.shared.debug("Daemon", "WiFi ESP32 registered: \(board) @ \(info["ip"] as? String ?? "no-ip")")
            scheduleStateBroadcast()
        }
    }

    /// WiFi ESP32 module-health snapshot with single-path transport dedup:
    /// a board that is ALSO live on USB serial keeps `serialActive: true` so
    /// the topology can suppress the redundant row (serial is the driving
    /// path; the WiFi socket is a hot standby). Mirrors
    /// `isWifiTransportRedundant` in bridge/src/daemon-server.ts — match by
    /// board id, confirmed by IP when both sides report one.
    private func wifiEsp32HealthSnapshot() -> [String: Any]? {
        guard !cachedWifiEsp32.isEmpty else { return nil }
        var serialBoards: [(board: String, ip: String?)] = []
        if let conns = cachedSerialStatus?["connections"] as? [[String: Any]] {
            for c in conns where (c["connected"] as? Bool) == true {
                if let di = c["deviceInfo"] as? [String: Any], let b = di["board"] as? String {
                    serialBoards.append((b, di["ip"] as? String))
                }
            }
        }
        let devices: [[String: Any]] = cachedWifiEsp32.values.flatMap { $0.devices }.map { info in
            var d = info
            let board = info["board"] as? String ?? ""
            let ip = info["ip"] as? String
            d["serialActive"] = serialBoards.contains { s in
                s.board == board && (s.ip == nil || ip == nil || s.ip == ip)
            }
            // Close-driven eviction keeps this roster live-only; the field
            // exists for Node-daemon wire parity (Node ages entries out).
            d["stale"] = false
            return d
        }
        return ["available": true, "devices": devices]
    }

    // MARK: - WiFi OTA (Node parity: performWifiEsp32Ota in daemon-server.ts)

    /// The target's CURRENTLY-registered live socket. Re-resolved on every
    /// OTA send because a board re-registers a fresh connection after the
    /// WiFi-flash coexistence drop; when the old socket's close hasn't been
    /// processed yet, prefer the newest registration.
    private func liveWifiEsp32Connection(forKey key: String) -> WebSocketConnection? {
        var best: (conn: WebSocketConnection, updatedAt: Date)?
        for (connId, reg) in cachedWifiEsp32 {
            guard let dev = reg.devices.first,
                  let board = dev["board"] as? String,
                  wifiEsp32Identity(board: board, ip: dev["ip"] as? String) == key,
                  let conn = wifiEsp32Conns[connId], !conn.isDisconnected else { continue }
            if best == nil || reg.updatedAt > best!.updatedAt {
                best = (conn, reg.updatedAt)
            }
        }
        return best?.conn
    }

    private func setupWifiOta() {
        esp32Ota.resolveTarget = { [weak self] target in
            guard let self else { throw ESP32WifiOtaManager.OtaError.noTarget(target) }
            // `target` may be a board name, a "board:ip" key, or a bare IP —
            // dedup by identity so the old and new socket of one flapping
            // board never read as an ambiguous pair.
            var matches: [String: ESP32WifiOtaManager.ResolvedTarget] = [:]
            for (connId, reg) in self.cachedWifiEsp32 {
                guard let dev = reg.devices.first,
                      let board = dev["board"] as? String,
                      let conn = self.wifiEsp32Conns[connId], !conn.isDisconnected else { continue }
                let ip = dev["ip"] as? String
                let key = self.wifiEsp32Identity(board: board, ip: ip)
                guard key == target || board == target || ip == target else { continue }
                matches[key] = ESP32WifiOtaManager.ResolvedTarget(
                    key: key,
                    board: board,
                    otaSupported: dev["otaSupported"] as? Bool ?? false,
                    otaSlotSize: dev["otaSlotSize"] as? Int,
                    otaReason: dev["otaReason"] as? String)
            }
            guard let only = matches.first?.value else {
                throw ESP32WifiOtaManager.OtaError.noTarget(target)
            }
            guard matches.count == 1 else {
                throw ESP32WifiOtaManager.OtaError.ambiguousTarget(target, matches.keys.sorted())
            }
            return only
        }
        esp32Ota.liveConnection = { [weak self] key in
            self?.liveWifiEsp32Connection(forKey: key)
        }
        esp32Ota.holdSerialBoard = { [weak self] target in
            guard let serial = self?.serialModule?.serial else { return nil }
            return await serial.holdBoard(target, seconds: 30 * 60, reason: "WiFi OTA to \(target)")
        }
        esp32Ota.releaseSerialHold = { [weak self] port in
            await self?.serialModule?.serial.releaseHold(port: port)
        }
        esp32Ota.onTransferComplete = { [weak self] key in
            guard let self else { return }
            // Drop the roster row now — the board reboots into the new image
            // and re-registers fresh, so a stale pre-OTA buildHash must not
            // linger through the reboot gap.
            for (connId, reg) in self.cachedWifiEsp32 {
                guard let dev = reg.devices.first,
                      let board = dev["board"] as? String,
                      self.wifiEsp32Identity(board: board, ip: dev["ip"] as? String) == key else { continue }
                self.cachedWifiEsp32.removeValue(forKey: connId)
                self.wifiEsp32Conns.removeValue(forKey: connId)
            }
        }
    }

    /// Expire the Stream Deck cache when the plugin has gone silent for
    /// `streamDeckStaleTTL`. The plugin's connection-manager reconnect
    /// loop keeps sending `client_register` every connect, so a live
    /// plugin naturally keeps the timestamp fresh; a killed/uninstalled
    /// plugin stops refreshing and the row disappears on its own.
    private func evictStaleClientRegistrations() async {
        let cutoff = Date().addingTimeInterval(-Self.streamDeckStaleTTL)
        if let sd = cachedStreamDeck, !activeWSConnectionIds.contains(sd.connectionId), sd.updatedAt < cutoff {
            DaemonLogger.shared.debug("Daemon", "Evicted stale streamdeck client registration")
            cachedStreamDeck = nil
            broadcastStateUpdate()
        }
        let staleEink = cachedEinkDevices.filter { _, reg in
            !activeWSConnectionIds.contains(reg.connectionId) && reg.updatedAt < cutoff
        }
        if !staleEink.isEmpty {
            for key in staleEink.keys { cachedEinkDevices.removeValue(forKey: key) }
            DaemonLogger.shared.debug("Daemon", "Evicted \(staleEink.count) stale eink-device registration(s)")
            broadcastStateUpdate()
        }
        let staleAndroid = cachedAndroidDashboards.filter { _, reg in
            !activeWSConnectionIds.contains(reg.connectionId) && reg.updatedAt < cutoff
        }
        if !staleAndroid.isEmpty {
            for key in staleAndroid.keys { cachedAndroidDashboards.removeValue(forKey: key) }
            DaemonLogger.shared.debug("Daemon", "Evicted \(staleAndroid.count) stale android-dashboard registration(s)")
            broadcastStateUpdate()
        }
        let staleTui = cachedTuiDashboards.filter { _, reg in
            !activeWSConnectionIds.contains(reg.connectionId) && reg.updatedAt < cutoff
        }
        if !staleTui.isEmpty {
            for key in staleTui.keys { cachedTuiDashboards.removeValue(forKey: key) }
            DaemonLogger.shared.debug("Daemon", "Evicted \(staleTui.count) stale tui registration(s)")
            broadcastStateUpdate()
        }
        let staleWifiEsp32 = cachedWifiEsp32.filter { _, reg in
            !activeWSConnectionIds.contains(reg.connectionId) && reg.updatedAt < cutoff
        }
        if !staleWifiEsp32.isEmpty {
            for key in staleWifiEsp32.keys { cachedWifiEsp32.removeValue(forKey: key) }
            DaemonLogger.shared.debug("Daemon", "Evicted \(staleWifiEsp32.count) stale wifi-esp32 registration(s)")
            broadcastStateUpdate()
        }
    }

    /// How long one hook-observed session may stay quiet when no process is
    /// known to host it. Node applies the same windows
    /// (`SESSION_PRESENCE_POLICY`), so a handover does not change the roster.
    nonisolated static func hookIdleTTL(sessionId sid: String, entry: DaemonSessionEntry) -> TimeInterval {
        // First, for every agent: an approval prompt sends one hook and then
        // waits silently for someone who may be away.
        if (entry.state ?? "").hasPrefix("awaiting") { return DaemonParityRules.sessionAwaitingSeconds }
        // The desktop app keeps old threads open, so its process proves nothing.
        if entry.agentType == codexAppAgentType, entry.state != "processing" {
            return DaemonParityRules.codexSharedHostIdleSeconds
        }
        if isCodexSession(sessionId: sid, entry: entry)
            || sid.hasPrefix(openCodeSessionPrefix)
            || sid.hasPrefix(HermesObserverGate.sessionPrefix)
            || entry.agentType == "claude-code" { return DaemonParityRules.sessionSilentSeconds }
        return pushedSessionStaleTTL
    }

    /// A process that hosts many sessions says nothing about any one of them.
    nonisolated static func hostsOneSession(arguments: [String]) -> Bool {
        !arguments.isEmpty && !arguments.contains("app-server") && !arguments.contains("serve")
    }

    /// Sessions whose own process is still running. A terminal shows one
    /// session at a time, so of several on one process only the latest counts.
    nonisolated static func sessionsHeldByProcess(
        pids: [String: Int], lastHookAt: [String: Date], hostsSession: (Int, Date) -> Bool
    ) -> Set<String> {
        var latest: [Int: (id: String, at: Date)] = [:]
        for (sid, pid) in pids {
            guard let at = lastHookAt[sid] else { continue }
            if let other = latest[pid], (other.at, other.id) > (at, sid) { continue }
            latest[pid] = (sid, at)
        }
        return Set(latest.filter { hostsSession($0.key, $0.value.at) }.values.map(\.id))
    }

    private func sessionsHeldByProcess() -> Set<String> {
        Self.sessionsHeldByProcess(pids: observedHookProcessIDs, lastHookAt: lastHookAtByPushedSession) { pid, hookAt in
            // Started after the session's last hook: the number was reused.
            guard let process = ProcessEnumerator.localProcess(pid: pid),
                  process.identity.startedAt <= hookAt else { return false }
            return Self.hostsOneSession(arguments: ProcessEnumerator.processArguments(pid: process.identity.pid))
        }
    }

    /// Sessions outlive this daemon: without the list, a restart hides every
    /// quiet one until it speaks again.
    private func saveObservedSessions() {
        let rows = observedHookProcessIDs.compactMap { sid, pid in
            pushedSessionsById[sid].flatMap {
                ObservedSessionCarryover.Row(id: sid, agentType: $0.agentType, projectName: $0.projectName,
                                             startedAt: $0.startedAt, pid: pid)
            }
        }
        ObservedSessionCarryover.save(rows)
    }

    private func restoreObservedSessions() {
        for row in ObservedSessionCarryover.load() where pushedSessionsById[row.id] == nil {
            var entry = DaemonSessionEntry(id: row.id, port: 0, pid: 0, projectName: row.projectName,
                                           agentType: row.agentType, startedAt: row.startedAt)
            // What it was doing is not known; its next hook says.
            entry.state = "idle"
            entry.controlMode = "observed"
            pushedSessionsById[row.id] = entry
            lastHookAtByPushedSession[row.id] = Date()
            observedHookProcessIDs[row.id] = row.pid
            upsertIntoCachedSessions(entry)
        }
    }

    /// Epoch-ms of a transcript file's last write, or nil if it can't be
    /// stat'd (missing file, or a sandboxed build with no `~/.claude` access).
    private func transcriptMTimeMs(_ path: String) -> Double? {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              let date = attrs[.modificationDate] as? Date else { return nil }
        return date.timeIntervalSince1970 * 1000
    }

    /// Recover a display-only permission prompt the user dismissed with ESC.
    ///
    /// ESC fires NO lifecycle hook, so `updateSessionHookState` never clears the
    /// `awaiting_permission` entry — it would otherwise sit until the 6 h
    /// awaiting window, leaving the creature stuck in attention (reported
    /// bug). The transcript is the only observable trace: it stays frozen for
    /// the entire genuine wait (nothing is written between an assistant
    /// `tool_use` and its resolution), so a transcript write dated after the
    /// awaiting hook was recorded means the prompt is over — answered (a hook
    /// already cleared it) or ESC-dismissed. Flip those back to idle.
    ///
    /// Held device-approval gates (requestId set / `heldGateSessionIds`) and
    /// OpenCode `ocperm:` gates are excluded: their tool is blocked so the
    /// transcript cannot advance, and they resolve through their own reply path.
    /// The margin guards the compare against the sub-second jitter between the
    /// `tool_use` write and the Notification hook that follows it. Mirrors the
    /// Node `applyAwaitingOverlayToObserved` transcript-recency drop.
    private func recoverAbandonedAwaitingSessions() {
        let marginMs: Double = 1_000
        var toIdle: [String] = []
        for (sid, entry) in pushedSessionsById {
            guard entry.state == "awaiting_permission",
                  entry.requestId == nil,
                  !heldGateSessionIds.contains(sid),
                  let recordedAt = lastHookAtByPushedSession[sid],
                  let path = claudeTranscriptPathBySession[sid],
                  let mtimeMs = transcriptMTimeMs(path) else { continue }
            if mtimeMs > recordedAt.timeIntervalSince1970 * 1000 + marginMs {
                toIdle.append(sid)
            }
        }
        guard !toIdle.isEmpty else { return }
        for sid in toIdle {
            guard var entry = pushedSessionsById[sid] else { continue }
            entry.state = "idle"
            entry.question = nil
            pushedSessionsById[sid] = entry
            upsertIntoCachedSessions(entry)
            DaemonLogger.shared.info("Awaiting recovered (transcript advanced past ESC/answer) for \(sid)")
        }
        broadcastSessionsList()
    }

    private func evictStaleHookSessions() async {
        let now = Date()
        defer { pruneCodexObservationOwnership(now: now) }
        localSessionOrigins = localSessionOrigins.filter { pushedSessionsById[$0.key] != nil }
        let codexTerminalCutoff = now.addingTimeInterval(-Self.codexPostTerminalTTL)

        // Expire terminal tombstones so a thread id reused hours later isn't
        // permanently barred from mid-turn resurrection.
        let tombstoneCutoff = now.addingTimeInterval(-Self.codexTerminalTombstoneTTL)
        codexTerminalTombstoneBySession = codexTerminalTombstoneBySession.filter { $0.value >= tombstoneCutoff }

        let exitedObservedHooks = Set(observedHookProcessIDs.compactMap { sid, pid in
            ProcessEnumerator.processLiveness(pid: pid) == false ? sid : nil
        })
        var expired = Set(lastHookAtByPushedSession.compactMap { (sid, ts) -> String? in
            guard let entry = pushedSessionsById[sid] else { return sid }
            let ttl = Self.hookIdleTTL(sessionId: sid, entry: entry)
            return ts < now.addingTimeInterval(-ttl) ? sid : nil
        })
        expired.formUnion(exitedObservedHooks)
        // Faster eviction for Codex sessions whose terminal event (codex_stop /
        // codex_turn_complete / OTel turnEnd) is past the post-terminal TTL.
        // Without this, a burst of single-turn Codex Companion Tasks each
        // stays visible for the full 180 s no-hook TTL even though they
        // already finished, stacking up as multiple "acting" creatures on
        // the dashboard.
        for (sid, ts) in lastTerminalCodexEventBySession where ts < codexTerminalCutoff {
            // Interactive threads idle between turns after every stop — the
            // fast post-terminal reaper only exists for single-turn companion
            // bursts, so it must not touch them.
            if codexInteractiveSessionIds.contains(sid) { continue }
            expired.insert(sid)
        }
        expired.subtract(sessionsHeldByProcess().subtracting(exitedObservedHooks))
        guard !expired.isEmpty else { return }

        for sid in expired {
            ciWaits.forget(ObservedAgentRules.rawSessionId(sid))
            hermesGate.forget(sessionKey: sid)
            let expiredEntry = pushedSessionsById[sid]
            if exitedObservedHooks.contains(sid), expiredEntry?.agentType == "claude-code" {
                _ = claudeAttentionLifecycle.admit(event: "session_end", sessionId: sid)
            }
            let isPostTerminal = lastTerminalCodexEventBySession[sid]
                .map { $0 < codexTerminalCutoff } ?? false

            // Auto-emit fallbacks for any open (uncompleted) turn before
            // clearing its backing anchor state. `interrupted: true` — the
            // turn's own Stop never fired (session died / hooks went silent),
            // so the close must not read "Completed". The Claude path can
            // still recover the turn's final text from the cached transcript
            // path; Codex recovers via its rollout reader.
            let isCodex = expiredEntry.map { Self.isCodexSession(sessionId: sid, entry: $0) } ?? false
            if isCodex {
                if codexTurnAnchors.hasOpenTurn(sid: sid) {
                    appendCodexChatEnd(json: [:], sessionId: sid, interrupted: true)
                }
                // Codex has no SessionEnd hook, so leaving the roster IS a
                // Codex run's close (the Node daemon's `sweepVanishedCodexRuns`).
                // A run that outlives its session sat open until a restart;
                // a later prompt on a re-engaged TUI opens a fresh run lazily.
                apmeCollector?.handleHook(event: "session_end", data: ["session_id": sid, "agent_type": "codex-cli"])
            } else if sid.hasPrefix(HermesObserverGate.sessionPrefix) {
                if openCodeTurnAnchors.hasOpenTurn(sid: sid) {
                    appendOpenCodeChatEnd(json: [:], sessionId: sid, interrupted: true, agentType: "hermes")
                }
                apmeCollector?.handleHook(event: "session_end", data: ["session_id": sid, "agent_type": "hermes"])
            } else if sid.hasPrefix(Self.openCodeSessionPrefix) {
                if openCodeTurnAnchors.hasOpenTurn(sid: sid) {
                    appendOpenCodeChatEnd(json: [:], sessionId: sid, interrupted: true)
                }
            } else {
                if claudeTurnAnchors.hasOpenTurn(sid: sid) {
                    appendClaudeCodeChatEnd(json: [:], sessionId: sid, interrupted: true)
                }
            }

            pushedSessionsById.removeValue(forKey: sid)
            cachedSessions.removeAll { $0.id == sid }
            lastHookAtByPushedSession.removeValue(forKey: sid)
            openCodeWaits.removeValue(forKey: sid)
            localSessionOrigins.removeValue(forKey: sid)
            observedHookProcessIDs.removeValue(forKey: sid)
            // Preserve the terminal timestamp as a tombstone: it is the only
            // signal that distinguishes a finished companion thread's late
            // tool callbacks (must stay dead) from a live turn whose row was
            // reaped mid-thinking (may resurrect on codex_tool_start).
            if let terminalTs = lastTerminalCodexEventBySession[sid] {
                codexTerminalTombstoneBySession[sid] = terminalTs
            }
            lastTerminalCodexEventBySession.removeValue(forKey: sid)
            codexProcessingTouchedAtBySession.removeValue(forKey: sid)
            codexOtelTurnIdBySession.removeValue(forKey: sid)
            clearCodexTurnAnchor(sid: sid)
            codexLastPromptTopicBySession.removeValue(forKey: sid)
            codexCurrentToolBySession.removeValue(forKey: sid)
            clearClaudeTurnAnchor(sid: sid)
            claudeLastPromptTopicBySession.removeValue(forKey: sid)
            claudeTranscriptPathBySession.removeValue(forKey: sid)
            openCodeTurnAnchors.clear(sid: sid)
            openCodeLastPromptTopicBySession.removeValue(forKey: sid)
            openCodeLastResponseBySession.removeValue(forKey: sid)
            if currentHookSessionId == sid { currentHookSessionId = nil; if hubDriver == .hook { hubDriver = .none } }
            if userFocusedSessionId == sid { userFocusedSessionId = nil }
            if exitedObservedHooks.contains(sid) {
                DaemonLogger.shared.debug("Hook", "Evicted observed session \(sid) after confirmed process exit")
            } else if isPostTerminal {
                DaemonLogger.shared.debug("Hook", "Evicted finished codex session \(sid) (post-terminal \(Int(Self.codexPostTerminalTTL))s)")
            } else if let entry = expiredEntry {
                // Report the TTL the ladder actually applied. Restating a
                // constant here drifts from `hookIdleTTL` the moment a branch
                // is added: this line claimed "no hook in 180s" for opencode
                // and interactive codex rows that in fact got 30 min, and sent
                // an investigation chasing a window that no longer applied.
                let ttl = Self.hookIdleTTL(sessionId: sid, entry: entry)
                DaemonLogger.shared.debug(
                    "Hook",
                    "Evicted stale session \(sid) (\(entry.agentType ?? "unknown"), no hook in \(Int(ttl))s)"
                )
            } else {
                DaemonLogger.shared.debug("Hook", "Evicted stale session \(sid) (no session entry)")
            }
        }
        settleHubIfRosterEmpty()
        broadcastSessionsList()
        broadcastStateUpdate()
    }

    // MARK: - OpenCode observer integration

    private var openCodeOwnership = OpenCodeObservationOwnership()
    private var openCodeWaits: [String: OpenCodeWaitState] = [:]
    private var claudeAttentionLifecycle = ClaudeAttentionLifecycle()
    private var localSessionOrigins: [String: LocalSessionOrigin] = [:]

    func localOriginForSession(_ id: String) async -> IslandOrigin? {
        if id == "openclaw-gateway" {
            guard cachedGatewayConnected, let gw = gatewayAdapter else { return nil }
            let deckKey = await gw.deckConversationKey()
            guard gatewayAdapter === gw, cachedGatewayConnected else { return nil }
            let key = gatewayPendingApproval?["sessionKey"] as? String ?? deckKey
            return SessionWebLinkRules.openClawOrigin(gatewayURL: gw.gatewayUrl, sessionKey: key)
        }
        if let hermes = hermesGate.origin(rowId: id) {
            guard hermes.cli else { return SessionWebLinkRules.hermesDashboardOrigin }
            guard let pid = hermes.pid, let process = ProcessEnumerator.localProcess(pid: Int(pid)),
                  process.identity.startedAt <= hermes.observedAt else { return nil }
            return .host(LocalSessionOrigin(identity: process.identity, iTermSessionID: nil), nil)
        }
        guard let row = pushedSessionsById[id], let origin = localSessionOrigins[id],
              ProcessEnumerator.localProcess(pid: Int(origin.identity.pid))?.identity == origin.identity else { return nil }
        if row.agentType == Self.codexAppAgentType, id.hasPrefix("codex:") {
            let thread = String(id.dropFirst("codex:".count))
            if UUID(uuidString: thread) != nil { return .codex(thread) }
        }
        return .host(origin, nil)
    }

    private var observedHookProcessIDs: [String: Int] = [:]
    private var openCodeQuestionPollAt: [String: Date] = [:]

    private func noteOpenCodeQuestionPoll(rawSessionId: String) {
        openCodeQuestionPollAt = openCodeQuestionPollAt.filter { Date().timeIntervalSince($0.value) < ObservedAgentRules.openCodeQuestionPollFreshSeconds }
        guard openCodeQuestionPollAt[rawSessionId] != nil
            || openCodeQuestionPollAt.count < ObservedAgentRules.openCodePendingRequestLimit else { return }
        let sid = Self.openCodeSessionPrefix + rawSessionId
        let before = canAnswerOpenCodeQuestion(sessionId: sid)
        let stamp = Date()
        openCodeQuestionPollAt[rawSessionId] = stamp
        if !before && canAnswerOpenCodeQuestion(sessionId: sid) { broadcastSessionsList() }
        Task {
            try? await Task.sleep(for: .seconds(ObservedAgentRules.openCodeQuestionPollFreshSeconds))
            guard openCodeQuestionPollAt[rawSessionId] == stamp else { return }
            openCodeQuestionPollAt.removeValue(forKey: rawSessionId)
            if openCodeWaits[sid]?.first != nil { broadcastSessionsList() }
        }
    }

    nonisolated static func openCodePollKey(_ id: String) -> String {
        if id.hasPrefix(openCodeSessionPrefix) { return String(id.dropFirst(openCodeSessionPrefix.count)) }
        return ObservedAgentRules.rawSessionId(id)
    }

    private func canAnswerOpenCodeQuestion(sessionId: String) -> Bool {
        guard pushedSessionsById[sessionId]?.controllerInput != false,
              let pending = openCodeWaits[sessionId]?.first, pending.answerable, !pending.sending,
              (pending.kind == "permission" && pushedSessionsById[sessionId]?.requestId != nil)
                || (pending.kind == "question" && pending.prompt?.replyable == true)
        else { return false }
        return isOpenCodePolling(sessionId)
    }

    private func isOpenCodePolling(_ sessionId: String) -> Bool {
        let raw = Self.openCodePollKey(sessionId)
        guard let polledAt = openCodeQuestionPollAt[raw] else { return false }
        let age = Date().timeIntervalSince(polledAt)
        return age >= 0 && age < ObservedAgentRules.openCodeQuestionPollFreshSeconds
    }

    private func answerOpenCodeQuestion(sessionId: String, command: [String: Any]) {
        guard canAnswerOpenCodeQuestion(sessionId: sessionId),
              let wait = openCodeWaits[sessionId]?.first, let prompt = wait.prompt,
              let number = command["index"] as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              let index = command["index"] as? Int, let echo = command["question"] as? String,
              ObservedSteering.askEchoMatches(echo, prompt.question),
              let option = prompt.options.first(where: { $0.index == index }) else { return }
        let raw = String(sessionId.dropFirst(Self.openCodeSessionPrefix.count))
        openCodeWaits[sessionId]?.markSending(id: wait.id)
        pushedSessionsById[sessionId]?.questionDetail = ObservedAgentRules.openCodeQuestionSendingText
        if let entry = pushedSessionsById[sessionId] { upsertIntoCachedSessions(entry) }
        broadcastSessionsList()
        Task {
            let queued = await OpenCodeCommandQueue.shared.enqueue(sessionId: raw,
                command: .init(type: "question_reply", text: nil, questionId: wait.id, answers: [[option.label]]))
            if !queued, openCodeWaits[sessionId]?.first?.instance == wait.instance,
               openCodeWaits[sessionId]?.first?.sending == true {
                // Queue refusal is not an upstream answer. Restore the same prompt.
                var state = openCodeWaits[sessionId] ?? OpenCodeWaitState()
                _ = state.consume(event: "opencode_question_asked", id: wait.id, title: wait.title,
                    prompt: prompt, answerable: wait.answerable, replyFailed: true)
                openCodeWaits[sessionId] = state
                pushedSessionsById[sessionId]?.questionDetail = ObservedAgentRules.openCodeQuestionUnconfirmedText
                if let entry = pushedSessionsById[sessionId] { upsertIntoCachedSessions(entry) }
                broadcastSessionsList()
            }
        }
    }

    private func applyOpenCodeWait(sessionId: String, event: String, id: String?, title: String?, answerable: Bool, broadcast: Bool = true, prompt: OpenCodeDeviceQuestion? = nil, questionAnswerable: Bool = false, replyFailed: Bool = false) {
        guard var entry = pushedSessionsById[sessionId] else { return }
        let before = entry
        openCodeWaits = openCodeWaits.filter { pushedSessionsById[$0.key] != nil }
        var waits = openCodeWaits[sessionId] ?? OpenCodeWaitState()
        let resolved = waits.consume(event: event, id: id, title: title, prompt: prompt, answerable: answerable && (event.contains("permission") || questionAnswerable), replyFailed: replyFailed)
        openCodeWaits[sessionId] = waits
        if let wait = waits.first {
            entry.state = wait.kind == "permission" ? "awaiting_permission" : "awaiting_option"
            entry.question = wait.prompt?.question ?? wait.title
            entry.questionDetail = wait.sending ? ObservedAgentRules.openCodeQuestionSendingText
                : wait.replyError ? ObservedAgentRules.openCodeQuestionUnconfirmedText : nil
            entry.options = wait.prompt?.options.map { option in
                var fields = ["label": AnyCodable(option.label), "index": AnyCodable(option.index)]
                if let description = option.description { fields["description"] = AnyCodable(description) }
                return fields
            } ?? (wait.kind == "permission" ? ObservedAgentRules.openCodePermissionChoices.map {
                ["label": AnyCodable($0.label), "index": AnyCodable($0.index)]
            } : [])
            let raw = String(sessionId.dropFirst(Self.openCodeSessionPrefix.count))
            entry.requestId = wait.answerable && wait.kind == "permission" ? "ocperm:\(raw):\(wait.id)" : nil
        } else if resolved {
            if event.hasSuffix("_replied") || event.hasSuffix("_rejected") || event.hasSuffix("_unavailable") { entry.state = "processing" }
            entry.question = nil
            entry.options = []
            entry.questionDetail = nil
            entry.requestId = nil
        }
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
        if broadcast && (before.state != entry.state || before.question != entry.question || before.requestId != entry.requestId || prompt != nil || replyFailed) {
            broadcastSessionsList()
        }
    }

    private nonisolated static let openCodeSessionPrefix = "opencode:"
    private static let openCodeFallbackProjectName = "OpenCode"

    /// Merge one classified OpenCode SSE update into `pushedSessionsById`.
    /// Same integration contract as the Codex OTel path: upsert + cached
    /// sessions + eviction timestamp + broadcast-on-change. Display-only —
    /// options may be shown, but no native reply capability is asserted by SSE.
    private func handleOpenCodeObserverUpdate(_ update: OpenCodeSessionUpdate) {
        let sid = Self.openCodeSessionPrefix + update.sessionID
        guard openCodeOwnership.acceptSSE(sid, rowExists: pushedSessionsById[sid] != nil) else { return }
        let existing = pushedSessionsById[sid]

        // Project name: session title beats directory basename beats fallback.
        let resolvedProject = Self.nonEmptyString(update.title)
            ?? update.directory.flatMap { Self.nonEmptyString(ProjectNameResolver.resolve(cwd: $0)) }
        let projectName = resolvedProject
            ?? existing.flatMap { Self.nonEmptyString($0.projectName) }
            ?? Self.openCodeFallbackProjectName

        var entry = existing ?? DaemonSessionEntry(id: sid, port: Int(port), pid: 0,
            projectName: projectName, agentType: "opencode", tmuxSession: nil, tty: nil,
            parentTty: nil, startedAt: ISO8601DateFormatter().string(from: Date()))
        entry.projectName = projectName
        entry.state = entry.state ?? "idle"
        entry.modelName = update.modelName ?? entry.modelName
        entry.controlMode = "observed"

        switch update.kind {
        case .upsert, .metadata:
            break
        case .processing:
            entry.state = "processing"
            if let tool = update.currentTool { entry.currentTool = tool }
            entry.question = nil
        case .idle:
            entry.state = "idle"
            entry.currentTool = nil
            entry.question = nil
        case .awaitingPermission, .awaitingQuestion, .permissionReplied, .questionReplied:
            break
        }

        lastHookAtByPushedSession[sid] = Date()
        pushedSessionsById[sid] = entry
        upsertIntoCachedSessions(entry)
        let event: String
        switch update.kind {
        case .awaitingPermission: event = "opencode_permission_asked"
        case .awaitingQuestion: event = "opencode_question_asked"
        case .permissionReplied: event = "opencode_permission_replied"
        case .questionReplied: event = "opencode_question_replied"
        case .idle: event = "opencode_stop"
        default: event = "opencode_activity"
        }
        applyOpenCodeWait(sessionId: sid, event: event, id: update.waitID, title: update.question, answerable: false, broadcast: false, prompt: update.questionPrompt)
        if let final = pushedSessionsById[sid], existing == nil || existing?.state != final.state
            || existing?.question != final.question || existing?.currentTool != final.currentTool
            || existing?.projectName != final.projectName || existing?.modelName != final.modelName {
            broadcastSessionsList()
        }

    }

    /// SSE stream loss removes only its own rows, without fabricating idle.
    private func handleOpenCodeObserverDisconnect() {
        // Loss of observation is not a completed turn. Remove only rows owned
        // by this stream; hook-owned rows and their approval routes survive.
        let owned = openCodeOwnership.disconnect()
        for sid in owned {
            pushedSessionsById.removeValue(forKey: sid)
            lastHookAtByPushedSession.removeValue(forKey: sid)
            openCodeWaits.removeValue(forKey: sid)
            cachedSessions.removeAll { $0.id == sid }
        }
        let changed = !owned.isEmpty
        if changed { broadcastSessionsList() }
    }

    private func touchOpenCodeSessions() {
        openCodeOwnership.prune(live: Set(pushedSessionsById.keys))
        let now = Date()
        for sid in openCodeOwnership.sse { lastHookAtByPushedSession[sid] = now }
    }

    private func pruneCodexObservationOwnership(now: Date) {
        codexOtelSynthesizedSessionIds.formIntersection(pushedSessionsById.keys)
        let cutoff = now.addingTimeInterval(-Self.codexTerminalTombstoneTTL)
        let retained = Set(pushedSessionsById.keys)
            .union(lastTerminalCodexEventBySession.filter { $0.value >= cutoff }.keys)
            .union(codexTerminalTombstoneBySession.filter { $0.value >= cutoff }.keys)
        codexObservationOwnership.prune(before: cutoff, retaining: retained)
    }

    /// Translate a batch of Codex OTLP/HTTP spans into per-session state
    /// transitions. Shares `pushedSessionsById` and `lastHookAtByPushedSession`
    /// with the /hooks/* path so notify and OTel converge on a single
    /// session entry per Codex thread; either signal alone is sufficient
    /// to drive the dashboard, both together is idempotent.
    private func handleCodexTrace(_ body: Data) async {
        guard !codexOtelSubagentFilter.isClosed else { return }
        let parsed: Any
        do {
            parsed = try JSONSerialization.jsonObject(with: body)
        } catch {
            // Diagnostic: capture both ends of the body so we can tell
            // whether the JSON is truncated mid-stream vs Transfer-Encoding
            // chunked wrapping vs simply malformed.
            let pHex = body.prefix(80).map { String(format: "%02x", $0) }.joined()
            let sHex = body.suffix(80).map { String(format: "%02x", $0) }.joined()
            DaemonLogger.shared.debug(
                "CodexOTel",
                "JSONSerialization failed: \(error.localizedDescription); len=\(body.count) prefix=\(pHex) suffix=\(sHex)"
            )
            return
        }
        guard let json = parsed as? [String: Any] else {
            let prefix = body.prefix(80).map { String(format: "%02x", $0) }.joined()
            DaemonLogger.shared.debug(
                "CodexOTel",
                "Parsed but root is \(type(of: parsed)), not [String:Any]; len=\(body.count) prefix=\(prefix)"
            )
            return
        }
        let events = CodexTelemetryModule.parse(json)
        guard !events.isEmpty else {
            let topKeys = Array(json.keys).joined(separator: ",")
            let spanNames = CodexTelemetryModule.spanNameSummary(json)
            // Codex POSTs unrecognized OTel spans on a periodic timer — this is
            // expected and non-actionable, so throttle it. Left un-throttled it
            // floods swift-daemon.log (DaemonLogger.debug always writes to file)
            // at thousands of lines/min and competes for I/O during device churn.
            DaemonLogger.shared.throttledDebug(
                "CodexOTel", key: "codexotel-no-recognized-spans",
                "JSON parsed but no recognized spans; len=\(body.count) topKeys=\(topKeys) spanNames=\(spanNames)",
                minInterval: 60
            )
            return
        }

        // Hooks are the lifecycle authority. In particular, an exit-time
        // OTel batch must not clear a hook Stop's tombstone or promote a
        // finished one-turn CLI session to an interactive conversation.
        pruneCodexObservationOwnership(now: Date())
        let admittedEvents = codexObservationOwnership.admittingOtel(events)
        guard !admittedEvents.isEmpty else { return }

        var didTouchSessionsList = false
        func codexProjectName(from cwd: String?) -> String {
            if let cwd, let projectName = Self.nonEmptyString(ProjectNameResolver.resolve(cwd: cwd)) {
                return projectName
            }
            // OTel anonymous session (cwd unknown): leave projectName empty
            // rather than borrowing a sibling Claude/OpenClaw session's name.
            // Borrowing was the macOS dashboard regression where codex showed
            // a neighbouring agent's project label (e.g. AgentDeck claude →
            // codex tagged "AgentDeck" even when running elsewhere, or worse
            // the other way around). `ensureCodexSession`'s upgrade path
            // fills the entry when a later hook event arrives with cwd.
            return ""
        }

        func ensureCodexSession(_ sid: String, projectName: String) {
            // The caller rejects anonymous thread ids before reaching here.
            // Still remove an older placeholder when a real thread arrives.
            if pushedSessionsById[Self.codexAnonymousOtelSessionId] != nil {
                purgeCodexSessionState(Self.codexAnonymousOtelSessionId)
                didTouchSessionsList = true
            }
            let resolvedProjectName = Self.nonEmptyString(projectName) ?? ""
            let displayProjectName = resolvedProjectName.isEmpty
                ? Self.codexAppFallbackProjectName
                : resolvedProjectName
            if let existing = pushedSessionsById[sid] {
                let existingName = existing.projectName.trimmingCharacters(in: .whitespacesAndNewlines)
                if (existingName.isEmpty || existingName == Self.codexAppFallbackProjectName),
                   !resolvedProjectName.isEmpty {
                    var updated = DaemonSessionEntry(
                        id: existing.id,
                        port: existing.port,
                        pid: existing.pid,
                        projectName: resolvedProjectName,
                        agentType: Self.codexAppAgentType,
                        tmuxSession: existing.tmuxSession,
                        tty: existing.tty,
                        parentTty: existing.parentTty,
                        startedAt: existing.startedAt
                    )
                    updated.state = existing.state
                    updated.modelName = existing.modelName
                    updated.effortLevel = existing.effortLevel
                    updated.currentTool = existing.currentTool
                    updated.options = existing.options
                    updated.navigable = existing.navigable
                    pushedSessionsById[sid] = updated
                    upsertIntoCachedSessions(updated)
                    trackCodexProcessingState(sessionId: sid, entry: updated)
                    didTouchSessionsList = true
                    DaemonLogger.shared.debug("CodexOTel", "Updated \(sid) project=\(resolvedProjectName)")
                }
                return
            }
            var entry = DaemonSessionEntry(
                id: sid,
                port: Int(port),
                pid: 0,
                projectName: displayProjectName,
                agentType: Self.codexAppAgentType,
                tmuxSession: nil,
                tty: nil,
                parentTty: nil,
                startedAt: ISO8601DateFormatter().string(from: Date())
            )
            entry.state = "processing"
            pushedSessionsById[sid] = entry
            codexOtelSynthesizedSessionIds.insert(sid)
            upsertIntoCachedSessions(entry)
            trackCodexProcessingState(sessionId: sid, entry: entry)
            didTouchSessionsList = true
            DaemonLogger.shared.debug("CodexOTel", "Opened \(sid) project=\(displayProjectName)")
        }

        func sessionIdForCodexOtelThread(_ threadId: String) -> String? {
            if !Self.shouldUseCodexOtelThreadForSessionState(threadId: threadId) {
                return nil
            }
            let sid = "codex:\(threadId)"
            // Codex's own background threads (memory consolidation, ambient
            // suggestions) export spans like the user's work; their hooks are
            // dropped, so without this a cwd-less "Codex" row would open.
            if codexAmbientThreads.isAmbient(sid) { return nil }
            if codexOtelSubagentFilter.check(threadId) == true { return nil }
            return sid
        }

        for event in admittedEvents {
            switch event {
            case .turnStart(let threadId, let turnId, let cwd):
                guard let sid = sessionIdForCodexOtelThread(threadId) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored anonymous turnStart without durable thread id")
                    continue
                }
                // Record the turn OTel is now servicing so its eventual
                // `turnEnd` can be matched to it — and a stale prior-turn
                // `turnEnd` rejected — instead of closing whatever turn is
                // currently open (Stop-drift guard).
                codexOtelTurnIdBySession[sid] = turnId
                let projectName = codexProjectName(from: cwd)
                if pushedSessionsById[sid] == nil {
                    ensureCodexSession(sid, projectName: projectName)
                } else {
                    ensureCodexSession(sid, projectName: projectName)
                    updateSessionHookState(sessionId: sid, state: "processing")
                }
                if !projectName.isEmpty { stateMachine.projectName = projectName }
                _ = stateMachine.transition(trigger: "user_prompt_submit", source: .hook)
                lastHookAtByPushedSession[sid] = Date()
                codexRegisterNewTurnSignal(sessionId: sid)

            case .toolCall(let threadId, _, let tool, let cwd):
                guard let sid = sessionIdForCodexOtelThread(threadId) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored anonymous toolCall without durable thread id")
                    continue
                }
                guard lastTerminalCodexEventBySession[sid] == nil else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored late toolCall for finished session \(sid)")
                    continue
                }
                ensureCodexSession(sid, projectName: codexProjectName(from: cwd))
                let usefulTool = Self.usefulCodexToolName(tool)
                updateSessionHookState(sessionId: sid, state: "processing", currentTool: usefulTool)
                lastHookAtByPushedSession[sid] = Date()

            case .toolResult(let threadId, _):
                guard let sid = sessionIdForCodexOtelThread(threadId) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored anonymous toolResult without durable thread id")
                    continue
                }
                guard lastTerminalCodexEventBySession[sid] == nil else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored late toolResult for finished session \(sid)")
                    continue
                }
                updateSessionHookState(sessionId: sid, state: "processing", clearTool: true)
                lastHookAtByPushedSession[sid] = Date()

            case .turnEnd(let threadId, let turnId):
                guard let sid = sessionIdForCodexOtelThread(threadId) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored anonymous turnEnd without durable thread id")
                    continue
                }
                // Stop-drift guard. A `turnEnd` span can arrive several seconds
                // after its own hook stop, by which point a newer prompt has
                // already opened a fresh turn. Closing here would stamp that new
                // turn with an empty (heuristic) chat_end, mark the session
                // finished, and drop its real answer as a "late event". Close
                // only when this turnEnd matches the turn OTel is servicing;
                // when OTel never established the current turn's identity, defer
                // to the hook stop / eviction backstop while a hook-anchored
                // turn is still open.
                let servicedOtelTurn = codexOtelTurnIdBySession[sid]
                let hookTurnOpen = peekCodexOpenTurnAnchor(sid: sid) != nil
                guard Self.shouldCloseOnCodexOtelTurnEnd(
                    servicedOtelTurn: servicedOtelTurn,
                    endTurnId: turnId,
                    hookTurnOpen: hookTurnOpen
                ) else {
                    DaemonLogger.shared.debug(
                        "CodexOTel",
                        "Ignored superseded OTel turnEnd \(turnId) for \(sid) (serviced=\(servicedOtelTurn ?? "nil"), hookTurnOpen=\(hookTurnOpen))"
                    )
                    continue
                }
                updateSessionHookState(sessionId: sid, state: "idle", clearTool: true)
                _ = stateMachine.transition(trigger: "stop", source: .hook)
                stateMachine.toolCalls += 1
                appendCodexChatEnd(json: [:], sessionId: sid)
                codexOtelTurnIdBySession.removeValue(forKey: sid)
                lastHookAtByPushedSession[sid] = Date()
                lastTerminalCodexEventBySession[sid] = Date()

            case .activity(let threadId, _, let name, let cwd):
                guard let sid = sessionIdForCodexOtelThread(threadId) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored anonymous activity \(name) without durable thread id")
                    continue
                }
                guard lastTerminalCodexEventBySession[sid] == nil else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored late activity \(name) for finished session \(sid)")
                    continue
                }
                guard let existing = pushedSessionsById[sid] else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored activity \(name) without active turn for \(sid)")
                    continue
                }
                ensureCodexSession(sid, projectName: codexProjectName(from: cwd))
                guard Self.shouldUseCodexOtelActivityForState(existingState: existing.state) else {
                    DaemonLogger.shared.debug("CodexOTel", "Ignored activity \(name) for idle session \(sid)")
                    continue
                }
                codexProcessingTouchedAtBySession[sid] = Date()
                lastHookAtByPushedSession[sid] = Date()
            }
        }

        if didTouchSessionsList {
            // Newly-synthesized session needs a sessions-list broadcast;
            // updateSessionHookState already pushes the list when it touches
            // an existing entry, but the create/project-update path above
            // can bypass that.
            broadcastSessionsList()
        }
        broadcastStateUpdate()
    }

    /// The session key a hook is ingested under, after harness routing.
    /// Codex ids route through CodexHookIdentity so only durable thread ids
    /// become `codex:<id>` rows; OpenCode ids take the SSE observer's prefix so
    /// both signal paths land on one `opencode:<id>` row; everything else is
    /// the payload's bare `session_id`.
    nonisolated static func hookSessionId(event: String, json: [String: Any]) -> String? {
        if event.hasPrefix("codex_") {
            return CodexHookIdentity.sessionKey(from: json)
        }
        if event.hasPrefix("opencode_") {
            return (json["session_id"] as? String)
                .flatMap { $0.isEmpty ? nil : openCodeSessionPrefix + $0 }
        }
        return (json["session_id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            ?? CodexHookIdentity.threadIdSessionKey(from: json)
    }

    /// Test-only proxy for `shouldSynthesizeUnknownHookSession` so the codex
    /// branch can be exercised from XCTest without exposing the predicate's
    /// `isCodexEvent` parameter to non-codex code paths. Mirrors the codex
    /// dispatch in `handleHookEvent` (event prefix == "codex_"). The
    /// underlying predicate is pure (no actor state), so the helper is
    /// `nonisolated` and callable from the test runner's default context.
    /// Rows that hold the shared hub machine open: hook-observed sessions only.
    /// A managed bridge's pushed row (`session_push_register`) has its own
    /// machine and never drives this one, so counting it kept the hub IDLE
    /// after the last observed session ended. Node counts the same set
    /// (`HubStateDriverTracker`, hook sessions that drove the machine).
    private var hubLiveSessionIds: [String] { Self.hubLiveSessionIds(pushedSessionsById) }

    nonisolated static func hubLiveSessionIds(_ rows: [String: DaemonSessionEntry]) -> [String] {
        rows.compactMap { $0.value.controlMode == "observed" ? $0.key : nil }
    }

    /// The roster lost its last observed session WITHOUT a SessionEnd — the
    /// stale-hook reaper or a refresh prune removed it. A crashed session never
    /// sends one, and with #545's gate a clean SessionEnd from a sibling no
    /// longer drops the hub while that crashed row is still listed, so without
    /// this the hub sat IDLE over an empty roster until the next session.
    /// The Gateway keeps its own claim on the hub while it is connected.
    private func settleHubIfRosterEmpty() {
        guard Self.hubSettlesOnRosterLoss(
            state: stateMachine.state,
            gatewayDriving: hubDriver == .gateway,
            gatewayConnected: cachedGatewayConnected,
            liveSessionCount: hubLiveSessionIds.count
        ) else { return }
        _ = stateMachine.transition(trigger: "session_end", source: .hook)
    }

    nonisolated static func hubSettlesOnRosterLoss(
        state: AgentState, gatewayDriving: Bool, gatewayConnected: Bool, liveSessionCount: Int
    ) -> Bool {
        state != .disconnected && !gatewayDriving && !gatewayConnected && liveSessionCount == 0
    }

    /// The Gateway went away. It is one of the hub's drivers, not all of them:
    /// with hook sessions still listed, dropping to DISCONNECTED repeated #545
    /// on every Gateway link flap. Then only a turn the GATEWAY was driving is
    /// closed (back to idle); a hook session's turn is left alone.
    private func releaseHubForGatewayLoss(gatewayDrove: Bool) {
        guard let trigger = Self.hubTriggerOnGatewayLoss(
            liveSessionCount: hubLiveSessionIds.count, gatewayDrove: gatewayDrove
        ) else { return }
        _ = stateMachine.transition(trigger: trigger, source: .hook)
    }

    nonisolated static func hubTriggerOnGatewayLoss(liveSessionCount: Int, gatewayDrove: Bool) -> String? {
        if liveSessionCount == 0 { return "session_end" }
        return gatewayDrove ? "stop" : nil
    }

    /// Does this `session_end` take the daemon's ONE shared state machine to
    /// DISCONNECTED? Only when the session that ended was the last one.
    ///
    /// The table's `session_end` row is a wildcard drop written for a bridge
    /// that owns exactly one session; this daemon multiplexes every observed
    /// session into one machine. A short background `claude` (a menu-bar usage
    /// probe running `claude /usage` every few minutes, a `claude -p` script)
    /// ending used to take the hub to DISCONNECTED under every session still
    /// working (#545). A crashed session sends no SessionEnd, but its row is
    /// reaped by `evictStaleHookSessions`, so it cannot hold the hub open
    /// forever. Node mirror: `HubStateDriverTracker.hasOtherLiveHookSession`.
    nonisolated static func hubDisconnectsOnSessionEnd<S: Sequence>(
        endedSessionId: String?,
        liveSessionIds: S
    ) -> Bool where S.Element == String {
        !liveSessionIds.contains { $0 != endedSessionId }
    }

    /// The roster a `refreshSessions` pass may publish, and the pushed rows it
    /// may prune — reconciled against what hooks did WHILE the pass was
    /// suspended.
    ///
    /// The pass snapshots `pushedSessionsById`, then awaits the registry and
    /// the `/health` probes, and hooks keep landing on this actor meanwhile.
    /// It used to write the snapshot back and prune by the CURRENT keys, so a
    /// row a hook created during the wait — a running session resurrected by
    /// its first prompt after an app restart — was pruned as "stale" the
    /// moment it appeared and the deck showed NO SESSION (#545); a row that
    /// ended meanwhile came back for one pass; and a state a hook had just set
    /// was reverted on the wire to the snapshot's.
    ///
    /// - registry rows: the refreshed entry, always;
    /// - pushed rows this pass probed (another port): the probe's answer,
    ///   kept while it carries a state — unless the row ended meanwhile;
    /// - pushed rows it did not probe (hook rows on this daemon's own port):
    ///   the live entry, which is strictly newer than the snapshot;
    /// - anything else the pass observed (Kiro): kept while it has a state.
    /// Only a row the pass saw can be pruned.
    nonisolated static func reconcileRefreshedSessions(
        refreshed: [DaemonSessionEntry],
        registryIds: Set<String>,
        snapshotPushedIds: Set<String>,
        probedIds: Set<String>,
        livePushed: [String: DaemonSessionEntry]
    ) -> (sessions: [DaemonSessionEntry], prune: [String]) {
        var sessions: [DaemonSessionEntry] = []
        var seen = Set<String>()
        var prune: [String] = []
        for entry in refreshed where seen.insert(entry.id).inserted {
            if registryIds.contains(entry.id) {
                sessions.append(entry)
            } else if snapshotPushedIds.contains(entry.id) || livePushed[entry.id] != nil {
                guard let live = livePushed[entry.id] else { continue }  // ended meanwhile
                if probedIds.contains(entry.id) {
                    if entry.state != nil { sessions.append(entry) } else { prune.append(entry.id) }
                } else if live.state != nil {
                    sessions.append(live)
                } else {
                    prune.append(entry.id)
                }
            } else if entry.state != nil {
                sessions.append(entry)
            }
        }
        // Created while the pass was suspended: newer than anything it saw.
        for (id, live) in livePushed
        where !seen.contains(id) && !registryIds.contains(id) && live.state != nil {
            sessions.append(live)
        }
        return (sessions, prune)
    }

    nonisolated static func shouldSynthesizeUnknownHookSessionForTest(event: String) -> Bool {
        shouldSynthesizeUnknownHookSession(event: event, isCodexEvent: event.hasPrefix("codex_"))
    }

    nonisolated static func shouldIgnorePostTerminalCodexProgressForTest(event: String) -> Bool {
        shouldIgnorePostTerminalCodexProgressEvent(event)
    }

    nonisolated static func shouldUseCodexOtelActivityForState(existingState: String?) -> Bool {
        existingState == "processing"
    }

    nonisolated static func shouldUseCodexOtelThreadForSessionState(threadId: String) -> Bool {
        threadId != "otel-active"
    }

    /// Decide which unknown hook events are allowed to create a session row.
    /// The caller still requires a durable session id; completion-only events
    /// and low-quality Codex ids are ignored before they reach this path.
    nonisolated private static func shouldSynthesizeUnknownHookSession(event: String, isCodexEvent: Bool) -> Bool {
        if isCodexEvent {
            // Allow resurrection on `codex_session_start` AND
            // `codex_user_prompt_submit` so an interactive Codex session that
            // got reaped by `codexPostTerminalTTL` (60 s after the previous
            // turn finished) reappears the moment the user submits a
            // follow-up prompt — without this the dashboard would show the
            // creature vanish during a "long thinking" pause and never come
            // back even though the codex process is alive.
            //
            // Tool progress and `codex_permission_request` stay excluded from THIS
            // predicate because they are mid-turn — but the hook call site
            // layers a tombstone-gated bypass on top: when the thread has no
            // recorded terminal event, a tool event is a live turn whose row
            // was reaped mid-thinking and MAY resurrect. Leftover callbacks
            // from finished companion tasks always trail a terminal
            // tombstone and stay dead. The single-Codex creature visibility
            // is preserved by Layer 1 fold (`TerrariumState` groups by
            // projectName), which collapses ephemeral companion tasks even
            // if mid-event resurrection does fire.
            return event == "codex_session_start" || event == "codex_user_prompt_submit"
        }
        if event.hasPrefix("opencode_") {
            // The observer plugin announces opencode_session_start once per
            // plugin process lifetime — after a daemon restart mid-session
            // the next signal is a prompt/tool/stop hook, so all of them may
            // recreate the row. Unlike Codex there is no companion-task noise
            // to guard against: every opencode_* hook comes from a live user
            // TUI. session_start creates its entry in its own switch case;
            // session_end must stay dead.
            return event != "opencode_session_end" && event != "opencode_session_start"
        }
        return event != "session_end" && event != "session_start"
    }

    nonisolated private static func shouldIgnorePostTerminalCodexProgressEvent(_ event: String) -> Bool {
        event == "codex_tool_start" || event == "codex_tool_end" || event == "codex_permission_request"
    }

    /// Stop-drift guard predicate for an OTel `turnEnd` span: should it close
    /// the session's current turn, or be ignored as a stale/superseded signal?
    /// Pure so XCTest can exercise it without the daemon.
    /// - Parameters:
    ///   - servicedOtelTurn: the turnId OTel last established for this session,
    ///     or nil when OTel never identified the current turn (e.g. a hook
    ///     opened it and its OTel `turnStart` was anonymous).
    ///   - endTurnId: the turnId carried by the arriving `turnEnd` span.
    ///   - hookTurnOpen: whether a hook-anchored open turn exists for the
    ///     session (its own hook stop / eviction backstop will close it).
    /// - Returns: true to close now; false to ignore this turnEnd.
    nonisolated static func shouldCloseOnCodexOtelTurnEnd(
        servicedOtelTurn: String?,
        endTurnId: String,
        hookTurnOpen: Bool
    ) -> Bool {
        // OTel established a turn identity: close only its own matching turnEnd;
        // a different turnId is a prior turn's late span drifting forward.
        if let servicedOtelTurn { return servicedOtelTurn == endTurnId }
        // OTel never identified the current turn. A hook owns it → defer to the
        // hook stop / eviction so an unrelated turnEnd can't drift-close it.
        // No hook-anchored turn → preserve the OTel-only backstop and close.
        return !hookTurnOpen
    }

    /// Does a Notification `message` look like an ACTUAL permission prompt rather
    /// than an idle-timeout reminder? Claude's Notification hook fires for both
    /// "Claude needs your permission to use Bash" (a real decision) and "Claude
    /// is waiting for your input" (a 60s idle ping); only the former is an
    /// awaiting state. Matches genuine permission phrasing ONLY — the earlier
    /// broad alternatives (`waiting for your`, `wants to`, `confirm`, `to proceed`)
    /// caught the idle ping and were the root cause of false "Attention" popups.
    /// Commands a board may originate over USB serial (Node parity with the
    /// `setSerialCommandSink` passlist). Everything else on that wire is
    /// device telemetry, not a command.
    /// How long a board gets to answer `auth_provision` before the daemon
    /// assumes its firmware predates the message and falls back to the legacy
    /// WiFi provision path. Node parity: `LEGACY_REARM_GRACE_MS`.
    nonisolated static let legacyRearmGraceMilliseconds = 3_000

    nonisolated static let serialForwardableCommands: Set<String> = [
        "select_option", "session_command", "permission_decision",
        "peripheral_event", "focus_session", "review_run",
    ]

    /// Mirrors the Node `looksLikePermissionMessage` regex.
    nonisolated static func looksLikePermissionMessage(_ message: String) -> Bool {
        guard !message.isEmpty else { return false }
        let pattern = ClaudePermissionRules.permissionNotificationPattern
        return message.trimmingCharacters(in: .whitespacesAndNewlines).range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Is a Notification hook an actual permission prompt (awaiting decision)?
    /// Current Claude Code carries an authoritative `notification_type`
    /// (`permission_prompt` | `idle_prompt` | `auth_success` | `elicitation_*`);
    /// only `permission_prompt` is an awaiting state — idle pings, auth toasts,
    /// and elicitation must never flip a session to attention. Falls back to the
    /// brittle free-text `message` regex only when the field is absent (older
    /// Claude). Mirrors the Node `isPermissionNotification`.
    nonisolated static func isPermissionNotification(notificationType: String?, message: String) -> Bool {
        if let t = notificationType, !t.isEmpty {
            return t == "permission_prompt"
        }
        return looksLikePermissionMessage(message)
    }

    /// Device-native question for a Codex `PermissionRequest` — "Approve Bash:
    /// <command>" when the payload names a command, the tool name otherwise.
    /// Mirrors the Node `buildCodexPermissionQuestion`. `tool_input` is a free
    /// JSON value (string or argv array `command`, `url`/`host`, `path`);
    /// never quote the whole input — a patch would land on a 120-char line.
    nonisolated static func codexPermissionQuestion(_ json: [String: Any]) -> String {
        let rawTool = (json["tool_name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let tool = rawTool.isEmpty ? "tool" : rawTool
        var preview = ""
        if let input = json["tool_input"] as? [String: Any] {
            let command = input["command"] ?? input["cmd"]
            if let s = command as? String {
                preview = s
            } else if let parts = command as? [Any] {
                preview = parts.compactMap { $0 as? String }.joined(separator: " ")
            } else if let url = input["url"] as? String {
                preview = url
            } else if let host = input["host"] as? String {
                preview = host
            } else if let path = input["path"] as? String {
                preview = path
            }
        } else if let s = json["tool_input"] as? String {
            preview = s
        }
        preview = preview.split(whereSeparator: { $0.isWhitespace || $0.isNewline })
            .joined(separator: " ")
        let question = preview.isEmpty ? "Approve \(tool)?" : "Approve \(tool): \(preview)"
        return String(question.prefix(120))
    }

    /// Should the daemon HOLD a gated PreToolUse for device approval, given the
    /// session's `permission_mode`? SSOT in the generated
    /// `ClaudePermissionRules` (shared/src/claude-permission-rules.ts); kept
    /// here as the historical call-site name.
    nonisolated static func shouldGate(permissionMode: String?, tool: String) -> Bool {
        ClaudePermissionRules.shouldGatePreToolUse(permissionMode: permissionMode, tool: tool)
    }

    private func shouldIgnorePostTerminalCodexProgress(sessionId: String?, event: String) -> Bool {
        guard let sessionId,
              Self.shouldIgnorePostTerminalCodexProgressEvent(event),
              lastTerminalCodexEventBySession[sessionId] != nil else {
            return false
        }
        return true
    }

    private nonisolated static func isCodexSession(sessionId: String, entry: DaemonSessionEntry) -> Bool {
        sessionId.hasPrefix("codex:") || entry.agentType == codexCliAgentType || entry.agentType == codexAppAgentType
    }

    private static func usefulCodexToolName(_ raw: String?) -> String? {
        guard let trimmed = nonEmptyString(raw) else { return nil }
        let lowered = trimmed.lowercased()
        guard lowered != "tool" && lowered != "unknown" else { return nil }
        return trimmed
    }

    /// Parse EVERY valid AskUserQuestion group from a Claude PreToolUse
    /// payload. Claude allows up to four grouped questions while SessionInfo
    /// carries one question/options set, so the groups are kept intact here and
    /// presented one at a time rather than flattened into cross-question wire
    /// indices (which would let a press aimed at group 1 select an option of
    /// group 2). The tool_use_id is mandatory: without it the overlay could not
    /// distinguish its own completion from unrelated parallel tool hooks.
    nonisolated static func askUserQuestionGroups(
        from json: [String: Any]
    ) -> (toolUseId: String, groups: [PendingAsk.Group])? {
        guard json["tool_name"] as? String == "AskUserQuestion",
              let toolUseId = json["tool_use_id"] as? String, !toolUseId.isEmpty,
              let toolInput = json["tool_input"] as? [String: Any],
              let questions = toolInput["questions"] as? [[String: Any]] else {
            return nil
        }
        var groups: [PendingAsk.Group] = []
        for rawQuestion in questions {
            guard let rawText = rawQuestion["question"] as? String else { continue }
            let question = rawText
                .components(separatedBy: .whitespacesAndNewlines)
                .filter { !$0.isEmpty }
                .joined(separator: " ")
            guard !question.isEmpty,
                  let rawOptions = rawQuestion["options"] as? [[String: Any]] else {
                continue
            }
            let labels = rawOptions.compactMap { raw -> String? in
                guard let rawLabel = raw["label"] as? String else { return nil }
                let label = rawLabel
                    .components(separatedBy: .whitespacesAndNewlines)
                    .filter { !$0.isEmpty }
                    .joined(separator: " ")
                return label.isEmpty ? nil : String(label.prefix(120))
            }
            guard !labels.isEmpty else { continue }
            let options = labels.enumerated().map { index, label in
                [
                    "index": AnyCodable(index),
                    "label": AnyCodable(label),
                ]
            }
            groups.append(PendingAsk.Group(
                question: String(question.prefix(120)),
                options: options,
                promptType: rawQuestion["multiSelect"] as? Bool == true ? "multi_select" : nil
            ))
        }
        return groups.isEmpty ? nil : (toolUseId, groups)
    }

    /// Copy the ACTIVE question group into the session's wire projection so
    /// every surface renders the one question the user should answer right now.
    private func projectPendingAsk(sessionId: String) {
        guard let ask = pendingAskBySession[sessionId],
              let group = ask.activeGroup,
              var entry = pushedSessionsById[sessionId] else { return }
        entry.state = "awaiting_option"
        entry.currentTool = nil
        entry.question = group.question
        entry.options = group.options
        entry.promptType = group.promptType
        // Never surfaced as requestId: that field makes devices render a binary
        // Allow/Deny, which would collapse a multiple-choice question.
        entry.requestId = nil
        let multiGroup = ask.groups.count > 1
        entry.askGroupIndex = multiGroup ? ask.activeIndex : nil
        entry.askGroupCount = multiGroup ? ask.groups.count : nil
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
    }

    /// Record the answer to the active group and present the next one. Returns
    /// true when a further question is now showing (caller re-broadcasts),
    /// false when that was the last one (caller resolves the ask-gate).
    private func advancePendingAsk(sessionId: String, label: String) -> Bool {
        // Already past the last group: record nothing. A repeat press would
        // otherwise append another answer every time, growing the list without
        // bound and reporting phantom answers back to the agent.
        guard var ask = pendingAskBySession[sessionId], let group = ask.activeGroup else { return false }
        ask.answers.append((question: group.question, label: label))
        ask.activeIndex += 1
        ask.promptInstanceId = UUID().uuidString
        pendingAskBySession[sessionId] = ask
        guard ask.activeGroup != nil else { return false }
        projectPendingAsk(sessionId: sessionId)
        return true
    }

    /// The first question group, as the wire projection devices render.
    nonisolated static func askUserQuestionPresentation(
        from json: [String: Any]
    ) -> (
        toolUseId: String,
        question: String,
        options: [[String: AnyCodable]],
        promptType: String?
    )? {
        guard let parsed = askUserQuestionGroups(from: json), let first = parsed.groups.first else {
            return nil
        }
        return (parsed.toolUseId, first.question, first.options, first.promptType)
    }

    /// Apply a per-session state/tool update coming from a hook event and
    /// broadcast the refreshed sessions list. No-op when the sessionId is
    /// nil or refers to a session we never registered via `session_start`.
    /// `query_session_settings` / `set_session_setting` (#463). Only an agent
    /// with a supported write path offers settings — today the OpenClaw Gateway
    /// (`sessions.patch`). Every other session answers an empty list: its model
    /// and effort are readouts. Replies remain bound to the requesting socket.
    private func handleSessionSettingsCommand(_ cmd: [String: Any], from conn: WebSocketConnection) {
        guard let command = OpenClawSessionSettings.command(cmd) else { return }
        if let error = command.error {
            sendSessionSettings(command: command, settings: [], targetSessionKey: command.targetSessionKey, error: error, to: conn)
            return
        }
        guard command.sessionId == "openclaw-gateway", let gw = gatewayAdapter else {
            sendSessionSettings(command: command, settings: [], targetSessionKey: command.targetSessionKey,
                error: command.isSet ? "Setting switches are unavailable for this session" : nil, to: conn)
            return
        }
        Task { @DaemonActor [weak self] in
            var error: String?
            if command.isSet {
                error = await gw.setSessionSetting(targetSessionKey: command.targetSessionKey!,
                    key: command.key!, value: command.value)
            }
            let read = await gw.querySessionSettings(targetSessionKey: command.isSet ? command.targetSessionKey : nil)
            self?.sendSessionSettings(command: command, settings: read.settings,
                targetSessionKey: read.targetSessionKey, error: error ?? read.error, to: conn)
        }
    }

    private func sendSessionSettings(command: OpenClawSessionSettings.Command,
        settings: [[String: Any]], targetSessionKey: String?, error: String?, to conn: WebSocketConnection) {
        var event: [String: Any] = ["type": "session_settings", "requestId": command.requestId,
            "sessionId": command.sessionId, "settings": settings]
        if let targetSessionKey { event["targetSessionKey"] = targetSessionKey }
        if let error { event["error"] = error }
        if activeWSConnectionIds.contains(conn.id), let data = event.jsonData { conn.send(data) }
    }

    /// Model / effort / permission mode in the agent's own words (#463), from
    /// the hook payload and — for Codex, whose hooks carry only the model — the
    /// rollout's latest `turn_context`, read at turn boundaries inside the
    /// `~/.codex` bookmark scope. Observed rows only: a managed bridge pushes
    /// its own values.
    private func noteObservedAgentSettings(event: String, json: [String: Any], sessionId: String, isCodex: Bool) {
        guard var entry = pushedSessionsById[sessionId], entry.controlMode == "observed" else { return }
        var reading = isCodex
            ? ObservedAgentSettings.codex(fromHook: json)
            : ObservedAgentSettings.claude(fromHook: json)
        if isCodex, event == "codex_stop" || event == "codex_user_prompt_submit" || event == "codex_session_start",
           let context = codexRolloutTurnContext(sessionId: sessionId) {
            // The hook's model is the live slug; the rollout supplies the rest.
            reading = ObservedAgentSettings.merge(reading, into: ObservedAgentSettings.codex(turnContext: context))
        }
        guard !reading.isEmpty else { return }
        let current = ObservedAgentSettings.Reading(
            model: entry.modelName, effortLevel: entry.effortLevel, permissionMode: entry.permissionMode)
        let next = ObservedAgentSettings.merge(reading, into: current)
        guard next != current else { return }
        entry.modelName = next.model
        entry.effortLevel = next.effortLevel
        entry.permissionMode = next.permissionMode
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
        scheduleSessionsListBroadcast()
    }

    private func codexApprovalReviewer(json: [String: Any]) async -> String? {
        if let reviewer = json["approvals_reviewer"] as? String { return reviewer }
        let sid = Self.codexBareId(Self.hookSessionId(event: "codex_permission_request", json: json) ?? "")
        let transcriptPath = json["transcript_path"] as? String
        let turnId = json["turn_id"] as? String
        return await CodexApprovalReadWorker.read { deadline in
            let read: @Sendable (URL?) -> String? = { dir in
                let file = transcriptPath.flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
                    ?? CodexRolloutResponseReader.locateRollout(sessionId: sid,
                        sessionsRoot: dir?.appendingPathComponent("sessions", isDirectory: true))
                guard let file else { return nil }
                return CodexApprovalFileReader.reviewer(file: file, turnId: turnId, deadline: deadline)
            }
            // The security scope belongs to the actual I/O worker, including
            // when its bounded waiter has already abandoned a slow read.
            if let scoped = AppPreferences.shared.withCodexDirectoryAccess({ dir in
                CodexApprovalHoldRules.ReviewerRecord(reviewer: read(dir))
            }) { return scoped.reviewer }
            return read(nil)
        }
    }

    private func codexRolloutTurnContext(sessionId: String) -> [String: Any]? {
        let bare = Self.codexBareId(sessionId)
        return AppPreferences.shared.withCodexDirectoryAccess { dir -> [String: Any]? in
            CodexRolloutResponseReader.latestTurnContext(
                sessionId: bare,
                sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))
        } ?? CodexRolloutResponseReader.latestTurnContext(sessionId: bare)
    }

    private func updateSessionHookState(
        sessionId: String?,
        state newState: String,
        currentTool: String? = nil,
        clearTool: Bool = false
    ) {
        guard let sessionId, var entry = pushedSessionsById[sessionId] else { return }
        // A held PreToolUse gate owns this session's state/question until it
        // resolves (≤ hold timeout) — parallel tool hooks must not strip the
        // Allow/Deny overlay out from under the open device request.
        if heldGateSessionIds.contains(sessionId) { return }
        if newState == "processing", openCodeWaits[sessionId]?.first != nil { return }
        let oldState = entry.state
        let oldTool = entry.currentTool
        let oldQuestion = entry.question
        entry.state = newState
        // Any non-awaiting transition means a pending prompt was answered —
        // drop every prompt field so stale options cannot survive processing.
        if !newState.hasPrefix("awaiting") {
            entry.question = nil
            entry.options = nil
            entry.promptType = nil
            entry.askGroupIndex = nil
            entry.askGroupCount = nil
        }
        if clearTool {
            entry.currentTool = nil
        } else if let currentTool {
            entry.currentTool = currentTool
        }
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
        trackCodexProcessingState(sessionId: sessionId, entry: entry)
        // State / question transitions are rare and UX-critical
        // (awaiting_permission must reach devices instantly) → immediate.
        // currentTool flips happen 2× per tool call (set on tool_start,
        // clear on tool_end) — a 20-tool turn would emit ~40 full
        // sessions_list rebuilds — so tool-only changes ride the debounce.
        if oldState != entry.state || oldQuestion != entry.question {
            broadcastSessionsList()
        } else if oldTool != entry.currentTool {
            scheduleSessionsListBroadcast()
        }
    }

    // MARK: - Observed-session steering (ObservedSteering.swift mirror wiring)

    /// PreToolUse steering for hook-observed Claude sessions: soft-STOP deny,
    /// or a held device-approval gate. Anything else → empty pass-through.
    private func steerPreToolUse(body: Data) async -> HTTPServer.HTTPResponse {
        guard let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
              json["agent_id"] as? String == nil,
              let sid = json["session_id"] as? String, !sid.isEmpty,
              let entry = pushedSessionsById[sid],
              entry.controlMode == "observed", entry.agentType == "claude-code" else {
            return .text("")
        }
        // 1. Soft STOP — one-shot: deny this tool call with a halt instruction.
        if await ObservedSteering.shared.consumeStop(sessionId: sid) {
            updateObservedBadges(sessionId: sid, stopRequested: false)
            DaemonLogger.shared.info("Steering: soft STOP denied \(json["tool_name"] as? String ?? "?") for \(sid)")
            return .json([
                "hookSpecificOutput": [
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": ObservedSteering.stopDenyReason,
                ],
            ])
        }
        // 2. AskUserQuestion ask-gate. The structured prompt was written by the
        //    inline hook pass that runs just before this steering pass, so
        //    devices are already showing the real choices. Hold the call so a
        //    device press can answer it — the only remote-answer channel this
        //    daemon has, since it cannot type into the user's terminal
        //    (no subprocess in the sandbox). A timeout releases with an empty
        //    body, so an unanswered question simply appears in the terminal as
        //    usual: nothing ever auto-proceeds on the user's behalf.
        if json["tool_name"] as? String == "AskUserQuestion", pendingAskBySession[sid] != nil {
            return await holdAskGate(sessionId: sid)
        }
        // 3. Device-approval gate (precision-guarded).
        let tool = json["tool_name"] as? String ?? ""
        let toolInput = json["tool_input"] as? [String: Any]
        let commandText = toolInput?["command"] as? String
        guard let requestId = await ObservedSteering.shared.beginGate(
            sessionId: sid,
            tool: tool,
            commandText: commandText,
            permissionMode: json["permission_mode"] as? String,
            cwd: json["cwd"] as? String,
            clientCount: activeWSConnectionIds.count,
            toolUseId: json["tool_use_id"] as? String
        ) else {
            return .text("")
        }
        guard !startupStopped else {
            _ = await ObservedSteering.shared.endGate(requestId: requestId)
            return .text("")
        }
        // A hook process Claude abandons (interrupt, its own timeout) closes
        // its socket; release the hold then instead of at the 25 s timer, so
        // the device stops offering a decision nobody is waiting for.
        Self.releaseHoldOnPeerClose(requestId: requestId)
        // Device-native question ("Allow Bash: git push…?") — never a mirror
        // of the TUI prompt's option labels.
        let question = Self.claudeGateQuestion(tool: tool, toolInput: toolInput)
        if var e = pushedSessionsById[sid] {
            e.state = "awaiting_permission"
            e.question = question
            e.requestId = requestId
            pushedSessionsById[sid] = e
            upsertIntoCachedSessions(e)
        }
        heldGateSessionIds.insert(sid)
        broadcastSessionsList()
        DaemonLogger.shared.info("Steering: gate held for \(tool) (\(sid)) req=\(requestId)")

        let decision = await ObservedSteering.shared.awaitGate(requestId: requestId)

        heldGateSessionIds.remove(sid)
        if var e = pushedSessionsById[sid] {
            e.requestId = nil
            if e.state == "awaiting_permission" {
                e.state = "processing"
                e.question = nil
            }
            pushedSessionsById[sid] = e
            upsertIntoCachedSessions(e)
        }
        broadcastSessionsList()
        switch decision {
        case "allow":
            return .json(["hookSpecificOutput": [
                "hookEventName": "PreToolUse", "permissionDecision": "allow",
                "permissionDecisionReason": "Approved from the user's AgentDeck controller.",
            ]])
        case "deny":
            return .json(["hookSpecificOutput": [
                "hookEventName": "PreToolUse", "permissionDecision": "deny",
                "permissionDecisionReason": "Denied from the user's AgentDeck controller.",
            ]])
        default:
            // Timeout/pass: empty body → Claude's own permission flow runs
            // untouched (its prompt then surfaces via the Notification overlay).
            return .text("")
        }
    }

    /// The OpenCode row after its permission answer reached the plugin queue:
    /// the prompt is cleared only while the row still shows that same request,
    /// since the queue hop is asynchronous and a newer prompt may have replaced
    /// it. nil = leave the row as it is.
    nonisolated static func openCodeRowAfterQueuedPermission(
        _ entry: DaemonSessionEntry?, requestId: String
    ) -> DaemonSessionEntry? {
        guard var entry, entry.requestId == requestId else { return nil }
        entry.requestId = nil
        if entry.state == "awaiting_permission" {
            entry.state = "processing"
            entry.question = nil
        }
        return entry
    }

    /// Release a held hook gate as undecided (`pass`) when the hook's HTTP
    /// socket closes before the daemon answered — mirror of the Node daemon's
    /// `releaseHoldOnHookClose`. The hook runner gave up on the call, so no
    /// answer can reach it any more; the 25 s timer stays the backstop. Called
    /// outside `HTTPServer.handle` (no task-local signal), the timer alone
    /// applies.
    nonisolated static func releaseHoldOnPeerClose(
        requestId: String, steering: ObservedSteering = .shared
    ) {
        HTTPRequestContext.peerClose?.onClose {
            Task { await steering.releaseUndecided(requestId: requestId) }
        }
    }

    /// Device-native question for a Claude tool call ("Allow Bash: git push"),
    /// shared by the held PreToolUse gate and the PermissionRequest display.
    nonisolated static func claudeGateQuestion(tool: String, toolInput: [String: Any]?) -> String {
        let preview = (toolInput?["command"] as? String)
            ?? (toolInput?["file_path"] as? String)
            ?? (toolInput?["url"] as? String)
            ?? ""
        return String((preview.isEmpty ? "Allow \(tool)?" : "Allow \(tool): \(preview)").prefix(120))
    }

    /// Claude permission-stage signals; only the waiting Notification proves a dialog.
    enum ClaudePermissionPromptSignal: Equatable {
        /// Observation only; automatic decisions and headless denials fire it too.
        case permissionRequest
        /// `Notification` with `notification_type: permission_prompt` — about
        /// six seconds later, free text only. Confirms the human wait.
        case notification
    }

    /// Only a waiting Notification may publish permission Attention. Preserve
    /// any question choices or held response already owned by the session.
    nonisolated static func claudePermissionPromptQuestion(
        signal: ClaudePermissionPromptSignal,
        question: String,
        state: String?,
        currentQuestion: String?,
        askPending: Bool,
        gateHeld: Bool
    ) -> String? {
        // PermissionRequest races automatic hook/host decisions and also runs
        // when a headless call will be denied without a dialog.
        if signal == .permissionRequest { return nil }
        if askPending || gateHeld || state == "awaiting_option" { return nil }
        let q = String(question.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        guard state == "awaiting_permission" else { return q }
        switch signal {
        case .permissionRequest:
            return currentQuestion == q ? nil : q
        case .notification:
            return (currentQuestion ?? "").isEmpty ? q : nil
        }
    }

    /// Apply a Claude permission-prompt signal to the session's row.
    private func showClaudePermissionPrompt(
        sessionId: String, signal: ClaudePermissionPromptSignal, question: String
    ) {
        guard var entry = pushedSessionsById[sessionId],
              let q = Self.claudePermissionPromptQuestion(
                  signal: signal, question: question,
                  state: entry.state, currentQuestion: entry.question,
                  askPending: pendingAskBySession[sessionId] != nil,
                  gateHeld: heldGateSessionIds.contains(sessionId)) else { return }
        entry.state = "awaiting_permission"
        entry.question = q
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
        broadcastSessionsList()
    }

    /// Hold an AskUserQuestion open until a device answers every question group
    /// or the hold expires.
    ///
    /// Claude's hook contract has no field for supplying a chosen option, so an
    /// answered question resolves as `deny` whose reason states what the user
    /// picked — the same reason-as-message channel soft STOP and the Stop-hook
    /// directive queue ride. An expired hold returns an empty body: Claude's
    /// own picker then appears in the terminal exactly as if this daemon had
    /// never been involved.
    private func holdAskGate(sessionId sid: String) async -> HTTPServer.HTTPResponse {
        guard let requestId = await ObservedSteering.shared.beginAskGate(
            sessionId: sid, clientCount: activeWSConnectionIds.count
        ) else {
            return .text("")
        }
        guard !startupStopped else {
            _ = await ObservedSteering.shared.endGate(requestId: requestId)
            return .text("")
        }
        pendingAskBySession[sid]?.promptInstanceId = UUID().uuidString
        pendingAskBySession[sid]?.gateRequestId = requestId
        Self.releaseHoldOnPeerClose(requestId: requestId)
        // The gate owns this session's prompt until it resolves — parallel tool
        // hooks must not strip the question out from under an open device wait.
        heldGateSessionIds.insert(sid)
        broadcastSessionsList() // liveAnswerable → true: options become buttons
        DaemonLogger.shared.info("Steering: ask-gate held for \(sid) req=\(requestId)")

        let decision = await ObservedSteering.shared.awaitGate(requestId: requestId)

        heldGateSessionIds.remove(sid)
        let answers = pendingAskBySession[sid]?.answers ?? []
        pendingAskBySession[sid]?.gateRequestId = nil

        guard decision == "answered", !answers.isEmpty else {
            // Released undecided: the picker is now on the user's own screen, so
            // the prompt stays visible but display-only (liveAnswerable falls
            // back to false) until its PostToolUse clears it.
            DaemonLogger.shared.debug("Steering", "ask-gate released undecided for \(sid)")
            broadcastSessionsList()
            return .text("")
        }
        // Denied → the tool never runs, so no PostToolUse will ever arrive to
        // clear this prompt. Clear it here or the session stays stuck awaiting.
        pendingAskBySession.removeValue(forKey: sid)
        updateSessionHookState(sessionId: sid, state: "processing", clearTool: true)
        broadcastSessionsList()
        DaemonLogger.shared.info("Steering: ask-gate answered for \(sid) (\(answers.count) question(s))")
        return .json(["hookSpecificOutput": [
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": ObservedSteering.askAnswerReason(answers: answers),
        ]])
    }

    /// Stop-hook steering: deliver at most one queued deck directive by
    /// blocking the stop; empty queue always lets the turn end (no
    /// stop_hook_active loop possible).
    private func steerStop(body: Data) async -> HTTPServer.HTTPResponse {
        guard let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any],
              json["agent_id"] as? String == nil,
              let sid = json["session_id"] as? String, !sid.isEmpty,
              let entry = pushedSessionsById[sid],
              entry.controlMode == "observed", entry.agentType == "claude-code" else {
            return .text("")
        }
        let directive = await ObservedSteering.shared.takeDirective(sessionId: sid)
        await ObservedSteering.shared.clearStop(sessionId: sid) // turn ended — a pending soft-stop is moot
        let queued = await ObservedSteering.shared.queuedCount(sessionId: sid)
        updateObservedBadges(sessionId: sid, stopRequested: false, queued: queued)
        guard let directive else { return .text("") }
        DaemonLogger.shared.info("Steering: Stop hook delivering directive for \(sid): \(directive.prefix(60))")
        return .json([
            "decision": "block",
            "reason": "The user sent this follow-up from their AgentDeck controller: \"\(directive)\". Carry out this instruction now.",
        ])
    }

    /// Answer a Codex hold request (CodexApprovalHoldRules): hold it for a
    /// device's Allow/Deny, or answer at once with nothing so Codex draws its
    /// own prompt. A held request shows the prompt with its button; a released
    /// one leaves it display-only, since Codex is drawing it now. Mirror of the
    /// Node daemon's `holdCodexApproval`.
    private func holdCodexApproval(body: Data, budgetHeader: String) async -> HTTPServer.HTTPResponse {
        guard let json = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
            return .text("")
        }
        let sid = Self.hookSessionId(event: "codex_permission_request", json: json) ?? ""
        let probe = beginCodexApprovalProbe(sid, held: true)
        let readStarted = ContinuousClock().now
        defer { finishCodexApprovalProbe(sid, probe) }
        let reviewer = await codexApprovalReviewer(json: json)
        guard codexApprovalProbes[sid]?[probe] != nil && HTTPRequestContext.peerClose?.isClosed != true,
              CodexApprovalHoldRules.needsHuman(reviewer) else { return .text("") }
        let question = Self.codexPermissionQuestion(json)
        let elapsed = readStarted.duration(to: ContinuousClock().now).components
        let elapsedMs = Int(elapsed.seconds * 1000 + (elapsed.attoseconds + 999_999_999_999_999) / 1_000_000_000_000_000)
        let holdMs = CodexApprovalHoldRules.holdMilliseconds(
            header: budgetHeader, defaultMs: Int(ObservedSteering.holdTimeoutSeconds * 1000), elapsedMs: elapsedMs)
        let background = !sid.isEmpty && (codexAmbientThreads.isAmbient(sid)
            || CodexAmbientHookRules.isBackgroundCwd(json["cwd"] ?? json["project_path"]))
        let execChild = !sid.isEmpty && codexExecChildren.knows(sid)
        let verdict: (hold: Bool, reason: String) = holdMs == nil
            ? (false, "no-budget")
            : CodexApprovalHoldRules.decision(.init(
                enabled: ObservedSteering.gateEnabled,
                clientCount: activeWSConnectionIds.count,
                sessionId: sid,
                background: background,
                execChild: execChild,
                visible: pushedSessionsById[sid].map { Self.isCodexSession(sessionId: sid, entry: $0) } ?? false,
                alreadyHeld: codexHoldRequestBySession[sid] != nil))
        guard verdict.hold, let holdMs,
              let requestId = await ObservedSteering.shared.beginCodexGate(
                  sessionId: sid, clientCount: activeWSConnectionIds.count,
                  holdSeconds: TimeInterval(holdMs) / 1000) else {
            DaemonLogger.shared.debug("Steering", "Codex approval not held: \(verdict.hold ? "gate busy" : verdict.reason) (\(sid.prefix(14)))")
            // The display-only prompt still belongs on the row when Codex ran
            // only this handler (the notification one untrusted or removed).
            if codexApprovalProbes[sid]?[probe] != nil && HTTPRequestContext.peerClose?.isClosed != true,
               !sid.isEmpty, !background, !execChild, codexHoldRequestBySession[sid] == nil,
               let entry = pushedSessionsById[sid], entry.state != "awaiting_permission" {
                showCodexApprovalPrompt(sessionId: sid, question: question, requestId: nil)
            }
            return .text("")
        }
        guard !startupStopped && codexApprovalProbes[sid]?[probe] != nil && HTTPRequestContext.peerClose?.isClosed != true else {
            await ObservedSteering.shared.endGate(requestId: requestId)
            return .text("")
        }
        codexHoldRequestBySession[sid] = requestId
        heldGateSessionIds.insert(sid)
        Self.releaseHoldOnPeerClose(requestId: requestId)
        showCodexApprovalPrompt(sessionId: sid, question: question, requestId: requestId)
        DaemonLogger.shared.info("Steering: Codex approval held (\(sid.prefix(14))) req=\(requestId) for \(holdMs) ms")

        let decision = await ObservedSteering.shared.awaitGate(requestId: requestId)

        // `releaseCodexHold` already dropped the records of a hold whose turn
        // ended; one this handler still owns is dropped here.
        let ended = codexHoldRequestBySession[sid] != requestId
        if !ended {
            codexHoldRequestBySession.removeValue(forKey: sid)
            heldGateSessionIds.remove(sid)
        }
        let outcome = ended ? "ended" : decision
        if var entry = pushedSessionsById[sid], entry.requestId == requestId {
            entry.requestId = nil
            // Undecided (pass): Codex draws its prompt now, so the question
            // stays, display-only. Decided or ended: the wait is over.
            if outcome != "pass", entry.state == "awaiting_permission" {
                entry.state = "processing"
                entry.question = nil
            }
            pushedSessionsById[sid] = entry
            upsertIntoCachedSessions(entry)
        }
        broadcastSessionsList()
        DaemonLogger.shared.info("Steering: Codex approval released (\(sid.prefix(14))) → \(outcome)")
        return .text(CodexApprovalHoldRules.decisionBody(outcome))
    }

    /// What an option press on a session does to its open Codex hold.
    enum CodexApprovalPress: Equatable {
        /// Resolve the hold as a `permission_decision` for `requestId` would.
        case answer(requestId: String, decision: String)
        /// Neither an Allow nor a Deny: nothing is resolved.
        case notAnAnswer
        /// Echoes a prompt the hold does not show: nothing is resolved, and the
        /// row is re-sent so the device redraws the live one.
        case stale
    }

    /// A deck's Allow / Deny keys answer a hold with an option press on the
    /// session, never with `permission_decision`. nil = no hold is open, or the
    /// command is not an option press: it takes its usual route. `shown*` is
    /// the prompt on the session's row. Mirror of the Node
    /// `CodexApprovalHolds.press`.
    nonisolated static func codexApprovalPress(
        command: [String: Any], heldRequestId: String?, shownRequestId: String?, shownQuestion: String?
    ) -> CodexApprovalPress? {
        let type = command["type"] as? String ?? ""
        guard type == "select_option" || type == "respond", let heldRequestId else { return nil }
        guard let decision = CodexApprovalHoldRules.pressDecision(
            type: type, index: command["index"] as? Int, value: command["value"] as? String) else {
            return .notAnAnswer
        }
        // A press that echoes its question must name the prompt this hold
        // shows: the session may already be on its next approval, and an Allow
        // aimed at the previous one would approve a command nobody saw.
        if let echo = command["question"] as? String {
            guard shownRequestId == heldRequestId, let shownQuestion, !shownQuestion.isEmpty,
                  ObservedSteering.askEchoMatches(echo, shownQuestion) else { return .stale }
        }
        return .answer(requestId: heldRequestId, decision: decision)
    }

    /// Answer a held Codex approval from a deck's option press through the
    /// resolution `permission_decision` uses. False = no hold is open on the
    /// session. Node twin: `answerCodexApproval`.
    private func answerCodexApproval(sessionId: String, command: [String: Any]) -> Bool {
        let shown = pushedSessionsById[sessionId]
        guard let press = Self.codexApprovalPress(
            command: command, heldRequestId: codexHoldRequestBySession[sessionId],
            shownRequestId: shown?.requestId, shownQuestion: shown?.question) else { return false }
        switch press {
        case .answer(let requestId, let decision):
            DaemonLogger.shared.info("Steering: Codex approval answered by a press (\(sessionId.prefix(14))) → \(decision)")
            handleCommand(["type": "permission_decision", "requestId": requestId, "decision": decision])
        case .stale:
            DaemonLogger.shared.info("Steering: Codex approval press dropped (\(sessionId.prefix(14))): answers a prompt the hold no longer shows")
            broadcastSessionsList()
        case .notAnAnswer:
            DaemonLogger.shared.debug("Steering", "Codex approval press ignored: not an Allow or a Deny (\(sessionId.prefix(14)))")
        }
        return true
    }

    /// Release an open Codex hold whose turn ended. Its handler finds the
    /// records gone and reports `ended`: the prompt is cleared, not kept, and
    /// Codex gets no decision.
    private func releaseCodexHold(sessionId: String) async {
        guard let requestId = codexHoldRequestBySession.removeValue(forKey: sessionId) else { return }
        heldGateSessionIds.remove(sessionId)
        await ObservedSteering.shared.endGate(requestId: requestId)
    }

    /// Put a Codex approval prompt on the session's row: answerable (with the
    /// requestId a device sends back) while a hold is open, display-only
    /// otherwise.
    private func showCodexApprovalPrompt(sessionId: String, question: String, requestId: String?) {
        guard var entry = pushedSessionsById[sessionId] else { return }
        entry.state = "awaiting_permission"
        entry.question = question
        entry.requestId = requestId
        pushedSessionsById[sessionId] = entry
        upsertIntoCachedSessions(entry)
        broadcastSessionsList()
    }

    // MARK: - On-demand independent review (REVIEW deck button)

    /// Badge state for sessionToDict (REVIEWING / verdict on the REVIEW tile).
    private var lastReviewBySession: [String: (status: String, risk: String?, findings: Int?, ts: Date)] = [:]
    private static let reviewBadgeTTL: TimeInterval = 1800
    /// A "running" entry older than this no longer blocks a new review — a
    /// dead judge Task must not brick the button until app restart.
    private static let reviewRunningStaleTTL: TimeInterval = 300
    /// Wall-clock cap on any judge backend call (peer silence = failure).
    private static let reviewJudgeTimeoutSeconds: TimeInterval = 180

    func reviewBadge(for sessionId: String) -> (status: String, risk: String?, findings: Int?)? {
        guard let r = lastReviewBySession[sessionId] else { return nil }
        guard Date().timeIntervalSince(r.ts) < Self.reviewBadgeTTL else {
            lastReviewBySession[sessionId] = nil
            return nil
        }
        return (r.status, r.risk, r.findings)
    }

    private func handleReviewRun(sessionId: String) {
        if let running = lastReviewBySession[sessionId], running.status == "running",
           Date().timeIntervalSince(running.ts) < Self.reviewRunningStaleTTL { return }
        let entry = pushedSessionsById[sessionId] ?? cachedSessions.first(where: { $0.id == sessionId })
        let projectName = (entry?.projectName.isEmpty == false ? entry?.projectName : nil) ?? "session"
        // Mid-turn guard: the review judges the session TRAJECTORY, and an
        // in-flight turn (user prompt + tools, no assistant response yet)
        // systematically reads as "incomplete/unverified" — a false-positive
        // risk report. Decks no longer offer REVIEW while processing; this
        // covers stale/third-party clients. Don't clobber the last verdict
        // badge — just report the refusal. The notice panel is the visible
        // response: a refused press must never look like a dead button.
        let liveState = (entry?.state ?? "").lowercased()
        if liveState == "processing" || liveState.hasPrefix("awaiting") {
            broadcastRaw(["type": "review_status", "sessionId": sessionId, "status": "error",
                          "message": "session is still working — run REVIEW after the turn completes"])
            Task { @MainActor in
                ReviewPanelPresenter.shared.presentNotice(
                    projectName: projectName,
                    message: "The session is still working. REVIEW judges completed work — run it again after the turn finishes.")
            }
            DaemonLogger.shared.info("Review: refused for \(sessionId) — session state \(liveState)")
            return
        }
        let judgeBackend = ApmeSettings.load().judge.backend
        lastReviewBySession[sessionId] = ("running", nil, nil, Date())
        broadcastRaw(["type": "review_status", "sessionId": sessionId, "status": "running"])
        broadcastSessionsList()
        // Immediate press feedback on the app tier: progress panel with a live
        // elapsed timer; the verdict/error/guidance panel replaces it in place.
        Task { @MainActor in
            ReviewPanelPresenter.shared.presentRunning(
                projectName: projectName,
                backend: ReviewRunner.backendDisplayName(judgeBackend))
        }
        DaemonLogger.shared.info("Review: started for \(sessionId) (\(projectName))")

        Task { @DaemonActor [weak self] in
            guard let self else { return }
            // Closure (not a nested func) so it inherits the Task's MainActor
            // isolation under Swift 6.
            let fail: (String) -> Void = { message in
                self.lastReviewBySession[sessionId] = ("error", nil, nil, Date())
                self.broadcastRaw(["type": "review_status", "sessionId": sessionId, "status": "error", "message": message])
                self.broadcastSessionsList()
                DaemonLogger.shared.info("Review: failed for \(sessionId) — \(message)")
            }
            // Judge tier decides the prompt shape AND the trajectory budget,
            // so load the config before summarizing.
            // Resolve the chain BEFORE sizing anything: the default is
            // mlx → foundationModels and the legs have different windows.
            // `let` (not `var`) because the escaping judge closures below
            // capture it — a captured `var` is a concurrency error.
            let resolvedBackend = await ReviewRunner.resolveBackend(for: ApmeSettings.load().judge)
            let judgeCfg: ApmeJudgeConfig = {
                var c = ApmeSettings.load().judge
                c.backend = resolvedBackend
                return c
            }()
            let tier = ReviewRunner.judgeTier(for: judgeCfg.backend)
            let entries = await self.timelineStore.historyForSession(sessionId, since: nil)
            let trajectory = ReviewRunner.trajectorySummary(
                entries: entries,
                maxChars: ReviewRunner.trajectoryCharCap(for: tier),
                maxEntries: ReviewRunner.trajectoryEntryCap(for: tier))
            guard !trajectory.isEmpty else {
                await ReviewPanelPresenter.shared.presentNotice(
                    projectName: projectName,
                    message: "No recorded activity to review yet — this session's timeline is empty.")
                fail("no recorded activity to review yet")
                return
            }
            // Judge preflight — honour the user's configured backend. NO usable
            // judge → setup guidance panel WITH the machine's detected local
            // servers offered first (Ollama / LM Studio / MLX), parity with the
            // Node browser guide. This must fire ONLY for a genuine config gap.
            let prompt = ReviewRunner.buildPrompt(projectName: projectName, trajectory: trajectory, tier: tier)
            let text: String
            do {
                // Every backend call rides a hard wall-clock timeout: a silent
                // judge (hung local server, stalled on-device model) must fail
                // loudly instead of leaving the badge stuck on "running".
                let timeout = Self.reviewJudgeTimeoutSeconds
                switch judgeCfg.backend {
                case .foundationModels:
                    guard ApmeJudgeFoundationModels.isAvailable else {
                        let detected = await ApmeJudgeDetect.detect()
                        await ReviewPanelPresenter.shared.presentGuidance(
                            reason: ApmeJudgeFoundationModels.unavailableReason, detected: detected)
                        fail("no judge — Apple Intelligence not ready (setup guidance shown)")
                        return
                    }
                    text = try await ReviewRunner.withTimeout(seconds: timeout) {
                        try await ApmeJudgeFoundationModels.judgeThrowing(prompt: prompt)
                    }
                case .openai:
                    text = try await ReviewRunner.withTimeout(seconds: timeout) {
                        try await ApmeJudgeOpenAI.judgeThrowing(prompt: prompt, config: judgeCfg)
                    }
                case .mlx:
                    // MLX shares the OpenAI wire; reuse the throwing path via an
                    // openai-shaped config so REVIEW gets a real error too.
                    var oc = judgeCfg
                    oc.endpoint = judgeCfg.endpoint ?? ApmeSettings.loadMlxConfig().endpoint
                    let mlxCfg = oc
                    text = try await ReviewRunner.withTimeout(seconds: timeout) {
                        try await ApmeJudgeOpenAI.judgeThrowing(prompt: prompt, config: mlxCfg)
                    }
                case .api:
                    guard let t = try await ReviewRunner.withTimeout(seconds: timeout, {
                        await ApmeJudgeApi.judge(prompt: prompt, config: judgeCfg)
                    }) else {
                        throw ApmeJudgeOpenAI.JudgeError.transport("Anthropic API judge returned no result — check apme.judge.apiKey / ANTHROPIC_API_KEY")
                    }
                    text = t
                case .openclaw:
                    guard let t = try await ReviewRunner.withTimeout(seconds: timeout, {
                        await ApmeJudgeFoundationModels.judge(prompt: prompt)
                    }) else {
                        throw ApmeJudgeOpenAI.JudgeError.transport("OpenClaw judge not wired; on-device fallback unavailable")
                    }
                    text = t
                }
            } catch {
                // Judge is CONFIGURED but the call failed — runtime error, not a
                // missing judge. Offer the detected local servers as an easy
                // switch, but don't push the full setup guide.
                await ReviewPanelPresenter.shared.presentError(
                    projectName: projectName,
                    message: "The configured judge (\(judgeCfg.backend.rawValue)) couldn't complete this review: \(error)")
                fail("judge call failed: \(error)")
                return
            }
            guard let parsed = ReviewRunner.parse(text) else {
                await ReviewPanelPresenter.shared.presentError(
                    projectName: projectName,
                    message: "The judge replied, but its output wasn't valid review JSON. For large changes, a stronger judge (Anthropic API, OpenRouter, or a 30B-class local model) is more reliable.")
                fail("judge returned unparseable output")
                return
            }
            let judgeLabel: String = {
                switch judgeCfg.backend {
                case .foundationModels: return "foundation-models"
                case .openai, .mlx: return ApmeJudgeOpenAI.judgeModelLabel
                case .api: return ApmeJudgeApi.judgeModelLabel
                case .openclaw: return "openclaw"
                }
            }()
            let outcome = ReviewOutcomeData(
                sessionId: sessionId,
                projectName: projectName,
                risk: parsed.risk,
                summary: parsed.summary,
                findings: parsed.findings,
                backend: judgeLabel,
                generatedAt: Date()
            )
            self.lastReviewBySession[sessionId] = ("done", parsed.risk, parsed.findings.count, Date())
            // Record into the same eval store as the automatic pipeline,
            // flagged manual_review, on the session's active task (if any).
            if let store = self.apmeStore,
               let rt = self.apmeCollector?.activeRunAndTask(sessionId: sessionId) {
                let score = parsed.risk == "high" ? 0.0 : parsed.risk == "medium" ? 0.5 : 1.0
                let rawJSON = (try? JSONSerialization.data(withJSONObject: [
                    "risk": parsed.risk,
                    "summary": parsed.summary,
                    "findings": parsed.findings.map { ["severity": $0.severity, "title": $0.title, "detail": $0.detail] },
                ])).flatMap { String(data: $0, encoding: .utf8) }
                store.insertEvalForTask(
                    ApmeEval(id: 0, runId: rt.runId, layer: "manual_review", metric: "risk",
                             score: score, raw: rawJSON, rubricVer: nil,
                             judgeModel: judgeLabel,
                             createdAt: Int(Date().timeIntervalSince1970 * 1000)),
                    taskId: rt.taskId)
            }
            self.broadcastRaw([
                "type": "review_result", "sessionId": sessionId,
                "risk": parsed.risk, "findings": parsed.findings.count,
                "summary": parsed.summary,
            ])
            self.broadcastSessionsList()
            // The app IS the UI on this tier — native floating panel (never a
            // modal alert: that would block the MainActor-hosted daemon).
            await ReviewPanelPresenter.shared.present(outcome)
            DaemonLogger.shared.info("Review: done for \(sessionId) — risk=\(parsed.risk) findings=\(parsed.findings.count)")
        }
    }

    /// Reflect steering state (stopRequested / queued count) onto the session
    /// row so devices render STOPPING / queue badges. Broadcasts on change.
    private func updateObservedBadges(sessionId: String, stopRequested: Bool? = nil, queued: Int? = nil) {
        guard var e = pushedSessionsById[sessionId] else { return }
        var changed = false
        if let stopRequested {
            let v: Bool? = stopRequested ? true : nil
            if e.stopRequested != v { e.stopRequested = v; changed = true }
        }
        if let queued {
            let v: Int? = queued > 0 ? queued : nil
            if e.queuedDirectives != v { e.queuedDirectives = v; changed = true }
        }
        guard changed else { return }
        pushedSessionsById[sessionId] = e
        upsertIntoCachedSessions(e)
        broadcastSessionsList()
    }

    /// Steering commands for observed Claude sessions (no PTY, no bridge).
    /// Semantics differ from managed on purpose: interrupt → soft STOP (deny
    /// at next tool), send_prompt → queued for turn end, respond/select_option
    /// → resolve the held gate. Replaces the old silent swallow in focusLocal.
    // MARK: - Host push-to-talk (deck surfaces)

    /// Lazily create the PTT engine on the main actor and wire its
    /// max-duration auto-stop back into the daemon's own stop path, so a
    /// client that dies mid-hold still gets its utterance transcribed.
    @MainActor private func pttVoiceEnsured() -> DaemonPttVoice {
        if let pttVoice { return pttVoice }
        let ptt = DaemonPttVoice()
        ptt.onAutoStop = { [weak self] in
            guard let self else { return }
            Task { @DaemonActor in
                self.handleHostVoicePtt(["action": "stop"])
            }
        }
        pttVoice = ptt
        return ptt
    }

    private func broadcastVoiceState(
        _ state: String, text: String? = nil, error: String? = nil, sessionId: String? = nil
    ) {
        var e: [String: Any] = ["type": "voice_state", "state": state]
        if let text, !text.isEmpty { e["text"] = text }
        if let error, !error.isEmpty { e["error"] = error }
        if let sessionId, !sessionId.isEmpty { e["sessionId"] = sessionId }
        broadcastRaw(e)
    }

    /// A deck key contributes only a button; the host contributes mic,
    /// recognizer and speakers. Delivery reuses this daemon's own
    /// session_command routing (managed relay / observed steering ladder),
    /// so a dictated prompt behaves exactly like a typed preset.
    private func handleHostVoicePtt(_ cmd: [String: Any]) {
        let action = cmd["action"] as? String ?? ""
        switch action {
        case "start":
            guard !pttBusy else { return }
            let sessionId = (cmd["sessionId"] as? String) ?? ""
            pttBusy = true
            pttTargetSessionId = sessionId
            broadcastVoiceState("recording", sessionId: sessionId)
            Task { @MainActor [weak self] in
                guard let self else { return }
                let err = self.pttVoiceEnsured().begin()
                if let err {
                    Task { @DaemonActor in
                        self.pttBusy = false
                        self.broadcastVoiceState("error", error: err, sessionId: sessionId)
                    }
                }
            }
        case "stop":
            guard pttBusy else { return }
            let sid = pttTargetSessionId
            broadcastVoiceState("transcribing", sessionId: sid)
            Task { @MainActor [weak self] in
                guard let self else { return }
                // A stop racing the start's engine setup must still resolve
                // the busy flag, or one lost round bricks PTT until relaunch.
                guard let ptt = self.pttVoice else {
                    Task { @DaemonActor in self.finishHostPtt(text: nil, sessionId: sid) }
                    return
                }
                let text = await ptt.end(preferredLocales: VoiceSpeechTranscriber.dictationLocales())
                Task { @DaemonActor in
                    self.finishHostPtt(text: text, sessionId: sid)
                }
            }
        case "cancel":
            guard pttBusy else { return }
            let sid = pttTargetSessionId
            pttBusy = false
            Task { @MainActor [weak self] in self?.pttVoice?.cancel() }
            broadcastVoiceState("idle", sessionId: sid)
        default:
            break
        }
    }

    /// The route a prompt for `sessionId` takes through `handleCommand`, for
    /// the delivery log line. See `PromptDelivery`.
    private func promptDelivery(for sessionId: String) -> PromptDelivery {
        let target = pushedSessionsById[sessionId]
        return PromptDelivery.classify(
            sessionId: sessionId,
            controlMode: target?.controlMode,
            agentType: target?.agentType,
            knownSession: cachedSessions.contains(where: { $0.id == sessionId }),
            gatewayConnected: gatewayAdapter != nil && cachedGatewayConnected)
    }

    private func finishHostPtt(text: String?, sessionId: String) {
        pttBusy = false
        guard let text, !text.isEmpty else {
            broadcastVoiceState("error", error: "no_speech", sessionId: sessionId)
            return
        }
        guard !sessionId.isEmpty else {
            // No target — surface what was heard, deliver nothing.
            broadcastVoiceState("idle", text: text)
            return
        }
        if sessionId == "openclaw-gateway" {
            guard let gatewayAdapter else {
                broadcastVoiceState("error", error: "gateway_unavailable", sessionId: sessionId)
                return
            }
            broadcastVoiceState("idle", text: text, sessionId: sessionId)
            Task { [weak self] in
                await gatewayAdapter.enqueueDeckVoice(text) { [weak self] result in
                    Task { @DaemonActor in
                        guard let self, self.gatewayAdapter === gatewayAdapter else { return }
                        switch result {
                        case .success(let answer):
                            let spoken = Self.spokenDigest(answer)
                            guard !spoken.isEmpty else { return }
                            await MainActor.run { self.pttVoice?.speakReply(spoken) }
                        case .failure(let error):
                            if !self.pttBusy {
                                self.broadcastVoiceState("error", error: String(describing: error), sessionId: sessionId)
                            }
                        }
                    }
                }
            }
            return
        }
        // Say where the prompt went, in the Node daemon's shape — a dictation
        // that reached no session used to log exactly like one that did (#541).
        DaemonLogger.shared.info(promptDelivery(for: sessionId)
            .logLine(label: "PTT", text: text, sessionId: sessionId))
        handleCommand([
            "type": "session_command",
            "sessionId": sessionId,
            "command": ["type": "send_prompt", "text": text],
        ])
        // Arm the spoken reply on the bare uuid: timeline rows key on it,
        // while devices sent the observed:<agent>:<uuid> form.
        pttArmedSessionId = Self.pttRawSessionId(sessionId)
        pttArmedAt = Date().timeIntervalSince1970
        broadcastVoiceState("idle", text: text, sessionId: sessionId)
    }

    /// Speak a chat_response on the host speakers when a deck dictation armed
    /// that session. The Node daemon's reply router collapsed to the single
    /// host sink this daemon owns; called from broadcastRaw, the one
    /// chokepoint every agent's chat_response passes through.
    private func notePttReplyCandidate(_ entry: [String: Any]) {
        guard let armed = pttArmedSessionId else { return }
        guard (entry["type"] as? String) == "chat_response" else { return }
        // A session that answers this much later has moved on — speaking then
        // is worse than silence (Node REPLY_ARM_TTL_MS parity).
        guard Date().timeIntervalSince1970 - pttArmedAt <= 600 else {
            pttArmedSessionId = nil
            return
        }
        let sid = Self.pttRawSessionId((entry["sessionId"] as? String) ?? "")
        guard !sid.isEmpty, sid == armed else { return }
        pttArmedSessionId = nil
        let raw = (entry["detail"] as? String) ?? (entry["raw"] as? String) ?? ""
        // Read the lead, not the transcript — see spokenDigest in
        // shared/src/voice-reply-digest.ts for why speech and screen differ.
        let spoken = Self.spokenDigest(raw)
        guard !spoken.isEmpty else {
            DaemonLogger.shared.debug("Voice", "PTT reply held nothing speakable — skipped")
            return
        }
        DaemonLogger.shared.info("PTT: speaking reply (\(spoken.count) chars)")
        Task { @MainActor [weak self] in self?.pttVoice?.speakReply(spoken) }
    }

    /// Bare id form, via the generated mirror of `rawSessionId` in
    /// shared/src/session-utils.ts.
    ///
    /// This used to inline the agent list as a regex and had fallen a release
    /// behind (no Kiro), which is exactly the failure the SSOT comment
    /// describes: a spoken reply armed under the prefixed id and looked up
    /// under the bare one matches nothing, so the reply is synthesized for
    /// nobody.
    nonisolated static func pttRawSessionId(_ id: String) -> String {
        return ObservedAgentRules.rawSessionId(id)
    }

    /// Mirror of `speakableReply` in shared/src/voice-reply-digest.ts: strip
    /// what makes no sense read aloud (code fences, markdown scaffolding,
    /// bare URLs) and cap at a sentence boundary.
    nonisolated static func speakableReply(_ raw: String, maxChars: Int = 700) -> String {
        if raw.isEmpty { return "" }
        var text = raw
        func gsub(_ pattern: String, _ template: String) {
            guard let re = try? NSRegularExpression(pattern: pattern) else { return }
            text = re.stringByReplacingMatches(
                in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
        }
        gsub("```[\\s\\S]*?```", " (code) ")
        gsub("`([^`]+)`", "$1")
        gsub("!?\\[([^\\]]*)\\]\\([^)]*\\)", "$1")
        gsub("https?://\\S+", " link ")
        gsub("(?m)^\\s*(?:#{1,6}|>|[*\\-+])\\s+", "")
        gsub("\\*\\*|__|~~", "")
        gsub("[ \\t]+", " ")
        gsub("\\n{2,}", "\n")
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.count > maxChars {
            let head = String(text.prefix(maxChars))
            let stops = [". ", "。", "! ", "? ", "다."]
            let lastStop = stops.compactMap { head.range(of: $0, options: .backwards)?.upperBound }.max()
            if let lastStop, head.distance(from: head.startIndex, to: lastStop) > maxChars / 2 {
                text = String(head[..<lastStop])
            } else {
                text = head
            }
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Ceiling for the digest — reached only by a single very long sentence.
    /// Mirror of `SPOKEN_DIGEST_MAX_CHARS`.
    nonisolated static let spokenDigestMaxChars = 240

    // `nonisolated` because the class is @DaemonActor: a static property would
    // otherwise inherit that isolation and be unreachable from the nonisolated
    // text helpers below (which must stay callable off the daemon executor).
    private nonisolated static let spokenSummaryLabels = [
        "요약", "한 줄 요약", "한줄 요약", "결론", "정리",
        "TL;DR", "TLDR", "Summary", "In short", "In summary", "Bottom line",
    ]
    private nonisolated static let spokenTerminators: Set<Character> =
        [".", "!", "?", "。", "！", "？", "…"]

    /// Mirror of `spokenDigest` in shared/src/voice-reply-digest.ts — the one
    /// thing worth reading aloud out of a full reply: an explicit summary line
    /// when the answer has one, otherwise its first sentence. A written answer
    /// and a spoken one are different artifacts; the listener cannot skim.
    ///
    /// Parity is asserted against that file's `SPOKEN_DIGEST_CASES` in
    /// `SpokenDigestParityTests` — add a case in both places or they drift.
    nonisolated static func spokenDigest(
        _ raw: String,
        maxChars: Int = spokenDigestMaxChars,
        full: Bool = false
    ) -> String {
        let readable = speakableReply(raw, maxChars: full ? 700 : Int.max)
        if readable.isEmpty { return "" }
        if full { return readable }

        let lines = readable.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }

        var unit = ""
        for (index, line) in lines.enumerated() {
            guard let summary = spokenSummaryOnLine(line) else { continue }
            unit = summary.isEmpty ? (index + 1 < lines.count ? lines[index + 1] : "") : summary
            if !unit.isEmpty { break }
        }

        if unit.isEmpty {
            // Skip a leading section label ("원인", "Result") when prose follows
            // it: reading a heading alone tells the listener nothing.
            var start = 0
            while start < lines.count - 1
                    && !spokenHasTerminator(lines[start])
                    && lines[start].count <= 24 {
                start += 1
            }
            unit = spokenFirstSentence(start < lines.count ? lines[start] : "")
        }

        unit = unit.trimmingCharacters(in: .whitespacesAndNewlines)
        if unit.isEmpty { return "" }
        if unit.count <= maxChars { return unit }
        // A single sentence over the cap: cut on a word boundary, not mid-word.
        let head = String(unit.prefix(maxChars))
        if let space = head.lastIndex(of: " "),
           head.distance(from: head.startIndex, to: space) > Int(Double(maxChars) * 0.6) {
            return String(head[..<space]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return head.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The summary a line declares, or nil. A bare label line yields "" so the
    /// caller takes the line after it.
    private nonisolated static func spokenSummaryOnLine(_ line: String) -> String? {
        let lower = line.lowercased()
        for label in spokenSummaryLabels {
            guard lower.hasPrefix(label.lowercased()) else { continue }
            let afterLabel = String(line.dropFirst(label.count))
            let separatorStripped = afterLabel.replacingOccurrences(
                of: "^\\s*[:：\\-—–.]\\s*", with: "", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces)
            let plain = afterLabel.trimmingCharacters(in: .whitespaces)
            // "Summarywise …" and "요약 대신 …" are prose, not labels; require a
            // separator (or end of line) before taking the remainder.
            if separatorStripped == plain, !separatorStripped.isEmpty,
               let first = separatorStripped.first,
               first.isLetter || first.isNumber || first == "_" {
                continue
            }
            return separatorStripped
        }
        return nil
    }

    /// True when a line ends a sentence — the cheap test for "prose, not a heading".
    private nonisolated static func spokenHasTerminator(_ line: String) -> Bool {
        return line.contains { spokenTerminators.contains($0) }
    }

    /// The first sentence of `text`, or all of it when it has no terminator.
    private nonisolated static func spokenFirstSentence(_ text: String) -> String {
        let chars = Array(text)
        for index in chars.indices {
            guard spokenTerminators.contains(chars[index]) else { continue }
            let next: Character? = index + 1 < chars.count ? chars[index + 1] : nil
            let previous: Character? = index > 0 ? chars[index - 1] : nil
            // "1.0" and "v1.2.3" are not sentence ends.
            if chars[index] == ".", let previous, previous.isNumber,
               let next, next.isNumber {
                continue
            }
            guard let next else { return String(chars[0..<(index + 1)]) }
            if next.isWhitespace || "\"'”’)]".contains(next) {
                // Run out repeated terminators ("!?", "...") so they stay together.
                var end = index + 1
                while end < chars.count && spokenTerminators.contains(chars[end]) { end += 1 }
                return String(chars[0..<end])
            }
        }
        return text
    }

    private func recordAsk(sessionId: String, ask: PendingAsk, rid: String,
                           command: [String: Any]) -> PromptDecisionResult.Status {
        let type = command["type"] as? String ?? ""
        guard type == "select_option", let index = command["index"] as? Int else {
            DaemonLogger.shared.debug(
                "Daemon", "observed \(type) ignored: ask-gate expects select_option (\(sessionId.prefix(8)))")
            return .rejected
        }
        // The press must NAME the question it answers. Not decoration:
        // several surfaces map a hardware "approve" key to
        // select_option(0) as a stand-in for a yes/no gate (ESP32
        // hudSendApprove, NFC approve tags). Against a permission gate
        // that is meaningful; against a four-way question it is a guess,
        // and this rung would submit it as the user's stated answer,
        // irreversibly. A surface rendering the real options can name
        // the one it answers; a binary approve key cannot.
        guard let echo = command["question"] as? String, !echo.isEmpty else {
            DaemonLogger.shared.debug(
                "Daemon", "ask-gate press dropped: answer did not name its question (\(sessionId.prefix(8)))")
            return .rejected
        }
        guard let live = ask.activeGroup?.question,
              ObservedSteering.askEchoMatches(echo, live) else {
            DaemonLogger.shared.debug(
                "Daemon", "ask-gate press dropped: answers a superseded question (\(sessionId.prefix(8)))")
            broadcastSessionsList()
            return .rejected
        }
        // An answer is irreversible and a grouped prompt advances on
        // each one, so two frames from a bouncing key would answer two
        // different questions with the same index.
        let now = Date()
        if let until = askPressGuardUntil[sessionId], now < until {
            DaemonLogger.shared.debug(
                "Daemon", "ask-gate press dropped: too soon after the last one (\(sessionId.prefix(8)))")
            return .rejected
        }
        guard let label = ask.activeGroup?.options
            .first(where: { ($0["index"]?.value as? Int) == index })?["label"]?.value as? String else {
            DaemonLogger.shared.debug(
                "Daemon", "observed select_option \(index) out of range (\(sessionId.prefix(8)))")
            broadcastSessionsList()
            return .rejected
        }
        askPressGuardUntil[sessionId] = now.addingTimeInterval(0.4)
        if advancePendingAsk(sessionId: sessionId, label: label) {
            // Next question group — devices swap to it on this broadcast.
            broadcastSessionsList()
        } else {
            // Every group answered: release the held hook with them.
            Task {
                _ = await ObservedSteering.shared.resolveGate(requestId: rid, decision: "answered")
            }
        }
        return .recorded
    }

    private func handleObservedClaudeCommand(sessionId: String, command: [String: Any]) {
        let type = command["type"] as? String ?? ""
        switch type {
        case "interrupt", "escape":
            Task { @DaemonActor [weak self] in
                await ObservedSteering.shared.requestStop(sessionId: sessionId)
                self?.updateObservedBadges(sessionId: sessionId, stopRequested: true)
            }
        case "send_prompt":
            guard let text = command["text"] as? String, !text.isEmpty else { return }
            Task { @DaemonActor [weak self] in
                let count = await ObservedSteering.shared.queueDirective(sessionId: sessionId, text: text)
                if count > 0 { self?.updateObservedBadges(sessionId: sessionId, queued: count) }
            }
        case "respond", "select_option":
            // Stale-press guard. A multi-group AskUserQuestion moves to the next
            // question the instant one is answered, so an index pressed against
            // the question a device was still displaying would select the wrong
            // option in the new list. Devices that echo what they showed get
            // validated; re-broadcasting re-syncs them to the live question.
            if let echo = command["question"] as? String, !echo.isEmpty,
               let shown = pushedSessionsById[sessionId]?.question,
               !ObservedSteering.askEchoMatches(echo, shown) {
                DaemonLogger.shared.debug(
                    "Daemon", "observed \(type) dropped: answers a stale question (\(sessionId.prefix(8)))")
                broadcastSessionsList()
                return
            }
            // Held ask-gate: an option index is an ANSWER, never a permission
            // decision. Routing it through the allow/deny path below would
            // answer "deny" for every option past the first.
            if let ask = pendingAskBySession[sessionId], let rid = ask.gateRequestId {
                _ = recordAsk(sessionId: sessionId, ask: ask, rid: rid, command: command)
                return
            }
            guard let rid = pushedSessionsById[sessionId]?.requestId else {
                // No held gate — the prompt is live in the user's own terminal.
                // Answering it means typing into that terminal, which needs
                // `ps` tty discovery plus tmux/osascript subprocesses: outside
                // the sandbox contract, so it is a CLI-daemon capability
                // (docs/appstore-feature-matrix.md). Log it rather than
                // failing silently — a device tap that does nothing must be
                // explainable.
                DaemonLogger.shared.debug(
                    "Daemon",
                    "observed \(type) for \(sessionId.prefix(8)): no held gate — live-prompt answering is CLI-daemon only")
                return
            }
            let allow = type == "select_option"
                ? (command["index"] as? Int) == 0
                : ["y", "yes"].contains(((command["value"] as? String) ?? "").lowercased())
            Task {
                _ = await ObservedSteering.shared.resolveGate(requestId: rid, decision: allow ? "allow" : "deny")
            }
        default:
            DaemonLogger.shared.debug("Daemon", "observed steering: unsupported command \(type) for \(sessionId)")
        }
    }

    // MARK: - Hook dispatch

    /// Generic hook entry: deserialize the body and dispatch. All events
    /// (including PreToolUse) route here; the daemon no longer holds PreToolUse
    /// for a device gate.
    private func handleHookPost(rawName: String, body: Data, pid: Int?, workspace: LocalWorkspaceHook?) async {
        var json = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
        json["event"] = Self.mapHookEventName(rawName)
        if let pid, pid > 1, json["agentdeck_pid"] == nil { json["agentdeck_pid"] = pid }
        await handleHookEvent(json, workspace: workspace)
    }

    nonisolated static func mapHookEventName(_ rawName: String) -> String {
        switch rawName {
        case "SessionStart": return "session_start"
        case "SessionEnd":   return "session_end"
        case "PreToolUse":   return "tool_start"
        case "PostToolUse":  return "tool_end"
        case "PostToolUseFailure": return "tool_failure"
        case "Stop":         return "stop"
        case "UserPromptSubmit": return "user_prompt_submit"
        case "Notification": return "notification"
        case "PermissionRequest": return "permission_request"
        case "SubagentStart": return "subagent_start"
        case "SubagentStop": return "subagent_stop"
        case "TaskCompleted": return "task_completed"
        case "TeammateIdle": return "teammate_idle"
        default: return rawName.lowercased()
        }
    }

    private func trackCodexProcessingState(sessionId: String, entry: DaemonSessionEntry, now: Date = Date()) {
        guard Self.isCodexSession(sessionId: sessionId, entry: entry) else { return }
        if entry.state == "processing" {
            codexProcessingTouchedAtBySession[sessionId] = now
        } else {
            codexProcessingTouchedAtBySession.removeValue(forKey: sessionId)
        }
    }

    @discardableResult
    private func settleStaleCodexProcessingSessions(now: Date = Date(), broadcast: Bool = true) -> Bool {
        let noToolCutoff = now.addingTimeInterval(-Self.codexNoToolProcessingIdleTTL)
        let toolCutoff = now.addingTimeInterval(-Self.codexToolProcessingIdleTTL)
        var changed = false

        for (sid, touchedAt) in Array(codexProcessingTouchedAtBySession) {
            guard var entry = pushedSessionsById[sid] else {
                codexProcessingTouchedAtBySession.removeValue(forKey: sid)
                continue
            }
            guard Self.isCodexSession(sessionId: sid, entry: entry) else {
                codexProcessingTouchedAtBySession.removeValue(forKey: sid)
                continue
            }
            guard entry.state == "processing" else {
                codexProcessingTouchedAtBySession.removeValue(forKey: sid)
                continue
            }
            let hasTool = entry.currentTool?.isEmpty == false
            guard touchedAt < (hasTool ? toolCutoff : noToolCutoff) else { continue }

            entry.state = "idle"
            entry.currentTool = nil
            pushedSessionsById[sid] = entry
            upsertIntoCachedSessions(entry)
            codexProcessingTouchedAtBySession.removeValue(forKey: sid)
            changed = true
            DaemonLogger.shared.debug(
                "Hook",
                "Settled stale Codex processing session \(sid) to idle (no progress in \(Int(hasTool ? Self.codexToolProcessingIdleTTL : Self.codexNoToolProcessingIdleTTL))s)"
            )
        }

        if changed && broadcast {
            broadcastSessionsList()
            broadcastStateUpdate()
        }
        return changed
    }

    // MARK: - State Changed (cascade)

    private func handleStateChanged() {
        let currentState = stateMachine.state
        let event = buildFullStateEvent(agentType: hubFrameAgentType())
        lastStateEvent = event
        broadcastRaw(event)
        broadcastSessionsList()
        broadcastUsage()

        // Voice assistant: reset timeout on any activity during processing.
        // Hops to the main actor — the assistant owns AVFoundation state.
        if currentState == .processing {
            Task { @MainActor in
                guard self.voiceAssistant?.state == .processing else { return }
                self.voiceAssistant?.resetResponseTimeout()
            }
        }

        // PROCESSING→IDLE edge: agent finished a turn.
        // (1) Voice assistant TTS — existing behavior.
        // (2) APME turn-response capture — hands the response text to the
        //     collector, which persists it on the active turn, inline-classifies
        //     if needed, and fires a turn_judge eval for non-code categories.
        let wasProcessing = previousDaemonState == .processing
        previousDaemonState = currentState
        if wasProcessing && currentState == .idle {
            Task { @DaemonActor [weak self] in
                guard let self else { return }
                // Read `chat_response`, NOT `chat_end`. A turn's reply is only
                // ever written to a chat_response row; chat_end is emitted
                // exactly when there is no reply, and its `raw` is the literal
                // string "Completed · 2m 19s" — so the old lookup could only
                // ever hand the collector a duration label or nothing at all.
                // This is now a backstop: `appendClaudeCodeChatEnd` records the
                // response at the hook itself, where the text is already
                // session-scoped and the turn anchor is known. Re-recording the
                // same text is harmless (the trajectory event dedups on its
                // content hash and the turn column is idempotent).
                let lastEntry = await self.timelineStore.getLastEntry(type: "chat_response")
                let responseText = (lastEntry?.detail ?? lastEntry?.raw) ?? ""
                let chatEndTs = lastEntry?.ts
                await DaemonActor.run {
                    // APME: record the response even when voice assistant is inactive.
                    // `chatEndTs` lets the collector reject the late-callback
                    // race where a follow-up user_prompt_submit has already
                    // rotated the active turn to a fresh turn — without it,
                    // this response would clobber the wrong turn's record.
                    // `sessionId` scopes the write to the session that
                    // produced the chat_end — the global PROCESSING→IDLE
                    // edge fires for whichever session finished, and the
                    // sessionless fallback would attribute the text to the
                    // most recently opened session instead.
                    if !responseText.isEmpty {
                        self.apmeCollector?.setTurnResponse(responseText, sessionId: lastEntry?.sessionId, chatEndTs: chatEndTs)
                    }
                }
                // TTS is main-actor work; the APME write above is not.
                await MainActor.run {
                    guard self.voiceAssistant?.state == .processing else { return }
                    self.voiceAssistant?.handleResponse(responseText.isEmpty ? "완료했습니다." : responseText)
                }
            }
        }
    }

    // MARK: - Gateway Lifecycle

    private func connectGatewayAdapter() {
        // ISOLATION INVARIANT: the guard and the flag write below must stay in
        // one synchronous isolated region. Do NOT introduce an `await` between
        // them — a suspension there lets a second caller pass the guard before
        // the flag is set and connect a duplicate adapter. This is a plain
        // check-then-set, safe only because this function is synchronous.
        guard gatewayAdapter == nil, !gatewayConnecting else { return }
        gatewayConnecting = true
        DaemonLogger.shared.info("OpenClaw Gateway detected, connecting...")

        let adapter = OpenClawAdapter(trust: OpenClawGatewayTrust.saved())
        Task { [self] in
            await adapter.setOnEvent { [weak self] event in
                let box = SendableDict(event)
                Task { @DaemonActor in self?.handleGatewayEvent(box.value) }
            }
            await adapter.setOnConnectionChanged { [weak self] connected in
                Task { @DaemonActor in
                    if connected {
                        self?.cachedGatewayConnected = true
                        self?.gatewayConnectedAt = Date()
                        self?.cachedGatewayAuthStatus = "connected"
                        self?.cachedGatewayAuthRequestId = nil
                        self?.cachedGatewayAuthMessage = nil
                        DaemonLogger.shared.info("OpenClaw Gateway connected")
                        self?.hubDriver = .gateway
                        if self?.stateMachine.state == .disconnected {
                            _ = self?.stateMachine.transition(trigger: "session_start", source: .hook)
                        }
                        // APME: open a run for this Gateway connection
                        self?.apmeCollectorGateway?.handleHook(event: "session_start", data: [
                            "session_id": "openclaw-gateway",
                            "project_name": "OpenClaw",
                            "agent_type": "openclaw",
                        ])
                        self?.handleStateChanged()
                    } else {
                        self?.cachedGatewayConnected = false
                        self?.gatewayConnectedAt = nil
                        if self?.cachedGatewayAvailable == true, self?.cachedGatewayAuthStatus == "connected" {
                            // WebSocket dropped but Gateway TCP port is still open —
                            // adapter will reconnect internally with backoff. Show
                            // "reconnecting" instead of "Approve in Web UI" or
                            // "Not configured" so the user doesn't act on a false state.
                            self?.cachedGatewayAuthStatus = "reconnecting"
                        }
                        DaemonLogger.shared.info("OpenClaw Gateway disconnected")
                        await self?.logStream.stop()
                        self?.releaseHubForGatewayLoss(gatewayDrove: self?.hubDriver == .gateway)
                        self?.gatewaySessionState = "idle"
                        if self?.hubDriver == .gateway { self?.hubDriver = .none }
                        self?.gatewayCurrentTool = nil
                        // Pending approvals are Gateway-process state: a
                        // reconnect issues new ids, so a retained prompt would
                        // offer buttons that resolve to "unknown or expired".
                        self?.gatewayPendingApproval = nil
                        // APME: close the gateway run on disconnect
                        self?.apmeCollectorGateway?.handleHook(event: "session_end", data: [
                            "session_id": "openclaw-gateway",
                        ])
                        self?.handleStateChanged()
                    }
                }
            }
            await adapter.start()
            // Cache the locally-generated deviceId so state_update can carry
            // it even before the first successful handshake (which is when
            // pairing UI most needs to show the id). `currentDeviceId()` is
            // populated by `loadDeviceIdentity()` inside `start()`.
            let deviceId = await adapter.currentDeviceId()
            await DaemonActor.run {
                self.cachedGatewayDeviceId = deviceId
            }
            self.gatewayAdapter = adapter
            self.gatewayConnecting = false
        }
    }

    /// Bounce the OpenClaw Gateway adapter without restarting the entire
    /// daemon. Used after Settings changes that only affect the gateway client
    /// (shared token saved/cleared, pairing identity reset). The 5s gateway
    /// probe ticks past `gatewayAdapter == nil` and re-runs `connectGatewayAdapter`,
    /// so we only need to ensure a fresh adapter instance picks up the new
    /// keychain values. Crucially does NOT touch Claude/Codex session bridges,
    /// device modules, or the WS server.
    func reconnectGatewayAdapter() {
        if gatewayAdapter != nil {
            disconnectGatewayAdapter()
        }
        // Force the next probe tick to re-create the adapter even if its
        // cached availability hasn't changed.
        if cachedGatewayAvailable {
            connectGatewayAdapter()
        }
    }

    private func disconnectGatewayAdapter() {
        guard let adapter = gatewayAdapter else { return }
        DaemonLogger.shared.info("OpenClaw Gateway lost, cleaning up...")
        Task { await adapter.stop() }
        gatewayAdapter = nil
        cachedGatewayConnected = false
        gatewayConnectedAt = nil
        cachedGatewayAuthStatus = cachedGatewayAvailable ? "gateway_reachable" : "gateway_not_found"
        cachedGatewayAuthRequestId = nil
        cachedGatewayAuthMessage = nil
        // Read before `gatewaySessionState`'s didSet claims the driver slot.
        let gatewayDrove = hubDriver == .gateway
        gatewaySessionState = "idle"
        if hubDriver == .gateway { hubDriver = .none }
        gatewayCurrentTool = nil
        gatewayPendingApproval = nil
        // Note: gatewayModelName is intentionally preserved across brief disconnects
        // so the model row doesn't flash empty on reconnect.
        releaseHubForGatewayLoss(gatewayDrove: gatewayDrove)
        apmeCollectorGateway?.handleHook(event: "session_end", data: [
            "session_id": "openclaw-gateway",
        ])
        broadcastSessionsList()
        broadcastStateUpdate()
        broadcastUsage()
    }

    private func handleGatewayEvent(_ event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        switch type {
        case "gateway_activity":
            gatewaySessionState = gatewayPendingApproval != nil ? "awaiting_permission"
                : (event["busy"] as? Bool == true ? "processing" : "idle")
            if gatewaySessionState == "idle" { gatewayCurrentTool = nil }
            broadcastStateUpdate()
            broadcastSessionsList()
        case "gateway_chat":
            let chatPayload = event["payload"] as? [String: Any] ?? [:]
            let chatState = chatPayload["state"] as? String
            switch chatState {
            case "final", "aborted":
                gatewaySessionState = "idle"
                gatewayCurrentTool = nil
                // The approval is NOT cleared here: this link multiplexes many
                // runs, and one ending says nothing about another that is still
                // blocked. The adapter asks the Gateway and reports
                // `gateway_approval_abandoned` when the record is really gone.
                // APME: record response text → triggers inline classification + eval
                let response = chatPayload["response"] as? String ?? ""
                if !response.isEmpty {
                    apmeCollectorGateway?.setTurnResponse(
                        response, sessionId: "openclaw-gateway", source: "chat_final")
                }
            case "error":
                gatewaySessionState = "idle"
                gatewayCurrentTool = nil
            default:
                gatewaySessionState = "processing"
            }
            if let busy = event["busy"] as? Bool {
                gatewaySessionState = busy ? "processing" : "idle"
            }
            if gatewayPendingApproval != nil { gatewaySessionState = "awaiting_permission" }
            broadcastStateUpdate()
        case "gateway_session_message":
            guard (event["role"] as? String) == "assistant" else { break }
            let model = event["model"] as? String
            let provider = event["provider"] as? String
            apmeCollectorGateway?.updateTurnIdentity(
                modelId: model, provider: provider, sessionId: "openclaw-gateway")
            if let usage = event["usage"] as? [String: Any] {
                let input = (usage["input"] as? NSNumber)?.intValue ?? 0
                let output = (usage["output"] as? NSNumber)?.intValue ?? 0
                let cost = ((usage["cost"] as? [String: Any])?["total"] as? NSNumber)?.doubleValue
                if input > 0 || output > 0 || cost != nil {
                    apmeCollectorGateway?.addUsageIncrement(
                        inputTokens: input, outputTokens: output, costUsd: cost,
                        sessionId: "openclaw-gateway")
                }
            }
            if let response = event["response"] as? String, !response.isEmpty {
                apmeCollectorGateway?.setTurnResponse(
                    response, sessionId: "openclaw-gateway",
                    source: "session_message_projection")
            }
        case "gateway_approval":
            gatewaySessionState = "awaiting_permission"
            // `prompt` is the adapter's SSOT-parsed form. The old
            // `payload["tool"]` read was an invented field the Gateway never
            // sends, so the row showed PERMIT? with nothing on it.
            gatewayPendingApproval = event["prompt"] as? [String: Any]
            gatewayCurrentTool = (gatewayPendingApproval?["command"] as? String)
                .flatMap { $0.split(separator: " ").first.map(String.init) }
            broadcastStateUpdate()
            broadcastSessionsList()
        case "gateway_approval_abandoned":
            // The approval went away without a decision — expired, its run was
            // cancelled, or the link dropped. The Gateway emits no
            // `exec.approval.resolved` for those, and this daemon caches the
            // prompt (the Node one reads it live off the adapter), so without
            // this case the row keeps offering a PERM nobody can answer.
            // `idle`, never `processing`: nothing was allowed to run — unless
            // the other queue still holds one, in which case the row must stay
            // in attention and show it (`survivor`).
            if let survivor = event["survivor"] as? [String: Any] {
                gatewaySessionState = "awaiting_permission"
                gatewayPendingApproval = survivor
            } else {
                gatewaySessionState = "idle"
                gatewayPendingApproval = nil
            }
            gatewayCurrentTool = nil
            broadcastStateUpdate()
            broadcastSessionsList()
        case "gateway_approval_resolved":
            let resolvedPayload = event["payload"] as? [String: Any]
            let decision = resolvedPayload?["decision"] as? String
            // Only an allow resumes the turn. The decisions are allow-once /
            // allow-always / deny — testing for the string "deny" was right by
            // accident, but testing for allow (as the Node side did) was not.
            let allowed = ExecApprovalDecision(rawValue: decision ?? "")?.allowsExecution ?? false
            // A resolution closes ONE queue. If the other still holds an
            // approval the adapter passes it as `survivor`, and the row has to
            // stay in attention showing it rather than reporting the turn
            // resumed — see `survivingApprovalPrompt`.
            if let survivor = event["survivor"] as? [String: Any] {
                gatewaySessionState = "awaiting_permission"
                gatewayPendingApproval = survivor
            } else {
                gatewaySessionState = allowed ? "processing" : "idle"
                gatewayPendingApproval = nil
            }
            gatewayCurrentTool = nil
            broadcastStateUpdate()
            broadcastSessionsList()
        case "gateway_presence":
            break // Heartbeat
        case "gateway_auth":
            cachedGatewayAuthStatus = event["status"] as? String ?? cachedGatewayAuthStatus
            cachedGatewayAuthRequestId = event["requestId"] as? String
            cachedGatewayAuthMessage = event["message"] as? String
            if cachedGatewayAuthStatus != "connected" {
                cachedGatewayConnected = false
            }
            handleStateChanged()
        case "gateway_timeline_entry":
            if let entry = event["entry"] as? [String: Any] {
                appendGatewayTimelineEntry(entry)
                let entryType = entry["type"] as? String

                if entryType == "model_call" {
                    // session.message role=user → turn start: record prompt for APME
                    let prompt = (entry["detail"] as? String) ?? (entry["raw"] as? String) ?? ""
                    if !prompt.isEmpty {
                        apmeCollectorGateway?.handleHook(event: "user_prompt_submit", data: [
                            "session_id": "openclaw-gateway",
                            "prompt": prompt,
                        ])
                    }
                } else if entryType == "tool_exec", entry["liveProjection"] as? Bool != true {
                    // session.tool entries arrive via sessions.messages.subscribe.
                    // Routing + payload extraction lives in the static helper
                    // below so it stays unit-testable and so the start/end
                    // discrimination logic is in one explicit place. State
                    // machine bookkeeping (gatewayCurrentTool / processing
                    // transition) is the only handler-local concern left here.
                    let routed = Self.gatewayToolHookFromEntry(entry)
                    let toolName = routed.data["tool_name"] as? String ?? ""
                    if routed.event == "tool_end" {
                        if gatewayCurrentTool == toolName { gatewayCurrentTool = nil }
                    } else if entry["timelineHidden"] as? Bool != true {
                        gatewayCurrentTool = toolName
                        if gatewaySessionState == "idle" { gatewaySessionState = "processing" }
                    }
                    apmeCollectorGateway?.handleHook(event: routed.event, data: routed.data)
                    broadcastStateUpdate()
                }
            }
        case "gateway_health":
            // THREE answers, not two. This flag turns the OpenClaw creature
            // SICK and the topology LED red on every surface, and
            // `!(ok ?? false)` made a frame carrying no usable `ok`
            // indistinguishable from a failing one. `GatewayHealthRules` is
            // the Node SSOT's mirror (shared/gateway-health-vectors.json);
            // an unreadable frame RETAINS the previous value.
            let verdict = GatewayHealthRules.resolve(event["payload"] as? [String: Any])
            if verdict.known {
                let changed = verdict.hasError != cachedGatewayHasError
                cachedGatewayHasError = verdict.hasError
                if changed {
                    // Previously unlogged: a momentary sick crayfish left no
                    // trace, so the next report could only be guessed at.
                    DaemonLogger.shared.info(
                        "OpenClaw gateway health: \(verdict.hasError ? "ERROR" : "ok")"
                        + " (via \(verdict.reason)\(verdict.detail.map { ": \($0)" } ?? ""))")
                    handleStateChanged()
                }
            } else {
                DaemonLogger.shared.debug(
                    "Gateway",
                    "health frame carried no usable verdict (\(verdict.reason)) — keeping hasError=\(cachedGatewayHasError)")
            }
        case "model_catalog":
            // Gateway sends full model catalog — replace entirely (same as Node.js)
            if let models = event["models"] as? [[String: Any]] {
                let defaultModel = event["defaultModel"] as? String
                if let defaultModel, !defaultModel.isEmpty {
                    gatewayModelName = defaultModel
                }
                let catalogChanged = updateModelCatalog(from: models, source: "gateway", replaceExisting: true)
                if catalogChanged || defaultModel != nil {
                    broadcastStateUpdate()
                    broadcastUsage()
                }
            }
        case "gateway_model":
            // An explicit nil clears a catalog-order guess cached by an older
            // daemon build. The adapter only emits a value sourced from the
            // Gateway default metadata or the canonical main session.
            gatewayModelName = event["modelName"] as? String
            broadcastStateUpdate()
            broadcastUsage()
        default:
            break
        }
    }

    // MARK: - Relayed Events (from sibling timelines)

    private func handleRelayedEvent(_ event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        switch type {
        case "timeline_event":
            broadcastRaw(event)
        case "timeline_history":
            broadcastRaw(event)
        case "state_update":
            // Extract model catalog from sibling
            if let catalog = event["modelCatalog"] as? [[String: Any]] {
                updateModelCatalog(from: catalog, source: "sibling relay")
            }
        default:
            break
        }
    }

    static func normalizedModelCatalog(_ models: [[String: Any]]) -> [[String: Any]] {
        DashboardDataRules.canonicalizeModelCatalog(models)
    }

    static func mergedModelCatalog(existing: [[String: Any]], incoming: [[String: Any]]) -> [[String: Any]] {
        DashboardDataRules.mergedModelCatalog(existing: existing, incoming: incoming)
    }

    @discardableResult
    private func updateModelCatalog(from models: [[String: Any]], source: String, replaceExisting: Bool = false) -> Bool {
        let merged = replaceExisting
            ? Self.normalizedModelCatalog(models)
            : Self.mergedModelCatalog(existing: cachedModelCatalog, incoming: models)
        let changed = !(merged as NSArray).isEqual(cachedModelCatalog)
        guard changed else { return false }
        cachedModelCatalog = merged
        DaemonLogger.shared.debug("Daemon", "Model catalog updated from \(source): \(merged.count) models")
        broadcastStateUpdate()
        broadcastUsage()
        return true
    }

    // MARK: - Polling

    private func relayLocalRows() -> [[String: Any]] {
        pushedSessionsById.values.map { entry in
            var row = sessionToDict(entry)
            if let rid = codexHoldRequestBySession[entry.id], rid == entry.requestId { row["_relayHeldCodex"] = true }
            if let rid = pendingAskBySession[entry.id]?.gateRequestId {
                row["requestId"] = rid; row["_relayHeldAsk"] = true
            }
            return row
        }
    }

    private func startAllPolling() {
        let uplink = DaemonRelayUplink(instanceId: sessionId,
            snapshot: { [weak self] in
                guard let self else { return [] }
                return DaemonRelayRules.nativeSnapshot(
                    self.buildSessionsListEvent()["sessions"] as? [[String: Any]] ?? [],
                    current: self.relayLocalRows())
            },
            current: { [weak self] in
                guard let self else { return [] }
                return self.relayLocalRows()
            },
            exclude: { [weak self] in Set(self?.relayHub.rows().compactMap { $0["id"] as? String } ?? []) },
            execute: { [weak self] cmd in self?.handleCommand(cmd) })
        relayUplink = uplink
        relayPollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, !self.startupStopped else { return }
                await uplink.configure()
                guard !Task.isCancelled, !self.startupStopped else { return }
                self.relayHub.sweep()
                try? await Task.sleep(for: .milliseconds(DaemonRelayPolicy.RELAY_POLL_MS))
            }
        }
        githubCIPollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, !self.startupStopped else { return }
                await self.githubCI.syncConfiguration()
                guard !Task.isCancelled, !self.startupStopped else { return }
                let now = Date().timeIntervalSince1970
                let waits = self.ciWaits.entries(now: Self.wireEpochMs(now * 1000)).compactMap { sid, wait in
                    self.ciWaits.tokenFor(sid).map { (sid, $0, wait) }
                }
                let closed = self.githubCI.poll(waits, now: now) { [weak self] in self?.broadcastSessionsList() }
                for (sid, opened) in closed { self.ciWaits.closeHead(sid, openedAt: opened) }
                if !waits.isEmpty { self.broadcastSessionsList() }
                try? await Task.sleep(for: .seconds(GitHubCIPolicy.tickSeconds))
            }
        }
        // Stale hook-session eviction — 30s. See `lastHookAtByPushedSession`
        // and `pushedSessionStaleTTL` for rationale. Also doubles as the
        // cadence for expiring stale client_register cache entries
        // (Stream Deck plugin TTL) since both care about minute-scale
        // cleanup rather than immediate reaction.
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard let self else { break }
                self.recoverAbandonedAwaitingSessions()
                await self.evictStaleHookSessions()
                self.saveObservedSessions()
                self.settleStaleCodexProcessingSessions()
                // A lost background finish must not hold a creature working forever.
                let expiredTasks = self.externalTasks.sweep(now: Int64(Self.backgroundNowMs()))
                if !self.backgroundWork.reap(now: Self.backgroundNowMs()).isEmpty || expiredTasks { self.broadcastSessionsList() }
                await self.evictStaleClientRegistrations()
            }
        }

        // Serial status refresh — 5s. Pre-fetches the ESP32/Serial module's
        // async snapshot into `cachedSerialStatus` so the sync broadcast
        // path (`buildModuleHealthSync`) can emit full `connections`
        // payloads. Without this the Dashboard USB serial section stays
        // empty even with boards physically connected.
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self else { break }
                if let snap = await self.serialStatusSnapshot() {
                    await DaemonActor.run { self.cachedSerialStatus = snap }
                }
            }
        }

        // Explicit activity needs a shorter cadence than process/registry I/O.
        // Reads are coalesced off-actor under the user's read-only folder scope.
        antigravitySessionPollTask?.cancel()
        antigravitySessionPollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, !self.startupStopped else { break }
                let snapshot = await AntigravitySessionSettings.shared.read()
                guard !Task.isCancelled, !self.startupStopped else { break }
                if snapshot != self.antigravitySnapshot {
                    self.antigravitySnapshot = snapshot
                    self.rebuildAntigravityRows()
                    await self.syncAntigravityBackground()
                    self.broadcastSessionsList()
                }
                try? await Task.sleep(for: .milliseconds(AntigravityPolicy.activityPollMs))
            }
        }

        // Sessions — 10s (also self-heals daemon.json if deleted)
        sessionPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                guard !Task.isCancelled, let self, !self.startupStopped else { break }
                await self.refreshSessions()
                guard !Task.isCancelled, !self.startupStopped else { break }
                // Self-heal: re-write daemon.json if it was deleted externally
                // (bridge instances may remove it due to PID-check race conditions)
                // Preserve the instance identity and update its receipt too.
                // readDaemonInfo expires stamps after 24h, so a self-heal must
                // refresh the timestamp rather than repeatedly write an expired row.
                if self.registry.readDaemonInfo() == nil, let receipt = self.registeredDaemonInfo {
                    let info = DaemonInfo(
                        port: receipt.port, pid: receipt.pid,
                        startedAt: ISO8601DateFormatter().string(from: Date()),
                        httpPort: receipt.httpPort, instanceId: receipt.instanceId)
                    self.registeredDaemonInfo = info
                    self.registry.writeDaemonInfo(info)
                    DaemonLogger.shared.debug("Daemon", "Self-healed daemon.json (was deleted externally)")
                }
            }
        }

        // Usage — 60s
        usagePollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard let self, await self.wsServer.hasClients() else { continue }
                await self.fetchUsageRelayed()
            }
        }

        // Anthropic Admin API — 10 min. Independent from the subscription
        // usage poll above. Skipped entirely when the user hasn't pasted
        // an admin API key (common case for subscription users).
        adminApiPollTask = Task { [weak self] in
            // Initial kick right after startup so Settings preview shows
            // something without waiting the full interval.
            if AnthropicAdminApiClient.shared.hasKey() {
                await self?.refreshAdminApiUsage()
            }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.adminApiPollInterval))
                guard let self else { break }
                guard AnthropicAdminApiClient.shared.hasKey() else { continue }
                guard await self.wsServer.hasClients() else { continue }
                await self.refreshAdminApiUsage()
            }
        }

        // z.ai GLM Coding Plan — provider-account poll (#348). No-ops with no
        // key pasted; independent of every harness that might use the plan.
        // Key availability is read OFF the actor: a Keychain ACL prompt must
        // never gate daemon startup (it wedged /health on the first signed
        // relaunch — the SettingsScreen Keychain trap, daemon-side).
        zaiUsagePollTask = Task { [weak self] in
            await self?.refreshZaiUsage()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Self.zaiUsagePollInterval))
                guard !Task.isCancelled, let self else { break }
                guard await self.wsServer.hasClients() else { continue }
                await self.refreshZaiUsage()
            }
        }

        // Ollama — dynamic interval (5s base, exponential backoff up to 5m
        // when the service is absent). See probeOllama() for the backoff
        // state machine.
        ollamaPollTask = Task { [weak self] in
            while !Task.isCancelled {
                let interval = await DaemonActor.run { self?.ollamaNextInterval ?? 5 }
                try? await Task.sleep(for: .seconds(interval))
                guard let self, await self.wsServer.hasClients() else { continue }
                await self.probeOllama()
            }
        }

        // MLX — dynamic interval, same backoff pattern as ollama.
        mlxPollTask = Task { [weak self] in
            while !Task.isCancelled {
                let interval = await DaemonActor.run { self?.mlxNextInterval ?? 5 }
                try? await Task.sleep(for: .seconds(interval))
                guard let self, await self.wsServer.hasClients() else { continue }
                await self.probeMLX()
            }
        }

        // Judge backend probe — 30s periodic, slowed to 120s when no WS
        // clients are connected. The probe result only feeds dashboard UI
        // (Settings pill + state event fields); APME resolves its judge
        // backend per-eval independently, so a slower idle cadence costs
        // nothing but staleness nobody is looking at.
        judgeBackendPollTask = Task { [weak self] in
            // Initial probe on startup
            if let initial = await self?.probeJudgeBackend() {
                await DaemonActor.run { self?.cachedJudgeBackendStatus = initial }
            }
            while !Task.isCancelled {
                let hasClients = await self?.wsServer.hasClients() ?? false
                try? await Task.sleep(for: .seconds(hasClients ? 30 : 120))
                guard let self else { break }
                let fresh = await self.probeJudgeBackend()
                await DaemonActor.run {
                    let previous = self.cachedJudgeBackendStatus
                    self.cachedJudgeBackendStatus = fresh
                    // Compare key fields for change detection
                    let previousStatus = previous?.status
                    let previousModel = previous?.model
                    let freshStatus = fresh.status
                    let freshModel = fresh.model
                    if previousStatus != freshStatus || previousModel != freshModel {
                        self.broadcastStateUpdate()
                    }
                }
            }
        }

        // Gateway probe — 5s with hysteresis
        // A single TCP miss does NOT trigger disconnect — transient network
        // glitches (< 10s) are invisible to the user. Only 2+ consecutive
        // failures (≈10s of confirmed unavailability) cause a state change.
        gatewayPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self else { break }
                let available = await self.gatewayProbe.isAvailable

                if available {
                    self.gatewayProbeFailCount = 0
                    let wasUnavailable = !self.cachedGatewayAvailable
                    self.cachedGatewayAvailable = true
                    if self.cachedGatewayAuthStatus == "gateway_not_found" {
                        self.cachedGatewayAuthStatus = "gateway_reachable"
                    }
                    if self.gatewayAdapter == nil {
                        self.connectGatewayAdapter()
                    }
                    if wasUnavailable { self.broadcastStateUpdate() }
                } else {
                    self.gatewayProbeFailCount += 1
                    if self.gatewayProbeFailCount >= Self.gatewayProbeDisconnectThreshold {
                        // Confirmed unavailable: flip state and disconnect
                        let wasAvailable = self.cachedGatewayAvailable
                        self.cachedGatewayAvailable = false
                        self.cachedGatewayAuthStatus = "gateway_not_found"
                        self.cachedGatewayAuthRequestId = nil
                        self.cachedGatewayAuthMessage = nil
                        if self.gatewayAdapter != nil { self.disconnectGatewayAdapter() }
                        if wasAvailable { self.broadcastStateUpdate() }
                    }
                    // First miss: silently wait. Adapter handles WebSocket reconnect internally.
                }
            }
        }
        Task { await gatewayProbe.start() }

        // Gateway health — 30s
        gatewayHealthTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard let self else { break }
                if let adapterHealth = await self.gatewayAdapter?.fetchHealthHasError() {
                    if adapterHealth != self.cachedGatewayHasError {
                        self.cachedGatewayHasError = adapterHealth
                        self.broadcastStateUpdate()
                    }
                } else if !self.cachedGatewayAvailable && self.cachedGatewayHasError {
                    self.cachedGatewayHasError = false
                    self.broadcastStateUpdate()
                }
            }
        }

        // APME eval loop — 30s, mirrors bridge/src/daemon-server.ts:951-990
        // Picks up runs that closed without eval, computes outcome on closed
        // runs, classifies stragglers, and backfills turn outcomes for
        // code-category turns that never go through turn_judge.
        apmeEvalTimerTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard let self else { break }
                await self.apmeEvalTick()
            }
        }

        // Antigravity — 15s (local SQLite read for plan/credit status),
        // slowed to 60s when no WS clients are connected: the status only
        // feeds the dashboard Subscriptions footer, and the broadcast below
        // is change-gated anyway.
        cachedAntigravityStatus = usageAPI.antigravityStatus
        antigravityPollTask = Task { [weak self] in
            while !Task.isCancelled {
                let hasClients = await self?.wsServer.hasClients() ?? false
                try? await Task.sleep(for: .seconds(hasClients ? 15 : 60))
                guard let self else { break }
                let next = self.usageAPI.antigravityStatus
                let changed: Bool
                if let prev = self.cachedAntigravityStatus, let next {
                    changed = prev.planName != next.planName
                        || prev.availableCredits != next.availableCredits
                        || prev.minimumCreditAmountForUsage != next.minimumCreditAmountForUsage
                        || prev.subscriptionActiveUntil != next.subscriptionActiveUntil
                } else {
                    changed = (self.cachedAntigravityStatus == nil) != (next == nil)
                }
                self.cachedAntigravityStatus = next
                if changed { self.broadcastStateUpdate() }
            }
        }

        // Usage tick — 5s (for session duration display + stale TTL)
        usageTickTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                // USB displays also consume this snapshot when no WS client exists.
                guard let self else { return }
                // TTL: keep last good cache, but mark it stale after 10 minutes.
                // Retain diagnostic data; stale quota is omitted from display frames.
                if self.cachedApiUsage != nil,
                   self.lastApiFetchTime != .distantPast,
                   Date().timeIntervalSince(self.lastApiFetchTime) > Self.usageStaleTTL {
                    if !self.apiUsageStale {
                        DaemonLogger.shared.debug("Daemon", "API usage cache expired, keeping last good values as stale")
                        self.apiUsageStale = true
                    }
                }
                await self.codexAccountUsage.refresh(credential: self.usageAPI.codexUsageCredential())
                self.broadcastUsage()
            }
        }
    }

    // MARK: - Sessions

    private func antigravityObservationResponse() -> HTTPServer.HTTPResponse {
        var snapshot = antigravitySnapshot
        if !AntigravitySessionSettings.accessGate.accepts(snapshot.grantRevision) { snapshot = AntigravityScan(reason: "not_configured") }
        // Do not expose transcript copy or filesystem paths through diagnostics.
        snapshot.projects = [:]
        for index in snapshot.observations.indices {
            let observation = snapshot.observations[index]
            if observation.status == "known", !observation.isAdmissible(nowMs: Int64(Date().timeIntervalSince1970 * 1000)) {
                snapshot.observations[index].status = "stale"
                snapshot.observations[index].reason = observation.state == "processing" ? "unconfirmed_work" : "history"
                snapshot.observations[index].state = nil
            }
            snapshot.observations[index].goal = nil; snapshot.observations[index].model = nil
            snapshot.observations[index].currentTask = nil
        }
        return HTTPServer.HTTPResponse(status: 200, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"],
                                       body: try? JSONEncoder().encode(snapshot))
    }

    /// Reapply the most recent independent activity snapshot after a slower
    /// registry/provider refresh. That refresh never overwrites this source.
    private func rebuildAntigravityRows() {
        let base = cachedSessionStorage.filter { !antigravityNativeIDs.contains($0.id) || pushedSessionsById[$0.id] != nil }
        let represented = Set(base.filter { $0.agentType == "antigravity" }.map { ObservedAgentRules.rawSessionId($0.id) })
        let rows = AntigravitySessionSettings.accessGate.accepts(antigravitySnapshot.grantRevision)
            ? Self.antigravityRows(antigravitySnapshot, excluding: represented, nowMs: Int64(Date().timeIntervalSince1970 * 1000)) : []
        antigravityNativeIDs = Set(rows.map(\.id))
        sessionOrderStore.noteSeen(ids: rows.map(\.id))
        cachedSessions = DashboardDataRules.sortSessions(base + rows.map { sessionOrderStore.apply(to: $0) })
    }

    /// Antigravity pushes no hooks: its background commands come from the
    /// transcript, into the same background-work and CI-wait trackers the hook
    /// agents feed. Mirrors Node's `AntigravityBackgroundFeed`.
    private func syncAntigravityBackground() async {
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let authorized = AntigravitySessionSettings.accessGate.accepts(antigravitySnapshot.grantRevision)
        var tasksBySession: [String: [AntigravityBackgroundTask]] = [:]
        if authorized {
            for observed in antigravitySnapshot.known where observed.isAdmissible(nowMs: nowMs) {
                if let tasks = observed.backgroundTasks, !tasks.isEmpty { tasksBySession[observed.conversationId] = tasks }
            }
        }
        let now = Self.wireEpochMs(Double(nowMs))
        for sid in Set(antigravityBackgroundKnown.keys).union(tasksBySession.keys) {
            let tasks = tasksBySession[sid] ?? []
            let before = antigravityBackgroundKnown[sid]
            if before == nil && tasks.isEmpty { continue }
            var after: [String: Int?] = [:]
            backgroundWork.snapshot(sid, items: tasks.map(\.id), now: Double(nowMs), noun: "task", staleMs: .some(nil), kind: "process")
            for task in tasks {
                if let known = before?[task.id] { after[task.id] = known; continue }
                let tokens = Set(ciWaits.waitsFor(sid, now: now).map(\.token))
                if let command = task.command {
                    _ = ciWaits.note(sid, event: "tool_start", json: ["tool_name": "bash", "tool_use_id": task.id,
                        "tool_input": ["command": command, "run_in_background": true]], now: now)
                }
                after[task.id] = .some(ciWaits.waitsFor(sid, now: now).first { !tokens.contains($0.token) }?.token)
            }
            for (id, token) in before ?? [:] where after[id] == nil {
                guard let token = token, ciWaits.waitsFor(sid, now: now).contains(where: { $0.token == token }) else { continue }
                if ciWaits.tokenFor(sid) == token, let head = ciWaits.snapshot(sid, now: now),
                   ["passed", "failed"].contains(githubCI.projection(head, sid: sid, token: token, now: Double(nowMs) / 1000)["phase"] as? String ?? "") {
                    continue
                }
                _ = ciWaits.note(sid, event: "tool_failure", json: ["tool_use_id": id], now: now)
                var entry = DaemonTimelineEntry(ts: Double(now), type: "scheduled", raw: "CI watcher ended · result unconfirmed",
                    detail: nil, approvalId: nil, status: nil, agentType: "antigravity", repeatCount: nil, automated: nil)
                entry.sessionId = sid
                entry.summaryKind = "none"
                if await timelineStore.add(entry, bypassSuppression: true) {
                    broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)])
                }
            }
            if after.isEmpty { antigravityBackgroundKnown.removeValue(forKey: sid) } else { antigravityBackgroundKnown[sid] = after }
        }
    }

    nonisolated static func antigravityRows(_ snapshot: AntigravityScan, excluding: Set<String>, nowMs: Int64) -> [DaemonSessionEntry] {
        snapshot.known.filter { $0.isAdmissible(nowMs: nowMs) && !excluding.contains($0.conversationId) }.compactMap { observed in
            guard let started = observed.startedAtISO, let state = observed.state else { return nil }
            var row = DaemonSessionEntry(id: "observed:antigravity:\(observed.conversationId)", port: 0, pid: 0,
                projectName: snapshot.projects[observed.conversationId] ?? "Antigravity", agentType: "antigravity", startedAt: started)
            row.state = state; row.modelName = observed.model; row.currentTool = observed.currentTask; row.controlMode = "observed"
            return row
        }
    }

    private func refreshSessions() async {
        guard !startupStopped else { return }
        settleStaleCodexProcessingSessions(broadcast: false)

        // Pull filesystem-registered sessions (our own group container) first.
        let registryEntries = await registry.listActiveAndReachable().filter { $0.id != sessionId }
        guard !startupStopped, !Task.isCancelled else { return }

        // Merge with push-registered sessions (CLI bridges over WS). Pushed
        // sessions are authoritative for App Store builds because Swift
        // can't read `~/.agentdeck/sessions.json`.
        var merged = registryEntries
        let knownIds = Set(merged.map { $0.id })
        for (_, pushed) in pushedSessionsById where !knownIds.contains(pushed.id) {
            merged.append(pushed)
        }
        // What this pass saw. Everything below the next `await` is decided
        // against these, while hooks keep changing `pushedSessionsById`.
        let snapshotPushedIds = Set(pushedSessionsById.keys).subtracting(knownIds)

        // Desktop Codex used to have a process observer here
        // (LocalCodexAppObserver). It guarded on "Codex.app/Contents/Resources"
        // while the shipped bundle is ChatGPT.app, so in its whole life it
        // matched zero processes and produced zero rows — and reviving it
        // would double-report sessions the lifecycle hooks already push,
        // because its kernel.js --session-id has no mapping to the rollout
        // uuid the hook rows are keyed by. Desktop detection rides the hook
        // path instead: codexObservedAgentType reads the rollout head's
        // session_meta.originator, the same fact the Node daemon labels from.
        let hasCodexAppSession = merged.contains { entry in
            entry.agentType == Self.codexAppAgentType
                && entry.id != Self.codexAnonymousOtelSessionId
        }
        if hasCodexAppSession,
           pushedSessionsById[Self.codexAnonymousOtelSessionId] != nil {
            purgeCodexSessionState(Self.codexAnonymousOtelSessionId)
            merged.removeAll { $0.id == Self.codexAnonymousOtelSessionId }
        }

        guard !startupStopped else { return }

        // Kiro is observed the same way, and for a stronger reason: it emits no
        // hooks at all, so without this it is invisible to an App-Store-only
        // install. A hook-pushed Kiro row (Kiro IDE does fire the standalone
        // hooks; CLI chat does not) still wins — observation only fills gaps.
        let kiroSnapshot = LocalKiroObserver.observe()
        let observedKiroSessions = LocalKiroObserver.collect(observed: kiroSnapshot)
        if observedKiroSessions.isEmpty { _ = kiroTimelineFeed.pump([], observed: []) }
        let currentKiroIds = Set(observedKiroSessions.map { ObservedAgentRules.rawSessionId($0.id) })
        for sessionId in kiroApmeSessions.subtracting(currentKiroIds) {
            apmeCollectorKiro?.handleHook(event: "session_end", data: [
                "session_id": sessionId,
                "agent_type": "kiro-cli",
            ])
            kiroApmeSessions.remove(sessionId)
            kiroApmeResponseBySession.removeValue(forKey: sessionId)
        }
        if !observedKiroSessions.isEmpty {
            let projectBySession = Dictionary(uniqueKeysWithValues: observedKiroSessions.map {
                (ObservedAgentRules.rawSessionId($0.id), $0.projectName)
            })
            let idsAfterCodex = Set(merged.filter { $0.agentType == "kiro-cli" }.map { ObservedAgentRules.rawSessionId($0.id) })
            for observed in observedKiroSessions where !idsAfterCodex.contains(ObservedAgentRules.rawSessionId(observed.id)) {
                merged.append(observed)
            }
            for row in kiroTimelineFeed.pump(observedKiroSessions.map(\.id), observed: kiroSnapshot) {
                ingestObservedKiroActivity(row, projectName: row.sessionId.flatMap { projectBySession[$0] })
                await timelineStore.add(row)
                // Storing is not showing. Every other producer here pairs the
                // store with a `timeline_event` push, and without it the rows
                // exist but no connected client learns of them until it
                // reconnects and re-reads the history — which is exactly how
                // this looked on screen: the WS history carried the Kiro rows
                // while the live strip stayed on the previous entry.
                broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(row)])
            }
        }

        let enriched = await enrichSessionsWithState(merged)
        guard !startupStopped, !Task.isCancelled else { return }
        guard !startupStopped else { return }

        // Order-pin overlay (#273), applied before fold+sort like the Node
        // enricher: observed rows without their own weight pick up the stored
        // pin, and the ids seen this pass advance the pins' liveness clock
        // (lastSeenAt → TTL GC). Managed/remote rows keep their pushed weight.
        let pinnedEnriched = enriched.map { sessionOrderStore.apply(to: $0) }
        sessionOrderStore.noteSeen(ids: pinnedEnriched.filter { $0.controlMode == "observed" }.map(\.id))

        // Prune pushed sessions whose /health probe failed repeatedly — the
        // bridge is gone. `enrichSessionsWithState` leaves `state = nil` when
        // the probe errors; we catch those and drop the local push entry.
        //
        // Decided against the CURRENT rows, not the snapshot: hooks ran while
        // this pass was suspended in the awaits above (#545).
        let selfPort = Int(self.port)
        let reconciled = Self.reconcileRefreshedSessions(
            refreshed: pinnedEnriched,
            registryIds: knownIds,
            snapshotPushedIds: snapshotPushedIds,
            probedIds: Set(merged.filter { $0.port > 0 && $0.port != selfPort }.map(\.id)),
            livePushed: pushedSessionsById.mapValues { sessionOrderStore.apply(to: $0) }
        )
        for id in reconciled.prune {
            DaemonLogger.shared.debug("Daemon", "Pruning stale pushed session \(id)")
            pushedSessionsById.removeValue(forKey: id)
            codexProcessingTouchedAtBySession.removeValue(forKey: id)
        }
        if !reconciled.prune.isEmpty { settleHubIfRosterEmpty() }

        cachedSessions = DashboardDataRules.sortSessions(reconciled.sessions)
        rebuildAntigravityRows()
        broadcastSessionsList()
    }

    /// Feed only rows already admitted by KiroTimelineFeed's watermark. This
    /// preserves its "latest turn on first sighting, then new rows only"
    /// contract and avoids replaying transcript history into APME.
    private func ingestObservedKiroActivity(_ row: DaemonTimelineEntry, projectName: String?) {
        guard let collector = apmeCollectorKiro,
              let sessionId = row.sessionId, !sessionId.isEmpty else { return }
        let text = (row.detail?.isEmpty == false ? row.detail : row.raw) ?? ""
        switch row.type {
        case "chat_start":
            kiroApmeSessions.insert(sessionId)
            kiroApmeResponseBySession.removeValue(forKey: sessionId)
            collector.handleHook(event: "user_prompt_submit", data: [
                "session_id": sessionId,
                "agent_type": "kiro-cli",
                "project_name": projectName ?? "Kiro",
                "prompt": text,
            ])
        case "chat_response":
            guard kiroApmeSessions.contains(sessionId) else { return }
            let response = [kiroApmeResponseBySession[sessionId], text]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
            kiroApmeResponseBySession[sessionId] = response
            collector.setTurnResponse(response, sessionId: sessionId)
            collector.handleHook(event: "stop", data: [
                "session_id": sessionId,
                "agent_type": "kiro-cli",
            ])
        default:
            break
        }
    }

    private func enrichSessionsWithState(_ sessions: [DaemonSessionEntry]) async -> [DaemonSessionEntry] {
        // Hook-synthesized sessions share this daemon's port, so probing
        // `/health` would loop back to us and every entry would end up
        // carrying our *global* stateMachine.state — which makes every
        // creature mirror the most recently active session and fire
        // "idle" on another session's Stop. Skip the self-probe; the
        // per-session state we set in handleHookEvent is already right.
        let selfPort = Int(self.port)
        return await withTaskGroup(of: DaemonSessionEntry.self) { group in
            for session in sessions {
                group.addTask {
                    var s = session
                    guard session.port > 0 else { return s }
                    guard session.port != selfPort else { return s }
                    if let health = await SessionRegistry.shared.probeDaemonHealth(port: session.port) {
                        s.agentType = health["agentType"] as? String ?? s.agentType
                        s.state = health["state"] as? String
                        s.modelName = health["modelName"] as? String
                        s.effortLevel = health["effortLevel"] as? String
                        s.currentTool = health["currentTool"] as? String
                        s.navigable = health["navigable"] as? Bool
                        s.question = health["question"] as? String
                        if let rawOptions = health["options"] as? [[String: Any]] {
                            s.options = rawOptions.map { option in
                                option.mapValues(AnyCodable.init)
                            }
                        } else {
                            s.options = nil
                        }
                    }
                    return s
                }
            }
            var result: [DaemonSessionEntry] = []
            for await session in group { result.append(session) }
            return result
        }
    }

    private func broadcastSessionsList() {
        // Broadcast unconditionally — late joiners (recovered ESP32, newly
        // connecting Android / SD plugin / iOS clients that don't ride the
        // WS connect handshake) need every emit to land or they end up
        // showing a stale or empty list. Fingerprint dedupe was added to
        // protect serial writers from sub-second storms, but
        // `ESP32Serial.write` now absorbs that pressure via EAGAIN-tolerant
        // retry (DEVELOPMENT_LOG 2026-05-10), so the dedupe was redundant
        // and locked recovered boards out.
        lastSessionsListBroadcastAt = Date()
        pendingSessionsListFlushTask?.cancel()
        pendingSessionsListFlushTask = nil
        let event = buildSessionsListEvent()
        // Cache for the serial on-connect snapshot + heartbeat re-sync so a
        // board that (re)connects during a quiet window still gets the roster.
        serialEventSnapshot.setSessionsEvent(event)
        broadcastRaw(event)
    }

    /// Debounced sessions_list broadcast for high-frequency cosmetic updates
    /// (currentTool set/clear at every tool boundary). Mirrors the Node hub's
    /// `maybeBroadcastSessionsList` 2 s window (bridge/src/bridge-core.ts:572)
    /// and adds a trailing flush so the LAST update always lands — devices and
    /// late joiners rely on the settled state being broadcast eventually.
    /// State / question transitions must call `broadcastSessionsList()`
    /// directly instead.
    private func scheduleSessionsListBroadcast() {
        let now = Date()
        let elapsed = now.timeIntervalSince(lastSessionsListBroadcastAt)
        if elapsed >= Self.sessionsListDebounceSeconds {
            broadcastSessionsList()
            return
        }
        guard pendingSessionsListFlushTask == nil else { return }
        let delay = Self.sessionsListDebounceSeconds - elapsed
        pendingSessionsListFlushTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.pendingSessionsListFlushTask = nil
            self.broadcastSessionsList()
        }
    }

    /// Debounced `broadcastStateUpdate()` for volunteer-roster churn (WiFi
    /// ESP32 connect/disconnect). Fires immediately when the last broadcast
    /// is older than the window, else schedules one trailing flush so a burst
    /// collapses into a single full-state broadcast. State / question
    /// transitions must keep calling `broadcastStateUpdate()` directly.
    private func scheduleStateBroadcast() {
        let now = Date()
        let elapsed = now.timeIntervalSince(lastStateBroadcastAt)
        if elapsed >= Self.stateBroadcastCoalesceSeconds {
            broadcastStateUpdate()
            return
        }
        guard pendingStateBroadcastTask == nil else { return }
        let delay = Self.stateBroadcastCoalesceSeconds - elapsed
        pendingStateBroadcastTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.pendingStateBroadcastTask = nil
            self.broadcastStateUpdate()
        }
    }

    /// Stable identity for a WiFi ESP32 board across reconnects: a board
    /// reopens its socket with a fresh connection id every few seconds, but
    /// the board+ip pair is durable. Used to flap-damp the roster.
    private func wifiEsp32Identity(board: String, ip: String?) -> String {
        "\(board)|\(ip ?? "")"
    }

    /// True when some live WS connection still holds this board+ip identity.
    private func wifiEsp32IdentityPresent(_ key: String) -> Bool {
        for reg in cachedWifiEsp32.values {
            for d in reg.devices {
                let board = d["board"] as? String ?? ""
                let ip = d["ip"] as? String
                if wifiEsp32Identity(board: board, ip: ip) == key { return true }
            }
        }
        return false
    }

    private func buildSessionsListEvent() -> [String: Any] {
        var sessions = DashboardDataRules.sortSessions(cachedSessions.map { sessionOrderStore.apply(to: $0) }).map { sessionToDict($0) }
        // Inject virtual OpenClaw session iff Gateway is authenticated. SSOT:
        // DashboardDataRules.isOpenClawSessionActive (mirror of
        // shared/src/session-utils.ts). Identical predicate to the Node bridge.
        if DashboardDataRules.isOpenClawSessionActive(gatewayConnected: cachedGatewayConnected) {
            if !DashboardDataRules.hasOpenClawSession(sessions)
                && !sessions.contains(where: { ($0["id"] as? String) == "openclaw-gateway" }) {
                // Only authenticated Gateway connections should materialize as
                // a virtual OpenClaw session. Reachability/auth failures stay
                // in the topology/status rows so the terrarium does not render
                // a crayfish that looks like an active integration.
                var gatewaySession: [String: Any] = [
                    "id": "openclaw-gateway", "port": 18789,
                    "projectName": "OpenClaw", "agentType": "openclaw",
                    "alive": true, "state": gatewaySessionState,
                ]
                // Emit `startedAt` only when we have a real connect timestamp.
                // Previously this slot held a 1970-epoch placeholder, which the
                // menubar's relative-time chip rendered as "20582d".
                if let connectedAt = gatewayConnectedAt {
                    gatewaySession["startedAt"] = ISO8601DateFormatter().string(from: connectedAt)
                }
                if let tool = gatewayCurrentTool { gatewaySession["currentTool"] = tool }
                if let modelName = gatewayModelName { gatewaySession["modelName"] = modelName }
                // The exec approval the Gateway is blocked on. Every deck reads
                // its option cells off the session row and only falls back to
                // the dead-end "PERMIT? / answer in terminal" tile when they are
                // absent — and this row never carried them, while the Gateway
                // session has no terminal to answer in.
                if let prompt = gatewayPendingApproval {
                    gatewaySession["promptInstanceId"] = prompt["promptInstanceId"]
                    gatewaySession["question"] = prompt["question"]
                    gatewaySession["questionSummary"] = prompt["summary"]
                    // The question is the command; `questionDetail` is what makes
                    // it a decision — the policy reason approval was demanded,
                    // the cwd, and WHICH OpenClaw session asked. Parsed all along
                    // and dropped here, so a deck asked the user to approve a
                    // bare `sed -n` with no reason attached. Mirror of the Node
                    // injector (`bridge/src/openclaw-session.ts`).
                    let detailLines = ((prompt["detail"] as? String)?
                        .split(separator: "\n").map(String.init) ?? [])
                        + ((prompt["sessionKey"] as? String).map { ["session: \($0)"] } ?? [])
                    let questionDetail = detailLines
                        .map { $0.trimmingCharacters(in: .whitespaces) }
                        .filter { !$0.isEmpty }
                        .joined(separator: "\n")
                    if !questionDetail.isEmpty { gatewaySession["questionDetail"] = questionDetail }
                    gatewaySession["options"] = prompt["options"]
                    gatewaySession["promptType"] = "yes_no_always"
                    // The daemon can deliver this answer over the Gateway RPC,
                    // so the cells are live rather than display-only.
                    gatewaySession["liveAnswerable"] = true
                }
                // The virtual row bypasses sessionToDict, so attach the REVIEW
                // badge here too — without it the deck never shows REVIEWING /
                // the verdict for OpenClaw reviews.
                if let badge = reviewBadge(for: "openclaw-gateway") {
                    gatewaySession["reviewStatus"] = badge.status
                    if let risk = badge.risk { gatewaySession["reviewRisk"] = risk }
                    if let findings = badge.findings { gatewaySession["reviewFindings"] = findings }
                }
                sessions.append(gatewaySession)
            }
        }
        let localIds = Set(sessions.compactMap { $0["id"] as? String })
        sessions += relayHub.rows().filter { row in
            guard let id = row["id"] as? String else { return false }; return !localIds.contains(id)
        }
        sessions = DashboardDataRules.foldCodexSessionPayloadsForDisplay(sessions)
        sessions = DashboardDataRules.sortSessionPayloads(sessions)
        // Attach the daemon-computed latest milestone (TIMELINE parity) so
        // glance surfaces (IPS10 cards) can render "HH:MM task • text" without
        // depending on their tiny reboot-empty on-device timeline ring.
        // Dashboards have the full timeline and simply ignore these.
        sessions = sessions.map { s in
            var s = s
            // No Claude home-directory grant. Explicitly retire a previous
            // Node hint after promotion; preserve any relayed producer hint.
            if s["displayName"] == nil { s["displayName"] = "" }
            guard let sid = s["id"] as? String, let m = latestMilestoneBySession[sid] else { return s }
            s["lastEventText"] = m["text"]
            if let task = m["task"] { s["lastEventTask"] = task }
            if let hm = m["hm"] { s["lastEventHm"] = hm }
            return s
        }
        var event: [String: Any] = ["type": "sessions_list", "sessions": sessions, "dot": NSNull(),
                                    "assistants": assistantRegistry.snapshot.map { $0.wire() }]
        let tasks = externalTasks.snapshot
        if !tasks.isEmpty { event["externalTasks"] = ["version": 1, "items": tasks.map { $0.wire() }] as [String: Any] }
        #if AGENTDECK_DOT_PREVIEW
        event["dot"] = DotHost.shared.deckSnapshot() as Any? ?? NSNull()
        #endif
        return event
    }

    // MARK: - Usage (3-tier relay)

    private struct ClaudeStatuslineIngest {
        let applied: Bool
        let broadcast: Bool
    }

    /// A valid status-line document proves delivery, not current account quota.
    /// Keep the endpoint for installed integrations and diagnostics, but never
    /// promote its windows, counters or receipt time into usage/billing state.
    private func ingestClaudeStatusline(_ body: Data) -> ClaudeStatuslineIngest {
        let nowMs = Date().timeIntervalSince1970 * 1000
        guard let payload = try? JSONSerialization.jsonObject(with: body),
              let reading = ClaudeStatuslineRules.parse(payload, receivedAtMs: nowMs) else {
            return ClaudeStatuslineIngest(applied: false, broadcast: false)
        }
        claudeStatuslineReceipt = (reading.receivedAtMs, reading.sessionId)
        return ClaudeStatuslineIngest(applied: false, broadcast: false)
    }

    /// `/health.claudeUsage`: receipt age diagnoses integration delivery only.
    /// `statuslineLive` stays false because status-line quota is not displayed.
    /// A tuple of Sendable values so the nonisolated `/health` closure can
    /// carry it across the actor hop.
    func claudeUsageHealth() -> (source: String?, receivedAtMs: Int?, age: String, session: String?, lastOAuthFamilyMs: Int?, live: Bool) {
        let nowMs = Date().timeIntervalSince1970 * 1000
        let age: String
        switch ClaudeStatuslineRules.age(receivedAtMs: claudeStatuslineReceipt?.receivedAtMs, nowMs: nowMs) {
        case .fresh: age = "fresh"
        case .aged: age = "aged"
        case .unknown: age = "unknown"
        }
        let lastOAuth: Int? = lastOAuthFamilyFetchTime == .distantPast
            ? nil : Self.wireEpochMs(lastOAuthFamilyFetchTime.timeIntervalSince1970 * 1000)
        return (
            claudeUsageSource,
            claudeStatuslineReceipt.map { Self.wireEpochMs($0.receivedAtMs) },
            age,
            claudeStatuslineReceipt?.sessionId,
            lastOAuth,
            false
        )
    }

    private func foldOAuthFamilyReading(_ reading: ApiUsageData, source: String) -> ApiUsageData {
        // Keep the source capture time: a stale sibling cache is not a fresh
        // account observation. Successful newer account reads replace all windows.
        if !reading.stale, let fetchedAt = reading.fetchedAt, fetchedAt > 0,
           fetchedAt >= lastOAuthFamilyFetchTime.timeIntervalSince1970 {
            lastOAuthFamilyFetchTime = Date(timeIntervalSince1970: fetchedAt)
        }
        if let current = cachedApiUsage,
           ClaudeStatuslineRules.preserveUsageOnOAuth(
            currentFetchedAt: lastApiFetchTime.timeIntervalSince1970,
            nextFetchedAt: reading.fetchedAt ?? 0,
            fresh: !reading.stale, statuslineLive: false) {
            return current
        }
        claudeUsageSource = source
        return reading
    }

    /// Apply a timestamped account reading without changing its observation
    /// time. Also used by route integration tests without starting the pollers.
    func applyOAuthFamilyReading(_ reading: ApiUsageData, source: String) {
        cachedApiUsage = foldOAuthFamilyReading(reading, source: source)
        if let fetchedAt = cachedApiUsage?.fetchedAt {
            lastApiFetchTime = Date(timeIntervalSince1970: fetchedAt)
            apiUsageStale = cachedApiUsage?.stale ?? false
        } else {
            // Unknown age is never made fresh at receipt.
            apiUsageStale = true
        }
        apiUsagePreAdjusted = false
    }

    private func fetchUsageRelayed() async {
        let sessions = await registry.listActiveAndReachable().filter { $0.agentType != "daemon" && $0.id != sessionId }
        DaemonLogger.shared.sampledDebug("Daemon", key: "usage-relay:start", every: 10, "fetchUsageRelayed: \(sessions.count) siblings")

        // Tier 1: HTTP relay from sibling
        for sibling in sessions {
            DaemonLogger.shared.sampledDebug("Daemon", key: "usage-relay:tier1-port-\(sibling.port)", every: 10, "Usage Tier 1: HTTP relay from port \(sibling.port)")
            if let usage = await fetchUsageViaHTTP(port: sibling.port) {
                updateRelayedCodexAuthStatus(from: usage)
                // Parse relayed dict back into ApiUsageData for caching
                applyOAuthFamilyReading(parseRelayedUsage(usage), source: "relay")
                oauthConnected = usage["oauthConnected"] as? Bool ?? true
                // Infer billing type
                if let inferred = cachedApiUsage?.inferredBillingType {
                    stateMachine.billingType = inferred
                }
                DaemonLogger.shared.throttledDebug("Daemon", key: "usage-relay:tier1-ok", "Usage Tier 1 OK: 5h=\(cachedApiUsage?.fiveHourPercent ?? -1)%", minInterval: 30)
                broadcastUsage()
                return
            }
        }

        // Siblings exist but relay failed — do NOT call direct API (429 prevention)
        // But still broadcast cached data so clients aren't left empty
        if !sessions.isEmpty {
            DaemonLogger.shared.throttledDebug("Daemon", key: "usage-relay:tier1-failed", "Usage Tier 1 failed for all \(sessions.count) siblings", minInterval: 30)
            if usageAPI.isDirectOAuthUsageSupported {
                oauthConnected = usageAPI.hasOAuthToken()
            }
            // Don't mark stale here — usageTick's 10-min TTL handles staleness.
            // A transient relay failure with fresh cached data isn't stale.
            broadcastUsage()
            return
        }

        // Tier 3: Direct API (only if no siblings)
        guard usageAPI.isDirectOAuthUsageSupported else {
            DaemonLogger.shared.throttledDebug(
                "Daemon",
                key: "usage-relay:tier3-unavailable",
                "Usage Tier 3 skipped: direct OAuth usage unavailable in Swift daemon",
                minInterval: 300
            )
            if cachedApiUsage != nil {
                apiUsageStale = true
            }
            broadcastUsage()
            return
        }

        DaemonLogger.shared.throttledDebug("Daemon", key: "usage-relay:tier3-start", "Usage Tier 3: direct API", minInterval: 30)
        if let usage = await usageAPI.fetchUsage() {
            applyOAuthFamilyReading(usage, source: "oauth")
            oauthConnected = usageAPI.tokenStatus == .valid
            if let inferred = usage.inferredBillingType {
                stateMachine.billingType = inferred
            }
            DaemonLogger.shared.throttledDebug("Daemon", key: "usage-relay:tier3-ok", "Usage Tier 3 OK: 5h=\(usage.fiveHourPercent ?? -1)%", minInterval: 30)
            broadcastUsage()
        } else {
            DaemonLogger.shared.throttledDebug("Daemon", key: "usage-relay:tier3-failed:\(usageAPI.tokenStatus.rawValue)", "Usage Tier 3 failed (token: \(usageAPI.tokenStatus.rawValue))", minInterval: 30)
            oauthConnected = usageAPI.hasOAuthToken()
            // Don't mark stale here for transient failures — usageTick's
            // 10-min TTL handles temporary outages. BUT: if the token is
            // definitively missing or expired (App Store sandbox with no
            // ~/.claude OAuth access, or post-logout), no fresh fetch will
            // ever land through this daemon — flag stale immediately so
            // every downstream surface collapses its usage region instead
            // of showing cached numbers during the 10-min grace.
            switch usageAPI.tokenStatus {
            case .missing, .expired:
                if !apiUsageStale {
                    DaemonLogger.shared.debug("Daemon", "Token \(usageAPI.tokenStatus.rawValue) — marking cached usage stale so UI hides instead of showing frozen values")
                    apiUsageStale = true
                }
            default: break
            }
            broadcastUsage()
        }
    }

    private func fetchUsageViaHTTP(port: Int) async -> [String: Any]? {
        let url = URL(string: "http://127.0.0.1:\(port)/usage")!
        var request = URLRequest(url: url)
        request.timeoutInterval = 2
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  var usage = json["usage"] as? [String: Any] else { return nil }
            // Age-gate the sibling's reading. An unstamped payload is not
            // "fresh with no stamp" — it is a reading we cannot age, so it is
            // skipped like any other unusable source. See `UsageRelayFreshness`.
            switch UsageRelay.classify(fetchedAtMs: json["fetchedAt"] as? Int,
                                       nowMs: Int(Date().timeIntervalSince1970 * 1000)) {
            case .usable(let seconds):
                usage["fetchedAt"] = seconds
            case .tooOld, .unknownAge:
                return nil
            }
            usage["type"] = "usage_update"
            return usage
        } catch { return nil }
    }

    /// Decode relayed per-model scoped-limit dicts, preserving the Node daemon's
    /// worst-first order. A missing `active` is treated as INACTIVE (false): the
    /// wire producers only ever emit the positive signal, and an omitted flag must
    /// never latch "binding"/critical treatment (AGENTS.md wire-flag rule). This is
    /// pure relay consumption — the Swift daemon never parses raw OAuth `limits[]`.
    nonisolated private static func decodeScopedLimits(_ dict: [String: Any]) -> [ScopedUsageLimit] {
        guard let raw = dict["scopedLimits"] as? [[String: Any]] else { return [] }
        return raw.compactMap { d -> ScopedUsageLimit? in
            guard let label = d["label"] as? String,
                  let percent = (d["percent"] as? NSNumber)?.doubleValue else { return nil }
            return ScopedUsageLimit(
                kind: d["kind"] as? String,
                label: label,
                percent: percent,
                severity: d["severity"] as? String,
                resetsAt: d["resetsAt"] as? String,
                active: (d["active"] as? Bool) ?? false
            )
        }
    }

    /// Preserve the original observation time while synchronizing a focused
    /// quota snapshot; omitted windows must stay retired on the next own tick.
    nonisolated static func syncRelayedClaudeUsage(_ current: ApiUsageData, _ usage: [String: Any]) -> ApiUsageData {
        var result = current
        let snapshot = usage["claudeUsageSnapshot"] as? Bool == true
        if snapshot || usage["fiveHourPercent"] is NSNumber {
            result.fiveHourPercent = usage["fiveHourPercent"] as? Double
            result.fiveHourResetsAt = usage["fiveHourResetsAt"] as? String
        }
        if snapshot || usage["sevenDayPercent"] is NSNumber {
            result.sevenDayPercent = usage["sevenDayPercent"] as? Double
            result.sevenDayResetsAt = usage["sevenDayResetsAt"] as? String
        }
        result.scopedLimits = decodeScopedLimits(usage)
        if snapshot {
            result.extraUsageEnabled = usage["extraUsageEnabled"] as? Bool ?? false
            result.extraUsageMonthlyLimit = usage["extraUsageMonthlyLimit"] as? Double
            result.extraUsageUsedCredits = usage["extraUsageUsedCredits"] as? Double
            result.extraUsageUtilization = usage["extraUsageUtilization"] as? Double
        }
        return result
    }

    /// Parse a relayed usage dict back into ApiUsageData for local caching
    private func parseRelayedUsage(_ dict: [String: Any]) -> ApiUsageData {
        ApiUsageData(
            fiveHourPercent: dict["fiveHourPercent"] as? Double,
            fiveHourResetsAt: dict["fiveHourResetsAt"] as? String,
            sevenDayPercent: dict["sevenDayPercent"] as? Double,
            sevenDayResetsAt: dict["sevenDayResetsAt"] as? String,
            scopedLimits: Self.decodeScopedLimits(dict),
            extraUsageEnabled: dict["extraUsageEnabled"] as? Bool ?? false,
            extraUsageMonthlyLimit: dict["extraUsageMonthlyLimit"] as? Double,
            extraUsageUsedCredits: dict["extraUsageUsedCredits"] as? Double,
            extraUsageUtilization: dict["extraUsageUtilization"] as? Double,
            inferredBillingType: dict["fiveHourPercent"] != nil || dict["sevenDayPercent"] != nil ? "subscription" : "api",
            fetchedAt: dict["fetchedAt"] as? Double,
            stale: dict["usageStale"] as? Bool ?? false
        )
    }

    private func updateRelayedCodexAuthStatus(from event: [String: Any]) {
        let hasCodexAuthField = [
            "codexAuthMode",
            "codexWebAuthConnected",
            "codexPlanType",
            "codexAccountId",
            "codexSubscriptionActiveUntil",
            "codexLastRefreshAt",
        ].contains { event[$0] != nil }
        guard hasCodexAuthField else { return }

        let webAuthConnected = event["codexWebAuthConnected"] as? Bool ?? false
        let current = CodexAuthStatus(
            authMode: Self.nonEmptyString(event["codexAuthMode"]),
            webAuthConnected: webAuthConnected,
            accessTokenPresent: webAuthConnected,
            planType: Self.nonEmptyString(event["codexPlanType"]),
            accountId: Self.nonEmptyString(event["codexAccountId"]),
            subscriptionActiveUntil: Self.nonEmptyString(event["codexSubscriptionActiveUntil"]),
            lastRefreshAt: Self.nonEmptyString(event["codexLastRefreshAt"])
        )

        relayedCodexAuthStatus = UsageAPIClient.stabilizeCodexAuthStatus(
            previous: relayedCodexAuthStatus,
            current: current
        )
    }

    private func codexAuthStatusSnapshot() -> CodexAuthStatus? {
        Self.mergeCodexAuthStatus(
            primary: usageAPI.codexAuthStatus,
            fallback: relayedCodexAuthStatus
        )
    }

    private static func mergeCodexAuthStatus(
        primary: CodexAuthStatus?,
        fallback: CodexAuthStatus?
    ) -> CodexAuthStatus? {
        guard let primary else { return fallback }
        guard let fallback else { return primary }
        return CodexAuthStatus(
            authMode: primary.authMode ?? fallback.authMode,
            webAuthConnected: primary.webAuthConnected || fallback.webAuthConnected,
            accessTokenPresent: primary.accessTokenPresent || fallback.accessTokenPresent,
            planType: primary.planType ?? fallback.planType,
            accountId: primary.accountId ?? fallback.accountId,
            subscriptionActiveUntil: primary.subscriptionActiveUntil ?? fallback.subscriptionActiveUntil,
            lastRefreshAt: primary.lastRefreshAt ?? fallback.lastRefreshAt
        )
    }

    private static func nonEmptyString(_ value: Any?) -> String? {
        guard let raw = value as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: - Broadcasting

    private func broadcastStateUpdate() {
        // Settle the coalescer: a direct broadcast satisfies any pending
        // trailing flush (mirror of broadcastSessionsList).
        lastStateBroadcastAt = Date()
        pendingStateBroadcastTask?.cancel()
        pendingStateBroadcastTask = nil
        let event = buildFullStateEvent(agentType: hubFrameAgentType())
        lastStateEvent = event
        serialEventSnapshot.setStateEvent(event)
        broadcastRaw(event)
    }

    private func broadcastUsage() {
        if let event = buildUsageEvent() {
            serialEventSnapshot.setUsageEvent(event)
            broadcastRaw(event)
        } else {
            serialEventSnapshot.setUsageEvent(nil)
        }
    }

    // ── Per-session latest milestone (TIMELINE parity for device cards) ──
    // The daemon owns the authoritative timeline store; boards' on-device rings
    // are tiny and empty after every reboot, so glance surfaces (IPS10 cards)
    // read these daemon-computed fields off sessions_list instead. Fed from the
    // broadcastRaw chokepoint (every timeline_event passes through it) and
    // seeded from the store at startup.
    private var latestMilestoneBySession: [String: [String: String]] = [:]
    private var taskLabelById: [String: String] = [:]
    private var recentTimelineForBoards: [[String: Any]] = []

    // Task hierarchy rows (task_start/task_end) are data-only markers under
    // the one-row-per-task render contract (shared/src/timeline-task-display.ts)
    // — a reaper-synthesized "Interrupted · ~6h" must never become a card's
    // "latest event". task_start labels are still harvested below as task
    // CONTEXT for turn rows. Node mirror: BridgeCore.attachLastEventFields.
    private static let cardMilestoneTypes: Set<String> = [
        "chat_start", "chat_response", "chat_end",
    ]

    private func noteTimelineEntryForBoards(_ entry: [String: Any]) {
        recentTimelineForBoards.append(entry)
        if recentTimelineForBoards.count > 64 {
            recentTimelineForBoards.removeFirst(recentTimelineForBoards.count - 64)
        }
        serialEventSnapshot.setTimelineSeedEntries(recentTimelineForBoards)

        guard let type = entry["type"] as? String else { return }
        let raw = (entry["raw"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        if type == "task_start", let tid = entry["taskId"] as? String, !tid.isEmpty, !raw.isEmpty {
            taskLabelById[tid] = raw
            if taskLabelById.count > 128 { taskLabelById.removeValue(forKey: taskLabelById.keys.first!) }
        }
        guard Self.cardMilestoneTypes.contains(type),
              let sid = entry["sessionId"] as? String, !sid.isEmpty,
              !raw.isEmpty, !raw.hasPrefix("{"), !raw.hasPrefix("[") else { return }
        var m: [String: String] = ["text": raw]
        if let hm = entry["localHm"] as? String, !hm.isEmpty { m["hm"] = hm }
        if let tid = entry["taskId"] as? String, let label = taskLabelById[tid] {
            m["task"] = label
        }
        latestMilestoneBySession[sid] = m
        if latestMilestoneBySession.count > 64 {
            latestMilestoneBySession.removeValue(forKey: latestMilestoneBySession.keys.first!)
        }
    }

    /// Seed the milestone/task caches + board timeline ring from the persisted
    /// store, so cards are meaningful right after a daemon restart instead of
    /// waiting for the next live milestone.
    private func seedBoardTimelineCaches() async {
        let recent = await timelineStore.getRecent(64)
        for e in recent {
            noteTimelineEntryForBoards(Self.daemonTimelineEntryDict(e))
        }
    }

    private func broadcastRaw(_ event: [String: Any]) {
        if (event["type"] as? String) == "timeline_event",
           let entry = event["entry"] as? [String: Any] {
            noteTimelineEntryForBoards(entry)
            notePttReplyCandidate(entry)
        }
        guard let data = event.jsonData else { return }
        // WiFi-WS ESP32 boards are display clients, not dashboards. Shrink +
        // whitelist per board (Node parity: the esp32 eventTransformer in
        // bridge/src/daemon-server.ts) so the full dashboard fanout never
        // overruns their buffer and flaps the socket. A board whose current
        // event isn't display-forwardable is simply left out of the map → the
        // WS layer drops that frame for it.
        let esp32ConnIds = Set(cachedWifiEsp32.keys)
        let eventType = event["type"] as? String ?? ""
        let blockedSurfaceConnIds = Set(surfaceNegotiations.compactMap { id, negotiation in
            Self.surfaceAllowsEvent(negotiation: negotiation, eventType: eventType) ? nil : id
        })
        // The WS actor can admit another peer after we build this frame.
        // Unknown recipients must get the public projection by default.
        let publicData: Data?
        if event["assistants"] != nil || event["externalTasks"] != nil {
            guard let projection = DeckAssistantRegistry.forSurface(event).jsonData else { return }
            publicData = projection
        } else { publicData = nil }
        let readers = taskReaders
        let remoteData: Data?
        if event["externalTasks"] != nil {
            guard let readOnly = DeckAssistantRegistry.forRemoteDashboard(event).jsonData else { return }
            remoteData = readOnly
        } else { remoteData = nil }
        var esp32Payloads: [UUID: Data] = [:]
        if !esp32ConnIds.isEmpty {
            for (id, reg) in cachedWifiEsp32 {
                let frame = readers.contains(id) && surfaceNegotiations[id] == nil && !relayHub.contains(id)
                    ? event : DeckAssistantRegistry.forSurface(event)
                if let shaped = ESP32Serial.wifiEsp32Forward(frame, deviceInfo: ESP32Serial.wifiDeviceInfo(reg.devices.first)),
                   let d = shaped.jsonData {
                    esp32Payloads[id] = d
                }
            }
        }
        Task {
            await wsServer.broadcastRaw(
                data, esp32Payloads: esp32Payloads, esp32ConnIds: esp32ConnIds,
                taskReaders: readers, publicData: publicData, remoteData: remoteData,
                blockedConnIds: blockedSurfaceConnIds)
        }
    }

    /// Persist the shared display list without altering provider observation.
    /// The decision itself is the cross-daemon mirror `DashboardProviders.resolve`
    /// (#351): a never-offered CONFIRMED provider joins the saved list once, a
    /// deliberate later hide always wins.
    private func providerDisplayResponse(_ update: [String: Any]?) -> HTTPServer.HTTPResponse {
        let url = AgentDeckPaths.settingsJson
        var root = ((try? Data(contentsOf: url)).flatMap {
            try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
        }) ?? [:]
        let before = DashboardProviders.Prefs(
            providers: root["dashboardProviders"] as? [String],
            seen: root["dashboardProvidersSeen"] as? [String]
        )
        // The additive join is gated on CONFIRMED providers — ids this daemon
        // can currently see live — so a never-offered id joins only when it
        // actually has something to show.
        var confirmed: [String] = []
        if effectiveOauthConnected() { confirmed.append("claude") }
        if usageAPI.codexRateLimits(accountPlan: codexAuthStatusSnapshot()?.planType) != nil ||
            codexAuthStatusSnapshot()?.planType != nil { confirmed.append("codex") }
        if let zai = ZaiUsageClient.shared.cached(),
           zai.data.primary != nil || zai.data.secondary != nil { confirmed.append("zai") }
        if cachedGatewayConnected { confirmed.append("openclaw") }
        if !cachedMlxModels.isEmpty { confirmed.append("mlx") }
        if cachedOllamaStatus != nil { confirmed.append("ollama") }
        if cachedAntigravityStatus?.planName != nil { confirmed.append("antigravity") }

        let parsedUpdate: DashboardProviders.Update?
        if let update {
            guard let values = update["providers"] as? [Any] else {
                return .json(["error": "Invalid providers"], status: 400)
            }
            parsedUpdate = DashboardProviders.Update(
                providers: values,
                initialize: update["initialize"] as? Bool == true
            )
        } else {
            parsedUpdate = nil
        }

        let after: DashboardProviders.Prefs
        do {
            after = try DashboardProviders.resolve(before, update: parsedUpdate, confirmed: confirmed)
        } catch {
            return .json(["error": "Invalid providers"], status: 400)
        }
        if after != before {
            root["dashboardProviders"] = after.providers
            root["dashboardProvidersSeen"] = after.seen
            do {
                try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try JSONSerialization.data(withJSONObject: root).write(to: url, options: .atomic)
            } catch { return .json(["error": "Unable to save providers"], status: 500) }
        }
        return .json(["providers": after.providers as Any? ?? NSNull()])
    }

    /// Read the `displaySleepDim` object from settings.json into
    /// `cachedDimConfig`. Missing object or fields fall back to legacy
    /// behavior (enabled, off, 10) so an un-migrated settings.json keeps
    /// dimming devices to full-off exactly as before. Same clobber-resistant
    /// read as `AppPreferences.writeDisplaySleepDimToSettingsJson`.
    private func loadDisplaySleepDimFromSettings() {
        let url = AgentDeckPaths.settingsJson
        guard let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let dim = root["displaySleepDim"] as? [String: Any] else {
            cachedDimConfig = (true, "off", 10)
            return
        }
        let enabled = dim["enabled"] as? Bool ?? true
        let mode = (dim["mode"] as? String) == "min" ? "min" : "off"
        let rawLevel = dim["level"] as? Int ?? 10
        let level = max(1, min(100, rawLevel))
        cachedDimConfig = (enabled, mode, level)
    }

    /// Build the `dim` sub-dict embedded in every `display_state` broadcast so
    /// Pixoo / D200H / ESP32 apply one consistent snapshot.
    private func currentDimDict() -> [String: Any] {
        return [
            "enabled": cachedDimConfig.enabled,
            "mode": cachedDimConfig.mode,
            "level": cachedDimConfig.level,
        ]
    }

    /// In-process accessor for D200H plugin status. Same-process callers
    /// (e.g. `DaemonService` health monitor) must use this instead of HTTP
    /// self-probing `/health` — routing a loopback query through
    /// `URLSession.shared` creates a negative-feedback loop under connection
    /// pool contention (see memory: `bug_daemon_self_http_probe.md`).
    /// Returns the same dict that `/health` → `modules.d200h` would return,
    /// or `nil` while the Ulanzi Studio plugin is disconnected.
    func d200hStatusSnapshot() -> [String: Any]? {
        return d200hHealthSnapshot()
    }

    /// Node parity (bridge `moduleHealthProvider`): D200H connectivity is the
    /// Ulanzi Studio plugin's WS presence. Returns nil while absent so users
    /// without a D200H never see a ghost row.
    private func d200hHealthSnapshot() -> [String: Any]? {
        guard !ulanziPluginConnectionIds.isEmpty else { return nil }
        return [
            "connected": true,
            "driver": "ulanzi-plugin",
        ]
    }

    /// In-process accessors for the other device modules. Same rationale as
    /// `d200hStatusSnapshot()` — callers inside the app (menu bar devices
    /// section) must not HTTP-probe `/health`. All return `nil` when the
    /// underlying module isn't initialized for this session.
    func adbStatusSnapshot() -> [String: Any]? {
        return adbModule?.statusSnapshot()
    }

    func pixooStatusSnapshot() -> [String: Any]? {
        return pixooModule?.statusSnapshot()
    }

    func serialStatusSnapshot() async -> [String: Any]? {
        guard let serialModule else { return nil }
        return await serialModule.statusSnapshot()
    }

    /// All four device snapshots in one hop, boxed so they can cross from the
    /// daemon's executor to `@MainActor` UI code (`[String: Any]` is not
    /// Sendable). Taking them together also means the menu bar renders one
    /// coherent picture instead of four independently-timed reads.
    struct DeviceStatusSnapshots: @unchecked Sendable {
        let d200h: [String: Any]?
        let pixoo: [String: Any]?
        let serial: [String: Any]?
        let adb: [String: Any]?
    }

    func deviceStatusSnapshots() async -> DeviceStatusSnapshots {
        DeviceStatusSnapshots(
            d200h: d200hStatusSnapshot(),
            pixoo: pixooStatusSnapshot(),
            serial: await serialStatusSnapshot(),
            adb: adbStatusSnapshot()
        )
    }

    // MARK: - /setup-status

    /// The `/setup-status` body (Node `buildSetupStatusPayload` parity). Counts
    /// and flags only — never ids, names, paths or the pairing token: a browser
    /// page may read this route cross-origin. `sessions` nil (unknown) encodes as
    /// JSON null, never 0.
    nonisolated static func setupStatusPayload(port: Int, state: String, sessions: Int?, claudeHooks: String) -> [String: Any] {
        [
            "status": "ok", "mode": "daemon", "port": port,
            "state": state,
            "isSwift": true,
            "sessions": sessions.map { $0 as Any } ?? NSNull(),
            "claudeHooks": claudeHooks,
        ]
    }

    /// Rows the deck shows (the same roster `sessions_list` carries).
    func setupStatusSessionCount() -> Int {
        (buildSessionsListEvent()["sessions"] as? [[String: Any]])?.count ?? 0
    }

    /// Whether Claude Code will report to this daemon. The sandboxed app reads no
    /// file to answer it: `installed` only when the app itself wrote the hooks
    /// and still holds the user's consent, otherwise `unknown` — the CLI may have
    /// installed them into the same file, so the app never claims `missing`.
    func setupStatusClaudeHooks() -> String {
        Self.setupStatusClaudeHooks(
            hooksInstalled: AppPreferences.shared.hooksInstalled,
            consent: AppPreferences.shared.hookInstallConsent
        )
    }

    nonisolated static func setupStatusClaudeHooks(hooksInstalled: Bool, consent: AppPreferences.HookInstallConsent) -> String {
        hooksInstalled && consent == .accepted ? "installed" : "unknown"
    }

    private func buildModuleHealth() async -> SendableDict {
        var gateway: [String: Any] = [
            "available": cachedGatewayAvailable,
            "connected": cachedGatewayConnected,
            "hasError": cachedGatewayHasError,
            "authStatus": cachedGatewayAuthStatus,
        ]
        if let requestId = cachedGatewayAuthRequestId { gateway["authRequestId"] = requestId }
        if let message = cachedGatewayAuthMessage { gateway["authMessage"] = message }
        var modules: [String: Any] = [
            "gateway": gateway
        ]
        if let adbModule {
            modules["adb"] = adbModule.statusSnapshot()
        }
        if let d200h = d200hHealthSnapshot() {
            modules["d200h"] = d200h
        }
        if let pixooModule {
            modules["pixoo"] = pixooModule.statusSnapshot()
        }
        if let idotMatrixModule {
            modules["idotmatrix"] = idotMatrixModule.statusSnapshot()
        }
        if let timeboxModule {
            modules["timebox"] = timeboxModule.statusSnapshot()
        }
        if serialModule != nil {
            // HTTP /health is used by tiny hook scripts and must answer even
            // while the serial actor is busy pushing frames to physical boards.
            // The poll cache is refreshed out-of-band and is sufficient for
            // liveness/device diagnostics.
            modules["serial"] = cachedSerialStatus ?? ["available": true, "connections": [] as [Any]]
        }
        if let sd = cachedStreamDeck {
            modules["streamDeck"] = [
                "available": true,
                "devices": sd.devices,
            ] as [String: Any]
        }
        if !cachedEinkDevices.isEmpty {
            modules["einkDevices"] = [
                "available": true,
                "devices": cachedEinkDevices.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if !cachedAndroidDashboards.isEmpty {
            modules["androidDashboards"] = [
                "available": true,
                "devices": cachedAndroidDashboards.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if !cachedTuiDashboards.isEmpty {
            modules["tuiDashboards"] = [
                "available": true,
                "devices": cachedTuiDashboards.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if let wifiEsp32 = wifiEsp32HealthSnapshot() {
            modules["esp32Wifi"] = wifiEsp32
        }
        return SendableDict([
            "state": stateMachine.state.rawValue,
            "modules": modules,
        ])
    }

    // MARK: - Event Builders

    /// Who the hub's global `state_update` is about. The global state machine
    /// is moved by observed-session hooks; labelling that frame `openclaw`
    /// whenever the Gateway was merely alive made every surface read
    /// "OpenClaw · processing · <a Claude session's tool>" while the Gateway
    /// sat idle (2026-09-11). A hook-driven frame is the aggregate `daemon`;
    /// `openclaw` is reserved for frames no hook session owns. Both are
    /// aggregate types on every consumer, so creatures still come from
    /// `sessions_list`. Mirror of Node `resolveHubFrameIdentity`.
    private func hubFrameAgentType() -> String {
        switch hubDriver {
        case .hook: return "daemon"
        case .gateway, .none: return cachedGatewayConnected ? "openclaw" : "daemon"
        }
    }

    func buildFullStateEvent(agentType: String) -> [String: Any] {
        var e: [String: Any] = [
            "type": "state_update",
            "state": stateMachine.state.rawValue,
            "permissionMode": stateMachine.permissionMode,
            "agentType": agentType,
        ]
        if let t = stateMachine.currentTool { e["currentTool"] = t }
        if let t = stateMachine.toolInput { e["toolInput"] = t }
        if let t = stateMachine.toolProgress { e["toolProgress"] = t }
        if let p = stateMachine.projectName { e["projectName"] = p }
        // Stamp the event with the session id that most recently produced a
        // hook so timeline / primary-creature attribution picks the right
        // session when several are running concurrently.
        if let sid = currentHookSessionId { e["sessionId"] = sid }
        e["focusedSessionId"] = userFocusedSessionId ?? ""
        if let m = stateMachine.modelName { e["modelName"] = m }
        if let ef = stateMachine.effortLevel { e["effortLevel"] = ef }
        e["billingType"] = stateMachine.billingType
        if !stateMachine.options.isEmpty { e["options"] = stateMachine.options }
        if let pt = stateMachine.promptType { e["promptType"] = pt }
        if let q = stateMachine.question { e["question"] = q }
        if stateMachine.navigable { e["navigable"] = true }
        e["cursorIndex"] = stateMachine.cursorIndex
        if agentType == "openclaw" {
            // Gateway-owned frame: the Gateway's OWN activity, never the
            // hook-driven machine's turn (mirror of Node `shapeHubFrame`).
            e["state"] = gatewaySessionState
            e["sessionId"] = "openclaw-gateway"
            e["projectName"] = "OpenClaw"
            // The machine's turn fields are never the Gateway's — its prompt
            // lives in `gatewayPendingApproval` and rides the sessions_list
            // row, not this frame. Drop them unconditionally and name the
            // Gateway's own tool explicitly (an absent key is retained by the
            // Apple holder, which would keep a Claude tool under this label).
            for key in ["currentTool", "toolInput", "toolProgress", "options", "question",
                        "promptType", "navigable", "cursorIndex"] {
                e.removeValue(forKey: key)
            }
            if let tool = gatewayCurrentTool, !tool.isEmpty { e["currentTool"] = tool }
        }
        // Per-session awaiting overlay. The aggregate state machine can't
        // attribute a pushed (PTY-managed) session's awaiting state to a specific
        // session, so when the FOCUSED session carries an awaiting state in
        // pushedSessionsById, surface its state/question/promptType here so the
        // encoder/HUD reflect it. Options arrive via the focus relay's real
        // state_update for that session.
        if agentType != "openclaw",
           let fid = userFocusedSessionId, let entry = pushedSessionsById[fid],
           let st = entry.state, st.hasPrefix("awaiting") {
            e["state"] = st
            if let q = entry.question { e["question"] = q }
            if let pt = entry.promptType { e["promptType"] = pt }
            e["navigable"] = entry.navigable ?? false
        }
        mergeEngineSnapshot(into: &e)
        e["gatewayAvailable"] = cachedGatewayAvailable
        e["gatewayConnected"] = cachedGatewayConnected
        e["gatewayHasError"] = cachedGatewayHasError
        e["gatewayAuthStatus"] = cachedGatewayAuthStatus
        if let id = cachedGatewayDeviceId { e["gatewayDeviceId"] = id }
        e["daemonPort"] = Int(port)
        if let requestId = cachedGatewayAuthRequestId { e["gatewayAuthRequestId"] = requestId }
        if let message = cachedGatewayAuthMessage { e["gatewayAuthMessage"] = message }
        if let url = cachedPairingUrl { e["pairingUrl"] = url }
        e["oauthConnected"] = effectiveOauthConnected()
        // Voice assistant state (piggyback on state_update for all clients)
        if cachedVoiceAssistantState != "disabled" {
            e["voiceAssistantState"] = cachedVoiceAssistantState
            e["voiceAssistantText"] = cachedVoiceAssistantText as Any
            e["voiceAssistantResponseText"] = cachedVoiceAssistantResponseText as Any
        }
        // Module health for device diagnostic panel
        e["moduleHealth"] = buildModuleHealthSync()
        // Subscription rows belong on every state_update — the SwiftUI rail
        // reads `state.subscriptions` from this event, not from usage_update.
        if let codex = codexAuthStatusSnapshot() {
            Self.writeCodexAuthStatus(codex, into: &e)
        }
        e["subscriptions"] = buildSubscriptions()
        return e
    }

    /// Refresh cached Anthropic Console Admin API usage. No-op when
    /// no key is configured. On failure the previous cached value is
    /// flagged stale so the UI can show "last known" values.
    private func refreshAdminApiUsage() async {
        guard AnthropicAdminApiClient.shared.hasKey() else { return }
        if let fresh = await AnthropicAdminApiClient.shared.fetchUsage() {
            cachedAdminApiUsage = fresh
            lastAdminApiFetchTime = Date()
        } else if var stale = cachedAdminApiUsage {
            stale.stale = true
            cachedAdminApiUsage = stale
        }
        broadcastUsage()
    }

    /// Refresh the z.ai GLM Coding Plan reading (#348). The client owns the
    /// cache and freshness semantics (key reads stay off this actor); the
    /// daemon just triggers it and broadcasts. A not-fresh result keeps the
    /// aged reading — read-time retirement handles the display bound.
    @discardableResult
    func refreshZaiUsage(configurationChanged: Bool = false) async -> Bool {
        if configurationChanged {
            ZaiUsageClient.shared.invalidate()
            broadcastUsage()
        }
        let result = await ZaiUsageClient.shared.fetch()
        guard !Task.isCancelled else { return false }
        broadcastUsage()
        return result.fresh
    }

    /// In App Store sandbox, `usageAPI.hasOAuthToken()` always returns
    /// false because Anthropic does not publish a Keychain Access Group
    /// for the Claude Code OAuth entry (see `UsageAPIClient.swift` —
    /// `getOAuthCredentials()` is hard-nil). When a Claude Code session
    /// is actively producing hooks against this daemon it is, by
    /// construction, holding a valid OAuth token; lift the broadcast
    /// flag so the Android tablet / Stream Deck topology row reflects
    /// reality instead of "Not connected".
    private func effectiveOauthConnected() -> Bool {
        if oauthConnected { return true }
        return cachedSessions.contains { $0.agentType == "claude-code" }
    }

    private func buildModuleHealthSync() -> [String: Any] {
        var modules: [String: Any] = [:]
        if let adb = adbModule { modules["adb"] = adb.statusSnapshot() }
        if let d200h = d200hHealthSnapshot() { modules["d200h"] = d200h }
        if let pixoo = pixooModule { modules["pixoo"] = pixoo.statusSnapshot() }
        if let idotMatrix = idotMatrixModule { modules["idotmatrix"] = idotMatrix.statusSnapshot() }
        if let timebox = timeboxModule { modules["timebox"] = timebox.statusSnapshot() }
        // SerialModule.statusSnapshot() is async — read the 5s-polled
        // cache so Dashboard USB serial section sees connected boards
        // without us having to awaitly-pre-fetch on every broadcast.
        if let cachedSerial = cachedSerialStatus {
            modules["serial"] = cachedSerial
        } else if serialModule != nil {
            modules["serial"] = ["available": true, "connections": [] as [Any]] as [String: Any]
        }
        if let sd = cachedStreamDeck {
            modules["streamDeck"] = [
                "available": true,
                "devices": sd.devices,
            ] as [String: Any]
        }
        if !cachedEinkDevices.isEmpty {
            modules["einkDevices"] = [
                "available": true,
                "devices": cachedEinkDevices.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if !cachedAndroidDashboards.isEmpty {
            modules["androidDashboards"] = [
                "available": true,
                "devices": cachedAndroidDashboards.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if !cachedTuiDashboards.isEmpty {
            modules["tuiDashboards"] = [
                "available": true,
                "devices": cachedTuiDashboards.values.flatMap { $0.devices },
            ] as [String: Any]
        }
        if let wifiEsp32 = wifiEsp32HealthSnapshot() {
            modules["esp32Wifi"] = wifiEsp32
        }
        return modules
    }

    private func buildUsageEvent() -> [String: Any]? {
        var e: [String: Any] = ["type": "usage_update"]

        // Session fields from StateMachine
        e["sessionDurationSec"] = stateMachine.sessionDurationSec
        e["inputTokens"] = stateMachine.inputTokens
        e["outputTokens"] = stateMachine.outputTokens
        e["toolCalls"] = stateMachine.toolCalls
        if let v = stateMachine.estimatedCostUsd { e["estimatedCostUsd"] = v }
        if let v = stateMachine.sessionPercent { e["sessionPercent"] = v }
        if let v = stateMachine.costSpent { e["costSpent"] = v }
        if let v = stateMachine.costLimit { e["costLimit"] = v }
        if let v = stateMachine.resetTime { e["resetTime"] = v }
        if let v = stateMachine.resetDate { e["resetDate"] = v }

        // API usage data — skip adjustUsagePercent when values were synced from relay.
        // When the data is stale (no live fetch succeeded recently, e.g. App Store
        // sandbox with no relay path), emit neither percentages nor reset times so
        // every downstream surface — macOS dashboard, Stream Deck plugin, Android,
        // Pixoo, D200H — collapses its usage region instead of rendering a stale
        // number that looks authoritative. `usageStale` flag is still sent so
        // callers that want to distinguish "never fetched" from "had data, now
        // stale" can, but no numbers ride along with it.
        if let u = cachedApiUsage {
            let usageIsStale = claudeUsageStale
            if !usageIsStale {
                if apiUsagePreAdjusted {
                    e["fiveHourPercent"] = u.fiveHourPercent as Any
                    e["sevenDayPercent"] = u.sevenDayPercent as Any
                } else {
                    e["fiveHourPercent"] = adjustUsagePercent(u.fiveHourPercent, resetsAt: u.fiveHourResetsAt) as Any
                    e["sevenDayPercent"] = adjustUsagePercent(u.sevenDayPercent, resetsAt: u.sevenDayResetsAt) as Any
                }
                if let v = u.fiveHourResetsAt { e["fiveHourResetsAt"] = v }
                if let v = u.sevenDayResetsAt { e["sevenDayResetsAt"] = v }
                // Per-model scoped caps (e.g. weekly "Fable"). Worst-first, so
                // the encoder can headline [0] as the binding limit.
                if !u.scopedLimits.isEmpty {
                    e["scopedLimits"] = u.scopedLimits.map { s -> [String: Any] in
                        var d: [String: Any] = ["label": s.label, "percent": s.percent]
                        if let k = s.kind { d["kind"] = k }
                        if let sev = s.severity { d["severity"] = sev }
                        if let r = s.resetsAt { d["resetsAt"] = r }
                        // Emit the explicit boolean (never omit the falsy case) so a
                        // downstream merge can't retain a stale "active" (AGENTS.md).
                        d["active"] = s.active ?? false
                        return d
                    }
                }
                e["extraUsageEnabled"] = u.extraUsageEnabled
                if let v = u.extraUsageMonthlyLimit { e["extraUsageMonthlyLimit"] = v }
                if let v = u.extraUsageUsedCredits { e["extraUsageUsedCredits"] = v }
                if let v = u.extraUsageUtilization { e["extraUsageUtilization"] = v }
            }
        }

        e["oauthConnected"] = effectiveOauthConnected()
        // `cachedApiUsage == nil` (never fetched — sandboxed daemon with no
        // OAuth/relay path) must read as stale too: the frame carries no
        // percent keys, and clients treat "field absent + usageStale false"
        // as "keep previous value". Without this a dashboard that roamed
        // from a Node daemon keeps rendering the other host's quota forever
        // (iOS stale-usage bug, 2026-07-17).
        e["claudeUsageSnapshot"] = true
        e["usageStale"] = claudeUsageStale
        mergeEngineSnapshot(into: &e)
        e["tokenStatus"] = usageAPI.tokenStatus.rawValue
        let codexAuth = codexAuthStatusSnapshot()
        if let codex = codexAuth {
            Self.writeCodexAuthStatus(codex, into: &e)
        }
        // One tier per usage frame: the same `codexAuth` that decides which
        // snapshot WINS also decides whether it is voided. Reading the plan twice
        // could straddle a token refresh and rank under one plan while voiding
        // against another.
        let codexAccountPlan = codexAuth?.planType
        if let payload = Self.codexRateLimitsPayload(
            codexAccountUsage.snapshot(
                passive: usageAPI.codexRateLimits(accountPlan: codexAccountPlan),
                credential: usageAPI.codexUsageCredential()), accountPlan: codexAccountPlan
        ) {
            e["codexRateLimits"] = payload
        }
        if let payload = Self.zaiRateLimitsPayload(ZaiUsageClient.shared.cached()) {
            e["zaiRateLimits"] = payload
        }
        if let antigravity = cachedAntigravityStatus {
            e["antigravityStatus"] = antigravityPayload(antigravity)
        }
        e["subscriptions"] = buildSubscriptions()

        e["adminApiKeyPresent"] = AnthropicAdminApiClient.shared.hasKey()
        if let admin = cachedAdminApiUsage {
            e["adminApiTodayInputTokens"] = admin.today.input
            e["adminApiTodayOutputTokens"] = admin.today.output
            e["adminApiTodayCacheReadTokens"] = admin.today.cacheRead
            e["adminApiTodayCacheCreationTokens"] = admin.today.cacheCreation
            e["adminApiMonthInputTokens"] = admin.month.input
            e["adminApiMonthOutputTokens"] = admin.month.output
            e["adminApiMonthCacheReadTokens"] = admin.month.cacheRead
            e["adminApiMonthCacheCreationTokens"] = admin.month.cacheCreation
            e["adminApiTopModels"] = admin.topModels.map {
                ["model": $0.model, "totalTokens": $0.totalTokens]
            }
            e["adminApiFetchedAt"] = admin.fetchedAt
            e["adminApiStale"] = admin.stale
        }

        return e
    }

    private func mergeEngineSnapshot(into event: inout [String: Any]) {
        if !cachedModelCatalog.isEmpty { event["modelCatalog"] = cachedModelCatalog }
        if let ollama = cachedOllamaStatus { event["ollamaStatus"] = ollama }
        event["mlxModels"] = cachedMlxModels
        event["mlxResidency"] = cachedMlxResidency
        if !cachedMlxModelCatalog.isEmpty { event["mlxModelCatalog"] = cachedMlxModelCatalog }
        event["subscriptions"] = buildSubscriptions()
        if let antigravity = cachedAntigravityStatus {
            event["antigravityStatus"] = antigravityPayload(antigravity)
        }
    }

    /// Read existing native account observations without a provider fetch or a
    /// LAN wire field. The general Codex display may select a passive model pool.
    func remoteAccountUsage(at now: Date = Date()) -> [RemoteUsageWindow] {
        let account = codexAccountUsage.snapshot(passive: nil, credential: usageAPI.codexUsageCredential(), now: now)
        var windows = RemoteUsageWindow.codexAccount(account, plan: codexAuthStatusSnapshot()?.planType, at: now)
        if let cached = ZaiUsageClient.shared.cached() {
            windows += RemoteUsageWindow.zaiAccount(cached.data, observedAt: cached.fetchedAt, at: now)
        }
        return windows
    }

    /// Read-time expiry covers initial/state frames as well as the usage tick.
    private var claudeUsageStale: Bool {
        apiUsageStale || (cachedApiUsage?.stale ?? true) ||
            (lastApiFetchTime != .distantPast && Date().timeIntervalSince(lastApiFetchTime) > Self.usageStaleTTL)
    }

    private func buildSubscriptions() -> [[String: Any]] {
        var subscriptions: [[String: Any]] = []
        // ChatGPT/Codex plan metadata comes from local Codex auth files and
        // is not a live subscription source for the App Store daemon. Keep it
        // out of the subscription footer; the external CLI daemon may still
        // relay this row when it owns the full developer bridge.
        if !claudeUsageStale, let usage = cachedApiUsage,
           usage.fiveHourPercent != nil || usage.sevenDayPercent != nil,
           usage.inferredBillingType == "subscription" ||
            (usage.inferredBillingType == nil && stateMachine.billingType == "subscription") {
            subscriptions.append(["name": "Claude"])
        }
        // z.ai GLM Coding Plan: an ended window is routine life for a rolling
        // plan, not a lapsed subscription — the row needs windows, and only
        // the display retirement (windowless) removes it.
        if let zai = ZaiUsageClient.shared.cached(),
           zai.data.primary != nil || zai.data.secondary != nil,
           Date().timeIntervalSince(zai.fetchedAt) <= Self.usageStaleTTL {
            let name: String
            if let plan = ZaiQuotaRules.formatPlanName(zai.data.planType) {
                name = "GLM Coding Plan · \(plan)"
            } else {
                name = "GLM Coding Plan"
            }
            subscriptions.append(["name": name])
        }
        return subscriptions
    }

    private static func writeCodexAuthStatus(_ codex: CodexAuthStatus, into event: inout [String: Any]) {
        if let mode = codex.authMode { event["codexAuthMode"] = mode }
        event["codexWebAuthConnected"] = codex.webAuthConnected
        if let plan = codex.planType { event["codexPlanType"] = plan }
        if let accountId = codex.accountId { event["codexAccountId"] = accountId }
        if let until = codex.subscriptionActiveUntil { event["codexSubscriptionActiveUntil"] = until }
        if let refresh = codex.lastRefreshAt { event["codexLastRefreshAt"] = refresh }
    }

    /// A Codex rolling-window snapshot is stale once its window has ended:
    /// `resetsAt` is in the past beyond a short grace (5m). Mirrors the TS
    /// `isCodexWindowStale` — Codex usage is read passively from local rollout
    /// files, so once Codex stops being used the snapshot freezes and a "now"
    /// countdown would mislead. Grace keeps a just-reset window briefly showing "now".
    /// Parses both ISO-8601 spellings the producers emit (with and without
    /// fractional seconds — the z.ai windows carry epoch-ms instants).
    private static func isCodexWindowStale(_ resetsAt: String?, graceSeconds: Double = 300) -> Bool {
        guard let resetsAt else { return false }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        guard let date = fractional.date(from: resetsAt) ?? plain.date(from: resetsAt) else { return false }
        return -date.timeIntervalSinceNow > graceSeconds
    }

    /// Wire payload for the rollout snapshot, reconciled against the LIVE account
    /// tier from `auth.json`.
    ///
    /// Returns nil only when there is nothing at all to say about Codex. Once the
    /// account tier is known the result is always a dictionary — possibly one
    /// with no windows — because every client merges usage fields
    /// RETAIN-ON-ABSENT: omitting the key means "no information" and would pin a
    /// retired plan's gauge on the dashboard forever (the `usageStale` latch
    /// shape, AGENTS.md). Voiding has to ride the wire explicitly. Mirrors
    /// `normalizeCodexRateLimits` in bridge/src/usage-event.ts.
    private static func codexRateLimitsPayload(
        _ limits: CodexRateLimitsLocal?,
        accountPlan: String?
    ) -> [String: Any]? {
        // A snapshot minted under a plan the account no longer holds is void, not
        // old (`CodexPlanRules.snapshotMatchesAccountPlan`). Everything measured
        // under the old plan goes with it — windows, credits, limitId, capturedAt
        // — and only the live tier survives, so surfaces can still say
        // "ChatGPT Free" instead of nothing.
        guard let limits, CodexPlanRules.snapshotMatchesAccountPlan(
            snapshot: limits.planType, account: accountPlan
        ) else {
            guard let accountPlan, !accountPlan.isEmpty else { return nil }
            return ["planType": accountPlan]
        }
        func window(_ w: CodexRateLimitWindowLocal?) -> [String: Any]? {
            guard let w else { return nil }
            var d: [String: Any] = ["usedPercent": w.usedPercent, "windowMinutes": w.windowMinutes]
            // Expired window: keep last-known usedPercent but drop resetsAt (so no
            // downstream formatter prints "now") and flag stale so surfaces dim it.
            if isCodexWindowStale(w.resetsAt) {
                d["stale"] = true
            } else if let resetsAt = w.resetsAt {
                d["resetsAt"] = resetsAt
            }
            return d
        }
        // Normalize the two windows into semantic wire slots BY LENGTH, not by the
        // slot Codex happened to use: short (< 1 day → the 5h window) → `primary`,
        // long (≥ 1 day → the weekly window) → `secondary`. Codex now reports the
        // weekly (10080-min) window in its own `primary` slot with `secondary` null
        // once the 5h window resets; slot-based downstream clients (ESP32/TRMNL 7.5"
        // firmware label primary=5H, secondary=7D and never read windowMinutes)
        // would otherwise mislabel the weekly "5H" and drop the 7D gauge. Length-
        // based consumers still get windowMinutes and are unaffected.
        var shortWindow: CodexRateLimitWindowLocal?
        var longWindow: CodexRateLimitWindowLocal?
        for w in [limits.primary, limits.secondary] {
            guard let w else { continue }
            if w.windowMinutes >= 1440 {
                if longWindow == nil { longWindow = w }
            } else if shortWindow == nil {
                shortWindow = w
            }
        }
        // Credit-based plans (limitId "premium" etc.) report null 5h/7d windows
        // and convey usage via a `credits` block. With no timed windows the
        // percentage gauges would vanish entirely on slot-based surfaces. Map the
        // credit state onto a synthetic primary window so every surface reads
        // consistently: exhausted credits read as 100% used, unlimited as 0%. A
        // partial balance can't become an honest percentage (no cap is exposed),
        // so it stays absent. No `resetsAt` → never flagged stale (credits refresh
        // on plan renewal, not a rolling timer). Mirrors the TS path in
        // `normalizeCodexRateLimits` (usage-event.ts).
        if shortWindow == nil && longWindow == nil, let credits = limits.credits {
            if credits.unlimited {
                shortWindow = CodexRateLimitWindowLocal(usedPercent: 0, windowMinutes: 0)
            } else if !credits.hasCredits || (credits.balanceValue.map { $0 <= 0 } ?? false) {
                shortWindow = CodexRateLimitWindowLocal(usedPercent: 100, windowMinutes: 0)
            }
        }
        var payload: [String: Any] = [:]
        if let p = window(shortWindow) { payload["primary"] = p }
        if let s = window(longWindow) { payload["secondary"] = s }
        if let plan = limits.planType { payload["planType"] = plan }
        if let limitId = limits.limitId { payload["limitId"] = limitId }
        if let credits = limits.credits {
            var c: [String: Any] = [
                "hasCredits": credits.hasCredits,
                "unlimited": credits.unlimited,
            ]
            if let balance = credits.balance { c["balance"] = balance }
            payload["credits"] = c
        }
        // When this snapshot was written. REQUIRED on the wire: Codex usage is a
        // passive rollout read, so the numbers freeze the moment Codex stops being
        // used, and `stale` cannot expose that — it only fires once the window
        // itself has ENDED, which for the weekly window is up to 7 days out. Every
        // consumer derives freshness from this against its own clock
        // (`isCodexSnapshotAged` / `codexUsageFootnote`, shared/format-utils).
        if let capturedAt = limits.capturedAt { payload["capturedAt"] = capturedAt }
        return payload
    }

    /// Wire payload for the z.ai provider-account reading. Mirrors the Node
    /// producer's `normalizeZaiRateLimits` + read-time retirement: nil when the
    /// provider was never fetched (no key — no information), a windowless
    /// dictionary when the reading is past the 10-minute display bound (the
    /// Claude-quota retirement rule, block-scoped — plan/family axes survive so
    /// surfaces can still name the row), and per-window `stale` marking
    /// identical to the Codex windows.
    private static func zaiRateLimitsPayload(
        _ cached: (data: ZaiRateLimits, fetchedAt: Date)?,
        now: Date = Date()
    ) -> [String: Any]? {
        guard let cached else { return nil }
        func window(_ w: ZaiWindow?) -> [String: Any]? {
            guard let w else { return nil }
            var d: [String: Any] = ["usedPercent": w.usedPercent ?? 0, "windowMinutes": w.windowMinutes ?? 0]
            if let quantity = w.quantity { d["quantity"] = quantity }
            if isCodexWindowStale(w.resetsAt) {
                d["stale"] = true
            } else if let resetsAt = w.resetsAt {
                d["resetsAt"] = resetsAt
            }
            return d
        }
        var payload: [String: Any] = [:]
        if now.timeIntervalSince(cached.fetchedAt) <= usageStaleTTL {
            if let p = window(cached.data.primary) { payload["primary"] = p }
            if let s = window(cached.data.secondary) { payload["secondary"] = s }
        }
        payload["authFailed"] = cached.data.authFailed ?? false
        if let plan = cached.data.planType { payload["planType"] = plan }
        if let limitId = cached.data.limitId { payload["limitId"] = limitId }
        if let capturedAt = cached.data.capturedAt { payload["capturedAt"] = capturedAt }
        return payload
    }

    private static func chatGptSubscriptionName(_ codex: CodexAuthStatus) -> String? {
        if let plan = codex.planType {
            return chatGptPlanDisplay(plan)
        }
        if codex.webAuthConnected || codex.authMode == "chatgpt" || codex.subscriptionActiveUntil != nil {
            return "ChatGPT"
        }
        return nil
    }

    /// Returns 0 if the usage window has already reset.
    /// Added 'sticky' 5-min buffer for high usage to avoid premature '0% (now)'.
    private static func chatGptPlanDisplay(_ raw: String) -> String {
        return ChatGPTPlan.displayName(raw)
    }

    private func antigravityPayload(_ status: AntigravityStatus) -> [String: Any] {
        var payload: [String: Any] = [:]
        if let planName = status.planName { payload["planName"] = planName }
        if let availableCredits = status.availableCredits { payload["availableCredits"] = availableCredits }
        if let minimumCreditAmountForUsage = status.minimumCreditAmountForUsage {
            payload["minimumCreditAmountForUsage"] = minimumCreditAmountForUsage
        }
        if let subscriptionActiveUntil = status.subscriptionActiveUntil {
            payload["subscriptionActiveUntil"] = subscriptionActiveUntil
        }
        return payload
    }

    private func adjustUsagePercent(_ percent: Double?, resetsAt: String?) -> Double? {
        guard let percent else { return nil }
        guard let resetsAt else { return percent }

        // Robust parsing
        let resetDate: Date?
        if let d = ISO8601DateFormatter().date(from: resetsAt) {
            resetDate = d
        } else {
            let pattern = #"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})"#
            if let regex = try? NSRegularExpression(pattern: pattern),
               let match = regex.firstMatch(in: resetsAt, range: NSRange(resetsAt.startIndex..., in: resetsAt)),
               let dateRange = Range(match.range(at: 1), in: resetsAt) {
                let baseDate = String(resetsAt[dateRange])
                let tz: String
                if match.range(at: 3).location != NSNotFound,
                   let tzRange = Range(match.range(at: 3), in: resetsAt) {
                    tz = String(resetsAt[tzRange])
                } else {
                    tz = "Z"
                }
                resetDate = ISO8601DateFormatter().date(from: baseDate + tz)
            } else {
                resetDate = nil
            }
        }

        guard let resetDate else {
            DaemonLogger.shared.debug("Daemon", "Failed to parse resetsAt: \(resetsAt)")
            return percent
        }

        let now = Date()
        let elapsed = now.timeIntervalSince(resetDate)

        // If time hasn't passed yet, show current percent
        if elapsed < 0 { return percent }

        // Far-past resets_at (>1h) means Anthropic's /oauth/usage is returning
        // a prior window's final value because no new window is active — or the
        // bridge cache is stuck in a 429 backoff loop. In either case, zeroing
        // would underreport real usage; keep the last-known percent and let the
        // `usageStale` flag surface uncertainty to the UI.
        if elapsed > 3600 { return percent }

        // High-usage sticky: hold 90%+ values for 5 minutes post-reset to mask
        // server propagation lag / clock skew. Note: percent is on a 0–100 scale,
        // so the threshold is 90.0 (prior code used 0.90 and silently behaved
        // like a 0.9% threshold).
        if percent > 90.0 {
            if elapsed < 300 {
                return percent
            }
        } else {
            if elapsed < 60 {
                return percent
            }
        }

        return 0
    }

    // MARK: - Ollama

    private func probeOllama() async {
        let previous = cachedOllamaStatus as NSDictionary?
        var success = false

        // Catalog and residency are independent. /api/ps also includes CPU-only
        // and embedding models; zero GPU bytes does not imply unloaded.
        async let tagsData = fetchOllamaData(path: "/api/tags")
        async let psData = fetchOllamaData(path: "/api/ps")
        let tags = (await tagsData).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let ps = (await psData).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }

        if let tags, let tagModels = tags["models"] as? [[String: Any]] {
            var vramByName: [String: Int] = [:]
            if let ps, let psModels = ps["models"] as? [[String: Any]] {
                for m in psModels {
                    guard let name = m["name"] as? String else { continue }
                    vramByName[name] = m["size_vram"] as? Int ?? m["sizeVram"] as? Int ?? 0
                }
            }
            cachedOllamaStatus = [
                "available": true,
                "models": tagModels.map { m -> [String: Any] in
                    let name = m["name"] as? String ?? ""
                    let family = (m["details"] as? [String: Any])?["family"] as? String
                    return [
                        "name": name,
                        "size": m["size"] ?? 0,
                        "sizeVram": vramByName[name] ?? 0,
                        "kind": Self.classifyOllamaKind(name: name, family: family),
                    ]
                }
            ]
            success = true
        } else if let ps, let psModels = ps["models"] as? [[String: Any]] {
            // /api/tags failed but /api/ps succeeded — still report Ollama
            // as available (we just won't know about unloaded installed
            // models this cycle).
            cachedOllamaStatus = [
                "available": true,
                "models": psModels.map { m -> [String: Any] in
                    let name = m["name"] as? String ?? ""
                    let family = (m["details"] as? [String: Any])?["family"] as? String
                    return [
                        "name": name,
                        "size": m["size"] ?? 0,
                        "sizeVram": m["size_vram"] ?? m["sizeVram"] ?? 0,
                        "kind": Self.classifyOllamaKind(name: name, family: family),
                    ]
                }
            ]
            success = true
        }

        if var status = cachedOllamaStatus {
            let rows = ps?["models"] as? [[String: Any]]
            let names = rows?.compactMap { $0["name"] as? String }.filter { !$0.isEmpty }
            let known = rows != nil && names?.count == rows?.count
            status["residency"] = ["known": known, "models": known ? (names ?? []) : []]
            status["installedModelsKnown"] = tags?["models"] is [[String: Any]]
            cachedOllamaStatus = status
        }

        if success {
            ollamaFailureCount = 0
            ollamaNextInterval = Self.probeBaseInterval
        } else {
            ollamaFailureCount += 1
            ollamaNextInterval = min(ollamaNextInterval * 2, Self.probeMaxInterval)
            // Preserve the last-known cache until we've seen N consecutive
            // failures — a single blip (e.g. URLSession contention) should not
            // flip the UI to "unavailable". Once stale, flip to unavailable.
            if ollamaFailureCount >= Self.probeStaleThreshold {
                cachedOllamaStatus = ["available": false, "models": [] as [Any]]
            }
        }

        if previous == nil || !(previous?.isEqual(to: cachedOllamaStatus ?? [:]) ?? false) {
            broadcastStateUpdate()
            broadcastUsage()
        }
    }

    /// Fetch `http://127.0.0.1:11434<path>` as raw Data with a 2s timeout.
    /// Parsing is deferred to the caller so the return type stays Sendable
    /// across the `async let` parallelism boundary in `probeOllama`.
    /// Returns nil on any network error.
    private nonisolated func fetchOllamaData(path: String) async -> Data? {
        guard let url = URL(string: "http://127.0.0.1:11434\(path)") else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 2
        guard let (data, response) = try? await LocalProbeSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else {
            return nil
        }
        return data
    }

    /// Classify an Ollama model as "chat" (text generation) or "embed"
    /// (embedding-only). Uses `details.family` as the primary signal and
    /// falls back to well-known embed name patterns for older Ollama
    /// builds that don't surface family. Embedding families Ollama
    /// produces: `bert`, `nomic-bert`, `distilbert`, `roberta`.
    private static func classifyOllamaKind(name: String, family: String?) -> String {
        if let family = family?.lowercased(),
           ["bert", "nomic-bert", "distilbert", "roberta"].contains(family) {
            return "embed"
        }
        let lower = name.lowercased()
        let embedMarkers = [
            "bge-", "-embed", "embed-", "nomic-embed", "mxbai-embed",
            "snowflake-arctic-embed", "all-minilm", "gte-",
        ]
        if embedMarkers.contains(where: { lower.contains($0) }) { return "embed" }
        if lower.hasPrefix("e5-") || lower.hasPrefix("e5:") { return "embed" }
        return "chat"
    }

    private func probeMLX() async {
        let previous = cachedMlxModels
        let previousCatalog = cachedMlxModelCatalog
        let previousResidency = cachedMlxResidency as NSDictionary
        cachedMlxResidency = await probeMlxResidency()
        let base = try? MlxInference.base(ApmeSettings.loadMlxConfig().endpoint)
        let candidates = base.map { [$0 + "/v1/models", $0 + "/models"] } ?? []
        var resolved: [String] = []
        var success = false

        for endpoint in candidates {
            guard let url = URL(string: endpoint) else { continue }
            do {
                var request = URLRequest(url: url)
                request.timeoutInterval = 2
                let (data, response) = try await LocalProbeSession.shared.data(for: request)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard status == 200,
                      let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let rows = json["data"] as? [[String: Any]] else {
                    continue
                }
                resolved = Array(Set(rows.compactMap { row in
                    if let id = row["id"] as? String, !id.isEmpty { return id }
                    if let name = row["name"] as? String, !name.isEmpty { return name }
                    return nil
                }.filter { !$0.lowercased().contains("nanollava") })).sorted()
                if !resolved.isEmpty {
                    success = true
                    break
                }
            } catch {
                continue
            }
        }

        if success {
            mlxFailureCount = 0
            mlxNextInterval = Self.probeBaseInterval
            let pin = ApmeSettings.loadMlxConfig().model
            cachedMlxModelCatalog = resolved
            let config = ApmeSettings.loadMlxConfig()
            if let resident = try? await MlxInference.shared.resolve(endpoint: config.endpoint, pin: pin) {
                cachedMlxModels = [resident]
            } else { cachedMlxModels = [] }
        } else {
            mlxFailureCount += 1
            mlxNextInterval = min(mlxNextInterval * 2, Self.probeMaxInterval)
            // Keep last-known model list until we've seen N consecutive
            // failures; then clear so the UI reflects unavailability.
            if mlxFailureCount >= Self.probeStaleThreshold {
                cachedMlxModels = []
                cachedMlxModelCatalog = []
            }
        }

        if previous != cachedMlxModels || previousCatalog != cachedMlxModelCatalog || !previousResidency.isEqual(to: cachedMlxResidency) {
            broadcastStateUpdate()
            broadcastUsage()
        }
    }

    private func probeMlxResidency() async -> [String: Any] {
        let unknown: [String: Any] = ["known": false, "models": [] as [String]]
        guard let base = try? MlxInference.base(ApmeSettings.loadMlxConfig().endpoint),
              let url = URL(string: base + "/health") else { return unknown }
        var request = URLRequest(url: url); request.timeoutInterval = 2
        guard let (data, response) = try? await LocalProbeSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return unknown }
        if body["loaded_model"] is NSNull { return ["known": true, "models": [] as [String]] }
        if let model = body["loaded_model"] as? String, !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return ["known": true, "models": [model]]
        }
        return unknown
    }

    private static func pickMlxModels(catalog: [String], pin: String?) -> [String] {
        guard let model = try? MlxSafetyRules.select(loadedKnown: false, loaded: nil, catalog: catalog, requested: pin) else { return [] }
        return [model]
    }

    /// Probe the APME judge backend status. Returns a Sendable snapshot
    /// compatible with the CLI daemon's `JudgeBackendStatus` interface.
    private func probeJudgeBackend() async -> JudgeBackendStatus {
        let config = ApmeSettings.load()
        let backend = config.judge.backend
        let checkedAt = Int(Date().timeIntervalSince1970 * 1000)

        if backend == .mlx {
            let mlxConfig = ApmeSettings.loadMlxConfig()
            let endpoint = mlxConfig.endpoint

            // Reuse cached MLX models if available
            if !cachedMlxModels.isEmpty {
                return JudgeBackendStatus(
                    backend: backend.rawValue,
                    status: "ready",
                    model: cachedMlxModels.first ?? "unknown",
                    endpoint: endpoint,
                    checkedAt: checkedAt,
                    reason: nil
                )
            } else if await ApmeJudgeMlx.isReachable() {
                // Probe will have populated cachedMlxModels
                let model = cachedMlxModels.first ?? "unknown"
                return JudgeBackendStatus(
                    backend: backend.rawValue,
                    status: "ready",
                    model: model,
                    endpoint: endpoint,
                    checkedAt: checkedAt,
                    reason: nil
                )
            } else {
                return JudgeBackendStatus(
                    backend: backend.rawValue,
                    status: "unavailable",
                    model: nil,
                    endpoint: endpoint,
                    checkedAt: checkedAt,
                    reason: "MLX server unreachable. Start with `mlx_lm.server` or configure endpoint."
                )
            }
        } else if backend == .foundationModels {
            if ApmeJudgeFoundationModels.isAvailable {
                return JudgeBackendStatus(
                    backend: backend.rawValue,
                    status: "ready",
                    model: "foundation-models",
                    endpoint: nil,
                    checkedAt: checkedAt,
                    reason: nil
                )
            }
            return JudgeBackendStatus(
                backend: backend.rawValue,
                status: "unavailable",
                model: nil,
                endpoint: nil,
                checkedAt: checkedAt,
                reason: ApmeJudgeFoundationModels.unavailableReason
            )
        } else if backend == .api {
            if ApmeJudgeApi.isConfigured {
                return JudgeBackendStatus(
                    backend: backend.rawValue,
                    status: "ready",
                    // Resolved from the config, NOT `judgeModelLabel`. That
                    // label is eval-row provenance — it names the model that
                    // RAN, so before the first call it can only report the
                    // default, and a user who configured `claude-haiku-4-5`
                    // saw `claude-opus-5` in the judge status until an eval
                    // happened to run. Node's probe reports the resolved
                    // config value here too, unprefixed.
                    model: ApmeJudgeApi.resolveModel(config.judge.model, endpoint: config.judge.endpoint),
                    endpoint: nil,
                    checkedAt: checkedAt,
                    reason: nil
                )
            }
            return JudgeBackendStatus(
                backend: backend.rawValue,
                status: "unavailable",
                model: nil,
                endpoint: nil,
                checkedAt: checkedAt,
                reason: "API backend requires Anthropic key configuration"
            )
        }

        return JudgeBackendStatus(
            backend: backend.rawValue,
            status: "unknown",
            model: nil,
            endpoint: nil,
            checkedAt: checkedAt,
            reason: nil
        )
    }

    // MARK: - Command Forwarding

    private func forwardCommandToSession(_ cmd: [String: Any]) {
        guard let session = cachedSessions.first(where: { $0.agentType == "claude-code" }) else { return }
        Task {
            let url = URL(string: "http://127.0.0.1:\(session.port)/command")!
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try? JSONSerialization.data(withJSONObject: cmd)
            request.timeoutInterval = 2
            _ = try? await URLSession.shared.data(for: request)
        }
    }

    // MARK: - Shutdown

    private func prepareStandDown(transactional: Bool) -> HTTPServer.HTTPResponse {
        guard !startupStopped, !handoverPreparing else { return .json(["error": "handover busy"], status: 409) }
        do {
            let payload = try checkpointPayload(sealed: true)
            if transactional {
                let lease = UUID().uuidString
                checkpointLease = (lease, Date().addingTimeInterval(Double(DaemonParityRules.checkpointPrepareLeaseMs) / 1000))
                return .json(["status": "prepared", "continuity": payload, "lease": lease])
            }
            startupStopped = true
            Task { @DaemonActor in self.onStandDownRequested?() }
            return .json(["status": "standing_down", "continuity": payload])
        } catch { return .json(["error": "checkpoint persistence unavailable"], status: 503) }
    }

    private func commitStandDown(lease: String?, id: String?) -> HTTPServer.HTTPResponse {
        guard !startupStopped, handoverPreparing, let current = checkpointLease, current.id == lease,
              let id, let payload = try? checkpointPayload(sealed: true),
              DaemonCheckpointStore.parse(payload)?.id == id else {
            return .json(["error": "stale handover lease"], status: 409)
        }
        checkpointLease = nil; startupStopped = true
        Task { @DaemonActor in self.onStandDownRequested?() }
        return .json(["status": "standing_down"])
    }

    func shutdown() async {
        startupStopped = true
        deviceSecurity?.stop(); deviceSecurity = nil
        wakeRecoveryTask?.cancel(); wakeRecoveryTask = nil
        esp32Ota.stop()
        let power = powerObservation; powerObservation = nil
        // IOKit callbacks and their disposal share the main queue, but UI
        // responsiveness must never gate release of the daemon listener.
        Task { @MainActor in power?.stop() }
        relayPollTask?.cancel(); relayPollTask = nil
        relayUplink?.stop(); relayUplink = nil; relayHub.stop()
        githubCIPollTask?.cancel(); githubCIPollTask = nil
        antigravitySessionPollTask?.cancel(); antigravitySessionPollTask = nil
        githubCI.stop()
        calendarContext.stop(owner: calendarOwner)
        pocketAutonomy.flush()
        #if AGENTDECK_DOT_PREVIEW
        DotHost.shared.release(dotOwnership)
        #endif
        codexOtelSubagentFilter.close()
        DaemonLogger.shared.info("Daemon shutting down...")
        backgroundActivity.stop()
        networkMonitor?.cancel()
        networkMonitor = nil
        networkDebounceTask?.cancel()
        sessionPollTask?.cancel(); usagePollTask?.cancel(); adminApiPollTask?.cancel()
        zaiUsagePollTask?.cancel(); zaiUsagePollTask = nil
        ollamaPollTask?.cancel(); mlxPollTask?.cancel(); gatewayPollTask?.cancel()
        gatewayHealthTask?.cancel(); usageTickTask?.cancel()
        antigravityPollTask?.cancel()
        initialUsageTask?.cancel()
        codexBackgroundPollTask?.cancel(); codexBackgroundPollTask = nil
        displayStateResyncTask?.cancel(); displayStateResyncTask = nil

        Task { @MainActor in self.voiceAssistant?.stop() }
        openCodeObserver.stop()

        // Everything from here to the listener release below talks to something
        // that can stop answering: BLE peripherals, a serial TTY, the OpenClaw
        // gateway, a Pixoo over HTTP. None of it may gate the PORT.
        //
        // It used to. `stopAll()` is a task group over every module's stop(),
        // and a task group waits for all of its children — so one wedged module
        // meant `shutdown()` never reached `wsServer.stop()`. The quit path
        // survived that because AppDelegate arms a 3s watchdog and force-exits;
        // the reclaim and stand-down paths have no such backstop, so they simply
        // hung. On 2026-08-06 that left this daemon serving from fallback port
        // 9121 forever, having already announced it was reclaiming 9120.
        //
        // The budget is generous enough for the farewell frames these stops
        // exist to send (D200H / Pixoo / iDotMatrix paint an OFFLINE scene) and
        // finite enough that the port always comes back.
        await withBudget(seconds: 4, "module + relay teardown") { @DaemonActor [self] in
            await ObservedSteering.shared.endAllGates()
            await focusRelay.stop()
            await timelineRelay.stop()
            await logStream.stop()
            await gatewayProbe.stop()
            await displayMonitor.stop()
            await moduleManager.stopAll()
            if let gw = gatewayAdapter { await gw.stop() }
        }
        if let observer = pixooSettingsObserver {
            NotificationCenter.default.removeObserver(observer)
            pixooSettingsObserver = nil
        }
        if let observer = idotmatrixSettingsObserver {
            NotificationCenter.default.removeObserver(observer)
            idotmatrixSettingsObserver = nil
        }
        if let observer = displaySettingsObserver {
            NotificationCenter.default.removeObserver(observer)
            displaySettingsObserver = nil
        }
        if let registeredDaemonInfo {
            registry.deregister(sessionId)
            registry.removeDaemonInfo(ifMatching: registeredDaemonInfo)
            self.registeredDaemonInfo = nil
        }

        // Reached unconditionally now — see the budget above.
        await wsServer.stop()
        await httpServer.stop()

        DaemonLogger.shared.info("Daemon stopped")
        onShutdown?()
    }

    // MARK: - Helpers

    /// Convert an OpenClaw Gateway `tool_exec` timeline entry dict into the
    /// `(event, data)` shape the APME collector hook expects.
    ///
    /// Two responsibilities concentrated here so the routing decision stays
    /// testable and the call site stays small:
    ///
    /// 1. **Field extraction.** OpenClawAdapter exposes the real tool
    ///    name/input/output as out-of-band dict keys (`toolName`,
    ///    `toolInput`, `toolOutput`) alongside the human-readable `raw`
    ///    placeholder ("{name} · {status}"). Prefer the structured fields;
    ///    fall back to splitting `raw` on " · " for legacy entries that
    ///    pre-date the extras dict. Mirror the Claude Code hook payload
    ///    shape so existing ApmeCollector branches (recordStep,
    ///    allTodosCompleted, mergeEfficiencyJson) read the same keys.
    ///
    /// 2. **Start vs end routing.** OpenClaw's start-of-tool emit carries
    ///    `status="running"` plus an `input` payload — the adapter builds
    ///    that into a non-empty `detail` blob, so an `entry["detail"] != nil`
    ///    "has output" heuristic mis-routes every tool start as `tool_end`
    ///    (Codex stop-time review #5, 2026-05-16, surfaced in sqlite as
    ///    `tool · running` rows being marked `tool_end`). Strict rules:
    ///    - `status in {"complete","error","failed"}` → end (agent declared finish)
    ///    - non-nil `toolOutput` → end (real result captured)
    ///    - everything else (`status="running"/"pending"`, nil status, etc.) → start
    ///
    /// Static + nonisolated so unit tests can drive the function with any
    /// dict shape without instantiating the full daemon.
    static nonisolated func gatewayToolHookFromEntry(_ entry: [String: Any]) -> (event: String, data: [String: Any]) {
        let rawString = (entry["raw"] as? String) ?? ""
        let toolName: String = {
            if let explicit = entry["toolName"] as? String, !explicit.isEmpty { return explicit }
            // Fall back to splitting the legacy "{name} · {status}" shape.
            return rawString.components(separatedBy: " · ").first ?? rawString
        }()
        let status = entry["status"] as? String
        // Swift dicts that come from JSON wrap explicit nulls as `NSNull`,
        // so `dict["k"]` returns `Optional.some(NSNull())` — non-nil at the
        // Optional level. The fast `entry["toolOutput"] != nil` check used
        // to misread `"toolOutput": null` as "real output present" and
        // route a still-running tool as `tool_end` (Codex stop-time review
        // #6, 2026-05-16). Treat NSNull as absent here defensively even
        // though `OpenClawAdapter.firstJSONValue` already filters it on
        // the producer side — keeps the router robust to any future
        // emitter that forgets the same sanitization.
        let toolInput = Self.unwrapJSONValue(entry["toolInput"])
        let toolOutput = Self.unwrapJSONValue(entry["toolOutput"])

        var data: [String: Any] = [
            "session_id": "openclaw-gateway",
            "tool_name": toolName,
        ]
        if let toolInput { data["tool_input"] = toolInput }
        if let toolOutput { data["tool_response"] = toolOutput }
        if let status { data["status"] = status }

        let isEnd: Bool = {
            if status == "complete" || status == "error" || status == "failed" { return true }
            if toolOutput != nil { return true }
            return false
        }()
        return (event: isEnd ? "tool_end" : "tool_start", data: data)
    }

    /// Return the dictionary value only when it's a real Swift value —
    /// nil for both "key absent" and "key present with JSON `null`"
    /// (which arrives as `NSNull`). Used by `gatewayToolHookFromEntry`
    /// so a null `toolOutput` from a producer that forgot to filter NSNull
    /// doesn't trip the routing or leak into the APME payload.
    static nonisolated func unwrapJSONValue(_ value: Any?) -> Any? {
        guard let value else { return nil }
        if value is NSNull { return nil }
        return value
    }

    // MARK: - chat turn anchors
    //
    // sessionId-keyed open-turn anchor: note on each UserPromptSubmit,
    // claim on each Stop hook. See `ChatTurnAnchorTracker` for why this
    // replaced the FIFO queue (lost-Stop off-by-one drift + TTL-dropped
    // anchors on long turns).

    // Wrapper accessors for the two `ChatTurnAnchorTracker` instances.
    // Kept as methods (not direct tracker access) so call sites read as
    // "note/claim the session's turn anchor".
    func noteClaudeChatStart(sid: String, ts: Double) {
        claudeTurnAnchors.noteChatStart(sid: sid, ts: ts)
    }

    func claimClaudeOpenTurnAnchor(sid: String) -> Double? {
        claudeTurnAnchors.claimOpenTurn(sid: sid)
    }

    func clearClaudeTurnAnchor(sid: String) {
        claudeTurnAnchors.clear(sid: sid)
    }

    func noteCodexChatStart(sid: String, ts: Double) {
        codexTurnAnchors.noteChatStart(sid: sid, ts: ts)
    }

    /// The open Codex turn's chat_start ts. Used by mid-turn stamps like
    /// `tool_exec.startedAt` — the tool belongs to the turn currently
    /// generating (the most recent chat_start), and the anchor must not
    /// be consumed here: the Stop hook owns the claim (Codex stop-time
    /// review #10, 2026-05-17).
    private func peekCodexOpenTurnAnchor(sid: String) -> Double? {
        codexTurnAnchors.peekOpenTurn(sid: sid)
    }

    func claimCodexOpenTurnAnchor(sid: String) -> Double? {
        codexTurnAnchors.claimOpenTurn(sid: sid)
    }

    func clearCodexTurnAnchor(sid: String) {
        codexTurnAnchors.clear(sid: sid)
    }

    private func sessionToDict(_ s: DaemonSessionEntry) -> [String: Any] {
        var d: [String: Any] = ["id": s.id, "port": s.port, "alive": true, "projectName": s.projectName]
        if let a = s.agentType { d["agentType"] = a }
        if s.controlMode == "observed", s.agentType == "claude-code" {
            d["voiceInputRoute"] = "turn-end"
        }
        if antigravityNativeIDs.contains(s.id), pushedSessionsById[s.id] == nil,
           AntigravitySessionSettings.accessGate.accepts(antigravitySnapshot.grantRevision),
           let observed = antigravitySnapshot.known.first(where: { "observed:antigravity:" + $0.conversationId == s.id }) {
            if let goal = observed.goal { d["goal"] = goal }
            if let task = observed.currentTask { d["currentTask"] = task }
        }
        if let st = s.state { d["state"] = st }
        if let mn = s.modelName { d["modelName"] = mn }
        if let ef = s.effortLevel { d["effortLevel"] = ef }
        if let pm = s.permissionMode { d["permissionMode"] = pm }
        if let tool = s.currentTool { d["currentTool"] = tool }
        if let options = s.options {
            d["options"] = options.map { option in
                option.mapValues { $0.value }
            }
        }
        if let navigable = s.navigable, navigable { d["navigable"] = true }
        if let q = s.question { d["question"] = q }
        if let pt = s.promptType { d["promptType"] = pt }
        // Clamp at the emission choke point: a dev-build daemon also ingests
        // ~/.agentdeck/sessions.json via Codable with no range check, and an
        // out-of-range weight on the wire aborts Android's whole sessions_list
        // decode (kotlinx Int overflow) before any client clamp can run.
        if let weight = s.weight { d["weight"] = SessionWeightRules.clamp(weight) }
        if let sa = s.startedAt {
            d["startedAt"] = sa
            // Per-session elapsed (seconds) for NTP-less devices (ESP32 D1 mosaic).
            if let elapsed = s.elapsedSec {
                d["elapsedSec"] = elapsed
            } else if let started = ISO8601DateFormatter().date(from: sa) {
                d["elapsedSec"] = max(0, Int(Date().timeIntervalSince(started)))
            }
        } else if let elapsed = s.elapsedSec {
            d["elapsedSec"] = elapsed
        }
        if let activity = sessionActivitySummary(s) { d["activity"] = activity }
        let rawCIID = ObservedAgentRules.rawSessionId(s.id)
        let ciNow = Date().timeIntervalSince1970
        let ciWait = ciWaits.snapshot(rawCIID, now: Self.wireEpochMs(ciNow * 1000)).map {
            githubCI.projection($0, sid: rawCIID, token: ciWaits.tokenFor(rawCIID), now: ciNow)
        }
        if let ciWait { d["waitingOn"] = ciWait } else { d["waitingOn"] = NSNull() }
        if let ciWait, !(s.state ?? "").hasPrefix("awaiting") {
            d["activity"] = "CI wait" + ((ciWait["pr"] as? Int).map { " #\($0)" } ?? "")
        }

        // Live child-agent census — a SECOND axis to `state`, not a correction
        // to it: a parent whose turn closed is genuinely idle while its
        // subagents keep working. Hooks key children by the BARE session uuid
        // while these rows are `observed:<agent>:<uuid>`, so normalize first.
        // Emitted with explicit zeros once a session has had children: a field
        // that vanishes when the last one exits latches its count on every
        // client that merges retain-on-absent.
        if let census = subagentSummary(for: ObservedAgentRules.rawSessionId(s.id)) {
            d["subagents"] = census
        }
        if let coord = coordinationTracker.summary(sessionId: ObservedAgentRules.rawSessionId(s.id)) {
            d["coordination"] = coord.dictionary
        }
        if let cm = s.controlMode {
            d["controlMode"] = cm
            // Will a device press on this row's options reach the agent? Typing
            // into the session's terminal needs subprocesses (tmux / osascript)
            // this daemon cannot spawn, so that rung is always out. The one
            // that is available is the ask-gate: while this daemon holds the
            // session's AskUserQuestion open, a press resolves that hook with
            // the user's choice. Sent as an explicit false when neither
            // applies, not omitted: decks merge retain-on-absent, and a flag
            // that only ever arrives as `true` latches one-way once a
            // CLI-daemon roster has been seen on the same device.
            if cm == "observed" {
                if let ask = pendingAskBySession[s.id], ask.gateRequestId != nil, ask.activeGroup != nil {
                    d["promptInstanceId"] = ask.promptInstanceId
                }
                if canAnswerOpenCodeQuestion(sessionId: s.id) {
                    d["promptInstanceId"] = openCodeWaits[s.id]?.first?.instance
                }
                d["liveAnswerable"] = d["promptInstanceId"] != nil
            }
        }
        if s.agentType == "opencode" {
            if s.controlMode == "observed" {
                d["controllerInput"] = s.controllerInput != false && isOpenCodePolling(s.id)
            }
            d["questionDetail"] = s.questionDetail ?? ""
        }
        else if let detail = s.questionDetail { d["questionDetail"] = detail }
        if let rid = s.requestId { d["requestId"] = rid }
        if let gi = s.askGroupIndex { d["askGroupIndex"] = gi }
        if let gc = s.askGroupCount { d["askGroupCount"] = gc }
        if s.stopRequested == true { d["stopRequested"] = true }
        if let qd = s.queuedDirectives, qd > 0 { d["queuedDirectives"] = qd }
        if let badge = reviewBadge(for: s.id) {
            d["reviewStatus"] = badge.status
            if let risk = badge.risk { d["reviewRisk"] = risk }
            if let findings = badge.findings { d["reviewFindings"] = findings }
        }
        return backgroundWork.project(Self.backgroundWorkKey(s.id), session: d, now: Self.backgroundNowMs())
    }

    /// The bare session id every background adapter keys on, whatever row form
    /// carries it (`observed:<agent>:`, `codex:`, `opencode:`).
    private static func backgroundWorkKey(_ rowId: String) -> String {
        let raw = ObservedAgentRules.rawSessionId(rowId)
        for prefix in ["codex:", openCodeSessionPrefix] where raw.hasPrefix(prefix) {
            return String(raw.dropFirst(prefix.count))
        }
        return raw
    }

    private nonisolated static func backgroundNowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// Rollout reads go through the `~/.codex` bookmark when one exists (the
    /// sandboxed app), falling back to a direct read (unsandboxed builds).
    private func codexBackgroundIO() -> CodexBackgroundTerminalIO {
        CodexBackgroundTerminalIO(
            readTail: { path, bytes in
                AppPreferences.shared.withCodexDirectoryAccess { _ in
                    CodexRolloutResponseReader.tailLines(atPath: path, maxBytes: bytes)
                } ?? CodexRolloutResponseReader.tailLines(atPath: path, maxBytes: bytes)
            },
            stat: { path in
                let read = { () -> String? in
                    guard let attrs = try? FileManager.default.attributesOfItem(atPath: path),
                          let size = attrs[.size] as? NSNumber, let modified = attrs[.modificationDate] as? Date else { return nil }
                    return "\(size.int64Value):\(Int64(modified.timeIntervalSince1970 * 1000))"
                }
                return AppPreferences.shared.withCodexDirectoryAccess { _ in read() } ?? read()
            },
            locate: { sid in
                AppPreferences.shared.withCodexDirectoryAccess { dir in
                    CodexRolloutResponseReader.locateRollout(
                        sessionId: sid, sessionsRoot: dir.appendingPathComponent("sessions", isDirectory: true))?.path
                } ?? CodexRolloutResponseReader.locateRollout(sessionId: sid)?.path
            },
            isAlive: { pid in
                // kill(pid, 0) answers EPERM for everything under the App
                // Sandbox; sysctl KERN_PROC_PID needs no entitlement and
                // returns an empty record for a pid that no longer exists.
                guard pid > 0 else { return nil }
                var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, Int32(pid)]
                var info = kinfo_proc()
                var size = MemoryLayout<kinfo_proc>.stride
                guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0 else { return nil }
                if size == 0 { return false }
                return size == MemoryLayout<kinfo_proc>.stride && Int(info.kp_proc.p_pid) == pid ? true : nil
            })
    }

    private func armCodexBackgroundPoll() {
        guard codexBackgroundPollTask == nil, !codexBackgroundTerminals.watchedSessions.isEmpty else { return }
        codexBackgroundPollTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(Double(CodexBackgroundTerminals.pollSeconds)))
                guard let self, !Task.isCancelled else { return }
                let io = self.codexBackgroundIO()
                let now = Self.backgroundNowMs()
                var changed = false
                for sid in self.codexBackgroundTerminals.watchedSessions {
                    changed = self.codexBackgroundTerminals.refresh(sid, io: io, work: &self.backgroundWork, now: now) || changed
                }
                if changed { self.broadcastSessionsList() }
                if self.codexBackgroundTerminals.watchedSessions.isEmpty {
                    self.codexBackgroundPollTask = nil
                    return
                }
            }
        }
    }

    /// Compact "what is this agent doing right now" one-liner — a single shared
    /// source so glance surfaces (XTeink X3 rows, device lists) all render the same
    /// text instead of each synthesizing its own. Awaiting sessions surface the
    /// pending question; working sessions surface the current tool. Returns nil
    /// when there's nothing meaningful to show (callers omit the line).
    /// Present-tense verb for a tool name so the heuristic reads naturally.
    private static func verbForm(_ tool: String) -> String {
        switch tool {
        case "Edit", "MultiEdit", "Write", "NotebookEdit": return "Editing"
        case "Read": return "Reading"
        case "Bash": return "Running"
        case "Grep", "WebSearch": return "Searching"
        case "Glob": return "Finding"
        case "Task": return "Delegating"
        case "WebFetch": return "Fetching"
        case "TodoWrite": return "Planning"
        default: return tool
        }
    }

    /// Synchronous heuristic floor for the activity line.
    private static func quickActivity(_ s: DaemonSessionEntry) -> String? {
        let state = s.state ?? ""
        if state.hasPrefix("awaiting"), let q = s.question, !q.isEmpty {
            return String(q.prefix(72))
        }
        if let tool = s.currentTool, !tool.isEmpty {
            return verbForm(tool)
        }
        return nil
    }

    /// Resolve the per-session activity one-liner: a cached Foundation Models
    /// summary when current, else the heuristic — kicking off an async FM
    /// labeling whose result surfaces on a later sessions_list broadcast.
    private func sessionActivitySummary(_ s: DaemonSessionEntry) -> String? {
        let sig = "\(s.state ?? "")|\(s.currentTool ?? "")|\(s.question ?? "")"
        if let cached = sessionActivityCache[s.id], cached.sig == sig {
            return cached.summary
        }
        refreshSessionActivity(s, sig: sig)
        return Self.quickActivity(s)
    }

    /// Fire-and-forget FM labeling. Caches the result and re-broadcasts so the
    /// natural-language summary replaces the heuristic on the next paint.
    private func refreshSessionActivity(_ s: DaemonSessionEntry, sig: String) {
        // ISOLATION INVARIANT: the contains-check and the insert below must stay
        // in one synchronous isolated region. Do NOT introduce an `await`
        // between them — a suspension there lets a second call slip past the
        // guard and spawn a duplicate FM labeling job for the same session.
        // The matching `remove` lives in the Task's `defer` further down.
        guard !sessionActivityInflight.contains(s.id) else { return }
        // Nothing meaningful to label yet → keep the heuristic, don't spin up FM.
        guard (s.currentTool?.isEmpty == false) || (s.state?.hasPrefix("awaiting") == true) else { return }
        sessionActivityInflight.insert(s.id)
        let context = [
            s.projectName.isEmpty ? nil : "Project: \(s.projectName)",
            s.agentType.map { "Agent: \($0)" },
            s.currentTool.map { "Current tool: \($0)" },
            (s.state?.hasPrefix("awaiting") == true) ? s.question.map { "Awaiting answer to: \($0)" } : nil,
        ].compactMap { $0 }.joined(separator: "\n")
        Task { @DaemonActor [weak self] in
            guard let self else { return }
            defer { self.sessionActivityInflight.remove(s.id) }
            let summary = await TimelineSummarizer.labelActivity(context)
            guard let summary, !summary.isEmpty else { return }
            self.sessionActivityCache[s.id] = (sig, summary)
            self.broadcastSessionsList()
        }
    }

    // MARK: - System wake

    /// Recovery after the machine wakes. Called from the IOKit power callback,
    /// which runs off the daemon's executor — hence this hop.
    func handleSystemWake() {
        guard !startupStopped else { return }
        systemWakeRecoveries += 1
        DaemonLogger.shared.info("System wake — recovering sessions and devices")
        // Atomic refresh-then-broadcast: pulls live registry + pushed sessions,
        // enriches state, then broadcasts the freshly-rebuilt cachedSessions.
        // Calling broadcastSessionsList() directly after a discard-only
        // registry.listActive() would publish the pre-sleep snapshot.
        wakeRecoveryTask?.cancel()
        wakeRecoveryTask = Task { [weak self] in
            guard let self, !self.startupStopped, !Task.isCancelled else { return }
            await self.refreshSessions()
            guard !self.startupStopped, !Task.isCancelled else { return }
            await self.timelineRelay.sync()
            guard !self.startupStopped, !Task.isCancelled else { return }
            await self.wsServer.republishBonjour()
            guard !self.startupStopped, !Task.isCancelled else { return }
            await self.moduleManager.wakeAll()
            guard !self.startupStopped, !Task.isCancelled else { return }
            self.broadcastStateUpdate()
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard !self.startupStopped, !Task.isCancelled else { return }
            await self.fetchUsageRelayed()
            guard !self.startupStopped, !Task.isCancelled else { return }
            self.broadcastUsage()
        }
    }

    // MARK: - APME external task close

    /// Close whichever APME collector currently owns an active task for this
    /// session — gateway first (the macOS app's most common use is OpenClaw
    /// chats), then the Claude hook collector. Returns `false` only when
    /// neither had anything to close.
    ///
    /// Both collector reads and their close attempts MUST stay inside this one
    /// isolated method. The `/task/close` route used to inline them in a
    /// `MainActor.run` block, which made the "same tick" atomicity an artifact
    /// of where the daemon happened to be isolated. If the two reads were ever
    /// split across a suspension, a task rotating in between would let us close
    /// the wrong collector. Keeping it one synchronous isolated call makes that
    /// impossible regardless of which executor the daemon runs on.
    private func closeApmeTaskExternal(
        sessionId: String?,
        boundarySignal: String,
        outcome: String?
    ) -> (closed: Bool, where: String) {
        Self.closeApmeTaskExternal(
            gateway: apmeCollectorGateway,
            claude: apmeCollector,
            sessionId: sessionId,
            boundarySignal: boundarySignal,
            outcome: outcome
        )
    }

    /// Pure selection logic behind `/task/close`, lifted to a static so it is
    /// reachable from tests (a live `DaemonServer` needs bound sockets).
    /// Gateway is tried first and the Claude collector is only consulted when
    /// the gateway had nothing to close — never both.
    static func closeApmeTaskExternal(
        gateway: ApmeCollector?,
        claude: ApmeCollector?,
        sessionId: String?,
        boundarySignal: String,
        outcome: String?
    ) -> (closed: Bool, where: String) {
        if let gateway,
           gateway.closeTaskExternal(sessionId: sessionId, boundarySignal: boundarySignal, outcome: outcome) {
            return (true, "gateway")
        }
        if let claude,
           claude.closeTaskExternal(sessionId: sessionId, boundarySignal: boundarySignal, outcome: outcome) {
            return (true, "claude")
        }
        return (false, "none")
    }

    // MARK: - APME eval result handling

    /// Called on the main actor when ApmeRunner finishes an eval job.
    /// Persists turn-level outcome/composite and broadcasts an `apme_eval` WS
    /// event so the scorecard surfaces update. The timeline is an activity log
    /// only — eval results are no longer projected onto it (de-noise).
    private func handleApmeResult(_ result: ApmeEvalJobResult) {
        guard let store = apmeStore else { return }

        // Task-level branch (task_rollup eval — TodoWrite all-completed /
        // /clear / session_end boundary). Writes composite on the tasks row
        // (already done in runTaskEval) and emits a timeline/WS surface so
        // dashboards show the completed-task summary.
        if let taskId = result.taskId {
            guard let run = store.getRun(id: result.runId),
                  store.getTask(id: taskId) != nil
            else { return }
            let taskEvals = store.listEvalsForTask(taskId)
            let overall = taskEvals.first(where: { $0.metric == "overall" })?.score
                ?? result.overall ?? 0

            broadcastApmeEval(
                run: run,
                evals: taskEvals,
                overallScore: overall,
                outcome: "committed",
                compositeScore: overall,
                layer1SkippedReason: result.layer1SkippedReason
            )
            return
        }

        // Turn-level branch
        if let turnId = result.turnId {
            guard let run = store.getRun(id: result.runId) else { return }
            let turnEvals = store.listEvalsForTurn(turnId)
            guard let overall = turnEvals.first(where: { $0.metric == "overall" }) else { return }

            // Persist turn outcome + composite so category scorecards aggregate.
            store.updateTurn(id: turnId, fields: [
                "outcome": "committed",
                "compositeScore": overall.score,
            ])

            // WS broadcast — turn eval
            broadcastApmeEval(
                run: run,
                evals: turnEvals,
                overallScore: overall.score,
                outcome: "committed",
                compositeScore: overall.score,
                layer1SkippedReason: result.layer1SkippedReason
            )
            return
        }

        // Run-level branch
        guard let run = store.getRun(id: result.runId) else { return }
        let evals = store.listEvalsForRun(result.runId)
        let overall = evals.first(where: { $0.layer == "llm_judge" && $0.metric == "overall" })?.score
            ?? result.overall

        broadcastApmeEval(
            run: run,
            evals: evals,
            overallScore: overall,
            outcome: run.outcome,
            compositeScore: run.compositeScore,
            layer1SkippedReason: result.layer1SkippedReason
        )
    }

    /// Build + broadcast an `apme_eval` WebSocket event. Matches the JSON
    /// shape of `ADApmeRunSummary` (codegen'd from shared protocol.ts) so
    /// every viewer target — Android, Stream Deck+, ESP32, iOS, TUI — decodes
    /// it with the same struct.
    private func broadcastApmeEval(
        run: ApmeRun,
        evals: [ApmeEval],
        overallScore: Double?,
        outcome: String?,
        compositeScore: Double?,
        layer1SkippedReason: String? = nil
    ) {
        var runDict: [String: Any] = [
            "runId": run.id,
            "sessionId": run.sessionId,
            "agentType": run.agentType,
            "startedAt": run.startedAt,
            "evals": evals.map { e -> [String: Any] in
                var d: [String: Any] = [
                    "layer": e.layer,
                    "metric": e.metric,
                    "score": e.score,
                    "createdAt": e.createdAt,
                ]
                if let jm = e.judgeModel { d["judgeModel"] = jm }
                return d
            },
        ]
        if let v = run.modelId { runDict["modelId"] = v }
        if let v = run.projectName { runDict["projectName"] = v }
        if let v = run.taskPrompt { runDict["taskPrompt"] = v }
        if let v = run.taskCategory { runDict["taskCategory"] = v }
        if let v = outcome { runDict["outcome"] = v }
        if let v = compositeScore { runDict["compositeScore"] = v }
        if let v = overallScore { runDict["overallScore"] = v }
        if let v = run.endedAt { runDict["endedAt"] = v }
        if let v = run.inputTokens { runDict["inputTokens"] = v }
        if let v = run.outputTokens { runDict["outputTokens"] = v }
        if let v = run.costUsd { runDict["costUsd"] = v }
        if let v = run.exitCode { runDict["exitCode"] = v }
        if let v = layer1SkippedReason { runDict["layer1SkippedReason"] = v }

        let event: [String: Any] = [
            "type": "apme_eval",
            "run": runDict,
        ]
        broadcastRaw(event)
    }

    /// Resolve the projectName to stamp on a Codex timeline row. Falls back
    /// through the payload's cwd and the eviction-surviving per-thread cache
    /// so late rows (post-evict Stop hooks, rollout responses) keep their
    /// `[project]` attribution instead of degrading to the `[Codex CLI]`
    /// agent-tag fallback on every client.
    private func codexTimelineProjectName(sessionId: String, json: [String: Any]) -> String? {
        if let p = Self.nonEmptyString(pushedSessionsById[sessionId]?.projectName),
           p != Self.codexAppFallbackProjectName {
            codexProjectNameBySession[sessionId] = p
            return p
        }
        if let p = Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json)) {
            if codexProjectNameBySession.count > 1024 { codexProjectNameBySession.removeAll() }
            codexProjectNameBySession[sessionId] = p
            return p
        }
        return codexProjectNameBySession[sessionId]
            ?? Self.nonEmptyString(pushedSessionsById[sessionId]?.projectName)
    }

    /// Enrich a hook payload with `project_name` before handing it to the
    /// APME collector. Managed-bridge hooks carry the field, but direct
    /// `claude` installs don't — and the collector stamps its run's
    /// projectName straight from the payload, so without this the run (and
    /// every TASK header / projected row derived from it) has no project
    /// label and clients fall back to the agentType prefix. Prefer the
    /// session entry (the session_start switch case already resolved it
    /// from the payload's cwd), then resolve the payload directly for the
    /// lazy-openRun path where no entry exists yet.
    private func apmeEnrichedHookPayload(json: [String: Any], sessionId: String?) -> [String: Any] {
        if Self.nonEmptyString(json["project_name"] as? String) != nil { return json }
        var enriched = json
        if let sid = sessionId, let p = Self.nonEmptyString(pushedSessionsById[sid]?.projectName) {
            enriched["project_name"] = p
        } else if let p = Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json)) {
            enriched["project_name"] = p
        }
        return enriched
    }

    /// Source-specific hook names stop here. APME's run/turn/task model is
    /// agent-neutral; feeding `codex_user_prompt_submit` verbatim used to make
    /// it a harmless step row instead of a turn boundary, while excluding the
    /// event entirely lost it. Keep this pure and test-visible so the Swift
    /// mirror cannot silently drift from Node's `classifyObservedHookEvent`.
    nonisolated static func normalizeApmeObservedHook(
        event: String,
        json: [String: Any],
        sessionId: String?
    ) -> (event: String, payload: [String: Any])? {
        let source: (prefix: String, agentType: String)?
        if event.hasPrefix("codex_") {
            source = ("codex_", "codex-cli")
        } else if event.hasPrefix("opencode_") {
            source = ("opencode_", "opencode")
        } else if event.hasPrefix("hermes_") {
            source = ("hermes_", "hermes")
        } else {
            source = nil
        }

        var normalizedEvent = event
        var payload = json
        if let source {
            // A source-prefixed event without a durable native session id is
            // not safe to merge: Codex occasionally puts short turn-local ids
            // in session_id. The observation layer already rejected those;
            // do not mint an unrelated APME run with a fallback key.
            guard let sessionId, !sessionId.isEmpty else { return nil }
            normalizedEvent = String(event.dropFirst(source.prefix.count)).lowercased()
            if normalizedEvent == "turn_complete" { normalizedEvent = "stop" }
            // A Codex/OpenCode Interrupt is the user's Ctrl+C: the turn ended
            // with no Stop coming, and the collector must record it as
            // `interrupted`, never as a normal stop.
            if normalizedEvent == "interrupt" {
                normalizedEvent = "stop"
                payload["interrupted"] = true
            }
            payload["session_id"] = sessionId
            payload["agent_type"] = source.agentType
            // Hermes observer v1 calls this field `model`; the collector's
            // agent-neutral run contract reads `model_name`. Preserve the
            // measured identity without inventing one for blank tool hooks.
            if source.agentType == "hermes", let model = payload["model"] as? String,
               !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                payload["model_name"] = String(model.prefix(200))
            }
        } else {
            payload["agent_type"] = (payload["agent_type"] as? String) ?? "claude-code"
            if let sessionId, !sessionId.isEmpty { payload["session_id"] = sessionId }
        }

        // Only these names carry collector lifecycle semantics. Other source
        // events remain useful raw steps, but their prefix must be retained so
        // a permission/notification from one agent is never confused with
        // another agent's event family.
        let lifecycle = Set([
            "session_start", "session_end", "user_prompt_submit",
            "tool_start", "tool_end", "tool_failure", "stop",
        ])
        if source != nil, !lifecycle.contains(normalizedEvent) {
            normalizedEvent = event.lowercased()
        }
        return (normalizedEvent, payload)
    }

    /// Hermes supplies explicit model metadata but no Gateway usage event.
    /// Stamp the newly opened (or just closed) turn as well as the run; a
    /// run-only identity would leave the per-turn scorecard unattributed.
    static func recordHermesApmeHook(
        _ hook: (event: String, payload: [String: Any])?,
        sessionId: String, collector: ApmeCollector?
    ) {
        guard let hook, let collector else { return }
        collector.handleHook(event: hook.event, data: hook.payload)
        if let model = hook.payload["model_name"] as? String {
            collector.updateTurnIdentity(modelId: model, provider: nil, sessionId: sessionId)
        }
    }

    /// A Stop hook that names its model stamps the turn it just closed, as
    /// Node's Stop path does with `updateModel`: Codex hooks carry `model`,
    /// the OpenCode observer (v5) `model` plus `model_provider`. The run-open
    /// read of `model_name` never sees a model reported at Stop, so these
    /// turns carried no model on this daemon. Node also stamps at
    /// `session_end`; no hook producer sends a model there, and this daemon's
    /// `session_end` drops the run before a stamp could find it.
    static func stampApmeStopIdentity(
        _ hook: (event: String, payload: [String: Any])?, collector: ApmeCollector?
    ) {
        guard let hook, let collector, hook.event == "stop",
              let sessionId = nonEmptyString(hook.payload["session_id"]),
              let model = nonEmptyString(hook.payload["model"]) else { return }
        collector.updateTurnIdentity(
            modelId: String(model.prefix(200)),
            provider: nonEmptyString(hook.payload["model_provider"]).map { String($0.prefix(80)) },
            sessionId: sessionId)
    }

    /// Explicit new-turn signal for a Codex thread (`codex_session_start`,
    /// `codex_user_prompt_submit`, OTel `turnStart`). Clears the terminal
    /// record AND its tombstone (late progress from the *finished* turn can
    /// no longer reanimate the row), and promotes the thread to interactive
    /// when it re-engages after a terminal event — companion tasks are
    /// single-turn by construction, so a second turn on the same thread id
    /// is the interactive signature. Interactive threads skip the
    /// post-terminal fast evict and get the ordinary silence window.
    private func codexRegisterNewTurnSignal(sessionId: String) {
        if lastTerminalCodexEventBySession[sessionId] != nil
            || codexTerminalTombstoneBySession[sessionId] != nil,
           !codexInteractiveSessionIds.contains(sessionId) {
            codexInteractiveSessionIds.insert(sessionId)
            DaemonLogger.shared.debug("Hook", "Promoted codex session \(sessionId) to interactive (re-engaged after terminal event)")
        }
        lastTerminalCodexEventBySession.removeValue(forKey: sessionId)
        codexTerminalTombstoneBySession.removeValue(forKey: sessionId)
    }

    private func appendCodexChatStart(json: [String: Any], sessionId: String?) {
        guard let sessionId else { return }
        let prompt = claudeCodePromptText(from: json)
        guard !prompt.isEmpty, prompt != "Codex turn started" else { return }
        // Every prompt-bearing chat_start event opens a fresh turn.
        // Codex's turnStarted span carries `raw == "Codex turn started"`
        // and is filtered by the guard above, so this function only ever
        // sees the prompt event itself — one per turn.
        //
        // The historic "peek → upsert" branch overwrote the pending row's
        // text with a follow-up prompt (Codex stop-time review #9,
        // 2026-05-17); each prompt now emits its own row and notes its
        // own anchor. Noting the anchor also supersedes any unclaimed
        // previous turn whose Stop hook was lost — the next Stop then
        // claims THIS turn's anchor instead of drifting off-by-one.
        codexLastPromptTopicBySession.removeValue(forKey: sessionId)
        // A hook just opened a brand-new turn; invalidate any OTel turn
        // identity so a late `turnEnd` span from the PREVIOUS turn can no
        // longer match and drift-close this fresh one (Stop-drift guard).
        codexOtelTurnIdBySession.removeValue(forKey: sessionId)

        let ts = Date().timeIntervalSince1970 * 1000
        let raw = String(prompt.prefix(200))
        let detail = prompt.count > 100 ? String(prompt.prefix(1000)) : nil
        var entry = DaemonTimelineEntry(
            ts: ts,
            type: "chat_start",
            raw: raw,
            detail: detail,
            approvalId: nil,
            status: nil,
            agentType: "codex-cli",
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sessionId
        entry.projectName = codexTimelineProjectName(sessionId: sessionId, json: json)
        entry.startedAt = ts
        entry.taskId = apmeCollector?.activeTaskId(sessionId: sessionId)
        noteCodexChatStart(sid: sessionId, ts: ts)
        if let topic = Self.extractTopicHint(from: prompt) {
            codexLastPromptTopicBySession[sessionId] = topic
        }
        Task { await timelineStore.add(entry) }
        broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)] as [String: Any])
    }

    private func appendCodexToolEvent(json: [String: Any], sessionId: String?, completed: Bool) {
        guard let sessionId else { return }
        guard let tool = Self.usefulCodexToolName(json["tool_name"] as? String)
            ?? Self.usefulCodexToolName(json["tool"] as? String)
            ?? Self.usefulCodexToolName(codexCurrentToolBySession[sessionId]) else {
            if completed {
                codexCurrentToolBySession.removeValue(forKey: sessionId)
            }
            return
        }
        if completed {
            codexCurrentToolBySession.removeValue(forKey: sessionId)
        } else {
            codexCurrentToolBySession[sessionId] = tool
        }
        let toolInput = json["tool_input"] ?? json["input"] ?? json["arguments"] ?? json["args"]
        let inputSummary = Self.compactDebugValue(toolInput, max: 600)
        let status = completed ? "complete" : (json["status"] as? String)
        let rowSummary = Self.codexToolTimelineSummary(tool: tool, inputSummary: inputSummary, completed: completed)
        var detailParts: [String] = []
        if let status { detailParts.append("status: \(status)") }
        if let inputSummary, !inputSummary.isEmpty { detailParts.append(inputSummary) }
        var entry = DaemonTimelineEntry(
            ts: Date().timeIntervalSince1970 * 1000,
            type: "tool_exec",
            raw: rowSummary,
            detail: detailParts.isEmpty ? nil : detailParts.joined(separator: "\n"),
            approvalId: nil,
            status: status,
            agentType: "codex-cli",
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sessionId
        entry.projectName = codexTimelineProjectName(sessionId: sessionId, json: json)
        // tool_exec rows are intra-turn: peek (don't claim) the open
        // turn's anchor — the Stop hook owns the claim.
        entry.startedAt = peekCodexOpenTurnAnchor(sid: sessionId)
        Task { await timelineStore.add(entry) }
        broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)] as [String: Any])
    }

    private func codexReply(sessionId: String, json: [String: Any], requireCompletion: Bool) -> (text: String?, failed: Bool) {
        let bare = Self.codexBareId(sessionId)
        let since = apmeCollector?.activeTurnStartedAt(sessionId: sessionId)
        let path = Self.nonEmptyString(json["transcript_path"])
        func read(_ root: URL?) -> (text: String?, failed: Bool) {
            CodexRolloutResponseReader.latestTurn(sessionId: bare, sessionsRoot: root, path: path,
                                                 since: since, requireCompletion: requireCompletion)
        }
        return AppPreferences.shared.withCodexDirectoryAccess {
            read($0.appendingPathComponent("sessions", isDirectory: true))
        } ?? read(nil)
    }

    nonisolated static func inlineStopReply(_ json: [String: Any]) -> String? {
        for key in ["last_assistant_message", "assistant_response", "response", "output", "result"] {
            if let text = json[key] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        }
        return nil
    }

    private func appendCodexChatEnd(json: [String: Any], sessionId: String?, interrupted: Bool = false) {
        guard let sessionId else { return }
        let now = Date().timeIntervalSince1970 * 1000
        // Claim the open turn's anchor up front so both chat_response
        // and chat_end stamp the same anchor and a delayed peer Stop
        // hook can't reach in mid-handler.
        let claimedTs = claimCodexOpenTurnAnchor(sid: sessionId)
        let inline = Self.inlineStopReply(json)
        let rollout: (text: String?, failed: Bool) = inline == nil
            ? codexReply(sessionId: sessionId, json: json, requireCompletion: interrupted)
            : (nil, false)
        let assistantText = inline ?? rollout.text ?? ""
        let failed = assistantText.isEmpty && rollout.failed
        guard claimedTs != nil || !assistantText.isEmpty else {
            // No open turn AND no response body — nothing to anchor;
            // wipe only the session-scoped topic / tool to clear stale
            // labels.
            codexLastPromptTopicBySession.removeValue(forKey: sessionId)
            codexCurrentToolBySession.removeValue(forKey: sessionId)
            return
        }
        // Anchor fallback (see ChatTurnAnchorTracker.lastChatStart): a turn
        // whose open anchor was already claimed still anchors its response to
        // the session's last chat_start instead of shipping null. The guard
        // above stays on `claimedTs`, so a response-less late Stop still
        // returns early — no spurious "Completed" row.
        let startTs = claimedTs ?? codexTurnAnchors.lastChatStart(sid: sessionId)
        let projectName = codexTimelineProjectName(sessionId: sessionId, json: json)
        let turnTaskId = apmeCollector?.activeTaskId(sessionId: sessionId)
        if !assistantText.isEmpty {
            apmeCollector?.setTurnResponse(assistantText, sessionId: sessionId, chatEndTs: startTs)
        }
        if !assistantText.isEmpty {
            var respEntry = DaemonTimelineEntry(
                ts: now - 1,
                type: "chat_response",
                raw: String(assistantText.prefix(200)),
                detail: assistantText.count > 100 ? String(assistantText.prefix(1000)) : nil,
                approvalId: nil,
                status: nil,
                agentType: "codex-cli",
                repeatCount: nil,
                automated: nil
            )
            respEntry.sessionId = sessionId
            respEntry.projectName = projectName
            respEntry.startedAt = startTs
            respEntry.endedAt = now
            // Session-scoped lookup is essential: the old global accessor
            // could borrow another agent's active task under concurrency.
            respEntry.taskId = turnTaskId
            Task { await timelineStore.add(respEntry) }
            broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(respEntry)] as [String: Any])
        }

        let topicFromPrompt = codexLastPromptTopicBySession[sessionId]
        let providerRaw = AppPreferences.shared.timelineSummaryProvider
        let provider = TimelineSummarizer.SummaryProvider(rawValue: providerRaw) ?? .auto

        // Mirror appendClaudeCodeChatEnd: chat_end build + broadcast hops
        // into a Task so the LLM call doesn't block the Stop-hook handler.
        Task {
            let summary = assistantText.isEmpty
                ? nil
                : await TimelineSummarizer.summarize(assistantText, provider: provider)
            let topic = summary?.text ?? topicFromPrompt
            let durationSec = startTs.map { Int(((now - $0) / 1000).rounded()) }
            // "Interrupted" when this close was synthesized (session_end /
            // eviction with an open turn) — the turn's own Stop never fired,
            // so claiming "Completed" would be dishonest.
            var parts = [failed ? "Failed" : interrupted && assistantText.isEmpty ? "Interrupted" : "Completed"]
            if let durationSec { parts.append(DaemonTimelineStore.formatDurationSec(durationSec)) }
            if let topic { parts.append(topic) }
            var endEntry = DaemonTimelineEntry(
                ts: now,
                type: "chat_end",
                raw: parts.joined(separator: " · "),
                detail: assistantText.isEmpty ? nil : String(assistantText.prefix(1000)),
                approvalId: nil,
                status: nil,
                agentType: "codex-cli",
                repeatCount: nil,
                automated: nil
            )
            endEntry.sessionId = sessionId
            endEntry.projectName = projectName
            endEntry.startedAt = startTs
            endEntry.endedAt = now
            endEntry.taskId = turnTaskId
            endEntry.summaryKind = summary?.kind ?? (topic == nil ? nil : "heuristic")
            await timelineStore.add(endEntry)
            broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(endEntry)] as [String: Any])
        }

        // Cache cleanup synchronous on main actor — captured values above
        // are by-value so the in-flight Task is unaffected. The turn's
        // anchor was already claimed at the top of this handler.
        codexLastPromptTopicBySession.removeValue(forKey: sessionId)
        codexCurrentToolBySession.removeValue(forKey: sessionId)
    }

    /// Resolve the projectName to stamp on an OpenCode timeline row: the
    /// session entry's resolved name (skipping the "OpenCode" display
    /// fallback — an agent-name label on a timeline row is noise the
    /// clients' agent-tag fallback already covers), then the payload's cwd.
    /// `hermes_*` observer hooks (hooks/hermes-agentdeck). Mirrors the Node
    /// daemon's HermesSessions path: one observed row per conversation,
    /// prompt → response turns on the timeline, APME through the agent-neutral
    /// boundary, and no control surface — a read-only observer is not a prompt
    /// endpoint, so the row stays `controlMode: observed`. The global state
    /// machine is not driven, as on Node.
    private func handleHermesHook(event: String, json: [String: Any]) {
        let now = Date()
        guard case let .accept(boundary, sessionId) = hermesGate.admit(event: event, payload: json, now: now) else {
            DaemonLogger.shared.debug("Hook", "Hermes \(event) not admitted")
            return
        }
        // Hermes bypasses the generic Claude/Codex handler. Admit the same
        // normalized CI evidence here, using the bare id that roster encoding
        // reads, and clear it on the same conversation boundaries.
        let rawSid = ObservedAgentRules.rawSessionId(sessionId)
        let timestamp = Self.wireEpochMs(now.timeIntervalSince1970 * 1000)
        if ciWaits.note(rawSid, event: boundary, json: json, now: timestamp) {
            let wait = ciWaits.snapshot(rawSid, now: timestamp)
            var entry = DaemonTimelineEntry(ts: Double(timestamp), type: "scheduled",
                raw: wait == nil ? "CI wait ended · result unconfirmed" : "CI wait requested",
                detail: nil, approvalId: nil, status: nil,
                agentType: "hermes", repeatCount: nil, automated: nil)
            entry.sessionId = rawSid
            entry.summaryKind = "none"
            Task {
                if await timelineStore.add(entry, bypassSuppression: true) {
                    broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)])
                }
            }
        }
        let apmeHook = Self.normalizeApmeObservedHook(
            event: event,
            json: apmeEnrichedHookPayload(json: json, sessionId: sessionId),
            sessionId: sessionId
        )
        // The prompt boundary opens the task first so its chat row is tagged.
        if boundary == "user_prompt_submit" {
            Self.recordHermesApmeHook(apmeHook, sessionId: sessionId, collector: apmeCollector)
        }
        if boundary == "session_end" {
            if openCodeTurnAnchors.hasOpenTurn(sid: sessionId) {
                appendOpenCodeChatEnd(json: json, sessionId: sessionId, interrupted: true, agentType: "hermes")
            }
            removeHermesRow(sessionId)
        } else {
            var entry = pushedSessionsById[sessionId] ?? DaemonSessionEntry(
                id: sessionId, port: Int(port), pid: 0, projectName: "Hermes", agentType: "hermes",
                tmuxSession: nil, tty: nil, parentTty: nil, startedAt: ISO8601DateFormatter().string(from: now))
            if let name = Self.nonEmptyString(json["project_name"]) { entry.projectName = String(name.prefix(160)) }
            if let model = Self.nonEmptyString(json["model"]) { entry.modelName = String(model.prefix(200)) }
            entry.controlMode = "observed"
            switch boundary {
            case "user_prompt_submit":
                entry.state = "processing"
                entry.currentTool = nil
            case "tool_start":
                entry.state = "processing"
                entry.currentTool = Self.nonEmptyString(json["tool_name"]).map { String($0.prefix(120)) }
            case "tool_end":
                entry.currentTool = nil
            case "stop":
                entry.state = "idle"
                entry.currentTool = nil
            default:
                entry.state = entry.state ?? "idle"
            }
            pushedSessionsById[sessionId] = entry
            upsertIntoCachedSessions(entry)
            lastHookAtByPushedSession[sessionId] = now
            if boundary == "user_prompt_submit" {
                appendOpenCodeChatStart(json: json, sessionId: sessionId, agentType: "hermes")
            } else if boundary == "stop" {
                appendOpenCodeChatEnd(json: json, sessionId: sessionId,
                    interrupted: (json["interrupted"] as? Bool) == true, agentType: "hermes")
            }
            broadcastSessionsList()
        }
        if boundary != "user_prompt_submit" {
            Self.recordHermesApmeHook(apmeHook, sessionId: sessionId, collector: apmeCollector)
        }
    }

    private func removeHermesRow(_ sessionId: String) {
        ciWaits.forget(ObservedAgentRules.rawSessionId(sessionId))
        pushedSessionsById.removeValue(forKey: sessionId)
        cachedSessions.removeAll { $0.id == sessionId }
        lastHookAtByPushedSession.removeValue(forKey: sessionId)
        openCodeTurnAnchors.clear(sid: sessionId)
        openCodeLastPromptTopicBySession.removeValue(forKey: sessionId)
        openCodeLastResponseBySession.removeValue(forKey: sessionId)
        broadcastSessionsList()
    }

    /// Close conversations whose Hermes process exited without finalizing
    /// (one-shot `hermes -z` hard-exits; kill, crash) as a finalize would. In
    /// the App Sandbox `kill(pid, 0)` may be refused — that is `unknown`, and
    /// the silence TTL stays the backstop.
    private func sweepDepartedHermes() {
        let now = Date()
        let sweep = hermesGate.sweepDeparted(now: now)
        // A live Hermes CLI keeps its row: refresh the eviction clock too.
        for sessionId in sweep.refreshed where pushedSessionsById[sessionId] != nil {
            lastHookAtByPushedSession[sessionId] = now
        }
        for sessionId in sweep.closed {
            if openCodeTurnAnchors.hasOpenTurn(sid: sessionId) {
                appendOpenCodeChatEnd(json: [:], sessionId: sessionId, interrupted: true, agentType: "hermes")
            }
            apmeCollector?.handleHook(event: "session_end", data: ["session_id": sessionId, "agent_type": "hermes"])
            removeHermesRow(sessionId)
            DaemonLogger.shared.info("Hermes \(sessionId.prefix(22)): its process exited without finalizing; conversation closed")
        }
    }

    private func openCodeTimelineProjectName(sessionId: String, json: [String: Any]) -> String? {
        if let p = Self.nonEmptyString(pushedSessionsById[sessionId]?.projectName),
           p != Self.openCodeFallbackProjectName {
            return p
        }
        return Self.nonEmptyString(ProjectNameResolver.projectName(fromHookPayload: json))
    }

    /// Append a `chat_start` timeline entry for an `opencode_user_prompt_submit`
    /// hook — the Swift-daemon mirror of the Node pipeline's agent-neutral
    /// `user_prompt_submit` boundary (classifyObservedHookEvent), so a
    /// standalone `opencode` run gets the same prompt → response turn shape
    /// on the timeline as a direct `claude`/`codex` run.
    private func appendOpenCodeChatStart(json: [String: Any], sessionId: String?, agentType: String = "opencode") {
        guard let sessionId else { return }
        openCodeLastPromptTopicBySession.removeValue(forKey: sessionId)
        openCodeLastResponseBySession.removeValue(forKey: sessionId)
        let prompt = claudeCodePromptText(from: json)
        guard !prompt.isEmpty else { return }
        let ts = Date().timeIntervalSince1970 * 1000
        var entry = DaemonTimelineEntry(
            ts: ts,
            type: "chat_start",
            raw: String(prompt.prefix(200)),
            detail: prompt.count > 100 ? String(prompt.prefix(1000)) : nil,
            approvalId: nil,
            status: nil,
            agentType: agentType,
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sessionId
        entry.projectName = openCodeTimelineProjectName(sessionId: sessionId, json: json)
        entry.startedAt = ts
        entry.taskId = apmeCollector?.activeTaskId(sessionId: sessionId)
        // Newest chat_start IS the open turn (serial per session); the next
        // Stop claims exactly this ts — same self-healing semantics as the
        // Claude/Codex trackers.
        openCodeTurnAnchors.noteChatStart(sid: sessionId, ts: ts)
        if let topic = Self.extractTopicHint(from: prompt) {
            openCodeLastPromptTopicBySession[sessionId] = topic
        }
        Task { await timelineStore.add(entry) }
        broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)] as [String: Any])
    }

    private func appendOpenCodeToolEvent(json: [String: Any], sessionId: String?, completed: Bool) {
        guard let sessionId else { return }
        // The observer plugin sends the literal placeholder "tool" when
        // OpenCode's part carries no tool name — a row saying "tool" is noise
        // (usefulCodexToolName filters the same placeholders for Codex).
        guard let tool = Self.usefulCodexToolName(json["tool_name"] as? String) else { return }
        let inputSummary = Self.compactDebugValue(json["tool_input"], max: 600)
        var entry = DaemonTimelineEntry(
            ts: Date().timeIntervalSince1970 * 1000,
            type: "tool_exec",
            raw: Self.codexToolTimelineSummary(tool: tool, inputSummary: inputSummary, completed: completed),
            detail: inputSummary,
            approvalId: nil,
            status: completed ? "complete" : nil,
            agentType: "opencode",
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sessionId
        entry.projectName = openCodeTimelineProjectName(sessionId: sessionId, json: json)
        // tool_exec rows are intra-turn: peek (don't claim) the open turn's
        // anchor — the Stop hook owns the claim.
        entry.startedAt = openCodeTurnAnchors.peekOpenTurn(sid: sessionId)
        Task { await timelineStore.add(entry) }
        broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)] as [String: Any])
    }

    /// Append a `chat_response` (when the plugin captured assistant text) or
    /// a terminating `chat_end` for an `opencode_stop` hook. The normalized
    /// APME prompt boundary ran before this source-specific timeline path, so
    /// every row can use the session-scoped task id without borrowing another
    /// agent's task.
    /// Build timeline close rows for an OpenCode/Hermes turn end.
    ///
    /// Keeps `chat_response.raw` as the pure assistant reply snippet so
    /// Dashboard detail-redundancy, generic-lead promotion, and progress-reply
    /// folding behave identically to Claude/Codex, while abnormal OpenCode
    /// terminations (`failed` / `interrupted`) always append a `chat_end` close
    /// row so failures never disappear behind partial/progress text.
    nonisolated static func openCodeTurnCloseEntries(
        sessionId: String,
        projectName: String?,
        taskId: String?,
        agentType: String = "opencode",
        assistantText: String,
        outcome: String?,
        interrupted: Bool = false,
        claimedTs: Double?,
        fallbackStartTs: Double?,
        lastResponseRaw: String?,
        topicFromPrompt: String?,
        nowMs: Double
    ) -> [DaemonTimelineEntry] {
        let wasInterrupted = interrupted || (agentType == "opencode" && outcome == "interrupted")
        let failed = agentType == "opencode" && outcome == "failed"
        let abnormal = wasInterrupted || failed
        let endLabel = wasInterrupted ? "Interrupted" : failed ? "Execution failed"
            : agentType != "opencode" ? "Completed"
            : outcome == "succeeded" ? "Turn ended (OpenCode reported success)" : "Turn ended"
        let snippet = String(assistantText.prefix(200))
        let detail: String? = assistantText.count > 100 ? String(assistantText.prefix(1000)) : nil

        guard let claimedTs else {
            // Response-only close (missed prompt hook): emit only for a new
            // normal reply, matching Node's `!openCodeAbnormalEnd && lastResponse?.raw !== respRaw`.
            guard !abnormal, !snippet.isEmpty, lastResponseRaw != snippet else { return [] }
            let ts = max(nowMs, fallbackStartTs ?? nowMs)
            var respEntry = DaemonTimelineEntry(
                ts: ts,
                type: "chat_response",
                raw: snippet,
                detail: detail,
                approvalId: nil,
                status: nil,
                agentType: agentType,
                repeatCount: nil,
                automated: nil
            )
            respEntry.sessionId = sessionId
            respEntry.projectName = projectName
            respEntry.startedAt = fallbackStartTs
            respEntry.endedAt = ts
            respEntry.taskId = taskId
            return [respEntry]
        }

        let startTs = claimedTs
        let respTs = abnormal ? max(nowMs - 1, startTs) : max(nowMs, startTs)
        var out: [DaemonTimelineEntry] = []
        if !snippet.isEmpty {
            var respEntry = DaemonTimelineEntry(
                ts: respTs,
                type: "chat_response",
                raw: snippet,
                detail: detail,
                approvalId: nil,
                status: nil,
                agentType: agentType,
                repeatCount: nil,
                automated: nil
            )
            respEntry.sessionId = sessionId
            respEntry.projectName = projectName
            respEntry.startedAt = startTs
            respEntry.endedAt = max(nowMs, respTs)
            respEntry.taskId = taskId
            out.append(respEntry)
        }
        if snippet.isEmpty || abnormal {
            // One close row whenever there is no response or the execution
            // ended abnormally. A reported execution outcome does not verify
            // the requested work.
            let endTs = !snippet.isEmpty ? max(nowMs, respTs + 1) : max(nowMs, startTs)
            let durationSec = max(0, Int(((endTs - startTs) / 1000).rounded()))
            var endRawParts: [String] = [endLabel, DaemonTimelineStore.formatDurationSec(durationSec)]
            if let t = topicFromPrompt { endRawParts.append(t) }
            var endEntry = DaemonTimelineEntry(
                ts: endTs,
                type: "chat_end",
                raw: endRawParts.joined(separator: " · "),
                detail: topicFromPrompt.map { "Prompt: \($0)" },
                approvalId: nil,
                status: nil,
                agentType: agentType,
                repeatCount: nil,
                automated: nil
            )
            endEntry.sessionId = sessionId
            endEntry.projectName = projectName
            endEntry.startedAt = startTs
            endEntry.endedAt = endTs
            endEntry.taskId = taskId
            endEntry.summaryKind = topicFromPrompt == nil ? nil : "heuristic"
            out.append(endEntry)
        }
        return out
    }

    private func appendOpenCodeChatEnd(json: [String: Any], sessionId: String?, interrupted: Bool = false, agentType: String = "opencode") {
        guard let sessionId else { return }
        let now = Date().timeIntervalSince1970 * 1000
        // Claim once at the top so chat_response and chat_end stamp the same
        // anchor and a delayed duplicate Stop claims nothing.
        let claimedTs = openCodeTurnAnchors.claimOpenTurn(sid: sessionId)
        let fallbackStartTs = openCodeTurnAnchors.lastChatStart(sid: sessionId)
        let assistantText = Self.inlineStopReply(json) ?? ""
        let outcome = json["execution_outcome"] as? String
        let projectName = openCodeTimelineProjectName(sessionId: sessionId, json: json)
        let topicFromPrompt = openCodeLastPromptTopicBySession[sessionId]
        openCodeLastPromptTopicBySession.removeValue(forKey: sessionId)
        let turnTaskId = apmeCollector?.activeTaskId(sessionId: sessionId)
        let entries = Self.openCodeTurnCloseEntries(
            sessionId: sessionId,
            projectName: projectName,
            taskId: turnTaskId,
            agentType: agentType,
            assistantText: assistantText,
            outcome: outcome,
            interrupted: interrupted,
            claimedTs: claimedTs,
            fallbackStartTs: fallbackStartTs,
            lastResponseRaw: openCodeLastResponseBySession[sessionId],
            topicFromPrompt: topicFromPrompt,
            nowMs: now
        )
        if let resp = entries.first(where: { $0.type == "chat_response" }) {
            openCodeLastResponseBySession[sessionId] = resp.raw
        }
        if !assistantText.isEmpty {
            apmeCollector?.setTurnResponse(assistantText, sessionId: sessionId, chatEndTs: claimedTs ?? fallbackStartTs)
        }
        for entry in entries {
            Task { await timelineStore.add(entry) }
            broadcastRaw(["type": "timeline_event", "entry": claudeCodeEntryDict(entry)] as [String: Any])
        }
    }

    /// Append a `chat_start` timeline entry for a Claude Code UserPromptSubmit
    /// hook. Without this, Claude Code conversations appeared empty on the
    /// dashboard timeline while OpenClaw/OpenCode sessions showed full turns.
    private func appendClaudeCodeChatStart(json: [String: Any], sessionId: String?, taskId: String? = nil) {
        // Reset the per-session topic cache so a stale label from an
        // abnormally-closed prior turn doesn't leak into this row. The
        // turn anchor is (re)noted below — superseding an unclaimed
        // previous anchor is intentional: it is how a lost Stop hook
        // self-heals instead of shifting every later Stop's anchor.
        // session_end / stale-session paths call `clearClaudeTurnAnchor`
        // explicitly.
        if let sid = sessionId {
            claudeLastPromptTopicBySession.removeValue(forKey: sid)
        }
        let prompt = claudeCodePromptText(from: json)
        guard !prompt.isEmpty else { return }
        let snippet = String(prompt.prefix(200))
        let detail: String? = prompt.count > 100
            ? String(prompt.prefix(1000))
            : nil
        let ts = Date().timeIntervalSince1970 * 1000
        var entry = DaemonTimelineEntry(
            ts: ts,
            type: "chat_start",
            raw: snippet,
            detail: detail,
            approvalId: nil,
            status: nil,
            agentType: "claude-code",
            repeatCount: nil,
            automated: nil
        )
        entry.sessionId = sessionId
        entry.projectName = pushedSessionsById[sessionId ?? ""]?.projectName
        entry.startedAt = ts
        // Nest this chat row under its task header (deferred `task_start`).
        // Consecutive prompts share one taskId, so they group instead of each
        // rendering as a separate task. Parity with the Node daemon's chat_start.
        entry.taskId = taskId
        if let sid = sessionId {
            // Note this turn's anchor. Turns are serial per session, so
            // the newest chat_start IS the open turn — the next Stop
            // hook claims exactly this ts (Node daemon backscan parity).
            noteClaudeChatStart(sid: sid, ts: ts)
            if let topic = Self.extractTopicHint(from: prompt) {
                claudeLastPromptTopicBySession[sid] = topic
            }
        }
        Task { await timelineStore.add(entry) }
        broadcastRaw([
            "type": "timeline_event",
            "entry": claudeCodeEntryDict(entry),
        ] as [String: Any])
    }

    /// Append a `chat_response` (when `last_assistant_message` arrived) + a
    /// terminating `chat_end` for a Claude Code Stop hook.
    ///
    /// `interrupted: true` marks a force-close (session_end with an open turn,
    /// stale-session eviction): the close row reads "Interrupted" instead of
    /// dishonestly claiming "Completed" for a turn whose Stop never fired.
    private func appendClaudeCodeChatEnd(json: [String: Any], sessionId: String?, interrupted: Bool = false) {
        var assistantText = Self.inlineStopReply(json) ?? ""
        let now = Date().timeIntervalSince1970 * 1000
        let projectName = pushedSessionsById[sessionId ?? ""]?.projectName
        // Claim the open turn's anchor **once** at the top of the handler
        // so both chat_response and chat_end stamp the same anchor — and
        // so a delayed duplicate Stop can't re-claim it mid-handler.
        // Captured by value into the async Task body below; the tracker
        // is no longer mutated after this point in the current turn's
        // emit flow. nil for a duplicate/late Stop (turn already closed)
        // — the response-only fallback below still records the text.
        let claimedTs: Double? = sessionId.flatMap { claimClaudeOpenTurnAnchor(sid: $0) }
        // Anchor fallback: a duplicate / late Stop (or a response arriving
        // after the turn closed) claims nil even when the turn's chat_start is
        // still on the timeline. Stamp the session's last chat_start so the
        // answer anchors to its prompt instead of shipping null — a null anchor
        // orphaned the response in the client turn-merge ("답변만 튀어나옴";
        // timeline data audit 2026-07-13). Non-consuming, so it never mints a
        // spurious close row for an already-closed turn.
        let startTs: Double? = claimedTs ?? sessionId.flatMap { claudeTurnAnchors.lastChatStart(sid: $0) }
        // Transcript-tail fallback (Node daemon parity): Stop's
        // `last_assistant_message` is only ~18% reliable, and a force-close
        // has no payload at all — the transcript JSONL is the authoritative
        // record of the turn's final text. Only adopt text NEWER than the
        // turn's start when the start is known: a turn that produced no text
        // (killed mid-tool, or a genuine tool-only turn) would otherwise
        // re-emit the PREVIOUS turn's response as this turn's result. With no
        // known start, adopt only on a real Stop — a force-close without an
        // anchor has nothing to pin the text to. Sandboxed builds fail the
        // read and fall through to the plain close row.
        if assistantText.isEmpty {
            let tp = (json["transcript_path"] as? String)
                ?? sessionId.flatMap { claudeTranscriptPathBySession[$0] }
            if let tp, let tail = ClaudeTranscriptTailReader.lastAssistantText(transcriptPath: tp),
               startTs.map({ tail.tsMs >= $0 }) ?? !interrupted {
                assistantText = tail.text
            }
        }
        // APME: hand the resolved text to the collector HERE, on the same
        // branch that decides the timeline row. The only other caller sits on
        // the global PROCESSING→IDLE edge and reads the last `chat_end` — but
        // this handler emits `chat_end` only when there is NO response text, so
        // that lookup structurally cannot see a reply, and every hook-observed
        // turn archived a prompt with `response` NULL and no `assistant_message`
        // trajectory event (90 turns / 0 responses over three days). Passing
        // `chatEndTs: startTs` reuses the collector's late-Stop race guard: a
        // duplicate Stop carrying the previous turn's anchor is recognised as
        // stale and lands on the closed turn instead of clobbering a fresh one.
        if !assistantText.isEmpty {
            apmeCollector?.setTurnResponse(assistantText, sessionId: sessionId, chatEndTs: startTs)
        }
        if !assistantText.isEmpty {
            let snippet = String(assistantText.prefix(200))
            let detail: String? = assistantText.count > 100
                ? String(assistantText.prefix(1000))
                : nil
            var respEntry = DaemonTimelineEntry(
                ts: now - 1,
                type: "chat_response",
                raw: snippet,
                detail: detail,
                approvalId: nil,
                status: nil,
                agentType: "claude-code",
                repeatCount: nil,
                automated: nil
            )
            respEntry.sessionId = sessionId
            respEntry.projectName = projectName
            respEntry.startedAt = startTs
            respEntry.endedAt = now
            // Tag the response with THIS session's active task — same task
            // as its chat_start. Without this the answer row had no taskId,
            // so a Q&A turn's prompt and response landed in different task
            // buckets and rendered as separate tasks. Session-scoped lookup
            // is mandatory: the legacy global accessor stamped whichever
            // session most recently opened a task.
            respEntry.taskId = apmeCollector?.activeTaskId(sessionId: sessionId)
            Task { await timelineStore.add(respEntry) }
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(respEntry),
            ] as [String: Any])
        }
        // Only emit a chat_end turn-close row when there is NO chat_response to
        // act as the turn's completion row (a tool-only turn, or a Stop hook
        // with no last_assistant_message). When a chat_response was emitted
        // above it already marks the turn complete; the extra dimmed
        // "Completed · Ns · topic" row is redundant metadata that the dashboard
        // drops on render, and on the flat surfaces (Stream Deck plugin / TUI /
        // persisted timeline.json) it fragmented every Claude turn into three
        // rows. Keeping chat_start + chat_response matches the cleaner OpenClaw
        // turn shape and mirrors the Node bridge's emitCompletion.
        let topicFromPrompt = sessionId.flatMap { claudeLastPromptTopicBySession[$0] }

        // chat_end build + broadcast hops into a Task so it doesn't block the
        // Stop-hook handler. Reached only for response-less turns, so there is
        // no assistant text to summarize — the label is the prompt topic.
        // The session's taskId is captured on the MainActor BEFORE the hop —
        // a /clear or session_end can close the task while the Task body is
        // queued, and the row must carry the task it belonged to when the
        // turn ended (chat_start/chat_response already carry it; a bare
        // chat_end without one renders un-indented next to indented peers).
        let turnTaskId = apmeCollector?.activeTaskId(sessionId: sessionId)
        if assistantText.isEmpty {
        Task {
            let topic = topicFromPrompt
            let durationSec: Int? = startTs.map { Int(((now - $0) / 1000).rounded()) }
            // "Completed · {duration} · {prompt topic}" is the single
            // turn-close row for a response-less turn — "Interrupted · …"
            // when this is a force-close (the turn's Stop never fired).
            // High-entropy label (duration + topic) keeps
            // DaemonTimelineStore's 8 s exact-dedup from collapsing two
            // legitimate quick turns.
            var endRawParts: [String] = [interrupted ? "Interrupted" : "Completed"]
            if let d = durationSec { endRawParts.append(DaemonTimelineStore.formatDurationSec(d)) }
            if let t = topic { endRawParts.append(t) }
            let endRaw = endRawParts.joined(separator: " · ")
            var endEntry = DaemonTimelineEntry(
                ts: now,
                type: "chat_end",
                raw: endRaw,
                detail: topicFromPrompt.map { "Prompt: \($0)" },
                approvalId: nil,
                status: nil,
                agentType: "claude-code",
                repeatCount: nil,
                automated: nil
            )
            endEntry.sessionId = sessionId
            endEntry.projectName = projectName
            endEntry.startedAt = startTs
            endEntry.endedAt = now
            endEntry.taskId = turnTaskId
            endEntry.summaryKind = interrupted ? "none" : (topic == nil ? nil : "heuristic")
            await timelineStore.add(endEntry)
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(endEntry),
            ] as [String: Any])
        }
        } // if assistantText.isEmpty

        // Cache cleanup runs synchronously so a follow-up turn that fires
        // before the Task above completes still gets a clean session state.
        // The Task captured `startTs` / `topicFromPrompt` by value, so
        // mutating the dict here doesn't affect the in-flight chat_end
        // entry. The turn anchor was already claimed at the top of this
        // handler — nothing else to release.
        if let sid = sessionId {
            claudeLastPromptTopicBySession.removeValue(forKey: sid)
        }
    }

    private static func codexToolTimelineSummary(tool: String, inputSummary: String?, completed: Bool) -> String {
        let suffix = completed ? " completed" : ""
        guard let inputSummary, !inputSummary.isEmpty else {
            return "\(tool)\(suffix)"
        }
        let compact = inputSummary
            .replacingOccurrences(of: #"^\{"command":"([^"]+)".*$"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"^\{"file_path":"([^"]+)".*$"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"^\{"path":"([^"]+)".*$"#, with: "$1", options: .regularExpression)
        let trimmed = compact.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "\(tool)\(suffix)" }
        let capped = trimmed.count > 120 ? String(trimmed.prefix(119)) + "…" : trimmed
        return "\(tool)\(suffix): \(capped)"
    }

    /// Pull the user's prompt from either Claude Code's legacy `prompt` field
    /// or the newer `message.content` shape. Mirrors the collector's parsing.
    /// Slash-command XML envelopes (`<command-name>/merge</command-name>` …)
    /// collapse to their "/merge args" form — mirror of the shared
    /// `normalizeCommandPrompt` (shared/src/timeline.ts).
    private func claudeCodePromptText(from json: [String: Any]) -> String {
        let raw: String
        if let s = json["prompt"] as? String, !s.isEmpty { raw = s }
        else if let s = json["text"] as? String, !s.isEmpty { raw = s }
        else if let message = json["message"] as? [String: Any],
                let content = message["content"] as? String { raw = content }
        else { return "" }
        return Self.normalizeCommandPrompt(raw)
    }

    /// Mirror of shared/src/timeline.ts `questionReplyAnswers`: the typed
    /// answers of a Codex question-reply envelope, or nil when the text is not
    /// that envelope or holds no readable answer.
    nonisolated static func questionReplyAnswers(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let open = "<send_user_message_question_reply>", close = "</send_user_message_question_reply>"
        guard trimmed.hasPrefix(open), trimmed.hasSuffix(close), trimmed.count >= open.count + close.count else { return nil }
        let body = trimmed.dropFirst(open.count).dropLast(close.count)
        guard !body.contains(close),
              let rows = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [Any] else { return nil }
        let answers = rows.compactMap { row -> String? in
            guard let answer = (row as? [String: Any])?["answer"] as? String else { return nil }
            let value = answer.trimmingCharacters(in: .whitespacesAndNewlines)
            return value.isEmpty ? nil : value
        }
        return answers.isEmpty ? nil : answers.joined(separator: "\n")
    }

    /// Mirror of shared/src/timeline.ts `normalizeCommandPrompt`: collapse a
    /// Claude Code command XML envelope to "/name args"; pass anything else
    /// through unchanged.
    nonisolated static func normalizeCommandPrompt(_ text: String) -> String {
        if let answers = questionReplyAnswers(text) { return answers }
        guard text.contains("<command-name>") else { return text }
        guard let nameRange = text.range(
            of: #"<command-name>\s*/?[A-Za-z][\w:-]*\s*</command-name>"#,
            options: .regularExpression
        ) else { return text }
        var name = String(text[nameRange])
            .replacingOccurrences(of: "<command-name>", with: "")
            .replacingOccurrences(of: "</command-name>", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !name.hasPrefix("/") { name = "/" + name }
        var args = ""
        if let argsRange = text.range(of: #"<command-args>[\s\S]*?</command-args>"#, options: .regularExpression) {
            args = String(text[argsRange])
                .replacingOccurrences(of: "<command-args>", with: "")
                .replacingOccurrences(of: "</command-args>", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return args.isEmpty ? name : "\(name) \(args)"
    }

    private static func compactDebugValue(_ value: Any?, max: Int) -> String? {
        guard let value else { return nil }
        let text: String
        if JSONSerialization.isValidJSONObject(value),
           let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
           let json = String(data: data, encoding: .utf8) {
            text = json
        } else {
            text = String(describing: value)
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return trimmed.count > max ? String(trimmed.prefix(max - 1)) + "…" : trimmed
    }

    private static func doubleValue(_ value: Any?) -> Double? {
        if let n = value as? NSNumber { return n.doubleValue }
        if let d = value as? Double { return d }
        if let i = value as? Int { return Double(i) }
        return nil
    }

    /// Extract a short, high-entropy topic label from a response or prompt.
    /// Swift port of `extractTopicHint` in
    /// `shared/src/timeline-summarizer.ts:18`. Used by
    /// `appendClaudeCodeChatEnd` to keep `chat_end` rows distinct in the
    /// dashboard timeline so quick turns with the same rounded duration are
    /// not collapsed by the timeline store's exact-raw dedup.
    private static func extractTopicHint(from text: String) -> String? {
        guard text.count >= 5 else { return nil }
        var inCodeFence = false
        var candidate: String? = nil
        for rawLine in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = rawLine.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { continue }
            if line.hasPrefix("```") {
                inCodeFence.toggle()
                continue
            }
            if inCodeFence { continue }

            // Heading-only (e.g. "##" with no text)
            if line.range(of: #"^#{1,6}\s*$"#, options: .regularExpression) != nil { continue }

            // Strip leading markdown decorators
            var stripped = line
            // Remove leading list bullets / blockquote markers
            stripped = stripped.replacingOccurrences(
                of: #"^[\-\*]\s+"#, with: "", options: .regularExpression
            )
            stripped = stripped.replacingOccurrences(
                of: #"^>\s+"#, with: "", options: .regularExpression
            )
            // Strip leading heading hashes
            stripped = stripped.replacingOccurrences(
                of: #"^#{1,6}\s+"#, with: "", options: .regularExpression
            )
            // Strip surrounding bold/italic markers
            stripped = stripped.replacingOccurrences(
                of: #"\*\*([^*]+)\*\*"#,
                with: "$1",
                options: .regularExpression
            )
            stripped = stripped.replacingOccurrences(
                of: #"`([^`]+)`"#,
                with: "$1",
                options: .regularExpression
            )
            stripped = stripped.trimmingCharacters(in: .whitespaces)
            if stripped.count >= 3 {
                candidate = stripped
                break
            }
        }
        guard var snippet = candidate else { return nil }
        if snippet.count > 80 {
            snippet = String(snippet.prefix(77)) + "..."
        }
        // Drop common Korean filler prefixes so the label carries information.
        snippet = snippet.replacingOccurrences(
            of: #"^네[,.]?\s*"#, with: "", options: .regularExpression
        )
        snippet = snippet.replacingOccurrences(
            of: #"^(완료했습니다\.\s*|알겠습니다\.\s*|확인했습니다\.\s*)"#,
            with: "",
            options: .regularExpression
        )
        snippet = snippet.trimmingCharacters(in: .whitespaces)
        return snippet.isEmpty ? nil : snippet
    }

    /// Encode a DaemonTimelineEntry into the dict shape broadcastRaw expects —
    /// matches the key set `appendGatewayTimelineEntry` uses for round-trip.
    private func claudeCodeEntryDict(_ e: DaemonTimelineEntry) -> [String: Any] {
        Self.daemonTimelineEntryDict(e)
    }

    nonisolated static func buildTimelineHistoryEventForTest(from entries: [DaemonTimelineEntry]) -> [String: Any] {
        [
            "type": "timeline_history",
            "entries": entries.map { daemonTimelineEntryDict($0) },
        ]
    }

    /// Epoch-ms on the wire is an INTEGER, always.
    ///
    /// These stamps are held internally as `Double` (`Date().timeIntervalSince1970
    /// * 1000`), and serializing one straight out puts `1788215929418.106` on the
    /// wire. A strict client refuses that for an integer field, and the refusal is
    /// not local to the field: Android decodes the whole frame at once, so one
    /// fractional stamp inside a session's subagent census discarded the entire
    /// `sessions_list` — session roster, header count and every creature — with
    /// nothing in the log but a truncated "Unparsed WS message" (measured
    /// 2026-09-01, 242 consecutive frames). The Kotlin timeline fields survived
    /// only because they carry a lenient serializer added when this bit once
    /// before. Fixing it at the producer is what stops the next client from
    /// having to know.
    ///
    /// Guarded rather than a bare `Int(...)`: that conversion TRAPS on NaN or
    /// infinity, and a daemon that crashes on a malformed stamp is worse than one
    /// that emits a wrong-but-finite number.
    nonisolated static func wireEpochMs(_ value: Double) -> Int {
        DaemonTimelineEntry.wireEpochMs(value)
    }

    private nonisolated static func daemonTimelineEntryDict(_ e: DaemonTimelineEntry) -> [String: Any] {
        var dict: [String: Any] = [
            "ts": wireEpochMs(e.ts),
            "type": e.type,
            "raw": e.raw,
        ]
        // Host-local "HH:MM" stamped at the source. ESP32 devices run NTP in UTC
        // and have no timezone, so rendering `ts` directly shows a clock hours off
        // (e.g. 9h in KST); the TRMNL 7.5" ticker reads `localHm` for the wall time.
        // Mirrors the Node bridge `stampLocalHm` (bridge/src/bridge-core.ts); native
        // apps that derive HH:mm themselves simply ignore the extra field.
        if e.ts > 0 { dict["localHm"] = Self.localHmString(e.ts) }
        if let v = e.detail { dict["detail"] = v }
        if let v = e.approvalId { dict["approvalId"] = v }
        if let v = e.status { dict["status"] = v }
        if let v = e.agentType { dict["agentType"] = v }
        if let v = e.repeatCount { dict["repeatCount"] = v }
        if let v = e.automated { dict["automated"] = v }
        if let v = e.sessionId { dict["sessionId"] = v }
        if let v = e.projectName { dict["projectName"] = v }
        if let v = e.startedAt { dict["startedAt"] = wireEpochMs(v) }
        if let v = e.endedAt { dict["endedAt"] = wireEpochMs(v) }
        if let v = e.runId { dict["runId"] = v }
        // Without this, the daemon writes summaryKind into timeline.json
        // (Codable round-trip) but dashboards see nil over the live WS feed —
        // their own UI checks against summaryKind ("none" suppression, future
        // backend pill) silently no-op.
        if let v = e.summaryKind { dict["summaryKind"] = v }
        // Task hierarchy keys — `timelineIsInFlightTask` in the dashboard
        // pairs task_start ↔ task_end on `taskId`. Drop them from the live
        // broadcast and the pair lookup fails (UI guard returns false on
        // nil) so the leading task icon keeps spinning after /clear.
        if let v = e.taskId { dict["taskId"] = v }
        if let v = e.boundarySignal { dict["boundarySignal"] = v }
        // Task-judge verdict, attached on the SECOND `task_end` emit (5–30 s
        // after the boundary). Without these on the broadcast dict, the
        // dashboard task header never gets a score badge even though the
        // judge wrote the row to disk. Mirrors the four task* fields on
        // shared/src/timeline.ts::TimelineEntry.
        if let v = e.taskScore { dict["taskScore"] = v }
        if let v = e.taskOutcome { dict["taskOutcome"] = v }
        if let v = e.taskCategory { dict["taskCategory"] = v }
        if let v = e.taskSummary { dict["taskSummary"] = v }
        // Child identity. Clients key their own dedup and their dispatch-row
        // upsert off this; drop it from the broadcast and a live fan-out
        // collapses on the client exactly the way it used to on the daemon.
        if let v = e.subagentId { dict["subagentId"] = v }
        return dict
    }

    /// Format an epoch-millisecond timestamp as host-local "HH:MM". Uses
    /// `Calendar.current` (host timezone) — no shared DateFormatter so there's
    /// no cross-actor mutable state. Mirrors Node `stampLocalHm`.
    private nonisolated static func localHmString(_ tsMs: Double) -> String {
        let date = Date(timeIntervalSince1970: tsMs / 1000.0)
        let c = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    /// Pure-function core of the orphan reaper: scan a snapshot of timeline
    /// entries and return the synthetic `task_end` rows that need to be
    /// upserted to close every `task_start` lacking a matching pair. Side-
    /// effect-free so tests can drive it without standing up an actor or
    /// the disk path; the live wrapper `reapOrphanTaskStarts()` calls
    /// this, then applies each result via `timelineStore.upsert` +
    /// `broadcastRaw`.
    nonisolated static func computeOrphanTaskEnds(from snapshot: [DaemonTimelineEntry]) -> [DaemonTimelineEntry] {
        var closedTaskIds = Set<String>()
        for e in snapshot where e.type == "task_end" {
            if let id = e.taskId, !id.isEmpty { closedTaskIds.insert(id) }
        }
        var result: [DaemonTimelineEntry] = []
        for start in snapshot where start.type == "task_start" {
            guard let taskId = start.taskId, !taskId.isEmpty else { continue }
            if closedTaskIds.contains(taskId) { continue }
            let startedAtMs = start.startedAt ?? start.ts
            // Anchor the synthetic end 1ms after the task's LAST known row so
            // it sorts below the turns it closes — anchoring at task_start+1
            // rendered "TASK END" directly under its header, ABOVE every turn
            // of the task. That last row also gives an honest lower-bound
            // duration ("Interrupted · ~55m"); "–" remains only for a task
            // with no other rows (endedAt stays nil in that case so clients
            // don't render a fabricated duration). Mirrors
            // BridgeTimelineStore.reapOrphanTaskStarts.
            var lastTs = startedAtMs
            for e in snapshot where e.type != "task_start" && e.taskId == taskId && e.ts > lastTs {
                lastTs = e.ts
            }
            let approxSec = Int(((lastTs - startedAtMs) / 1000).rounded())
            result.append(DaemonTimelineEntry(
                ts: lastTs + 1,
                type: "task_end",
                raw: approxSec > 0
                    ? "Interrupted · ~\(DaemonTimelineStore.formatDurationSec(approxSec))"
                    : "Interrupted · –",
                agentType: start.agentType,
                projectName: start.projectName,
                sessionId: start.sessionId,
                startedAt: startedAtMs,
                endedAt: approxSec > 0 ? lastTs : nil,
                runId: start.runId,
                taskId: taskId,
                boundarySignal: "interrupted"
            ))
            // Track so a second orphaned `task_start` with the same taskId
            // (which would be a producer bug, not a normal state) doesn't
            // produce two synthetics for one logical task.
            closedTaskIds.insert(taskId)
        }
        return result
    }

    /// Chat-turn counterpart of `computeOrphanTaskEnds`: synthesize a
    /// `chat_end` for every persisted `chat_start` whose completion
    /// (chat_response / chat_end) never arrived — a session killed mid-turn
    /// (no Stop, no SessionEnd; e.g. a /merge skill removing its own
    /// worktree + tmux window) leaves the prompt row spinning "in progress"
    /// forever on every dashboard.
    ///
    /// Only rows older than `staleMs` close (default: the 30-minute
    /// interactive idle TTL) so a live turn surviving a quick daemon restart
    /// is not falsely interrupted. Each synthetic is anchored after the
    /// turn's last same-session row but strictly BEFORE the session's next
    /// chat_start — a completion sorted after a newer prompt would stop that
    /// (possibly live) turn's spinner too. Mirrors
    /// BridgeTimelineStore.reapOrphanChatStarts.
    nonisolated static func computeOrphanChatEnds(
        from snapshot: [DaemonTimelineEntry],
        staleMs: Double = claudeInteractiveIdleTTL * 1000,
        now: Double = Date().timeIntervalSince1970 * 1000
    ) -> [DaemonTimelineEntry] {
        let sorted = snapshot.sorted { $0.ts < $1.ts }
        var result: [DaemonTimelineEntry] = []
        for (i, start) in sorted.enumerated() {
            guard start.type == "chat_start",
                  let sid = start.sessionId, !sid.isEmpty,
                  now - start.ts > staleMs else { continue }
            var nextStartTs = Double.infinity
            var completed = false
            var lastTurnTs = start.ts
            for j in (i + 1)..<sorted.count {
                let e = sorted[j]
                guard e.sessionId == sid else { continue }
                if e.type == "chat_start" { nextStartTs = e.ts; break }
                if e.type == "chat_response" || e.type == "chat_end" { completed = true; break }
                if e.ts > lastTurnTs { lastTurnTs = e.ts }
            }
            if completed { continue }
            let approxSec = Int(((lastTurnTs - start.ts) / 1000).rounded())
            var entry = DaemonTimelineEntry(
                ts: min(lastTurnTs + 1, nextStartTs - 1),
                type: "chat_end",
                raw: approxSec > 0
                    ? "Interrupted · ~\(DaemonTimelineStore.formatDurationSec(approxSec))"
                    : "Interrupted · –",
                agentType: start.agentType,
                projectName: start.projectName,
                sessionId: sid,
                startedAt: start.startedAt ?? start.ts,
                endedAt: nil,
                runId: start.runId,
                taskId: start.taskId,
                boundarySignal: nil
            )
            entry.summaryKind = "none"
            result.append(entry)
        }
        return result
    }

    /// Walk the persisted timeline and synthesize a `task_end` for every
    /// `task_start` whose pair was never written. Called once at startup,
    /// after `timelineStore.start()` has loaded entries from disk.
    ///
    /// The producer guarantees `task_start`/`task_end` pair emission within
    /// a single daemon lifetime via `ApmeCollector.closeTask` +
    /// `timelineEmitted` flag, but that flag is in-memory. If the daemon
    /// is killed mid-task, the next process boots with task_start rows
    /// on disk and no `activeTask` to close. The UI guard
    /// `timelineIsInFlightTask` (TimelineStripView.swift) treats those
    /// as in-flight and spins their leading icon forever — exactly the
    /// "/session-end 했는데 진행중처럼 나옴" report. This reaper closes
    /// the loop on the daemon side so the deception is bounded to a
    /// single startup, not a permanent UI lie.
    ///
    /// Idempotent: the upsert path matches by (type="task_end", taskId),
    /// so re-running the reaper on the next startup finds the synthetic
    /// task_end already there and is a no-op.
    private func reapOrphanTaskStarts() async {
        let snapshot = await timelineStore.getAll()
        let synthetics = Self.computeOrphanTaskEnds(from: snapshot)
        for synthetic in synthetics {
            await timelineStore.upsert(synthetic)
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(synthetic),
                "upsert": true,
            ] as [String: Any])
        }
        if !synthetics.isEmpty {
            DaemonLogger.shared.info("Timeline reaper: synthesized \(synthetics.count) task_end row(s) for orphaned task_start entries")
        }
        // Chat-turn pass runs DELAYED (5 min), not here: a live session's
        // long-running turn (agentic turns regularly exceed any fixed age
        // threshold) must not be force-closed at startup. By reap time the
        // live sessions have posted hooks and registered in
        // `lastHookAtByPushedSession`; their turns are skipped.
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5 * 60 * 1_000_000_000)
            await self?.reapOrphanChatStartsDelayed()
        }
    }

    /// Delayed chat-turn reaper pass — see `computeOrphanChatEnds`. Skips
    /// sessions that have posted any hook since this daemon started (provably
    /// alive; their pre-restart open turn still gets its real completion via
    /// the Stop path). `add` (not upsert) — chat closes have no taskId upsert
    /// key; the store's exact 8s dedup absorbs a double-run in one process,
    /// and the synthetic itself is a completion so the next startup's scan
    /// finds the turn closed (idempotent across restarts).
    private func reapOrphanChatStartsDelayed() async {
        let aliveSessions = Set(lastHookAtByPushedSession.keys)
        let snapshot = await timelineStore.getAll()
        let chatSynthetics = Self.computeOrphanChatEnds(from: snapshot).filter { e in
            e.sessionId.map { !aliveSessions.contains($0) } ?? true
        }
        for synthetic in chatSynthetics {
            await timelineStore.add(synthetic)
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(synthetic),
            ] as [String: Any])
        }
        if !chatSynthetics.isEmpty {
            DaemonLogger.shared.info("Timeline reaper: closed \(chatSynthetics.count) orphaned chat_start row(s) as interrupted")
        }
    }

    private func appendGatewayTimelineEntry(_ rawEntry: [String: Any]) {
        if rawEntry["timelineHidden"] as? Bool == true { return }
        var entry = DaemonTimelineEntry(
            ts: (rawEntry["ts"] as? NSNumber)?.doubleValue ?? rawEntry["ts"] as? Double ?? Date().timeIntervalSince1970 * 1000,
            type: rawEntry["type"] as? String ?? "event",
            raw: rawEntry["raw"] as? String ?? "",
            detail: rawEntry["detail"] as? String,
            approvalId: rawEntry["approvalId"] as? String,
            status: rawEntry["status"] as? String,
            agentType: rawEntry["agentType"] as? String ?? "openclaw",
            repeatCount: rawEntry["repeatCount"] as? Int,
            automated: rawEntry["automated"] as? Bool
        )
        entry.runId = rawEntry["runId"] as? String
        entry.projectName = rawEntry["projectName"] as? String
        entry.sessionId = rawEntry["sessionId"] as? String
        entry.startedAt = (rawEntry["startedAt"] as? NSNumber)?.doubleValue ?? rawEntry["startedAt"] as? Double
        entry.endedAt = (rawEntry["endedAt"] as? NSNumber)?.doubleValue ?? rawEntry["endedAt"] as? Double
        entry.summaryKind = rawEntry["summaryKind"] as? String
        entry.taskId = rawEntry["taskId"] as? String
        entry.boundarySignal = rawEntry["boundarySignal"] as? String
        // Task-judge verdict fields — mirror the four task* keys on the
        // encode side (`claudeCodeEntryDict`). Without these, Gateway-origin
        // task_end rows with score data would silently drop their badge
        // metadata on the way into the store.
        entry.taskScore = (rawEntry["taskScore"] as? NSNumber)?.doubleValue ?? rawEntry["taskScore"] as? Double
        entry.taskOutcome = rawEntry["taskOutcome"] as? String
        entry.taskCategory = rawEntry["taskCategory"] as? String
        entry.taskSummary = rawEntry["taskSummary"] as? String
        // Gateway-origin task_end rows may arrive twice (initial boundary +
        // judge follow-up). Route through `upsert` so the score-bearing
        // follow-up merges with the existing row by (type, taskId) instead
        // of stacking a duplicate. Non-task entries fall through to `add`
        // because their stable key is (ts, type).
        if (entry.type == "task_end" && entry.taskId != nil) || rawEntry["upsert"] as? Bool == true {
            Task { await timelineStore.upsert(entry) }
        } else {
            // Gateway entries originate from the Node side (already projected /
            // external) — bypass the Phase 6 suppression so they're never
            // dropped when projection mode is on.
            Task { await timelineStore.add(entry, bypassSuppression: true) }
        }
        broadcastRaw(["type": "timeline_event", "entry": rawEntry, "upsert": rawEntry["upsert"] as? Bool ?? false] as [String: Any])
    }

    // MARK: - APME eval tick (30s loop)

    /// Runs once every 30s. Mirrors bridge/src/daemon-server.ts:951-990.
    private func apmeEvalTick() async {
        guard let store = apmeStore, let runner = apmeRunner else { return }

        Task { await runner.recoverOneLocalTask(now: Int(Date().timeIntervalSince1970 * 1000)) }

        // 1. Enqueue unevaluated runs (run-level layer-2 judge).
        let pending = store.listUnevaluatedRuns(limit: 5)
        for p in pending {
            runner.enqueue(runId: p.id)
        }

        // 2. Outcome detection on closed runs that don't have an outcome yet.
        //    Wait at least 10s after close so A/B + iteration windows resolve.
        let closedRuns = store.listRuns(limit: 20)
        let now = Int(Date().timeIntervalSince1970 * 1000)
        for r in closedRuns {
            guard let ended = r.endedAt, r.outcome == nil else { continue }
            if now - ended > 10_000 {
                if let eval = ApmeOutcomeEngine.evaluateOutcome(store: store, runId: r.id) {
                    await propagateOutcomeToTimeline(run: r, eval: eval)
                }
            }
        }

        // 3. Re-classify runs the session bridge didn't finish classifying.
        //    Phase 2: uses classifyRunSmart — rules first, LLM fallback when
        //    rules return .unknown. Default backend is on-device Foundation
        //    Models so the LLM path is free and cost-safe.
        let unclassified = store.listUnclassifiedRuns(limit: 5)
        for r in unclassified {
            let result = await ApmeClassifier.classifyRunSmart(store: store, runId: r.id)
            if result.category != .unknown {
                if let data = try? JSONEncoder().encode(result.signals),
                   let json = String(data: data, encoding: .utf8) {
                    store.updateRun(id: r.id, fields: [
                        "taskSignals": json,
                        "taskCategory": result.category.rawValue,
                        "taskCategorySource": result.source,
                    ])
                }
            }
        }

        // 4. Backfill turn outcome for code-category turns that never went
        //    through turn_judge. Keeps v_category_scorecard populated even
        //    when no judge ran on the turn.
        let needOutcome = store.listTurnsNeedingOutcome(limit: 20)
        for t in needOutcome {
            let evs = store.listEvalsForTurn(t.id)
            let overall = evs.first(where: { $0.layer == "turn_judge" && $0.metric == "overall" })
            var fields: [String: Any?] = ["outcome": "committed"]
            if let o = overall { fields["compositeScore"] = o.score }
            store.updateTurn(id: t.id, fields: fields)
        }

        // 5. Clean up orphaned runs — started long ago, never closed.
        let orphans = store.listOrphanedRuns(staleSec: 1800)
        for id in orphans {
            store.updateRun(id: id, fields: [
                "endedAt": now,
                "taskCategory": "_empty",
            ])
        }

        // 6. Reap ABANDONED runs — the ones step 5 cannot see. A daemon restart
        //    drops the in-memory session→run map, leaving every mid-session run
        //    with ended_at NULL forever. Those carry real prompts and turns, so
        //    they fail step 5's empty-shell predicate, and because their TASK
        //    also never closes they are never evaluated. Closing the run lets
        //    the eval queue pick it up; the task eval must be enqueued here
        //    because its normal trigger fires from the collector's in-memory
        //    close path, which is exactly what went missing.
        //    Mirrors bridge/src/daemon-server.ts step 5.
        let abandoned = store.listAbandonedRuns(staleSec: Self.apmeAbandonedRunStaleSec, limit: 5)
        for run in abandoned {
            if apmeCollector?.isLiveRun(run.id) == true { continue } // still owned by us
            let closedTasks = store.reapAbandonedRun(runId: run.id, endedAt: run.lastActivity)
            for task in closedTasks {
                // Judge only what there is something to judge. The backlog this
                // reaper drains predates the response-capture fix, so most of
                // those tasks hold prompts and tool calls but no reply —
                // scoring them would push "judged against silence" rows into
                // the scorecard, the noise `response_kind` exists to keep out.
                let hasReply = store.listTurnsForTask(task.id).contains {
                    guard let r = $0["response"] as? String else { return false }
                    return !r.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                }
                guard hasReply else { continue }
                runner.enqueueTask(runId: run.id, taskId: task.id,
                                   category: task.category, boundarySignal: task.boundarySignal)
            }
            DaemonLogger.shared.debug("APME", "reaped abandoned run \(run.id.prefix(8)) — \(closedTasks.count) task(s) closed")
        }
    }

    /// Inactivity after which an unclosed APME run is treated as abandoned and
    /// finalized. Deliberately generous: an orphan stays reapable forever, so
    /// closing it late costs nothing, while reaping a live run corrupts the unit
    /// being measured. Mirrors APME_ABANDONED_RUN_STALE_SEC in the Node daemon.
    private static let apmeAbandonedRunStaleSec = 7200

    /// Propagates APME outcome evaluation results directly to the task_end timeline row.
    /// Ensures real-time UI badge ("...") update synchronization right after SQLite commits.
    private func propagateOutcomeToTimeline(
        run: ApmeRun,
        eval: (
            outcome: ApmeOutcomeResult,
            efficiency: ApmeEfficiencyMetrics,
            composite: ApmeCompositeBreakdown
        )
    ) async {
        let snapshot = await timelineStore.getAll()
        // Seek the matching task_end row by taskId, runId or session-ended match
        if let existingIndex = snapshot.firstIndex(where: { e in
            e.type == "task_end" && (e.taskId == run.id || e.runId == run.id || (e.sessionId == run.sessionId && abs(e.ts - Double(run.endedAt ?? 0)) < 5000))
        }) {
            var updated = snapshot[existingIndex]
            updated.taskScore = eval.composite.composite
            updated.taskOutcome = eval.outcome.outcome.rawValue
            updated.taskCategory = run.taskCategory
            updated.taskSummary = eval.outcome.reason

            await timelineStore.upsert(updated)
            broadcastRaw([
                "type": "timeline_event",
                "entry": claudeCodeEntryDict(updated),
                "upsert": true
            ] as [String: Any])
            DaemonLogger.shared.debug("APME", "Propagated outcome to timeline row for run \(run.id.prefix(8)): score=\(eval.composite.composite)")
        }
    }
}

// MARK: - chat turn anchor tracker (per-session)
//
// Replaces the chat_start ts FIFO queue (Codex review #8). The FIFO was
// only correct while every turn's Stop hook actually arrived: one lost
// Stop left an orphaned head, and every later Stop then popped the
// *previous* turn's anchor — a permanent off-by-one that mis-anchored
// (or, past the queue's 10-minute TTL, dropped) every subsequent
// chat_response, which then rendered as a standalone row instead of
// merging into its turn. Claude's Stop hook is best-effort (~18%
// reliable on some paths per the DEV log), so lost-Stop drift dominated
// in practice; the TTL additionally stripped anchors from legitimate
// >10-minute agentic turns.
//
// The tracker mirrors the Node daemon's Stop-time backscan
// (bridge/src/daemon-server.ts `boundary === 'stop'`: the most recent
// chat_start newer than the last completion IS the open turn). A session
// holds at most ONE open turn — `noteChatStart` supersedes any unclaimed
// anchor (its Stop is lost, or will arrive too late to matter), and
// `claimOpenTurn` hands the anchor to the first Stop and closes the
// turn so a duplicate/late Stop claims nothing. This self-heals after a
// lost Stop: the very next prompt re-syncs the anchor. Trade-off
// (identical to Node): if a follow-up prompt genuinely lands before the
// previous turn's Stop, that Stop anchors to the newer chat_start —
// accepted, since hook-observed turns are serial per session and the
// lost-Stop drift is the failure users actually saw.
//
// Kept as a standalone struct so the anchor mechanics stay unit-testable
// without the full daemon constructor.

struct ChatTurnAnchorTracker: Equatable, Sendable {
    /// The open (unclaimed) turn's chat_start ts per session, wall ms.
    /// Removed on claim — presence alone encodes "turn open". No TTL:
    /// a long-running turn stays claimable until its Stop arrives or a
    /// newer prompt supersedes it (Node daemon parity).
    private var openTurnTs: [String: Double] = [:]

    /// The most recent chat_start ts per session, RETAINED across claims
    /// (unlike `openTurnTs`, which `claimOpenTurn` consumes). Pure `startedAt`
    /// anchor fallback for a completion row whose open turn was already
    /// claimed — a duplicate / late Stop hook, or a `chat_response` arriving
    /// after the turn closed. Without it those rows shipped `startedAt = nil`,
    /// and a null anchor made the client turn-merge fall back to a permissive
    /// match that either cross-talked the answer onto a *newer* turn's row or
    /// (for a second response in one turn) rendered it standalone — the "답변만
    /// 튀어나옴" lone-response symptom the timeline data audit (2026-07-13)
    /// pinned to 42% of Swift `chat_response` rows. Cleared on `clear`
    /// (session_end / eviction — no turn left to anchor to). No TTL.
    private var lastChatStartTs: [String: Double] = [:]

    /// Record a new turn's chat_start anchor, superseding any unclaimed one.
    mutating func noteChatStart(sid: String, ts: Double) {
        openTurnTs[sid] = ts
        lastChatStartTs[sid] = ts
    }

    /// The open turn's anchor without consuming it — for mid-turn rows
    /// (tool_exec) that stamp the turn currently generating. nil once the
    /// turn was claimed by a Stop or no chat_start was seen.
    func peekOpenTurn(sid: String) -> Double? {
        openTurnTs[sid]
    }

    /// Claim the open turn's anchor for a Stop/turn-complete hook and
    /// close the turn. nil when the turn was already claimed (duplicate
    /// or late Stop) or no chat_start was seen.
    mutating func claimOpenTurn(sid: String) -> Double? {
        openTurnTs.removeValue(forKey: sid)
    }

    /// The session's most recent chat_start ts, surviving claims. Used ONLY
    /// as the `startedAt` anchor fallback when `claimOpenTurn` returned nil
    /// but a completion row is still being emitted — never as the open-turn
    /// decision (that stays `claimOpenTurn` / `hasOpenTurn`, so no spurious
    /// close rows are minted for an already-closed turn). nil until the first
    /// chat_start is seen for the session.
    func lastChatStart(sid: String) -> Double? {
        lastChatStartTs[sid]
    }

    /// True while a chat_start is pending its Stop — the "is there an
    /// unfinished turn to force-close?" check used by session_end and
    /// stale-session eviction.
    func hasOpenTurn(sid: String) -> Bool {
        openTurnTs[sid] != nil
    }

    mutating func clear(sid: String) {
        openTurnTs.removeValue(forKey: sid)
        lastChatStartTs.removeValue(forKey: sid)
    }
}

// MARK: - Errors

enum DaemonError: Error {
    case alreadyRunning(port: Int)
    case noPortAvailable
    case startupStopped
}

struct SendableDict: @unchecked Sendable {
    let value: [String: Any]
    init(_ value: [String: Any]) { self.value = value }
}

extension [String: Any] {
    var jsonData: Data? {
        // A `[String: Any]` is structurally a JSON object but its LEAVES are
        // unchecked, and one non-JSON leaf (a Date, a URL, a NaN) makes
        // `data(withJSONObject:)` raise an ObjC exception that `try?` cannot
        // catch — a crash, not a nil. `isValidJSONObject` validates recursively,
        // which is the whole guard.
        guard JSONSerialization.isValidJSONObject(self) else { return nil }
        return try? JSONSerialization.data(withJSONObject: self)
    }
}

// MARK: - PNG helpers

private extension Data {
    mutating func appendBE32(_ value: UInt32) {
        append(UInt8((value >> 24) & 0xFF))
        append(UInt8((value >> 16) & 0xFF))
        append(UInt8((value >> 8) & 0xFF))
        append(UInt8(value & 0xFF))
    }

    mutating func appendPNGChunk(type: [UInt8], data: Data) {
        appendBE32(UInt32(data.count))
        append(contentsOf: type)
        append(data)
        // CRC32 over type + data
        var crcData = Data(type)
        crcData.append(data)
        appendBE32(crc32(crcData))
    }
}

private func crc32(_ data: Data) -> UInt32 {
    var crc: UInt32 = 0xFFFFFFFF
    data.withUnsafeBytes { buffer in
        guard let bytes = buffer.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
        for i in 0..<data.count {
            let idx = Int((crc ^ UInt32(bytes[i])) & 0xFF)
            crc = crc32Table[idx] ^ (crc >> 8)
        }
    }
    return crc ^ 0xFFFFFFFF
}

private let crc32Table: [UInt32] = {
    var table = [UInt32](repeating: 0, count: 256)
    for i in 0..<256 {
        var c = UInt32(i)
        for _ in 0..<8 {
            if c & 1 != 0 {
                c = 0xEDB88320 ^ (c >> 1)
            } else {
                c = c >> 1
            }
        }
        table[i] = c
    }
    return table
}()
#endif
