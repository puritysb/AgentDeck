#if os(macOS)
import SwiftUI

/// Opens the live island once onboarding closes. Absent in previews and tests,
/// where finishing simply dismisses the sheet.
struct SessionIslandIntroductionKey: EnvironmentKey {
    static let defaultValue: (@MainActor @Sendable () -> Void)? = nil
}

extension EnvironmentValues {
    var introduceSessionIsland: (@MainActor @Sendable () -> Void)? {
        get { self[SessionIslandIntroductionKey.self] }
        set { self[SessionIslandIntroductionKey.self] = newValue }
    }
}

struct OnboardingSheet: View {
    @EnvironmentObject private var preferences: AppPreferences
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @EnvironmentObject private var daemonService: DaemonService
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openWindow) private var openWindow
    @Environment(\.introduceSessionIsland) private var introduceSessionIsland
    @StateObject private var flow: OnboardingFlow

    init(flow: OnboardingFlow = OnboardingFlow()) {
        _flow = StateObject(wrappedValue: flow)
    }
    @State private var feedback: [String: String] = [:]
    @State private var showsOtherAgents = false
    @State private var displays = IslandDisplay.connected

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: DesignTokens.Spacing.s5) {
                    switch flow.step {
                    case .appearance:
                        OnboardingAppearance()
                        Text("This Mac is all you need. Extra devices are optional.")
                            .font(.callout)
                    case .agents: agents
                    case .island: island
                    case .ready: ready
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(DesignTokens.Spacing.s8)
            }
            Divider()
            HStack(spacing: DesignTokens.Spacing.s3) {
                progress
                Button("Set Up Later") { finish() }
                    .accessibilityIdentifier("onboarding-skip")
                Spacer()
                if flow.step != .appearance { Button("Back") { flow.back() } }
                Button(flow.step == .ready ? String(localized: "Get Started") : String(localized: "Continue")) {
                    if flow.step == .agents { recordAgentChoiceIfNeeded() }
                    if flow.step == .ready { finish(introducingIsland: true) } else { flow.next() }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("onboarding-next")
            }.padding(DesignTokens.Spacing.s5)
        }
        .frame(width: 680, height: 660)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            displays = IslandDisplay.connected
        }
    }

    /// One dot per step; the current one is a pill. Numbers stay for VoiceOver.
    private var progress: some View {
        HStack(spacing: DesignTokens.Spacing.s1) {
            ForEach(OnboardingFlow.Step.allCases, id: \.self) { step in
                Capsule()
                    .fill(step.rawValue <= flow.step.rawValue ? DesignTokens.Kelp.s500 : Color.secondary.opacity(0.3))
                    .frame(width: step == flow.step ? 16 : 6, height: 6)
            }
        }
        .animation(.easeOut(duration: Double(DesignTokens.Motion.base) / 1000), value: flow.step)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Step \(flow.step.rawValue + 1) of \(OnboardingFlow.Step.allCases.count)")
    }

    /// Whether the live island is on screen right now with the current choice.
    private var islandVisible: Bool {
        !preferences.islandPresentationMode
            && IslandDisplay.placement(on: displays, mode: preferences.islandMode,
                                       preferredID: preferences.islandDisplayID) != nil
    }

    private var hasCameraHousing: Bool { displays.contains { $0.physical != nil } }

    private var island: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s4) {
            OnboardingHeader(
                kicker: String(localized: "Session island"),
                title: hasCameraHousing ? String(localized: "Your sessions, beside the camera")
                                        : String(localized: "Your sessions, at the top of the screen"),
                lede: String(localized: "When an agent needs you or finishes, the island opens on its own. Click it to see every session, answer a question, or jump to the session’s window."))
            IslandPracticeStage(notched: hasCameraHousing)
            VStack(alignment: .leading, spacing: DesignTokens.Spacing.s2) {
                Text("Where to show it").font(.headline)
                Picker(SessionIslandCopy.mode, selection: $preferences.islandMode) {
                    ForEach(SessionIslandMode.allCases, id: \.self) { mode in Text(mode.title).tag(mode) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .accessibilityIdentifier("onboarding-island-mode")
                if preferences.islandMode == .always {
                    Picker(SessionIslandCopy.display, selection: $preferences.islandDisplayID) {
                        ForEach(SessionIslandCopy.displayChoices(displays, selected: preferences.islandDisplayID), id: \.id) { choice in
                            Text(verbatim: choice.title).tag(choice.id)
                        }
                    }
                    .frame(maxWidth: 360)
                }
                if islandVisible {
                    Label("It’s on now. Look at the top of your screen. The gear inside the island changes these settings.",
                          systemImage: "checkmark.circle")
                        .font(.callout)
                } else {
                    Text(SessionIslandCopy.detail(mode: preferences.islandMode, displays: displays,
                                                  selected: preferences.islandDisplayID))
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
            .padding(DesignTokens.Spacing.s4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.xl, style: .continuous))
        }
    }

    /// Record the fresh user's agent choice once they have made one — leaving
    /// the agents step, Set Up Later, or Open Dashboard (Connect records its
    /// own). `[]` means "explicitly skipped" and suppresses the Claude/Codex
    /// setup cards, so merely opening the sheet must not write it: a user who
    /// quits on step 1 keeps `nil` and still sees the cards. Existing access
    /// or consent is never changed here.
    private func recordAgentChoiceIfNeeded() {
        guard preferences.onboardingAgents == nil else { return }
        var selected: [String] = []
        if preferences.hooksInstalled || hasSession("claude") { selected.append("claude") }
        if preferences.codexConfigInstalled || hasSession("codex") { selected.append("codex") }
        preferences.onboardingAgents = selected
    }

    private var agents: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s4) {
            OnboardingHeader(kicker: String(localized: "Agents"), title: String(localized: "Connect the agents you use"),
                             lede: String(localized: "Choose either, both, or continue without connecting. AgentDeck observes work in your existing apps; it does not start an agent or ask for an account password."))
            agentCard("claude", name: "Claude Code", type: "claude-code",
                      detail: "Allow activity reporting from Claude Code. You choose its settings file before AgentDeck adds its own entries.")
            agentCard("codex", name: "Codex App & CLI", type: "codex-app",
                      detail: "Allow activity reporting from Codex. You choose its configuration file; your model and other integrations are preserved.")
            Text("Use your agent as usual after setup. A running session may need to be reopened before it picks up the change.")
                .font(.callout).foregroundStyle(.secondary)
            DisclosureGroup("Other agents", isExpanded: $showsOtherAgents) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("OpenCode, Kiro and OpenClaw can be configured in Settings → Integrations when you use them.")
                    if hasSession("hermes") {
                        Label("Hermes activity is arriving", systemImage: "checkmark.circle")
                        Text("This is a read-only view of your existing Hermes connection.")
                    }
                    Button("Open Integrations") { finish(opening: "settings") }
                }.padding(.top, 8)
            }
        }
    }

    private func hasSession(_ agent: String) -> Bool {
        stateHolder.state.siblingSessions.contains {
            $0.alive && ($0.agentType == agent || (agent == "claude" && $0.agentType == "claude-code")
                || (agent == "codex" && ["codex-app", "codex-cli"].contains($0.agentType ?? "")))
        }
    }

    private func observation(_ agent: String) -> OnboardingFlow.Observation {
        .resolve(installed: agent == "claude" ? preferences.hooksInstalled : preferences.codexConfigInstalled,
                 live: hasSession(agent))
    }

    private func agentCard(_ id: String, name: String, type: String, detail: String) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s2) {
            HStack {
                SessionCreatureIcon(agentType: type, tint: SessionBrand.color(for: type), size: 28)
                Text(name).font(.headline)
                Spacer()
                Text(observation(id).title).font(.caption).foregroundStyle(.secondary)
            }
            Text(detail).font(.callout).foregroundStyle(.secondary)
            if observation(id) == .notConfigured {
                if daemonService.isUsingExternalDaemon {
                    Text("This Mac is receiving sessions from an existing connection. New activity will appear here when that connection reports it.")
                        .font(.callout)
                } else {
                    Button(feedback[id] == nil ? "Connect \(name)" : "Try Again") {
                        var selected = preferences.onboardingAgents ?? []
                        if !selected.contains(id) { selected.append(id) }
                        preferences.onboardingAgents = selected
                        if id == "claude" { _ = HookInstaller.promptAndInstall() }
                        else { _ = CodexConfigInstaller.promptAndInstall() }
                        feedback[id] = observation(id) == .notConfigured
                            ? "Setup was not completed. You can try again or continue and set it up later."
                            : nil
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("onboarding-connect-\(id)")
                }
            }
            if let message = feedback[id] { Text(message).font(.caption) }
            if id == "codex", observation(id) != .notConfigured, !preferences.codexUsageAccessEnabled, !daemonService.isUsingExternalDaemon {
                Button("Add usage limits (optional)…") { _ = preferences.chooseCodexDirectory() }
                Text("Usage needs separate read access to your Codex folder. Activity reporting works without it.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(DesignTokens.Spacing.s4)
        .background(.quaternary, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.xl, style: .continuous))
    }

    private var ready: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Spacing.s4) {
            OnboardingHeader(kicker: String(localized: "Ready"), title: String(localized: "Your dashboard is yours"),
                             lede: readyLede)
            if islandVisible {
                Label("When you finish, the island opens once at the top of the screen so you know where to look.",
                      systemImage: "rectangle.topthird.inset.filled")
                    .font(.callout)
            }
            Text("Want to use a device you already have?").font(.headline)
            Picker("Optional devices", selection: $flow.interest) {
                ForEach(OnboardingFlow.Interest.allCases) { item in Text(item.title).tag(item) }
            }.pickerStyle(.segmented)
            deviceStory
            Divider()
            Text("Optional notifications").font(.headline)
            Text("Get a notification when a session needs your attention. You can decide later in Settings.")
                .font(.callout).foregroundStyle(.secondary)
            Button("Choose Notifications…") {
                Task { await NotificationPermission.chooseFromUserAction() }
            }
        }
    }

    private var readyLede: String {
        if hasSession("claude") || hasSession("codex") || stateHolder.state.siblingSessions.contains(where: \.alive) {
            return String(localized: "Your sessions are visible. Follow them here or from the island.")
        }
        if preferences.hasConfiguredObservation {
            return String(localized: "Observation is set up. Your next agent activity will appear here. You can use your agent as usual.")
        }
        return String(localized: "You can look around now. Connect an agent later from Settings → Dashboard → Set Up AgentDeck to see live work.")
    }

    @ViewBuilder private var deviceStory: some View {
        switch flow.interest {
        case .mac:
            Text("All core dashboard views work on this Mac. You can explore extra screens any time from Preview Devices.")
                .foregroundStyle(.secondary)
        case .streamDeck:
            Text("Keep session status on your keys while you work. Supported actions can show real questions from an agent; available controls depend on the session.")
            if let devices = stateHolder.state.moduleHealth?.streamDeck?.devices, !devices.isEmpty {
                Label("Stream Deck is reporting to AgentDeck", systemImage: "checkmark.circle")
            } else {
                Text("An existing AgentDeck action in Stream Deck reports connected keys here. A USB connection alone does not report sessions.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Button("Preview Devices") { finish(opening: "device-preview") }
        case .displays:
            Text("An iPad or iPhone can show your live dashboard beside your work. Ambient displays can keep session status visible at a glance.")
            Text("Preview layouts without hardware, or pair a screen you already own. Pairing requires network access to this Mac.")
                .font(.callout).foregroundStyle(.secondary)
            HStack {
                Button("Preview Devices") { finish(opening: "device-preview") }
                Button("Pair Device") { finish(opening: "pairing-qr") }
            }
            Link("Get AgentDeck for iPhone or iPad", destination: AppMetadata.appStoreURL)
        }
    }

    private func finish(opening window: String? = nil, introducingIsland: Bool = false) {
        recordAgentChoiceIfNeeded()
        preferences.hasSeenMonitorEmptyGuide = true
        preferences.hasSeenOnboarding = true
        let introduce = introducingIsland && islandVisible ? introduceSessionIsland : nil
        dismiss()
        if let window { openWindow(id: window) }
        // After the sheet's own click and dismissal, so the island's
        // click-outside monitor does not close it the moment it opens.
        if let introduce {
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(450))
                introduce()
            }
        }
    }
}
#endif
