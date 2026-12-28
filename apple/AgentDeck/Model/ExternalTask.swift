import Foundation

/// A local deck's display signal. Never a session or a command destination.
struct DeckAssistant: Codable, Sendable, Identifiable, Equatable {
    let id: String
    let phase: String
    let portrait: String?
    let portrait2x: String?
    let tile: String?
    // Local display adapter. Legacy advertisements cannot supply this field.
    let task: ExternalTaskObservation?
    private enum CodingKeys: String, CodingKey { case id, phase, portrait, portrait2x, tile }

    var personal: Bool {
        guard let task else { return true }
        return ExternalTaskArt.providers[task.provider]?.tab == true
    }

    var name: String {
        guard let task, let mark = ExternalTaskArt.providers[task.provider] else { return id.capitalized }
        return mark.name
    }
    var label: String {
        if task != nil { return ExternalTaskArt.labels[phase] ?? "Unknown" }
        if phase == "waiting" { return "Awaiting reply" }
        if phase == "answered" { return "Replied" }
        return phase.capitalized
    }

    /// Presentation only. Count the complete snapshot before clipping a grid.
    func taskTag(in snapshot: [DeckAssistant]) -> String? {
        guard let task else { return nil }
        let peers = snapshot.filter { $0.task?.provider == task.provider }
        guard peers.count > 1 else { return nil }
        let suffix = task.id.suffix(4)
        let matches = peers.map(\.id).filter { $0.hasSuffix(suffix) }.sorted()
        let code = suffix.uppercased()
        if matches.count > 1, let index = matches.firstIndex(of: id) {
            return "\(code)-\(index + 1)"
        }
        return code
    }

    func status(in snapshot: [DeckAssistant]) -> String {
        taskTag(in: snapshot).map { label + " · " + $0 } ?? label
    }

    /// Keep CLI receipts and desktop launchers in their slots. A new reply
    /// should change the label without moving a tab under a finger or pointer.
    static func stableTabPositions(_ visible: [DeckAssistant]) -> [DeckAssistant] {
        let slots = visible.indices.filter { index in
            guard let provider = visible[index].task?.provider else { return false }
            return ExternalTaskArt.providers[provider]?.tab == true
        }
        guard slots.count > 1 else { return visible }
        let tabs = slots.map { visible[$0] }.sorted {
            let left = $0.task?.provider ?? ""
            let right = $1.task?.provider ?? ""
            return left == right ? $0.id < $1.id : left < right
        }
        var rows = visible
        for (i, tab) in zip(slots, tabs) { rows[i] = tab }
        return rows
    }

    static let ids = ["muse", "pickle"]
    private static let phases = ["ready", "opening", "waiting", "answered", "blocked", "unknown", "error"]

    private static func pixels(_ value: String?, bytes: Int) -> String? {
        guard let value, value.utf8.count == ((bytes + 2) / 3) * 4,
              let data = Data(base64Encoded: value), data.count == bytes,
              data.base64EncodedString() == value else { return nil }
        return value
    }

    init(id: String, phase: String, portrait: String? = nil, tile: String? = nil,
         portrait2x: String? = nil, task: ExternalTaskObservation? = nil) {
        self.task = task
        self.id = id
        self.phase = phase
        self.portrait = Self.pixels(portrait, bytes: 16 * 16 * 4)
        self.tile = Self.pixels(tile, bytes: 8 * 8)
        self.portrait2x = Self.pixels(portrait2x, bytes: 32 * 32 * 4)
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try values.decode(String.self, forKey: .id),
                  phase: try values.decode(String.self, forKey: .phase),
                  portrait: try? values.decode(String.self, forKey: .portrait),
                  tile: try? values.decode(String.self, forKey: .tile),
                  portrait2x: try? values.decode(String.self, forKey: .portrait2x))
    }

    static func validated(_ rows: [DeckAssistant]) -> [DeckAssistant] {
        guard rows.count <= ids.count else { return [] }
        return ids.compactMap { id in rows.first { $0.id == id && phases.contains($0.phase) } }
    }

    static func fromWire(_ input: Any?) -> [DeckAssistant] {
        guard let rows = input as? [Any], rows.count <= ids.count else { return [] }
        return validated(rows.compactMap { item in
            guard let row = item as? [String: Any], let id = row["id"] as? String,
                  let phase = row["phase"] as? String else { return nil }
            return DeckAssistant(id: id, phase: phase, portrait: row["portrait"] as? String,
                                 tile: row["tile"] as? String, portrait2x: row["portrait2x"] as? String)
        })
    }

    func wire(compact: Bool = false) -> [String: String] {
        var row = ["id": id, "phase": phase]
        if !compact {
            row["portrait"] = portrait
            row["portrait2x"] = portrait2x
        }
        row["tile"] = tile
        return row
    }
}

/// Additional, private observations in sessions_list. A task handle cannot
/// start a session or answer a prompt, and a tab belongs to one connection.
struct ExternalTaskObservation: Codable, Equatable, Sendable {
    let id: String
    let provider: String
    let revision: Int64
    var state: String
    let canFocus: Bool
    var canCompose: Bool? = nil
    var offersComposer: Bool {
        canCompose == true && canFocus && state != "working" &&
            ExternalTaskArt.providers[provider]?.tab == true && valid
    }

    static func validKey(_ id: String, _ revision: Int64) -> Bool {
        revision > 0 && revision <= 9_007_199_254_740_991 && id.utf8.count == 16
            && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    var valid: Bool {
        guard Self.validKey(id, revision), let art = ExternalTaskArt.providers[provider] else { return false }
        if art.tab { return ExternalTaskArt.tabStates.contains(state) }
        return !canFocus && ExternalTaskArt.hookStates.contains(state)
    }

    func wire(readOnly: Bool = false) -> [String: Any] {
        var row: [String: Any] = ["id": id, "provider": provider, "revision": revision,
                                  "state": state, "canFocus": !readOnly && canFocus]
        if !readOnly && offersComposer { row["canCompose"] = true }
        return row
    }

    var display: DeckAssistant? {
        guard valid, let art = ExternalTaskArt.providers[provider] else { return nil }
        return DeckAssistant(id: id, phase: state, portrait: art.portrait, tile: art.tile, task: self)
    }
}

struct ExternalTaskSnapshot: Codable, Sendable, Equatable {
    let version: Int
    let items: [ExternalTaskObservation]

    var observations: [ExternalTaskObservation] {
        guard version == 1, items.count <= ExternalTaskArt.limit else { return [] }
        let rows = items.filter { $0.valid }
        guard Set(rows.map(\.id)).count == rows.count else { return [] }
        return rows
    }

    static func fromWire(_ input: Any?) -> [ExternalTaskObservation] {
        guard let value = input as? [String: Any], let items = value["items"] as? [Any],
              items.count <= ExternalTaskArt.limit,
              let data = try? JSONSerialization.data(withJSONObject: value),
              let snapshot = try? JSONDecoder().decode(Self.self, from: data) else { return [] }
        return snapshot.observations
    }

    static func displays(_ event: [String: Any]) -> [DeckAssistant] {
        let legacy = DeckAssistant.fromWire(event["assistants"])
        let tasks = fromWire(event["externalTasks"]).compactMap(\.display)
        return CompactAssistantPreview.paged(legacy + tasks)
    }
}

extension ExternalTaskSnapshot {
    /// Discard an unreadable item without hiding unrelated tasks. Count the
    /// original array before filtering and keep duplicate checks in observations.
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        version = try fields.decode(Int.self, forKey: .version)
        var list = try fields.nestedUnkeyedContainer(forKey: .items)
        var rows = [ExternalTaskObservation]()
        while !list.isAtEnd {
            guard list.currentIndex < ExternalTaskArt.limit else {
                throw DecodingError.dataCorruptedError(in: list, debugDescription: "Too many external tasks")
            }
            let item = try list.superDecoder()
            if let row = try? ExternalTaskObservation(from: item) { rows.append(row) }
        }
        items = rows
    }
}

/// The two-slot boards collapse equal providers. Match the firmware's stable
/// replacement order so an idle app cannot hide a failure or a running turn.
struct CompactAssistantPreview {
    let rows: [DeckAssistant]
    let hidden: Int

    static func name(_ app: DeckAssistant) -> String {
        guard let task = app.task else { return app.name }
        return ExternalTaskArt.providers[task.provider]?.name ?? app.name
    }

    private static func priority(_ app: DeckAssistant) -> Int {
        switch app.phase {
        case "input_requested": 6
        case "error", "blocked", "failed": 5
        case "opening", "waiting", "working": 4
        case "answered", "ended": 3
        case "unknown": 2
        case "watching": 1
        default: 0
        }
    }

    /// Matrix displays have no room for a handle. Each provider occupies
    /// one position, with its highest priority observation, across all pages.
    static func paged(_ input: [DeckAssistant]) -> [DeckAssistant] {
        guard input.contains(where: { $0.task != nil }) else { return input }
        var used = Set<String>()
        return input.sorted { priority($0) > priority($1) }.filter {
            used.insert($0.task?.provider ?? $0.id).inserted
        }
    }

    init(_ input: [DeckAssistant], limit: Int = 2) {
        let slots = min(2, max(0, limit))
        var visible = [DeckAssistant]()
        for app in input where slots > 0 {
            if let provider = app.task?.provider,
               let i = visible.firstIndex(where: { $0.task?.provider == provider }) {
                if Self.priority(app) > Self.priority(visible[i]) { visible[i] = app }
            } else if visible.count < slots {
                visible.append(app)
            } else {
                let i = slots == 1 || Self.priority(visible[0]) <= Self.priority(visible[1]) ? 0 : 1
                if Self.priority(app) > Self.priority(visible[i]) { visible[i] = app }
            }
        }
        rows = DeckAssistant.stableTabPositions(visible)
        hidden = input.count - visible.count
    }
}
