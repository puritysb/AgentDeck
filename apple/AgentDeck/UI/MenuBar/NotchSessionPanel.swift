#if os(macOS)
import AppKit
import Combine
import SwiftUI
import Carbon.HIToolbox

// Carbon calls this application event handler on the main event loop. Keep
// the C callback outside actor isolation, and ignore other components’ registrations.
private func islandShortcutHandler(_ next: EventHandlerCallRef?, _ event: EventRef?,
                                   _ context: UnsafeMutableRawPointer?) -> OSStatus {
    guard let event else { return OSStatus(eventNotHandledErr) }
    var identifier = EventHotKeyID()
    guard GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                            nil, MemoryLayout<EventHotKeyID>.size, nil, &identifier) == noErr,
          identifier.signature == islandShortcutSignature else { return OSStatus(eventNotHandledErr) }
    let id = identifier.id
    return MainActor.assumeIsolated { IslandShortcutRegistration.shared.invoke(id) }
}

private let islandShortcutSignature: OSType = 0x41444953 // ADIS

@MainActor
private final class IslandShortcutRegistration {
    static let shared = IslandShortcutRegistration()
    private var handler: EventHandlerRef?
    private var registration: EventHotKeyRef?
    private var serial: UInt32 = 0
    private weak var owner: NotchSessionPanel?

    func invoke(_ id: UInt32) -> OSStatus {
        guard registration != nil, id == serial, let owner else { return OSStatus(eventNotHandledErr) }
        owner.toggleKeyboard()
        return noErr
    }

    func configure(_ shortcut: IslandShortcut, for panel: NotchSessionPanel) -> Bool {
        if let registration { UnregisterEventHotKey(registration) }
        registration = nil
        owner = nil
        guard shortcut != .off else { return true }
        if handler == nil {
            // One release per invocation, even when the key repeats.
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))
            guard InstallEventHandler(GetApplicationEventTarget(), islandShortcutHandler,
                                      1, &spec, nil, &handler) == noErr else { return false }
        }
        let code = shortcut == .controlOptionSpace ? kVK_Space : kVK_ANSI_I
        let flags = optionKey | (shortcut == .commandOptionI ? cmdKey : controlKey)
        serial &+= 1
        let id = EventHotKeyID(signature: islandShortcutSignature, id: serial)
        guard RegisterEventHotKey(UInt32(code), UInt32(flags), id, GetApplicationEventTarget(),
                                  0, &registration) == noErr else { return false }
        owner = panel
        return true
    }
}

extension IslandKeyboard.Key {
    init?(event: NSEvent) {
        let modifiers = event.modifierFlags.intersection([.command, .control, .option, .shift])
        guard modifiers.isEmpty || (event.keyCode == kVK_Tab && modifiers == .shift) else { return nil }
        switch Int(event.keyCode) {
        case kVK_Escape: self = .escape
        case kVK_UpArrow: self = .move(-1)
        case kVK_DownArrow: self = .move(1)
        case kVK_Tab: self = .tab(backward: modifiers.contains(.shift))
        case kVK_Space: self = .space
        case kVK_Return, kVK_ANSI_KeypadEnter: self = .enter
        default:
            guard let characters = event.charactersIgnoringModifiers, let n = Int(characters),
                  (1...5).contains(n) else { return nil }
            self = .number(n)
        }
    }
}

extension IslandDisplay {
    @MainActor static var connected: [Self] {
        let screens = NSScreen.screens
        return screens.enumerated().map { index, screen in
            let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
            let uuid = number.flatMap { CGDisplayCreateUUIDFromDisplayID($0.uint32Value)?.takeRetainedValue() }
            let id = uuid.map { CFUUIDCreateString(nil, $0) as String } ?? "screen-\(number?.intValue ?? index)"
            let name = screen.localizedName
            let duplicate = screens.filter { $0.localizedName == name }.count > 1
            let physical = NotchIslandGeometry(screen: screen.frame, inset: screen.safeAreaInsets.top,
                                                left: screen.auxiliaryTopLeftArea, right: screen.auxiliaryTopRightArea)
            return Self(id: id, name: duplicate ? "\(name) (\(index + 1))" : name, frame: screen.frame,
                        menuBarHeight: screen.frame.maxY - screen.visibleFrame.maxY, physical: physical)
        }
    }
}

enum IslandPage: Equatable {
    case sessions, settings
}

/// Owns the notch island window and its mode.
///
/// The window is created once at the largest size any mode needs and never
/// resized: the silhouette animates inside it, which is what keeps the
/// spring continuous. Everywhere outside the current silhouette the window
/// ignores the pointer, so the menu bar beside the camera keeps working.
@MainActor
final class NotchSessionPanel: NSObject, ObservableObject {
    @Published private(set) var mode: NotchMode = .compact
    @Published private(set) var geometry: NotchIslandGeometry?
    /// True while the pointer is over the silhouette; the view uses it for highlight only.
    @Published private(set) var hovering = false
    /// Drives the expanded island's height and its hit area.
    @Published private(set) var content = NotchContentMetrics()
    /// Unopened results, recency and turn evidence behind the list's order.
    @Published private(set) var attention = NotchAttention()
    @Published private(set) var keyboard: IslandKeyboard?
    @Published private(set) var selectedPrompt: IslandPrompt?
    @Published private(set) var decisions = IslandDecisions()
    @Published private(set) var summaryOnly = false
    @Published private(set) var showingOlder = false
    /// What the expanded island shows: the roster, or the island's own settings.
    @Published private(set) var page: IslandPage = .sessions
    /// The card that greets the island once, right after onboarding.
    @Published private(set) var introducing = false
    /// A display change made from the settings page waits until the page
    /// closes, so the island does not jump to another screen under the pointer.
    @Published private(set) var placementDeferred = false
    // Keep this binding after the label disappears so the menu can return.
    private var menuBar: Binding<Bool>?

    var expanded: Bool { mode.isExpanded }

    private var panel: NotchIslandWindow?
    private var monitors: [Any] = []
    private var decisionSubscription: AnyCancellable?
    private var stateSubscription: AnyCancellable?
    private var lifecycle: Set<AnyCancellable> = []
    private var tracker = NotchAlertTracker()
    private var progressNotices = NotchProgressNotices()
    private var suspended = false
    private var turnsVersion: Int?
    private var pending: Task<Void, Never>?
    private var controlTower: NSPopover?
    private weak var stateHolder: AgentStateHolder?
    private weak var daemonService: DaemonService?
    private var preferences: AppPreferences?
    private(set) var openWindow: OpenWindowAction?

    // MARK: Placement

    /// Called once, from the menu bar label that exists at launch. From then on
    /// the island follows its setting and the attached displays by itself: the
    /// label it was started from is removed while the island stands in for it.
    func start(stateHolder: AgentStateHolder, daemonService: DaemonService,
               preferences: AppPreferences, openWindow: OpenWindowAction, menuBar: Binding<Bool>) {
        guard lifecycle.isEmpty else { return }
        self.stateHolder = stateHolder
        self.daemonService = daemonService
        self.preferences = preferences
        self.openWindow = openWindow
        self.menuBar = menuBar
        preferences.$islandShortcut.dropFirst()
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.registerShortcut() }
            .store(in: &lifecycle)
        preferences.$islandSummaryOnly.sink { [weak self] enabled in
            guard let self else { return }
            self.summaryOnly = enabled
            if case .alert = self.mode { self.dismiss() }
        }.store(in: &lifecycle)
        preferences.$islandMode.combineLatest(preferences.$islandDisplayID, preferences.$islandPresentationMode)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.refreshPlacement() }
            .store(in: &lifecycle)
        NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.refreshPlacement() }
            .store(in: &lifecycle)
        preferences.$showIslandProgressNotices
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.resetProgressNotices() }
            .store(in: &lifecycle)
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.publisher(for: NSWorkspace.willSleepNotification)
            .merge(with: workspace.publisher(for: NSWorkspace.didWakeNotification))
            .receive(on: RunLoop.main)
            .sink { [weak self] notification in
                self?.suspended = notification.name == NSWorkspace.willSleepNotification
                self?.resetProgressNotices()
            }
            .store(in: &lifecycle)
    }

    private func resetProgressNotices() {
        progressNotices = NotchProgressNotices()
        if !attention.noProgress.isEmpty { attention.noProgress = [] }
    }

    private func refreshPlacement() {
        guard let stateHolder, let daemonService, !stateHolder.isInertHost else { return }
        guard let preferences, let placement = Self.placement(preferences) else {
            teardown()
            return
        }
        guard placement != geometry || panel == nil else { return }
        if panel != nil, page == .settings, mode.isExpanded {
            placementDeferred = true
            return
        }
        placementDeferred = false
        geometry = placement
        if let panel {
            controlTower?.close()
            dismiss()
            panel.setFrame(placement.windowFrame, display: true)
            panel.orderFrontRegardless()
            pointerMoved()
            return
        }
        let panel = NotchIslandWindow(contentRect: placement.windowFrame,
                                      styleMask: [.borderless, .nonactivatingPanel],
                                      backing: .buffered, defer: false)
        panel.identifier = NSUserInterfaceItemIdentifier("session-notch")
        panel.isFloatingPanel = true
        // Above the menu bar (main menu level 24), below pop-up menus.
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.isMovable = false
        panel.ignoresMouseEvents = true
        panel.acceptsMouseMovedEvents = true
        panel.becomesKeyOnlyIfNeeded = true
        panel.title = "AgentDeck Session Status"
        let host = NotchHostingView(rootView:
            NotchIslandView(stateHolder: stateHolder, daemonService: daemonService, controller: self))
        host.sizingOptions = []
        panel.contentView = host
        panel.onContextClick = { [weak self] event in self?.showHeaderMenu(for: event) ?? false }
        panel.onKeyboard = { [weak self] key in self?.handle(key) }
        panel.onCancel = { [weak self] in self?.dismiss() }
        panel.onResignKey = { [weak self] in
            guard let self, self.keyboard != nil else { return }
            self.dismiss()
        }
        self.panel = panel
        registerShortcut()
        panel.orderFrontRegardless()
        menuBar?.wrappedValue = false
        startMonitoring()
        pointerMoved()
        // A turn's closing row can arrive after the state change it explains.
        decisionSubscription = stateHolder.promptDecisionResults.receive(on: RunLoop.main)
            .sink { [weak self] result in
                guard let self else { return }
                let roster = self.currentRoster
                self.decisions.receive(result, in: roster)
            }
        stateSubscription = stateHolder.$state.map { _ in () }
            .merge(with: stateHolder.$timelineVersion.map { _ in () })
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.observeRoster() }
    }

    private static func placement(_ preferences: AppPreferences) -> NotchIslandGeometry? {
        guard !preferences.islandPresentationMode, preferences.islandMode != .off else { return nil }
        let real = IslandDisplay.placement(on: IslandDisplay.connected, mode: preferences.islandMode,
                                           preferredID: preferences.islandDisplayID)
        #if DEBUG
        // Capture builds on a display without a camera housing can still lay
        // the island out over a stand-in cutout.
        if real == nil, ProcessInfo.processInfo.environment["AGENTDECK_NOTCH_SIMULATE"] == "1",
           let screen = NSScreen.screens.first {
            let menuBar = screen.frame.maxY - screen.visibleFrame.maxY
            return NotchIslandGeometry(simulatedOn: screen.frame, menuBarHeight: max(24, menuBar))
        }
        #endif
        return real
    }

    private func registerShortcut() {
        guard let preferences else { return }
        let setting = panel == nil ? IslandShortcut.off : preferences.islandShortcut
        preferences.islandShortcutUnavailable = !IslandShortcutRegistration.shared.configure(setting, for: self)
    }

    private func teardown() {
        keyboard = nil
        panel?.allowsKey = false
        controlTower?.close()
        controlTower = nil
        menuBar?.wrappedValue = true
        stopMonitoring()
        pending?.cancel()
        stateSubscription = nil
        decisionSubscription = nil
        selectedPrompt = nil
        tracker = NotchAlertTracker()
        resetProgressNotices()
        turnsVersion = nil
        attention = NotchAttention()
        showingOlder = false
        moreSessions = false
        moreWork = false
        workDetail = false
        page = .sessions
        introducing = false
        placementDeferred = false
        content = NotchContentMetrics()
        mode = .compact
        hovering = false
        geometry = nil
        panel?.orderOut(nil)
        panel?.contentView = nil
        panel = nil
        registerShortcut()
    }

    // MARK: Mode changes

    /// One physical click can reach the wings twice when the silhouette changes
    /// under it (an alert arriving mid-click re-hosts the row); the second
    /// delivery must not undo the first.
    private var lastToggle = Date.distantPast

    func toggle() {
        let now = Date()
        guard now.timeIntervalSince(lastToggle) > 0.35 else { return }
        lastToggle = now
        mode.isExpanded ? dismiss() : expand()
    }

    func expand() {
        guard panel != nil else { return }
        pending?.cancel()
        let roster = NotchSessionRoster(snapshot: stateHolder?.attentionSessionSnapshot, at: Date())
        if case .alert(let alert) = mode, alert.prompt?.resolve(in: roster) != nil {
            selectedPrompt = alert.prompt
        } else if let roster {
            selectedPrompt = roster.rows.compactMap { IslandPrompt($0, in: roster) }.first
        }
        transition(to: .expanded)
        observeRoster()
    }

    func toggleKeyboard() {
        if keyboard != nil { dismiss(); return }
        guard let panel, preferences?.islandPresentationMode == false else { return }
        controlTower?.close()
        page = .sessions
        introducing = false
        expand()
        var cursor = IslandKeyboard()
        if let roster = currentRoster, let row = selectedPrompt?.resolve(in: roster) ?? roster.lead {
            cursor.select(row, in: roster)
        }
        keyboard = cursor
        showingOlder = true
        observeRoster()
        panel.allowsKey = true
        panel.makeKey()
        guard panel.isKeyWindow else { dismiss(); return }
        announceSelection()
    }

    private var currentRoster: NotchSessionRoster? {
        NotchSessionRoster(snapshot: stateHolder?.attentionSessionSnapshot, attention: attention, at: Date())
    }

    private func handle(_ key: IslandKeyboard.Key) {
        guard var cursor = keyboard, mode.isExpanded else { return }
        let action = cursor.handle(key, roster: currentRoster, decisions: decisions)
        keyboard = cursor
        selectedPrompt = cursor.prompt
        switch action {
        case .dismiss: dismiss()
        case .none:
            observeRoster()
            announceSelection()
        case .answer(let prompt, let index):
            answer(prompt, index: index)
        case .open(let reference):
            guard let stateHolder, let daemonService else { return }
            markSeen(reference)
            Task { @MainActor in
                await NotchSessionDestination.navigate(reference, stateHolder: stateHolder, daemonService: daemonService,
                                                       dismiss: dismiss)
            }
        }
    }

    private func announceSelection() {
        guard NSWorkspace.shared.isVoiceOverEnabled, let panel, let cursor = keyboard,
              let roster = currentRoster, let row = roster.rows.first(where: { $0.id == cursor.reference?.sessionID })
        else { return }
        let prompt = cursor.prompt
        let option = prompt?.choices.first(where: { $0.index == cursor.choice })?.label
        let parts = [roster.distinctTitle(row), row.agentType, NotchSessionRoster.state(row)?.sessionWords.label,
                     option ?? prompt?.question]
        NSAccessibility.post(element: panel, notification: .announcementRequested,
                             userInfo: [.announcement: parts.compactMap { $0 }.joined(separator: ". "),
                                        .priority: NSAccessibilityPriorityLevel.high.rawValue])
    }

    /// Back to the resting island (or the hover peek if the pointer is still on it).
    func dismiss() {
        pending?.cancel()
        let wasKeyboard = keyboard != nil
        keyboard = nil
        selectedPrompt = nil
        panel?.allowsKey = false
        transition(to: hovering && !wasKeyboard ? .peek : .compact)
        showingOlder = false
        moreWork = false
        moreSessions = false
        workDetail = false
        page = .sessions
        introducing = false
        if placementDeferred { refreshPlacement() }
        // Release the key window before the next keystroke, even during collapse.
        if let panel, panel.isKeyWindow {
            panel.orderOut(nil)
            panel.orderFrontRegardless()
        }
    }

    func select(_ prompt: IslandPrompt) {
        guard mode.isExpanded, let roster = currentRoster, let row = prompt.resolve(in: roster) else { return }
        keyboard?.select(row, in: roster)
        selectedPrompt = prompt
        observeRoster()
    }

    func answer(_ prompt: IslandPrompt, index: Int) {
        guard let stateHolder, panel != nil, preferences?.islandPresentationMode == false else { return }
        switch mode {
        case .alert(let alert) where !summaryOnly && alert.prompt == prompt: break
        case .expanded where selectedPrompt == prompt: break
        default: return
        }
        let decisionID = UUID().uuidString
        guard let row = decisions.begin(prompt, index: index, snapshot: stateHolder.attentionSessionSnapshot,
                                        decisionID: decisionID) else { return }
        if let instance = prompt.instanceID {
            stateHolder.sendCommand(.promptDecision(sessionId: row.id, promptInstanceId: instance,
                decisionId: decisionID, question: prompt.question, index: index))
            return
        }
        AttentionAnswer.send(index, for: row, question: prompt.question, via: stateHolder)
    }

    private func transition(to next: NotchMode) {
        guard next != mode else { return }
        let opening = next.rank > mode.rank
        withAnimation(Self.animation(opening: opening)) { mode = next }
        // The silhouette changed under a still pointer: re-run hit testing.
        pointerMoved()
    }

    static func animation(opening: Bool) -> Animation? {
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { return .easeInOut(duration: 0.12) }
        return opening ? .spring(response: 0.42, dampingFraction: 0.74) : .spring(response: 0.34, dampingFraction: 0.9)
    }

    private func after(_ seconds: TimeInterval, _ action: @escaping @MainActor (NotchSessionPanel) -> Void) {
        pending?.cancel()
        pending = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self else { return }
            action(self)
        }
    }

    // MARK: Menu bar duties

    private func showHeaderMenu(for event: NSEvent) -> Bool {
        guard let panel, let geometry, let host = panel.contentView else { return false }
        let island = geometry.islandFrame(for: mode, content: content)
        let header = CGRect(x: island.minX, y: island.maxY - geometry.menuBarHeight,
                            width: island.width, height: geometry.menuBarHeight)
        guard header.contains(panel.convertPoint(toScreen: event.locationInWindow)) else { return false }

        // The compact panel never takes key focus. Explicit AppKit targets keep
        // these commands independent of the SwiftUI host's responder chain.
        let menu = NSMenu()
        menu.addItem(withTitle: String(localized: "Browse Sessions with Keyboard"), action: #selector(keyboardFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Control Tower"), action: #selector(showControlTowerFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Open Dashboard"), action: #selector(openDashboardFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Island Settings"), action: #selector(islandSettingsFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Settings…"), action: #selector(openSettingsFromMenu), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: String(localized: "Presentation Mode"), action: #selector(presentFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Hide Session Island"), action: #selector(hideIslandFromMenu), keyEquivalent: "").target = self
        NSMenu.popUpContextMenu(menu, with: event, for: host)
        return true
    }

    // Let AppKit finish tracking the menu before presenting or removing windows.
    @objc private func keyboardFromMenu() { Task { if keyboard == nil { toggleKeyboard() } } }
    @objc private func showControlTowerFromMenu() { Task { showControlTower() } }
    @objc private func openDashboardFromMenu() { Task { openDashboard() } }
    @objc private func openSettingsFromMenu() { Task { openSettings() } }
    @objc private func islandSettingsFromMenu() { Task { showIslandSettings() } }
    @objc private func presentFromMenu() { preferences?.islandPresentationMode = true }
    @objc private func hideIslandFromMenu() { Task { hideIsland() } }

    func hideIsland() {
        preferences?.islandMode = .off
    }

    /// The Control Tower the status item would have opened, hung below the island.
    func showControlTower() {
        guard let panel, let geometry, let host = panel.contentView,
              let stateHolder, let daemonService, let preferences else { return }
        dismiss()
        panel.allowsKey = false
        transition(to: .compact)
        if let controlTower, controlTower.isShown { controlTower.close(); return }
        let controller = NSHostingController(rootView: ControlTowerPanel(sceneOpener: openWindow)
            .environmentObject(stateHolder)
            .environmentObject(daemonService)
            .environmentObject(preferences))
        controller.sizingOptions = .preferredContentSize
        let popover = NSPopover()
        popover.behavior = .transient
        popover.animates = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        popover.contentViewController = controller
        // Like the status item: the panel's buttons need the app to be active.
        NSApp.activate()
        let island = host.convert(panel.convertFromScreen(geometry.islandFrame(for: .compact)), from: nil)
        popover.show(relativeTo: island, of: host, preferredEdge: host.isFlipped ? .maxY : .minY)
        controlTower = popover
    }

    func openDashboard() {
        openScene(id: "dashboard")
    }

    func openSettings() {
        openScene(id: "settings")
    }

    /// The island's own settings, in place of the roster. The pointer never
    /// leaves the island and no window opens.
    func showIslandSettings() {
        guard let panel, preferences?.islandPresentationMode == false else { return }
        controlTower?.close()
        if keyboard != nil {
            keyboard = nil
            panel.allowsKey = false
        }
        selectedPrompt = nil
        introducing = false
        if !mode.isExpanded { transition(to: .expanded) }
        withAnimation(Self.animation(opening: true)) { page = .settings }
        observeRoster()
    }

    func closeIslandSettings() {
        guard page == .settings else { return }
        withAnimation(Self.animation(opening: false)) { page = .sessions }
        observeRoster()
        if placementDeferred { refreshPlacement() }
    }

    /// After onboarding: open the island once, with a card that says what it is,
    /// so the first look at the top of the screen is not a guess.
    func introduce() {
        guard panel != nil, preferences?.islandPresentationMode == false else { return }
        introducing = true
        page = .sessions
        expand()
        // The greeting comes first; a waiting question stays one click away in the list.
        selectedPrompt = nil
        observeRoster()
    }

    var islandPreferences: AppPreferences? { preferences }

    private func openScene(id: String) {
        controlTower?.close()
        dismiss()
        DockVisibilityController.shared.prepareToShowWindow()
        openWindow?(id: id)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: Alerts

    /// The session was opened, so its result is no longer news.
    func markSeen(_ reference: AttentionSessionReference) {
        tracker.markSeen(reference.sessionID)
        attention.unseen.remove(NotchIdentity.session(reference.sessionID))
    }

    @Published private(set) var moreSessions = false
    @Published private(set) var moreWork = false
    private var workCount = 0
    private var workDetail = false

    func toggleSessions() {
        moreSessions.toggle()
        observeRoster()
    }

    func toggleWork() {
        moreWork.toggle()
        observeRoster()
    }

    func updateWorkLayout(count: Int, detail: Bool) {
        guard count != workCount || detail != workDetail else { return }
        workCount = count
        workDetail = detail
        observeRoster()
    }

    func toggleOlder() {
        showingOlder.toggle()
        observeRoster()
    }

    private func observeRoster() {
        guard let stateHolder else { return }
        var next = attention
        if turnsVersion != stateHolder.timelineVersion {
            turnsVersion = stateHolder.timelineVersion
            next.ciReceipts = IslandCiReceipt.current(stateHolder.timelineStore.entries)
            next.turns = NotchTurnEvidence.merge(
                next.turns, with: NotchTurnEvidence.bySession(stateHolder.timelineStore.entries))
            if let rows = stateHolder.attentionSessionSnapshot?.sessions {
                let live = Set(rows.map { NotchIdentity.session($0.id) })
                next.turns = next.turns.filter { live.contains($0.key) }
            }
        }
        let now = Date()
        func roster() -> NotchSessionRoster? {
            NotchSessionRoster(snapshot: stateHolder.attentionSessionSnapshot, attention: next, at: now)
        }
        let alert = tracker.observe(roster(), turns: next.turns, at: now)
        next.unseen = tracker.unseen
        next.lastActive = tracker.lastActive
        if !suspended, preferences?.showIslandProgressNotices == true {
            next.noProgress = progressNotices.observe(snapshot: stateHolder.attentionSessionSnapshot, turns: next.turns, at: now)
        } else {
            next.noProgress = []
        }
        if next != attention { attention = next }
        let current = roster()
        if var cursor = keyboard {
            cursor.reconcile(current)
            if cursor != keyboard {
                keyboard = cursor
                selectedPrompt = cursor.prompt
            }
        }
        var updated = decisions
        updated.reconcile(current)
        if updated != decisions { decisions = updated }
        var metrics = NotchContentMetrics(roster: current, quota: NotchQuotaSummary(state: stateHolder.state),
                                          showingOlder: showingOlder)
        metrics.keyboardMode = keyboard != nil
        metrics.showsRecentWork = mode.isExpanded && page == .sessions && selectedPrompt == nil
            && !introducing && keyboard == nil
        if mode.isExpanded { metrics.answerRows = selectedPrompt == nil ? 0 : 1 }
        metrics.settingsPage = mode.isExpanded && page == .settings
        metrics.introduction = mode.isExpanded && introducing && page == .sessions
        if let geometry {
            metrics.fitLists(bodyLimit: min(NotchIslandGeometry.expandedBodyLimit, geometry.maxHeight - geometry.menuBarHeight),
                             workCount: workCount, moreSessions: moreSessions || showingOlder,
                             moreWork: moreWork, detail: workDetail)
        }
        if metrics != content {
            withAnimation(Self.animation(opening: metrics.expandedBodyHeight > content.expandedBodyHeight)) {
                content = metrics
            }
            pointerMoved()
        }
        guard let alert else {
            // The session an alert speaks for left the roster, or was answered elsewhere.
            if case .alert(let shown) = mode, !shown.stillHolds(in: current) {
                transition(to: hovering ? .peek : .compact)
            }
            return
        }
        // The open list already shows the change.
        guard !mode.isExpanded else { return }
        if case .alert(let shown) = mode, shown.stillHolds(in: current),
           hovering || shown.kind == .needsYou { return }
        if summaryOnly {
            transition(to: .peek)
            if !hovering {
                after(6) { controller in
                    if controller.mode == .peek && !controller.hovering { controller.transition(to: .compact) }
                }
            }
            return
        }
        transition(to: .alert(alert))
        if !hovering { scheduleAlertEnd(alert, after: alert.lifetime) }
    }

    private func scheduleAlertEnd(_ alert: NotchAlert, after seconds: TimeInterval) {
        after(seconds) { controller in
            guard case .alert(let shown) = controller.mode, shown.id == alert.id else { return }
            controller.transition(to: controller.hovering ? .peek : .compact)
        }
    }

    // MARK: Pointer

    private func startMonitoring() {
        stopMonitoring()
        let moved: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged]
        if let global = NSEvent.addGlobalMonitorForEvents(matching: moved, handler: { [weak self] _ in
            MainActor.assumeIsolated { self?.pointerMoved() }
        }) { monitors.append(global) }
        if let local = NSEvent.addLocalMonitorForEvents(matching: moved, handler: { [weak self] event in
            MainActor.assumeIsolated { self?.pointerMoved() }
            return event
        }) { monitors.append(local) }
        let clicks: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        if let outside = NSEvent.addGlobalMonitorForEvents(matching: clicks, handler: { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.mode != .compact, !self.hovering else { return }
                self.dismiss()
            }
        }) { monitors.append(outside) }
    }

    private func stopMonitoring() {
        monitors.forEach(NSEvent.removeMonitor)
        monitors = []
    }

    private func pointerMoved() {
        guard let geometry, let panel else { return }
        let inside = geometry.hitFrame(for: mode, content: content).contains(NSEvent.mouseLocation)
        if panel.ignoresMouseEvents == inside { panel.ignoresMouseEvents = !inside }
        guard inside != hovering else { return }
        hovering = inside
        inside ? pointerEntered() : pointerExited()
    }

    private func pointerEntered() {
        switch mode {
        case .compact:
            // Long enough that a pointer crossing the menu bar to a menu does not open it.
            after(0.25) { controller in
                guard controller.hovering, controller.mode == .compact else { return }
                controller.transition(to: .peek)
            }
        case .alert, .expanded, .peek:
            // Hold the current surface while it is being read.
            pending?.cancel()
        }
    }

    private func pointerExited() {
        switch mode {
        case .compact:
            pending?.cancel()
        case .peek:
            after(0.2) { controller in
                guard !controller.hovering, controller.mode == .peek else { return }
                controller.transition(to: .compact)
            }
        case .alert(let alert):
            scheduleAlertEnd(alert, after: 1.4)
        case .expanded:
            // A settings page or the introduction is read, not glanced at:
            // only a click elsewhere closes them.
            guard keyboard == nil, page == .sessions, !introducing else { return }
            after(0.7) { controller in
                guard !controller.hovering, controller.mode.isExpanded else { return }
                controller.dismiss()
            }
        }
    }
}

private extension NotchMode {
    /// Openness order; a transition to a larger rank springs open, the rest settle.
    var rank: Int {
        switch self {
        case .compact: 0
        case .peek: 1
        case .alert: 2
        case .expanded: 3
        }
    }
}

/// AgentDeck is almost never the active app when the island is clicked; without
/// first-mouse the first click only "focuses" the panel and is lost.
private final class NotchHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class NotchIslandWindow: NSPanel {
    var onCancel: (() -> Void)?
    var onResignKey: (() -> Void)?
    var onContextClick: ((NSEvent) -> Bool)?
    var onKeyboard: ((IslandKeyboard.Key) -> Void)?
    /// Pointer browsing never takes key status.
    var allowsKey = false
    override var canBecomeKey: Bool { allowsKey }
    override var canBecomeMain: Bool { false }
    override func sendEvent(_ event: NSEvent) {
        if event.type == .keyDown, allowsKey, isKeyWindow, let key = IslandKeyboard.Key(event: event) {
            if (firstResponder as? NSTextInputClient)?.hasMarkedText() == true {
                super.sendEvent(event)
                return
            }
            if !event.isARepeat { onKeyboard?(key) }
            return
        }
        let isContextClick = event.type == .rightMouseDown
            || (event.type == .leftMouseDown && event.modifierFlags.contains(.control))
        if isContextClick, onContextClick?(event) == true { return }
        super.sendEvent(event)
    }
    override func cancelOperation(_ sender: Any?) { onCancel?() }
    override func resignKey() {
        super.resignKey()
        onResignKey?()
    }
}
#endif
