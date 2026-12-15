import Foundation
import Metal
import SwiftUI
import UniformTypeIdentifiers

#if os(macOS)
import AppKit
#endif

final class AppPreferences: ObservableObject, @unchecked Sendable {
    static let shared = AppPreferences()

    /// Tri-state consent for Claude Code hook auto-install. App Store review
    /// guideline 2.5.2 forbids silently modifying user files outside the
    /// sandbox — we gate `HookInstaller` on `.accepted` and surface the
    /// choice in Settings. `.unknown` is the default so first-launch does
    /// nothing until the user explicitly opts in.
    enum HookInstallConsent: String, Codable, CaseIterable {
        case unknown
        case accepted
        case declined
    }

    /// Claude status-line relay policy, mirroring the CLI installers'
    /// `StatuslinePolicy`: `auto` wraps a status line the user already has,
    /// `on` installs the relay even without one (Claude Code then hides its
    /// footer hints — the user's explicit choice), `off` removes it.
    enum StatuslineRelayPolicy: String, Codable, CaseIterable {
        case auto
        case on
        case off
    }

    enum DashboardType: String, CaseIterable, Identifiable {
        case standard
        case aquarium3D = "aquarium3d"
        var id: String { rawValue }
        var title: String {
            switch self {
            case .standard: "Pixel Aquarium"
            case .aquarium3D: "Living Aquarium"
            }
        }
        var detail: String {
            switch self {
            case .standard: "Follow live sessions in a retro pixel aquarium."
            case .aquarium3D: "Watch your sessions in 3D. Small fish are decorative."
            }
        }
        static func initial(stored: String?, returning: Bool, supportsLiving: () -> Bool) -> Self {
            if let stored { return Self(rawValue: stored) ?? .standard }
            return !returning && supportsLiving() ? .aquarium3D : .standard
        }

        static var available: [Self] {
            if #available(iOS 18.0, macOS 15.0, *) { return allCases }
            return [.standard]
        }
    }
    @Published var dashboardType: DashboardType {
        didSet { defaults.set(dashboardType.rawValue, forKey: "prefs.dashboardType") }
    }
    var effectiveDashboardType: DashboardType {
        DashboardType.available.contains(dashboardType) ? dashboardType : .standard
    }

    enum MenuBarIconStyle: String, CaseIterable, Identifiable {
        case status
        case app
        case minimal

        var id: String { rawValue }

        var title: String {
            switch self {
            case .status: return "Status"
            case .app: return "App"
            case .minimal: return "Minimal"
            }
        }
    }

    /// Default daemon hub port. 9120 is the documented well-known port; users
    /// can override when it's already held by something outside this app's
    /// control (e.g. a lingering `agentdeck daemon` Node CLI process).
    static let defaultDaemonPort: Int = 9120

    @Published var daemonPort: Int {
        didSet {
            let clamped = Self.clampPort(daemonPort)
            if clamped != daemonPort {
                daemonPort = clamped  // triggers didSet again with valid value
                return
            }
            defaults.set(daemonPort, forKey: Keys.daemonPort)
        }
    }

    /// Enterprise network posture for the in-process daemon (roadmap item 12;
    /// Node analog: `daemon start --loopback` / AGENTDECK_LOOPBACK_ONLY). Bind
    /// 127.0.0.1 only and emit nothing onto the LAN — no Bonjour advertisement,
    /// no device-module network traffic. Applied on the next daemon (re)start;
    /// the Settings toggle restarts the daemon on change.
    @Published var daemonLoopbackOnly: Bool {
        didSet { defaults.set(daemonLoopbackOnly, forKey: Keys.daemonLoopbackOnly) }
    }
    /// Node analog: `daemon start --local` — no device modules at all (serial
    /// included). Independent of `daemonLoopbackOnly`; the two compose.
    @Published var daemonNoDeviceModules: Bool {
        didSet { defaults.set(daemonNoDeviceModules, forKey: Keys.daemonNoDeviceModules) }
    }

    @Published var openDashboardOnLaunch: Bool {
        didSet { defaults.set(openDashboardOnLaunch, forKey: Keys.openDashboardOnLaunch) }
    }
    #if os(macOS)
    @Published var islandMode: SessionIslandMode {
        didSet {
            defaults.set(islandMode.rawValue, forKey: Keys.islandMode)
            defaults.set(islandMode != .off, forKey: Keys.showNotchSummary)
        }
    }
    /// An empty ID follows the system main display, even when focus moves.
    @Published var islandDisplayID: String {
        didSet { defaults.set(islandDisplayID, forKey: Keys.islandDisplayID) }
    }
    @Published var islandShortcut: IslandShortcut {
        didSet { defaults.set(islandShortcut.rawValue, forKey: Keys.islandShortcut) }
    }
    @Published var islandShortcutUnavailable = false
    @Published var islandSummaryOnly: Bool {
        didSet { defaults.set(islandSummaryOnly, forKey: Keys.islandSummaryOnly) }
    }
    @Published var islandPresentationMode: Bool {
        didSet { defaults.set(islandPresentationMode, forKey: Keys.islandPresentationMode) }
    }
    @Published var showIslandProgressNotices: Bool {
        didSet { defaults.set(showIslandProgressNotices, forKey: Keys.showIslandProgressNotices) }
    }
    var showNotchSummary: Bool { islandMode != .off }
    @Published var playPermissionWaitSound: Bool {
        didSet { defaults.set(playPermissionWaitSound, forKey: Keys.playPermissionWaitSound) }
    }
    #endif
    @Published var menuBarIconStyle: MenuBarIconStyle {
        didSet { defaults.set(menuBarIconStyle.rawValue, forKey: Keys.menuBarIconStyle) }
    }
    /// "Menu bar only" — hide the Dock icon while no AgentDeck window is open
    /// (issue #221). Applied at runtime by `DockVisibilityController`; see that
    /// file for why this is not a permanent `.accessory` policy and not an
    /// Info.plist `LSUIElement`. Default off — existing behavior unchanged.
    @Published var menuBarOnlyMode: Bool {
        didSet { defaults.set(menuBarOnlyMode, forKey: Keys.menuBarOnlyMode) }
    }
    @Published var showSessionList: Bool {
        didSet { defaults.set(showSessionList, forKey: Keys.showSessionList) }
    }
    @Published var showTankStatus: Bool {
        didSet { defaults.set(showTankStatus, forKey: Keys.showTankStatus) }
    }
    @Published var showDeviceDiagnostic: Bool {
        didSet { defaults.set(showDeviceDiagnostic, forKey: Keys.showDeviceDiagnostic) }
    }
    @Published var showTimeline: Bool {
        didSet { defaults.set(showTimeline, forKey: Keys.showTimeline) }
    }
    @Published var showSettingsButton: Bool {
        didSet { defaults.set(showSettingsButton, forKey: Keys.showSettingsButton) }
    }
    @Published var showOpenClawSection: Bool {
        didSet { defaults.set(showOpenClawSection, forKey: Keys.showOpenClawSection) }
    }
    @Published var showMLXSection: Bool {
        didSet { defaults.set(showMLXSection, forKey: Keys.showMLXSection) }
    }
    @Published var showOllamaSection: Bool {
        didSet { defaults.set(showOllamaSection, forKey: Keys.showOllamaSection) }
    }
    @Published var showAntigravitySection: Bool {
        didSet { defaults.set(showAntigravitySection, forKey: Keys.showAntigravitySection) }
    }
    @Published var showSubscriptionsSection: Bool {
        didSet { defaults.set(showSubscriptionsSection, forKey: Keys.showSubscriptionsSection) }
    }

    /// APME judge backend selected by the user in Settings. Default is
    /// `foundationModels` (on-device, zero cost, macOS 26+). The didSet
    /// mirrors the choice into `~/.agentdeck/settings.json` so the Node
    /// bridge + Swift daemon share a single source of truth. Per
    /// feedback_cost_sensitive_defaults memory, switching to `.api` is a
    /// paid opt-in — the Settings UI surfaces that before accepting.
    @Published var apmeJudgeBackend: String {
        didSet {
            let oldScope = ApmeAPIKeyStorage.scope(backend: oldValue, endpoint: apmeJudgeEndpoint)
            let newScope = ApmeAPIKeyStorage.scope(backend: apmeJudgeBackend, endpoint: apmeJudgeEndpoint)
            resetApmeJudgeSelectionIfNeeded(from: oldScope, to: newScope)
            defaults.set(apmeJudgeBackend, forKey: Keys.apmeJudgeBackend)
            writeApmeJudgeConfigToSettingsJson()
        }
    }

    /// OpenAI-compatible judge endpoint (Ollama / OpenRouter / LM Studio / …).
    /// Mirrored into `apme.judge.endpoint`. Only meaningful when
    /// `apmeJudgeBackend == "openai"`.
    @Published var apmeJudgeEndpoint: String {
        didSet {
            let oldScope = ApmeAPIKeyStorage.scope(backend: apmeJudgeBackend, endpoint: oldValue)
            let newScope = ApmeAPIKeyStorage.scope(backend: apmeJudgeBackend, endpoint: apmeJudgeEndpoint)
            resetApmeJudgeSelectionIfNeeded(from: oldScope, to: newScope)
            defaults.set(apmeJudgeEndpoint, forKey: Keys.apmeJudgeEndpoint)
            writeApmeJudgeConfigToSettingsJson()
        }
    }

    /// Model id for the openai/api backend. Mirrored into `apme.judge.model`.
    @Published var apmeJudgeModel: String {
        didSet {
            defaults.set(apmeJudgeModel, forKey: Keys.apmeJudgeModel)
            if !resettingApmeJudgeSelection { writeApmeJudgeConfigToSettingsJson() }
        }
    }

    /// Remote judge credentials use the device-local Keychain in shipped apps.
    /// Unsandboxed developer builds retain the private CLI profile contract.
    @Published var apmeJudgeCredentialNotice = ""
    private var resettingApmeJudgeSelection = false

    private func resetApmeJudgeSelectionIfNeeded(from oldScope: String?, to newScope: String?) {
        guard oldScope != newScope else { return }
        resettingApmeJudgeSelection = true
        apmeJudgeApiKey = ""
        apmeJudgeModel = ""
        resettingApmeJudgeSelection = false
    }
    @Published var apmeJudgeApiKey: String {
        didSet {
            guard !resettingApmeJudgeSelection else { return }
            do {
                try apmeCredentialProfile.save(apmeJudgeApiKey, backend: apmeJudgeBackend,
                                               endpoint: apmeJudgeEndpoint, model: apmeJudgeModel)
                apmeJudgeCredentialNotice = ""
            } catch {
                apmeJudgeCredentialNotice = "Could not finish saving the API key and judge settings. Unlock this device and try again."
            }
        }
    }

    /// Backend selector for the timeline `chat_end` LLM summary path.
    /// Values: `auto` (Apple Intelligence → MLX → Ollama → heuristic),
    /// `appleIntelligence` (FoundationModels only → heuristic),
    /// `mlx` (local MLX server only → heuristic),
    /// `heuristic` (no LLM call). Default is `auto` so cost-free backends are
    /// tried first; an explicit pick short-circuits to that backend's tier.
    @Published var timelineSummaryProvider: String {
        didSet {
            defaults.set(timelineSummaryProvider, forKey: Keys.timelineSummaryProvider)
            writeTimelineSummaryProviderToSettingsJson(timelineSummaryProvider)
        }
    }

    /// Master toggle for dimming downstream dashboard devices (Pixoo, D200H,
    /// ESP32) when the host Mac display sleeps/locks. Mirrored into
    /// settings.json `displaySleepDim` so the in-process daemon resolves the
    /// instruction it broadcasts. Defaults reproduce legacy behavior
    /// (enabled + full-off). The three properties share one writer.
    @Published var displaySleepDimEnabled: Bool {
        didSet {
            defaults.set(displaySleepDimEnabled, forKey: Keys.displaySleepDimEnabled)
            writeDisplaySleepDimToSettingsJson()
        }
    }

    /// `off` ⇒ devices go dark (brightness 0); `min` ⇒ devices dim to
    /// `displaySleepDimLevel`. Only meaningful when `displaySleepDimEnabled`.
    @Published var displaySleepDimMode: String {
        didSet {
            defaults.set(displaySleepDimMode, forKey: Keys.displaySleepDimMode)
            writeDisplaySleepDimToSettingsJson()
        }
    }

    /// Minimum-brightness percent (1-100) applied when mode is `min`.
    @Published var displaySleepDimLevel: Int {
        didSet {
            defaults.set(displaySleepDimLevel, forKey: Keys.displaySleepDimLevel)
            writeDisplaySleepDimToSettingsJson()
        }
    }

    @Published private(set) var antigravityAccessEnabled: Bool
    @Published private(set) var antigravitySelectedPath: String?

    /// `~/.codex` directory access, granted by the user via NSOpenPanel so the
    /// sandboxed App Store build can read Codex's own local usage data
    /// (`auth.json` subscription expiry + `sessions/.../rollout-*.jsonl`
    /// rate-limit snapshots). Same posture as the Antigravity DB picker — a
    /// user-selected security-scoped bookmark, no `~`-relative entitlement.
    @Published private(set) var codexUsageAccessEnabled: Bool
    @Published private(set) var codexUsageSelectedPath: String?
    /// Kiro observation needs `~/.kiro`, which the sandbox does not reach on a
    /// home-relative path. Same user-granted bookmark shape as Codex above.
    @Published private(set) var kiroAccessEnabled: Bool
    @Published private(set) var kiroSelectedPath: String?

    /// User's current consent state for writing to `~/.claude/settings.local.json`.
    /// `.unknown` on fresh install → HookInstaller no-ops until user opts in.
    @Published var hookInstallConsent: HookInstallConsent {
        didSet { defaults.set(hookInstallConsent.rawValue, forKey: Keys.hookInstallConsent) }
    }

    /// Whether the hook JSON has actually been written to disk. Distinct from
    /// `hookInstallConsent` so the app can remember install state even if the
    /// user later revokes the bookmark or switches to `.declined`.
    @Published var hooksInstalled: Bool {
        didSet { defaults.set(hooksInstalled, forKey: Keys.hooksInstalled) }
    }

    /// Settings → Claude Code → status-line relay. `HookInstaller` applies it
    /// on every `installIfNeeded()`; `.auto` is the default.
    @Published var statuslineRelayPolicy: StatuslineRelayPolicy {
        didSet { defaults.set(statuslineRelayPolicy.rawValue, forKey: Keys.statuslineRelayPolicy) }
    }

    /// Tri-state consent for editing `~/.codex/config.toml`. Mirrors the
    /// Claude `hookInstallConsent` pattern — `.unknown` on fresh install →
    /// `CodexConfigInstaller` no-ops until the user opts in via Settings.
    @Published var codexConfigConsent: HookInstallConsent {
        didSet { defaults.set(codexConfigConsent.rawValue, forKey: Keys.codexConfigConsent) }
    }

    /// Whether AgentDeck's fenced block has actually been written into
    /// `~/.codex/config.toml`. Distinct from `codexConfigConsent` so the
    /// app can remember install state even after revocation.
    @Published var codexConfigInstalled: Bool {
        didSet { defaults.set(codexConfigInstalled, forKey: Keys.codexConfigInstalled) }
    }

    /// Whether that block also carries the Codex device-approval hold, as of
    /// the last install pass (`CodexConfigInstaller.hasApprovalHold`). The
    /// file is the record; this only remembers what the last pass found.
    @Published var codexApprovalsInstalled: Bool {
        didSet { defaults.set(codexApprovalsInstalled, forKey: Keys.codexApprovalsInstalled) }
    }

    /// Live setup feedback; recomputed on every attempt rather than persisted.
    @Published var codexConfigError: String? = nil

    /// First-launch tracking for the Device Preview window. Flips to `true`
    /// the first time the user opens the window so the empty-state banner
    /// can stop nudging them. Pure local flag — not mirrored to
    /// settings.json, no bridge coupling.
    @Published var hasSeenDevicePreview: Bool {
        didSet { defaults.set(hasSeenDevicePreview, forKey: Keys.hasSeenDevicePreview) }
    }

    /// First-launch tracking for the Monitor empty-state onboarding card.
    /// Flips to `true` the first time the user dismisses the overlay so
    /// returning users aren't re-nudged once they know how to launch a
    /// session or preview devices. Pure local flag.
    @Published var hasSeenMonitorEmptyGuide: Bool {
        didSet { defaults.set(hasSeenMonitorEmptyGuide, forKey: Keys.hasSeenMonitorEmptyGuide) }
    }

    /// One-shot guard for the first-launch notification permission prompt.
    /// Flips to `true` as soon as we either show the system authorization
    /// dialog or record a "Not Now" decline, so the explanatory NSAlert
    /// never fires twice. Settings exposes a "Request Again" affordance
    /// that clears it for users who want to revisit the choice.
    @Published var hasRequestedNotifications: Bool {
        didSet { defaults.set(hasRequestedNotifications, forKey: Keys.hasRequestedNotifications) }
    }

    /// First-run onboarding tracking. Flips to `true` when the user
    /// completes or skips the guided setup (macOS) /
    /// full-screen flow (iOS). Pure local flag; not mirrored to
    /// settings.json. Apple's App Store review guidelines expect a
    /// clear first-run orientation pass for non-developer consumers,
    /// so this gates the educational flow before the dashboard.
    @Published var hasSeenOnboarding: Bool {
        didSet { defaults.set(hasSeenOnboarding, forKey: Keys.hasSeenOnboarding) }
    }

    /// nil is a pre-guided-setup installation; [] is an explicit skip.
    @Published var onboardingAgents: [String]? {
        didSet { defaults.set(onboardingAgents, forKey: "prefs.onboardingAgents") }
    }

    var hasConfiguredObservation: Bool {
        hooksInstalled || codexConfigInstalled || openCodeMonitoringEnabled || kiroAccessEnabled
    }

    /// Opt-in OpenCode server monitoring (Settings → Integrations). Default
    /// OFF — while disabled the daemon makes ZERO OpenCode probes. When on,
    /// OpenCodeObserver connects to a user-run `opencode serve` (user URL /
    /// default port 4096 / explicit `--port` in argv) as a read-only SSE
    /// client. Same "user-enabled local client to the user's own server"
    /// posture as the OpenClaw Gateway.
    @Published var openCodeMonitoringEnabled: Bool {
        didSet { defaults.set(openCodeMonitoringEnabled, forKey: Keys.openCodeMonitoringEnabled) }
    }

    /// Base URL OpenCodeObserver probes first. User-editable in Settings.
    @Published var openCodeServerURL: String {
        didSet { defaults.set(openCodeServerURL, forKey: Keys.openCodeServerURL) }
    }

    private let defaults: UserDefaults
    private let apmeCredentialProfile: ApmeCredentialProfile

    init(defaults: UserDefaults = .standard,
         apmeKeyStorage: ApmeAPIKeyStorage? = .current,
         apmeSettingsURL: URL? = ApmeCredentialProfile.currentURL) {
        self.defaults = defaults
        self.apmeCredentialProfile = ApmeCredentialProfile(defaults: defaults, storage: apmeKeyStorage, url: apmeSettingsURL)
        let initialDashboard = DashboardType.initial(
            stored: defaults.string(forKey: "prefs.dashboardType"),
            returning: defaults.object(forKey: Keys.hasSeenOnboarding) != nil
        ) {
            DashboardType.available.contains(.aquarium3D)
                && MTLCreateSystemDefaultDevice()?.supportsFamily(.apple7) == true
        }
        self.dashboardType = initialDashboard
        // Keep the initial selection when onboarding completes without touching the picker.
        if defaults.object(forKey: "prefs.dashboardType") == nil {
            defaults.set(initialDashboard.rawValue, forKey: "prefs.dashboardType")
        }
        let storedPort = defaults.object(forKey: Keys.daemonPort) as? Int
        self.daemonPort = Self.clampPort(storedPort ?? Self.defaultDaemonPort)
        self.daemonLoopbackOnly = defaults.object(forKey: Keys.daemonLoopbackOnly) as? Bool ?? false
        self.daemonNoDeviceModules = defaults.object(forKey: Keys.daemonNoDeviceModules) as? Bool ?? false
        self.openDashboardOnLaunch = defaults.object(forKey: Keys.openDashboardOnLaunch) as? Bool ?? true
        #if os(macOS)
        let legacyEnabled = defaults.object(forKey: Keys.showNotchSummary) as? Bool ?? true
        self.islandMode = SessionIslandMode(rawValue: defaults.string(forKey: Keys.islandMode) ?? "")
            ?? (legacyEnabled ? .automatic : .off)
        self.islandDisplayID = defaults.string(forKey: Keys.islandDisplayID) ?? ""
        self.islandShortcut = IslandShortcut(rawValue: defaults.string(forKey: Keys.islandShortcut) ?? "") ?? .off
        self.islandSummaryOnly = defaults.bool(forKey: Keys.islandSummaryOnly)
        self.islandPresentationMode = defaults.bool(forKey: Keys.islandPresentationMode)
        self.showIslandProgressNotices = defaults.bool(forKey: Keys.showIslandProgressNotices)
        self.playPermissionWaitSound = defaults.bool(forKey: Keys.playPermissionWaitSound)
        #endif
        self.menuBarIconStyle = MenuBarIconStyle(rawValue: defaults.string(forKey: Keys.menuBarIconStyle) ?? "") ?? .status
        self.menuBarOnlyMode = defaults.object(forKey: Keys.menuBarOnlyMode) as? Bool ?? false
        self.showSessionList = defaults.object(forKey: Keys.showSessionList) as? Bool ?? true
        self.showTankStatus = defaults.object(forKey: Keys.showTankStatus) as? Bool ?? true
        self.showDeviceDiagnostic = defaults.object(forKey: Keys.showDeviceDiagnostic) as? Bool ?? true
        self.showTimeline = defaults.object(forKey: Keys.showTimeline) as? Bool ?? true
        self.showSettingsButton = defaults.object(forKey: Keys.showSettingsButton) as? Bool ?? true
        self.showOpenClawSection = defaults.object(forKey: Keys.showOpenClawSection) as? Bool ?? true
        self.showMLXSection = defaults.object(forKey: Keys.showMLXSection) as? Bool ?? true
        self.showOllamaSection = defaults.object(forKey: Keys.showOllamaSection) as? Bool ?? true
        self.showAntigravitySection = defaults.object(forKey: Keys.showAntigravitySection) as? Bool ?? false
        self.showSubscriptionsSection = defaults.object(forKey: Keys.showSubscriptionsSection) as? Bool ?? true
        self.antigravitySelectedPath = defaults.string(forKey: Keys.antigravitySelectedPath)
        self.antigravityAccessEnabled = defaults.data(forKey: Keys.antigravityBookmark) != nil
        self.codexUsageSelectedPath = defaults.string(forKey: Keys.codexUsagePath)
        self.codexUsageAccessEnabled = defaults.data(forKey: Keys.codexUsageBookmark) != nil
        self.kiroSelectedPath = defaults.string(forKey: Keys.kiroPath)
        self.kiroAccessEnabled = defaults.data(forKey: Keys.kiroBookmark) != nil
        self.apmeJudgeBackend = defaults.string(forKey: Keys.apmeJudgeBackend) ?? "foundationModels"
        self.apmeJudgeEndpoint = defaults.string(forKey: Keys.apmeJudgeEndpoint) ?? ""
        self.apmeJudgeModel = defaults.string(forKey: Keys.apmeJudgeModel) ?? ""
        self.apmeJudgeApiKey = ""
        self.timelineSummaryProvider = defaults.string(forKey: Keys.timelineSummaryProvider) ?? "auto"
        self.displaySleepDimEnabled = defaults.object(forKey: Keys.displaySleepDimEnabled) as? Bool ?? true
        self.displaySleepDimMode = defaults.string(forKey: Keys.displaySleepDimMode) ?? "off"
        self.displaySleepDimLevel = defaults.object(forKey: Keys.displaySleepDimLevel) as? Int ?? 10
        self.hookInstallConsent = HookInstallConsent(rawValue: defaults.string(forKey: Keys.hookInstallConsent) ?? "") ?? .unknown
        self.hooksInstalled = defaults.object(forKey: Keys.hooksInstalled) as? Bool ?? false
        self.statuslineRelayPolicy = StatuslineRelayPolicy(rawValue: defaults.string(forKey: Keys.statuslineRelayPolicy) ?? "") ?? .auto
        self.codexConfigConsent = HookInstallConsent(rawValue: defaults.string(forKey: Keys.codexConfigConsent) ?? "") ?? .unknown
        self.codexConfigInstalled = defaults.object(forKey: Keys.codexConfigInstalled) as? Bool ?? false
        self.codexApprovalsInstalled = defaults.object(forKey: Keys.codexApprovalsInstalled) as? Bool ?? false
        self.hasSeenDevicePreview = defaults.object(forKey: Keys.hasSeenDevicePreview) as? Bool ?? false
        self.hasSeenMonitorEmptyGuide = defaults.object(forKey: Keys.hasSeenMonitorEmptyGuide) as? Bool ?? false
        self.hasRequestedNotifications = defaults.object(forKey: Keys.hasRequestedNotifications) as? Bool ?? false
        self.onboardingAgents = defaults.stringArray(forKey: "prefs.onboardingAgents")
        self.hasSeenOnboarding = defaults.object(forKey: Keys.hasSeenOnboarding) as? Bool ?? false
        self.openCodeMonitoringEnabled = defaults.object(forKey: Keys.openCodeMonitoringEnabled) as? Bool ?? false
        self.openCodeServerURL = defaults.string(forKey: Keys.openCodeServerURL) ?? "http://127.0.0.1:4096"
        do {
            let key = try apmeCredentialProfile.migrate()
            self.apmeJudgeApiKey = apmeCredentialProfile.keyForDisplay(
                key, backend: apmeJudgeBackend, endpoint: apmeJudgeEndpoint)
        }
        catch { self.apmeJudgeCredentialNotice = "The API key could not be loaded or migrated. Unlock this device and try again." }
    }

    /// Merge the new backend choice into settings.json without clobbering
    /// other keys. Writes atomically so a crashed write doesn't leave the
    /// file half-parsed. The path resolves via AgentDeckPaths so signed
    /// builds land in the App Store sandbox container.
    private func writeApmeJudgeConfigToSettingsJson() {
        do {
            try apmeCredentialProfile.writeConfiguration(key: apmeJudgeApiKey, backend: apmeJudgeBackend,
                                                         endpoint: apmeJudgeEndpoint, model: apmeJudgeModel)
        } catch { apmeJudgeCredentialNotice = "Judge settings could not be saved. Try again." }
    }

    /// Mirror the timeline-summary backend selection into settings.json.
    /// Lives under `timeline.summary.provider` so it doesn't collide with
    /// the APME judge backend (under `apme.judge.backend`). Same atomic-write
    /// + clobber-resistant merge as `writeApmeJudgeBackendToSettingsJson`.
    private func writeTimelineSummaryProviderToSettingsJson(_ provider: String) {
        #if os(macOS)
        let url = AgentDeckPaths.settingsJson

        var root: [String: Any] = [:]
        if let data = try? Data(contentsOf: url),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            root = parsed
        }

        var timeline = (root["timeline"] as? [String: Any]) ?? [:]
        var summary = (timeline["summary"] as? [String: Any]) ?? [:]
        summary["provider"] = provider
        timeline["summary"] = summary
        root["timeline"] = timeline

        guard let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? out.write(to: url, options: [.atomic])
        #endif
    }

    /// Mirror the display-sleep dim setting into settings.json under
    /// `displaySleepDim`. Writes all three sub-fields together (they share one
    /// JSON object) using the same clobber-resistant atomic merge as the other
    /// writers, then posts `.displaySettingsChanged` so the in-process daemon
    /// refreshes its cache and re-broadcasts live if the display is asleep.
    private func writeDisplaySleepDimToSettingsJson() {
        #if os(macOS)
        let url = AgentDeckPaths.settingsJson

        var root: [String: Any] = [:]
        if let data = try? Data(contentsOf: url),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            root = parsed
        }

        root["displaySleepDim"] = [
            "enabled": displaySleepDimEnabled,
            "mode": displaySleepDimMode == "min" ? "min" : "off",
            "level": max(1, min(100, displaySleepDimLevel)),
        ]

        guard let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted, .sortedKeys]) else { return }
        try? out.write(to: url, options: [.atomic])
        NotificationCenter.default.post(name: .displaySettingsChanged, object: nil)
        #endif
    }

    func clearAntigravityAccess() {
        defaults.removeObject(forKey: Keys.antigravityBookmark)
        defaults.removeObject(forKey: Keys.antigravitySelectedPath)
        antigravitySelectedPath = nil
        antigravityAccessEnabled = false
        if showAntigravitySection {
            showAntigravitySection = false
        }
    }

    #if os(macOS)
    private static func defaultAntigravityDirectoryURL() -> URL? {
        guard let pw = getpwuid(getuid()), let ptr = pw.pointee.pw_dir else { return nil }
        let home = URL(fileURLWithPath: String(cString: ptr))
        let candidates = [
            "Library/Application Support/Antigravity/User/globalStorage",
            "Library/Application Support/Antigravity",
            "Library/Application Support",
            "Library"
        ]
        let fm = FileManager.default
        for sub in candidates {
            let url = home.appendingPathComponent(sub, isDirectory: true)
            if fm.fileExists(atPath: url.path) { return url }
        }
        return nil
    }

    @discardableResult
    @MainActor
    func chooseAntigravityDatabase() -> Bool {
        let panel = NSOpenPanel()
        panel.title = "Select Antigravity state.vscdb"
        panel.message = "Choose Antigravity's local state database to enable optional plan display."
        // No `allowedContentTypes` filter: `.vscdb` has no registered UTType,
        // so any non-empty filter (the `db`/`sqlite` UTTypes do resolve) would
        // grey out `state.vscdb` and make it unselectable. Same reasoning as
        // `CodexConfigInstaller`'s `.toml` picker — leave the panel unfiltered
        // and rely on `directoryURL` + `nameFieldStringValue` as the hints.
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.nameFieldStringValue = "state.vscdb"
        panel.showsHiddenFiles = true
        if let defaultDir = Self.defaultAntigravityDirectoryURL() {
            panel.directoryURL = defaultDir
        }
        guard panel.runModal() == .OK, let url = panel.url else { return false }
        return storeAntigravityBookmark(for: url)
    }
    #endif

    @discardableResult
    func storeAntigravityBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.antigravityBookmark)
            defaults.set(url.path, forKey: Keys.antigravitySelectedPath)
            antigravitySelectedPath = url.path
            antigravityAccessEnabled = true
            if !showAntigravitySection {
                showAntigravitySection = true
            }
            return true
        } catch {
            return false
        }
    }

    func withAntigravityDatabaseAccess<T>(_ body: (URL) throws -> T?) rethrows -> T? {
        guard let bookmark = defaults.data(forKey: Keys.antigravityBookmark) else { return nil }
        var stale = false
        let url: URL
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
        } catch {
            return nil
        }

        if stale {
            _ = storeAntigravityBookmark(for: url)
        }

        guard url.startAccessingSecurityScopedResource() else { return nil }
        defer { url.stopAccessingSecurityScopedResource() }
        return try body(url)
    }

    // MARK: - Codex ~/.codex directory security-scoped bookmark (usage display)

    /// Best-effort default location for the NSOpenPanel — `~/.codex` if it
    /// exists, else the home directory.
    private static func defaultCodexDirectoryURL() -> URL? {
        guard let pw = getpwuid(getuid()), let ptr = pw.pointee.pw_dir else { return nil }
        let home = URL(fileURLWithPath: String(cString: ptr))
        let codex = home.appendingPathComponent(".codex", isDirectory: true)
        return FileManager.default.fileExists(atPath: codex.path) ? codex : home
    }

    /// `true` when a usable `~/.codex` bookmark is stored. Read off the main
    /// actor by the daemon usage path, so it touches `defaults` directly
    /// (thread-safe) rather than the `@Published` mirror.
    var hasCodexUsageBookmark: Bool {
        defaults.data(forKey: Keys.codexUsageBookmark) != nil
    }

    #if os(macOS)
    @discardableResult
    @MainActor
    func chooseCodexDirectory() -> Bool {
        let panel = NSOpenPanel()
        panel.title = "Select your .codex folder"
        panel.message = "Choose Codex's local ~/.codex folder so the sandboxed app can read your Codex plan and usage limits."
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.showsHiddenFiles = true
        if let defaultDir = Self.defaultCodexDirectoryURL() {
            panel.directoryURL = defaultDir
        }
        guard panel.runModal() == .OK, let url = panel.url else { return false }
        return storeCodexUsageBookmark(for: url)
    }
    #endif

    @discardableResult
    func storeCodexUsageBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.codexUsageBookmark)
            defaults.set(url.path, forKey: Keys.codexUsagePath)
            codexUsageSelectedPath = url.path
            codexUsageAccessEnabled = true
            return true
        } catch {
            return false
        }
    }

    /// Run `body` with the bookmarked `~/.codex` directory URL under an active
    /// security scope. Returns nil when no bookmark is stored or it can't be
    /// resolved. Mirrors `withAntigravityDatabaseAccess`.
    func withCodexDirectoryAccess<T>(_ body: (URL) throws -> T?) rethrows -> T? {
        guard let bookmark = defaults.data(forKey: Keys.codexUsageBookmark) else { return nil }
        var stale = false
        let url: URL
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
        } catch {
            return nil
        }

        if stale {
            _ = storeCodexUsageBookmark(for: url)
        }

        guard url.startAccessingSecurityScopedResource() else { return nil }
        defer { url.stopAccessingSecurityScopedResource() }
        return try body(url)
    }

    func clearCodexUsageAccess() {
        defaults.removeObject(forKey: Keys.codexUsageBookmark)
        defaults.removeObject(forKey: Keys.codexUsagePath)
        codexUsageSelectedPath = nil
        codexUsageAccessEnabled = false
    }

    // MARK: - Kiro ~/.kiro directory security-scoped bookmark (session observation)

    /// Best-effort default location for the NSOpenPanel — `~/.kiro` if it
    /// exists, else the home directory.
    private static func defaultKiroDirectoryURL() -> URL? {
        guard let pw = getpwuid(getuid()), let ptr = pw.pointee.pw_dir else { return nil }
        let home = URL(fileURLWithPath: String(cString: ptr))
        let kiro = home.appendingPathComponent(".kiro", isDirectory: true)
        return FileManager.default.fileExists(atPath: kiro.path) ? kiro : home
    }

    /// `true` when a usable `~/.kiro` bookmark is stored. Read off the daemon
    /// actor by the observer, so it touches `defaults` directly rather than the
    /// `@Published` mirror.
    var hasKiroBookmark: Bool {
        defaults.data(forKey: Keys.kiroBookmark) != nil
    }

    #if os(macOS)
    @discardableResult
    @MainActor
    func chooseKiroDirectory() -> Bool {
        let panel = NSOpenPanel()
        panel.title = "Select your .kiro folder"
        panel.message = "Choose Kiro's local ~/.kiro folder so the sandboxed app can see your Kiro sessions and their activity. Kiro CLI reports nothing to AgentDeck on its own, so this folder is the only source."
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.showsHiddenFiles = true
        if let defaultDir = Self.defaultKiroDirectoryURL() {
            panel.directoryURL = defaultDir
        }
        guard panel.runModal() == .OK, let url = panel.url else { return false }
        return storeKiroBookmark(for: url)
    }
    #endif

    @discardableResult
    func storeKiroBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.kiroBookmark)
            defaults.set(url.path, forKey: Keys.kiroPath)
            // Flush now, and not because UserDefaults usually needs it: this
            // app FORCE-EXITS on quit (AppDelegate arms a 3s watchdog so a
            // wedged module cannot hang termination), and an unflushed write
            // dies with it. Measured 2026-08-17 — the grant took effect
            // immediately, the folder was read, sessions appeared, and the
            // preference was simply gone on next launch while every other
            // integration's bookmark survived. A permission the user just
            // granted interactively is the worst thing to lose that way.
            defaults.synchronize()
            kiroSelectedPath = url.path
            kiroAccessEnabled = true
            return true
        } catch {
            return false
        }
    }

    /// Run `body` with the bookmarked `~/.kiro` directory URL under an active
    /// security scope. Returns nil when no bookmark is stored or it cannot be
    /// resolved. Mirrors `withCodexDirectoryAccess`.
    func withKiroDirectoryAccess<T>(_ body: (URL) throws -> T?) rethrows -> T? {
        guard let bookmark = defaults.data(forKey: Keys.kiroBookmark) else { return nil }
        var stale = false
        let url: URL
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
        } catch {
            return nil
        }

        if stale {
            _ = storeKiroBookmark(for: url)
        }

        guard url.startAccessingSecurityScopedResource() else { return nil }
        defer { url.stopAccessingSecurityScopedResource() }
        return try body(url)
    }

    func clearKiroAccess() {
        defaults.removeObject(forKey: Keys.kiroBookmark)
        defaults.removeObject(forKey: Keys.kiroPath)
        kiroSelectedPath = nil
        kiroAccessEnabled = false
    }

    // MARK: - Claude settings.local.json security-scoped bookmark

    /// Persist a security-scoped bookmark to `~/.claude/settings.local.json`.
    /// The user selects the file via NSOpenPanel in HookInstaller; this
    /// keeps the opaque bookmark + the display path. Mirrors the
    /// Antigravity pattern so behaviour is consistent across the two
    /// outside-sandbox file integrations.
    @discardableResult
    func storeClaudeSettingsBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.claudeSettingsBookmark)
            defaults.set(url.path, forKey: Keys.claudeSettingsPath)
            return true
        } catch {
            return false
        }
    }

    /// Resolve the stored bookmark back into a URL. Returns `nil` when the
    /// user has not granted access yet. `stale == true` signals the caller
    /// should re-persist the bookmark — HookInstaller does that after any
    /// successful read/write.
    func resolveClaudeSettingsURL() -> (url: URL, stale: Bool)? {
        guard let bookmark = defaults.data(forKey: Keys.claudeSettingsBookmark) else { return nil }
        var stale = false
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            let url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
            return (url, stale)
        } catch {
            return nil
        }
    }

    /// Revoke stored Claude settings bookmark + path. Leaves
    /// `hookInstallConsent` / `hooksInstalled` to the caller so
    /// `HookInstaller.uninstallAndRevoke()` can update them in the
    /// right order.
    func clearClaudeSettingsAccess() {
        defaults.removeObject(forKey: Keys.claudeSettingsBookmark)
        defaults.removeObject(forKey: Keys.claudeSettingsPath)
    }

    // MARK: - Codex config.toml security-scoped bookmark

    /// Persist a security-scoped bookmark to `~/.codex/config.toml`.
    /// Mirrors `storeClaudeSettingsBookmark` — only the storage keys differ.
    @discardableResult
    func storeCodexConfigBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.codexConfigBookmark)
            defaults.set(url.path, forKey: Keys.codexConfigPath)
            return true
        } catch {
            return false
        }
    }

    /// Resolve the stored Codex bookmark back into a URL.
    func resolveCodexConfigURL() -> (url: URL, stale: Bool)? {
        guard let bookmark = defaults.data(forKey: Keys.codexConfigBookmark) else { return nil }
        var stale = false
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            let url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
            return (url, stale)
        } catch {
            return nil
        }
    }

    /// Revoke stored Codex config bookmark + path. Leaves consent /
    /// installed flags to the caller (`CodexConfigInstaller.uninstallAndRevoke`).
    func clearCodexConfigAccess() {
        defaults.removeObject(forKey: Keys.codexConfigBookmark)
        defaults.removeObject(forKey: Keys.codexConfigPath)
    }

    // MARK: - OpenClaw openclaw.json security-scoped bookmark

    /// Persist a security-scoped bookmark to the OpenClaw config file the user
    /// picked during "Import token" (typically `~/.openclaw/openclaw.json`).
    /// Mirrors the Antigravity / Claude / Codex bookmark stores — only the
    /// storage keys differ. Keeping a bookmark lets the gateway adapter
    /// re-read a rotated `gateway.auth.token` automatically on reconnect
    /// (`OpenClawGatewayTokenStore.refreshFromConfigBookmark`) without the
    /// user re-running the import.
    @discardableResult
    func storeOpenClawConfigBookmark(for url: URL) -> Bool {
        do {
            #if os(macOS)
            let options: URL.BookmarkCreationOptions = [.withSecurityScope]
            #else
            let options: URL.BookmarkCreationOptions = []
            #endif
            let bookmark = try url.bookmarkData(
                options: options,
                includingResourceValuesForKeys: nil,
                relativeTo: nil
            )
            defaults.set(bookmark, forKey: Keys.openclawConfigBookmark)
            defaults.set(url.path, forKey: Keys.openclawConfigSelectedPath)
            return true
        } catch {
            return false
        }
    }

    /// Resolve the stored OpenClaw config bookmark, run `body` inside a
    /// security-scoped access window, and release it (even on throw). Returns
    /// `nil` when no bookmark is stored or it can't be resolved. Re-persists
    /// the bookmark when the OS reports it stale. Mirrors
    /// `withAntigravityDatabaseAccess`.
    func withOpenClawConfigAccess<T>(_ body: (URL) throws -> T?) rethrows -> T? {
        guard let bookmark = defaults.data(forKey: Keys.openclawConfigBookmark) else { return nil }
        var stale = false
        let url: URL
        do {
            #if os(macOS)
            let resolveOptions: URL.BookmarkResolutionOptions = [.withSecurityScope]
            #else
            let resolveOptions: URL.BookmarkResolutionOptions = []
            #endif
            url = try URL(
                resolvingBookmarkData: bookmark,
                options: resolveOptions,
                relativeTo: nil,
                bookmarkDataIsStale: &stale
            )
        } catch {
            return nil
        }

        if stale {
            _ = storeOpenClawConfigBookmark(for: url)
        }

        guard url.startAccessingSecurityScopedResource() else { return nil }
        defer { url.stopAccessingSecurityScopedResource() }
        return try body(url)
    }

    /// Revoke the stored OpenClaw config bookmark + display path. The Keychain
    /// token itself is cleared separately by `OpenClawGatewayTokenStore`.
    func clearOpenClawConfigAccess() {
        defaults.removeObject(forKey: Keys.openclawConfigBookmark)
        defaults.removeObject(forKey: Keys.openclawConfigSelectedPath)
    }

    /// Clamp user-supplied port to the safe range (avoid privileged <1024 and
     /// out-of-range values that would crash NWEndpoint.Port).
    static func clampPort(_ value: Int) -> Int {
        min(65535, max(1024, value))
    }

    private enum Keys {
        static let daemonPort = "prefs.daemonPort"
        static let daemonLoopbackOnly = "prefs.daemonLoopbackOnly"
        static let daemonNoDeviceModules = "prefs.daemonNoDeviceModules"
        static let openDashboardOnLaunch = "prefs.openDashboardOnLaunch"
        #if os(macOS)
        static let islandMode = "prefs.islandMode"
        static let islandDisplayID = "prefs.islandDisplayID"
        static let showNotchSummary = "prefs.showNotchSummary"
        static let islandShortcut = "prefs.islandShortcut"
        static let islandSummaryOnly = "prefs.islandSummaryOnly"
        static let islandPresentationMode = "prefs.islandPresentationMode"
        static let showIslandProgressNotices = "prefs.showIslandProgressNotices"
        static let playPermissionWaitSound = "prefs.playPermissionWaitSound"
        #endif
        static let menuBarIconStyle = "prefs.menuBarIconStyle"
        static let menuBarOnlyMode = "prefs.menuBarOnlyMode"
        static let showSessionList = "prefs.showSessionList"
        static let showTankStatus = "prefs.showTankStatus"
        static let showDeviceDiagnostic = "prefs.showDeviceDiagnostic"
        static let showTimeline = "prefs.showTimeline"
        static let showSettingsButton = "prefs.showSettingsButton"
        static let showOpenClawSection = "prefs.showOpenClawSection"
        static let showMLXSection = "prefs.showMLXSection"
        static let showOllamaSection = "prefs.showOllamaSection"
        static let showAntigravitySection = "prefs.showAntigravitySection"
        static let showSubscriptionsSection = "prefs.showSubscriptionsSection"
        static let antigravityBookmark = "prefs.antigravityBookmark"
        static let antigravitySelectedPath = "prefs.antigravitySelectedPath"
        static let apmeJudgeBackend = "prefs.apmeJudgeBackend"
        static let apmeJudgeEndpoint = "prefs.apmeJudgeEndpoint"
        static let apmeJudgeModel = "prefs.apmeJudgeModel"
        static let timelineSummaryProvider = "prefs.timelineSummaryProvider"
        static let displaySleepDimEnabled = "prefs.displaySleepDimEnabled"
        static let displaySleepDimMode = "prefs.displaySleepDimMode"
        static let displaySleepDimLevel = "prefs.displaySleepDimLevel"
        static let hookInstallConsent = "prefs.hookInstallConsent"
        static let hooksInstalled = "prefs.hooksInstalled"
        static let statuslineRelayPolicy = "prefs.statuslineRelayPolicy"
        static let claudeSettingsBookmark = "prefs.claudeSettingsBookmark"
        static let claudeSettingsPath = "prefs.claudeSettingsPath"
        static let codexConfigConsent = "prefs.codexConfigConsent"
        static let codexConfigInstalled = "prefs.codexConfigInstalled"
        static let codexApprovalsInstalled = "prefs.codexApprovalsInstalled"
        static let codexConfigBookmark = "prefs.codexConfigBookmark"
        static let codexConfigPath = "prefs.codexConfigPath"
        static let codexUsageBookmark = "prefs.codexUsageBookmark"
        static let codexUsagePath = "prefs.codexUsagePath"
        static let kiroBookmark = "prefs.kiroBookmark"
        static let kiroPath = "prefs.kiroPath"
        static let openclawConfigBookmark = "prefs.openclawConfigBookmark"
        static let openclawConfigSelectedPath = "prefs.openclawConfigSelectedPath"
        static let hasSeenDevicePreview = "prefs.hasSeenDevicePreview"
        static let hasSeenMonitorEmptyGuide = "prefs.hasSeenMonitorEmptyGuide"
        static let hasRequestedNotifications = "prefs.hasRequestedNotifications"
        static let hasSeenOnboarding = "prefs.hasSeenOnboarding"
        static let openCodeMonitoringEnabled = "prefs.openCodeMonitoringEnabled"
        static let openCodeServerURL = "prefs.openCodeServerURL"
    }
}
