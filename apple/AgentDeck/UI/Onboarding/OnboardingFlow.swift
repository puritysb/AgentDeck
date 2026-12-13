import SwiftUI

/// First-run navigation is independent of authorization: skipping or going back
/// never revokes access, installs an integration, or fabricates a live session.
@MainActor
final class OnboardingFlow: ObservableObject {
    /// The Mac's steps; the island step leads from setup to where sessions
    /// will actually be followed. The iOS companion uses only appearance.
    enum Step: Int, CaseIterable { case appearance, agents, island, ready }
    enum Interest: String, CaseIterable, Identifiable {
        case mac, streamDeck, displays
        var id: String { rawValue }
        var title: String {
            switch self {
            case .mac: "Just this Mac"
            case .streamDeck: "I have a Stream Deck"
            case .displays: "Explore other screens"
            }
        }
    }
    @Published private(set) var step: Step = .appearance
    @Published var interest: Interest = .mac
    func next() { step = Step(rawValue: step.rawValue + 1) ?? .ready }
    func back() { step = Step(rawValue: step.rawValue - 1) ?? .appearance }

    enum Observation: Equatable {
        case receiving, ready, notConfigured
        static func resolve(installed: Bool, live: Bool) -> Self {
            if live { return .receiving }
            return installed ? .ready : .notConfigured
        }
        var title: String {
            switch self {
            case .receiving: "Session visible"
            case .ready: "Ready for the next activity"
            case .notConfigured: "Not set up"
            }
        }
    }

    /// nil preserves the behaviour of installations that predate guided setup.
    /// An explicit empty selection means the user chose to look around first.
    static func shouldSuggest(_ agent: String, selected: [String]?, configured: Bool, live: Bool) -> Bool {
        selected == nil || selected?.contains(agent) == true || configured || live
    }
}

/// One header grammar for every first-run page (DESIGN.md §5.3): a mono
/// kicker naming the step, the page title, then a left-aligned lede.
struct OnboardingHeader: View {
    let kicker: String
    let title: String
    let lede: String
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s2) {
            Text(kicker.uppercased())
                .font(.system(size: DesignTokens.FontSize.kicker, weight: .semibold, design: .monospaced))
                .kerning(DesignTokens.FontSize.kicker * DesignTokens.Tracking.kicker)
                .foregroundStyle(colorScheme == .dark ? DesignTokens.Kelp.s300 : DesignTokens.Kelp.s700)
            Text(title).font(.title.bold())
            Text(lede)
                .foregroundStyle(.secondary)
                .frame(maxWidth: 560, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Uses the real renderers; this empty habitat is explicitly a theme preview,
/// never synthetic activity placed into the user's session store.
struct OnboardingAppearance: View {
    @EnvironmentObject private var preferences: AppPreferences
    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s4) {
            OnboardingHeader(kicker: String(localized: "Appearance"), title: String(localized: "Make yourself at home"),
                             lede: String(localized: "See your AI work, recent results and usage in one place. Choose a view — you can change it later in Settings."))
            Picker("Appearance", selection: Binding(get: { preferences.effectiveDashboardType }, set: { preferences.dashboardType = $0 })) {
                ForEach(AppPreferences.DashboardType.available) { theme in
                    Text(theme.title).tag(theme)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("onboarding-appearance")
            Group {
                if preferences.effectiveDashboardType == .aquarium3D {
                    if #available(iOS 18.0, macOS 15.0, *) {
                        LivingAquariumScene()
                    }
                } else {
                    TerrariumView(terrariumState: TerrariumState())
                }
            }
            .frame(height: 210)
            .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Radius.xl, style: .continuous))
            .allowsHitTesting(false)
            .accessibilityLabel("Appearance preview, no live sessions")
            Text("Appearance preview · Your sessions appear after you connect an agent.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
}
