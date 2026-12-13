#if os(macOS)
import AppKit
import SwiftUI

// The island's own settings, drawn in the island's language: sand text on the
// housing black, selection shown by inversion rather than by a status hue,
// because colour inside the island only ever means a session state.
// Every control is a click target; nothing here needs key focus or a menu,
// so the non-activating panel never has to become key.

struct NotchIslandSettingsPage: View {
    @ObservedObject var preferences: AppPreferences
    @ObservedObject var controller: NotchSessionPanel
    @State private var displays = IslandDisplay.connected

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s2) {
            HStack(spacing: DesignTokens.Spacing.s2) {
                NotchPillButton(title: String(localized: "Sessions"), systemImage: "chevron.left",
                                action: controller.closeIslandSettings)
                    .accessibilityLabel("Back to sessions")
                IslandStyle.kicker(String(localized: "Island settings"))
                Spacer()
                NotchPillButton(title: String(localized: "All Settings"), systemImage: "gearshape",
                                action: controller.openSettings)
            }
            .padding(.horizontal, DesignTokens.Spacing.s1)
            .padding(.bottom, DesignTokens.Spacing.s1)

            NotchChoiceRow(label: String(localized: "Show"),
                           choices: SessionIslandMode.allCases.map { ($0, $0.title) },
                           selection: $preferences.islandMode)
            if preferences.islandMode == .always {
                NotchChoiceRow(label: String(localized: "Display"),
                               choices: SessionIslandCopy.displayChoices(displays, selected: preferences.islandDisplayID)
                                   .map { ($0.id, $0.title) },
                               selection: $preferences.islandDisplayID)
            }
            NotchChoiceRow(label: String(localized: "Shortcut"),
                           choices: IslandShortcut.allCases.map { ($0, $0.title) },
                           selection: $preferences.islandShortcut)
            NotchSwitchRow(label: SessionIslandCopy.summaryOnly, isOn: $preferences.islandSummaryOnly)
            NotchSwitchRow(label: SessionIslandCopy.progressNotices, isOn: $preferences.showIslandProgressNotices)
            NotchSwitchRow(label: SessionIslandCopy.presentation, isOn: $preferences.islandPresentationMode)

            Spacer(minLength: 0)
            Text(note)
                .font(.system(size: 10.5))
                .foregroundStyle(preferences.islandShortcutUnavailable ? IslandStyle.awaiting : IslandStyle.subtext)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, DesignTokens.Spacing.s1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            displays = IslandDisplay.connected
        }
    }

    /// One line of consequence at a time: a refused shortcut, a pending move,
    /// then how to bring a hidden island back.
    private var note: String {
        if preferences.islandShortcutUnavailable { return SessionIslandCopy.shortcutUnavailable }
        if controller.placementDeferred {
            return String(localized: "The island moves to the chosen display when you close settings.")
        }
        return SessionIslandCopy.comeBack
    }
}

private struct NotchChoiceRow<Value: Hashable>: View {
    let label: String
    let choices: [(Value, String)]
    @Binding var selection: Value

    var body: some View {
        HStack(spacing: DesignTokens.Spacing.s2) {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(IslandStyle.text)
                .frame(width: 92, alignment: .leading)
            HStack(spacing: DesignTokens.Spacing.s1) {
                ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                    NotchChip(title: choice.1, selected: choice.0 == selection) { selection = choice.0 }
                }
            }
            Spacer(minLength: 0)
        }
        .notchSettingRow()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

private struct NotchChip: View {
    let title: String
    let selected: Bool
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            Text(verbatim: title)
                .font(.system(size: 10.5, weight: .semibold))
                .lineLimit(1)
                .truncationMode(.middle)
                .foregroundStyle(selected ? IslandStyle.surface : (hovered ? IslandStyle.text : IslandStyle.subtext))
                .padding(.horizontal, DesignTokens.Spacing.s2)
                .frame(maxWidth: 150)
                .frame(height: 20)
                .background(Capsule().fill(selected ? IslandStyle.text : (hovered ? IslandStyle.cardHover : IslandStyle.card)))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct NotchSwitchRow: View {
    let label: String
    @Binding var isOn: Bool

    var body: some View {
        Button { isOn.toggle() } label: {
            HStack(spacing: DesignTokens.Spacing.s2) {
                Text(label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(IslandStyle.text)
                    .lineLimit(1)
                Spacer(minLength: DesignTokens.Spacing.s2)
                NotchSwitch(isOn: isOn)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .notchSettingRow()
        .accessibilityRepresentation { Toggle(label, isOn: $isOn) }
    }
}

/// Sand thumb on the track when on, faint when off: state by inversion, not by hue.
private struct NotchSwitch: View {
    let isOn: Bool

    var body: some View {
        Capsule()
            .fill(isOn ? IslandStyle.text : IslandStyle.track)
            .frame(width: 28, height: 16)
            .overlay(alignment: isOn ? .trailing : .leading) {
                Circle()
                    .fill(isOn ? IslandStyle.surface : IslandStyle.subtext)
                    .frame(width: 12, height: 12)
                    .padding(2)
            }
            .animation(.easeOut(duration: Double(DesignTokens.Motion.fast) / 1000), value: isOn)
    }
}

private extension View {
    func notchSettingRow() -> some View {
        padding(.horizontal, DesignTokens.Spacing.s3)
            .frame(height: 34)
            .background(RoundedRectangle(cornerRadius: DesignTokens.Radius.lg, style: .continuous).fill(IslandStyle.card))
    }
}

/// The first open after onboarding: what the island is and where its settings live.
struct NotchIntroductionCard: View {
    @ObservedObject var controller: NotchSessionPanel

    var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s1) {
            HStack(spacing: DesignTokens.Spacing.s2) {
                IslandStyle.kicker(String(localized: "Session island"))
                Spacer()
                NotchPillButton(title: String(localized: "Island Settings"), systemImage: "gearshape",
                                action: controller.showIslandSettings)
            }
            Text("Your agents report here")
                .font(.system(size: 12.5, weight: .semibold))
            Text("When a session needs you or finishes, the island opens on its own. Click the top of the screen any time to see every session.")
                .font(.system(size: 10.5))
                .foregroundStyle(IslandStyle.subtext)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(DesignTokens.Spacing.s3)
        .frame(maxWidth: .infinity, minHeight: NotchContentMetrics.introductionHeight, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: DesignTokens.Radius.xl, style: .continuous).fill(IslandStyle.card))
        .accessibilityElement(children: .contain)
    }
}
#endif
