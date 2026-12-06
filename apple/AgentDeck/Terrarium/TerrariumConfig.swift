// TerrariumConfig.swift — Colors, layout constants, timing
// Ported from android TerrariumConfig.kt

import SwiftUI

// MARK: - Environment Visual State

enum EnvironmentVisualState {
    case dark    // Disconnected — dim/off
    case calm    // Idle — gentle caustics, slow bubbles
    case active  // Processing — bright caustics, more bubbles
    case alert   // Awaiting input — pulsing highlights
}

// MARK: - Colors

enum TerrariumColors {
    // Background layers
    static let deepSea = DesignTokens.UI.waterDeep
    static let midWater = DesignTokens.UI.waterMid
    static let shallowWater = DesignTokens.UI.waterShallow

    // Claude Code (Octopus)
    static let claudeBody = DesignTokens.Brand.claudeCode
    static let claudeBodyLight = Color(red: 0.816, green: 0.533, blue: 0.439) // #D08870
    static let claudeBodyDark = Color(red: 0.627, green: 0.345, blue: 0.251)  // #A05840
    static let claudeEye = Color(red: 0.176, green: 0.122, blue: 0.086)       // #2D1F16

    // Crayfish
    static let crayfishShell = DesignTokens.Brand.openclaw
    static let crayfishDark = Color(red: 0.6, green: 0.106, blue: 0.106)      // #991B1B
    static let crayfishClaw = Color(red: 1.0, green: 0.302, blue: 0.302)      // #FF4D4D
    static let crayfishEye = Color(red: 0.0, green: 0.898, blue: 0.8)         // #00E5CC
    static let crayfishBodyLight = Color(red: 1.0, green: 0.42, blue: 0.42)   // #FF6B6B

    // Neon Tetra
    static let tetraNeon = Color(red: 0.0, green: 0.898, blue: 1.0)           // #00E5FF
    static let tetraBody = Color(red: 0.118, green: 0.251, blue: 0.686)       // #1E40AF
    static let tetraFin = Color(red: 1.0, green: 0.42, blue: 0.42)            // #FF6B6B
    static let tetraStripe = Color(red: 0.0, green: 0.898, blue: 1.0)         // #00E5FF

    // Cloud (Codex CLI) — matches icon gradient: lavender/pink top → vivid blue bottom
    static let cloudBell = DesignTokens.Brand.codex                          // mid blue-indigo
    static let cloudDeep = Color(red: 0.200, green: 0.260, blue: 0.780)      // #3342C7 vivid deep blue
    static let cloudHighlight = Color(red: 0.700, green: 0.580, blue: 0.900) // #B394E5 lavender-pink (top glow)
    static let cloudGlow = Color(red: 0.560, green: 0.580, blue: 0.950)      // #8F94F2 periwinkle
    static let cloudNameBg = Color(red: 0.333, green: 0.380, blue: 0.878).opacity(0.6)

    // Antigravity (peak/arc mark — rainbow reference, with gray fallback for text chips)
    static let antigravityLime = Color(red: 0.361, green: 0.839, blue: 0.302)   // #5CD64D
    static let antigravityTeal = Color(red: 0.122, green: 0.776, blue: 0.702)   // #1FC6B3
    static let antigravityCyan = Color(red: 0.227, green: 0.780, blue: 0.922)   // #3AC7EB
    static let antigravityYellow = Color(red: 0.961, green: 0.796, blue: 0.141) // #F5CB24
    static let antigravityOrange = Color(red: 1.000, green: 0.518, blue: 0.063) // #FF8410
    static let antigravityRed = Color(red: 1.000, green: 0.322, blue: 0.255)    // #FF5241
    static let antigravityPink = Color(red: 0.718, green: 0.361, blue: 0.714)   // #B75CB6
    static let antigravityViolet = Color(red: 0.400, green: 0.435, blue: 0.882) // #666FE1
    static let antigravityBlue = Color(red: 0.141, green: 0.494, blue: 1.000)   // #247EFF
    static let antigravityBody = Color(red: 0.373, green: 0.388, blue: 0.408)   // #5F6368 Google gray primary
    static let antigravityLight = Color(red: 0.502, green: 0.525, blue: 0.545)  // #80868B WORKING pulse bright
    static let antigravityDim = Color(red: 0.235, green: 0.251, blue: 0.263)    // #3C4043 sleeping shadow
    static let antigravityNameBg = Color(red: 0.373, green: 0.388, blue: 0.408).opacity(0.6)

    // Kiro — violet #7C3AED (design/brand/kiro.svg is a silhouette, so the
    // palette is ours; the SHAPE is what must match upstream, not the hue).
    static let kiroBody = Color(red: 0.486, green: 0.227, blue: 0.929)         // #7C3AED
    static let kiroLight = Color(red: 0.655, green: 0.545, blue: 0.980)        // #A78BFA working sheen
    static let kiroDim = Color(red: 0.263, green: 0.145, blue: 0.482)          // #43257B sleeping
    static let kiroNameBg = Color(red: 0.486, green: 0.227, blue: 0.929).opacity(0.6)

    // Environment
    static let bubbleWhite = Color.white.opacity(0.25)      // 0x40FFFFFF
    static let bubbleHighlight = Color.white.opacity(0.5)    // 0x80FFFFFF
    static let causticsLight = Color.white.opacity(0.08)     // 0x14FFFFFF
    static let sandBase = Color(red: 0.165, green: 0.122, blue: 0.078)        // #2A1F14
    static let sandLight = Color(red: 0.239, green: 0.180, blue: 0.122)       // #3D2E1F
    static let rockDark = Color(red: 0.102, green: 0.102, blue: 0.180)        // #1A1A2E
    static let rockMid = Color(red: 0.176, green: 0.176, blue: 0.267)         // #2D2D44
    static let rockLight = Color(red: 0.227, green: 0.227, blue: 0.333)       // #3A3A55
    static let kelpGreen = Color(red: 0.133, green: 0.773, blue: 0.369)       // #22C55E
    static let kelpDark = Color(red: 0.086, green: 0.396, blue: 0.204)        // #166534

    // LED cables
    static let ledGreen = Color(red: 0.133, green: 0.773, blue: 0.369)        // #22C55E
    static let ledAmber = Color(red: 0.984, green: 0.749, blue: 0.141)        // #FBBF24
    static let ledRed = Color(red: 0.937, green: 0.267, blue: 0.267)          // #EF4444

    // Holographic UI
    static let holoBlue = Color(red: 0.0, green: 0.898, blue: 1.0).opacity(0.375)
    static let holoText = Color(red: 0.0, green: 0.898, blue: 1.0).opacity(0.69)

    // Error state
    static let errorTint = Color(red: 0.937, green: 0.267, blue: 0.267).opacity(0.25)

    // HUD overlay
    static let hudBg = TerrariumHUD.bg
    static let hudText = DesignTokens.UI.hudText
    static let hudSubtext = DesignTokens.UI.hudSubtext

    // Sick/desaturated crayfish
    static let crayfishSick = Color(red: 0.545, green: 0.482, blue: 0.482) // #8B7B7B

    // Food crumbs
    static let foodCyan = Color(red: 0.0, green: 0.898, blue: 1.0)            // tools
    static let foodAmber = Color(red: 0.984, green: 0.749, blue: 0.141)       // messages
    static let foodGreen = Color(red: 0.133, green: 0.773, blue: 0.369)       // code

    // Name tag
    static let claudeNameBg = Color(red: 0.753, green: 0.439, blue: 0.345).opacity(0.6)

    /// Linear interpolation between two SwiftUI Colors using resolved RGBA components.
    static func lerpColor(_ a: Color, _ b: Color, _ t: Float) -> Color {
        let f = min(1, max(0, t))
        if f < 0.01 { return a }
        if f > 0.99 { return b }
        let env = EnvironmentValues()
        let ra = a.resolve(in: env)
        let rb = b.resolve(in: env)
        return Color(
            red: Double(ra.red * (1 - f) + rb.red * f),
            green: Double(ra.green * (1 - f) + rb.green * f),
            blue: Double(ra.blue * (1 - f) + rb.blue * f),
            opacity: Double(ra.opacity * (1 - f) + rb.opacity * f)
        )
    }
}

enum TerrariumNameTagStyle {
    // Use the current OpenCode name tag as the SSOT across all creature types.
    static let referenceBodyWidthFraction: CGFloat = 0.044
    static let gapRatio: CGFloat = 0.15
    static let fontRatio: CGFloat = 0.31
    static let minWidthRatio: CGFloat = 1.1
    static let minHeightRatio: CGFloat = 0.22
    static let paddingRatio: CGFloat = 0.12
    static let textMeasureWidth: CGFloat = 500
    static let textMeasureHeight: CGFloat = 100
    static let cornerRadius: CGFloat = 4
}

func terrariumNameTagMetric(canvasWidth: CGFloat, scale: Float) -> CGFloat {
    canvasWidth * TerrariumNameTagStyle.referenceBodyWidthFraction * CGFloat(scale)
}

/// Frame-scoped queue for the 2D terrarium's name tags (DESIGN.md §6.4).
///
/// Each creature used to paint its tag inside its own `draw`, so a tag's
/// z-order was the creature order and a front tag could sit over any resident
/// behind it. While a layer is active, `drawTerrariumNameTag` only records the
/// request; the renderer resolves every tag with the same `ResidentLabelLayout`
/// rule the 3D aquarium uses and paints them after all creatures.
final class TerrariumNameTagLayer {
    struct Request {
        let name: String
        let cx: CGFloat
        let bodyTopY: CGFloat
        let bodyMetric: CGFloat
        let backgroundColor: Color
        let rank: ResidentLabelLayout.Rank
    }

    /// Canvas renders synchronously on one thread; the layer lives for one
    /// `TerrariumRenderer.draw` call and is cleared before it returns.
    nonisolated(unsafe) static var active: TerrariumNameTagLayer?
    private(set) var requests: [Request] = []

    func append(_ request: Request) { requests.append(request) }

    /// Resolves and paints every queued tag, lowest priority first.
    func flush(context: inout GraphicsContext) {
        guard !requests.isEmpty else { return }
        var geometry: [(request: Request, full: CGRect, compact: CGRect, body: CGRect)] = []
        for request in requests {
            let full = terrariumNameTagRect(context: context, request: request, compact: false)
            let compact = terrariumNameTagRect(context: context, request: request, compact: true)
            let body = CGRect(x: request.cx - request.bodyMetric * 0.7, y: request.bodyTopY,
                              width: request.bodyMetric * 1.4, height: request.bodyMetric * 1.2)
            geometry.append((request, full, compact, body))
        }
        func box(_ r: CGRect) -> ResidentLabelLayout.Box {
            .init(left: Float(r.minX), top: Float(r.minY), right: Float(r.maxX), bottom: Float(r.maxY))
        }
        let inputs = geometry.enumerated().map { index, g in
            ResidentLabelLayout.Input(id: String(index), rank: g.request.rank, body: box(g.body),
                                      fullTag: box(g.full), compactTag: box(g.compact))
        }
        for decision in ResidentLabelLayout.resolve(inputs) where decision.mode != .hidden {
            guard let index = Int(decision.id) else { continue }
            let g = geometry[index]
            let compact = decision.mode == .compact
            let rect = compact ? g.compact : g.full
            context.fill(Path(roundedRect: rect, cornerRadius: TerrariumNameTagStyle.cornerRadius),
                         with: .color(g.request.backgroundColor.opacity(Double(decision.backingOpacity))))
            let text = terrariumNameTagText(g.request, compact: compact)
                .foregroundColor(TerrariumColors.hudText.opacity(0.86 * Double(decision.textOpacity)))
            context.draw(context.resolve(text), at: CGPoint(x: rect.midX, y: rect.midY))
        }
        requests.removeAll()
    }
}

private func terrariumNameTagText(_ request: TerrariumNameTagLayer.Request, compact: Bool) -> Text {
    let fontSize = request.bodyMetric * TerrariumNameTagStyle.fontRatio * (compact ? 0.85 : 1)
    return Text(request.name).font(.system(size: fontSize, weight: .medium, design: .default))
}

private func terrariumNameTagRect(context: GraphicsContext, request: TerrariumNameTagLayer.Request, compact: Bool) -> CGRect {
    let metric = request.bodyMetric
    let padding = metric * TerrariumNameTagStyle.paddingRatio * (compact ? 0.7 : 1)
    let textSize = context.resolve(terrariumNameTagText(request, compact: compact)).measure(
        in: CGSize(width: TerrariumNameTagStyle.textMeasureWidth, height: TerrariumNameTagStyle.textMeasureHeight))
    let width = max(compact ? 0 : metric * TerrariumNameTagStyle.minWidthRatio, textSize.width + padding * 2)
    let height = max(compact ? 0 : metric * TerrariumNameTagStyle.minHeightRatio, textSize.height + padding * 0.6)
    // A compact chip hugs the body; the full tag keeps its gap above it.
    let bottom = request.bodyTopY - metric * TerrariumNameTagStyle.gapRatio * (compact ? 0.3 : 1)
    return CGRect(x: request.cx - width / 2, y: bottom - height, width: width, height: height)
}

func drawTerrariumNameTag(
    context: inout GraphicsContext,
    name: String,
    cx: CGFloat,
    bodyTopY: CGFloat,
    bodyMetric: CGFloat,
    backgroundColor: Color,
    rank: ResidentLabelLayout.Rank = .idle
) {
    let request = TerrariumNameTagLayer.Request(name: name, cx: cx, bodyTopY: bodyTopY, bodyMetric: bodyMetric,
                                                backgroundColor: backgroundColor, rank: rank)
    if let layer = TerrariumNameTagLayer.active {
        layer.append(request)
        return
    }
    // No layer (a single-creature preview): paint in place, as before.
    let rect = terrariumNameTagRect(context: context, request: request, compact: false)
    context.fill(Path(roundedRect: rect, cornerRadius: TerrariumNameTagStyle.cornerRadius), with: .color(backgroundColor))
    let text = terrariumNameTagText(request, compact: false).foregroundColor(TerrariumColors.hudText.opacity(0.86))
    context.draw(context.resolve(text), at: CGPoint(x: rect.midX, y: rect.midY))
}

// MARK: - Layout

enum TerrariumLayout {
    // Scene proportions (fraction of canvas)
    static let sandHeightFraction: Float = 0.35
    static let rockHeightFraction: Float = 0.25

    // Octopus
    static let octopusBodyRadius: Float = 0.050
    static let pixelAspect: Float = 2.0
    static let pixelGap: Float = 0.5

    // Standing positions
    static let standingY: Float = 0.62
    static let standingYDeep: Float = 0.75
    static let jitterRange: Float = 0.03

    // Swim bounds (octopus)
    static let swimMinX: Float = 0.18
    static let swimMaxX: Float = 0.55
    static let swimMinY: Float = 0.15
    static let swimMaxY: Float = 0.55

    // Swim bounds (tetra)
    static let tetraMinX: Float = 0.03
    static let tetraMaxX: Float = 0.92
    static let tetraMinY: Float = 0.08
    static let tetraMaxY: Float = 0.61

    // Crayfish — home + clear-anchor come from the cross-platform rules SSOT
    // (shared/src/terrarium-rules.ts → TerrariumRules.generated.swift).
    // 0.68 sat exactly on the OpenCode band's right edge and idle OpenCode
    // creatures landed on top of the crayfish.
    static let crayfishWidthFraction: Float = TerrariumRules.crayfishWidthFraction
    static let crayfishDefaultX: Float = TerrariumRules.crayfishHomeX
    static let crayfishSittingY: Float = TerrariumRules.crayfishSittingY
    static let crayfishRoutingY: Float = 0.48
    /// Floor-resting drifters (idle OpenCode, sleeping Antigravity) keep their
    /// rest anchor X at or left of this so the crayfish's floor territory
    /// (claws reach ~0.67) stays clear.
    static let crayfishClearMaxX: Float = TerrariumRules.crayfishClearMaxX

    // Cloud
    static let cloudBodyRadius: Float = 0.050
    static let cloudDefaultX: Float = 0.50
    static let cloudIdleY: Float = 0.45
    static let cloudProcessingY: Float = 0.20

    // Surface
    static let surfaceY: Float = 0.04
}

// MARK: - Timing

enum TerrariumTiming {
    // Octopus
    static let bobPeriod: Float = 4.0
    static let bobAmplitude: Float = 0.015
    static let swayAmplitude: Float = 0.008
    static let thinkingPulseSpeed: Float = 3.0

    // Tentacle
    static let tentacleSpeedWorking: Float = 1.5
    static let tentacleSpeedFloating: Float = 0.8
    static let tentacleSpeedAsking: Float = 1.0
    static let tentacleAmpWorking: Float = 0.08
    static let tentacleAmpFloating: Float = 0.04
    static let tentacleAmpAsking: Float = 0.05

    // Arm bob
    static let armSpeedWorking: Float = 1.0
    static let armSpeedFloating: Float = 0.5
    static let armAmpWorking: Float = 0.06
    static let armAmpFloating: Float = 0.02

    // Starburst
    static let starburstArmCount = 10
    static let starburstRotSpeed: Float = 0.5
    static let starburstPulseSpeed: Float = 3.0

    // Swimming waypoints
    static let swimLerpRate: Float = 3.0
    static let waypointMinInterval: Float = 1.5
    static let waypointMaxInterval: Float = 3.0

    // Crayfish
    static let heartbeatPeriod: Float = 4.0
    static let clawClapPeriod: Float = 1.2
    static let eyeFlashPeriod: Float = 0.8

    // Bubble
    static let bubbleRiseSpeed: Float = 0.08
    static let bubbleWobbleSpeed: Float = 3.0
    static let bubbleMaxCount = 70
    static let bubbleSpawnCalm: Float = 2.0      // seconds
    static let bubbleSpawnActive: Float = 0.3
    static let bubbleSpawnAlert: Float = 0.45

    // Environment
    static let causticsSpeed: Float = 1.5
    static let kelpSwaySpeed: Float = 1.0
    static let ledPulseSpeed: Float = 2.0

    // Creature bubble exhales
    static let octoBubbleInterval: Float = 2.5
    static let crayfishBubbleInterval: Float = 1.5

    // Tetra
    static let tetraSize: Float = 0.015
    static let tetraTailSpeed: Float = 8.0
    static let schoolAttractorWeight: Float = 0.4
    static let separationRadius: Float = 0.04
    static let alignmentRadius: Float = 0.08
    static let cohesionRadius: Float = 0.12
    static let maxFood = 30
    static let foodLifetime: Float = 5.0
    static let foodEatRadius: Float = 0.03
}

// MARK: - Awaiting badge

/// The one "needs you" mark every 2D resident wears: a small amber speech
/// bubble on the body's upper-right shoulder. It used to be a large grey
/// circle beside the body that covered the neighbour and read as a bubble
/// from the bubble system. Amber is the only status allowed to pulse, and it
/// pulses in brightness only (DESIGN.md §10 rule 4) — the shape holds still.
enum TerrariumAwaitBadge {
    static func draw(context: inout GraphicsContext, cx: CGFloat, halfWidth: CGFloat, top: CGFloat, time: Float) {
        let r = min(14, max(6.5, halfWidth * 0.36))
        // Beside the shoulder, below the name tag's row.
        let center = CGPoint(x: cx + halfWidth + r * 0.3, y: top + r * 0.75)
        let glow = 0.78 + 0.22 * Double(sin(time * 2.6) * 0.5 + 0.5)
        let amber = DesignTokens.Session.awaiting

        var bubble = Path(ellipseIn: CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2))
        // Tail toward the body, so the badge reads as the resident speaking.
        bubble.move(to: CGPoint(x: center.x - r * 0.85, y: center.y - r * 0.05))
        bubble.addLine(to: CGPoint(x: center.x - r * 1.45, y: center.y + r * 0.75))
        bubble.addLine(to: CGPoint(x: center.x - r * 0.45, y: center.y + r * 0.78))
        bubble.closeSubpath()

        context.drawLayer { layer in
            layer.addFilter(.shadow(color: amber.opacity(0.45 * glow), radius: r * 0.6))
            layer.fill(bubble, with: .color(amber.opacity(glow)))
        }
        context.draw(
            Text("?").font(.system(size: r * 1.25, weight: .heavy, design: .rounded))
                .foregroundColor(TerrariumColors.deepSea),
            at: CGPoint(x: center.x, y: center.y + r * 0.02))
    }
}
