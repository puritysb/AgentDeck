// MonitorScreen.swift — Single screen: terrarium + HUD + timeline + settings gear

import ImageIO
import SwiftUI

/// Shared Monitor overlay layout metrics. The timeline strip is sized to
/// cover the terrarium sand bed, so this derives from the terrarium SSOT
/// (TerrariumLayout.sandHeightFraction; Android mirror: TerrariumConfig.kt
/// SAND_HEIGHT_FRACTION).
enum MonitorLayout {
    static let sandFraction = CGFloat(TerrariumLayout.sandHeightFraction)
}

/// Dashboard inspection chooses the visible question without changing the
/// daemon's control focus or borrowing another session's live prompt options.
enum MonitorAttentionSelection {
    static func featuredSession(
        in awaitingSessions: [SessionInfo],
        inspectedSessionID: String?,
        controlFocusedSessionID: String?
    ) -> SessionInfo? {
        if let inspectedSessionID {
            for session in awaitingSessions where session.id == inspectedSessionID {
                return session
            }
            // A Codex group's representative can change while the Dashboard
            // keeps inspecting one of its explicitly declared members.
            for session in awaitingSessions where (session.foldedSessionIds ?? []).contains(inspectedSessionID) {
                return session
            }
        }
        if let controlFocusedSessionID {
            // Control focus never follows a display alias: aggregate prompt
            // options and cursor state belong to this exact session only.
            for session in awaitingSessions where session.id == controlFocusedSessionID {
                return session
            }
        }
        return awaitingSessions.first
    }
}

struct MonitorScreen: View {
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @EnvironmentObject private var preferences: AppPreferences
    #if os(macOS)
    @EnvironmentObject private var daemonService: DaemonService
    @Environment(\.openWindow) private var openWindow
    @StateObject private var communications = CommunicationFeed()
    @State private var showsUsage = false
    @State private var showsSessions = false
    @State private var showsWork = false
    @ObservedObject private var attentionAccess = AttentionSessionAccess.shared
    @State private var sessionOpenError: String?
    @State private var aquariumRenderingEnabled = true
    @State private var dashboardWeather: DashboardWeatherSnapshot?
    #endif

    @StateObject private var inspection = DashboardInspection()
    @State private var terrariumState = TerrariumState()
    @State private var pixelSky: AquariumSky?
    @State private var skyReading = AquariumReading()
    #if os(macOS) && AGENTDECK_DOT_PREVIEW
    #endif
    #if os(iOS)
    @State private var showSettingsSheet = false
    #endif
    /// "Aquarium viewing" mode — when on, SessionListPanel + TopologyRail
    /// fade out so the user can watch the terrarium uninterrupted. Toggled
    /// by tapping empty water. Shared by macOS and iOS so the core
    /// Dashboard interaction stays consistent even though macOS has extra
    /// windows and host-side controls.
    @State private var hudHidden = false
    @State private var attentionHeight: CGFloat = 0
    @State private var previousAgentState: AgentConnectionState = .disconnected
    @StateObject private var toastManager = ToastManager()

    /// Content-based key for fields that affect `DashboardState.toTerrariumState`
    /// outside the top-level connection state. The terrarium keeps its own
    /// derived state so it can animate asking-exit bursts; this key makes the
    /// derived copy move in lockstep with the left session list when focus or
    /// session metadata changes without a state/count change.
    private var terrariumProjectionKey: String {
        let primary = [
            String(stateHolder.state.bridgeConnected),
            stateHolder.state.sessionId ?? "",
            inspection.sessionId ?? "",
            stateHolder.state.agentType ?? "",
            stateHolder.state.projectName ?? "",
            stateHolder.state.modelName ?? "",
        ].joined(separator: "|")
        // Built with a plain loop and a comparator-free `sort()` on purpose.
        // `sorted(by:)`/`map` hand a caller-supplied closure to nonisolated
        // stdlib generics; that closure statically inherits this view's
        // @MainActor isolation, and Debug builds compile an executor assertion
        // into its prologue — the same shape that trapped in the IOKit power
        // callback. Nothing here needs a closure, so don't pay for one.
        // Ordering only has to be deterministic (this is a change-detection
        // key, not display order), and sorting the composed rows is: the id is
        // the leading field and ids are unique.
        var rows: [String] = []
        rows.reserveCapacity(stateHolder.state.siblingSessions.count)
        for session in stateHolder.state.siblingSessions {
            var fields: [String] = [session.id]
            fields.append(session.agentType ?? "")
            fields.append(session.state ?? "")
            fields.append(session.projectName ?? "")
            fields.append(session.modelName ?? "")
            fields.append(session.waitingOn?.phase ?? "")
            fields.append(session.activity ?? "")
            fields.append(session.backgroundTaskCount.map(String.init) ?? "")
            fields.append(String(session.alive))
            rows.append(fields.joined(separator: "|"))
        }
        rows.sort()
        return "\(primary)::\(rows.joined(separator: ","))::timeline:\(stateHolder.timelineVersion)"
    }

    var body: some View {
        mainContent
            .environmentObject(inspection)
            #if os(iOS)
            .safeAreaInset(edge: .top, spacing: 0) {
                directControls
            }
            .sheet(isPresented: $showSettingsSheet) {
                SettingsScreen()
                    .environmentObject(stateHolder)
                    .environmentObject(preferences)
            }
            #endif
            .onAppear {
                previousAgentState = stateHolder.state.state
                updateTerrariumState()
            }
            .modifier(StateChangeModifier(
                stateHolder: stateHolder,
                terrariumProjectionKey: terrariumProjectionKey,
                previousAgentState: $previousAgentState,
                toastManager: toastManager,
                updateTerrariumState: updateTerrariumState
            ))
            #if os(macOS)
            .onChange(of: attentionAccess.presentation?.id, initial: true) { _, requestID in
                guard let requestID,
                      let destination = attentionAccess.consumePresentation(id: requestID) else { return }
                hudHidden = false
                switch destination {
                case .session(let id):
                    sessionOpenError = nil
                    showsWork = true
                    inspection.select(id, state: stateHolder.state)
                case .failure(let message):
                    inspection.select(nil, state: stateHolder.state)
                    sessionOpenError = message
                }
            }
            .alert("Unable to open session", isPresented: Binding(
                get: { sessionOpenError != nil },
                set: { if !$0 { sessionOpenError = nil } }
            )) {
                Button("OK") { sessionOpenError = nil }
            } message: {
                Text(sessionOpenError ?? "")
            }
            .onChange(of: showsSessionList) { _, visible in
                if !visible { showsSessions = false }
            }
            .onChange(of: inspection.sessionId) { _, id in
                showsSessions = false
                if id != nil {
                    hudHidden = false
                    showsWork = true
                }
            }
            .background {
                AquariumWindowActivityReader(renderingEnabled: $aquariumRenderingEnabled)
                    .allowsHitTesting(false)
            }
            .task(id: "\(communicationPort)|\(stateHolder.state.bridgeConnected)|\(readsCommunications)") {
                guard readsCommunications else { return }
                await communications.observe(port: communicationPort, connected: stateHolder.state.bridgeConnected)
            }
            .modifier(KeyboardShortcutsModifier(stateHolder: stateHolder, inspectedID: inspection.sessionId))
            #endif
    }

    private var shellHomePresent:Bool {
        #if AGENTDECK_DOT_PREVIEW
        return !terrariumState.hermesCreatures.isEmpty || stateHolder.state.dot?.configured == true
        #else
        return !terrariumState.hermesCreatures.isEmpty
        #endif
    }
    private var shellHomeOccupied:Bool {
        let hermes=terrariumState.hermesCreatures.contains { $0.activity == .working || $0.activity == .waiting }
        #if AGENTDECK_DOT_PREVIEW
        return hermes || stateHolder.state.dot?.inhabitsHabitat(at:Int(Date().timeIntervalSince1970*1000)) == true
        #else
        return hermes
        #endif
    }

    // MARK: - Main Content

    private var mainContent: some View {
        GeometryReader { geo in
            let disconnected = !stateHolder.state.bridgeConnected
            let compactTimelineControls = usesCompactTimelineControls(width: geo.size.width, disconnected: disconnected)
            let fold = foldFrames(geo: geo, disconnected: disconnected)
            ZStack {
                if let fold, fold.deck != nil {
                    // The habitat's sand bed runs under the crease; from its end
                    // to the bottom edge (tab bar included) the control deck
                    // continues the sand the Timeline normally sits on.
                    VStack(spacing: 0) {
                        Color.clear.frame(height: fold.terrarium.maxY)
                        TerrariumColors.sandBase
                    }
                    .ignoresSafeArea(edges: .bottom)
                    .allowsHitTesting(false)
                }
                terrariumLayer(fold: fold)
                    .environment(\.pixelSky, disconnected ? nil : pixelSky)
                    .overlay(alignment: .top) {
                        if !disconnected, dashboardIsVisible {
                            aquariumSky(width: geo.size.width)
                                .frame(height: fold?.terrarium.maxY)
                        }
                    }
                    .onPreferenceChange(PixelSkyKey.self) { pixelSky = $0 }
                if preferences.effectiveDashboardType != .aquarium3D && shellHomePresent {
                    Canvas { context,size in
                        ShellHome2D.draw(context:&context,cx:size.width*CGFloat(TerrariumRules.hermesHomeCanvasX),cy:size.height*CGFloat(TerrariumRules.hermesHomeCanvasY),
                            radius:min(size.width,size.height)*CGFloat(TerrariumRules.hermesHomeCanvasRadius),opening:shellHomeOccupied ? 1 : 0)
                    }.allowsHitTesting(false)
                }

                dashboardContent(geo: geo, disconnected: disconnected, compactTimelineControls: compactTimelineControls, fold: fold)

                #if os(macOS)
                if showsWork {
                    workScreen
                }
                if !hudHidden {
                    VStack(alignment: .leading, spacing: 2) {
                        dashboardHeader(width: geo.size.width)
                        dashboardBrand(width: geo.size.width).padding(.leading, DashboardHUDLayout.edgePadding)
                        Spacer(minLength: 0)
                    }
                }
                #endif

                toastLayer(geo: geo, fold: fold)

                if dashboardIsVisible && shouldShowEmptyGuide {
                    MonitorEmptyGuideOverlay(
                        onPreviewDevices: emptyGuidePreviewAction,
                        onDismiss: { preferences.hasSeenMonitorEmptyGuide = true }
                    )
                    .transition(.opacity)
                }
            }
        }
        #if os(macOS)
        // Put the compact controls in the transparent title-bar space.
        .ignoresSafeArea(.container, edges: .top)
        #endif
    }

    @ViewBuilder
    private func aquariumSky(width: CGFloat) -> some View {
        let pixel = preferences.effectiveDashboardType == .standard
        #if os(macOS)
        if aquariumRenderingEnabled {
            AquariumSkyView(pixel: pixel, endpoint: nil, local: skyReading,
                            needsCredit: hudHidden || width < DashboardHUDLayout.weatherMinimumWidth)
        }
        #else
        AquariumSkyView(pixel: pixel, endpoint: stateHolder.connection.url, local: skyReading, needsCredit: true)
        #endif
    }

    private var dashboardIsVisible: Bool {
        #if os(macOS)
        !showsWork
        #else
        true
        #endif
    }

    @ScaledMetric(relativeTo: .caption2) private var captionSpace: CGFloat = 34


    /// Non-aquarium external tasks (such as Coding CLI hooks) still use the
    /// HUD strip; personal agents live directly in the underwater habitat so
    /// OpenClaw, Hermes, Dot and companion agents are never duplicated.
    private var nonAquariumAssistants: [DeckAssistant] {
        stateHolder.state.assistants.filter { !$0.personal }
    }

    private var assistantHeight: CGFloat {
        guard dashboardIsVisible, stateHolder.state.bridgeConnected, !showsAttentionCard,
              !hudHidden, !nonAquariumAssistants.isEmpty else { return 0 }
        return 64 + captionSpace
    }

    private var showsSessionList: Bool {
        preferences.showSessionList && stateHolder.state.shouldShowSessionList(besideAgents: stateHolder.state.hasAgentSummary)
    }

    private func dashboardContent(
        geo: GeometryProxy, disconnected: Bool, compactTimelineControls: Bool, fold: DashboardFoldFrames?
    ) -> some View {
        ZStack {
            hudLayer(geo: geo, disconnected: disconnected, compactTimelineControls: compactTimelineControls, fold: fold)
            if assistantHeight > 0 {
                let frame = DashboardHUDLayout.assistantFrame(
                    size: geo.size, fold: fold, height: assistantHeight,
                    sessions: showsSessionList,
                    system: preferences.showTankStatus || preferences.showDeviceDiagnostic, hiddenHUD: hudHidden)
                AssistantStrip(assistants: nonAquariumAssistants, labelsVisible: !hudHidden,
                               availableWidth: frame.width, controls: stateHolder,
                               includeAquariumResidents: false,
                               onInspect: { inspection.toggle($0, state: stateHolder.state) })
                    .position(x: frame.midX, y: frame.midY)
            }
            #if AGENTDECK_DOT_PREVIEW
            if preferences.effectiveDashboardType != .aquarium3D && stateHolder.state.bridgeConnected,
               let dot = stateHolder.state.dot {
                DotHabitatView(snapshot: dot, labelsVisible: !hudHidden)
            }
            #endif
            if disconnected && showsConnectionOverlay {
                ConnectionOverlay()
            }
            attentionTheaterLayer(geo: geo, fold: fold)
            setupNeededLayer(geo: geo, fold: fold)
            #if os(macOS)
            if !compactTimelineControls {
                settingsLayer
            }
            #endif
        }
        .opacity(dashboardIsVisible ? 1 : 0)
        .allowsHitTesting(dashboardIsVisible)
        .accessibilityHidden(!dashboardIsVisible)
    }

    /// Show the first-run Monitor guide only when the bridge is connected
    /// (so we don't stack on top of `ConnectionOverlay`), the user has
    /// no live sessions yet, and they haven't dismissed the card before.
    private var shouldShowEmptyGuide: Bool {
        stateHolder.state.bridgeConnected
            && stateHolder.state.siblingSessions.isEmpty
            && !stateHolder.state.hasAgentSummary
            && !preferences.hasSeenMonitorEmptyGuide
    }

    // MARK: - Sub-views

    #if os(macOS)
    private var communicationPort: Int {
        #if DEBUG
        if let pinned = stateHolder.captureFeedPort { return pinned }
        #endif
        return Int(daemonService.port)
    }
    #endif

    #if os(macOS)
    private var readsCommunications: Bool { showsWork && inspection.sessionId != nil }

    private var workScreen: some View {
        ZStack(alignment: .top) {
            LinearGradient(
                colors: [DesignTokens.UI.popupBgDeep.opacity(0.72), DesignTokens.UI.popupBgDeep.opacity(0.48)],
                startPoint: .top, endPoint: .bottom
            )
            CollaborationPanel(port: communicationPort, communications: communications,
                               attention: { session in AnyView(attentionCard(for: session)) })
                .frame(maxWidth: CollaborationPanel.maximumWidth, maxHeight: CollaborationPanel.maximumHeight)
                .padding(.horizontal, 20)
                .padding(.top, DashboardHUDLayout.headerHeight + 43)
                .padding(.bottom, 16)
        }
    }

    /// Same lockup as the iPhone, iPad and Android dashboards: wordmark with the
    /// neon rule beneath it, at the width of the session rail it sits above.
    private func dashboardBrand(width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            AgentDeckWordmark()
            AgentDeckBrandRule()
        }
        .frame(width: DashboardHUDLayout.sessionPanelWidth(availableWidth: width), alignment: .leading)
        .accessibilityIdentifier("dashboard-brand")
    }

    private func dashboardHeader(width: CGFloat) -> some View {
        let compact = width < 560
        let hasUsageButton = showsWork || !DashboardHUDLayout.showsDashboardRails(availableWidth: width)
            || !(preferences.showTankStatus || preferences.showDeviceDiagnostic)
        let pending = stateHolder.state.bridgeConnected
            ? stateHolder.state.siblingSessions.filter(CollaborationProjection.needsInput).count : 0
        return HStack(spacing: compact ? 7 : 12) {
            HStack(spacing: 3) {
                Button {
                    showsUsage = false
                    showsWork = false
                } label: {
                    Label("Dashboard", systemImage: "square.grid.2x2")
                        .modifier(DashboardHeaderLabel(compact: compact))
                        .padding(.horizontal, 7).padding(.vertical, 5)
                        .background(DesignTokens.Ink.s700.opacity(showsWork ? 0 : 0.75), in: .rect(cornerRadius: 6))
                }
                .help("Dashboard")
                .accessibilityAddTraits(showsWork ? [] : .isSelected)
                .accessibilityIdentifier("dashboard-home")

                Button {
                    showsSessions = false
                    showsUsage = false
                    showsWork = true
                } label: {
                    HStack(spacing: 5) {
                        Label("Work", systemImage: "list.bullet.rectangle")
                            .modifier(DashboardHeaderLabel(compact: compact))
                        if pending > 0 {
                            Text(pending.formatted())
                                .monospacedDigit()
                                .foregroundStyle(DesignTokens.UI.attn)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(DesignTokens.UI.attn.opacity(0.13), in: Capsule())
                        }
                    }
                    .padding(.horizontal, 7).padding(.vertical, 5)
                    .background(DesignTokens.Ink.s700.opacity(showsWork ? 0.75 : 0), in: .rect(cornerRadius: 6))
                }
                .help("Work")
                .accessibilityLabel("Work")
                .accessibilityValue(pending > 0 ? "\(pending) need input" : "")
                .accessibilityAddTraits(showsWork ? .isSelected : [])
                .accessibilityIdentifier("dashboard-work-home")
            }
            Color.clear
                .frame(maxWidth: .infinity)
                .contentShape(Rectangle())
                .gesture(WindowDragGesture())
                .accessibilityHidden(true)
            if !showsWork && showsSessionList && !DashboardHUDLayout.showsDashboardRails(availableWidth: width) {
                Button { showsSessions.toggle() } label: {
                    Label("Sessions", systemImage: "list.bullet").labelStyle(.iconOnly)
                }
                .help("Sessions")
                .popover(isPresented: $showsSessions) {
                    SessionListPanel(maxHeight: 400).frame(width: 275).padding(8)
                }
            }
            if !showsWork, stateHolder.state.bridgeConnected,
               width >= DashboardHUDLayout.weatherMinimumWidth, let dashboardWeather {
                DashboardWeatherPill(weather: dashboardWeather, reading: skyReading)
                    .frame(maxWidth: DashboardHUDLayout.weatherWidth(availableWidth: width, hasUsageButton: hasUsageButton),
                           alignment: .trailing)
            }
            if hasUsageButton {
                Button { showsUsage.toggle() } label: {
                    Label("Usage & Services", systemImage: "chart.bar").labelStyle(.iconOnly)
                }
                .help("Usage & Services")
                .accessibilityIdentifier("dashboard-usage")
                .frame(width: DashboardHUDLayout.usageButtonWidth)
                .popover(isPresented: $showsUsage) {
                    TopologyRail(maxHeight: 420).frame(width: 300).padding(8)
                }
            }
        }
        .buttonStyle(.plain)
        .font(.caption.weight(.medium))
        .foregroundStyle(DesignTokens.Tide.s50)
        .padding(.leading, 82)
        .padding(.trailing, DashboardHUDLayout.edgePadding)
        .frame(height: DashboardHUDLayout.headerHeight)
    }
    #endif

    @available(iOS 18.0, macOS 15.0, *)
    private func livingAquariumScene() -> LivingAquariumScene {
        let assistants = stateHolder.state.bridgeConnected ? stateHolder.state.assistants : []
        var scene = LivingAquariumScene(assistants: assistants, viewingMode: hudHidden, terrariumState: terrariumState,
                                        onCreatureTapped: handleCreatureTap,
                                        onPersonalAgentTapped: handlePersonalAgentTap,
                                        onBackgroundTapped: backgroundTapHandler)
        #if os(macOS)
        scene.renderingEnabled = aquariumRenderingEnabled
        scene.showsResidentLabels = dashboardIsVisible
        #endif
        #if AGENTDECK_DOT_PREVIEW
        scene.dotSnapshot = stateHolder.state.dot
        #endif
        return scene
    }

    /// On a folded display the habitat occupies only its pane: the full
    /// screen side by side (art may span the crease, controls may not), the
    /// upper half when stacked. It stays attached to the top edge so the
    /// status-bar region keeps showing water.
    @ViewBuilder
    private func terrariumLayer(fold: DashboardFoldFrames?) -> some View {
        if let fold {
            VStack(spacing: 0) {
                terrariumHabitat(attentionClearance: 0)
                    .frame(height: fold.terrarium.maxY)
                Spacer(minLength: 0)
            }
        } else {
            terrariumHabitat(attentionClearance: hudHidden || !showsAttentionCard ? 0 : attentionHeight + 24)
        }
    }

    @ViewBuilder
    private func terrariumHabitat(attentionClearance: CGFloat) -> some View {
        if preferences.effectiveDashboardType == .aquarium3D {
            if #available(iOS 18.0, macOS 15.0, *) {
                GeometryReader { geometry in
                    let top = attentionClearance
                    ZStack(alignment: .top) {
                        TerrariumColors.deepSea
                        livingAquariumScene()
                            .frame(height: max(1, geometry.size.height - top))
                            .padding(.top, top)
                        // Keep the habitat continuous behind the timeline, as on macOS.
                        TerrariumColors.deepSea.opacity(Double(TerrariumRules.nativeWaterTint))
                            .allowsHitTesting(false)
                        LinearGradient(stops: [
                            .init(color: TerrariumColors.deepSea.opacity(Double(TerrariumRules.nativeWaterTint)), location: 0),
                            .init(color: .clear, location: CGFloat(TerrariumRules.nativeDepthFadeStart)),
                            .init(color: TerrariumColors.deepSea.opacity(Double(TerrariumRules.nativeDepthFadeShoulderOpacity)), location: CGFloat(TerrariumRules.nativeDepthFadeShoulder)),
                            .init(color: TerrariumColors.deepSea.opacity(Double(TerrariumRules.nativeDepthFadeEndOpacity)), location: 1),
                        ], startPoint: .top, endPoint: .bottom)
                        .opacity(hudHidden ? 0 : 1)
                        .animation(.easeInOut(duration: Double(TerrariumRules.nativeViewingResponseSeconds * 3)), value: hudHidden)
                        .allowsHitTesting(false)
                    }
                }
                .ignoresSafeArea()
            }
        } else {
            GeometryReader { _ in
                let assistants = stateHolder.state.bridgeConnected ? stateHolder.state.assistants : []
                TerrariumView(
                    terrariumState: terrariumState,
                    assistants: assistants,
                    showsResidentLabels: dashboardIsVisible && !hudHidden,
                    onCreatureTapped: handleCreatureTap,
                    onPersonalAgentTapped: handlePersonalAgentTap,
                    onBackgroundTapped: backgroundTapHandler
                )
            }.ignoresSafeArea()
        }
    }

    /// Attention is non-modal: empty water still toggles the viewing mode.
    /// Hiding the HUD never answers or dismisses the underlying request.
    private var backgroundTapHandler: (() -> Void)? {
        toggleViewingMode
    }

    /// `disconnected` hides the HUD without unmounting it. Swapping this whole
    /// layer out for ConnectionOverlay destroys the subtree, and with it every
    /// @State inside — the timeline's scroll offset, sticky-bottom mode, and
    /// expand state. Bridge drops here are routinely transient (~5s while the
    /// daemon stands down to reclaim the canonical port from a fallback), so a
    /// blip the user barely sees was silently throwing them back to the bottom
    /// of the timeline. Hidden-but-mounted keeps ConnectionOverlay's look (it
    /// draws its own scrim on top) while the state survives the round trip.
    @ViewBuilder
    private func hudLayer(
        geo: GeometryProxy, disconnected: Bool, compactTimelineControls: Bool, fold: DashboardFoldFrames?
    ) -> some View {
        let reserveTop = fold == nil && !hudHidden && geo.size.height >= geo.size.width
        MonitorHUD(fold: fold, assistantHeaderHeight: reserveTop ? assistantHeight : 0,
                   showsSessionList: showsSessionList)
            .onPreferenceChange(AquariumReadingKey.self) { skyReading = $0 }
            #if os(macOS)
            .onPreferenceChange(DashboardWeatherKey.self) { dashboardWeather = $0 }
            #endif
            .opacity(hudHidden || disconnected ? 0 : 1)
            .allowsHitTesting(!hudHidden && !disconnected)
            .animation(.easeInOut(duration: 0.25), value: hudHidden)

        if preferences.showTimeline {
            // One placement path for every posture: the strip keeps its view
            // identity (scroll offset, sticky-bottom, expansion) when the
            // device folds or unfolds; only its frame moves.
            let rect = fold?.timeline ?? CGRect(
                x: 0, y: geo.size.height * (1 - MonitorLayout.sandFraction),
                width: geo.size.width, height: geo.size.height * MonitorLayout.sandFraction)
            TimelineStripView(
                usesMetalHabitat: preferences.effectiveDashboardType == .aquarium3D,
                availableWidth: rect.width,
                headerControls: compactTimelineControls ? AnyView(compactTimelineActions) : nil
            )
            .frame(width: rect.width, height: rect.height)
            .offset(x: rect.minX, y: rect.minY)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .opacity(fold != nil && rect.height < DashboardFoldLayout.minimumTimelineHeight ? 0 : 1)
            .opacity(disconnected || (preferences.effectiveDashboardType == .aquarium3D && hudHidden) ? 0 : 1)
            .allowsHitTesting(!disconnected && !(preferences.effectiveDashboardType == .aquarium3D && hudHidden))
        }
    }

    private func usesCompactTimelineControls(width: CGFloat, disconnected: Bool) -> Bool {
        #if os(macOS)
        preferences.showTimeline && !disconnected
            && (preferences.effectiveDashboardType != .aquarium3D || !hudHidden)
            && TimelineLayoutMode.forDashboard(width: width) == .compact
        #else
        false
        #endif
    }

    private var compactTimelineActions: some View {
        HStack(spacing: 8) {
            Button(action: toggleViewingMode) {
                Image(systemName: hudHidden ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
            }
            .accessibilityLabel(hudHidden ? "Show dashboard" : "View aquarium")
            .accessibilityIdentifier("dashboard-viewing-mode")
            .help(hudHidden ? "Show dashboard" : "View aquarium")
            if showsSettingsGear {
                Button(action: openSettings) { Image(systemName: "gearshape") }
                    .accessibilityLabel("Settings")
                    .help("Settings")
            }
        }
        .font(.callout)
        .foregroundStyle(TerrariumHUD.subtext)
        .buttonStyle(.borderless)
    }

    /// Floating attention theater — mirrors the menubar's Option D hero card
    /// but in terrarium palette. When any session awaits input we pin it to
    /// top-center of the canvas (landscape) / top (portrait) so the user can
    /// answer without opening the menubar or digging through the session
    /// list. Respects the bridge-disconnected case: if the overlay is
    /// showing we suppress it (ConnectionOverlay owns the screen).
    private var showsFloatingAttention: Bool {
        #if os(macOS)
        return false
        #else
        return true
        #endif
    }

    private func attentionCard(for session: SessionInfo) -> some View {
        let isFocused = session.id == effectiveFocusedSessionId
        return AttentionTheaterHUD(
            session: session, question: questionFor(session), queuedCount: max(0, attentionSessions.count - 1),
            options: attentionOptions(for: session, isFocused: isFocused),
            promptType: session.promptType ?? (isFocused ? stateHolder.state.promptType : nil),
            cursorIndex: isFocused ? stateHolder.state.cursorIndex : 0,
            navigable: session.controlMode == "observed" ? false
                : (isFocused ? stateHolder.state.navigable : false),
            respond: { index in respondToAwaiting(index, session: session) },
            onFocus: { stateHolder.sendCommand(.focusSession(sessionId: session.id)) }
        )
    }

    /// The floating attention card is on screen.
    private var showsAttentionCard: Bool {
        showsFloatingAttention && !hudHidden && stateHolder.state.bridgeConnected
            && featuredAwaitingSession != nil
    }

    @ViewBuilder
    private func attentionTheaterLayer(geo: GeometryProxy, fold: DashboardFoldFrames?) -> some View {
        if showsAttentionCard, let featured = featuredAwaitingSession {
            let landscape = geo.size.width > geo.size.height
            let card = attentionCard(for: featured)
                .background(GeometryReader { size in
                    Color.clear
                        .onAppear { attentionHeight = size.size.height }
                        .onChange(of: size.size.height) { _, height in attentionHeight = height }
                })
            Group {
                if let fold {
                    // Pinned inside one pane so its answer buttons never sit
                    // on the crease: above the roster side by side, at the
                    // top of the control deck when stacked.
                    card
                        .frame(width: fold.attention.width)
                        .offset(x: fold.attention.minX, y: fold.attention.minY)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                } else {
                    let placement = DashboardHUDLayout.landscapeAttentionPlacement(
                        availableWidth: geo.size.width,
                        showsSessions: showsSessionList,
                        showsSystem: preferences.showTankStatus || preferences.showDeviceDiagnostic)
                    VStack {
                        card
                            .frame(maxWidth: landscape ? placement.width : .infinity)
                            .offset(x: landscape ? placement.centreOffset : 0)
                            .padding(.horizontal, landscape ? 0 : 12)
                            #if os(macOS)
                            .padding(.top, DashboardHUDLayout.headerHeight + 6)
                            #else
                            .padding(.top, landscape ? 14 : 10)
                            #endif
                        Spacer()
                    }
                }
            }
            .transition(.move(edge: .top).combined(with: .opacity))
            .animation(.easeInOut(duration: 0.25), value: featured.id)
            .allowsHitTesting(true)
        }
    }

    /// Surface a compact "needs setup" card at the bottom-leading of the
    /// monitor when one of the optional integrations (Claude quota, OpenClaw
    /// Gateway auth, hook consent) isn't wired up. The card gives the user
    /// a single tap into Settings instead of leaving them to infer from
    /// creature behavior that something is wrong. Suppressed when the
    /// bridge itself is disconnected (ConnectionOverlay owns the screen)
    /// and when nothing needs setup (steady state stays clean).
    /// Always false outside Debug — the capture pin does not exist in shipped
    /// builds, so the Setup card behaves exactly as before for real users.
    private var isCaptureFeedPinned: Bool {
        #if DEBUG
        stateHolder.isCaptureFeedPinned
        #else
        false
        #endif
    }

    @ViewBuilder
    private func setupNeededLayer(geo: GeometryProxy, fold: DashboardFoldFrames?) -> some View {
        if stateHolder.state.bridgeConnected {
            #if os(macOS)
            let items = stateHolder.setupNeededItems(
                preferences: preferences,
                daemonService: daemonService
            )
            #else
            let items = stateHolder.setupNeededItems(preferences: preferences)
            #endif
            if !items.isEmpty, !isCaptureFeedPinned, let fold {
                // Bottom of the pane that has open water, clear of the crease.
                setupCard(items: items)
                    .frame(width: fold.notice.width - 2 * DashboardFoldLayout.edgePadding,
                           height: max(0, fold.notice.height - 14), alignment: .bottomLeading)
                    .offset(x: fold.notice.minX + DashboardFoldLayout.edgePadding, y: fold.notice.minY)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
                    .animation(.easeInOut(duration: 0.25), value: items.count)
            } else if !items.isEmpty, !isCaptureFeedPinned {
                let setupLeadingInset = DashboardHUDLayout.setupCardLeadingInset(
                    availableWidth: geo.size.width,
                    isLandscape: geo.size.width > geo.size.height,
                    showsSessionList: showsSessionList
                )
                VStack {
                    Spacer()
                    HStack {
                        setupCard(items: items)
                            .padding(.leading, setupLeadingInset)
                            .padding(.bottom, preferences.showTimeline
                                     ? geo.size.height * MonitorLayout.sandFraction + 14
                                     : 18)
                        Spacer()
                    }
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))
                .animation(.easeInOut(duration: 0.25), value: items.count)
            }
        }
    }

    /// Build the Setup card, handing the macOS variant the `daemonService` it
    /// needs to perform an inline OpenClaw token import + adapter reconnect. iOS
    /// has no import affordance (it routes users to the Mac), so it constructs
    /// the card without it.
    @ViewBuilder
    private func setupCard(items: [SetupItem]) -> some View {
        #if os(macOS)
        SetupNeededCard(items: items, daemonService: daemonService)
        #else
        SetupNeededCard(items: items)
        #endif
    }

    /// Sessions currently waiting for user input, sorted by `sessionRank`.
    private var attentionSessions: [SessionInfo] {
        DashboardDataRules.sortSessions(
            stateHolder.state.siblingSessions
                .filter { $0.alive }
                .filter {
                let s = AgentConnectionState(rawValue: $0.state ?? "idle") ?? .idle
                return s.isAwaiting
            }
        )
    }

    /// Local navigation wins for the visible question. Control focus remains
    /// separate so inspecting a session cannot retarget connected hardware.
    private var featuredAwaitingSession: SessionInfo? {
        MonitorAttentionSelection.featuredSession(
            in: attentionSessions,
            inspectedSessionID: inspection.sessionId,
            controlFocusedSessionID: effectiveFocusedSessionId)
    }

    private var effectiveFocusedSessionId: String? {
        stateHolder.state.focusedSessionId ?? stateHolder.state.sessionId
    }

    /// Question text for the featured session. Only the focused session has
    /// a live prompt (bridge streams one at a time), so for non-focused
    /// awaiting sessions we return nil and the card just shows the
    /// "needs attention" label without a specific question.
    private func questionFor(_ session: SessionInfo) -> String? {
        // Per-session question (observed gated PreToolUse / Notification message)
        // wins — it's attached to the SessionInfo, not the aggregate state.
        if let q = session.question, !q.isEmpty { return q }
        if session.controlMode != "observed", session.id == effectiveFocusedSessionId,
           session.id == stateHolder.state.sessionId, stateHolder.state.state.isAwaiting {
            return stateHolder.state.question
        }
        return nil
    }

    /// Options to render in the attention HUD. Hook-observed AskUserQuestion
    /// sessions carry a per-session display-only copy; managed PTY sessions
    /// continue to use the focused aggregate state.
    private func attentionOptions(for session: SessionInfo, isFocused: Bool) -> [PromptOption] {
        if let own = AttentionAnswer.rowOptions(session) { return own }
        // Borrow the aggregate live options only when the latest awaiting
        // state_update is attributed to THIS session (a managed PTY session).
        // Showing leftover options from another session would render dead,
        // mismatched buttons — return [] and let the HUD show "respond in terminal".
        guard isFocused,
              stateHolder.state.sessionId == session.id,
              stateHolder.state.state.isAwaiting,
              !stateHolder.state.options.isEmpty else {
            return []
        }
        return stateHolder.state.options
    }

    /// Dispatch a response to the featured session via the canonical
    /// `select_option` path. `focusSession` keeps the UI's notion of focus in
    /// step, but the answer addresses the session by id rather than relying on
    /// that relay landing first. The question echo lets the daemon drop a press
    /// that answers a question the prompt has already moved past.
    private func respondToAwaiting(_ index: Int, session: SessionInfo) {
        AttentionAnswer.send(index, for: session, question: questionFor(session), via: stateHolder)
    }

    #if os(iOS)
    private var directControls: some View {
        HStack(spacing: 4) {
            Spacer(minLength: 0)
            if hudHidden {
                viewingModeButton
            }
            Menu {
                Button("Rotate screen", systemImage: "rectangle.portrait.rotate", action: rotateScreen)
                if !hudHidden {
                    Button("View aquarium only", systemImage: "arrow.up.left.and.arrow.down.right",
                           action: toggleViewingMode)
                }
                if !showsSettingsGear {
                    Button("Settings", systemImage: "gearshape", action: openSettings)
                }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .font(.title2)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(TerrariumHUD.subtext)
            .accessibilityLabel("Direct display options")

            if showsSettingsGear {
                settingsGearButton
            }
        }
        .padding(.horizontal, 12)
    }
    #else
    private var settingsLayer: some View {
        VStack {
            Spacer()
            HStack {
                Spacer()
                viewingModeButton
                if showsSettingsGear {
                    settingsGearButton
                }
            }
        }
    }
    #endif

    private var showsSettingsGear: Bool {
        preferences.showSettingsButton || preferences.effectiveDashboardType == .aquarium3D
    }

    private var showsConnectionOverlay: Bool {
        #if os(iOS)
        !hudHidden
        #else
        true
        #endif
    }

    private func toggleViewingMode() {
        withAnimation(.easeInOut(duration: 0.25)) { hudHidden.toggle() }
    }

    private var viewingModeButton: some View {
        Button(action: toggleViewingMode) {
            Label(hudHidden ? "Show dashboard" : "View aquarium",
                  systemImage: hudHidden ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                .foregroundStyle(TerrariumHUD.subtext)
                #if os(iOS)
                .font(.callout.weight(.semibold))
                .padding(.horizontal, 6)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                #else
                .labelStyle(.iconOnly)
                .font(.title2)
                .padding(16)
                #endif
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("dashboard-viewing-mode")
        .help(hudHidden ? "Show dashboard" : "View aquarium")
    }

    /// Gear icon that opens Settings. Routes through `openWindow(id:)`
    /// on macOS — Settings is now a regular `Window` scene so the
    /// NavigationSplitView sidebar-toggle lands in the titlebar instead
    /// of drifting into the sidebar header (Settings-scene limitation).
    /// iOS keeps the sheet path.
    private var settingsGearButton: some View {
        Button {
            openSettings()
        } label: {
            gearLabel
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Settings")
    }

    private var gearLabel: some View {
        Image(systemName: "gearshape")
            .font(.title2)
            #if os(iOS)
            .foregroundStyle(TerrariumHUD.subtext)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            #else
            .foregroundStyle(.white.opacity(0.6))
            .padding(.vertical, 16)
            .padding(.trailing, 24)
            #endif
    }

    #if os(iOS)
    private func rotateScreen() {
        guard let scene = UIApplication.shared.connectedScenes.first(where: {
            $0.activationState == .foregroundActive && $0 is UIWindowScene
        }) as? UIWindowScene else { return }
        let orientation: UIInterfaceOrientationMask = scene.interfaceOrientation.isLandscape
            ? .portrait : .landscapeRight
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: orientation))
    }
    #endif

    @ViewBuilder
    private func toastLayer(geo: GeometryProxy, fold: DashboardFoldFrames?) -> some View {
        if let toast = toastManager.currentToast {
            if let fold {
                ToastOverlay(message: toast.message, icon: toast.icon)
                    .frame(width: fold.notice.width)
                    .frame(height: fold.notice.maxY - 8, alignment: .bottom)
                    .offset(x: fold.notice.minX)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .animation(.easeInOut(duration: 0.3), value: toast.message)
            } else {
                VStack {
                    Spacer()
                    ToastOverlay(message: toast.message, icon: toast.icon)
                        .padding(.bottom, geo.size.height * MonitorLayout.sandFraction + 8)
                }
                .animation(.easeInOut(duration: 0.3), value: toast.message)
            }
        }
    }

    /// Folded-display composition, or nil on every continuous display.
    /// Viewing mode and the disconnected overlay keep the full-screen
    /// composition: the habitat alone may span the crease.
    private func foldFrames(geo: GeometryProxy, disconnected: Bool) -> DashboardFoldFrames? {
        guard !hudHidden, !disconnected else { return nil }
        let posture = DashboardFoldGeometry.posture(of: geo)
        let reportSpace: CGFloat
        if case .sideBySide = posture { reportSpace = assistantHeight } else { reportSpace = 0 }
        return DashboardFoldLayout.frames(
            posture: posture,
            bounds: geo.size,
            sandFraction: MonitorLayout.sandFraction,
            attentionHeight: showsAttentionCard ? attentionHeight : reportSpace,
            showsSessions: showsSessionList,
            showsSystem: preferences.showTankStatus || preferences.showDeviceDiagnostic)
    }

    // MARK: - Actions

    private func openSettings() {
        #if os(macOS)
        NSApp.activate(ignoringOtherApps: true)
        openWindow(id: "settings")
        #else
        showSettingsSheet = true
        #endif
    }

    private func handleCreatureTap(_ sessionId: String) {
        guard let focusSessionId = focusSessionId(forCreatureHit: sessionId) else { return }
        inspection.toggle(focusSessionId, state: stateHolder.state)
    }

    private func handlePersonalAgentTap(_ assistantId: String) {
        guard let app = stateHolder.state.assistants.first(where: { $0.id == assistantId }),
              let task = app.task, stateHolder.canFocusTask(task) else { return }
        stateHolder.focusTask(task)
    }

    private func focusSessionId(forCreatureHit sessionId: String) -> String? {
        if sessionId == "crayfish" {
            return openClawGatewaySessionId
        }
        return sessionId
    }

    private var openClawGatewaySessionId: String? {
        // Presence-driven SSOT: resolve to the emitted OpenClaw session only.
        // No raw-flag fallback — a reachable-but-unauthenticated Gateway must
        // not synthesize a phantom "openclaw-gateway" id (that was a "trace"
        // source). The daemon emits the session iff the Gateway is authenticated.
        stateHolder.state.siblingSessions.first(where: { $0.agentType == "openclaw" })?.id
    }

    private var emptyGuidePreviewAction: (() -> Void)? {
        #if os(macOS)
        return { openWindow(id: "device-preview") }
        #else
        return nil
        #endif
    }

    private func updateTerrariumState() {
        var displayState = stateHolder.state
        displayState.focusedSessionId = inspection.sessionId
        terrariumState = displayState.toTerrariumState(
            previous: terrariumState,
            subagentActivityBySession: subagentActivityForTerrarium(),
            activityAvailable: stateHolder.state.bridgeConnected
        )
    }

    /// Child activity for the creature decoration, wire census first.
    ///
    /// Two fixes live here. The census now rides `SessionInfo.subagents`, which
    /// the daemon counts from the hooks themselves — the timeline-derived
    /// fallback reads near zero in a real fan-out, because dispatch rows fold
    /// and the bounded buffer evicts. And the two sources are keyed
    /// differently: timeline rows carry the BARE uuid while `sibling.id` is
    /// `observed:<agent>:<uuid>`, so the derived map never matched an observed
    /// session at all and every such creature rendered childless. Publish both
    /// id forms so the lookup cannot miss on spelling.
    private func subagentActivityForTerrarium() -> [String: SubagentVisualActivity] {
        var merged: [String: SubagentVisualActivity] = [:]
        for (sessionId, activity) in stateHolder.timelineStore.subagentActivityBySession() {
            merged[sessionId] = activity
        }
        for sibling in stateHolder.state.siblingSessions {
            guard let census = sibling.subagents else { continue }
            let activity = SubagentVisualActivity(
                activeCount: census.active,
                lastCompletedAt: census.lastCompletedAt
            )
            merged[sibling.id] = activity
            merged[ObservedAgentRules.rawSessionId(sibling.id)] = activity
        }
        // A bare-uuid key from the fallback still has to reach a row addressed
        // by its prefixed id.
        for sibling in stateHolder.state.siblingSessions where merged[sibling.id] == nil {
            if let byRaw = merged[ObservedAgentRules.rawSessionId(sibling.id)] {
                merged[sibling.id] = byRaw
            }
        }
        return merged
    }
}

#if os(macOS)
private struct DashboardHeaderLabel: ViewModifier {
    let compact: Bool

    func body(content: Content) -> some View {
        if compact { content.labelStyle(.iconOnly) }
        else { content.labelStyle(.titleAndIcon) }
    }
}
#endif

// MARK: - State Change Modifier

/// Extracts onChange handlers to reduce body complexity for the Swift type-checker.
private struct StateChangeModifier: ViewModifier {
    @ObservedObject var stateHolder: AgentStateHolder
    let terrariumProjectionKey: String
    @Binding var previousAgentState: AgentConnectionState
    let toastManager: ToastManager
    let updateTerrariumState: () -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: stateHolder.state.state) {
                let newState = stateHolder.state.state
                handleStateTransition(from: previousAgentState, to: newState)
                previousAgentState = newState
                updateTerrariumState()
            }
            .onChange(of: terrariumProjectionKey) {
                updateTerrariumState()
            }
            .onChange(of: stateHolder.state.gatewayConnected) {
                updateTerrariumState()
            }
            .onChange(of: stateHolder.state.gatewayHasError) {
                updateTerrariumState()
            }
    }

    private func handleStateTransition(from oldState: AgentConnectionState, to newState: AgentConnectionState) {
        guard oldState != newState else { return }

        if oldState == .processing && newState.isAwaiting {
            toastManager.show(message: "Attention needed", icon: "exclamationmark.triangle")
        } else if oldState == .idle && newState == .processing {
            toastManager.show(message: "Working...", icon: "bolt.fill")
        }
    }
}

// MARK: - Keyboard Shortcuts (macOS only)

#if os(macOS)
/// Only an explicit selection may receive a keyboard command. The last
/// state_update is activity attribution and can change without a user gesture.
enum MonitorShortcut {
    static func command(_ key: String, state: DashboardState, inspectedID: String?) -> PluginCommand? {
        guard state.bridgeConnected, let id = inspectedID ?? state.focusedSessionId, !id.isEmpty,
              let row = state.siblingSessions.first(where: { $0.id == id && $0.alive }),
              row.agentType != "hermes", row.controllerInput != false,
              let phase = AgentConnectionState(rawValue: row.state ?? "") else { return nil }
        if key == "." {
            guard phase == .processing, row.stopRequested != true else { return nil }
            if row.agentType == "openclaw" {
                guard id == "openclaw-gateway", state.gatewayConnected == true else { return nil }
            } else if row.controlMode == "observed" {
                guard DeviceControllerRules.observedInputAgents.contains(row.agentType ?? ""),
                      row.agentType != "opencode" || row.controllerInput == true else { return nil }
            } else {
                guard row.controlMode == "managed" || row.port > 0 && row.controlMode == nil,
                      ["claude-code", "codex-cli", "opencode"].contains(row.agentType ?? "") else { return nil }
            }
            return .interruptSession(sessionId: id)
        }
        guard phase.isAwaiting, AttentionAnswer.canAnswer(row) else { return nil }
        let ownsAggregate = row.controlMode != "observed" && id == state.sessionId && state.state.isAwaiting
        let options = AttentionAnswer.rowOptions(row) ?? row.options ?? (ownsAggregate ? state.options : [])
        let question = row.question ?? (ownsAggregate ? state.question : nil)
        guard question?.isEmpty == false, !options.isEmpty else { return nil }
        var matches = options.filter { $0.shortcut?.lowercased() == key }
        if matches.isEmpty, let digit = Int(key), (1...9).contains(digit) {
            matches = options.filter { $0.index == digit - 1 }
        }
        guard matches.count == 1, let option = matches.first, !option.isFreeformInput else { return nil }
        return AttentionAnswer.command(option.index, for: row, question: question)
    }
}

private struct KeyboardShortcutsModifier: ViewModifier {
    @ObservedObject var stateHolder: AgentStateHolder
    let inspectedID: String?

    func body(content: Content) -> some View {
        content
            .focusable()
            .focusEffectDisabled()
            .onKeyPress(phases: .down) { keyPress in
                guard keyPress.modifiers == .command,
                      let command = MonitorShortcut.command(String(keyPress.key.character).lowercased(),
                                                            state: stateHolder.state, inspectedID: inspectedID)
                else { return .ignored }
                stateHolder.sendCommand(command)
                return .handled
            }
    }
}
#endif

// MARK: - Monitor Empty-State Onboarding Overlay

/// First-run guidance card that surfaces when the Monitor has no live
/// sessions. On macOS it routes the user into the menubar's "Launch
/// Session" window or the "Device Preview" gallery so the terrarium
/// never reads as broken on day one. On iOS/iPadOS the corresponding
/// entry points don't exist (can't spawn local Claude sessions, no
/// device-preview window), so the card collapses to a single explanatory
/// line + Got-it dismiss. Dismiss flips
/// `AppPreferences.hasSeenMonitorEmptyGuide` so returning users aren't
/// re-nudged.
private struct MonitorEmptyGuideOverlay: View {
    var onPreviewDevices: (() -> Void)?
    let onDismiss: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            VStack(spacing: 8) {
                Text("Start your first session.")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(TerrariumHUD.text)
                    .multilineTextAlignment(.center)

                bodyText
                    .font(.system(size: 13))
                    .foregroundStyle(TerrariumHUD.subtext)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let onPreviewDevices {
                Button {
                    onPreviewDevices()
                } label: {
                    Label("Preview Devices", systemImage: "rectangle.on.rectangle")
                        .font(.system(size: 12, weight: .medium))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)
            }

            Button {
                onDismiss()
            } label: {
                Text("Got it")
                    .font(.system(size: 12))
                    .foregroundStyle(TerrariumHUD.subtext)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 24)
        .padding(.vertical, 22)
        .frame(maxWidth: 420)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(TerrariumHUD.bg)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .stroke(TerrariumHUD.tetraNeon.opacity(0.35), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.4), radius: 18, y: 6)
    }

    private var bodyText: Text {
        Text("Sessions appear automatically once the bridge picks one up — each one shows up here as a creature in the terrarium.")
    }
}

extension DashboardState {
    /// Keep the setup panel when no agent strip is visible. A daemon or an
    /// OpenClaw gateway has no primary row of its own in SessionListPanel.
    func shouldShowSessionList(besideAgents: Bool) -> Bool {
        guard besideAgents else { return true }
        if (workerSessionCount ?? 0) > 0 || siblingSessions.contains(where: { $0.agentType != "daemon" }) {
            return true
        }
        if agentType == "daemon" || agentType == "openclaw" { return false }
        return agentType != nil || sessionId != nil || projectName != nil || (state != .idle && state != .disconnected)
    }

    var hasAgentSummary: Bool {
        if !assistants.isEmpty { return true }
        #if AGENTDECK_DOT_PREVIEW
        if dot?.configured == true { return true }
        #endif
        return !PersonalAgentSummary.make(siblingSessions).isEmpty
    }
}

/// A provider summary, never a task or a fabricated session. The roster retains
/// each real session's project, activity, model, inspector and permission UI.
struct PersonalAgentSummary: Identifiable {
    let id: String
    let name: String
    let phase: String
    let label: String
    let sessionID: String?

    static func make(_ sessions: [SessionInfo]) -> [Self] {
        ExternalTaskArt.sessionMarks.compactMap { mark in
            let live = sessions.filter { $0.alive && !$0.id.isEmpty && $0.agentType == mark.id }
            let ids = Set(live.map(\.id))
            guard !ids.isEmpty else { return nil }
            let states = live.map { AgentConnectionState(rawValue: $0.state ?? "idle") }
            let phase: String
            let label: String
            if states.contains(where: { $0?.isAwaiting == true }) {
                (phase, label) = ("input_requested", "Needs you")
            } else if states.contains(.processing) {
                (phase, label) = ("working", "Working")
            } else if states.contains(.idle) {
                (phase, label) = ("idle", "Idle")
            } else if states.contains(nil) {
                (phase, label) = ("unknown", "Unknown")
            } else {
                (phase, label) = ("offline", "Offline")
            }
            return Self(id: mark.id, name: mark.name + (ids.count > 1 ? " ×\(ids.count)" : ""),
                        phase: phase, label: label, sessionID: ids.count == 1 ? ids.first : nil)
        }
    }
}

/// The status ring ripples once on arrival or a new receipt.
/// Keep session inspection, report details and linked-tab focus separate. Display
/// summaries never affect the session count. Show tabs before idle launchers.
struct AssistantStrip: View {
    let assistants: [DeckAssistant]
    let labelsVisible: Bool
    let availableWidth: CGFloat
    // Previews reuse the live presentation without gaining access to commands.
    var controls: AgentStateHolder? = nil
    /// Menubar popups show all personal agents; the aquarium Dashboard hides
    /// residents that already inhabit the water to avoid duplicating OpenClaw,
    /// Hermes, Dot and companion creatures.
    var includeAquariumResidents: Bool = true

    var onInspect: ((String) -> Void)? = nil
    var previewState: DashboardState? = nil
    private var state: DashboardState? { controls?.state ?? previewState }

    @ViewBuilder private func heading(_ title: String) -> some View {
        if labelsVisible {
            Text(verbatim: title)
                .font(.caption2.weight(.bold))
                .multilineTextAlignment(.center)
                .foregroundStyle(DesignTokens.UI.hudText)
                .fixedSize()
                .padding(6)
                .background(DesignTokens.Ink.s900.opacity(0.84), in: RoundedRectangle(cornerRadius: 6))
                .accessibilityAddTraits(.isHeader)
        }
    }

    @ViewBuilder private func linked(_ assistant: DeckAssistant) -> some View {
        if let task = assistant.task, let controls, controls.canFocusTask(task) {
            let button = Button { controls.focusTask(task) } label: {
                AssistantBubble(assistant: assistant, snapshot: assistants, labelsVisible: labelsVisible, actionable: true)
            }
            .buttonStyle(.plain)
            .help("Return to the linked tab")
            .accessibilityHint("Return to the linked tab")
            if task.offersComposer && labelsVisible {
                button.overlay(alignment: .topTrailing) {
                    Button { controls.focusTask(task, compose: true) } label: {
                        Image(systemName: "square.and.pencil").font(.caption)
                            .frame(width: 23, height: 23)
                            .foregroundStyle(DesignTokens.UI.hudText)
                            .background(DesignTokens.Ink.s900.opacity(0.8), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .offset(x: 4, y: -2)
                    .accessibilityLabel("Write to " + assistant.name + (assistant.taskTag(in: assistants).map { " · " + $0 } ?? ""))
                    .help("Write a message in Chrome")
                }
            } else { button }
        } else {
            AssistantBubble(assistant: assistant, snapshot: assistants, labelsVisible: labelsVisible)
                .allowsHitTesting(false)
        }
    }

    #if AGENTDECK_DOT_PREVIEW
    @State private var showingReport = false
    private var dot: DotSurfaceSnapshot? {
        guard let dot = state?.dot, dot.configured else { return nil }
        return dot
    }
    private var hasReport: Bool { dot != nil }
    #else
    private var hasReport: Bool { false }
    #endif

    private var swimming: some View {
        let rows = DeckAssistant.stableTabPositions(assistants.filter(\.personal))
        let width = min(104, availableWidth / CGFloat(max(1, rows.count)))
        return HStack(spacing: 0) {
            ForEach(rows) { agent in
                AgentBubble(name: agent.name, phase: agent.phase, label: agent.status(in: rows),
                            labelsVisible: false, provider: agent.task?.provider ?? agent.id,
                            berth: width) {
                    if let portrait = DashboardTaskMarks.portrait(for: agent) {
                        Image(decorative: portrait, scale: 1).resizable().scaledToFit()
                    } else {
                        Text(agent.name.prefix(1).uppercased()).foregroundStyle(DesignTokens.UI.hudText)
                    }
                }
                .frame(width: width)
            }
        }
        .allowsHitTesting(false)
    }

    private var bubbles: some View {
        let residents = includeAquariumResidents ? PersonalAgentSummary.make(state?.siblingSessions ?? []) : []
        let personal = includeAquariumResidents ? DeckAssistant.stableTabPositions(assistants.filter(\.personal)) : []
        let showDot = includeAquariumResidents && hasReport
        let cli = assistants.filter { !$0.personal }
        return HStack(spacing: 12) {
            if !residents.isEmpty || !personal.isEmpty || showDot { heading("Personal\nagents") }
            ForEach(personal.filter { $0.task != nil }) { linked($0) }
            ForEach(residents) { row in
                let badge = AgentBubble(name: row.name, phase: row.phase, label: row.label,
                                        labelsVisible: labelsVisible, provider: row.id) {
                    if let image = DashboardTaskMarks.sessionImage(for: row.id) {
                        Image(decorative: image, scale: 1).resizable().scaledToFit()
                    }
                }
                if let id = row.sessionID, let onInspect {
                    Button { onInspect(id) } label: { badge }
                        .buttonStyle(.plain).help("Inspect session").accessibilityHint("Inspect session")
                } else {
                    badge.allowsHitTesting(false)
                }
            }
            #if AGENTDECK_DOT_PREVIEW
            if includeAquariumResidents, let dot {
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let code = dot.effectiveCode
                    let phase = switch code {
                    case 2: "working"
                    case 3: "input_requested"
                    case 4: "answered"
                    case 5: "failed"
                    default: "inactive"
                    }
                    let badge = AgentBubble(name: "Dot", phase: phase, label: DotAppearanceRules.displayLabels[code],
                                            labelsVisible: labelsVisible, provider: "dot") {
                        DotCharacterImage(appearance: dot.appearance)
                    }
                    if controls != nil {
                        Button { showingReport = true } label: { badge }.buttonStyle(.plain)
                            .help("Open Dot report").accessibilityHint("Open Dot report")
                            .sheet(isPresented: $showingReport) { DotCompanionView(snapshot: dot) }
                    } else { badge }
                }
            }
            #endif
            ForEach(personal.filter { $0.task == nil }) { linked($0) }
            if !cli.isEmpty {
                heading("Coding\nCLI")
                ForEach(cli) { linked($0) }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 10)
    }

    var body: some View {
        if labelsVisible {
            ViewThatFits(in: .horizontal) {
                bubbles.fixedSize()
                ScrollView(.horizontal) { bubbles }
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(width: availableWidth)
        } else {
            swimming.frame(width: availableWidth)
        }
    }
}

private struct AssistantBubble: View {
    let assistant: DeckAssistant
    let snapshot: [DeckAssistant]
    @ScaledMetric(relativeTo: .caption2) private var minimumWidth: CGFloat = 88
    let labelsVisible: Bool
    var actionable = false

    var body: some View {
        AgentBubble(name: assistant.name, phase: assistant.phase, label: assistant.status(in: snapshot),
                    labelsVisible: labelsVisible, provider: assistant.task?.provider ?? assistant.id,
                    actionable: actionable) {
            if let portrait = DashboardTaskMarks.portrait(for: assistant) {
                Image(decorative: portrait, scale: 1).resizable().scaledToFit()
            } else {
                Text(assistant.name.prefix(1).uppercased()).foregroundStyle(DesignTokens.UI.hudText)
            }
        }
        .frame(minWidth: assistant.task == nil ? nil : minimumWidth)
    }
}

// Interpolate the closed path through each key without stopping between
// keys. The same Catmull-Rom curve is used for the Android dashboard.
extension ExternalTaskArt.Motion {
    func pose(at cycle: Double) -> ExternalTaskArt.Pose {
        let n = keys.count
        let step = max(0, cycle).truncatingRemainder(dividingBy: 1) * Double(n)
        let i = Int(step)
        let t = step - Double(i)
        let a = keys[(i + n - 1) % n], b = keys[i], c = keys[(i + 1) % n], d = keys[(i + 2) % n]
        func sample(_ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
            let quadratic = 2 * a - 5 * b + 4 * c - d
            let cubic = 3 * (b - c) + d - a
            return b + 0.5 * t * (c - a + t * (quadratic + t * cubic))
        }
        return .init(x: sample(a.x, b.x, c.x, d.x), y: sample(a.y, b.y, c.y, d.y),
                     tilt: sample(a.tilt, b.tilt, c.tilt, d.tilt),
                     scale: sample(a.scale, b.scale, c.scale, d.scale))
    }
}

private struct AgentBubble<Portrait: View>: View {
    let name: String
    let phase: String
    let label: String
    let labelsVisible: Bool
    let provider: String
    var berth: CGFloat? = nil
    var actionable = false
    @ViewBuilder let portrait: () -> Portrait
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var ripple: CGFloat = 1
    @State private var arrived = Date()

    private var tint: Color {
        switch phase {
        case "waiting", "opening", "working": DesignTokens.UI.cyan
        case "answered": DesignTokens.UI.ok
        case "unknown", "blocked", "input_requested": DesignTokens.UI.attn
        case "error", "failed": DesignTokens.UI.error
        default: DesignTokens.UI.hudSubtext
        }
    }

    private var floating: Bool {
        ExternalTaskArt.motion[provider] != nil && (phase == "working" || phase == "waiting")
            && scenePhase == .active && !reduceMotion
    }

    var body: some View {
        // Decode a changed receipt once, outside the motion clock.
        let face = portrait()
        VStack(spacing: 5) {
            TimelineView(.animation(minimumInterval: 1.0 / 24, paused: !floating)) { frame in
                let motion = ExternalTaskArt.motion[provider]
                let side: CGFloat = berth.map { min(48, $0 * 0.76) } ?? 36
                let pose: ExternalTaskArt.Pose = if floating, let motion {
                    motion.pose(at: frame.date.timeIntervalSince(arrived) * 1000 / motion.period)
                } else {
                    .rest
                }
                let distance = berth.map { min(3, Double($0) / 32) } ?? 0.9
                let entry = reduceMotion ? 0 : 1 - ripple
                ZStack {
                    if labelsVisible {
                        Circle().fill(DesignTokens.Ink.s900.opacity(0.72))
                    } else if floating {
                        Circle().fill(tint.opacity(0.18)).scaleEffect(1.24)
                        Circle().fill(tint.opacity(0.3)).scaleEffect(1.04)
                    }
                    face.padding(labelsVisible ? 3 : 0)
                    if labelsVisible { Circle().stroke(tint, lineWidth: 1.5) }
                    if !reduceMotion && scenePhase == .active {
                        Circle().stroke(tint, lineWidth: 1).scaleEffect(1 + ripple * 0.85)
                            .opacity(Double(1 - ripple))
                    }
                }
                .frame(width: side, height: side)
                .rotationEffect(.degrees(pose.tilt))
                .scaleEffect(CGFloat(pose.scale) - entry * 0.2)
                .offset(x: CGFloat(pose.x * distance),
                        y: entry * (labelsVisible ? 4 : 10) + CGFloat(pose.y * distance))
            }
            if labelsVisible {
                VStack(spacing: 1) {
                    HStack(spacing: 3) {
                        Text(verbatim: name)
                        if actionable { Image(systemName: "arrow.up.forward").accessibilityHidden(true) }
                    }
                    .foregroundStyle(DesignTokens.UI.hudText)
                    Text(verbatim: label).foregroundStyle(tint)
                }
                .font(.caption2.weight(.medium)).lineLimit(1).fixedSize()
                .padding(.horizontal, 7).padding(.vertical, 3)
                .background(DesignTokens.Ink.s900.opacity(0.88), in: RoundedRectangle(cornerRadius: 6))
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name + " · " + label)
        .task(id: phase) {
            arrived = Date()
            guard !reduceMotion && scenePhase == .active else {
                ripple = 1
                return
            }
            ripple = 0
            await Task.yield()
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.68)) { ripple = 1 }
        }
    }
}

/// Bundled service marks are fixed. Desktop apps use only bounded raw
/// pixels from the local launcher, never an image URL or remote PNG.
@MainActor
enum DashboardTaskMarks {
    private static func decode(_ encoded: String) -> CGImage? {
        guard let png = Data(base64Encoded: encoded),
              let source = CGImageSourceCreateWithData(png as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    private static let images = ExternalTaskArt.providers.compactMapValues { decode($0.png) }
    private static let paperImages = ExternalTaskArt.providers.compactMapValues { decode($0.paperPng) }
    private static let sessionImages = Dictionary(uniqueKeysWithValues: ExternalTaskArt.sessionMarks.map {
        ($0.id, $0.png)
    }).compactMapValues { decode($0) }

    static func sessionImage(for provider: String) -> CGImage? { sessionImages[provider] }
    static func image(for provider: String) -> CGImage? { images[provider] }

    static func portrait(for app: DeckAssistant, paper: Bool = false) -> CGImage? {
        if let task = app.task {
            return paper ? paperImages[task.provider] : image(for: task.provider)
        }
        if let full = app.portrait2x, let data = Data(base64Encoded: full),
           let image = dashboardPortrait(data, side: 32) { return image }
        guard let encoded = app.portrait, let data = Data(base64Encoded: encoded) else { return nil }
        return dashboardPortrait(data)
    }
}

/// The wire format is straight-alpha RGBA. An empty tile has no usable portrait.
func dashboardPortrait(_ data: Data, side: Int = 16) -> CGImage? {
    guard side == 16 || side == 32, data.count == side * side * 4,
          stride(from: 3, to: data.count, by: 4).contains(where: { data[$0] != 0 }),
          let provider = CGDataProvider(data: data as CFData) else { return nil }
    return CGImage(width: side, height: side, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: side * 4,
                   space: CGColorSpaceCreateDeviceRGB(),
                   bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
                   provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
}
