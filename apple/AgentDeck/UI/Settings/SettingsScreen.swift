// SettingsScreen.swift — Settings dialog (matches Android TabletSettingsDialog.kt)

import SwiftUI
#if os(macOS)
import CoreLocation

private struct SessionIslandSettings: View {
    @ObservedObject var preferences: AppPreferences
    @State private var displays = IslandDisplay.connected

    var body: some View {
        Group {
            Picker(SessionIslandCopy.mode, selection: $preferences.islandMode) {
                ForEach(SessionIslandMode.allCases, id: \.self) { mode in
                    Text(mode.title).tag(mode)
                }
            }
            .accessibilityIdentifier("session-island-mode")
            if preferences.islandMode == .always {
                Picker(SessionIslandCopy.display, selection: $preferences.islandDisplayID) {
                    ForEach(SessionIslandCopy.displayChoices(displays, selected: preferences.islandDisplayID), id: \.id) { choice in
                        Text(verbatim: choice.title).tag(choice.id)
                    }
                }
                .accessibilityIdentifier("session-island-display")
            }
            IslandPracticeButton(preferences: preferences)
            if preferences.islandMode != .off {
                Picker(SessionIslandCopy.shortcut, selection: $preferences.islandShortcut) {
                    ForEach(IslandShortcut.allCases, id: \.self) { shortcut in
                        Text(shortcut.title).tag(shortcut)
                    }
                }
                .accessibilityIdentifier("session-island-shortcut")
                if preferences.islandShortcutUnavailable {
                    Text(SessionIslandCopy.shortcutUnavailable)
                        .foregroundStyle(DesignTokens.Session.awaiting)
                        .font(.caption)
                } else {
                    Text(SessionIslandCopy.shortcutHint)
                        .font(.caption).foregroundStyle(.secondary)
                }
                Toggle(SessionIslandCopy.summaryOnly, isOn: $preferences.islandSummaryOnly)
                Toggle(SessionIslandCopy.progressNotices, isOn: $preferences.showIslandProgressNotices)
            }
            if preferences.islandMode != .off || preferences.islandPresentationMode {
                Toggle(SessionIslandCopy.presentation, isOn: $preferences.islandPresentationMode)
                Text(SessionIslandCopy.presentationHint)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text(SessionIslandCopy.detail(mode: preferences.islandMode, displays: displays,
                                          selected: preferences.islandDisplayID))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)) { _ in
            displays = IslandDisplay.connected
        }
    }
}

@MainActor
private final class WeatherLocationPicker: NSObject, ObservableObject, @preconcurrency CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var completion: ((Result<CLLocation, Error>) -> Void)?

    override init() { super.init(); manager.delegate = self; manager.desiredAccuracy = kCLLocationAccuracyKilometer }

    func request(_ completion: @escaping (Result<CLLocation, Error>) -> Void) {
        self.completion = completion
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorized, .authorizedAlways: manager.requestLocation()
        default: completion(.failure(CLError(.denied))); self.completion = nil
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus == .authorized || manager.authorizationStatus == .authorizedAlways {
            manager.requestLocation()
        } else if manager.authorizationStatus != .notDetermined {
            completion?(.failure(CLError(.denied))); completion = nil
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        completion?(.success(location)); completion = nil
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        completion?(.failure(error)); completion = nil
    }
}
#endif

struct SettingsScreen: View {
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @EnvironmentObject private var preferences: AppPreferences
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    @EnvironmentObject private var daemonService: DaemonService
    #endif
    @Environment(\.dismiss) private var dismiss
    @State private var manualUrl = ""
    @State private var showRemoveAntigravityConfirm = false
    @State private var showRemoveCodexUsageConfirm = false
    @State private var showRemoveKiroConfirm = false
    @State private var openClawGatewayTokenInput: String = ""
    @State private var openClawGatewayTokenSaved: Bool = false
    @State private var openClawGatewayTokenError: String?
    @State private var openClawGatewayCertificateMessage: String?
    @State private var openClawGatewayCertificateSaved = false
    @State private var openClawIdentityResetMessage: String?
    @State private var openClawIdentityResetSucceeded: Bool = false
    @State private var anthropicAdminApiKeyInput: String = ""
    @State private var anthropicAdminApiKeySaved: Bool = false
    @State private var anthropicAdminApiKeyError: String?
    @State private var zaiApiKeyInput: String = ""
    @State private var zaiApiKeySaved: Bool = false
    @State private var zaiApiKeyError: String?
    @State private var zaiApiKeySaving = false
    @State private var zaiExternalEditable = true
    @State private var zaiConfigurationLoading = false
    #if os(macOS)
    @State private var portInput: String = ""
    @StateObject private var weatherLocationPicker = WeatherLocationPicker()
    @State private var weatherLocationStatus = ""
    /// Which section is visible in the macOS NavigationSplitView detail.
    /// Default lands on Integrations so first-run users see the actions
    /// that actually unblock quota / OpenClaw / hooks, not an "Advanced"
    /// section that's mostly informational.
    @State private var selectedSection: SettingsSection = .integrations
    /// Whether the Advanced group in the sidebar is expanded. Collapsed
    /// by default so the first read is only 4 rows (Integrations, Dashboard,
    /// About, Advanced ►).
    @State private var advancedExpanded: Bool = false
    /// Live slider value for the display-sleep dim level. Committed to
    /// `preferences.displaySleepDimLevel` only when the drag ends so we don't
    /// rewrite settings.json + re-broadcast a brightness command on every tick.
    @State private var dimLevelDraft: Double = 10
    #endif
    #if os(iOS)
    /// iOS QR pairing scanner modal presentation flag.
    @State private var showQRScanner: Bool = false
    /// User-facing error message shown below the Scan QR button when a
    /// scanned payload isn't a valid AgentDeck pairing URL.
    @State private var scanError: String?
    #endif

    var body: some View {
        #if os(macOS)
        macOSSettings
        #else
        iOSSettings
        #endif
    }

    // MARK: - iOS (matches Android TabletSettingsDialog)

    private var iOSSettings: some View {
        ZStack {
            // Semi-transparent background
            Color.black.opacity(0.4)
                .ignoresSafeArea()
                .onTapGesture { dismiss() }

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // Title
                    Text("Settings")
                        .font(.title2.bold())
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, alignment: .center)

                    // ─────── Essentials ───────
                    // Card order is tuned for the iOS client mental model:
                    // pairing/connection comes first because nothing else
                    // works until this device finds the Mac. Mac-side
                    // integrations and display panels follow.
                    settingsCard(
                        title: "Connection",
                        subtitle: "How this device pairs with your Mac. mDNS auto-discovery + manual URL + QR scan."
                    ) {
                        connectionContent
                    }

                    // Mac-side integrations are read-only on iOS — surface
                    // them so the user sees what's wired up on their Mac,
                    // but the in-card banner makes it clear that changes
                    // need to happen in AgentDeck on the Mac.
                    settingsCard(
                        title: "Mac integrations",
                        subtitle: "Status only. Set these up in AgentDeck on your Mac."
                    ) {
                        VStack(alignment: .leading, spacing: 12) {
                            macIntegrationsReadOnlyBanner
                            servicesContent
                        }
                    }

                    settingsCard(
                        title: "Display panels",
                        subtitle: "Choose which sections of the dashboard appear."
                    ) {
                        dashboardContent
                    }

                    settingsCard(title: "About") {
                        aboutContent
                    }

                    // ─────── Advanced (collapsed by default) ───────
                    // Display sleep sync is the only knob users rarely
                    // touch after first setup. Pairing/discovery moved
                    // into Connection above.
                    DisclosureGroup("Advanced") {
                        VStack(alignment: .leading, spacing: 16) {
                            settingsCard(
                                title: "Display & sleep",
                                subtitle: "Sync this device's brightness with the host Mac display."
                            ) {
                                displayContent
                            }
                        }
                        .padding(.top, 8)
                    }
                    .foregroundStyle(.white)
                    .tint(.white)
                    .padding(.horizontal, 4)

                    // Close button (matches Android)
                    Button {
                        dismiss()
                    } label: {
                        Text("Close")
                            .font(.body.bold())
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 12)
                            .background(
                                Color(red: 0.278, green: 0.318, blue: 0.373), // #475569
                                in: RoundedRectangle(cornerRadius: 8)
                            )
                    }
                }
                .padding(24)
            }
            .frame(maxWidth: 500)
            .background(
                Color(red: 0.118, green: 0.161, blue: 0.231).opacity(0.9), // #1E293B
                in: RoundedRectangle(cornerRadius: 16)
            )
            .padding(.vertical, 40)
        }
        .presentationBackground(.clear)
    }

    // MARK: - Mac integrations banner (iOS read-only framing)

    /// Header for the "Mac integrations" card on iOS. The card surfaces
    /// `servicesContent` (claude/codex/openclaw/antigravity status rows),
    /// but every editor inside that view is gated `#if os(macOS) && AGENTDECK_APP_STORE`.
    /// This banner sets reader expectations up front so the rows are
    /// understood as a status mirror, not as something tappable.
    private var macIntegrationsReadOnlyBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "info.circle")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)
                .padding(.top, 1)
            Text("These integrations are configured in AgentDeck on your Mac. The list below mirrors what your Mac reports.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.bottom, 4)
    }

    // MARK: - macOS

    #if os(macOS)
    /// Navigable sections in the macOS Settings scene. Grouped into
    /// "Essentials" (shown first, relevant to every user) and "Advanced"
    /// (collapsed by default, network/hardware/developer concerns).
    /// Labels are rewritten from the original GroupBox titles to avoid
    /// jargon like "Daemon" / "Discovery" — first-run users shouldn't
    /// have to know what those mean to find the right setting.
    enum SettingsSection: Hashable, Identifiable {
        case remoteMonitoring
        case integrations
        #if AGENTDECK_DOT_PREVIEW
        case dot
        #endif
        case dashboard
        case about
        case connection
        case daemon
        case pairing
        case display
        case hardware
        case evaluation
        case timelineSummary

        var id: Self { self }

        var title: String {
            switch self {
            case .remoteMonitoring: "Remote monitoring"
            case .integrations:    "Integrations"
            #if AGENTDECK_DOT_PREVIEW
            case .dot:             "Dot"
            #endif
            case .dashboard:       "Dashboard"
            case .about:           "About"
            case .connection:      "Connection"
            case .daemon:          "Local server"
            case .pairing:         "iPad / iPhone pairing"
            case .display:         "Display & sleep"
            case .hardware:        "ESP32 & Pixoo"
            case .evaluation:      "Agent evaluation (APME)"
            case .timelineSummary: "Timeline summary"
            }
        }

        var icon: String {
            switch self {
            case .remoteMonitoring: "icloud"
            case .integrations:    "link"
            #if AGENTDECK_DOT_PREVIEW
            case .dot:             "circle"
            #endif
            case .dashboard:       "macwindow"
            case .about:           "info.circle"
            case .connection:      "network"
            case .daemon:          "server.rack"
            case .pairing:         "ipad.and.iphone"
            case .display:         "display"
            case .hardware:        "cpu"
            case .evaluation:      "chart.bar.doc.horizontal"
            case .timelineSummary: "text.bubble"
            }
        }

        /// One-line subtitle shown under the section title in the detail
        /// pane. Written as "what this section does" so the user can tell
        /// at a glance whether they're in the right place without
        /// reading every control. Avoids terms that require AgentDeck
        /// internals knowledge (daemon, mDNS, hook JSON, etc.).
        var subtitle: String {
            switch self {
            case .remoteMonitoring:
                "Share encrypted work counts and attention updates with your iPhone."
            case .integrations:
                "Wire up Claude Code, OpenClaw, and Anthropic API — everything AgentDeck talks to."
            #if AGENTDECK_DOT_PREVIEW
            case .dot:
                "Connect Dot and choose how it appears on your displays."
            #endif
            case .dashboard:
                "What shows up on the terrarium and in the menu bar."
            case .about:
                "Version, attributions, and support links."
            case .connection:
                "How this Mac/iPad finds the AgentDeck server and handles reconnects."
            case .daemon:
                "Port the local server listens on. Leave at 9120 unless something else already uses it."
            case .pairing:
                "How iPad or iPhone discovers this Mac. Usually automatic over Wi-Fi."
            case .display:
                "Sleep and wake behaviour for the Mac display."
            case .hardware:
                "Optional ESP32 boards and Pixoo LED matrix displays."
            case .evaluation:
                "APME scores agent turns. Pick a judge backend — local MLX is free."
            case .timelineSummary:
                "Pick which model writes the one-line topic on each turn's chat_end row. Apple Intelligence is on-device and free."
            }
        }
    }

    #if AGENTDECK_DOT_PREVIEW
    private static let essentialSections: [SettingsSection] = [.integrations, .remoteMonitoring, .dot, .dashboard, .about]
    #else
    private static let essentialSections: [SettingsSection] = [.integrations, .remoteMonitoring, .dashboard, .about]
    #endif
    private static let advancedSections: [SettingsSection] = [.connection, .daemon, .pairing, .display, .hardware, .evaluation, .timelineSummary]

    private var macOSSettings: some View {
        NavigationSplitView {
            macOSSidebar
                .navigationSplitViewColumnWidth(min: 200, ideal: 220, max: 260)
        } detail: {
            macOSDetail
        }
        .frame(minWidth: 720, minHeight: 520)
        .aquariumSurface()
    }

    private var macOSSidebar: some View {
        List(selection: $selectedSection) {
            Section("Essentials") {
                ForEach(Self.essentialSections) { section in
                    Label(section.title, systemImage: section.icon)
                        .tag(section)
                        .listRowBackground(Color.clear)
                }
            }
            Section(isExpanded: $advancedExpanded) {
                ForEach(Self.advancedSections) { section in
                    Label(section.title, systemImage: section.icon)
                        .tag(section)
                        .listRowBackground(Color.clear)
                }
            } header: {
                Text("Advanced")
            }
        }
        .listStyle(.sidebar)
        // Hide the List's default opaque material fill so the aquarium
        // gradient underneath is visible. Without this the sidebar
        // renders as an opaque light-vibrancy panel that clashes with
        // the dark detail area.
        .scrollContentBackground(.hidden)
    }

    @ViewBuilder
    private var macOSDetail: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(selectedSection.title)
                        .font(.title2.bold())
                    Text(selectedSection.subtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                sectionContent(for: selectedSection)
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Renders the content view for the selected section. Integrations
    /// is a composite (Claude Code hooks + every third-party service
    /// row in one place) so first-run users don't have to visit two
    /// sections to wire up Claude + OpenClaw + Admin API.
    @ViewBuilder
    private func sectionContent(for section: SettingsSection) -> some View {
        switch section {
        case .remoteMonitoring:
            RemoteObservationView(embedded: true)
        case .integrations:
            VStack(alignment: .leading, spacing: 14) {
                #if AGENTDECK_CLOUDKIT_POC
                CloudKitProbeView()
                Divider()
                #endif
                claudeHooksContent
                Divider()
                codexObservationContent
                Divider()
                servicesContent
                #if AGENTDECK_DOT_PREVIEW
                Divider()
                Button("Dot connection…") { selectedSection = .dot }
                #endif
            }
        #if AGENTDECK_DOT_PREVIEW
        case .dot:
            DotConnectionSetupView()
        #endif
        case .dashboard:
            dashboardContent
        case .about:
            aboutContent
        case .connection:
            connectionContent
        case .daemon:
            daemonContent
        case .pairing:
            VStack(alignment: .leading, spacing: 16) {
                discoveryContent
                PairingRotationSettings(port: Int(daemonService.port))
            }
        case .display:
            displayContent
        case .hardware:
            hardwareContent
        case .evaluation:
            apmeContent
        case .timelineSummary:
            timelineSummaryContent
        }
    }
    #endif

    // MARK: - Settings Card (Android Card style)

    private func settingsCard(
        title: String,
        subtitle: String? = nil,
        @ViewBuilder content: () -> some View
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(TerrariumHUD.subtext)

            if let subtitle {
                Text(subtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 4)
            }

            VStack(alignment: .leading, spacing: 10) {
                content()
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                Color(red: 0.2, green: 0.255, blue: 0.333), // #334155
                in: RoundedRectangle(cornerRadius: 12)
            )
        }
    }

    // MARK: - Connection Content

    private var connectionContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Status badge
            HStack(spacing: 6) {
                Circle()
                    .fill(stateHolder.connection.status == .connected
                          ? TerrariumHUD.ledGreen : TerrariumHUD.ledRed.opacity(0.6))
                    .frame(width: 8, height: 8)
                Text(stateHolder.connection.status == .connected ? "Connected" : "Disconnected")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.white)
            }

            if stateHolder.connection.status == .connected {
                if let url = stateHolder.connection.url {
                    Text(url)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(TerrariumHUD.subtext)
                }

                Button("Disconnect") {
                    stateHolder.disconnectBridge()
                }
                .buttonStyle(.bordered)
                .tint(.red)
            } else {
                // Manual address input. No token in the hint: an address alone
                // is enough now — the daemon refuses it, records the knock, and
                // the operator approves the device on the Mac. That path asks
                // nothing of whoever is holding this device, which is the whole
                // point on a screen with an awkward keyboard. A full
                // `ws://host:port?token=…` still works if one is pasted.
                HStack {
                    TextField("192.168.1.5:9120", text: $manualUrl)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 12, design: .monospaced))
                        #if os(iOS)
                        .autocapitalization(.none)
                        .keyboardType(.URL)
                        #endif

                    Button("Connect") {
                        guard !manualUrl.isEmpty else { return }
                        stateHolder.connectTo(url: manualUrl)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.231, green: 0.51, blue: 0.965))
                    .disabled(manualUrl.isEmpty)
                }

                Text("Then approve this device on the Mac: Devices \u{203a} Pair Device.")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)

                if stateHolder.connection.isReconnecting {
                    HStack(spacing: 6) {
                        ProgressView()
                            .controlSize(.small)
                            .tint(.orange)
                        Text("Reconnecting (attempt \(stateHolder.connection.reconnectAttempt))...")
                            .font(.system(size: 11))
                            .foregroundStyle(.orange)
                    }
                }

                if let error = stateHolder.connection.lastError {
                    Text("Connection error · \(error)")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(TerrariumHUD.ledRed)
                }

                if let target = stateHolder.retryBridgeURL, stateHolder.connection.status == .disconnected {
                    Button(ConnectionLexicon.retryConnection) { stateHolder.connectTo(url: target) }
                        .buttonStyle(.borderedProminent)
                        .tint(DesignTokens.UI.cyan)
                }

                #if os(iOS)
                // QR scan pairing — secondary path when mDNS can't find the
                // Mac (different Wi-Fi networks, Local Network permission
                // denied, etc.). Shows a camera view that decodes the URL
                // printed by `QRPairingWindow` on the Mac side.
                Button {
                    showQRScanner = true
                } label: {
                    Label("Scan QR to Pair", systemImage: "qrcode.viewfinder")
                        .font(.system(size: 13, weight: .medium))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.231, green: 0.51, blue: 0.965))
                .padding(.top, 4)

                if let scanError {
                    Text(scanError)
                        .font(.system(size: 11))
                        .foregroundStyle(.orange)
                }

                // mDNS auto-discovery is the primary pairing path on iOS —
                // promote it inline under Connection rather than burying it
                // in an Advanced section. Only shown while disconnected so
                // the card stays clean once paired.
                Divider()
                    .padding(.vertical, 4)
                discoveryContent
                #endif
            }
        }
        #if os(iOS)
        .fullScreenCover(isPresented: $showQRScanner) {
            QRScannerView(
                onScan: { payload in
                    showQRScanner = false
                    handleQRScan(payload)
                },
                onCancel: {
                    showQRScanner = false
                }
            )
        }
        #endif
    }

    #if os(iOS)
    /// Validate the QR payload and feed it to the connection state holder.
    /// Expected format: `ws://<host>:<port>?token=<token>` (produced by
    /// `QRPairingWindow` on the Mac). Reject anything else so a malformed
    /// or random QR never silently hijacks the connection.
    private func handleQRScan(_ payload: String) {
        let trimmed = payload.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              scheme == "ws" || scheme == "wss",
              url.host != nil
        else {
            scanError = "That QR doesn't look like an AgentDeck pairing link."
            return
        }
        scanError = nil
        stateHolder.connectTo(url: trimmed)
    }
    #endif

    // MARK: - Daemon Content (macOS)

    #if os(macOS)
    private var daemonContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Circle()
                    .fill(daemonService.isRunning
                          ? TerrariumHUD.ledGreen
                          : (daemonService.bindFailureReason != nil
                             ? TerrariumHUD.ledRed
                             : TerrariumHUD.ledRed.opacity(0.6)))
                    .frame(width: 8, height: 8)
                Text(daemonStatusText)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.white)
            }

            HStack(spacing: 8) {
                Text("Port")
                    .font(.system(size: 12))
                    .foregroundStyle(TerrariumHUD.subtext)
                TextField("9120", text: $portInput)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12, design: .monospaced))
                    .frame(width: 80)
                    .onSubmit(commitPortChange)
                Button("Apply & Restart") {
                    commitPortChange()
                }
                .buttonStyle(.borderedProminent)
                .disabled(!isPortInputDirty || !isPortInputValid)
            }

            Text("Default 9120. Range 1024–65535. Plugin/TUI discover via mDNS so any port works.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext)

            // Network posture (enterprise) — mirrors the two axes of the CLI
            // daemon's --loopback / --local. Applying restarts the daemon so
            // the bind, the Bonjour ad, and the module set change together.
            Divider().overlay(Color.white.opacity(0.1)).padding(.vertical, 2)

            Toggle(isOn: postureBinding(\.daemonLoopbackOnly)) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Loopback only")
                        .font(.system(size: 13))
                        .foregroundStyle(.white)
                    Text("For shared or corporate networks: binds 127.0.0.1 and stops Bonjour advertising and LAN device modules. Companion apps and WiFi boards can't connect; USB serial keeps working.")
                        .font(.system(size: 11))
                        .foregroundStyle(TerrariumHUD.subtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Color(red: 0.231, green: 0.51, blue: 0.965))

            Toggle(isOn: postureBinding(\.daemonNoDeviceModules)) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Disable device modules")
                        .font(.system(size: 13))
                        .foregroundStyle(.white)
                    Text("Stops driving hardware entirely (USB serial, Pixoo, BLE displays). Paired companion apps on the LAN still connect.")
                        .font(.system(size: 11))
                        .foregroundStyle(TerrariumHUD.subtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Color(red: 0.231, green: 0.51, blue: 0.965))

            if let reason = daemonService.bindFailureReason {
                Text(reason)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(TerrariumHUD.ledRed)
                    .fixedSize(horizontal: false, vertical: true)

                if !daemonService.blockingProcesses.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Blocking Processes")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.white)
                        ForEach(daemonService.blockingProcesses) { proc in
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(proc.isAlive ? (proc.isZombie ? .orange : .red) : .gray)
                                    .frame(width: 6, height: 6)
                                Text("PID \(proc.id)")
                                    .font(.system(size: 10, design: .monospaced))
                                Text(proc.name)
                                    .font(.system(size: 10))
                                if let project = proc.project {
                                    Text("(\(project))")
                                        .font(.system(size: 10))
                                        .foregroundStyle(TerrariumHUD.subtext)
                                }
                                Text(verbatim: ":\(portString(proc.port))")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(TerrariumHUD.subtext)
                                Spacer()
                                Text(proc.statusLabel)
                                    .font(.system(size: 9))
                                    .foregroundStyle(TerrariumHUD.subtext)
                            }
                        }
                    }
                    .padding(8)
                    .background(Color.white.opacity(0.05))
                    .cornerRadius(6)

                    HStack(spacing: 8) {
                        Button("Clean Up & Retry") {
                            let result = PortDiagnostics.cleanup()
                            if result.killed > 0 || result.pruned > 0 {
                                daemonService.start()
                            }
                        }
                        .buttonStyle(.borderedProminent)
                    }
                }
            } else if let error = daemonService.errorMessage {
                Text(error)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

        }
        .onAppear {
            if portInput.isEmpty {
                portInput = String(preferences.daemonPort)
            }
        }
    }

    private var daemonStatusText: String {
        if daemonService.isRunning {
            return "Local daemon on port \(portString(daemonService.port))"
        }
        if daemonService.isUsingExternalDaemon {
            return "External daemon on port \(portString(daemonService.port))"
        }
        if daemonService.bindFailureReason != nil {
            return "Daemon bind failed"
        }
        return "Daemon starting…"
    }

    private var parsedPortInput: Int? {
        Int(portInput.trimmingCharacters(in: .whitespaces))
    }

    private var isPortInputValid: Bool {
        guard let p = parsedPortInput else { return false }
        return p >= 1024 && p <= 65535
    }

    private var isPortInputDirty: Bool {
        parsedPortInput != preferences.daemonPort
    }

    private func commitPortChange() {
        guard isPortInputValid, let newPort = parsedPortInput else { return }
        guard newPort != preferences.daemonPort else { return }
        preferences.daemonPort = newPort
        Task { await daemonService.restart() }
    }

    /// Posture toggles restart the daemon on change (same apply path as the
    /// port field) so the new posture is what's actually running, not a
    /// preference waiting for the next launch.
    private func postureBinding(_ keyPath: ReferenceWritableKeyPath<AppPreferences, Bool>) -> Binding<Bool> {
        Binding(
            get: { preferences[keyPath: keyPath] },
            set: { newValue in
                guard preferences[keyPath: keyPath] != newValue else { return }
                preferences[keyPath: keyPath] = newValue
                Task { await daemonService.restart() }
            }
        )
    }
    #endif

    // MARK: - Discovery Content

    private var discoveryContent: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("mDNS Auto-Discovery")
                    .font(.system(size: 13))
                    .foregroundStyle(.white)
                Spacer()
                if stateHolder.discovery.isSearching {
                    ProgressView()
                        .controlSize(.small)
                }
            }

            if stateHolder.discovery.bridges.isEmpty {
                Text(ConnectionLexicon.searching)
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
            } else {
                ForEach(stateHolder.discovery.bridges) { bridge in
                    Button {
                        stateHolder.connectTo(bridge)
                    } label: {
                        HStack {
                            Text(bridge.project ?? bridge.name)
                                .foregroundStyle(.white)
                            Spacer()
                            Text(verbatim: "\(bridge.host):\(bridge.port)")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(TerrariumHUD.subtext)
                        }
                        .padding(.vertical, 6)
                        .padding(.horizontal, 10)
                        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 6))
                    }
                    .buttonStyle(.plain)
                }
            }

            // Local sessions removed — sandbox prevents reading ~/.agentdeck/sessions.json
            // mDNS discovery with daemon preference is used instead
        }
    }

    // MARK: - Display Content

    private var displayContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            #if os(iOS)
            Toggle(isOn: Binding(
                get: { stateHolder.displaySync.enabled },
                set: { stateHolder.displaySync.enabled = $0 }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Sync Display Sleep")
                        .font(.system(size: 13))
                        .foregroundStyle(.white)
                    Text("Dim screen when host Mac display sleeps")
                        .font(.system(size: 11))
                        .foregroundStyle(TerrariumHUD.subtext)
                }
            }
            .tint(Color(red: 0.231, green: 0.51, blue: 0.965))
            #else
            Toggle(isOn: $preferences.displaySleepDimEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Dim devices when display sleeps")
                        .font(.system(size: 13))
                        .foregroundStyle(.white)
                    Text("Pixoo, Stream Dock, and ESP32 boards dim when this Mac's screen turns off or locks")
                        .font(.system(size: 11))
                        .foregroundStyle(TerrariumHUD.subtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .tint(Color(red: 0.231, green: 0.51, blue: 0.965))

            if preferences.displaySleepDimEnabled {
                Picker("When asleep", selection: $preferences.displaySleepDimMode) {
                    Text("Turn off").tag("off")
                    Text("Minimum brightness").tag("min")
                }
                .pickerStyle(.segmented)
                .labelsHidden()

                if preferences.displaySleepDimMode == "min" {
                    HStack(spacing: 8) {
                        Text("Brightness")
                            .font(.system(size: 11))
                            .foregroundStyle(TerrariumHUD.subtext)
                        Slider(
                            value: $dimLevelDraft,
                            in: 1...100,
                            step: 1,
                            onEditingChanged: { editing in
                                if !editing {
                                    preferences.displaySleepDimLevel = Int(dimLevelDraft.rounded())
                                }
                            }
                        )
                        Text("\(Int(dimLevelDraft.rounded()))%")
                            .font(.system(size: 11).monospacedDigit())
                            .foregroundStyle(TerrariumHUD.subtext)
                            .frame(width: 34, alignment: .trailing)
                    }
                    .onAppear { dimLevelDraft = Double(preferences.displaySleepDimLevel) }
                }
            }
            #endif

            // Status indicator
            HStack(spacing: 6) {
                Circle()
                    .fill(stateHolder.state.hostDisplayOn
                          ? Color.green : Color.orange)
                    .frame(width: 6, height: 6)
                Text(stateHolder.state.hostDisplayOn ? "Host display on" : "Host display off")
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
            }
        }
    }

    // MARK: - About Content

    private var aboutContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Stop Chatting. Start Steering.")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.primary)

            Text("AgentDeck gives you real-time monitoring and evaluation for Claude Code, Codex, OpenCode, and OpenClaw sessions. See what your agents are doing across every device — Stream Deck+, E-ink readers, ESP32 boards, matrix displays, and more. Stop context-switching between chat windows. Start steering.")
                .font(.system(size: 12))
                .foregroundStyle(TerrariumHUD.subtext)
                .fixedSize(horizontal: false, vertical: true)

            Divider()

            VStack(spacing: 4) {
                infoRow("App", AppMetadata.current.name)
                infoRow("Version", AppMetadata.current.version)
                infoRow("Build", AppMetadata.current.build)
                infoRow("Bundle", AppMetadata.current.bundleIdentifier)
            }

            Divider()

            Link(destination: AppReviewPromptPolicy.reviewURL) {
                Label("Rate AgentDeck on the App Store", systemImage: "star.bubble")
                    .font(.system(size: 12, weight: .semibold))
            }
            .accessibilityHint("Opens the App Store review page")

            Divider()

            VStack(alignment: .leading, spacing: 6) {
                Text("Independent project. Not affiliated with Anthropic, OpenAI, Google, Elgato, DIVOOM, or other third parties referenced. All trademarks are property of their respective owners.")
                    .font(.system(size: 10))
                    .foregroundStyle(TerrariumHUD.subtext)
                    .fixedSize(horizontal: false, vertical: true)
                if let url = URL(string: "https://github.com/puritysb/AgentDeck/blob/master/ATTRIBUTION.md") {
                    Link("Third-party attributions & licenses →", destination: url)
                        .font(.system(size: 11, weight: .semibold))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var dashboardContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("Dashboard type", selection: Binding(
                get: { preferences.effectiveDashboardType },
                set: { preferences.dashboardType = $0 }
            )) {
                ForEach(AppPreferences.DashboardType.available) { type in
                    Text(type.title).tag(type)
                }
            }
            Text(preferences.effectiveDashboardType.detail)
                .font(.caption)
                .foregroundStyle(.secondary)
            Divider()
            Button("Set Up AgentDeck…") {
                #if os(iOS)
                dismiss()
                #endif
                preferences.hasSeenOnboarding = false
                #if os(macOS)
                openWindow(id: "dashboard")
                #endif
            }
            // App-launch + menu-bar prefs are macOS-only — iOS has no
            // separate dashboard window to auto-open and no menu bar.
            // `openDashboardOnLaunch` is read in AgentDeckApp.swift's macOS
            // scene; `menuBarIconStyle` is read by the macOS MenuBarExtra.
            #if os(macOS)
            Button("Choose Notifications…") {
                Task { await NotificationPermission.chooseFromUserAction() }
            }
            Toggle("Play a separate sound for permission requests", isOn: $preferences.playPermissionWaitSound)

            Toggle("Open dashboard on launch", isOn: $preferences.openDashboardOnLaunch)
            SessionIslandSettings(preferences: preferences)

            Picker("Menu bar icon", selection: $preferences.menuBarIconStyle) {
                ForEach(AppPreferences.MenuBarIconStyle.allCases) { style in
                    Text(style.title).tag(style)
                }
            }

            Toggle("Menu bar only", isOn: $preferences.menuBarOnlyMode)
            // The user is reading this inside a window, so the Dock icon will
            // still be there after they flip it. Say so — otherwise the toggle
            // reads as broken at the exact moment it is switched on.
            Text("Hides the Dock icon while no AgentDeck window is open. The icon comes back whenever you open one, so \u{2318}Tab keeps working. While it's hidden, Quit and Settings live in the menu bar icon, or in the notch's Control Tower when it stands in for the icon.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext)
                .fixedSize(horizontal: false, vertical: true)

            Divider()

            VStack(alignment: .leading, spacing: 6) {
                Text("Weather context").font(.system(size: 12, weight: .semibold))
                Text("Use Current Location shows Apple Weather on this Mac Dashboard. Paired offline-first readers use separately attributed MET Norway forecasts. AgentDeck stores a coarse location locally; it does not use IP location.")
                    .font(.system(size: 10)).foregroundStyle(TerrariumHUD.subtext)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Use Current Location") {
                    weatherLocationStatus = "Locating…"
                    weatherLocationPicker.request { result in
                        switch result {
                        case .success(let location):
                            saveWeatherLocation(location)
                            weatherLocationStatus = "Weather location saved"
                        case .failure:
                            weatherLocationStatus = "Location permission is required; change it in System Settings"
                        }
                    }
                }
                if !weatherLocationStatus.isEmpty {
                    Text(weatherLocationStatus).font(.system(size: 10)).foregroundStyle(TerrariumHUD.subtext)
                }
            }

            Divider()
            #endif

            if !stateHolder.state.subscriptions.isEmpty {
                Text("Subscriptions").font(.headline)
                ForEach(Array(stateHolder.state.subscriptions.enumerated()), id: \.offset) { _, sub in
                    HStack {
                        Text(sub.name)
                        Spacer()
                        Text(sub.until.flatMap(TopologyRail.parseUntilDate)?.formatted(date: .long, time: .omitted) ?? "Date unavailable")
                            .foregroundStyle(TerrariumHUD.subtext)
                    }
                }
                Text("Reported subscription dates may be cached or estimated. They are separate from usage reset times.")
                    .font(.caption).foregroundStyle(TerrariumHUD.subtext)
                Divider()
            }

            Text("Visible Panels")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(TerrariumHUD.subtext)

            Toggle("Session list", isOn: $preferences.showSessionList)
            Toggle("Usage, services & devices", isOn: Binding(
                get: { preferences.showTankStatus || preferences.showDeviceDiagnostic },
                set: { preferences.showTankStatus = $0; preferences.showDeviceDiagnostic = $0 }
            ))
            Toggle("Timeline strip", isOn: $preferences.showTimeline)
            Toggle("Settings button", isOn: $preferences.showSettingsButton)

            #if os(macOS)
            Toggle("Subscription dates", isOn: $preferences.showSubscriptionsSection)
            #endif
            Text("Choose visible services from the menu in the dashboard's Usage & Services panel.")
                .font(.caption).foregroundStyle(.secondary)

        }
    }

    #if os(macOS)
    private func saveWeatherLocation(_ location: CLLocation) {
        let url = AgentDeckPaths.settingsJson
        var root: [String: Any] = [:]
        if let data = try? Data(contentsOf: url),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { root = parsed }
        // Roughly 1 km. Precise coordinates add no useful forecast value and
        // Apple's privacy taxonomy treats three-decimal coordinates as precise.
        let lat = (location.coordinate.latitude * 100).rounded() / 100
        let lon = (location.coordinate.longitude * 100).rounded() / 100
        root["weather"] = ["lat": lat, "lon": lon, "place": "Current location",
                           "timeZone": TimeZone.current.identifier]
        guard JSONSerialization.isValidJSONObject(root),
              let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? out.write(to: url, options: .atomic)
        NotificationCenter.default.post(name: .weatherSettingsChanged, object: nil)
    }
    #endif

    // MARK: - APME section

    /// APME judge backend picker + inline status for each option.
    /// Writes the selection to both `UserDefaults` (fast local access)
    /// and `~/.agentdeck/settings.json` (shared with the Node bridge).
    ///
    /// Availability semantics:
    ///   - foundationModels: requires macOS 26 + Apple Intelligence on Apple
    ///     Silicon. Status line shows availability from SystemLanguageModel.
    ///   - mlx: requires user-run local MLX server. Status is "server
    ///     required — check /apme in the dashboard after starting it".
    ///   - api: requires ANTHROPIC_API_KEY in env or settings.json.
    ///     Paid, opt-in, highlighted so users don't pick it accidentally.
    private var apmeContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Judge Backend")
                .font(.system(size: 13, weight: .semibold))

            Text("Which model scores your agent turns. Saved changes apply to the next evaluation; evaluations already running keep their original settings.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)

            Picker("Backend", selection: $preferences.apmeJudgeBackend) {
                Text("Foundation Models (on-device, free)").tag("foundationModels")
                Text("OpenAI-compatible (Ollama / OpenRouter / LM Studio)").tag("openai")
                Text("MLX (local server, free)").tag("mlx")
                Text("Anthropic API (paid)").tag("api")
            }
#if os(macOS)
            .pickerStyle(.radioGroup)
#else
            .pickerStyle(.inline)
#endif
            .labelsHidden()

            // Endpoint / model / key fields for the OpenAI-compatible backend.
            if preferences.apmeJudgeBackend == "openai" {
                openAIJudgeFields
            }

            // Inline availability hint for the current selection.
            Group {
                switch preferences.apmeJudgeBackend {
                case "foundationModels":
#if os(macOS)
                    let ready = ApmeJudgeFoundationModels.isAvailable
                    Label(
                        ready ? "Apple Intelligence ready" : ApmeJudgeFoundationModels.unavailableReason,
                        systemImage: ready ? "checkmark.circle.fill" : "exclamationmark.triangle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(ready ? .green : .orange)
#else
                    Label(
                        "Apple Intelligence judge runs on the macOS daemon.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
#endif
                case "mlx":
                    Label(
                        "Requires a local MLX server at http://127.0.0.1:8800. Start it before scoring runs.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                case "openai":
                    Label(
                        "Works with Ollama (:11434), LM Studio (:1234), OpenRouter, vLLM — any OpenAI-compatible server. Point it at one you already run; nothing new to install.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                case "api":
#if os(macOS)
                    let configured = ApmeJudgeApi.isConfigured
                    Label(
                        configured
                            ? "Anthropic key configured. Calls cost Anthropic credits."
                            : "Save an Anthropic key or configure ANTHROPIC_API_KEY. Calls are paid.",
                        systemImage: configured ? "dollarsign.circle.fill" : "key.slash"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(configured ? .yellow : .orange)
                    apmeJudgeKeyFields
#else
                    Label(
                        "Anthropic API judge runs on the macOS daemon.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
#endif
                default:
                    EmptyView()
                }
            }
            .fixedSize(horizontal: false, vertical: true)

            Divider()

            Text("APME data is stored locally on this device. See the summary in the menu bar, then choose Full report for details.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.7))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - OpenAI-compatible judge fields (endpoint / model / key + detect)

#if os(macOS)
    @State private var detectedProviders: [DetectedJudgeProvider] = []
    @State private var detecting = false
#endif

    @State private var apmeNewProviderKey = ""

    private var apmeJudgeKeyFields: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                SecureField("New API key (required for cloud; optional for local)", text: $apmeNewProviderKey)
                    .textFieldStyle(.roundedBorder).font(.system(size: 11))
                Button("Save Key") {
                    preferences.apmeJudgeApiKey = apmeNewProviderKey.trimmingCharacters(in: .whitespacesAndNewlines)
                    if preferences.apmeJudgeCredentialNotice.isEmpty { apmeNewProviderKey = "" }
                }
                .disabled(apmeNewProviderKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if !preferences.apmeJudgeApiKey.isEmpty {
                    Button("Clear Saved Key") { preferences.apmeJudgeApiKey = ""; apmeNewProviderKey = "" }
                }
            }
            .onChange(of: preferences.apmeJudgeBackend) { _, _ in apmeNewProviderKey = "" }
            .onChange(of: preferences.apmeJudgeEndpoint) { _, _ in apmeNewProviderKey = "" }
            .onDisappear { apmeNewProviderKey = "" }
            if !preferences.apmeJudgeCredentialNotice.isEmpty {
                Text(preferences.apmeJudgeCredentialNotice)
                    .font(.system(size: 11)).foregroundStyle(TerrariumHUD.subtext)
            }
        }
    }

    private var openAIJudgeFields: some View {
        VStack(alignment: .leading, spacing: 8) {
            // One-tap presets fill the endpoint for the common providers.
            HStack(spacing: 6) {
                Text("Preset:").font(.system(size: 11)).foregroundStyle(TerrariumHUD.subtext)
                Button("Ollama") { preferences.apmeJudgeEndpoint = "http://127.0.0.1:11434/v1" }
                    .presetLinkButtonStyle().font(.system(size: 11))
                Button("LM Studio") { preferences.apmeJudgeEndpoint = "http://127.0.0.1:1234/v1" }
                    .presetLinkButtonStyle().font(.system(size: 11))
                Button("OpenRouter") { preferences.apmeJudgeEndpoint = "https://openrouter.ai/api/v1" }
                    .presetLinkButtonStyle().font(.system(size: 11))
            }

            TextField("Endpoint (e.g. http://127.0.0.1:11434/v1)", text: $preferences.apmeJudgeEndpoint)
                .textFieldStyle(.roundedBorder).font(.system(size: 11))
            TextField("Model (blank = auto-detect from the server)", text: $preferences.apmeJudgeModel)
                .textFieldStyle(.roundedBorder).font(.system(size: 11))
            apmeJudgeKeyFields
            Text("Cloud evaluations may send parts of your session and tool output to the configured provider. When you change providers, choose the model and save that provider’s key before evaluations resume.")
                .font(.system(size: 11)).foregroundStyle(TerrariumHUD.subtext)

#if os(macOS)
            HStack(spacing: 8) {
                Button {
                    Task { await detectLocalServers() }
                } label: {
                    Label(detecting ? "Detecting…" : "Detect local servers", systemImage: "magnifyingglass")
                        .font(.system(size: 11))
                }
                .disabled(detecting)
                Text("Scans Ollama / LM Studio / MLX on this Mac (loopback HTTP only).")
                    .font(.system(size: 10)).foregroundStyle(TerrariumHUD.subtext)
            }

            if !detectedProviders.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(detectedProviders, id: \.endpoint) { d in
                        Button {
                            preferences.apmeJudgeBackend = d.provider == "mlx" ? "mlx" : "openai"
                            preferences.apmeJudgeEndpoint = d.endpoint
                            preferences.apmeJudgeModel = d.models.first ?? ""
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                                Text("\(d.label) · \(d.models.count) model\(d.models.count == 1 ? "" : "s")")
                                    .font(.system(size: 11))
                                Text(d.endpoint).font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(TerrariumHUD.subtext)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(8)
                .background(Color.green.opacity(0.08))
                .clipShape(RoundedRectangle(cornerRadius: 6))
            }
#endif

            Text("An 8B-class instruct model is the realistic minimum for a trustworthy review; 30B-class is recommended for local servers.")
                .font(.system(size: 10)).foregroundStyle(TerrariumHUD.subtext.opacity(0.8))
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, 4)
    }

#if os(macOS)
    private func detectLocalServers() async {
        detecting = true
        defer { detecting = false }
        detectedProviders = await ApmeJudgeDetect.detect()
    }
#endif

    // MARK: - Timeline summary section

    /// Backend picker for the per-turn `chat_end` topic line.
    /// Mirrors the APME judge picker so the same review-safe pattern
    /// applies (no install nudge, all-cost-free defaults, FoundationModels-
    /// first chain). Selection writes to UserDefaults + settings.json
    /// `timeline.summary.provider`.
    private var timelineSummaryContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Summary backend")
                .font(.system(size: 13, weight: .semibold))

            Text("AgentDeck writes a one-line topic under each completed turn. Pick which model produces that line — all options below run locally and are free.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)

            Picker("Backend", selection: $preferences.timelineSummaryProvider) {
                Text("Auto (recommended)").tag("auto")
                Text("Apple Intelligence (on-device, free)").tag("appleIntelligence")
                Text("MLX (local server, free)").tag("mlx")
                Text("Heuristic only (no LLM)").tag("heuristic")
            }
#if os(macOS)
            .pickerStyle(.radioGroup)
#else
            .pickerStyle(.inline)
#endif
            .labelsHidden()

            Group {
                switch preferences.timelineSummaryProvider {
                case "auto":
                    Label(
                        "Tries Apple Intelligence first, then MLX, then a heuristic — whichever is available right now.",
                        systemImage: "sparkles"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                case "appleIntelligence":
#if os(macOS)
                    let ready = ApmeJudgeFoundationModels.isAvailable
                    Label(
                        ready ? "Apple Intelligence ready" : ApmeJudgeFoundationModels.unavailableReason,
                        systemImage: ready ? "checkmark.circle.fill" : "exclamationmark.triangle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(ready ? .green : .orange)
#else
                    Label(
                        "Apple Intelligence summarization runs on the macOS daemon.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
#endif
                case "mlx":
                    Label(
                        "Requires a local MLX server at http://127.0.0.1:8800. AgentDeck silently falls back to the heuristic when the server isn't running.",
                        systemImage: "info.circle"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                case "heuristic":
                    Label(
                        "No LLM call. Picks a short line from the start of the response. Fastest and lowest-fidelity option.",
                        systemImage: "scissors"
                    )
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                default:
                    EmptyView()
                }
            }
            .fixedSize(horizontal: false, vertical: true)

            Divider()

            Text("The summary becomes the topic suffix on each chat_end row in the Dashboard timeline strip (e.g. \"Completed · 3s · 코드 리팩토링 완료\"). Changes apply to the next completed turn — earlier rows keep whatever backend produced them.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.7))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - OpenClaw shared-token editor (Advanced disclosure)

    @ViewBuilder
    private var openClawGatewayTokenEditor: some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        VStack(alignment: .leading, spacing: 6) {
            SecureField(
                openClawGatewayTokenSaved
                    ? "Shared Gateway token saved — paste to replace"
                    : "Shared Gateway token (OPENCLAW_GATEWAY_TOKEN)",
                text: $openClawGatewayTokenInput
            )
            .textFieldStyle(.roundedBorder)
            HStack(spacing: 8) {
                Button("Save token") {
                    saveOpenClawGatewayToken()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(openClawGatewayTokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button("Clear") {
                    clearOpenClawGatewayToken()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!openClawGatewayTokenSaved && openClawGatewayTokenInput.isEmpty)

                if openClawGatewayTokenSaved {
                    Text("Saved in Keychain")
                        .font(.system(size: 10))
                        .foregroundStyle(.green)
                }
            }
            if let openClawGatewayTokenError {
                Text(openClawGatewayTokenError)
                    .font(.system(size: 10))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Paste your OpenClaw gateway token. Saved to Keychain; only the gateway adapter reconnects.")
                    .font(.system(size: 10))
                    .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        #else
        EmptyView()
        #endif
    }

    #if os(macOS) && AGENTDECK_APP_STORE
    private var openClawGatewayCertificateEditor: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(openClawGatewayCertificateSaved ? "Replace Gateway certificate" : "Import Gateway certificate") {
                let panel = NSOpenPanel()
                panel.allowsMultipleSelection = false
                panel.canChooseDirectories = false
                panel.message = "Select the public TLS certificate from your local OpenClaw Gateway."
                panel.begin { result in
                    guard result == .OK, let url = panel.url else { return }
                    do {
                        let input = try FileHandle(forReadingFrom: url)
                        defer { try? input.close() }
                        let data = try input.read(upToCount: OpenClawGatewayTrust.maximumCertificateBytes + 1) ?? Data()
                        guard let trust = OpenClawGatewayTrust(certificateData: data) else {
                            openClawGatewayCertificateMessage = "Choose a public certificate in PEM or DER format."
                            return
                        }
                        trust.save()
                        openClawGatewayCertificateSaved = true
                        openClawGatewayCertificateMessage = nil
                        Task { await daemonService.reconnectGatewayAdapter() }
                    } catch {
                        openClawGatewayCertificateMessage = "The selected certificate could not be read."
                    }
                }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            Text(openClawGatewayCertificateMessage ?? (openClawGatewayCertificateSaved
                ? "AgentDeck checks this certificate at localhost:18789. Import a replacement if the Gateway certificate changes."
                : "The built-in client requires TLS. Import your Gateway’s public certificate for localhost."))
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onAppear { openClawGatewayCertificateSaved = OpenClawGatewayTrust.saved() != nil }
    }
    #endif

    private func loadOpenClawGatewayTokenState() {
        #if os(macOS) && AGENTDECK_APP_STORE
        openClawGatewayTokenSaved = OpenClawGatewayTokenStore.loadToken() != nil
        openClawGatewayTokenError = nil
        #endif
    }

    private func saveOpenClawGatewayToken() {
        #if os(macOS) && AGENTDECK_APP_STORE
        do {
            try OpenClawGatewayTokenStore.saveToken(openClawGatewayTokenInput)
            openClawGatewayTokenInput = ""
            openClawGatewayTokenSaved = true
            openClawGatewayTokenError = nil
            Task { await daemonService.reconnectGatewayAdapter() }
        } catch {
            openClawGatewayTokenError = "Could not save token: \(error.localizedDescription)"
        }
        #endif
    }

    private func clearOpenClawGatewayToken() {
        #if os(macOS) && AGENTDECK_APP_STORE
        do {
            try OpenClawGatewayTokenStore.deleteToken()
            // Also revoke the imported-config bookmark so a stale rotated token
            // isn't silently re-read back in on the next reconnect.
            AppPreferences.shared.clearOpenClawConfigAccess()
            openClawGatewayTokenInput = ""
            openClawGatewayTokenSaved = false
            openClawGatewayTokenError = nil
            Task { await daemonService.reconnectGatewayAdapter() }
        } catch {
            openClawGatewayTokenError = "Could not clear token: \(error.localizedDescription)"
        }
        #endif
    }

    private func reconnectOpenClawGatewayAdapter() {
        #if os(macOS) && AGENTDECK_APP_STORE
        openClawIdentityResetSucceeded = true
        openClawIdentityResetMessage = "Reconnecting the gateway adapter — your other sessions are unaffected."
        Task { await daemonService.reconnectGatewayAdapter() }
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(6))
            openClawIdentityResetMessage = nil
            openClawIdentityResetSucceeded = false
        }
        #endif
    }

    private var shouldShowOpenClawTroubleshootInline: Bool {
        let status = stateHolder.state.gatewayAuthStatus ?? ""
        guard stateHolder.state.gatewayAvailable else { return false }
        if !stateHolder.state.gatewayConnected { return true }
        return [
            "approval_pending",
            "pairing_required",
            "gateway_token_missing",
            "token_mismatch",
            "device_auth_invalid",
            "auth_failed",
            "unsupported_protocol",
            "connect_timeout",
        ].contains(status)
    }

    private var openClawTroubleshootHint: String {
        switch stateHolder.state.gatewayAuthStatus {
        case "gateway_token_missing":
            return "Import the current Gateway token, then reconnect."
        case "token_mismatch":
            return "Re-import the current Gateway token."
        case "connect_timeout":
            return "Import the current token and reconnect. Reset identity only if pairing is still rejected."
        case "device_auth_invalid", "auth_failed":
            return "Open the Web UI to approve this Mac. Reset identity only if the approved entry is stale."
        case "approval_pending", "pairing_required":
            return "Open the Web UI to approve this Mac."
        case "unsupported_protocol":
            return "This Gateway build is not compatible with AgentDeck."
        default:
            return "Use these controls only when pairing or token refresh is stuck."
        }
    }

    // MARK: - OpenClaw repair controls

    /// Inline only while OpenClaw needs attention. The same controls remain
    /// available behind Advanced for maintenance, but the normal connected state
    /// should stay quiet: "Connected / Paired through Gateway" is enough.
    @ViewBuilder
    private var openClawTroubleshootRow: some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        VStack(alignment: .leading, spacing: 6) {
            Text("Troubleshoot")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(TerrariumHUD.subtext)
            if let message = stateHolder.state.gatewayAuthMessage,
               !daemonService.isUsingExternalDaemon,
               [OpenClawGatewayTrust.certificateRequired, OpenClawGatewayTrust.certificateUnverified].contains(message) {
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                openClawGatewayCertificateEditor
            } else {
                openClawRepairButtons(prominentImport: true)
                if let openClawIdentityResetMessage {
                    Text(openClawIdentityResetMessage)
                        .font(.system(size: 10))
                        .foregroundStyle(openClawIdentityResetSucceeded ? .green : .red)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(openClawTroubleshootHint)
                        .font(.system(size: 10))
                        .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder
    private func openClawRepairButtons(prominentImport: Bool) -> some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                openClawImportButton(prominent: prominentImport)

                Button {
                    reconnectOpenClawGatewayAdapter()
                } label: {
                    Label("Reconnect adapter", systemImage: "arrow.triangle.2.circlepath")
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .help(Text(verbatim: "Restart only AgentDeck's OpenClaw Gateway client."))
            }

            HStack(spacing: 8) {
                Button {
                    let scheme = daemonService.isUsingExternalDaemon ? "http" : "https"
                    if let url = URL(string: "\(scheme)://localhost:18789") {
                        NSWorkspace.shared.open(url)
                    }
                } label: {
                    Label("Open Web UI", systemImage: "safari")
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .help(Text(verbatim: "Open the local OpenClaw Gateway UI."))

                Button(role: .destructive) {
                    resetOpenClawDeviceIdentity()
                } label: {
                    Label("Reset identity", systemImage: "arrow.counterclockwise.circle")
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .help(Text(verbatim: "Clear this Mac's stored OpenClaw pairing key."))
            }
        }
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder
    private func openClawImportButton(prominent: Bool) -> some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        let label = Label("Import token", systemImage: "square.and.arrow.down")
        if prominent {
            Button {
                importOpenClawTokenFromConfig()
            } label: {
                label
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .help(Text(verbatim: "Save the Gateway token from a selected JSON file to Keychain."))
        } else {
            Button {
                importOpenClawTokenFromConfig()
            } label: {
                label
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .help(Text(verbatim: "Save the Gateway token from a selected JSON file to Keychain."))
        }
        #else
        EmptyView()
        #endif
    }

    /// Walks the JSON looking for the gateway token. OpenClaw's own
    /// `openclaw gateway run` writes it to `gateway.auth.token`; some hand-
    /// rolled exports put it at the top-level `auth.token`; a flat
    /// `gateway.token` is a defensive third try. Returns the first non-empty
    /// trimmed string found, or nil.
    ///
    /// `nonisolated` so XCTest (and any other off-main caller) can pass a
    /// non-Sendable `[String: Any]` literal without Swift 6 strict-concurrency
    /// flagging the call. The function is a pure dictionary walk — no UI
    /// state, no shared mutable state.
    nonisolated static func extractGatewayToken(from json: [String: Any]) -> String? {
        // Delegates to the SSOT parser so the Settings UI, the daemon adapter's
        // bookmark auto-refresh, and the XCTest suite all share one
        // implementation. This symbol is retained because
        // OpenClawTokenExtractTests references it directly.
        OpenClawGatewayTokenParser.extractToken(from: json)
    }

    /// Lets the user pick `openclaw.json` via NSOpenPanel and pulls the gateway
    /// token out of it, then maps the result onto this view's inline status
    /// rows. The picker + parse + Keychain-write + bookmark + adapter-reconnect
    /// orchestration (and its App Store review rationale) lives in the shared
    /// `OpenClawTokenImporter` so the dashboard SetupNeededCard can offer the
    /// exact same one-click import without duplicating it.
    private func importOpenClawTokenFromConfig() {
        #if os(macOS) && AGENTDECK_APP_STORE
        switch OpenClawTokenImporter.importFromConfigFile(daemonService: daemonService) {
        case .cancelled:
            return
        case .failed(let message):
            openClawGatewayTokenError = message
        case .imported:
            openClawGatewayTokenInput = ""
            openClawGatewayTokenSaved = true
            openClawGatewayTokenError = nil
            openClawIdentityResetSucceeded = true
            openClawIdentityResetMessage = "Token imported. Reconnecting the gateway adapter — your other sessions are unaffected."
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))
                openClawIdentityResetMessage = nil
                openClawIdentityResetSucceeded = false
            }
        }
        #endif
    }

    private func resetOpenClawDeviceIdentity() {
        #if os(macOS) && AGENTDECK_APP_STORE
        do {
            try OpenClawDeviceIdentityStore.deleteIdentity()
            openClawIdentityResetSucceeded = true
            openClawIdentityResetMessage = "Pairing identity cleared. Reconnecting OpenClaw — a fresh device key will be generated. Claude Code / Codex sessions are unaffected."
            Task { await daemonService.reconnectGatewayAdapter() }
            // Clear the inline message after a few seconds so the row returns
            // to its general guidance text.
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(6))
                openClawIdentityResetMessage = nil
                openClawIdentityResetSucceeded = false
            }
        } catch {
            openClawIdentityResetSucceeded = false
            openClawIdentityResetMessage = "Could not reset pairing identity: \(error.localizedDescription)"
        }
        #endif
    }

    // MARK: - Anthropic Admin API key editor (Optional API keys group slot)

    @ViewBuilder
    private var anthropicAdminApiEditor: some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        VStack(alignment: .leading, spacing: 6) {
            SecureField(
                anthropicAdminApiKeySaved
                    ? "Admin API key saved — paste to replace"
                    : "sk-ant-admin01-… (Console Admin API key)",
                text: $anthropicAdminApiKeyInput
            )
            .textFieldStyle(.roundedBorder)
            HStack(spacing: 8) {
                Button("Save key") {
                    saveAnthropicAdminApiKey()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(anthropicAdminApiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button("Clear") {
                    clearAnthropicAdminApiKey()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!anthropicAdminApiKeySaved && anthropicAdminApiKeyInput.isEmpty)

                if anthropicAdminApiKeySaved {
                    Text("Saved in Keychain")
                        .font(.system(size: 10))
                        .foregroundStyle(.green)
                }
            }
            if let anthropicAdminApiKeyError {
                Text(anthropicAdminApiKeyError)
                    .font(.system(size: 10))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        #else
        EmptyView()
        #endif
    }

    private func loadAnthropicAdminApiKeyState() {
        #if os(macOS) && AGENTDECK_APP_STORE
        anthropicAdminApiKeySaved = AnthropicAdminApiKeyStore.loadKey() != nil
        anthropicAdminApiKeyError = nil
        #endif
    }

    private func saveAnthropicAdminApiKey() {
        #if os(macOS) && AGENTDECK_APP_STORE
        do {
            try AnthropicAdminApiKeyStore.saveKey(anthropicAdminApiKeyInput)
            anthropicAdminApiKeyInput = ""
            anthropicAdminApiKeySaved = true
            anthropicAdminApiKeyError = nil
            Task { await daemonService.restart() }
        } catch {
            anthropicAdminApiKeyError = "Could not save key: \(error.localizedDescription)"
        }
        #endif
    }

    private func clearAnthropicAdminApiKey() {
        #if os(macOS) && AGENTDECK_APP_STORE
        do {
            try AnthropicAdminApiKeyStore.deleteKey()
            anthropicAdminApiKeyInput = ""
            anthropicAdminApiKeySaved = false
            anthropicAdminApiKeyError = nil
            Task { await daemonService.restart() }
        } catch {
            anthropicAdminApiKeyError = "Could not clear key: \(error.localizedDescription)"
        }
        #endif
    }

    // MARK: - z.ai GLM Coding Plan key editor (#348)

    @ViewBuilder
    private var zaiApiKeyEditor: some View {
        #if os(macOS) && AGENTDECK_APP_STORE
        VStack(alignment: .leading, spacing: 6) {
            SecureField(
                zaiApiKeySaved
                    ? "Coding-plan key saved — paste to replace"
                    : "z.ai coding-plan API key",
                text: $zaiApiKeyInput
            )
            .textFieldStyle(.roundedBorder)
            HStack(spacing: 8) {
                Button("Save key") {
                    saveZaiApiKey()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(zaiApiKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                Button("Clear") {
                    clearZaiApiKey()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(!zaiApiKeySaved && zaiApiKeyInput.isEmpty)

                if zaiApiKeySaving || zaiConfigurationLoading {
                    ProgressView().controlSize(.small)
                }
                if zaiApiKeySaved {
                    Text(daemonService.isUsingExternalDaemon ? "Saved on this Mac" : "Saved in Keychain")
                        .font(.system(size: 10))
                        .foregroundStyle(DesignTokens.Status.idle)
                }
            }
            Text("Shows plan credit usage and MCP tool-call usage from your z.ai account, shared across your coding tools.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                .fixedSize(horizontal: false, vertical: true)
            if let zaiApiKeyError {
                Text(zaiApiKeyError)
                    .font(.system(size: 10))
                    .foregroundStyle(DesignTokens.Status.error)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(zaiApiKeySaving || (daemonService.isUsingExternalDaemon && !zaiExternalEditable))
        .onChange(of: stateHolder.state.zaiRateLimits?.capturedAt) { _, stamp in
            if stamp != nil && stateHolder.state.zaiRateLimits?.authFailed != true { zaiApiKeyError = nil }
        }
        #else
        EmptyView()
        #endif
    }

    @MainActor private func refreshZaiConfiguration() async {
        #if os(macOS) && AGENTDECK_APP_STORE
        guard daemonService.isUsingExternalDaemon else {
            zaiApiKeySaved = await Task.detached { ZaiUsageApiKeyStore.loadKey() != nil }.value
            zaiApiKeyError = nil
            return
        }
        guard let raw = stateHolder.connection.url else { return }
        zaiExternalEditable = false
        zaiConfigurationLoading = true
        defer { zaiConfigurationLoading = false }
        do {
            let result = try await ZaiConfigurationClient.request(connectionURL: raw)
            guard stateHolder.connection.url == raw else { return }
            zaiApiKeySaved = result.configured; zaiExternalEditable = result.editable
            zaiApiKeyError = result.authFailed ? "Authentication failed. Replace your coding-plan API key."
                : result.editable ? nil : "This key is managed by the daemon environment."
        } catch {
            guard stateHolder.connection.url == raw else { return }
            zaiApiKeyError = error.localizedDescription
        }
        #endif
    }

    private func saveZaiApiKey() {
        #if os(macOS) && AGENTDECK_APP_STORE
        let key = zaiApiKeyInput
        zaiApiKeySaving = true
        zaiApiKeyError = nil
        Task {
            defer { zaiApiKeySaving = false }
            do {
                if daemonService.isUsingExternalDaemon {
                    guard let raw = stateHolder.connection.url else { return }
                    let result = try await ZaiConfigurationClient.request(connectionURL: raw, method: "POST", key: key)
                    guard stateHolder.connection.url == raw else { return }
                    zaiApiKeyInput = ""; zaiApiKeySaved = result.configured
                    zaiApiKeyError = result.authFailed ? "Authentication failed. Check or replace your coding-plan API key."
                        : result.verified == true ? nil : "Key saved. Usage could not be verified; AgentDeck will retry automatically."
                    return
                }
                try await Task.detached(priority: .userInitiated) {
                    try ZaiUsageApiKeyStore.saveKey(key)
                }.value
                zaiApiKeyInput = ""
                zaiApiKeySaved = true
                if !(await daemonService.refreshZaiUsage()) {
                    zaiApiKeyError = "Key saved. Usage could not be verified. Check your coding-plan key and connection; AgentDeck will retry automatically."
                }
            } catch {
                zaiApiKeyError = "Could not save key: \(error.localizedDescription)"
            }
        }
        #endif
    }

    private func clearZaiApiKey() {
        #if os(macOS) && AGENTDECK_APP_STORE
        zaiApiKeySaving = true
        zaiApiKeyError = nil
        Task {
            defer { zaiApiKeySaving = false }
            do {
                if daemonService.isUsingExternalDaemon {
                    guard let raw = stateHolder.connection.url else { return }
                    let result = try await ZaiConfigurationClient.request(connectionURL: raw, method: "DELETE")
                    guard stateHolder.connection.url == raw else { return }
                    zaiApiKeyInput = ""; zaiApiKeySaved = result.configured
                    zaiApiKeyError = result.configured ? "A key is still provided by another configuration." : nil
                    return
                }
                try await Task.detached(priority: .userInitiated) {
                    try ZaiUsageApiKeyStore.deleteKey()
                }.value
                zaiApiKeyInput = ""
                zaiApiKeySaved = false
                _ = await daemonService.refreshZaiUsage()
            } catch {
                zaiApiKeyError = "Could not clear key: \(error.localizedDescription)"
            }
        }
        #endif
    }

    #if os(macOS)
    @State private var showESP32Sheet: Bool = false
    @State private var showPixooSheet: Bool = false
    @State private var showIDotMatrixSheet: Bool = false
    @State private var showTimeboxSheet: Bool = false
    #endif

    /// Hardware integrations that ship with in-app setup UI. D200H is plug
    /// and play (no setup sheet needed), ESP32 needs Wi-Fi credentials, and
    /// Pixoo needs an IP. We colocate the entry points so users don't have
    /// to hunt through the app for "how do I add my device?".
    #if os(macOS)
    private var hardwareContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            hardwareRow(
                icon: "antenna.radiowaves.left.and.right",
                title: "ESP32 boards",
                subtitle: "Save Wi-Fi credentials and send them to boards on USB. Works with 86Box, IPS 3.5\" and round AMOLED displays.",
                buttonLabel: "Set up…",
                action: { showESP32Sheet = true }
            )
            Divider()
            hardwareRow(
                icon: "square.grid.3x3.fill",
                title: "Pixoo matrix displays",
                subtitle: "Add Divoom Pixoo devices by IP. AgentDeck picks up changes automatically.",
                buttonLabel: "Manage…",
                action: { showPixooSheet = true }
            )
            Divider()
            hardwareRow(
                icon: "dot.radiowaves.left.and.right",
                title: "iDotMatrix LED display",
                subtitle: "Pair a 32×32 iDotMatrix over Bluetooth. AgentDeck renders session state on it.",
                buttonLabel: "Pair…",
                action: { showIDotMatrixSheet = true }
            )
            Divider()
            hardwareRow(
                icon: "dot.radiowaves.left.and.right",
                title: "Divoom Timebox Mini",
                subtitle: "Pair an 11×11 Timebox Mini over Bluetooth. AgentDeck renders session state on it.",
                buttonLabel: "Pair…",
                action: { showTimeboxSheet = true }
            )
            Divider()
            Text("Ulanzi D200H Deck Dock appears when the AgentDeck action in Ulanzi Studio connects.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.85))
                .fixedSize(horizontal: false, vertical: true)
        }
        .sheet(isPresented: $showESP32Sheet) {
            ESP32ProvisionSheet(daemonPort: Int(daemonService.port))
        }
        .sheet(isPresented: $showPixooSheet) {
            PixooSheet(connectionURL: { stateHolder.connection.url })
        }
        .sheet(isPresented: $showIDotMatrixSheet) {
            IDotMatrixSheet()
        }
        .sheet(isPresented: $showTimeboxSheet) {
            TimeboxSheet()
        }
    }

    private func hardwareRow(
        icon: String,
        title: String,
        subtitle: String,
        buttonLabel: String,
        action: @escaping () -> Void
    ) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.system(size: 13))
                .foregroundStyle(TerrariumHUD.subtext)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: 13, weight: .semibold))
                Text(subtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext.opacity(0.85))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Button(buttonLabel, action: action)
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
    }
    #endif

    /// Two-group integrations panel. Per-row inline editors live in the
    /// builder slots below so this code path doesn't grow new state-driven
    /// branches every time we add an integration.
    private var servicesContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            #if os(macOS)
            RecoveryFolderView(connectionURL: { stateHolder.connection.url }, restartLocal: {
                Task { await daemonService.restart() }
            })
            if !daemonService.isUsingExternalDaemon { GitHubCISettings(); CalendarSettings(); DaemonRelaySettings() }
            #endif
            IntegrationsView(
                anthropicKeySaved: anthropicAdminApiKeySaved,
                zaiKeySaved: zaiApiKeySaved,
                accountSlot: { descriptor in
                    accountIntegrationSlot(descriptor)
                },
                apiKeySlot: { descriptor in
                    apiKeyIntegrationSlot(descriptor)
                }
            )
            // Keychain reads (`OpenClawGatewayTokenStore.loadToken`,
            // `AnthropicAdminApiKeyStore.loadKey`) block on `mach_msg2_trap`
            // when the system has to prompt for ACL approval — and SwiftUI
            // evaluates `onAppear` synchronously on the main actor, so the
            // whole UI (and the daemon's `startServices` step that runs
            // after the first scene flush) hangs until the user dismisses
            // the prompt. Move the reads off the main thread; await the
            // result and assign back on the main actor. The prompt still
            // appears, but it doesn't gate the rest of launch.
            .task {
                #if os(macOS) && AGENTDECK_APP_STORE
                async let openClawSaved = Task.detached(priority: .userInitiated) {
                    OpenClawGatewayTokenStore.loadToken() != nil
                }.value
                async let anthropicSaved = Task.detached(priority: .userInitiated) {
                    AnthropicAdminApiKeyStore.loadKey() != nil
                }.value
                async let zaiSaved = Task.detached(priority: .userInitiated) {
                    ZaiUsageApiKeyStore.loadKey() != nil
                }.value
                let (oc, an, za) = await (openClawSaved, anthropicSaved, zaiSaved)
                openClawGatewayTokenSaved = oc
                openClawGatewayTokenError = nil
                anthropicAdminApiKeySaved = an
                anthropicAdminApiKeyError = nil
                zaiApiKeySaved = za
                zaiApiKeyError = nil
                await refreshZaiConfiguration()
                #endif
            }
        }
    }

    /// Per-row footer for account-linked integrations: OpenClaw advanced
    /// token disclosure (App Store only), Antigravity database picker.
    @ViewBuilder
    private func accountIntegrationSlot(_ descriptor: IntegrationDescriptor) -> some View {
        switch descriptor.id {
        case "openclaw":
            #if os(macOS) && AGENTDECK_APP_STORE
            VStack(alignment: .leading, spacing: 8) {
                if shouldShowOpenClawTroubleshootInline {
                    openClawTroubleshootRow
                }
                DisclosureGroup("Advanced") {
                    VStack(alignment: .leading, spacing: 8) {
                        if !shouldShowOpenClawTroubleshootInline {
                            Text("Token refresh and repair tools.")
                                .font(.system(size: 10))
                                .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                                .fixedSize(horizontal: false, vertical: true)
                            openClawRepairButtons(prominentImport: false)
                            Divider().opacity(0.4)
                        }
                        openClawGatewayCertificateEditor
                        openClawGatewayTokenEditor
                    }
                    .padding(.top, 6)
                }
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)
            }
            #else
            EmptyView()
            #endif
        case "antigravity":
            #if os(macOS)
            AntigravitySessionSettingsView()
            Divider()
            #endif
            antigravityDatabaseSlot
        case "codex":
            codexUsageDirectorySlot
        case "opencode":
            openCodeMonitoringSlot
        case "kiro":
            kiroDirectorySlot
        case "hermes":
            #if os(macOS)
            HermesReceiverSettingsView()
            #else
            EmptyView()
            #endif
        default:
            EmptyView()
        }
    }

    /// Opt-in OpenCode monitoring (default OFF — zero probes while off).
    /// Read-only SSE client to a server the user runs themselves; copy is
    /// configuration-factual only (App Review 4.2.3 — no install nudge).
    @ViewBuilder
    private var openCodeMonitoringSlot: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            OpenCodeObserverSetupView()
            Toggle("Monitor OpenCode server", isOn: $preferences.openCodeMonitoringEnabled)
                .toggleStyle(.switch)
                .controlSize(.small)
                .font(.system(size: 11))
            if preferences.openCodeMonitoringEnabled {
                HStack(spacing: 6) {
                    Text("Server URL")
                        .font(.system(size: 10))
                        .foregroundStyle(TerrariumHUD.subtext)
                    TextField("http://127.0.0.1:4096", text: $preferences.openCodeServerURL)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 10, design: .monospaced))
                        .frame(maxWidth: 220)
                }
                Text("Also detects servers started with an explicit `opencode --port N`. A default TUI on a random port is not discoverable.")
                    .font(.system(size: 10))
                    .foregroundStyle(TerrariumHUD.subtext.opacity(0.75))
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder
    private func apiKeyIntegrationSlot(_ descriptor: IntegrationDescriptor) -> some View {
        switch descriptor.id {
        case "anthropic-admin":
            #if os(macOS) && AGENTDECK_APP_STORE
            anthropicAdminApiEditor
            #else
            Text("Configure on macOS to add an Admin API key.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.7))
            #endif
        case "zai":
            #if os(macOS) && AGENTDECK_APP_STORE
            zaiApiKeyEditor
                .task(id: "\(stateHolder.connection.url ?? "")|\(daemonService.isUsingExternalDaemon)") { await refreshZaiConfiguration() }
            #else
            Text("Configure on macOS to add a z.ai coding-plan key.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.7))
            #endif
        default:
            EmptyView()
        }
    }

    @ViewBuilder
    private var antigravityDatabaseSlot: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            if let path = preferences.antigravitySelectedPath, preferences.antigravityAccessEnabled {
                Text(path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
            HStack(spacing: 8) {
                Button(preferences.antigravityAccessEnabled ? "Re-pick database" : "Choose state.vscdb") {
                    _ = preferences.chooseAntigravityDatabase()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                if preferences.antigravityAccessEnabled {
                    Button("Remove access") {
                        showRemoveAntigravityConfirm = true
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .confirmationDialog(
                        "Remove Antigravity access?",
                        isPresented: $showRemoveAntigravityConfirm,
                        titleVisibility: .visible
                    ) {
                        Button("Remove", role: .destructive) {
                            preferences.clearAntigravityAccess()
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("This will revoke file access to the Antigravity database. You can re-enable it later.")
                    }
                }
            }
        }
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder
    private var kiroDirectorySlot: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            Text("See Kiro sessions and their activity, read from your local ~/.kiro folder. Kiro CLI reports nothing to AgentDeck on its own, so this folder is the only source.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.85))
                .fixedSize(horizontal: false, vertical: true)
            if let path = preferences.kiroSelectedPath, preferences.kiroAccessEnabled {
                Text(path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
            HStack(spacing: 8) {
                Button(preferences.kiroAccessEnabled ? "Re-pick folder" : "Choose .kiro folder") {
                    _ = preferences.chooseKiroDirectory()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                if preferences.kiroAccessEnabled {
                    Button("Remove access") {
                        showRemoveKiroConfirm = true
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .confirmationDialog(
                        "Remove Kiro folder access?",
                        isPresented: $showRemoveKiroConfirm,
                        titleVisibility: .visible
                    ) {
                        Button("Remove", role: .destructive) {
                            preferences.clearKiroAccess()
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("This will revoke file access to your ~/.kiro folder. Kiro sessions will stop appearing. You can re-enable it later.")
                    }
                }
            }
        }
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder
    private var codexUsageDirectorySlot: some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 6) {
            Text("Show Codex plan + 5h/7d usage limits, read from your local ~/.codex folder. Codex writes these itself — no OpenAI sign-in.")
                .font(.system(size: 10))
                .foregroundStyle(TerrariumHUD.subtext.opacity(0.85))
                .fixedSize(horizontal: false, vertical: true)
            if let path = preferences.codexUsageSelectedPath, preferences.codexUsageAccessEnabled {
                Text(path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
            HStack(spacing: 8) {
                Button(preferences.codexUsageAccessEnabled ? "Re-pick folder" : "Choose .codex folder") {
                    _ = preferences.chooseCodexDirectory()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                if preferences.codexUsageAccessEnabled {
                    Button("Remove access") {
                        showRemoveCodexUsageConfirm = true
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .confirmationDialog(
                        "Remove Codex usage access?",
                        isPresented: $showRemoveCodexUsageConfirm,
                        titleVisibility: .visible
                    ) {
                        Button("Remove", role: .destructive) {
                            preferences.clearCodexUsageAccess()
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("This will revoke file access to your ~/.codex folder. You can re-enable it later.")
                    }
                }
            }
        }
        #else
        EmptyView()
        #endif
    }

    // MARK: - Claude Code Hooks (macOS)

    #if os(macOS)
    /// Explicit opt-in surface for `~/.claude/settings.json` hook
    /// registration. Replaces the old auto-install behaviour — App Store
    /// review 2.5.2 requires user consent before we touch files outside
    /// the sandbox.
    private var claudeHooksContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Circle()
                    .fill(preferences.hooksInstalled
                          ? TerrariumHUD.ledGreen
                          : TerrariumHUD.ledRed.opacity(0.6))
                    .frame(width: 8, height: 8)
                Text(hookStatusText)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.white)
            }

            Text("AgentDeck can register hooks in ~/.claude/settings.json so Claude Code sessions report state to the dashboard. You'll be asked to grant access to that file before any write happens.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)
                .fixedSize(horizontal: false, vertical: true)

            if let path = UserDefaults.standard.string(forKey: "prefs.claudeSettingsPath") {
                Text(path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            HStack(spacing: 8) {
                Button("Enable Claude Code Hooks…") {
                    _ = HookInstaller.promptAndInstall()
                }
                .buttonStyle(.borderedProminent)
                .disabled(preferences.hookInstallConsent == .accepted && preferences.hooksInstalled)

                Button("Remove") {
                    HookInstaller.uninstallAndRevoke()
                }
                .buttonStyle(.bordered)
                .disabled(!preferences.hooksInstalled)
            }

            // Status-line receipts are diagnostic-only in Swift.
            // Same three-way policy as the CLI installers; a
            // change re-applies the hooks file under the existing consent.
            if preferences.hooksInstalled {
                Text("Claude status-line integration")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.white)
                    .padding(.top, 4)
                Picker("Status-line relay", selection: $preferences.statuslineRelayPolicy) {
                    Text("Wrap mine").tag(AppPreferences.StatuslineRelayPolicy.auto)
                    Text("Always").tag(AppPreferences.StatuslineRelayPolicy.on)
                    Text("Off").tag(AppPreferences.StatuslineRelayPolicy.off)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .frame(maxWidth: 260)
                .onChange(of: preferences.statuslineRelayPolicy) { _, _ in
                    HookInstaller.installIfNeeded()
                }
                Text("Shares Claude Code status-line updates for integration diagnostics. Wrap mine: only around a status line you already have. Always: installs one even without yours, which makes Claude Code hide its footer hints. Off: removes it and restores yours.")
                    .font(.system(size: 11))
                    .foregroundStyle(TerrariumHUD.subtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var hookStatusText: String {
        if preferences.hooksInstalled {
            return "Hooks installed"
        }
        switch preferences.hookInstallConsent {
        case .unknown: return "Not configured"
        case .declined: return "Declined — click Enable to revisit"
        case .accepted: return "Consent granted, not yet written"
        }
    }

    /// Codex equivalent of `claudeHooksContent`. Drives the
    /// `~/.codex/config.toml` notify + OTel block via NSAlert + NSOpenPanel.
    /// Only writes inside AgentDeck's fenced TOML block — user keys
    /// (model, profiles, MCP servers) are left untouched.
    private var codexObservationContent: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Circle()
                    .fill(preferences.codexConfigInstalled
                          ? TerrariumHUD.ledGreen
                          : TerrariumHUD.ledRed.opacity(0.6))
                    .frame(width: 8, height: 8)
                Text(codexObservationStatusText)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.white)
            }

            Text("AgentDeck can register a notify hook and OTel exporter in ~/.codex/config.toml so Codex turns and tool calls report state to the dashboard. Skip this if you don't use Codex — your model, profiles, and MCP server keys are preserved.")
                .font(.system(size: 11))
                .foregroundStyle(TerrariumHUD.subtext)
                .fixedSize(horizontal: false, vertical: true)

            if let path = UserDefaults.standard.string(forKey: "prefs.codexConfigPath") {
                Text(path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            if let error = preferences.codexConfigError {
                Text(error)
                    .font(.system(size: 11))
                    .foregroundStyle(DesignTokens.Status.error)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }

            HStack(spacing: 8) {
                Button(preferences.codexConfigConsent == .accepted ? "Retry setup" : "Enable Codex Observation…") {
                    _ = CodexConfigInstaller.promptAndInstall()
                }
                .buttonStyle(.borderedProminent)
                .disabled(preferences.codexConfigConsent == .accepted && preferences.codexConfigInstalled)

                if preferences.codexConfigConsent == .accepted {
                    Button("Choose config.toml…") {
                        _ = CodexConfigInstaller.promptAndInstall(chooseFile: true)
                    }
                    .buttonStyle(.bordered)
                }

                Button("Remove") {
                    CodexConfigInstaller.uninstallAndRevoke()
                }
                .buttonStyle(.bordered)
                .disabled(!preferences.codexConfigInstalled)
            }

            // Codex device approvals — the opt-in hold handler. A change
            // rewrites the managed block under the existing consent; the
            // config file stays the only record of the choice.
            if preferences.codexConfigInstalled {
                Toggle(isOn: Binding(
                    get: { preferences.codexApprovalsInstalled },
                    set: { CodexConfigInstaller.setApprovals($0) }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Answer Codex approvals from devices")
                            .font(.system(size: 13))
                            .foregroundStyle(.white)
                        Text("When Codex asks to run a command, it first waits up to \(Int(ObservedSteering.holdTimeoutSeconds)) seconds for Allow or Deny from a connected device, then shows its own prompt as usual. Codex asks you to review the new hook the next time it starts.")
                            .font(.system(size: 11))
                            .foregroundStyle(TerrariumHUD.subtext)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .tint(Color(red: 0.231, green: 0.51, blue: 0.965))
                .padding(.top, 4)
            }
        }
    }

    private var codexObservationStatusText: String {
        if preferences.codexConfigInstalled {
            return "Observation installed"
        }
        switch preferences.codexConfigConsent {
        case .unknown: return "Not configured"
        case .declined: return "Declined — click Enable to revisit"
        case .accepted: return preferences.codexConfigError == nil ? "Setup incomplete — retry to finish" : "Setup needs attention"
        }
    }
    #endif

    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 12))
                .foregroundStyle(TerrariumHUD.subtext)
            Spacer()
            Text(value)
                .font(.system(size: 12, design: .monospaced))
                .foregroundStyle(.white)
        }
    }
}

private extension View {
    /// SwiftUI's `.link` button style is macOS-only; referencing it in a
    /// cross-platform view breaks the iOS target build. Fall back to
    /// `.borderless` on iOS, which renders as accent-tinted tappable text —
    /// the closest match to a macOS link button.
    @ViewBuilder
    func presetLinkButtonStyle() -> some View {
        #if os(macOS)
        buttonStyle(.link)
        #else
        buttonStyle(.borderless)
        #endif
    }
}
