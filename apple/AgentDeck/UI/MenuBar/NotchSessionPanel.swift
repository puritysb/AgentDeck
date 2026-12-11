#if os(macOS)
import AppKit
import Combine
import SwiftUI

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
    @Published private(set) var showingOlder = false
    // Keep this binding after the label disappears so the menu can return.
    private var menuBar: Binding<Bool>?

    var expanded: Bool { mode.isExpanded }

    private var panel: NotchIslandWindow?
    private var monitors: [Any] = []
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
        preferences.$islandMode.combineLatest(preferences.$islandDisplayID)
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
        panel.onCancel = { [weak self] in self?.dismiss() }
        panel.onResignKey = { [weak self] in
            guard let self, self.mode.isExpanded, !self.hovering else { return }
            self.dismiss()
        }
        self.panel = panel
        panel.orderFrontRegardless()
        menuBar?.wrappedValue = false
        startMonitoring()
        pointerMoved()
        // A turn's closing row can arrive after the state change it explains.
        stateSubscription = stateHolder.$state.map { _ in () }
            .merge(with: stateHolder.$timelineVersion.map { _ in () })
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.observeRoster() }
    }

    private static func placement(_ preferences: AppPreferences) -> NotchIslandGeometry? {
        guard preferences.islandMode != .off else { return nil }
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

    private func teardown() {
        controlTower?.close()
        controlTower = nil
        menuBar?.wrappedValue = true
        stopMonitoring()
        pending?.cancel()
        stateSubscription = nil
        tracker = NotchAlertTracker()
        resetProgressNotices()
        turnsVersion = nil
        attention = NotchAttention()
        showingOlder = false
        content = NotchContentMetrics()
        mode = .compact
        hovering = false
        geometry = nil
        panel?.orderOut(nil)
        panel?.contentView = nil
        panel = nil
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
        transition(to: .expanded)
        panel?.allowsKey = true
        panel?.makeKey()
    }

    /// Back to the resting island (or the hover peek if the pointer is still on it).
    func dismiss() {
        pending?.cancel()
        panel?.allowsKey = false
        transition(to: hovering ? .peek : .compact)
        showingOlder = false
        // A key non-activating panel keeps receiving keystrokes meant for the
        // frontmost app. Give the key status back once the island has settled;
        // re-ordering is the only way a panel can drop it without a successor.
        Task { @MainActor [weak panel] in
            try? await Task.sleep(for: .milliseconds(380))
            guard let panel, panel.isKeyWindow, !panel.allowsKey else { return }
            panel.orderOut(nil)
            panel.orderFrontRegardless()
        }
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
        menu.addItem(withTitle: String(localized: "Control Tower"), action: #selector(showControlTowerFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Open Dashboard"), action: #selector(openDashboardFromMenu), keyEquivalent: "").target = self
        menu.addItem(withTitle: String(localized: "Settings…"), action: #selector(openSettingsFromMenu), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: String(localized: "Hide Session Island"), action: #selector(hideIslandFromMenu), keyEquivalent: "").target = self
        NSMenu.popUpContextMenu(menu, with: event, for: host)
        return true
    }

    // Let AppKit finish tracking the menu before presenting or removing windows.
    @objc private func showControlTowerFromMenu() { Task { showControlTower() } }
    @objc private func openDashboardFromMenu() { Task { openDashboard() } }
    @objc private func openSettingsFromMenu() { Task { openSettings() } }
    @objc private func hideIslandFromMenu() { Task { hideIsland() } }

    func hideIsland() {
        preferences?.islandMode = .off
    }

    /// The Control Tower the status item would have opened, hung below the island.
    func showControlTower() {
        guard let panel, let geometry, let host = panel.contentView,
              let stateHolder, let daemonService, let preferences else { return }
        pending?.cancel()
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

    func toggleOlder() {
        showingOlder.toggle()
        observeRoster()
    }

    private func observeRoster() {
        guard let stateHolder else { return }
        var next = attention
        if turnsVersion != stateHolder.timelineVersion {
            turnsVersion = stateHolder.timelineVersion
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
        let metrics = NotchContentMetrics(roster: current, quota: NotchQuotaSummary(state: stateHolder.state),
                                          showingOlder: showingOlder)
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
    /// Only the expanded island takes keyboard focus (for Escape).
    var allowsKey = false
    override var canBecomeKey: Bool { allowsKey }
    override var canBecomeMain: Bool { false }
    override func sendEvent(_ event: NSEvent) {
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
