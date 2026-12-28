// SessionFormatters.swift — central session text helpers
//
// Three near-identical implementations of these helpers had been copied
// into `ControlTowerPanel`, `SessionJumpRow`, and `AttentionTheaterView`.
// The bodies drifted slightly each time a new agent type was added; this
// file makes it a single source of truth.

import Foundation

/// Human-readable label for an agent type id.
///
/// Matches the branding copy used throughout the UI. Must not abbreviate
/// "OpenClaw" (see memory `brand-direction.md`).
func displayAgentLabel(_ type: String?) -> String {
    switch type {
    case "claude-code": return "Claude"
    case "openclaw":    return "OpenClaw"
    case "codex-cli":   return "Codex CLI"
    case "codex-app":   return "Codex App"
    case "opencode":    return "OpenCode"
    case "antigravity": return "Antigravity"
    case "kiro-cli":    return "Kiro CLI"
    case "kiro-ide":    return "Kiro IDE"
    case "hermes":      return "Hermes"
    case "daemon":      return "Daemon"
    case .some(let t):  return t.replacingOccurrences(of: "-", with: " ").capitalized
    case nil:           return "Agent"
    }
}

/// Shorten a model id to a compact user-facing name.
/// e.g., "openrouter/anthropic/claude-opus-4-6-20261001" -> "opus-4-6",
/// "openai/gpt-5.1-codex-max" -> "5.1-codex-max".
///
/// Compiled once: this runs per session row per render, and
/// `String.range(of: .regularExpression)` recompiles the pattern every call.
private let displayModelDateSuffixRegex = try! NSRegularExpression(pattern: #"-\d{8}$"#)

func displayShortModelName(_ name: String, maxLength: Int? = nil) -> String {
    var s = name.trimmingCharacters(in: .whitespacesAndNewlines)
    for prefix in ["openrouter:", "api:"] {
        if s.hasPrefix(prefix) { s = String(s.dropFirst(prefix.count)) }
    }
    if let last = s.split(separator: "/").last {
        s = String(last)
    }
    for prefix in ["claude-", "gpt-", "o1-", "o3-"] {
        if s.hasPrefix(prefix) { s = String(s.dropFirst(prefix.count)) }
    }
    if let match = displayModelDateSuffixRegex.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
       let range = Range(match.range, in: s) {
        s = String(s[s.startIndex..<range.lowerBound])
    }
    if let maxLength {
        s = displayTruncatedMiddle(s, maxLength: maxLength)
    }
    return s
}

private func displayTruncatedMiddle(_ text: String, maxLength: Int) -> String {
    guard maxLength > 1, text.count > maxLength else { return text }
    let marker = "…"
    let visible = maxLength - marker.count
    guard visible > 1 else { return String(text.prefix(maxLength)) }
    let headCount = max(1, Int((Double(visible) * 0.62).rounded()))
    let tailCount = visible - headCount
    return String(text.prefix(headCount)) + marker + String(text.suffix(tailCount))
}

/// Convert an ISO 8601 timestamp into a compact relative-time string
/// suitable for inline badges ("<1m", "12m", "3h", "2d").
func displayRelativeTime(_ iso: String?) -> String? {
    guard let iso, !iso.isEmpty else { return nil }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let date = fractional.date(from: iso)
            ?? ISO8601DateFormatter().date(from: iso) else { return nil }
    let seconds = Int(Date().timeIntervalSince(date))
    if seconds < 60 { return "<1m" }
    let minutes = seconds / 60
    if minutes < 60 { return "\(minutes)m" }
    let hours = minutes / 60
    if hours < 24 { return "\(hours)h" }
    return "\(hours / 24)d"
}

/// One rule for which choices an attention surface may offer, and one path for
/// sending the answer.
enum AttentionAnswer {
    /// The choices the daemon put on the session's own row, or nil when the
    /// caller may only borrow the focused session's live prompt. A managed row
    /// counts too once the daemon says it can deliver the answer: the OpenClaw
    /// Gateway row is managed, has no terminal, and is never the focused PTY,
    /// so reading `controlMode` alone left it with no buttons at all.
    static func rowOptions(_ session: SessionInfo) -> [PromptOption]? {
        let options = session.options ?? []
        if session.controlMode == "observed" { return options }
        return session.liveAnswerable == true && !options.isEmpty ? options : nil
    }

    /// Choices small enough to answer in place (the Mac island).
    static func quickOptions(_ session: SessionInfo) -> [PromptOption] {
        guard canAnswer(session), session.liveAnswerable == true, session.question?.isEmpty == false,
              session.promptType != .multiSelect,
              let options = rowOptions(session), (1...3).contains(options.count),
              !options.contains(where: \.isFreeformInput) else { return [] }
        return options
    }

    /// Deny is a colour the eye relies on, so it follows the label, not the
    /// position: the second of three choices is "Always allow".
    static func isDeny(_ option: PromptOption) -> Bool {
        let label = option.label.lowercased()
        return label.hasPrefix("no") || label.hasPrefix("deny") || label.contains("don't") || label.contains("don\u{2019}t")
    }

    static func canAnswer(_ row: SessionInfo) -> Bool {
        guard row.alive, row.controllerInput != false, row.agentType != "hermes" else { return false }
        if row.controlMode == "observed" || row.agentType == "openclaw" {
            return row.liveAnswerable == true
        }
        return row.liveAnswerable != false
    }

    static func responseHint(_ row: SessionInfo) -> String {
        switch row.agentType {
        case "hermes": return String(localized: "Respond in Hermes to continue")
        case "openclaw": return String(localized: "Respond in OpenClaw to continue")
        case "opencode": return String(localized: "Respond in OpenCode to continue")
        default: return String(localized: "Respond in the terminal to continue")
        }
    }

    /// Preserve the displayed question and identity through a roster change.
    /// Older hosts with no instance ID still accept a session-scoped echo.
    static func command(_ index: Int, for session: SessionInfo, question: String?) -> PluginCommand? {
        guard canAnswer(session), !session.id.isEmpty else { return nil }
        if let instance = session.promptInstanceId, !instance.isEmpty {
            guard let question, !question.isEmpty else { return nil }
            return .promptDecision(sessionId: session.id, promptInstanceId: instance,
                                   decisionId: UUID().uuidString, question: question, index: index)
        }
        if let requestId = session.requestId, requestId.hasPrefix("ocperm:") {
            guard let choice = ObservedAgentRules.openCodePermissionChoices.first(where: { $0.index == index }) else { return nil }
            return .permissionDecision(requestId: requestId, decision: choice.decision)
        }
        return .selectOption(index: index, sessionId: session.id, question: question)
    }

    @MainActor
    static func send(_ index: Int, for session: SessionInfo, question: String?, via stateHolder: AgentStateHolder) {
        guard stateHolder.state.bridgeConnected, let command = command(index, for: session, question: question) else { return }
        stateHolder.sendCommand(command)
    }
}
