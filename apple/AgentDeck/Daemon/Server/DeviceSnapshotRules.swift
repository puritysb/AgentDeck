import Foundation
import CoreFoundation

/// Policy and projection mirror shared/src/device-snapshot.ts; native replay gates both.
enum DeviceSnapshotRules {
    static let version = 1
    static let maxBytes = 32768
    static let headerBytes = 8192
    static let maxRows = 64
    static let maxString = 256
    static let timeoutMs = 5000
    static let maxConnections = 16
    static let sessionFields = ["id", "agentType", "projectName", "displayName", "state", "alive"]
    static let usageFields = ["fiveHourPercent", "sevenDayPercent", "usageStale"]
    static let windowFields = ["usedPercent", "windowMinutes", "resetsAt", "stale", "regularResetsAt", "available"]
    static let creditFields = ["hasCredits", "unlimited", "balance"]
    static func pick(_ input: Any?, _ fields: [String]) -> [String: Any] {
        guard let input = input as? [String: Any] else { return [:] }
        var result: [String: Any] = [:]
        for key in fields {
            if let string = input[key] as? String, string.utf8.count <= maxString { result[key] = string }
            else if let number = input[key] as? NSNumber, number.doubleValue.isFinite { result[key] = number }
        }
        return result
    }
    /// A truncated prompt or option list cannot be acted on safely. Drop
    /// the entire prompt while keeping the session visible and read-only.
    private static func controlRow(_ value: Any, _ row: [String: Any]) -> [String: Any] {
        guard let input = value as? [String: Any] else { return row }
        var base = row
        base["port"] = 0
        base["liveAnswerable"] = false
        base["controlMode"] = pick(input, ["controlMode"])["controlMode"]
        if let detail = input["questionDetail"], !(detail is NSNull), (detail as? String) != "" { return base }
        let fields = ["promptType", "requestId"]
        var info = pick(input, fields)
        for key in fields where input[key] != nil && !(input[key] is NSNull) {
            guard info[key] is String else { return base }
        }
        if let question = input["question"], !(question is NSNull) {
            guard let text = question as? String, text.utf8.count <= DeviceControlRules.questionBytes else { return base }
            info["question"] = text
        }
        if let options = input["options"], !(options is NSNull) {
            guard let choices = options as? [[String: Any]], choices.count <= DeviceControlRules.maxOptions else { return base }
            var projected: [[String: Any]] = []
            for choice in choices {
                let option = pick(choice, ["label", "index", "description", "kind", "recommended", "selected"])
                guard let label = option["label"] as? String, !label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return base }
                for key in ["description", "kind"] where choice[key] != nil && !(choice[key] is NSNull) {
                    guard option[key] is String else { return base }
                }
                if let value = choice["index"], !(value is NSNull) {
                    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                          n.doubleValue >= 0, n.doubleValue <= Double(DeviceControlRules.maxIndex),
                          n.doubleValue == Double(n.intValue) else { return base }
                }
                projected.append(option)
            }
            info["options"] = projected
        }
        if let answerable = input["liveAnswerable"] as? NSNumber, CFGetTypeID(answerable) == CFBooleanGetTypeID() {
            info["liveAnswerable"] = answerable.boolValue
        }
        return base.merging(info) { _, new in new }
    }

    /// Match the WSS wire encoding and budget in shared/src/device-snapshot.ts.
    static func controlData(_ event: [String: Any]) -> Data? {
        try? JSONSerialization.data(withJSONObject: event, options: .withoutEscapingSlashes)
    }

    private static func boundedControlEvent(_ event: [String: Any]) -> [String: Any]? {
        let key = event["type"] as? String == "sessions_list" ? "sessions" : "scopedLimits"
        guard let rows = event[key] as? [[String: Any]] else {
            guard let encoded = controlData(event), encoded.count <= DeviceControlRules.frameBytes else { return nil }
            return event
        }
        var result = event
        var kept = [[String: Any]]()
        result[key] = kept
        guard let envelope = controlData(result) else { return nil }
        var left = DeviceControlRules.frameBytes - envelope.count
        guard left >= 0 else { return nil }
        for var row in rows {
            if !kept.isEmpty { left -= 1 }
            guard var bytes = controlData(row)?.count else { return nil }
            if bytes > left, key == "sessions" {
                row = pick(row, sessionFields + ["controlMode"])
                row["port"] = 0
                row["liveAnswerable"] = false
                guard let fallback = controlData(row) else { return nil }
                bytes = fallback.count
            }
            if bytes > left { break }
            kept.append(row)
            left -= bytes
        }
        result[key] = kept
        return result
    }

    static func build(scopes: [String], sessions: Any, usage: Any, display: [String: Any]? = nil, control: Bool = false) -> [String: Any] {
        var events: [[String: Any]] = [["type": "surface_welcome", "protocol": 1, "profile": "display-only/v1", "capabilities": scopes.filter { $0.hasSuffix(".read") }]]
        if scopes.contains("sessions.read") {
            let rows = ((sessions as? [Any]) ?? []).prefix(maxRows).map { value in
                let row = pick(value, sessionFields)
                return control && scopes.contains(DeviceControlRules.scope) ? controlRow(value, row) : row
            }.filter {
                guard $0["id"] is String, $0["state"] is String, let alive = $0["alive"] as? NSNumber else { return false }
                return CFGetTypeID(alive) == CFBooleanGetTypeID()
            }
            events.append(["type": "sessions_list", "sessions": rows])
        }
        if scopes.contains("usage.read") {
            var event = pick(usage, usageFields)
            event["type"] = "usage_update"; event["claudeUsageSnapshot"] = true
            if let usage = usage as? [String: Any] {
                event["scopedLimits"] = ((usage["scopedLimits"] as? [Any]) ?? []).prefix(maxRows).map { pick($0, ["label", "percent"]) }
                if let input = usage["codexRateLimits"] as? [String: Any] {
                    var codex = pick(input, ["capturedAt"])
                    for name in ["primary", "secondary", "lunaReserve"] where input[name] is [String: Any] { codex[name] = pick(input[name], windowFields) }
                    if input["credits"] is [String: Any] { codex["credits"] = pick(input["credits"], creditFields) }
                    event["codexRateLimits"] = codex
                } else { event["codexRateLimits"] = NSNull() }
            }
            events.append(event)
        }
        if scopes.contains("display-state.read"), let display {
            var event: [String: Any] = ["type": "display_state"]
            if let on = display["displayOn"] as? NSNumber, CFGetTypeID(on) == CFBooleanGetTypeID() {
                event["displayOn"] = on
            }
            if let dim = display["dim"] as? [String: Any] { event["dim"] = pick(dim, ["enabled", "mode", "level"]) }
            events.append(event)
        }
        return ["version": version, "events": control ? events.compactMap(boundedControlEvent) : events]
    }
}
