// SessionSlotRenderer.swift — Swift port of shared/src/svg-renderers/session-slot-renderer.ts.
//
// Renders the 144×144 Stream Deck+ session button as a native SwiftUI view, so the
// Device Preview feature and any future in-app Stream Deck simulator can share the
// same rendering pipeline. The real Stream Deck hardware still receives SVG via the
// TypeScript bridge — this Swift version is visual-parity only.
//
// ─────────────────────────────────────────────────────────────────────────────
// KEEP IN SYNC (SSOT PORT): hand-maintained mirror of `renderSessionSlot` in the
// TS renderer. When that function's visuals change, re-port here in the same
// commit. Last synced against the RUNNING-teal / PERM-amber-breathe split
// (TS f9869f9e) + idle-only ACT badge + brand-logo watermark placement.
//
// Sync pin — verified by `scripts/check-preview-mirror-sync.mjs` (CI). When the
// origin changes, re-port (or confirm no visual impact) and bump the pin in the
// same commit.
// Pin bumped 2026-08-07: the origin unified its animation constants so a surface
// that BAKES the loop (the D200H, which ships one looping GIF per state rather
// than ticking every frame) can close it — `ORBIT_SPEED_PX`,
// `SESSION_SLOT_ANIM_CYCLE`, `PULSE_OMEGA`. Ported: the pulse and the breath now
// ride PULSE_OMEGA instead of the hand-picked 0.12 / 0.14.
//
// Two origin changes deliberately did NOT need porting, recorded so the next
// reader does not go looking for them:
//   • the focus ring's orbit speed (16 → ORBIT_SPEED_PX) — this mirror never drew
//     the focus ring at all; `isActive` is declared and unused.
//   • `processingStartFrame` defaulting to 0 instead of `animFrame` — this mirror
//     never applied that per-session phase anchor, so it never had the bug where
//     the anchor cancelled the rotation and froze the dashes.
// Ported 2026-08-08: the original 72×72 Stream Deck key's low-resolution
// typography profile (`wrapSessionName`, 20pt names, and lower tool baseline).
// Pin moved 2026-08-23 with NO port: the origin gained `summarizeQuestionForKey`
// and taught `renderDetailInfo` to draw the pending prompt, and both live
// outside this mirror's declared scope below. Recorded so the next reader does
// not hunt for a missing port — the pin tracks the whole file, not the subset.
// Pin moved 2026-10-06 with NO port (#463): `formatModelEffort` now shows every
// reported effort level (only the literal `default` is omitted) and
// `renderDetailInfo` bounds the mode word — neither is in this mirror's scope.
// Pin moved 2026-10-19 with NO port (Ulanzi QA): `renderBackButton` takes the
// open session's name as its subtitle. This mirror has no BACK tile; the D200H
// Device Preview draws BACK itself and carries the label (D200HLayoutModel).
// Ported 2026-10-28: the state and tool labels pass `backgroundStandbyCount`
// to the background compact label (STBY n for standby-only work).
// SYNC-HASH shared/src/svg-renderers/session-slot-renderer.ts 4dc32602afd7d4353db805980baf8504ca16ee4d
//
// Pin reviewed 2026-11-02: option/detail typography and controller labels changed
// outside this session-card-only mirror; its 144-unit canvas is unchanged.
// Scope for this first pass:
//   - renderSessionSlot (primary session button)
// Future ports if needed:
//   - renderEmptySlot / renderNoDaemonSlot / renderDetailInfo / renderOptionButton / etc.

import SwiftUI

enum SessionSlot {
    static let size: CGFloat = 144
    static let cornerRadius: CGFloat = 16
    static let innerInset: CGFloat = 8
    static let innerCornerRadius: CGFloat = 12

    /// Dash travel per `animFrame` unit (TS: `ORBIT_SPEED_PX`).
    static let orbitSpeedPx = 22
    /// Dash pattern period — the `dash: [92, 420]` below sums to exactly this.
    static let borderPerimeter = 512
    /// `animFrame` units in one full animation cycle (TS: `SESSION_SLOT_ANIM_CYCLE`).
    static let animCycle = Double(borderPerimeter) / Double(orbitSpeedPx)
    /// Pulse / breath frequency: one complete breath per cycle (TS: `PULSE_OMEGA`).
    ///
    /// Replaces the hand-picked 0.12 and 0.14. Those were fine here — this preview
    /// is a live ticker that just keeps incrementing `animFrame` — but they are not
    /// commensurate with the orbit period, so a surface that bakes the animation
    /// into a looping GIF (the D200H) snapped from a lit border back to a dark one
    /// on every wrap. The shared renderer had to change; this mirror follows so the
    /// preview keeps showing what the hardware shows.
    static let pulseOmega = Double.pi / animCycle
}

/// Premium palette (matches the p1/p2 pairs in the TS renderer, not StateColors.brand).
private struct AgentSlotPalette {
    let primary: Color
    let secondary: Color

    static func `for`(_ agent: String?) -> AgentSlotPalette {
        switch agent {
        case "claude-code":
            return .init(primary: Color(hex: "#D97757"), secondary: Color(hex: "#BE6D52"))
        case "codex-cli", "codex-app":
            return .init(primary: Color(hex: "#8BA4FF"), secondary: Color(hex: "#5981FF"))
        case "openclaw":
            return .init(primary: Color(hex: "#FF6B6B"), secondary: Color(hex: "#CC3333"))
        case "kiro-cli", "kiro-ide":
            return .init(primary: Color(hex: "#A78BFA"), secondary: Color(hex: "#7C3AED"))
        case "opencode":
            return .init(primary: Color(hex: "#F1ECEC"), secondary: Color(hex: "#AFAFAF"))
        case "antigravity":
            return .init(primary: Color(hex: "#9AA0A6"), secondary: Color(hex: "#5F6368"))
        case "hermes":
            return .init(primary: Color(hex: "#FFFFFF"), secondary: Color(hex: "#9A9A9A"))
        default:
            // Unknown agent — a neutral slate, not OpenCode's cream. The
            // daemon can name an agent this build has never seen, and it
            // should read as "some agent", not as a specific other one.
            return .init(primary: Color(hex: "#B8BEC8"), secondary: Color(hex: "#7A828F"))
        }
    }
}

private enum SlotMode {
    case idle, working, asking

    init(state: String?) {
        switch state {
        case "processing":                                     self = .working
        case let s? where s.hasPrefix("awaiting"):             self = .asking
        default:                                                self = .idle
        }
    }
}

// MARK: - Personal agent and CLI key (shared with D200H)

/// Mirrors renderAgentFace on its 144-unit grid. Keep the source and action
/// below the status so a working tab cannot look like a terminal session.
struct AgentKeyFace: View {
    let provider: String
    let status: String
    let detail: String
    let tint: Color
    var size: CGFloat = 144

    private var session: (id: String, name: String, png: String)? {
        ExternalTaskArt.sessionMarks.first { $0.id == provider }
    }

    private func line(_ value: String, _ baseline: CGFloat, _ fontSize: CGFloat,
                      _ weight: Font.Weight, _ color: Color) -> some View {
        let unit = size / 144
        return Text(verbatim: value).font(.system(size: fontSize * unit, weight: weight))
            .foregroundStyle(color).lineLimit(1).allowsTightening(true)
            .minimumScaleFactor(8.5 / fontSize)
            .frame(width: 120 * unit)
            .position(x: size / 2, y: SessionSlotText.centerY(svgBaseline: baseline, fontSize: fontSize) * unit)
    }

    var body: some View {
        let unit = size / 144
        let task = ExternalTaskArt.providers[provider]
        let role = task?.tab == false ? "CLI" : "AGENT"
        let name = task?.name ?? session?.name ?? provider
        ZStack {
            ForEach([35, 109], id: \.self) { x in
                Rectangle().fill(DesignTokens.UI.hudSubtext.opacity(0.5))
                    .frame(width: 18 * unit, height: unit)
                    .position(x: CGFloat(x) * unit, y: 20 * unit)
            }
            line(role, 24, 12, .semibold, DesignTokens.UI.hudSubtext)
            if let mark = DashboardTaskMarks.image(for: provider) ?? DashboardTaskMarks.sessionImage(for: provider) {
                Image(decorative: mark, scale: 1).resizable().interpolation(.high).scaledToFit()
                    .frame(width: 45 * unit, height: 45 * unit)
                    .position(x: size / 2, y: 51 * unit)
            }
            line(name.uppercased(), 91, 18, .bold, DesignTokens.UI.hudText)
            line(status == "RUNNING" ? "WORKING" : status.uppercased(), 110, 16, .semibold, tint)
            line(detail, 127, 13, .medium, DesignTokens.UI.hudText)
        }
        .frame(width: size, height: size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(role) · \(name) · \(status) · \(detail)")
    }
}

// MARK: - Primary entry point

struct SessionSlotView: View {
    let session: SessionInfo
    var isActive: Bool = false
    var animFrame: Int = 0
    var displayName: String? = nil
    /// Mirrors `renderSessionSlot(..., { lowResolutionKey: true })` for the
    /// original 72×72 Stream Deck key preview.
    var lowResolutionKey: Bool = false

    private var mode: SlotMode { SlotMode(state: session.state) }
    private var agent: String { session.agentType ?? "claude-code" }
    private var palette: AgentSlotPalette { .for(session.agentType) }
    private var nameForDisplay: String {
        displayName ?? session.projectName ?? "—"
    }
    private var nameLines: [String] {
        SessionSlotText.wrapSessionName(
            nameForDisplay,
            maxChars: lowResolutionKey ? 11 : 13
        )
    }
    private var nameStartBaseline: CGFloat {
        switch nameLines.count {
        case 1: return lowResolutionKey ? 60 : 54
        case 2: return lowResolutionKey ? 56 : 53
        case 3: return lowResolutionKey ? 53 : 52
        default: return lowResolutionKey ? 52 : 50
        }
    }
    private var nameLineHeight: CGFloat {
        nameLines.count == 4
            ? (lowResolutionKey ? 18 : 15)
            : (lowResolutionKey ? 20 : 18)
    }
    private var modelText: String {
        guard let m = session.modelName else { return "" }
        return SessionSlotText.truncate(m, max: 12)
    }
    private var waitingState: AgentConnectionState {
        AgentConnectionState(rawValue: session.state ?? "") ?? .idle
    }
    private var stateLabelText: String {
        if mode != .asking, session.state == "error" { return "ERROR" }
        if mode != .asking, let wait = session.waitingOn { return "CI " + (wait.phase == "unknown" ? "WAIT" : wait.phase.uppercased()) }
        if mode != .asking, let text = BackgroundDevicePolicy.compact(session.backgroundTaskCount, standby: session.backgroundStandbyCount) { return text }
        switch mode {
        case .working: return "RUNNING"
        case .asking:  return waitingState == .awaitingPermission ? "PERMIT?" : waitingState.sessionWords.short
        case .idle:    return "IDLE"
        }
    }
    /// RUNNING and PERM use the shared session-state colours (cyan working,
    /// amber needs-you), mirroring the TS renderer's `stateColor`, so a key
    /// matches every other screen. The label text uses the same hue.
    private var signalColor: Color {
        switch mode {
        case .working: return DesignTokens.Session.working
        case .asking:  return DesignTokens.Session.awaiting
        case .idle:    return palette.primary
        }
    }
    private var accentColorText: Color { signalColor }
    private var toolText: String {
        if mode != .asking, let wait = session.waitingOn {
            return "CI " + (wait.phase == "unknown" ? "wait" : wait.phase) + (wait.pr.map { " #\($0)" } ?? "") + (wait.checks.map { " · \($0.passed)/\($0.total)" } ?? "")
        }
        if mode != .asking, let text = BackgroundDevicePolicy.compact(session.backgroundTaskCount, standby: session.backgroundStandbyCount) { return text }
        return mode == .working ? "Running task" : modelText
    }

    var body: some View {
        ZStack {
            // Outer gradient background — matches the #1C1C1E → #0C0C0E fill in TS
            RoundedRectangle(cornerRadius: SessionSlot.cornerRadius, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Color(hex: "#1C1C1E"), Color(hex: "#0C0C0E")],
                        startPoint: .top, endPoint: .bottom
                    )
                )

            // Inner panel (the 128×128 rounded rect at 8,8 in TS)
            RoundedRectangle(cornerRadius: SessionSlot.innerCornerRadius, style: .continuous)
                .fill(Color(hex: "#2C2C2E").opacity(0.8))
                .padding(SessionSlot.innerInset)

            // State border. RUNNING: teal marching dashes orbiting the key
            // (renderOrbitingRect — dash 92px over the 512px perimeter);
            // PERM: solid amber that breathes (full perimeter, no dashes).
            // Deliberately different motion + hue per state (TS f9869f9e).
            if mode == .working {
                let pulseOpacity = 0.72 + 0.20 * abs(sin(Double(animFrame) * SessionSlot.pulseOmega))
                let phase = CGFloat(-((animFrame * SessionSlot.orbitSpeedPx) % SessionSlot.borderPerimeter))
                RoundedRectangle(cornerRadius: SessionSlot.innerCornerRadius, style: .continuous)
                    .strokeBorder(signalColor, style: StrokeStyle(lineWidth: 3.6, dash: [92, 420], dashPhase: phase))
                    .opacity(pulseOpacity * 0.72)
                    .blur(radius: 2.4)
                    .padding(SessionSlot.innerInset)
                RoundedRectangle(cornerRadius: SessionSlot.innerCornerRadius, style: .continuous)
                    .strokeBorder(signalColor, style: StrokeStyle(lineWidth: 1.8, dash: [92, 420], dashPhase: phase))
                    .opacity(min(1, pulseOpacity + 0.06))
                    .padding(SessionSlot.innerInset)
            }
            if mode == .asking {
                let breathe = 0.45 + 0.55 * abs(sin(Double(animFrame) * SessionSlot.pulseOmega))
                RoundedRectangle(cornerRadius: SessionSlot.innerCornerRadius, style: .continuous)
                    .strokeBorder(signalColor, lineWidth: 7)
                    .opacity(breathe * 0.6)
                    .blur(radius: 2.4)
                    .padding(SessionSlot.innerInset)
                RoundedRectangle(cornerRadius: SessionSlot.innerCornerRadius, style: .continuous)
                    .strokeBorder(signalColor, lineWidth: 3)
                    .opacity(0.97)
                    .padding(SessionSlot.innerInset)
            }

            if let mark = ExternalTaskArt.sessionMarks.first(where: { $0.id == agent }) {
                let distinct = nameForDisplay != "—" && nameForDisplay.lowercased() != mark.name.lowercased()
                let detail = distinct ? nameForDisplay : (mode == .asking ? "Review" : modelText.isEmpty ? "Details" : modelText)
                AgentKeyFace(provider: agent, status: stateLabelText, detail: detail,
                             tint: session.state == "error" ? DesignTokens.UI.error :
                                (mode == .idle ? DesignTokens.UI.hudSubtext : signalColor))
            } else {
                codingFace
            }
        }
        .frame(width: SessionSlot.size, height: SessionSlot.size)
    }

    @ViewBuilder private var codingFace: some View {
        // Agent watermark (bottom-right, mirrors the TS 72px logo at 92,80).
        agentWatermark
            .frame(width: 56, height: 56)
            .opacity(mode == .idle ? 0.62 : 0.55)
            .offset(x: (SessionSlot.size / 2) - 32, y: (SessionSlot.size / 2) - 34)

        // Top-right badge: teal RUN pill while working, bold amber PERM pill
        // while awaiting, faint ACT pill only when idle (TS badgeObj).
        // RUNNING already says it in the state row (TS: no pill then).
        if mode == .working && session.waitingOn == nil && stateLabelText != "RUNNING" {
            runBadge
                .offset(x: 42, y: -50)
        }
        if mode == .asking {
            waitingBadge
                .offset(x: 39, y: -50)
        }
        if mode == .idle && session.waitingOn == nil {
            actBadge
                .offset(x: 42, y: -50)
        }

        // Text baselines mirror the TS renderer. The 72px hardware profile
        // is rendered at 144px then downsampled, so it deliberately uses
        // larger source typography and an 8px-lower tool baseline.
        let stateFontSize: CGFloat = lowResolutionKey ? 18 : 17
        Text(stateLabelText)
            .font(.system(size: stateFontSize, weight: .heavy))
            .foregroundStyle(accentColorText)
            .frame(width: 104, alignment: .leading)
            .position(x: 72, y: SessionSlotText.centerY(svgBaseline: 32, fontSize: stateFontSize))

        // TS: 14 pt when a line is wider than 97 units at 16 pt (0.55 em
        // per Latin character, 1 em per wide one).
        let nameFontSize: CGFloat = lowResolutionKey ? 20
            : nameLines.contains { SessionSlotText.estimatedWidth($0, fontSize: 16) > 97 } ? 14 : 16
        ForEach(Array(nameLines.enumerated()), id: \.offset) { index, line in
            Text(line)
                .font(.system(size: nameFontSize, weight: lowResolutionKey ? .bold : .semibold))
                .foregroundStyle(Color(hex: "#E2E8F0"))
                .frame(width: 104, alignment: .leading)
                .position(
                    x: 72,
                    y: SessionSlotText.centerY(
                        svgBaseline: nameStartBaseline + CGFloat(index) * nameLineHeight,
                        fontSize: nameFontSize
                    )
                )
        }

        let toolFontSize: CGFloat = lowResolutionKey ? 15 : (mode == .working ? 13 : 14)
        Text(toolText)
            .font(.system(size: toolFontSize, weight: .medium))
            .foregroundStyle(accentColorText.opacity(0.8))
            .frame(width: 104, alignment: .leading)
            .position(
                x: 72,
                y: SessionSlotText.centerY(
                    svgBaseline: lowResolutionKey ? 128 : 120,
                    fontSize: toolFontSize
                )
            )
    }

    // MARK: - Sub-views

    private var agentWatermark: some View {
        SessionCreatureIcon(
            agentType: agent,
            tint: SessionBrand.color(for: agent),
            size: 40
        )
    }

    /// Teal RUN pill (TS runBadge: 30×16 at x=99,y=14, dark text on signal).
    private var runBadge: some View {
        ZStack {
            Capsule()
                .fill(signalColor.opacity(0.9))
                .frame(width: 30, height: 16)
            Text("RUN")
                .font(.system(size: 9, weight: .heavy))
                .foregroundStyle(Color(hex: "#0C0C0E"))
        }
    }

    /// Bold amber waiting pill (TS askDot: 42×19 at x=90,y=12) — replaced the
    /// old 5px dot so "needs you" is legible at a glance.
    private var waitingBadge: some View {
        ZStack {
            Capsule()
                .fill(signalColor)
                .frame(width: 42, height: 19)
            Text(waitingState.sessionWords.tiny)
                .font(.system(size: 11, weight: .heavy))
                .foregroundStyle(Color(hex: "#221500"))
        }
    }

    private var actBadge: some View {
        ZStack {
            Capsule()
                .fill(Color.white.opacity(0.1))
                .frame(width: 28, height: 16)
            Text("ACT")
                .font(.system(size: 10, weight: .heavy))
                .foregroundStyle(Color(hex: "#A1A1AA"))
        }
    }
}

// MARK: - Text utilities

enum SessionSlotText {
    static func truncate(_ s: String, max: Int) -> String {
        s.count <= max ? s : String(s.prefix(max - 1)) + "\u{2026}"
    }

    /// Swift mirror of the TS renderer's space/camelCase wrapper.
    /// Mirror of `measureTextWidth` (shared/src/svg-renderers/text-utils.ts).
    static func estimatedWidth(_ text: String, fontSize: CGFloat) -> CGFloat {
        text.unicodeScalars.reduce(0) { width, scalar in
            if scalar.properties.generalCategory == .nonspacingMark || scalar.properties.generalCategory == .spacingMark
                || scalar.properties.generalCategory == .enclosingMark { return width }
            let v = scalar.value
            let wide = (v >= 0x1100 && v <= 0x11FF) || (v >= 0x2E80 && v <= 0x9FFF) || (v >= 0xAC00 && v <= 0xD7AF)
                || (v >= 0xF900 && v <= 0xFAFF) || (v >= 0xFF00 && v <= 0xFF60) || (v >= 0xFFE0 && v <= 0xFFE6)
            return width + (wide ? fontSize : fontSize * 0.55)
        }
    }

    static func wrapSessionName(_ name: String, maxChars: Int, maxLines: Int = 4) -> [String] {
        if name.count <= maxChars { return [name] }
        var lines: [String] = []
        var remaining = name.trimmingCharacters(in: .whitespaces)

        while remaining.count > maxChars && lines.count < maxLines - 1 {
            let chars = Array(remaining)
            var breakpoints: [Int] = []
            for index in 1..<chars.count {
                let current = chars[index]
                let previous = chars[index - 1]
                if current == " " || (current.isUppercase && (previous.isLowercase || previous.isNumber)) {
                    breakpoints.append(index)
                }
            }
            let split = breakpoints.last(where: { $0 <= maxChars }) ?? maxChars
            lines.append(String(chars[..<split]).trimmingCharacters(in: .whitespaces))
            remaining = String(chars[split...]).trimmingCharacters(in: .whitespaces)
        }

        lines.append(
            remaining.count <= maxChars
                ? remaining
                : String(remaining.prefix(maxChars - 1)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
        )
        return lines
    }

    /// SwiftUI positions text by its center; the TS SVG values are baselines.
    static func centerY(svgBaseline: CGFloat, fontSize: CGFloat) -> CGFloat {
        svgBaseline - fontSize * 0.35
    }
}

// MARK: - Preview

#if DEBUG
#Preview("Session slot variants") {
    HStack(spacing: 16) {
        SessionSlotView(
            session: .init(
                id: "1", port: 9121, projectName: "AgentDeck",
                agentType: "claude-code", alive: true,
                state: "processing", modelName: "opus-4-7"
            ),
            animFrame: 20
        )
        SessionSlotView(
            session: .init(
                id: "2", port: 9122, projectName: "AgentDeck",
                agentType: "codex-cli", alive: true,
                state: "awaiting_permission", modelName: "gpt-5"
            ),
            animFrame: 15
        )
        SessionSlotView(
            session: .init(
                id: "3", port: 9123, projectName: "AgentDeck",
                agentType: "openclaw", alive: true,
                state: "idle", modelName: "router"
            )
        )
    }
    .padding()
    .background(Color.black)
}
#endif
