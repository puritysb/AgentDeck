// MatrixTerminalPreviews.swift — Ulanzi TC001/TC100 8×32 LED matrix + TUI terrarium.
//
// The 8×32 preview samples the first AGENTS frame. Hardware additionally
// scrolls overflowing entries and cycles usage pages.
//
// The terminal preview uses TUITerrariumRenderer directly.

import SwiftUI
#if os(macOS)
import AppKit
#endif

// MARK: - Pixoo 64

struct Pixoo64Preview: View {
    let selection: DevicePreviewSelection
    #if os(macOS)
    @EnvironmentObject private var daemonService: DaemonService
    #endif

    var body: some View {
        VStack(spacing: 12) {
            DeviceBezel(cornerRadius: 16, bezelWidth: 12, bezelColor: Color(white: 0.12)) {
                let config = PixooPreviewConfig(
                    agent: selection.agent,
                    state: selection.state,
                    sessionCount: selection.sessionCount,
                    fiveHourPercent: nil,
                    gatewayAvailable: false,
                    liveState: selection.live?.source
                )
                #if os(macOS)
                PixooDeviceFrameView(config: config, port: daemonService.port)
                    .frame(width: 320, height: 320)
                #else
                PixooStaticFrameView(config: config)
                    .frame(width: 320, height: 320)
                #endif
            }
            .frame(width: 380, height: 380)
            
            Text("Pixoo 64 • 64×64 LED Matrix")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
        }
    }
}

private struct PixooStaticFrameView: View {
    let config: PixooPreviewConfig

    var body: some View {
        PixooPreview.previewImage(config)
            .resizable()
            .interpolation(.none)
            .aspectRatio(1, contentMode: .fill)
            .cornerRadius(4)
            .overlay(PixooPixelGrid())
    }
}

#if os(macOS)
private struct PixooDeviceFrameView: View {
    let config: PixooPreviewConfig
    let port: UInt16

    @State private var frameImage: NSImage?

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            if let frameImage {
                Image(nsImage: frameImage)
                    .resizable()
                    .interpolation(.none)
                    .aspectRatio(1, contentMode: .fill)
            } else {
                PixooPreview.previewImage(config)
                    .resizable()
                    .interpolation(.none)
                    .aspectRatio(1, contentMode: .fill)
            }

            Text(frameImage == nil ? "SIM" : "LIVE")
                .font(.system(size: 8, weight: .heavy, design: .monospaced))
                .foregroundStyle(.white.opacity(0.86))
                .padding(.horizontal, 5)
                .padding(.vertical, 3)
                .background(Color.black.opacity(0.62), in: RoundedRectangle(cornerRadius: 4))
                .padding(5)
        }
        .cornerRadius(4)
        .overlay(PixooPixelGrid())
        .task(id: Int(port)) {
            await pollCurrentFrame()
        }
    }

    private func pollCurrentFrame() async {
        guard port > 0 else { return }
        while !Task.isCancelled {
            await refreshCurrentFrame()
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    private func refreshCurrentFrame() async {
        guard let url = URL(string: "http://127.0.0.1:\(port)/pixoo/frame?ts=\(Int(Date().timeIntervalSince1970 * 1000))") else {
            return
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.timeoutInterval = 1.5

        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard
                let http = response as? HTTPURLResponse,
                http.statusCode == 200,
                let image = NSImage(data: data)
            else {
                return
            }
            await MainActor.run {
                self.frameImage = image
            }
        } catch {
            // Keep the last good frame; if none exists, the simulated frame remains visible.
        }
    }
}
#endif

private struct PixooPixelGrid: View {
    var body: some View {
        GeometryReader { geo in
            Path { p in
                let stepXY = geo.size.width / 64
                for i in 0...64 {
                    let pos = CGFloat(i) * stepXY
                    p.move(to: CGPoint(x: pos, y: 0))
                    p.addLine(to: CGPoint(x: pos, y: geo.size.height))
                    p.move(to: CGPoint(x: 0, y: pos))
                    p.addLine(to: CGPoint(x: geo.size.width, y: pos))
                }
            }
            .stroke(Color.black.opacity(0.35), lineWidth: 0.3)
        }
    }
}

// MARK: - Ulanzi TC001 matrix
//
// Configured Dot is a read-only peer in the ordinary AGENTS roster.
// There is no independent Dot page.
// Firmware cycles AGENTS and the live Claude/Codex/z.ai usage pages. Each
// usage page introduces the provider/window/percentage for two seconds, then
// holds the window label and reset countdown for four seconds.
// This preview mirrors ONLY renderAgents: its generated 8×8 masks, state
// colours, and subagent satellites. Usage layout and drawStateDot changes do
// not alter the mirrored AGENTS pixels.
//
// 2026-11-03: firmware adds USB PAIR only for a confirmed authentication refusal.
// This preview samples the normal OFFLINE branch; its pixels are unchanged.
// SYNC-HASH esp32/src/ui/matrix/matrix_pages.cpp 3b2f57877abb90b1aaa0451b25027373fe3cf832
// SYNC-HASH esp32/src/state/assistant_snapshot.h 3d23c5e6d08bdea9dad0940d77743fb52c93d856
// SYNC-HASH esp32/src/ui/companion/assistant_status.h ac95aefa90ff4632d9145a3d5f3343233efdd95f
// scripts/check-preview-mirror-sync.mjs fails CI when the origin above drifts
// from this pin — re-verify AGENTS-page parity and bump the hash together.

struct UlanziMatrixPreview: View {
    let selection: DevicePreviewSelection

    // 8x32 WS2812B LED grid rendered as a CSS-style dot matrix. Pixel
    // size controls how big each LED appears in the preview; keep it
    // generous so the shape of the creature is legible.
    private let ledPixel: CGFloat = 10
    private let matrixW = 32
    private let matrixH = 8

    private var residents: [PreviewDisplaySession] {
        // Live-follow → real sessions (per-session agent + state); manual → the
        // synthesized palette. One creature per alive session, like the firmware.
        //
        // One slot per DISTINCT agent before any agent takes a second, mirroring
        // the two-pass fill in matrix_pages.cpp. The strip holds only a handful
        // of glyphs and the daemon hands them over sorted by agentType RANK, so
        // a straight walk drops the lowest-ranked agent first: five Claudes and
        // a Codex filled it exactly and Kiro never appeared. A preview that
        // keeps the old order would disagree with the panel beside it.
        var peers=selection.displaySessions
        #if AGENTDECK_DOT_PREVIEW
        if let dot=selection.live?.source.dot, dot.configured {
            let code=dot.effectiveCode
            peers.append(PreviewDisplaySession(id:"habitat:dot",agent:.hermes,projectName:"Dot",state:code == 2 ? .processing : code == 3 || code == 5 ? .awaitingPrompt : .idle))
        }
        #endif
        return distinctAgentsFirst(peers)
    }

    // Keep the caption and the four physical slots in sync. Multiple
    // OpenClaw sessions share the rightmost sprite.
    static func visibleReports(_ reports: [DeckAssistant], beside residents: [PreviewDisplaySession]) -> [DeckAssistant] {
        let gateways = residents.count { $0.agent == .openclaw }
        let slotsUsed = residents.count - gateways + min(gateways, 1)
        return CompactAssistantPreview(reports, limit: 4 - slotsUsed).rows
    }

    var body: some View {
        let sessions = residents
        let assistants = Self.visibleReports(selection.liveReports, beside: sessions)
        VStack(spacing: 10) {
            DeviceBezel(cornerRadius: 10, bezelWidth: 8, bezelColor: Color(white: 0.12)) {
                GeometryReader { _ in
                    ZStack {
                        Color.black
                        Canvas { ctx, size in
                            drawMatrix(ctx: &ctx, size: size, sessions: sessions, assistants: assistants)
                        }
                        .padding(2)
                    }
                }
            }
            .frame(width: CGFloat(matrixW) * ledPixel + 28,
                   height: CGFloat(matrixH) * ledPixel + 28)
            Text("Ulanzi TC001 • 8×32 WS2812B")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
            if !assistants.isEmpty {
                Text(verbatim: assistants.map { $0.name + " · " + $0.label }.joined(separator: "     "))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: CGFloat(matrixW) * ledPixel + 28)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // Draw the AGENTS page directly into a Canvas using one filled rect
    // per "lit" LED. Mirrors matrix_pages.cpp renderAgents: agents left-to-
    // right at the 8px official-mark stride, crayfish pinned at x=24 when
    // OpenClaw is in the mix.
    private func drawMatrix(ctx: inout GraphicsContext, size: CGSize,
                            sessions: [PreviewDisplaySession], assistants: [DeckAssistant]) {
        let cellW = size.width / CGFloat(matrixW)
        let cellH = size.height / CGFloat(matrixH)

        // Off-LED fill — very dim grey so the grid is visible without
        // drawing a separate overlay.
        let offColor = Color(red: 0.06, green: 0.06, blue: 0.08)
        for y in 0..<matrixH {
            for x in 0..<matrixW {
                let rect = CGRect(
                    x: CGFloat(x) * cellW + 1,
                    y: CGFloat(y) * cellH + 1,
                    width: cellW - 2,
                    height: cellH - 2
                )
                ctx.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(offColor))
            }
        }

        let connected = selection.live?.source.bridgeConnected ?? (selection.state != .disconnected)
        if !connected {
            drawOffline(ctx: &ctx, cellW: cellW, cellH: cellH)
            return
        }

        // This preview can sample local time but has no portable weather feed.
        if assistants.isEmpty && sessions.allSatisfy({ $0.agent == .openclaw }) && selection.state != .awaitingPrompt {
            let sky = AquariumSky(date: Date(), reading: AquariumReading())
            let stamp = Array(sky.displayStamp.utf8)
            for (i, palette) in [TerrariumRules.skyPhaseInk, TerrariumRules.skySeasonInk].enumerated() {
                let rgb = Int(palette[Int(stamp[i]) - 48], radix: 16) ?? 0
                let tint = pixelColor(rgb >> 16, (rgb >> 8) & 255, rgb & 255)
                plot(ctx: &ctx, x: i * 2, y: 0, color: tint, cellW: cellW, cellH: cellH)
            }
        }
        let hasOpenClaw = sessions.contains { $0.agent == .openclaw }
        let crayfishX = 24
        let agentMaxX = hasOpenClaw ? crayfishX - 8 : matrixW - 8

        // Non-OpenClaw agents march left → right at the native 8px glyph width.
        var cursorX = 0
        for (index, session) in sessions.enumerated() where session.agent != .openclaw {
            guard cursorX <= agentMaxX else { break }
            #if AGENTDECK_DOT_PREVIEW
            if session.id == "habitat:dot" {
                let rgba=selection.live?.source.dot?.appearance?.glyph.map { [UInt8]($0) } ?? DotPixelOverlay.defaultRgba
                for y in 0..<8 { for x in 0..<8 {
                    let i=((y*2)*16+x*2)*4
                    if rgba[i+3]>127 { plot(ctx:&ctx,x:cursorX+x,y:y,color:Color(red:Double(rgba[i])/255,green:Double(rgba[i+1])/255,blue:Double(rgba[i+2])/255),cellW:cellW,cellH:cellH) }
                } }
                cursorX += 8
                continue
            }
            #endif
            let agent = session.agent
            let state = session.state
            let ci = state == .awaitingPrompt ? nil : session.ciWait
            let ciRGB = CiWaitVisual.rgb(ci?.phase ?? "unknown")
            drawSprite(
                ctx: &ctx, atX: cursorX,
                alpha: session.ciWait != nil && state != .awaitingPrompt ? CiWaitVisual.github.flatMap { bits in (0..<8).map { col -> UInt8 in bits & (1 << (7 - col)) != 0 ? 255 : 0 } } : Tc001Sprites.mask(for: agent),
                bodyRGB: ci != nil ? (Double(CiWaitVisual.helperRGB.0), Double(CiWaitVisual.helperRGB.1), Double(CiWaitVisual.helperRGB.2)) : Tc001Sprites.bodyRGB255(agent: agent, state: state, instanceIdx: index),
                rainbow: ci == nil && agent == .antigravity,
                features: ci == nil ? Tc001Sprites.features(for: agent) : [],
                cellW: cellW, cellH: cellH
            )
            drawSubagentSatellites(
                ctx: &ctx, atX: cursorX, count: session.subagentCount,
                cellW: cellW, cellH: cellH
            )
            if ci != nil {
                plot(ctx: &ctx, x: cursorX + 7, y: 7,
                     color: Color(red: Double(ciRGB.0) / 255, green: Double(ciRGB.1) / 255, blue: Double(ciRGB.2) / 255),
                     cellW: cellW, cellH: cellH)
            }
            if state != .awaitingPrompt, let count = session.backgroundTaskCount, count > 0 {
                for j in 0..<min(count,BackgroundDevicePolicy.maxDots) {
                    plot(ctx: &ctx,x:cursorX+j*2,y:7,color:DesignTokens.Session.working,cellW:cellW,cellH:cellH)
                }
            }
            cursorX += 8
        }

        // Desktop reports follow residents without displacing the pinned gateway.
        for app in assistants {
            guard cursorX <= agentMaxX else { break }
            drawAssistant(app, ctx: &ctx, x: cursorX, cellW: cellW, cellH: cellH)
            cursorX += 8
        }

        // OpenClaw crayfish pinned at the right edge — the firmware's
        // Gateway-presence signal (uses the OpenClaw session's own state).
        if hasOpenClaw {
            let ocState = sessions.first { $0.agent == .openclaw }?.state ?? selection.state
            drawSprite(
                ctx: &ctx, atX: crayfishX,
                alpha: Tc001Sprites.mask(for: .openclaw),
                bodyRGB: Tc001Sprites.bodyRGB255(agent: .openclaw, state: ocState, instanceIdx: 0),
                rainbow: false,
                features: Tc001Sprites.features(for: .openclaw),
                cellW: cellW, cellH: cellH
            )
        }

        // Empty aquarium → idle breathing octopus, matching the firmware's
        // agentCount == 0 branch (dim terracotta, mid-breath).
        if sessions.isEmpty && assistants.isEmpty {
            drawSprite(
                ctx: &ctx, atX: 12,
                alpha: Tc001Sprites.mask(for: .claudeCode),
                bodyRGB: (64, 38, 29),
                rainbow: false,
                features: Tc001Sprites.features(for: .claudeCode),
                cellW: cellW, cellH: cellH
            )
        }
    }

    /// Dynamic sRGB samples from device palettes and RGB332 artwork.
    private func pixelColor(_ r: Int, _ g: Int, _ b: Int) -> Color {
        Color(red: Double(r) / 255, green: Double(g) / 255, blue: Double(b) / 255)
    }

    private func drawAssistant(_ app: DeckAssistant, ctx: inout GraphicsContext, x: Int,
                               cellW: CGFloat, cellH: CGFloat) {
        // The panel reserves the lower right pixel for the local receipt.
        if let tile = app.tile, let bytes = Data(base64Encoded: tile), bytes.count == 64,
           bytes.contains(where: { $0 != 0 }) {
            for (i, byte) in bytes.enumerated() where byte != 0 {
                let value = Int(byte)
                let r = ((value >> 5) * 255 + 3) / 7
                let g = (((value >> 2) & 7) * 255 + 3) / 7
                let b = (value & 3) * 85
                let ink = pixelColor(r, g, b)
                plot(ctx: &ctx, x: x + i % 8, y: i / 8, color: ink, cellW: cellW, cellH: cellH)
            }
        } else {
            guard DeckAssistant.ids.contains(app.id) else { return }
            let initial: [UInt8] = app.id == "muse"
                ? [0, 0x42, 0x66, 0x5a, 0x42, 0x42, 0x42, 0]
                : [0, 0x7c, 0x42, 0x42, 0x7c, 0x40, 0x40, 0]
            for (y, row) in initial.enumerated() {
                for column in 0..<8 where row & (0x80 >> column) != 0 {
                    plot(ctx: &ctx, x: x + column, y: y, color: DesignTokens.UI.hudText,
                         cellW: cellW, cellH: cellH)
                }
            }
        }
        let color: Color = switch app.phase {
        case "opening", "waiting", "working": DesignTokens.UI.cyan
        case "answered": DesignTokens.UI.ok
        case "blocked", "input_requested": DesignTokens.UI.attn
        case "error", "failed": DesignTokens.UI.error
        default: DesignTokens.UI.idle
        }
        plot(ctx: &ctx, x: x + 7, y: 7, color: color, cellW: cellW, cellH: cellH)
    }

    /// Firmware-exact 3×5 OFFLINE word plus four dim cyan edge pixels. The N
    /// carries an open diagonal instead of the old M-shaped double join.
    private func drawOffline(ctx: inout GraphicsContext, cellW: CGFloat, cellH: CGFloat) {
        let glyphs: [Character: [UInt8]] = [
            "O": [0b010, 0b101, 0b101, 0b101, 0b010],
            "F": [0b111, 0b100, 0b110, 0b100, 0b100],
            "L": [0b100, 0b100, 0b100, 0b100, 0b111],
            "I": [0b111, 0b010, 0b010, 0b010, 0b111],
            "N": [0b101, 0b110, 0b101, 0b011, 0b101],
            "E": [0b111, 0b100, 0b110, 0b100, 0b111],
        ]
        let text = Array("OFFLINE")
        let grey = Color(red: 40.0 / 255.0, green: 40.0 / 255.0, blue: 45.0 / 255.0)
        let startX = (matrixW - (text.count * 4 - 1)) / 2
        for (index, character) in text.enumerated() {
            guard let rows = glyphs[character] else { continue }
            for y in 0..<5 {
                for x in 0..<3 where rows[y] & (0b100 >> x) != 0 {
                    plot(ctx: &ctx, x: startX + index * 4 + x, y: 1 + y,
                         color: grey, cellW: cellW, cellH: cellH)
                }
            }
        }
        let cyan = Color(red: 0, green: 22.0 / 255.0, blue: 28.0 / 255.0)
        for (x, y) in [(0, 1), (31, 1), (0, 6), (31, 6)] {
            plot(ctx: &ctx, x: x, y: y, color: cyan, cellW: cellW, cellH: cellH)
        }
    }

    /// One session per agent kind first, then the duplicates in their original
    /// order. Mirrors the two-pass fill in `matrix_pages.cpp`.
    func distinctAgentsFirst(_ sessions: [PreviewDisplaySession]) -> [PreviewDisplaySession] {
        var seen = Set<String>()
        var first: [PreviewDisplaySession] = []
        var rest: [PreviewDisplaySession] = []
        for session in sessions {
            if seen.insert(session.id == "habitat:dot" ? "dot" : session.agent.rawValue).inserted { first.append(session) }
            else { rest.append(session) }
        }
        return first + rest
    }

    /// Subagent satellites — mirrors `drawSubagentSatellites` in
    /// matrix_pages.cpp. The 8×32 grid has no room for a literal orbit, so up
    /// to three cyan perimeter pixels stand in, each with a dim "wire" pixel
    /// pulled halfway toward the glyph centre so the satellite reads as owned
    /// by the adjacent creature rather than as a fourth agent.
    private func drawSubagentSatellites(
        ctx: inout GraphicsContext, atX x: Int, count: Int,
        cellW: CGFloat, cellH: CGFloat
    ) {
        guard count > 0 else { return }
        let sx = [7, 7, 0]
        let sy = [0, 7, 0]
        let cyan = Color(red: 0, green: 229.0 / 255.0, blue: 1)
        let wire = Color(red: 0, green: 62.0 / 255.0, blue: 78.0 / 255.0)
        for i in 0..<min(count, 3) {
            plot(ctx: &ctx, x: x + sx[i], y: sy[i], color: cyan, cellW: cellW, cellH: cellH)
            // Integer halving toward the 4,4 centre, exactly as the firmware
            // computes it — (0 - 4) / 2 truncates to -2 in both languages.
            plot(ctx: &ctx, x: x + 4 + (sx[i] - 4) / 2, y: 4 + (sy[i] - 4) / 2,
                 color: wire, cellW: cellW, cellH: cellH)
        }
    }

    private func plot(
        ctx: inout GraphicsContext, x: Int, y: Int, color: Color,
        cellW: CGFloat, cellH: CGFloat
    ) {
        guard x >= 0, x < matrixW, y >= 0, y < matrixH else { return }
        let rect = CGRect(
            x: CGFloat(x) * cellW + 1, y: CGFloat(y) * cellH + 1,
            width: cellW - 2, height: cellH - 2
        )
        ctx.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(color))
    }

    private func drawSprite(
        ctx: inout GraphicsContext,
        atX x: Int,
        alpha: [UInt8], bodyRGB: (Double, Double, Double), rainbow: Bool,
        features: [OfficialFeatureLayer] = [],
        cellW: CGFloat, cellH: CGFloat
    ) {
        let brightness = max(bodyRGB.0, bodyRGB.1, bodyRGB.2)
        for row in 0..<OfficialTc001Glyphs.size { for col in 0..<OfficialTc001Glyphs.size {
            let coverage = Double(alpha[row * OfficialTc001Glyphs.size + col]) / 255
            let source = rainbow ? Self.rainbowBands[col] : bodyRGB
            let envelope = rainbow ? min(1, brightness / 255 * 1.45) : 1
            var rgb = [source.0, source.1, source.2].map { coverage >= 12.0 / 255 ? floor($0 * envelope * coverage) : 0 }
            var visible = coverage >= 12.0 / 255
            for layer in features {
                let x = col - layer.x, y = row - layer.y
                guard x >= 0, y >= 0, x < layer.width, y < layer.height else { continue }
                let a = Double(layer.alpha[y * layer.width + x])
                guard a > 0 else { continue }
                visible = true
                for (c, channel) in [layer.red, layer.green, layer.blue].enumerated() {
                    let feature = floor(Double(channel) * brightness / 255)
                    rgb[c] = floor((feature * a + rgb[c] * (255 - a)) / 255)
                }
            }
            guard visible else { continue }
            drawLED(ctx: &ctx, x: x + col, y: row,
                    color: Color(red: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255),
                    cellW: cellW, cellH: cellH)
        } }

    }

    private func drawLED(
        ctx: inout GraphicsContext,
        x: Int, y: Int,
        color: Color,
        cellW: CGFloat, cellH: CGFloat
    ) {
        guard x >= 0, x < matrixW, y >= 0, y < matrixH else { return }
        let rect = CGRect(
            x: CGFloat(x) * cellW + 1,
            y: CGFloat(y) * cellH + 1,
            width: cellW - 2,
            height: cellH - 2
        )
        // Slight glow to suggest an LED lens on top of an LED die.
        ctx.fill(Path(roundedRect: rect, cornerRadius: 1.5), with: .color(color.opacity(0.92)))
        ctx.fill(
            Path(ellipseIn: rect.insetBy(dx: rect.width * 0.18, dy: rect.height * 0.18)),
            with: .color(color)
        )
    }

    /// Same left-to-right rainbow bands as firmware drawOfficialMatrixGlyph.
    private static let rainbowBands: [(Double, Double, Double)] = [
        (92, 214, 77), (31, 198, 179), (58, 199, 235), (245, 203, 36),
        (255, 82, 65), (183, 92, 182), (102, 111, 225), (36, 126, 255),
    ]
}

/// TC001 preview adapter. Geometry comes from generated OfficialTc001Glyphs;
/// only the firmware state-color model remains hand-written here.
private enum Tc001Sprites {
    static func key(for agent: PixooPreviewAgent) -> OfficialDotGlyph {
        let key: OfficialDotGlyph
        switch agent {
        case .claudeCode: key = .claudeCode
        case .codex: key = .codex
        case .opencode: key = .openCode
        case .openclaw: key = .openClaw
        case .antigravity: key = .antigravity
        case .kiro: key = .kiro
        case .hermes: key = .hermes
        }
        return key
    }
    static func mask(for agent: PixooPreviewAgent) -> [UInt8] {
        OfficialTc001Glyphs.masks[key(for: agent)] ?? []
    }
    static func features(for agent: PixooPreviewAgent) -> [OfficialFeatureLayer] {
        OfficialTc001Features.layers[key(for: agent)] ?? []
    }

    /// Raw 0–255 body tone behind `bodyColor` — used directly by the antigravity
    /// rainbow micro renderer, which scales its hues by this brightness envelope.
    static func bodyRGB255(agent: PixooPreviewAgent, state: PixooPreviewState, instanceIdx: Int) -> (Double, Double, Double) {
        var rgb: (Double, Double, Double)
        switch state {
        case .processing:
            switch agent {
            case .codex:       rgb = (65, 65, 160)    // indigo, mid-pulse
            case .opencode:    rgb = (140, 132, 132)  // warm light gray, mid-pulse
            case .antigravity: rgb = (140, 143, 148)  // cool gray envelope, mid-pulse
            case .kiro:        rgb = (98, 60, 174)    // Kiro purple, mid-pulse
            case .hermes:      rgb = (180, 180, 180)  // white Nous girl, mid-pulse
            default:           rgb = (125, 75, 56)    // terracotta, mid-pulse
            }
        case .awaitingPrompt:
            // Firmware floors the attention pulse at 45% luminance
            // (`wave = 0.5 + 0.5*sin`, `pulse = 0.45 + 0.55*wave`) — the old
            // 0.3 + 0.7*sin envelope reached -0.4, underflowed uint8_t and
            // periodically rendered the whole glyph black. Mid-pulse is the
            // normalized envelope at 0.5, i.e. 0.725 → (145, 87, 0).
            rgb = (145, 87, 0)                     // amber, mid-pulse
        case .idle:
            switch agent {
            case .codex:       rgb = (30, 30, 80)
            case .opencode:    rgb = (72, 67, 67)
            case .antigravity: rgb = (68, 70, 73)     // dim rainbow envelope
            case .kiro:        rgb = (58, 32, 103)    // dim Kiro purple
            case .hermes:      rgb = (90, 90, 90)     // dim white Nous girl
            default:           rgb = (80, 45, 35)
            }
        case .disconnected:
            rgb = (25, 25, 25)
        }
        // Firmware dims each additional instance of the same agent kind.
        if instanceIdx > 0 {
            let factor = Double(10 - min(instanceIdx, 4) * 2) / 10
            rgb = (rgb.0 * factor, rgb.1 * factor, rgb.2 * factor)
        }
        return rgb
    }

}

// MARK: - Divoom Timebox Mini (11×11)

private extension DevicePreviewSelection {
    func matrixImage(size: Int) -> CGImage? {
        let config = PixooPreviewConfig(agent: agent, state: state, sessionCount: sessionCount,
                                        liveState: live?.source)
        let stamp = Date(timeIntervalSinceReferenceDate: Double(animationFrame) / 10)
        return PixooPreview.matrixImage(config, size: size, now: stamp.timeIntervalSince1970 * 1000)
    }
}

struct TimeboxMiniPreview: View {
    let selection: DevicePreviewSelection

    var body: some View {
        VStack(spacing: 12) {
            DeviceBezel(cornerRadius: 18, bezelWidth: 18, bezelColor: Color(white: 0.16)) {
                MatrixFrameView(cgImage: selection.matrixImage(size: 11), gridSide: 11)
                    .frame(width: 286, height: 286)
            }
            .frame(width: 340, height: 340)
            Text("Divoom Timebox Mini • 11×11 BLE")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
            Text("Tasks rotate one at a time while the session list is empty.")
                .font(.system(size: 9))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 380)
        }
    }
}

// MARK: - iDotMatrix 32×32

struct IDotMatrixPreview: View {
    let selection: DevicePreviewSelection

    var body: some View {
        VStack(spacing: 12) {
            DeviceBezel(cornerRadius: 14, bezelWidth: 12, bezelColor: Color(white: 0.1)) {
                MatrixFrameView(cgImage: selection.matrixImage(size: 32), gridSide: 32)
                    .frame(width: 320, height: 320)
            }
            .frame(width: 370, height: 370)
            Text("iDotMatrix • 32×32 BLE LED")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
            Text("The panel shows up to two services per page when there are no active sessions.")
                .font(.system(size: 9))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 380)
        }
    }
}

/// Shared LED-matrix frame presenter: nearest-neighbor image + pixel grid.
private struct MatrixFrameView: View {
    let cgImage: CGImage?
    let gridSide: Int

    var body: some View {
        ZStack {
            if let cgImage {
                Image(decorative: cgImage, scale: 1.0, orientation: .up)
                    .resizable()
                    .interpolation(.none)
                    .antialiased(false)
                    .aspectRatio(1, contentMode: .fit)
            } else {
                Color.black
            }
        }
        .overlay(matrixGrid)
        .cornerRadius(4)
    }

    private var matrixGrid: some View {
        GeometryReader { geo in
            Path { p in
                let step = geo.size.width / CGFloat(gridSide)
                for i in 0...gridSide {
                    let pos = CGFloat(i) * step
                    p.move(to: CGPoint(x: pos, y: 0))
                    p.addLine(to: CGPoint(x: pos, y: geo.size.height))
                    p.move(to: CGPoint(x: 0, y: pos))
                    p.addLine(to: CGPoint(x: geo.size.width, y: pos))
                }
            }
            .stroke(Color.black.opacity(0.35), lineWidth: 0.3)
        }
    }
}

// MARK: - Terminal Terrarium

struct TerminalTerrariumPreview: View {
    let selection: DevicePreviewSelection

    private var agentsAndStates: (agents: [String], states: [String]) {
        // Live-follow → the daemon's real sessions (agent + state per session).
        if selection.live != nil {
            let sessions = selection.displaySessions
            return (sessions.map { $0.agent.rawValue },
                    sessions.map { $0.state.sessionStateStringForUI })
        }
        // Manual → a fixed-variety palette so the terrarium reads as populated.
        let count = max(selection.sessionCount, 1)
        let palette: [PixooPreviewAgent] = [selection.agent, .codex, .opencode, .openclaw]
        var agents: [String] = []
        var states: [String] = []
        for i in 0..<min(count, 4) {
            agents.append(palette[i % palette.count].rawValue)
            states.append(i == 0 ? selection.state.sessionStateStringForUI : "idle")
        }
        return (agents, states)
    }

    var body: some View {
        VStack(spacing: 10) {
            let (agents, states) = agentsAndStates
            let tasks = selection.liveReports.filter { $0.task != nil }
            let config = TerrariumPreviewConfig(
                agents: agents,
                states: states,
                animationFrame: selection.animationFrame,
                width: 60,
                height: 20 - min(3, tasks.count)
            )
            DeviceBezel(cornerRadius: 10, bezelWidth: 10, bezelColor: Color(white: 0.18), screenColor: .black) {
                VStack(spacing: 0) {
                    ForEach(DeckAssistant.stableTabPositions(Array(tasks.prefix(3)))) { task in
                        HStack {
                            Text(verbatim: task.name)
                            Spacer()
                            Text(verbatim: task.status(in: tasks))
                        }
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(DesignTokens.UI.hudText)
                        .frame(width: 480, height: 16)
                    }
                    TUITerrariumRenderer(config: config, cellWidth: 8, cellHeight: 16)
                }
            }
            .frame(width: 540, height: 360)
            Text("Terminal • agentdeck dashboard")
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
        }
    }
}
