#if os(macOS)
// DaemonService.swift — In-process daemon lifecycle manager
//
// AgentDeck runs in a hybrid architecture:
//
//  - The **terminal-managed daemon** (npm/Homebrew) owns developer-only
//    runtime paths: spawning `claude`/`codex`/`opencode` as PTY children,
//    session registry, file-system integrations (ADB, serial). It cannot be
//    sandboxed, because Apple 2.5.2 forbids that subprocess path for App
//    Store builds.
//
//  - The **Swift app** owns device I/O + message brokering inside the
//    sandbox: Pixoo HTTP streaming, ESP32 serial, iPad/Web pairing WS server,
//    mDNS advertisement, local daemon state cache. D200H is driven solely by
//    the external Ulanzi Studio plugin over WebSocket.
//
// Port 9120 coordination: both processes can listen on 9120. When the CLI
// gets there first, this `DaemonService` catches `alreadyRunning` below and
// switches into `isUsingExternalDaemon = true` — the Swift app becomes a WS
// client of the CLI daemon. When the CLI isn't running, the Swift app binds 9120 itself and
// serves pairing/device I/O with session-count zero (which is the right
// answer: no PTY means no sessions).
//
// That's why the app is useful on its own: it's still a valid pairing
// target for iPads and a device controller for hardware. It just can't
// monitor live Claude Code sessions until the user enables hooks and runs
// Claude Code in their own terminal.
//
// See `docs/daemon.md` for the full role-split table.
import Foundation
import ServiceManagement
import Combine
import IOKit

/// Each request belongs to exactly one ready receiver, including a restart on the same port.
struct IslandReceiver: Equatable {
    let owner: DaemonOwnership
    let port: UInt16
    let generation: UInt64

    init?(_ owner: DaemonOwnership, ready: String?, generation: UInt64, endpoint: String) {
        guard owner != .none, let ready, let url = URL(string: ready),
              url.host == "127.0.0.1", url.scheme == "ws",
              let number = url.port, let port = UInt16(exactly: number), port > 0,
              PairingCredential.endpoint(of: ready) == endpoint else { return nil }
        self.owner = owner
        self.port = port
        self.generation = generation
    }
}

final class IslandNoRedirect: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

struct IslandOriginResponse: Decodable {
    let id: String
    let codexThread: String?
    let pid: Int?
    let observedAt: Int64?
    let iTermSessionID: String?
    let claudeChat: String?
    /// Facts for a session with no local window. The app builds the link
    /// itself (`SessionWebLinkRules`); it never opens a URL the daemon sent.
    var openClawGateway: String? = nil
    var openClawSessionKey: String? = nil
    var hermesDashboard: Bool? = nil

    func checked(for requested: String) -> IslandOrigin? {
        guard id == requested else { return nil }
        if let openClawGateway {
            guard id == "openclaw-gateway" else { return nil }
            return SessionWebLinkRules.openClawOrigin(gatewayURL: openClawGateway, sessionKey: openClawSessionKey)
        }
        if hermesDashboard == true {
            guard id.hasPrefix(HermesObserverGate.sessionPrefix) else { return nil }
            return SessionWebLinkRules.hermesDashboardOrigin
        }
        guard id.hasPrefix("observed:") else { return nil }
        if let codexThread {
            guard id == "observed:codex-app:" + codexThread, UUID(uuidString: codexThread) != nil else { return nil }
            return .codex(codexThread)
        }
        guard let pid, let observedAt, let process = ProcessEnumerator.localProcess(pid: pid) else { return nil }
        let capture = Date(timeIntervalSince1970: Double(observedAt) / 1000)
        guard capture <= Date(), process.identity.startedAt <= capture else { return nil }
        return .host(LocalSessionOrigin(identity: process.identity, iTermSessionID: iTermSessionID),
                     id.hasPrefix("observed:claude:") ? claudeChat : nil)
    }

    static func fetch(_ id: String, port: UInt16) async -> IslandOrigin? {
        var parts = URLComponents()
        parts.scheme = "http"
        parts.host = "127.0.0.1"
        parts.port = Int(port)
        parts.path = "/local/session-origin"
        parts.queryItems = [URLQueryItem(name: "id", value: id)]
        guard let url = parts.url else { return nil }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 1.5
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.connectionProxyDictionary = [:]
        let client = URLSession(configuration: config, delegate: IslandNoRedirect(), delegateQueue: nil)
        defer { client.invalidateAndCancel() }
        guard let (data, response) = try? await client.data(from: url),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 4096,
              let value = try? JSONDecoder().decode(Self.self, from: data) else { return nil }
        return value.checked(for: id)
    }
}

enum IslandOrigin: Sendable {
    case codex(String)
    case host(LocalSessionOrigin, String?)
    /// The agent's own web UI: the session has no window on this Mac. `probe`
    /// is the page that must answer before the link is offered; it differs
    /// from `url` when the session page itself needs the browser's login.
    case web(URL, probe: URL)
}

/// Manages the daemon lifecycle within the main app process.
/// On macOS, starts WS server, mDNS, hook server, etc. as part of the app.
@MainActor
final class DaemonService: ObservableObject {
    @Published private(set) var isRunning = false
    @Published private(set) var isUsingExternalDaemon = false

    /// Which daemon owns the port, as one of three states. The two published
    /// booleans above are derived from it and kept only because the views bind
    /// to them; this is the value that decides the promotion edge. See
    /// `DaemonOwnership` for why the edge cannot live in a `didSet`.
    private(set) var ownership: DaemonOwnership = .none

    /// Record an ownership change and fire `onPromotedToOwner` if — and only
    /// if — it is the external-client → owner edge. Every site that used to
    /// assign `isUsingExternalDaemon` directly goes through here, so a
    /// teardown can no longer masquerade as a promotion.
    private func changeOwnership(_ change: DaemonOwnershipChange) {
        let promoted = ownership.promotes(change)
        ownership = ownership.applying(change)
        isUsingExternalDaemon = ownership.isUsingExternalDaemon
        if promoted { onPromotedToOwner?() }
    }

    /// Fired on the external→owner promotion edge (see `isUsingExternalDaemon`
    /// didSet). Wired at the app root to `AgentStateHolder.clearRelayedUsageState()`.
    var onPromotedToOwner: (() -> Void)?

    /// `true` when the in-process Swift daemon is the one bound to port
    /// 9120 (not an external Node daemon). Drives Setup Card messaging —
    /// sandbox quota guidance differs when this Mac app is the active
    /// daemon; if an external terminal-managed daemon is already
    /// running, quota still missing means the daemon-side keychain
    /// read failed, which is a different problem to surface.
    ///
    /// Note: an earlier revision also probed for an `agentdeck` binary
    /// on disk (`cliInstalled`) to differentiate Setup-card copy. That
    /// property was removed because App Review 4.2.3 disallows UI that
    /// varies based on whether a companion executable is installed —
    /// App Store copy stays identical regardless of external state.
    var isSelfDaemon: Bool { isRunning && !isUsingExternalDaemon }
    @Published private(set) var port: UInt16 = 0
    @Published private(set) var connectedClients = 0
    @Published private(set) var errorMessage: String?
    @Published private(set) var deviceSummary = DeviceSummary()

    /// Called when daemon starts — provides ws://localhost:PORT URL for dashboard connection
    var onReady: ((String) -> Void)? {
        didSet {
            if let readyUrl, let onReady {
                onReady(readyUrl)
            }
        }
    }

    /// Ready local receiver only. Unlike onReady, also reports retirement so
    /// integrations cannot save an intended or stale port during a restart.
    var onLocalReceiverChanged: ((UInt16?) -> Void)? {
        didSet { onLocalReceiverChanged?(readyLocalPort) }
    }

    private var readyLocalPort: UInt16? {
        guard let readyUrl, let port = URL(string: readyUrl)?.port else { return nil }
        return UInt16(exactly: port)
    }

    private var server: (any InProcessDaemonRuntime)?

    struct LocalStartupConfiguration {
        var port: Int
        var posture: DaemonPosture
    }

    struct LocalStartupDependencies {
        var teardownTimeout: Double = 8
        var configuration: @MainActor () -> LocalStartupConfiguration = {
            .init(port: AppPreferences.shared.daemonPort, posture: .init(
                loopbackOnly: AppPreferences.shared.daemonLoopbackOnly,
                noDeviceModules: AppPreferences.shared.daemonNoDeviceModules))
        }
        var makeDaemon: @MainActor (Int?, DaemonPosture, Int) async throws -> any InProcessDaemonRuntime = {
            try await DaemonServer(port: $0, debug: false, posture: $1, preferredStartupPort: $2)
        }
    }
    private let localStartup: LocalStartupDependencies
    private var localStartupTask: Task<Void, Never>?
    private var localStartupGeneration: UInt64 = 0
    /// Kept even after a bounded wait expires. A later retry must still wait
    /// for the old startup and teardown before touching the same devices.
    private var localTeardownTask: Task<Void, Never>?

    private var isStarting = false
    @Published private(set) var islandReceiverGeneration: UInt64 = 0
    private var readyUrl: String? {
        didSet {
            islandReceiverGeneration &+= 1
            onLocalReceiverChanged?(readyLocalPort)
        }
    }
    private var healthMonitorTask: Task<Void, Never>?
    private var externalAttachRetryTask: Task<Void, Never>?
    /// An automatic handover keeps its next step when bounded teardown returns
    /// early. Explicit stop/restart still require a fresh user retry on timeout.
    private var ownershipTransitionTask: Task<Void, Never>?
    private enum OwnershipTransition {
        case connect(Int?)
        case start
        case retry(Error, attemptedPort: Int)
    }
    /// Stop, a new connection intent, or local startup invalidates suspended
    /// probes too, including retries that have already cleared their task handle.
    private var externalAttachGeneration: UInt64 = 0

    struct ExternalAttachDependencies {
        var registeredPort: () -> Int? = { SessionRegistry.shared.findDaemonPort() }
        var probeHealth: (Int) async -> [String: Any]? = {
            await SessionRegistry.shared.probeDaemonHealth(port: $0)
        }
        var portStatus: (Int) async -> LocalPortProbe.Status = {
            await LocalPortProbe.status(port: $0)
        }
        var retryDelay: () async throws -> Void = {
            try await Task.sleep(for: .seconds(5))
        }
    }
    private let externalAttach: ExternalAttachDependencies

    struct HealthMonitorDependencies {
        var pause: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
        var probeHealth: (Int, Bool) async -> [String: Any]? = {
            await SessionRegistry.shared.probeDaemonHealth(port: $0, patient: $1)
        }
        var portStatus: (Int) async -> LocalPortProbe.Status = {
            await LocalPortProbe.status(port: $0)
        }
    }
    private let healthMonitor: HealthMonitorDependencies
    private var externalFailureCount = 0
    private var localFailureCount = 0
    /// The activity projection changes slowly compared with live dashboard
    /// state. Sync once per minute while Node owns the port; the last good
    /// snapshot remains available if Node later exits and Swift is promoted.
    private var lastApmePeerSyncAt: Date?

    // Reply excerpts never enter the persistent peer cache. Keep the last
    // interactive snapshot across a local handover while this app is alive.
    private var islandHistory: [ApmeActivityHistory.Row] = []

    func recentIslandWork(_ snapshot: ApmeActivityHistory.Snapshot) -> [ApmeActivityHistory.Row] {
        var current = snapshot
        current.rows = ApmeActivityHistory.merge(rows: snapshot.rows + islandHistory)
        islandHistory = MenuBarActivityGlance.recentWork(from: current)
        return islandHistory
    }
    /// Re-entrancy guard for reclaimCanonicalPortIfNeeded — a patient probe
    /// (up to 5s) can outlive one 5s health tick.
    private var isReclaimingPort = false
    /// Takeover-yield deadline. While set and in the future, promotion is
    /// suppressed so an incoming CLI (Node) daemon that asked us to stand down
    /// (POST /stand-down) can bind the canonical port without us racing it back.
    private var takeoverRetryTask: Task<Void, Never>?
    private var yieldUntil: Date?
    /// How long to keep hands off the canonical port after yielding it.
    ///
    /// The shared lease covers CLI stand-down negotiation, macOS preferred-port
    /// reclaim (90 seconds after #370), and startup. Expiry permits recovery
    /// when the requesting CLI never arrives; successful attachment consumes it.
    private static let takeoverYieldSeconds = Double(DaemonParityRules.takeoverYieldMs) / 1000
    private var signalSource: DispatchSourceSignal?
    private var sigintSource: DispatchSourceSignal?
    private var terminationBackstops: [DispatchSourceSignal] = []
    private var listenerFailureRetries = 0
    private var squatterCleanupAttempted = false
    private var fallbackAttempted = false
    private var sessionOverridePort: Int?
    /// Ports that NWListener has observed to fail `.failed(EADDRINUSE)`, stamped
    /// with when it happened. These may still look bindable via raw BSD sockets
    /// (NECP is a higher-level check), so we exclude them explicitly from
    /// findAvailablePort AND refuse to reclaim onto them (see
    /// `reclaimCanonicalPortIfNeeded`).
    ///
    /// Time-stamped rather than a plain set because both extremes are broken:
    /// forgetting immediately (what `standDownServer` used to do via
    /// `removeAll()`) made reclaim tear down a working fallback hub and re-attempt
    /// the same unbindable canonical port every health tick — a teardown/restart
    /// thrash that leaked a serial reader generation per cycle; never forgetting
    /// would strand us on a fallback port for the whole launch after one
    /// transient failure. Entries expire after `failedBindMemorySeconds`, so a
    /// blocked port is retried periodically instead of constantly or never.
    private var failedBindPortsAt: [Int: Date] = [:]
    private static let failedBindMemorySeconds: TimeInterval = 120

    /// Ports whose observed NWListener bind failure is still recent enough to act on.
    private var failedBindPorts: Set<Int> {
        Self.activeFailedBindPorts(failedBindPortsAt, now: Date(), memory: Self.failedBindMemorySeconds)
    }

    /// Pure form of the expiry rule, so the retry cadence can be driven with an
    /// injected clock instead of by waiting on wall time.
    nonisolated static func activeFailedBindPorts(
        _ stamps: [Int: Date],
        now: Date,
        memory: TimeInterval
    ) -> Set<Int> {
        let cutoff = now.addingTimeInterval(-memory)
        return Set(stamps.filter { $0.value > cutoff }.keys)
    }
    private static let maxListenerFailureRetries = 3

    /// Human-readable explanation for the last bind failure, shown in Settings.
    /// Set when bind retries are exhausted; cleared on successful start.
    @Published private(set) var bindFailureReason: String?

    /// Processes that may be blocking the daemon port. Populated on bind failure.
    @Published private(set) var blockingProcesses: [BlockingProcess] = []

    /// True while the daemon is running on a fallback port (user's configured
    /// port was held by something we can't terminate). Surface this in the UI.
    @Published private(set) var isOnFallbackPort = false

    /// The port the daemon is attempting to bind. A session-scoped override
    /// (set by auto-fallback when the configured port is stuck) takes
    /// precedence; otherwise falls back to user's Settings value.
    private var effectivePort: Int {
        sessionOverridePort ?? localStartup.configuration().port
    }

    nonisolated static func promotionTargetPort(currentPort: UInt16, effectivePort: Int) -> Int {
        let activePort = Int(currentPort)
        return activePort > 0 ? activePort : effectivePort
    }

    nonisolated static func resolvedSessionOverridePort(configuredPort: Int, actualPort: Int) -> Int? {
        actualPort == configuredPort ? nil : actualPort
    }

    /// Whether we should consider ourselves "already moved off the configured
    /// port". Must stay paired with `sessionOverridePort` — see
    /// `syncResolvedPortState`.
    nonisolated static func resolvedFallbackAttempted(configuredPort: Int, actualPort: Int) -> Bool {
        resolvedSessionOverridePort(configuredPort: configuredPort, actualPort: actualPort) != nil
    }

    /// Next port to attempt after a bind failure, or nil to retry the same one.
    ///
    /// Advancing requires knowing we are off the configured port. That used to
    /// be read from `fallbackAttempted` alone, which is only set when *this*
    /// retry path chose a fallback — so a session override recorded by
    /// `syncResolvedPortState` (a previous successful bind or external-daemon
    /// connect on a non-configured port) left the flag false and gated the
    /// branch off. Combined with `onDefault` also being false in that state,
    /// both escape hatches closed and the daemon retried a dead port to
    /// exhaustion while a free one was already known. Deriving it from the
    /// override too closes that hole.
    nonisolated static func advancedFallbackPort(
        attemptedPort: Int,
        sessionOverridePort: Int?,
        fallbackAttempted: Bool,
        availablePort: Int?
    ) -> Int? {
        let offConfiguredPort = fallbackAttempted || (sessionOverridePort != nil)
        guard offConfiguredPort, let next = availablePort, next != attemptedPort else { return nil }
        return next
    }

    init(automaticallyStart: Bool = true, externalAttach: ExternalAttachDependencies = .init(),
         localStartup: LocalStartupDependencies = .init(), healthMonitor: HealthMonitorDependencies = .init()) {
        self.externalAttach = externalAttach
        self.localStartup = localStartup
        self.healthMonitor = healthMonitor
        guard automaticallyStart else { return }
        // Hosted XCTest launches the app too. Tests must not acquire the live
        // daemon, rewrite integrations or probe connected devices at startup.
        guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil,
              ProcessInfo.processInfo.environment["XCTestBundlePath"] == nil else { return }
        start()
        setupSignalHandler()
    }

    /// Start daemon in-process
    func start() { start(reclaiming: nil) }

    private func start(reclaiming departedPort: Int?) {
        guard !isRunning, !isUsingExternalDaemon, !isStarting else { return }
        // Every promotion path respects the bounded incoming-daemon lease.
        if let until = yieldUntil, until > Date() {
            if takeoverRetryTask == nil {
                takeoverRetryTask = Task { @MainActor [weak self] in
                    do { try await Task.sleep(for: .seconds(until.timeIntervalSinceNow)) }
                    catch { return }
                    self?.takeoverRetryTask = nil
                    self?.start()
                }
            }
            return
        }
        invalidateExternalAttach()
        localStartupGeneration &+= 1
        let generation = localStartupGeneration
        isStarting = true
        errorMessage = nil
        bindFailureReason = nil; blockingProcesses = []

        // Snapshot Settings before the first suspension; restart supplies the
        // next snapshot and invalidates every continuation from this attempt.
        let configuration = localStartup.configuration()
        let requestedPort = sessionOverridePort ?? configuration.port
        let usingDefault = requestedPort == AppPreferences.defaultDaemonPort && sessionOverridePort == nil
        let portArg: Int? = usingDefault ? nil : requestedPort
        let teardown = localTeardownTask
        localStartupTask = Task { [self] in
            defer {
                if generation == localStartupGeneration {
                    isStarting = false
                    localStartupTask = nil
                }
            }
            guard localStartupIsCurrent(generation),
                  await waitForLocalTeardown(teardown), localStartupIsCurrent(generation) else { return }
            do {
                let daemon = try await localStartup.makeDaemon(portArg, configuration.posture, configuration.port)
                // An unstarted instance has no services to tear down. In
                // particular, do not let its shutdown touch shared registry data.
                guard localStartupIsCurrent(generation) else { return }
                await daemon.setShutdownHandler { [weak self, weak daemon] in
                    Task { @MainActor in
                        guard let self, let daemon,
                              self.owns(daemon, generation: generation) else { return }
                        self.invalidateExternalAttach()
                        self.beginLocalTeardown()
                        guard await self.waitForAutomaticTeardown(resuming: .connect(nil)) else { return }
                        await self.connectToExternalDaemon()
                    }
                }
                guard localStartupIsCurrent(generation) else { return }
                await daemon.setStandDownRequestedHandler { [weak self, weak daemon] in
                    Task { @MainActor in
                        guard let self, let daemon,
                              self.owns(daemon, generation: generation) else { return }
                        self.standDownForTakeover()
                    }
                }
                guard localStartupIsCurrent(generation) else { return }
                await daemon.setListenerFailedHandler { [weak self, weak daemon] error in
                    Task { @MainActor in
                        guard let self, let daemon,
                              self.owns(daemon, generation: generation) else { return }
                        await self.handleListenerFailure(error: error)
                    }
                }
                guard localStartupIsCurrent(generation) else { return }
                server = daemon
                inProcessDaemonEpoch &+= 1
                port = daemon.port
                isRunning = true
                changeOwnership(.tookOwnership)
                localFailureCount = 0
                externalFailureCount = 0
                errorMessage = nil

                do {
                    try await daemon.startServices(reclaimingPort: departedPort == Int(daemon.port)) { [weak self, weak daemon] in
                        guard let daemon else { return }
                        await self?.publishDashboardReady(daemon, generation: generation)
                    }
                } catch DaemonError.startupStopped {
                    // A committed stand-down can stop startup before its
                    // MainActor callback runs. Leave ownership to that callback
                    // so it can tear down and attach to the incoming daemon.
                    return
                } catch {
                    // A stop/restart owns cleanup after cancellation. The old
                    // task must finish without clearing or stopping its successor.
                    guard owns(daemon, generation: generation) else { return }
                    clearLocalOwner()
                    let cleanup = Task { await daemon.shutdown() }
                    localTeardownTask = cleanup
                    guard await waitForAutomaticTeardown(resuming: .retry(error, attemptedPort: Int(daemon.port))),
                          localStartupIsCurrent(generation) else { return }
                    await handleStartupBindFailure(error: error, attemptedPort: Int(daemon.port))
                    return
                }
                guard owns(daemon, generation: generation) else { return }
                startHealthMonitor()
            } catch DaemonError.alreadyRunning(let port) {
                guard localStartupIsCurrent(generation) else { return }
                await connectToExternalDaemon(port: port)
            } catch {
                guard localStartupIsCurrent(generation) else { return }
                clearLocalOwner()
                errorMessage = "Daemon failed: \(error.localizedDescription)"
                DaemonLogger.shared.error(errorMessage!)
            }
        }
    }

    private func localStartupIsCurrent(_ generation: UInt64) -> Bool {
        !Task.isCancelled && generation == localStartupGeneration
    }

    private func owns(_ daemon: any InProcessDaemonRuntime, generation: UInt64) -> Bool {
        localStartupIsCurrent(generation) && server === daemon
    }

    private func clearLocalOwner() {
        server = nil
        isRunning = false
        changeOwnership(.toreDown)
        port = 0
        readyUrl = nil
    }

    private func waitForLocalTeardown(_ task: Task<Void, Never>?) async -> Bool {
        guard let task else { return true }
        let generation = localStartupGeneration
        let timeout = localStartup.teardownTimeout
        // Keep the budget's sleep alive when the caller is superseded. A
        // cancelled caller would otherwise spin on its immediately throwing
        // sleep until the deadline. This waiter remains bounded either way.
        let waiter = Task {
            await withBudget(seconds: timeout, "local startup and shutdown") { await task.value }
        }
        let completed = await waiter.value
        if !completed, generation == localStartupGeneration {
            errorMessage = "Previous daemon is still stopping. Retry after cleanup completes."
        }
        return completed
    }

    /// The caller remains bounded, but an automatic ownership transition is
    /// not finished merely because its wait budget expired. Continue only once
    /// the actual teardown finishes, with no polling or overlapping services.
    private func waitForAutomaticTeardown(resuming transition: OwnershipTransition) async -> Bool {
        let generation = localStartupGeneration
        let attachGeneration = externalAttachGeneration
        let teardown = localTeardownTask
        let completed = await waitForLocalTeardown(teardown)
        guard localStartupIsCurrent(generation), attachGeneration == externalAttachGeneration else { return false }
        if completed { return true }

        ownershipTransitionTask?.cancel()
        ownershipTransitionTask = Task { @MainActor [weak self] in
            await teardown?.value
            guard let self, self.localStartupIsCurrent(generation),
                  attachGeneration == self.externalAttachGeneration else { return }
            self.ownershipTransitionTask = nil
            self.errorMessage = nil
            DaemonLogger.shared.info("Delayed daemon teardown completed — resuming ownership transition")
            switch transition {
            case .connect(let port): await self.connectToExternalDaemon(port: port)
            case .start: self.start()
            case .retry(let error, let port): await self.retryOrFallback(error: error, attemptedPort: port)
            }
        }
        return false
    }

    private func cancelOwnershipTransition() {
        ownershipTransitionTask?.cancel()
        ownershipTransitionTask = nil
    }

    /// Invalidate synchronously before any actor hop. Only an instance that
    /// entered startServices needs a join; a suspended factory can be discarded.
    @discardableResult
    private func beginLocalTeardown() -> UInt64 {
        cancelOwnershipTransition()
        localStartupGeneration &+= 1
        let startup = localStartupTask
        startup?.cancel()
        localStartupTask = nil
        isStarting = false
        let current = server
        clearLocalOwner()
        if let current {
            let previous = localTeardownTask
            localTeardownTask = Task {
                await previous?.value
                await startup?.value
                await current.setShutdownHandler(nil)
                await current.setStandDownRequestedHandler(nil)
                await current.shutdown()
            }
        }
        return localStartupGeneration
    }

    private func publishDashboardReady(_ daemon: any InProcessDaemonRuntime, generation: UInt64) {
        guard owns(daemon, generation: generation) else { return }
        let wsUrl = "ws://127.0.0.1:\(daemon.port)"
        readyUrl = wsUrl
        listenerFailureRetries = 0
        squatterCleanupAttempted = false
        syncResolvedPortState(actualPort: Int(daemon.port))
        DaemonLogger.shared.info("Daemon ready — dashboard can connect to \(wsUrl)")
        onReady?(wsUrl)
    }

    /// A delayed dashboard connection must not pin an endpoint retired by stop.
    func isCurrentReadyURL(_ url: String) -> Bool { readyUrl == url }

    /// Bounce only the OpenClaw Gateway adapter — leaves the daemon, session
    /// bridges, device modules, and WS server untouched. Use after OpenClaw
    /// Settings changes (token save/clear, pairing identity reset) so Claude
    /// Code / Codex sessions don't briefly disconnect from the daemon.
    func reconnectGatewayAdapter() async {
        guard let server else { return }
        await server.reconnectGatewayAdapter()
    }

    /// Tear down the current daemon (local or external) and start fresh. Used
    /// after the user changes the daemon port in Settings. Clears any
    /// session-scoped fallback so the new user choice is honored exactly.
    func restart() async {
        let generation = beginStop()
        guard await waitForLocalTeardown(localTeardownTask),
              generation == localStartupGeneration else { return }
        listenerFailureRetries = 0
        squatterCleanupAttempted = false
        fallbackAttempted = false
        sessionOverridePort = nil
        // Explicit user action (Settings port change) — forget past bind failures
        // so the new choice is attempted cleanly.
        failedBindPortsAt.removeAll()
        isOnFallbackPort = false
        bindFailureReason = nil; blockingProcesses = []
        errorMessage = nil
        start()
    }

    /// Stop daemon
    func stop() async {
        beginStop()
        _ = await waitForLocalTeardown(localTeardownTask)
    }

    @discardableResult
    private func beginStop() -> UInt64 {
        invalidateExternalAttach()
        takeoverRetryTask?.cancel()
        takeoverRetryTask = nil
        healthMonitorTask?.cancel()
        healthMonitorTask = nil
        return beginLocalTeardown()
    }

    /// Which port to look for an external daemon on.
    ///
    /// Split out as a pure function because the registry answer is EMPTY at
    /// exactly the moment this matters. The in-process server's `onShutdown`
    /// handler calls `connectToExternalDaemon()` with no port, and it runs
    /// while our own `daemon.json` row is being torn down and the incoming CLI
    /// daemon has not bound yet — it is still waiting out our teardown and the
    /// ~14s NECP hold. All three registry lookups return nil there.
    ///
    /// Resolving that to nil was a terminal dead end: the caller set `port = 0`
    /// and returned with no rescheduled `start()`, unlike every other failure
    /// branch in that function — and `port = 0` also neuters
    /// `checkDaemonHealth`'s `guard currentPort > 0`, so the health monitor
    /// that exists to catch this could never fire either. Measured on this desk
    /// 2026-09-09: `ERROR External daemon detected, but port lookup failed` is
    /// the last connection line the app ever logged, and it then sat daemonless
    /// and clientless for 23 hours with its terrarium canvas still animating —
    /// the reason it looks alive. Same signature on 09-07 and 09-10 (#305).
    ///
    /// The canonical port is the honest last resort: probing it either finds
    /// the incoming daemon or falls through to the stale-registry branch, which
    /// DOES reschedule `start()`. A wrong guess self-heals; nil could not.
    nonisolated static func resolveExternalDaemonPort(
        knownPort: Int?,
        registryPort: Int?,
        canonicalPort: Int
    ) -> Int? {
        if let knownPort, knownPort > 0 { return knownPort }
        if let registryPort, registryPort > 0 { return registryPort }
        return canonicalPort > 0 ? canonicalPort : nil
    }

    /// Incremented every time `start()` hands ownership to a NEW in-process
    /// daemon. Read by `connectToExternalDaemon`, which must not write state
    /// about a daemon that replaced the one it was called for.
    private var inProcessDaemonEpoch: UInt64 = 0

    /// Has a newer in-process daemon taken ownership since this transition
    /// began? Pure, so the decision can be driven without binding a port.
    ///
    /// `connectToExternalDaemon` probes over the network with timeouts —
    /// `probeDaemonHealth(patient:)` waits out the ~14 s NECP hold — and it is
    /// reached from inside `start()`'s own Task. So `start()` can complete a
    /// bind, assign `self.server`, and wire every module while this function is
    /// still suspended, and then this function writes the state of a daemon
    /// that no longer exists. Measured 2026-09-09 22:52 (#306), from the app's
    /// own log:
    ///
    /// ```
    /// 22:52:22  Server listening on port 9121                            ← A ready
    /// 22:52:22  External daemon on port 9120 is stale — starting local…   ← clobbers A
    /// 22:52:22  Daemon running on port 9121 — all modules wired          ← A finishes wiring
    /// 22:52:25  Server listener failed: Address already in use           ← B lands on A's port
    /// ```
    ///
    /// A was dropped, not stopped. A started `NWListener` is retained by the
    /// framework until it is cancelled, and its `newConnectionHandler` holds
    /// the server weakly — so the orphan kept `*:9121 (LISTEN)` for the life of
    /// the process, accepting connections it answered for nobody (six
    /// `CLOSE_WAIT` sockets by the next morning) on a port inside the
    /// session-bridge range 9121-9139.
    nonisolated static func externalTransitionIsStale(entryEpoch: UInt64, currentEpoch: UInt64) -> Bool {
        currentEpoch != entryEpoch
    }

    /// Stop the in-process daemon before clearing the state that refers to it.
    ///
    /// Every caller of `connectToExternalDaemon` currently stands its server
    /// down first, so `server` is nil here — but a branch that leaves the app
    /// with no daemon has to be correct on its own terms, and the cost of being
    /// wrong is a port held until the app quits. `server = nil` alone is not a
    /// teardown; only `shutdown()` cancels the listener.
    private func releaseInProcessDaemon(resumingConnectionTo targetPort: Int?) async -> Bool {
        if server != nil {
            DaemonLogger.shared.info("Releasing in-process daemon on port \(port) before becoming a client")
            beginLocalTeardown()
        }
        return await waitForAutomaticTeardown(resuming: .connect(targetPort))
    }

    private func invalidateExternalAttach() {
        cancelOwnershipTransition()
        externalAttachRetryTask?.cancel()
        externalAttachRetryTask = nil
        externalAttachGeneration &+= 1
    }

    private func externalAttachIsCurrent(generation: UInt64, epoch: UInt64) -> Bool {
        !Task.isCancelled && generation == externalAttachGeneration
            && !Self.externalTransitionIsStale(entryEpoch: epoch, currentEpoch: inProcessDaemonEpoch)
    }

    func connectToExternalDaemon(port knownPort: Int? = nil) async {
        invalidateExternalAttach()
        let entryGeneration = externalAttachGeneration
        let entryEpoch = inProcessDaemonEpoch
        /// Abandon on stop, a newer connection intent, or new local ownership.
        /// Returns true when the caller must return without writing anything.
        func abandonIfStale(_ stage: String) -> Bool {
            guard !externalAttachIsCurrent(generation: entryGeneration, epoch: entryEpoch) else { return false }
            DaemonLogger.shared.info(
                "Abandoning client transition at \(stage) — cancelled or superseded (current daemon port \(port))")
            return true
        }
        let resolvedPort = Self.resolveExternalDaemonPort(
            knownPort: knownPort,
            registryPort: externalAttach.registeredPort(),
            canonicalPort: localStartup.configuration().port
        )

        guard var resolvedPort else {
            if abandonIfStale("port lookup") { return }
            guard await self.releaseInProcessDaemon(resumingConnectionTo: knownPort) else { return }
            if abandonIfStale("port lookup teardown") { return }
            self.isRunning = false
            self.changeOwnership(.toreDown)
            self.port = 0
            self.readyUrl = nil
            self.errorMessage = "External daemon detected, but port lookup failed"
            DaemonLogger.shared.error(self.errorMessage!)
            // Unreachable while the canonical port is valid, and still wired:
            // a branch that leaves the app with no daemon and no client must be
            // correct on its own terms, because THIS is the branch that wedged
            // the app for 23 hours. Same scheduled-retry idiom as the
            // stale-registry and foreign-daemon exits below — never inline,
            // since `start()`'s `isStarting` guard is still held here.
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(5))
                guard let self, self.externalAttachIsCurrent(generation: entryGeneration, epoch: entryEpoch) else { return }
                self.start()
            }
            return
        }

        // How long to wait for the daemon on `resolvedPort` to answer.
        //
        // The base budget matches the old fixed attempt counts (12 × 300ms with
        // a known port, 3 × 200ms without). What it did NOT account for is a
        // takeover: `standDownForTakeover` sets `yieldUntil` precisely to say "a
        // CLI daemon asked for this port and is on its way", and 3.6s is shorter
        // than that handover actually takes — the incoming daemon has to wait
        // out our teardown AND the OS releasing a listener that had a dozen
        // device connections on it (measured at ~6s on 2026-08-06).
        //
        // Falling through early is not a harmless "give up waiting": the branch
        // below RE-BINDS the port, stealing it back from the daemon we just
        // yielded to. That is what made `agentdeck daemon start` report "the app
        // did not yield port 9120 in time" while the app sat happily on 9120. So
        // while the yield window this app itself opened is still open, keep
        // waiting — and past it, behave exactly as before so a crashed CLI still
        // leaves us self-healing.
        let baseBudget: TimeInterval = knownPort != nil ? 3.6 : 0.6
        let deadline = max(yieldUntil ?? .distantPast, Date().addingTimeInterval(baseBudget))
        var health: [String: Any]?
        while true {
            // The incoming Node daemon can legitimately use a fallback port.
            // Follow its local registry during takeover, retaining ownership
            // validation below before adopting any credential or client state.
            if yieldUntil != nil, let incomingPort = externalAttach.registeredPort(),
               incomingPort != resolvedPort {
                resolvedPort = incomingPort
            }
            health = await externalAttach.probeHealth(resolvedPort)
            if abandonIfStale("health probe") { return }
            let isIncomingDaemon = health?["mode"] as? String == "daemon"
                && DaemonParityRules.acceptsDaemonRuntime(isSwift: health?["isSwift"] as? Bool, expectingNode: yieldUntil != nil)
            if isIncomingDaemon { break }
            if Date() >= deadline { break }
            try? await Task.sleep(for: .milliseconds(knownPort != nil ? 300 : 200))
            if abandonIfStale("health retry") { return }
        }
        // Consumed: a takeover that has been answered must not lengthen an
        // unrelated reconnect later.
        let answered = health?["mode"] as? String == "daemon"
            && DaemonParityRules.acceptsDaemonRuntime(isSwift: health?["isSwift"] as? Bool, expectingNode: yieldUntil != nil)
        if answered { yieldUntil = nil }

        guard let health, answered else {
            // A silent HTTP peer is not a vacant port. Keep the selected host
            // while it is listening (or we could not look), rather than binding
            // a second hub and replacing its roster with our smaller local one.
            if health == nil {
                let status = await externalAttach.portStatus(resolvedPort)
                if abandonIfStale("port liveness check") { return }
                if status != .notListening {
                    DaemonLogger.shared.throttledDebug(
                        "Daemon", key: "external-attach-wait:\(resolvedPort)",
                        "External daemon health unavailable on \(resolvedPort), TCP status \(status) — retaining selected host",
                        minInterval: 30)
                    let retryPort = resolvedPort
                    externalAttachRetryTask = Task { @MainActor [weak self] in
                        guard let self else { return }
                        do { try await self.externalAttach.retryDelay() } catch { return }
                        guard !self.isRunning,
                              self.externalAttachIsCurrent(generation: entryGeneration, epoch: entryEpoch) else { return }
                        self.externalAttachRetryTask = nil
                        await self.connectToExternalDaemon(port: retryPort)
                    }
                    return
                }
            }
            if abandonIfStale("stale-registry check") { return }
            DaemonLogger.shared.info("External daemon on port \(resolvedPort) is stale — starting local daemon instead")
            guard await self.releaseInProcessDaemon(resumingConnectionTo: knownPort) else { return }
            if abandonIfStale("stale-registry teardown") { return }
            self.isRunning = false
            self.changeOwnership(.toreDown)
            self.port = 0
            self.readyUrl = nil
            self.errorMessage = nil
            // Wait briefly for TIME_WAIT clearance then try starting local daemon.
            // Schedule via Task rather than calling start() inline: this method is
            // reached from inside start()'s own Task (the `alreadyRunning` catch),
            // so `isStarting` is still true here and an inline call would be
            // swallowed by start()'s re-entrancy guard — silently, with no log and
            // no retry, leaving the app permanently daemonless (`port` is 0 below,
            // which also neuters the health monitor's `currentPort > 0` guard).
            // Same idiom as the squatter-cleanup retry path.
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(1))
                guard let self, self.externalAttachIsCurrent(generation: entryGeneration, epoch: entryEpoch) else { return }
                self.start()
            }
            return
        }

        // A daemon on this machine is not necessarily a daemon of THIS USER's.
        // Attaching to another account's daemon would render their sessions,
        // prompts and project names in this user's dashboard, and adopting its
        // token would copy their credential into this container — so a foreign
        // daemon is left alone and this app starts its own instead
        // (docs/ENTERPRISE-ROADMAP.md §1.2, §1.3).
        if LocalPeerOwnership.isForeignDaemon(health: health) {
            // Defence in depth: the ownership decision is made where the daemon
            // is DISCOVERED (DaemonServer.init and scanForDaemonPort), so a
            // foreign daemon should never produce `alreadyRunning` and reach
            // here at all. If a race gets one through, the retry below is what
            // resolves it — and it must be slow enough not to spin, since the
            // path that sent us here would send us here again.
            if abandonIfStale("ownership check") { return }
            DaemonLogger.shared.info("Daemon on port \(resolvedPort) belongs to another user — not attaching to it; starting our own daemon instead")
            guard await self.releaseInProcessDaemon(resumingConnectionTo: knownPort) else { return }
            if abandonIfStale("ownership teardown") { return }
            self.isRunning = false
            self.changeOwnership(.toreDown)
            self.port = 0
            self.readyUrl = nil
            self.errorMessage = nil
            // Scheduled, never inline: `start()` guards re-entry with
            // `isStarting`, which is still true here (this method is reached
            // from inside start()'s own Task), so an inline call would be
            // swallowed with no log and no retry — leaving the app daemonless.
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(5))
                guard let self, self.externalAttachIsCurrent(generation: entryGeneration, epoch: entryEpoch) else { return }
                self.start()
            }
            return
        }

        // One machine, one fleet credential. The CLI daemon keeps its pairing
        // token in ~/.agentdeck, which this sandboxed app cannot read, so this
        // loopback /health answer is the only place we can learn what every
        // paired board is currently holding. Adopt it now, while we are the
        // client — if the CLI daemon later quits and we are promoted to owner,
        // the fleet must not have to be re-provisioned to keep talking to us.
        if abandonIfStale("client handover") { return }
        let wsUrl = "ws://127.0.0.1:\(resolvedPort)"
        guard await self.releaseInProcessDaemon(resumingConnectionTo: knownPort) else { return }
        if abandonIfStale("client handover teardown") { return }
        do {
            let changed = try await AuthManager.shared.adoptPeerToken(health["pairingToken"] as? String, retirement: health["pairingRetirement"])
            if changed, AuthManager.shared.credentials.revision > 0 { await PairingWindowStore.shared.close() }
        }
        catch { self.errorMessage = "Pairing credentials could not be synchronized. Renew pairing on the active host."; return }
        if abandonIfStale("credential handover") { return }
        self.port = UInt16(resolvedPort)
        self.isRunning = false
        self.changeOwnership(.becameClient)
        self.localFailureCount = 0
        self.externalFailureCount = 0
        self.errorMessage = nil
        self.readyUrl = wsUrl
        self.syncResolvedPortState(actualPort: resolvedPort)
        self.startHealthMonitor()
        DaemonLogger.shared.info("External daemon detected on port \(resolvedPort) — connecting as client")
        self.onReady?(wsUrl)
    }

    private func syncResolvedPortState(actualPort: Int) {
        let configuredPort = localStartup.configuration().port
        sessionOverridePort = Self.resolvedSessionOverridePort(
            configuredPort: configuredPort,
            actualPort: actualPort
        )
        // Pair the flag with the override. Leaving it false here is what let
        // the retry path stall on a dead fallback port (see
        // `advancedFallbackPort`).
        fallbackAttempted = Self.resolvedFallbackAttempted(
            configuredPort: configuredPort,
            actualPort: actualPort
        )
        isOnFallbackPort = (sessionOverridePort != nil)
        if isOnFallbackPort {
            bindFailureReason = "Daemon moved to fallback port \(actualPort) because \(configuredPort) was held by another process. Clients will rediscover via mDNS."
            if blockingProcesses.isEmpty {
                blockingProcesses = PortDiagnostics.collectBlockers(port: configuredPort)
            }
        } else {
            bindFailureReason = nil; blockingProcesses = []
        }
    }

    /// Called when a running daemon's NWListener enters `.failed` state post-bind
    /// (e.g. network loss after successful bind). Tears down and retries.
    private func handleListenerFailure(error: Error) async {
        guard isRunning else { return }
        // NECP path update failures (error 22) are transient kernel-level noise
        // that occur when NWListener is created/destroyed rapidly (port fallback).
        // They don't affect actual network functionality — ignore them.
        let desc = "\(error)"
        if desc.contains("NECP") || desc.contains("necp") || desc.contains("error 22") {
            DaemonLogger.shared.info("Listener NECP error ignored (non-fatal): \(error)")
            return
        }
        DaemonLogger.shared.error("Listener failure detected — tearing down and retrying: \(error)")
        let attemptedPort = Int(port)
        beginLocalTeardown()
        guard await waitForAutomaticTeardown(resuming: .retry(error, attemptedPort: attemptedPort)) else { return }
        await retryOrFallback(error: error, attemptedPort: attemptedPort)
    }

    /// Called when startup-time NWListener bind fails (e.g. EADDRINUSE). Before
    /// retrying we probe the contested port — if a healthy external daemon owns
    /// it, we transition to client mode instead of spin-retrying forever.
    private func handleStartupBindFailure(error: Error, attemptedPort: Int) async {
        DaemonLogger.shared.error("Daemon listener bind failed: \(error)")
        await retryOrFallback(error: error, attemptedPort: attemptedPort)
    }

    /// Shared failure path: probe for external daemon → connect as client, else
    /// exponential backoff retry (1s/2s/4s, max 3). Registry cleanup belongs to
    /// the daemon instance that actually registered its listener.
    private func retryOrFallback(error: Error, attemptedPort: Int) async {
        let generation = localStartupGeneration
        let attachGeneration = externalAttachGeneration
        guard localStartupIsCurrent(generation) else { return }
        let registry = SessionRegistry.shared
        let probePort = attemptedPort > 0 ? attemptedPort : AppPreferences.shared.daemonPort
        if attemptedPort > 0 { failedBindPortsAt[attemptedPort] = Date() }
        let health = await externalAttach.probeHealth(probePort)
        guard localStartupIsCurrent(generation), attachGeneration == externalAttachGeneration else { return }
        if health?["mode"] as? String == "daemon" {
            DaemonLogger.shared.info("Port \(probePort) held by healthy external daemon — switching to client mode")
            listenerFailureRetries = 0
            squatterCleanupAttempted = false
            await connectToExternalDaemon(port: probePort)
            return
        }

        // Before spending retry budget on the same failing bind, try the one
        // App-Store-safe cleanup we're allowed: forceTerminate same-bundle-ID
        // zombies (crashed/suspended prior instances of this app).
        var squatterCleanupFoundNothing = false
        if !squatterCleanupAttempted {
            squatterCleanupAttempted = true
            let killed = SquatterCleaner.forceTerminateOwnBundleSiblings()
            if killed > 0 {
                DaemonLogger.shared.info("Squatter cleanup terminated \(killed) sibling instance(s); retrying immediately")
                // Short settle so the kernel releases the sockets before rebinding.
                // Scheduling via Task lets the current start()'s Task complete
                // (defer → isStarting=false) before we re-enter.
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .milliseconds(500))
                    guard let self, self.localStartupIsCurrent(generation),
                          attachGeneration == self.externalAttachGeneration else { return }
                    self.start()
                }
                return
            }
            squatterCleanupFoundNothing = true
        }

        let userExplicitPort = AppPreferences.shared.daemonPort
        let onDefault = (userExplicitPort == AppPreferences.defaultDaemonPort) && (sessionOverridePort == nil)
        let alt = await registry.findAvailablePort(excluding: failedBindPorts)
        guard localStartupIsCurrent(generation), attachGeneration == externalAttachGeneration else { return }
        DaemonLogger.shared.info("retryOrFallback diag: userExplicitPort=\(userExplicitPort) onDefault=\(onDefault) fallbackAttempted=\(fallbackAttempted) squatterNothing=\(squatterCleanupFoundNothing) findAvailable=\(alt.map(String.init) ?? "nil") attemptedPort=\(attemptedPort)")

        // If squatter cleanup found no owned siblings AND we're on the default
        // port, the squatter is an external process we can't touch. Retries
        // won't free the port, so jump straight to the fallback port now.
        if onDefault, !fallbackAttempted, squatterCleanupFoundNothing,
           let altPort = alt, altPort != userExplicitPort {
            fallbackAttempted = true
            sessionOverridePort = altPort
            listenerFailureRetries = 0
            squatterCleanupAttempted = false
            DaemonLogger.shared.info("Port \(userExplicitPort) held by external process — falling back to \(altPort) immediately")
            // Show diagnostic panel so user can clean up the squatter.
            blockingProcesses = PortDiagnostics.collectBlockers(port: userExplicitPort)
            bindFailureReason = "Port \(userExplicitPort) is held by another process. Daemon started on fallback port \(altPort). Clean up the blocking process to restore port \(userExplicitPort)."
            isOnFallbackPort = true
            Task { @MainActor [weak self] in
                guard let self, self.localStartupIsCurrent(generation),
                      attachGeneration == self.externalAttachGeneration else { return }
                self.start()
            }
            return
        }

        // If the attempted port also failed, try the next available port
        // before burning a retry. Without this, retries repeatedly hit the
        // same blocked port (e.g., 9122 held by zombie node) instead of
        // advancing to 9123, 9124, etc.
        if let nextPort = Self.advancedFallbackPort(
            attemptedPort: attemptedPort,
            sessionOverridePort: sessionOverridePort,
            fallbackAttempted: fallbackAttempted,
            availablePort: alt
        ) {
            sessionOverridePort = nextPort
            fallbackAttempted = true
            DaemonLogger.shared.info("Advancing fallback port \(attemptedPort) → \(nextPort)")
        }

        listenerFailureRetries += 1
        guard listenerFailureRetries <= Self.maxListenerFailureRetries else {
            // Retry budget exhausted. Try fallback port one more time (handles
            // the case where user-configured port or retry-loop scenarios
            // didn't match the fast-path above).
            if onDefault, !fallbackAttempted, let alt, alt != userExplicitPort {
                fallbackAttempted = true
                sessionOverridePort = alt
                listenerFailureRetries = 0
                squatterCleanupAttempted = false
                DaemonLogger.shared.info("Port \(userExplicitPort) stuck after retries — falling back to \(alt)")
                Task { @MainActor [weak self] in
                    guard let self, self.localStartupIsCurrent(generation),
                          attachGeneration == self.externalAttachGeneration else { return }
                    self.start()
                }
                return
            }

            let stuckPort = probePort
            let reason: String
            if fallbackAttempted || !onDefault {
                reason = "Port \(stuckPort) is held by another process. " +
                    "Use Clean Up & Retry for stale AgentDeck windows, quit " +
                    "the listed external process from its owning app, or " +
                    "change the daemon port in Settings."
            } else {
                reason = "All ports in range are busy. Close other agentdeck " +
                    "instances or change the port in Settings."
            }
            errorMessage = "Daemon failed to bind: \(error.localizedDescription)"
            bindFailureReason = reason
            blockingProcesses = PortDiagnostics.collectBlockers(port: stuckPort)
            DaemonLogger.shared.error("\(errorMessage!) — \(reason)")
            listenerFailureRetries = 0
            squatterCleanupAttempted = false
            // DaemonServer removes only its own registry receipt during shutdown.
            // A bind failure never licenses deleting another daemon's row.
            return
        }

        // Exponential backoff: 1s, 2s, 4s — lets kernel release stale TCP sockets
        let backoffSec = UInt64(1 << (listenerFailureRetries - 1))
        DaemonLogger.shared.info("Retrying daemon start in \(backoffSec)s (attempt \(listenerFailureRetries)/\(Self.maxListenerFailureRetries))")
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(backoffSec))
            guard let self, self.localStartupIsCurrent(generation),
                  attachGeneration == self.externalAttachGeneration else { return }
            self.start()
        }
    }

    /// The source remains live until the durable receipt returns on this socket.
    func acceptDeviceSecurityTransfer(_ text: String, token: BridgeDeliveryToken) async -> String? {
        let currentPort = Int(port)
        guard isUsingExternalDaemon, currentPort > 0, token.isValid,
              let data = text.data(using: .utf8), data.count <= DeviceSecurityRules.maxBytes + DeviceCredentialRules.maxBytes + 1024,
              let receipt = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = receipt["pid"] as? Int, LocalPeerOwnership.of(pid: pid) == .sameUser else { return nil }
        let health = await healthMonitor.probeHealth(currentPort, false)
        guard token.isValid, isUsingExternalDaemon, Int(port) == currentPort, health?["pid"] as? Int == pid,
              LocalPeerOwnership.of(pid: pid) == .sameUser else { return nil }
        // A new socket may arrive before stand-down has finished becoming a
        // client. The source retains custody unless this readiness offer passes.
        if let offer = receipt["offer"] as? String {
            return DeviceCredentialRules.hex(offer, count: 32) ? offer : nil
        }
        guard let transfer = receipt["transfer"] as? [String: Any], let nonce = transfer["nonce"] as? String,
              JSONSerialization.isValidJSONObject(transfer), let transferData = try? JSONSerialization.data(withJSONObject: transfer) else { return nil }
        do {
            try await DaemonActor.run {
                guard token.isValid else { throw DeviceSecurityRules.Failure.invalidTransfer }
                let value = try DeviceSecurityRules.transfer(transferData, nonce: nonce)
                _ = try DeviceTLSIdentity.load(pfx: Data(base64Encoded: value.configuration.pfx)!, password: value.configuration.password,
                    caDER: Data(base64Encoded: value.configuration.caDER)!, hostname: value.configuration.hostname)
                guard token.isValid else { throw DeviceSecurityRules.Failure.invalidTransfer }
                try DeviceSecurityStore().adopt(transferData, nonce: nonce)
            }
            guard token.isValid, isUsingExternalDaemon, Int(port) == currentPort else { return nil }
            return nonce
        } catch { DaemonLogger.shared.error("Device TLS owner custody was refused; no acknowledgement sent"); return nil }
    }

    /// A supervisor may restart Node before this client promotes. Return only
    /// freshly sealed authority to that admitted owner; never promote a replica.
    func returnDeviceSecurityCustody(_ text: String, token: BridgeDeliveryToken) async -> (nonce: String, transfer: String)? {
        let currentPort = Int(port)
        guard isUsingExternalDaemon, currentPort > 0, token.isValid,
              let data = text.data(using: .utf8), data.count <= 1024,
              let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = request["pid"] as? Int, LocalPeerOwnership.of(pid: pid) == .sameUser,
              let nonce = request["nonce"] as? String, DeviceCredentialRules.hex(nonce, count: 32),
              let expiresAt = request["expiresAt"] as? Double, expiresAt > Date().timeIntervalSince1970 * 1000 else { return nil }
        let health = await healthMonitor.probeHealth(currentPort, false)
        guard token.isValid, isUsingExternalDaemon, Int(port) == currentPort,
              health?["pid"] as? Int == pid, LocalPeerOwnership.of(pid: pid) == .sameUser,
              let security = health?["deviceSecurity"] as? [String: Any], security["state"] as? String == "replica" else { return nil }
        do {
            let transfer: String? = try await DaemonActor.run {
                guard token.isValid, Date().timeIntervalSince1970 * 1000 < expiresAt else { return nil }
                let store = DeviceSecurityStore()
                guard try store.read()?.role == .owner else { return nil }
                guard let sealed = try store.seal(nonce: nonce) else { return nil }
                return String(decoding: try JSONEncoder().encode(sealed), as: UTF8.self)
            }
            guard let transfer, token.isValid, isUsingExternalDaemon, Int(port) == currentPort else { return nil }
            return (nonce: nonce, transfer: transfer)
        } catch { DaemonLogger.shared.error("Device TLS custody return was refused"); return nil }
    }

    private func startHealthMonitor() {
        healthMonitorTask?.cancel()
        healthMonitorTask = Task { [weak self] in
            guard let self else { return }
            // Populate the menu bar devices section before the first 5s tick —
            // avoids a "flash of empty state" when the user opens the dropdown
            // immediately after app launch.
            await self.refreshDeviceSummary()
            while !Task.isCancelled {
                // Only accelerate consecutive confirmed refusals. A stalled
                // peer that still accepts TCP stays on the normal cadence.
                let confirming = self.isUsingExternalDaemon && self.externalFailureCount > 0
                do { try await self.healthMonitor.pause(.seconds(confirming ? 2 : 5)) } catch { return }
                guard !Task.isCancelled else { return }
                await self.checkDaemonHealth()
                guard !Task.isCancelled else { return }
                if self.externalFailureCount == 0 { await self.refreshDeviceSummary() }
            }
        }
    }

    private func checkDaemonHealth() async {
        let currentPort = Int(port)
        guard currentPort > 0 else { return }

        if isUsingExternalDaemon {
            // Patient probe + three consecutive dual-stack refusals: the Node daemon can stall its
            // single-threaded event loop past 2s under load (sync SQLite, hook
            // bursts) and a plain dev restart takes a few seconds — neither
            // should promote a rival hub. A false promotion is expensive: every
            // hub flip flaps serial/Pixoo ownership.
            let health = await healthMonitor.probeHealth(currentPort, true)
            guard !Task.isCancelled, isUsingExternalDaemon, Int(port) == currentPort else { return }
            let daemonAlive = (health?["mode"] as? String) == "daemon"
            if daemonAlive {
                externalFailureCount = 0
                // Keep the credential converged for as long as we are a client,
                // not just at the moment we became one: the incumbent can
                // rotate its token, and a promotion afterwards would otherwise
                // serve a credential no device on the LAN holds any more.
                // Same ownership gate as the attach itself — a daemon that
                // changed hands to another user mid-flight must stop feeding
                // this app its credential (defence in depth: the attach path
                // refuses a foreign daemon before we ever get here).
                if !LocalPeerOwnership.isForeignDaemon(health: health) {
                    do {
                        let changed = try await AuthManager.shared.adoptPeerToken(health?["pairingToken"] as? String, retirement: health?["pairingRetirement"])
                        if changed, AuthManager.shared.credentials.revision > 0 { await PairingWindowStore.shared.close() }
                    }
                    catch { DaemonLogger.shared.error("Peer pairing retirement was refused; local credentials retained") }
                    guard !Task.isCancelled, isUsingExternalDaemon, Int(port) == currentPort else { return }
                    if lastApmePeerSyncAt.map({ Date().timeIntervalSince($0) >= 60 }) ?? true {
                        let synced = await ApmeActivityHistory.syncFromPeer(
                            port: currentPort,
                            token: AuthManager.shared.token
                        )
                        if synced {
                            lastApmePeerSyncAt = Date()
                            DaemonLogger.shared.throttledDebug(
                                "APME", key: "peer-activity-sync",
                                "Merged external daemon activity into the local dashboard cache",
                                minInterval: 60
                            )
                        }
                    }
                }
                return
            }

            guard !isStarting else { return }
            // Takeover-yield window: a CLI daemon asked us to stand down and is
            // about to bind the canonical port. Don't promote back into the gap.
            if let yieldUntil, Date() < yieldUntil {
                DaemonLogger.shared.info("In takeover-yield window — deferring promotion to let the CLI daemon bind")
                return
            }
            // Promotion guard for the `daemon restart` (stop→start) window. A
            // missed health probe does NOT prove the port is free — during a
            // restart the successor rebinds within a beat, so the port stays
            // held by SOMEONE the whole time. Promoting into that window makes
            // us bind a FALLBACK port (9121), rewrite daemon.json to it, then
            // immediately reclaim/demote once 9120 answers again — a thrash
            // that (a) clobbers daemon.json out from under other clients and
            // (b) leaves this app's own client connection stuck reconnecting.
            // If the canonical port is still held, the owner is almost
            // certainly just restarting: stay in client mode and keep probing
            // so we reattach cleanly the moment it answers. Only a genuinely
            // dead daemon refuses TCP on both families → real promotion.
            let status = await healthMonitor.portStatus(currentPort)
            guard !Task.isCancelled, isUsingExternalDaemon, Int(port) == currentPort else { return }
            guard status == .notListening else {
                externalFailureCount = 0
                DaemonLogger.shared.throttledDebug(
                    "Daemon", key: "external-retained:\(currentPort)",
                    "External daemon on \(currentPort) missed health probes, TCP status \(status) — staying in client mode",
                    minInterval: 30)
                return
            }
            externalFailureCount += 1
            guard externalFailureCount >= 3 else { return }
            DaemonLogger.shared.error("External daemon on port \(currentPort) disappeared — promoting this app to own the daemon")
            server = nil
            isRunning = false
            // The external daemon is gone and we are about to bind: this is
            // the one edge that IS a promotion.
            changeOwnership(.tookOwnership)
            port = 0
            readyUrl = nil
            errorMessage = nil
            externalFailureCount = 0
            start(reclaiming: currentPort)
            return
        }

        // In-process daemon: trust in-memory state. Self-HTTP probing created a
        // restart loop when URLSession got bogged down by dead sibling relays or
        // slow Pixoo pushes — a transient 2-second self-probe timeout was killing
        // a perfectly healthy server. If we hold a live `server` reference and
        // `isRunning`, the listener is up; no probe is needed for liveness.
        guard isRunning, server != nil else { return }
        localFailureCount = 0
        await reclaimCanonicalPortIfNeeded()
    }

    /// While this hub runs on a fallback port, watch the canonical (configured)
    /// port every health tick. A hub stranded on 9121 is invisible to clients
    /// that resolve the canonical port, and running there next to a returning
    /// sibling daemon flaps serial/Pixoo ownership. Two exits:
    ///   - a healthy daemon owns the canonical port again → stand down to
    ///     client mode (no rival hub, no eviction round-trip needed)
    ///   - the canonical port became free → rebind onto it immediately
    private func reclaimCanonicalPortIfNeeded() async {
        guard isOnFallbackPort, !isStarting, !isReclaimingPort,
              isRunning, let current = server else { return }
        let generation = localStartupGeneration
        let canonical = localStartup.configuration().port
        guard Int(port) != canonical else { return }
        isReclaimingPort = true
        defer { isReclaimingPort = false }

        let health = await healthMonitor.probeHealth(canonical, true)
        guard owns(current, generation: generation) else { return }
        if let health, (health["mode"] as? String) == "daemon" {
            // Another user's daemon on the canonical port is not a hub to
            // concede to — standing down for it would trade a working hub for
            // a client session showing someone else's work. Keep the fallback
            // port and stop trying to reclaim into them.
            if LocalPeerOwnership.isForeignDaemon(health: health) {
                DaemonLogger.shared.throttledDebug(
                    "Daemon", key: "reclaim-foreign:\(canonical)",
                    "Canonical port \(canonical) is held by another user's daemon — keeping fallback port \(port)",
                    minInterval: 60)
                return
            }
            DaemonLogger.shared.info("Healthy daemon reappeared on canonical port \(canonical) — standing down fallback-port hub (\(port)) to client mode")
            guard await standDownServer(current, resuming: .connect(canonical)) else { return }
            await connectToExternalDaemon(port: canonical)
            return
        }
        let status = await healthMonitor.portStatus(canonical)
        guard owns(current, generation: generation), status == .notListening else { return }
        // No TCP listener does not guarantee NWListener can bind: NECP can
        // retain a reservation after listener cancellation. When
        // we've actually watched that happen recently, believe the listener over
        // the probe — reclaiming costs a full teardown of a WORKING fallback hub
        // (and a device-module restart) to land right back here.
        guard !failedBindPorts.contains(canonical) else {
            DaemonLogger.shared.throttledDebug(
                "Daemon", key: "reclaim-blocked:\(canonical)",
                "Canonical port \(canonical) has no TCP listener but NWListener failed on it recently — staying on fallback port \(port)",
                minInterval: 60)
            return
        }
        DaemonLogger.shared.info("Canonical port \(canonical) is free — reclaiming it from fallback port \(port)")
        guard await standDownServer(current, resuming: .start) else { return }
        let transition = localStartupGeneration
        // Scheduled, not called inline: `start()` guards re-entry with
        // `isStarting` and clears it in its Task's `defer`, so a start() reached
        // from inside that Task is swallowed with no log and no retry. Hopping
        // first lets the defer run. (Same rule as the three other call sites.)
        Task { @MainActor [weak self] in
            guard let self, self.localStartupIsCurrent(transition) else { return }
            self.start()
        }
    }

    /// Yield the canonical port to an incoming CLI (Node) daemon that requested
    /// takeover via `POST /stand-down`. Completes the two-tier upgrade path in
    /// the reverse startup order (app-first, then `agentdeck daemon start`):
    /// without this the Node daemon sees our `/health` (`mode: daemon`) and
    /// exits "already running", so the user never gets the full CLI feature set.
    ///
    /// Sets a yield window (suppresses promotion so we don't re-grab the port in
    /// the gap), tears down the in-process server, then connects as a client to
    /// the canonical port — the patient probe in `connectToExternalDaemon` waits
    /// for the CLI to bind. If the CLI never appears (crash), normal promotion
    /// resumes after the window: we won't be left daemonless.
    func standDownForTakeover() {
        guard isSelfDaemon, let current = server else {
            DaemonLogger.shared.info("Stand-down requested but this app is not the in-process daemon owner — ignoring")
            return
        }
        let canonical = localStartup.configuration().port
        DaemonLogger.shared.info("Stand-down requested by CLI daemon — yielding port \(port), becoming a client of \(canonical)")
        yieldUntil = Date().addingTimeInterval(Self.takeoverYieldSeconds)
        Task { @MainActor in
            guard await standDownServer(current, resuming: .connect(canonical)) else { return }
            await connectToExternalDaemon(port: canonical)
        }
    }

    /// Tear down the in-process server for a deliberate state transition,
    /// clearing the fallback-port bookkeeping so the next start()/client
    /// connect targets the canonical port. Suppresses the server's onShutdown
    /// callback — that path auto-transitions to external-daemon mode, and the
    /// caller here chooses the next state itself.
    private func standDownServer(_ current: any InProcessDaemonRuntime, resuming transition: OwnershipTransition) async -> Bool {
        guard server === current else { return false }
        invalidateExternalAttach()
        beginLocalTeardown()
        sessionOverridePort = nil
        fallbackAttempted = false
        // NOTE: failedBindPortsAt is deliberately NOT cleared here. It is
        // NWListener bind-failure learning, not fallback-port bookkeeping, and
        // clearing it is what let reclaim thrash against an unbindable canonical
        // port every health tick.
        isOnFallbackPort = false
        bindFailureReason = nil
        blockingProcesses = []
        // Backstop. `shutdown()` bounds its own slow stages, so this should
        // never fire — but every caller of this function goes on to rebind a
        // port or hand one over, and `reclaimCanonicalPortIfNeeded` clears its
        // `isReclaimingPort` guard through a `defer` that a suspended await can
        // never reach. An unbounded wait here does not just delay the reclaim,
        // it permanently disables the retry that would have caught it.
        return await waitForAutomaticTeardown(resuming: transition)
    }

    // MARK: - Signal Handling

    private func setupSignalHandler() {
        // Ignore default SIGTERM/SIGINT behavior so DispatchSource handles them
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)

        let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSource.setEventHandler { [weak self] in
            Self.handleTerminationSignal(name: "SIGTERM", service: self)
        }
        termSource.resume()
        self.signalSource = termSource

        let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSource.setEventHandler { [weak self] in
            Self.handleTerminationSignal(name: "SIGINT", service: self)
        }
        intSource.resume()
        self.sigintSource = intSource

        // Both handlers above run on the main queue, and so does the 5 s exit
        // they arm. These start their own timer off it, so a busy main thread
        // cannot hold a quit open (makeTerminationBackstop says why).
        terminationBackstops = [SIGTERM, SIGINT].map { makeTerminationBackstop(signal: $0, after: 8) }
    }

    private static func handleTerminationSignal(name: String, service: DaemonService?) {
        DaemonLogger.shared.info("\(name) received — initiating clean shutdown")
        // Remove daemon.json immediately so next launch isn't blocked by stale guard
        let daemonFile = AgentDeckPaths.daemonJson
        try? FileManager.default.removeItem(at: daemonFile)
        let crashLog = AgentDeckPaths.daemonCrashLog
        let entry = "[\(ISO8601DateFormatter().string(from: Date()))] \(name) — clean shutdown initiated\n"
        if let data = entry.data(using: .utf8) {
            if FileManager.default.fileExists(atPath: crashLog.path) {
                if let handle = try? FileHandle(forWritingTo: crashLog) {
                    handle.seekToEndOfFile()
                    handle.write(data)
                    handle.closeFile()
                }
            } else {
                try? data.write(to: crashLog)
            }
        }
        // Bounded shutdown: exit after 5s even if cleanup hangs
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) {
            NSLog("[AgentDeck] Signal shutdown timeout — forcing exit")
            Darwin.exit(0)
        }
        Task { @MainActor in
            await service?.stop()
            Darwin.exit(0)
        }
    }

    // MARK: - Login Item (auto-start at login)

    func registerLoginItem() {
        if #available(macOS 13.0, *) {
            let service = SMAppService.mainApp
            do {
                try service.register()
                DaemonLogger.shared.info("Registered as login item")
            } catch {
                DaemonLogger.shared.error("Failed to register login item: \(error)")
            }
        }
    }

    func unregisterLoginItem() {
        if #available(macOS 13.0, *) {
            let service = SMAppService.mainApp
            do {
                try service.unregister()
            } catch {
                DaemonLogger.shared.error("Failed to unregister login item: \(error)")
            }
        }
    }

    var isLoginItemEnabled: Bool {
        if #available(macOS 13.0, *) {
            return SMAppService.mainApp.status == .enabled
        }
        return false
    }

    @DaemonActor private static let externalCodexUsage = CodexAccountUsageClient()

    @DaemonActor
    private static func readExternalCodexUsage() async -> [RemoteUsageWindow] {
        let usageAPI = UsageAPIClient.shared
        await externalCodexUsage.refresh(credential: usageAPI.codexUsageCredential())
        let now = Date()
        let account = externalCodexUsage.snapshot(passive: nil, credential: usageAPI.codexUsageCredential(), now: now)
        return RemoteUsageWindow.codexAccount(account, plan: usageAPI.codexAuthStatus?.planType, at: now)
    }

    func remoteAccountUsage(relayedZai: (String) -> [RemoteUsageWindow]) async -> [RemoteUsageWindow] {
        if isSelfDaemon, let daemon = server as? DaemonServer {
            let windows = await daemon.remoteAccountUsage()
            return isSelfDaemon && server === daemon ? windows : []
        }
        guard isUsingExternalDaemon, let readyUrl else { return [] }
        let generation = externalAttachGeneration
        // Legacy Node frames can mix account and model pools. Use the same
        // credential-bound native account reader as the in-process daemon.
        let codex = await Self.readExternalCodexUsage()
        guard isUsingExternalDaemon, externalAttachGeneration == generation, self.readyUrl == readyUrl else { return [] }
        return codex + relayedZai(readyUrl)
    }

    func localOriginForSession(_ reference: AttentionSessionReference) async -> IslandOrigin? {
        func receiver() -> IslandReceiver? {
            IslandReceiver(ownership, ready: readyUrl, generation: islandReceiverGeneration, endpoint: reference.endpoint)
        }
        guard let initial = receiver() else { return nil }
        let origin: IslandOrigin?
        switch initial.owner {
        case .none: return nil
        case .selfOwned:
            guard isSelfDaemon, let daemon = server as? DaemonServer else { return nil }
            origin = await daemon.localOriginForSession(reference.sessionID)
            guard server === daemon else { return nil }
        case .external:
            let generation = externalAttachGeneration
            origin = await IslandOriginResponse.fetch(reference.sessionID, port: initial.port)
            guard externalAttachGeneration == generation else { return nil }
        }
        guard !Task.isCancelled, receiver() == initial else { return nil }
        return origin
    }

    /// A private identity stays in this process even if the local port changes
    /// owners while the user is choosing the file. Never fall back to HTTP.
    func installDeviceIdentity(_ data: Data, expectedPort: Int) async throws {
        guard isSelfDaemon, let daemon = server as? DaemonServer,
              expectedPort > 0, Int(daemon.port) == expectedPort, daemon.port == port else {
            throw DeviceSecurityRules.Failure.unavailable
        }
        try await daemon.installDeviceIdentity(data)
        guard isSelfDaemon, server === daemon else { throw DeviceSecurityRules.Failure.unavailable }
    }

    // MARK: - Device Summary Refresh

    /// Refresh only the edited provider; keep sessions and devices connected.
    func refreshZaiUsage() async -> Bool {
        guard let server, !isUsingExternalDaemon else { return false }
        return await server.refreshZaiUsage(configurationChanged: true)
    }

    /// Refresh the published `deviceSummary` from the running daemon's
    /// in-process module snapshots. Called on each health-monitor tick.
    /// Zero network — snapshots come straight from the module actors.
    func refreshDeviceSummary() async {
        guard let server else {
            if isUsingExternalDaemon, port > 0,
               let health = await healthMonitor.probeHealth(Int(port), false),
               let modules = health["modules"] as? [String: Any] {
                let summary = DeviceSummary.make(fromModuleHealth: modules)
                if summary != deviceSummary {
                    deviceSummary = summary
                }
                return
            }
            if !deviceSummary.isEmpty { deviceSummary = DeviceSummary() }
            return
        }
        var summary = DeviceSummary()

        // D200H (Ulanzi Studio plugin presence)
        // One hop to the daemon's executor for all four — see
        // DaemonServer.deviceStatusSnapshots().
        let snapshots = await server.deviceStatusSnapshots()

        if let d200h = snapshots.d200h {
            summary.d200h = DeviceSummary.makeD200hEntry(from: d200h)
        }

        // Pixoo (LED panels over HTTP)
        if let pixoo = snapshots.pixoo {
            summary.pixoo = DeviceSummary.makePixooEntries(from: pixoo)
        }

        // ESP32 serial boards
        if let serial = snapshots.serial {
            summary.serial = DeviceSummary.makeSerialEntries(from: serial)
        }

        // ADB (Android devices)
        if let adb = snapshots.adb {
            summary.adb = DeviceSummary.makeAdbEntries(from: adb)
        }

        if summary != deviceSummary {
            deviceSummary = summary
        }
    }
}

// MARK: - DeviceSummary

struct DeviceSummary: Equatable {
    var d200h: DeviceEntry?
    var pixoo: [DeviceEntry] = []
    var serial: [DeviceEntry] = []
    var adb: [DeviceEntry] = []

    var isEmpty: Bool {
        d200h == nil && pixoo.isEmpty && serial.isEmpty && adb.isEmpty
    }

    var allEntries: [DeviceEntry] {
        var out: [DeviceEntry] = []
        if let d200h { out.append(d200h) }
        out.append(contentsOf: pixoo)
        out.append(contentsOf: serial)
        out.append(contentsOf: adb)
        return out
    }

    static func make(fromModuleHealth modules: [String: Any]) -> DeviceSummary {
        var summary = DeviceSummary()
        if let d200h = modules["d200h"] as? [String: Any] {
            summary.d200h = makeD200hEntry(from: d200h)
        }
        if let pixoo = modules["pixoo"] as? [String: Any] {
            summary.pixoo = makePixooEntries(from: pixoo)
        }
        if let serial = modules["serial"] as? [String: Any] {
            summary.serial = makeSerialEntries(from: serial)
        }
        if let adb = modules["adb"] as? [String: Any] {
            summary.adb = makeAdbEntries(from: adb)
        }
        return summary
    }

    // MARK: Builders (each converts the `[String: Any]` module snapshot
    // into a typed DeviceEntry for the menu bar). Filters out modules that
    // aren't actually attached (e.g. zero-Pixoo installs) so empty hardware
    // pools don't show up as ghost rows.

    static func makeD200hEntry(from d: [String: Any]) -> DeviceEntry {
        let connected = d["connected"] as? Bool ?? false

        let status: DeviceStatus
        var subtitle: String?
        if connected {
            status = .connected
            subtitle = "via Ulanzi Studio"
        } else {
            // Defensive only: both daemons omit the `d200h` key entirely while
            // the plugin is disconnected, so this entry is never built.
            status = .idle
            subtitle = "plugin disconnected"
        }
        return DeviceEntry(
            id: "d200h",
            kind: .d200h,
            title: "D200H",
            subtitle: subtitle,
            status: status
        )
    }

    static func makePixooEntries(from d: [String: Any]) -> [DeviceEntry] {
        let ips = d["deviceIps"] as? [String] ?? []
        let hasFrame = d["hasFrame"] as? Bool ?? false
        let dimmed = d["displayDimmed"] as? Bool ?? false
        let lastError = d["lastPushError"] as? String
        let deviceRows = d["devices"] as? [[String: Any]] ?? []
        return ips.enumerated().map { idx, ip in
            let row = deviceRows.first { $0["ip"] as? String == ip }
            let failures = row?["failures"] as? Int ?? 0
            let backedOff = row?["backedOff"] as? Bool ?? false
            let online = row?["online"] as? Bool ?? true
            let status: DeviceStatus
            let subtitle: String
            if backedOff || !online {
                status = .error("backed off")
                subtitle = "\(ip) · retry paused"
            } else if let lastError, !lastError.isEmpty {
                status = .reconnecting
                subtitle = failures > 0 ? "\(ip) · retrying (\(failures))" : "\(ip) · retrying"
            } else if hasFrame {
                status = .connected
                subtitle = dimmed ? "\(ip) · dimmed" : "streaming · \(ip)"
            } else {
                status = .reconnecting
                subtitle = "\(ip) · warming up"
            }
            return DeviceEntry(
                id: "pixoo-\(ip)",
                kind: .pixoo,
                title: "Pixoo \(idx + 1)",
                subtitle: subtitle,
                status: status
            )
        }
    }

    static func makeSerialEntries(from d: [String: Any]) -> [DeviceEntry] {
        let conns = d["connections"] as? [[String: Any]] ?? []
        let globalOpenErr = (d["lastOpenError"] as? String) ?? (d["lastError"] as? String)
        return conns.compactMap { conn in
            let port = conn["port"] as? String ?? "?"
            let connected = conn["connected"] as? Bool ?? false
            let info = conn["deviceInfo"] as? [String: Any]
            let board = info?["board"] as? String
            let version = info?["version"] as? String
            let wifiConnected = info?["wifiConnected"] as? Bool ?? false

            let title = board.map { "ESP32 \($0)" } ?? "ESP32 (\(port))"
            var subtitleBits: [String] = []
            if let version { subtitleBits.append("v\(version)") }
            subtitleBits.append(wifiConnected ? "wifi" : "no-wifi")
            subtitleBits.append(port)

            let status: DeviceStatus
            if connected {
                status = .connected
            } else if let globalOpenErr, !globalOpenErr.isEmpty {
                status = .error(globalOpenErr)
            } else {
                status = .reconnecting
            }
            return DeviceEntry(
                id: "serial-\(port)",
                kind: .serial,
                title: title,
                subtitle: subtitleBits.joined(separator: " · "),
                status: status
            )
        }
    }

    static func makeAdbEntries(from d: [String: Any]) -> [DeviceEntry] {
        let available = d["available"] as? Bool ?? false
        let devices = d["devices"] as? [String] ?? []
        let readyCount = d["reverseReadyCount"] as? Int ?? 0
        let lastError = d["lastError"] as? String
        if !available || devices.isEmpty { return [] }
        return devices.enumerated().map { idx, serial in
            let reverseReady = idx < readyCount
            let status: DeviceStatus
            if reverseReady {
                status = .connected
            } else if let lastError, !lastError.isEmpty {
                status = .error(lastError)
            } else {
                status = .reconnecting
            }
            return DeviceEntry(
                id: "adb-\(serial)",
                kind: .adb,
                title: "Android",
                subtitle: serial,
                status: status
            )
        }
    }
}

struct DeviceEntry: Identifiable, Equatable {
    let id: String
    let kind: DeviceKind
    let title: String
    let subtitle: String?
    let status: DeviceStatus
}

enum DeviceKind: Equatable {
    case d200h
    case pixoo
    case serial
    case adb

    var symbolName: String {
        switch self {
        case .d200h:  return "keyboard"
        case .pixoo:  return "square.grid.3x3.fill"
        case .serial: return "cpu"
        case .adb:    return "iphone"
        }
    }
}

enum DeviceStatus: Equatable {
    case connected
    case reconnecting
    case idle
    case error(String)

    var dotColor: String {  // keyed name; resolved to SwiftUI Color at render time
        switch self {
        case .connected:    return "green"
        case .reconnecting: return "orange"
        case .idle:         return "gray"
        case .error:        return "red"
        }
    }

    var shortLabel: String {
        switch self {
        case .connected:      return "connected"
        case .reconnecting:   return "reconnecting"
        case .idle:           return "idle"
        case .error(let msg): return msg
        }
    }
}

/// Arms a forced exit `seconds` after `signal` arrives, from a queue of its own.
///
/// DaemonService handles SIGTERM on the main queue and arms its 5 s forced exit
/// inside that handler, so a busy main thread delays both. A local deployment
/// measured the handler 5 to 6 s and about 40 s after its SIGTERM (2026-10-17
/// and 10-18), and the app quit after the deployment had given up.
/// This source shares nothing with the main thread, so the exit happens
/// whatever the main thread is doing. The caller must have set the signal to
/// SIG_IGN, as for any dispatch signal source.
///
/// Declared at file scope and `nonisolated` on purpose: a closure formed inside
/// a @MainActor method inherits that isolation, and its runtime check traps when
/// the closure runs on another queue (.claude/rules/swift-daemon.md).
nonisolated func makeTerminationBackstop(
    signal: Int32,
    after seconds: Double,
    queue: DispatchQueue = DispatchQueue(label: "bound.serendipity.agentdeck.termination-backstop"),
    action: @escaping @Sendable () -> Void = {
        NSLog("[AgentDeck] Signal shutdown backstop — forcing exit")
        Darwin.exit(0)
    }
) -> DispatchSourceSignal {
    let source = DispatchSource.makeSignalSource(signal: signal, queue: queue)
    source.setEventHandler {
        queue.asyncAfter(deadline: .now() + seconds, execute: action)
    }
    source.resume()
    return source
}

#endif
