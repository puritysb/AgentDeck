import Foundation
import CoreFoundation

/// Swift peer of bridge/src/external-task-registry.ts. Mutated on DaemonActor.
/// CLI hooks outlive their short connection, tabs never do.
struct ExternalTaskRegistry {
    private struct Entry {
        var task: ExternalTaskObservation
        let owner: UUID?
    }
    private var entries: [String: Entry] = [:]
    private var closed: [String: Int64] = [:]
    // After a burst of closures, reject delayed starts through the last
    // discarded timestamp. Running turns and live tabs keep their own clocks.
    private var closedThrough: Int64 = 0

    var snapshot: [ExternalTaskObservation] {
        entries.values.map(\.task).sorted {
            let a = ExternalTaskArt.priority[$0.state] ?? .max
            let b = ExternalTaskArt.priority[$1.state] ?? .max
            if a != b { return a < b }
            if $0.revision != $1.revision { return $0.revision > $1.revision }
            return $0.id < $1.id
        }
    }

    private func integer(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let result = Int64(exactly: number.doubleValue) else { return nil }
        return result
    }

    private mutating func remember(_ id: String, revision: Int64) {
        // Eviction can revisit a turn receipt older than its session close.
        guard revision > (closed[id] ?? closedThrough) else { return }
        closed[id] = revision
        if closed.count > 64, let oldest = closed.values.min() {
            closedThrough = max(closedThrough, oldest)
            closed = closed.filter { $0.value > closedThrough }
        }
    }

    mutating func update(_ cmd: [String: Any], owner: UUID, now: Int64) -> Bool {
        guard cmd["type"] as? String == "external_task_update", integer(cmd["version"]) == 1,
              let id = cmd["id"] as? String, let revision = integer(cmd["revision"]),
              ExternalTaskObservation.validKey(id, revision),
              revision >= now - ExternalTaskTiming.maxLag, revision <= now + ExternalTaskTiming.maxAhead, revision > (closed[id] ?? 0),
              let provider = cmd["provider"] as? String,
              let mark = ExternalTaskArt.providers[provider],
              let state = cmd["state"] as? String else { return false }
        let prior = entries[id]
        if let prior {
            guard prior.task.provider == provider, prior.task.revision < revision,
                  !mark.tab || prior.owner == owner else { return false }
        }
        // Prompt mode can send the normal session close before the last stop.
        // Keep one neutral receipt even if either hook is late.
        let complete = provider == "copilot-cli" && state == "complete"
        let terminal = prior?.task.state == "ended" || prior?.task.state == "failed"
        if (prior == nil || (terminal && !mark.tab)) && revision <= closedThrough { return false }
        if provider == "copilot-cli" && (state == "closed" || (complete && terminal)) {
            remember(id, revision: revision)
            if !terminal { entries.removeValue(forKey: id) }
            return true
        }
        let canCompose = (cmd["canCompose"] as? NSNumber).map {
            CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue
        } ?? false
        let task = ExternalTaskObservation(id: id, provider: provider, revision: revision,
                                           state: complete ? "ended" : state, canFocus: mark.tab,
                                           canCompose: mark.tab && canCompose && state != "working" ? true : nil)
        guard task.valid, state != "unknown" else { return false }
        if prior == nil {
            if mark.tab && entries.values.contains(where: { $0.owner == owner }) { return false }
            if entries.count >= ExternalTaskArt.limit {
                guard let victim = entries.values.filter({ $0.owner == nil && $0.task.state != "working" && $0.task.state != "input_requested" })
                    .min(by: {
                        if $0.task.revision != $1.task.revision { return $0.task.revision < $1.task.revision }
                        return $0.task.id > $1.task.id
                    }) else { return false }
                remember(victim.task.id, revision: victim.task.revision)
                entries.removeValue(forKey: victim.task.id)
            }
        }
        entries[id] = Entry(task: task, owner: mark.tab ? owner : nil)
        return true
    }

    mutating func remove(_ owner: UUID) -> Bool {
        guard let row = entries.values.first(where: { $0.owner == owner }) else { return false }
        remember(row.task.id, revision: row.task.revision)
        entries.removeValue(forKey: row.task.id)
        return true
    }

    func target(_ cmd: [String: Any]) -> (owner: UUID, frame: [String: Any])? {
        guard cmd["type"] as? String == "external_task_focus", integer(cmd["version"]) == 1,
              let id = cmd["id"] as? String, let row = entries[id], let owner = row.owner,
              integer(cmd["revision"]) == row.task.revision else { return nil }
        var frame: [String: Any] = ["type": "external_task_focus", "version": 1, "id": id,
                                    "revision": row.task.revision]
        if let intent = cmd["intent"] {
            guard intent as? String == "compose", row.task.offersComposer else { return nil }
            frame["intent"] = "compose"
        }
        return (owner, frame)
    }

    mutating func sweep(now: Int64) -> Bool {
        if now - closedThrough > ExternalTaskTiming.maxLag { closedThrough = 0 }
        closed = closed.filter { now - $0.value <= ExternalTaskTiming.maxLag }
        var changed = false
        for (id, entry) in entries where entry.owner == nil {
            let age = now - entry.task.revision
            let running = entry.task.state == "working" || entry.task.state == "unknown"
            if age >= (running ? ExternalTaskTiming.working : 0) + ExternalTaskTiming.receipt {
                entries.removeValue(forKey: id)
                changed = true
            } else if entry.task.state == "working" && age >= ExternalTaskTiming.working {
                entries[id]?.task.state = "unknown"
                changed = true
            }
        }
        return changed
    }
}
