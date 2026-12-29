#if os(iOS)
import SwiftUI

/// Companion first use: appearance, then the same bounded connection/recovery
/// surface used by the dashboard. Discovery and authorization remain separate.
struct OnboardingScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @EnvironmentObject private var preferences: AppPreferences
    @State private var connecting = false
    @State private var showPreview = false

    init(connecting: Bool = false) {
        _connecting = State(initialValue: connecting)
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if connecting {
                        connectionGuidance
                        if stateHolder.connection.status != .connected {
                            ConnectionOverlay(presentation: .onboarding)
                                .frame(maxWidth: .infinity)
                        }
                    } else {
                        OnboardingAppearance()
                        Text("On iPhone and iPad, AgentDeck displays activity from your Mac. You can explore device previews before connecting.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
                .padding(24)
                .frame(maxWidth: 600)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            Divider()
            VStack(spacing: 12) {
                HStack {
                    if connecting {
                        Button("Back") {
                            stopPendingConnection()
                            connecting = false
                        }
                    }
                    Spacer()
                    Button(connecting ? "Open Dashboard" : "Find My Mac") {
                        if connecting { finish() }
                        else {
                            connecting = true
                            if stateHolder.connection.status != .connected {
                                stateHolder.retryConnectionWaterfall()
                            }
                        }
                    }.buttonStyle(.borderedProminent)
                }
                Button(stateHolder.connection.status == .connected ? "Explore Device Previews" : "Explore Without Connecting") {
                    stopPendingConnection()
                    showPreview = true
                }
            }.padding(16)
        }
        .onChange(of: scenePhase) { _, phase in
            // Settings can change Local Network permission before the user
            // ever reaches ContentView, which normally owns this lifecycle.
            guard stateHolder.connection.status == .connected || (connecting && !showPreview) else { return }
            if phase == .active { stateHolder.handleForegroundReturn() }
            if phase == .background { stateHolder.handleBackgroundEntry() }
        }
        .fullScreenCover(isPresented: $showPreview) {
            NavigationStack {
                DevicePreviewScreen()
                    .navigationTitle("Device Previews")
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Back to Setup") { showPreview = false }
                        }
                    }
            }
            .environmentObject(stateHolder)
            .environmentObject(preferences)
        }
    }

    private var connectionGuidance: some View {
        VStack(alignment: .leading, spacing: 12) {
            OnboardingHeader(kicker: String(localized: "Connect"), title: String(localized: "Connect to your Mac"),
                             lede: String(localized: "Open Devices → Pair Device on your Mac. Scan its secure QR code or import the public profile, then enter the separate pairing code."))
            if stateHolder.connection.status == .connected {
                Label("Connected to AgentDeck", systemImage: "checkmark.circle")
                Text("Your Mac shares the agent activity it receives. If no sessions are active, you can still open the dashboard.")
            } else {
                SecurePairingForm()
            }
        }
    }

    private func stopPendingConnection() {
        if stateHolder.connection.status != .connected {
            stateHolder.stopConnectionAttempts()
        }
    }

    private func finish() {
        // ContentView owns connection recovery after the transition. Completing
        // orientation is not a claim that pairing succeeded.
        preferences.hasSeenMonitorEmptyGuide = true
        preferences.hasSeenOnboarding = true
    }
}
#endif
