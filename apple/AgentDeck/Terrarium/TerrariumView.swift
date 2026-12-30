// TerrariumView.swift — 60fps animated aquarium using TimelineView + Canvas

import SwiftUI

struct TerrariumView: View {
    let terrariumState: TerrariumState
    var assistants: [DeckAssistant] = []
    var animationPaused = false
    var includeHabitat: Bool = true
    var showsResidentLabels = true

    /// Optional tap handler: receives the session ID of the tapped creature.
    /// Works on macOS (click) and iOS/iPadOS (touch) — both use the same
    /// overlay + hit-test math because SwiftUI normalizes `onTapGesture` to
    /// the gesture recognizer that matches the platform.
    var onCreatureTapped: ((String) -> Void)?

    /// Optional tap handler for personal agent creatures (Gemini / Claude Duet),
    /// kept separate from session inspection and command routing.
    var onPersonalAgentTapped: ((String) -> Void)?

    /// Optional tap handler invoked when a tap lands on empty water — i.e.
    /// `creatureAtPoint` returned nil. Mirrors the ESP32 firmware's
    /// "tap aquarium background to hide HUD" pattern so the iOS dashboard
    /// can fade SessionListPanel + TopologyRail for an unobstructed view.
    /// Cross-platform safe; the call site decides whether to wire it up.
    var onBackgroundTapped: (() -> Void)?

    @Environment(\.pixelSky) private var pixelSky
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var renderer = TerrariumRenderer()

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: animationPaused)) { timeline in
            Canvas { context, size in
                let dt = renderer.deltaTime(now: timeline.date)

                renderer.animateHermes = !reduceMotion && !animationPaused
                renderer.animateCompanions = !reduceMotion && !animationPaused
                renderer.update(dt: dt, state: terrariumState, assistants: assistants)
                renderer.draw(context: &context, size: size, includeHabitat: includeHabitat,
                              residentLabels: showsResidentLabels, sky: pixelSky,
                              skyTick: reduceMotion ? 0 : Int(timeline.date.timeIntervalSinceReferenceDate * Double(TerrariumRules.skyPixelHz)) % TerrariumRules.skyCycle)

            }
        }
        .overlay {
            if onCreatureTapped != nil || onPersonalAgentTapped != nil || onBackgroundTapped != nil {
                GeometryReader { geo in
                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture { location in
                            let nx = Float(location.x / geo.size.width)
                            let ny = Float(location.y / geo.size.height)
                            if let assistantId = renderer.personalAgentAtPoint(nx: nx, ny: ny) {
                                onPersonalAgentTapped?(assistantId)
                            } else if let sessionId = renderer.creatureAtPoint(nx: nx, ny: ny) {
                                onCreatureTapped?(sessionId)
                            } else {
                                onBackgroundTapped?()
                            }
                        }
                }
            }
        }
    }
}
