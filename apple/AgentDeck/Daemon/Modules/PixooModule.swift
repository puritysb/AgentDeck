#if os(macOS)
// PixooModule.swift — Pixoo64 LED matrix device support
// Ported from bridge/src/modules/pixoo-module.ts + pixoo-bridge.ts (core)

import Foundation

struct PixooDevice: Codable, Equatable, Sendable {
    let ip: String
    var name: String?
    var brightness: Int?
    /// Motion. Unset/`single-frame` = the aquarium as safe single frames; `tide` =
    /// the Pixoo-native scene (PixooTide.swift), one closed loop the device plays
    /// itself. `loop` uses the fixed common baked aquarium pixel core.
    var animation: String?

    var isBakedLoop: Bool { animation == "loop" }
    var isTide: Bool { animation == "tide" }
}

/// Is the panel still showing what WE last uploaded? Three answers, not two:
/// `unknown` (a query failed, or the device is backed off) must never read as
/// `stale`, or a flaky link re-uploads forever — the caller retains and asks again.
enum PixooDeviceContent: Equatable { case ours, stale, unknown }

struct PixooAdaptivePushPolicy {
    enum Mode: String { case activeSingle = "single-frame", idle, loop }

    static let stateChangeFloorSec: TimeInterval = Double(PixooLoopPolicy.stateChangeFloorMs) / 1000
    static let idleRefreshSec: TimeInterval = Double(PixooLoopPolicy.idleRefreshMs) / 1000
    static let activeFrameRefreshSec: TimeInterval = Double(PixooLoopPolicy.activeFrameRefreshMs) / 1000
    static let channelReassertGuardSec: TimeInterval = 30

    static func mode(active: Bool, loopEnabled: Bool = false) -> Mode {
        active ? (loopEnabled ? .loop : .activeSingle) : .idle
    }

    static func interval(stateChanged: Bool, mode: Mode) -> TimeInterval {
        if mode == .loop { return Double(stateChanged ? PixooLoopPolicy.loopStateChangeFloorMs : PixooLoopPolicy.loopRefreshMs) / 1000 }
        if stateChanged { return stateChangeFloorSec }
        switch mode {
        case .activeSingle: return activeFrameRefreshSec
        case .idle: return idleRefreshSec
        case .loop: return Double(PixooLoopPolicy.loopRefreshMs) / 1000
        }
    }
}

private final class PixooSettingsDataBox: @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?

    func set(_ data: Data?) {
        lock.lock()
        self.data = data
        lock.unlock()
    }

    func get() -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return data
    }
}

actor PixooModule: DeviceModule {
    private struct DeviceLogState: Sendable {
        var successCount = 0
        var consecutiveFailures = 0
        var lastSuccessLogAt: Date?
        var lastFailureMessage: String?
        var backoffUntil: Date?
    }

    /// Lock-protected mirror of fields that sync cross-actor callers need
    /// (e.g. @MainActor `DaemonServer.buildModuleHealthSync()` and the
    /// `/pixoo.bmp` HTTP handler). Actor-isolated methods call
    /// `refreshShadow()` after each mutation so `statusSnapshot()` can
    /// stay `nonisolated` — actor isolation protects the real storage
    /// (`deviceLogStates` etc.) from the torn-read race that crashed the
    /// daemon on 2026-04-19, while sync callers keep their sync API.
    private final class Shadow: @unchecked Sendable {
        private let lock = NSLock()
        private var snapshot: [String: Any] = [
            "configuredDeviceCount": 0,
            "deviceIps": [String](),
            "hasFrame": false,
            "displayDimmed": false,
            "lastPushAtMs": NSNull(),
            "lastPushError": NSNull(),
            "devices": [[String: Any]](),
        ]
        private var frame: Data?

        func writeSnapshot(_ s: [String: Any]) {
            lock.lock(); defer { lock.unlock() }
            snapshot = s
        }
        func readSnapshot() -> [String: Any] {
            lock.lock(); defer { lock.unlock() }
            return snapshot
        }
        func writeFrame(_ f: Data?) {
            lock.lock(); defer { lock.unlock() }
            frame = f
        }
        func readFrame() -> Data? {
            lock.lock(); defer { lock.unlock() }
            return frame
        }
    }

    nonisolated let name = "pixoo"
    private nonisolated let shadow = Shadow()

    private var devices: [PixooDevice] = []
    private var renderTask: Task<Void, Never>?
    private var probeTask: Task<Void, Never>?
    private var reassertTask: Task<Void, Never>?
    private var settingsReloadTask: Task<Void, Never>?
    /// Fires when refreshShadow detects a user-visible field change
    /// (configuredDeviceCount, per-device online/failures/backedOff,
    /// displayDimmed). DaemonServer wires this to broadcastStateUpdate().
    private var onStateChanged: (@Sendable () -> Void)?
    private var lastBroadcastDigest: String?

    func setOnStateChanged(_ handler: @escaping @Sendable () -> Void) {
        self.onStateChanged = handler
    }

    // Circuit breaker — thresholds aligned with the Node bridge (pixoo-client.ts:
    // BACKOFF_THRESHOLD=6, BACKOFF_MAX_MS=60s). threshold=1 marked the device
    // offline on a single transient drop and the 300s cap stretched recovery to
    // 5 minutes per probe; Node tolerates 6 failures and re-tests within a minute.
    // (Node probes every 5s; this module every 15s — cadence intentionally slower.)
    private let backoffThreshold = 6
    private let backoffInitialSec: TimeInterval = 30
    private let backoffMaxSec: TimeInterval = 60
    private let probeIntervalSec: TimeInterval = 15
    private let settingsReloadIntervalSec: TimeInterval = 5
    // Mirrors Node bridge's CHANNEL_REASSERT_MS — re-issues Channel/SetIndex
    // periodically so a Pixoo that drifted out of "Custom" channel mode
    // (brownout, firmware glitch) recovers without waiting for the 80s PicID
    // overflow cycle.
    private let channelReassertIntervalSec: TimeInterval = 300
    // Baked loops are explicit opt-in; default motion stays single-frame.
    // Each animation request carries exactly one frame, with shared bounds.
    private let pushTimeout: TimeInterval = Double(PixooLoopPolicy.uploadTimeoutMs) / 1000
    // Probe failures past this point indicate the daemon's outbound HTTP path
    // (URLSession + macOS NW stack) is stuck in a way local mitigation can't
    // unblock — escalate with one ERROR log so the user knows to restart.
    private let deepHangProbeFailures = 6
    private var lastPushError: String?
    private var lastPushAt: Date?
    private var devicePicIds: [String: Int] = [:]
    private var deviceLogStates: [String: DeviceLogState] = [:]
    private var lastPushedFrames: [String: Data] = [:]
    private var deviceLastPushTime: [String: Date] = [:]
    // Tide devices upload a closed loop rarely (PixooTide.decision) instead of
    // pushing frames on a timer: what was uploaded, and when to try again.
    private var deviceTideUploaded: [String: PixooTide.UploadRecord] = [:]
    private var deviceTideRetryAt: [String: Date] = [:]
    private var lastStateDigest: String?
    private var lastBakedDigestByIP: [String: String] = [:]
    private var isPushing = false
    private var isStopped = false
    private let renderer = PixooRenderer()
    private var bakedRenderer: PixooBakedRenderer?
    private var deviceLoopCooldownUntil: [String: Date] = [:]
    private var displayEpoch = 0
    private var bakedState: [String: Any]?
    private var bakedUsage: [String: Any]?
    private var bakedTimeline: [[String: Any]] = []
    private let now: @Sendable () -> Date
    private let settingsLoader: @Sendable () -> [PixooDevice]
    private let commandTransport: (@Sendable (String, Data, TimeInterval) async -> Data?)?

    init(settingsLoader: @escaping @Sendable () -> [PixooDevice] = { PixooModule.loadDevices() },
         now: @escaping @Sendable () -> Date = { Date() },
         commandTransport: (@Sendable (String, Data, TimeInterval) async -> Data?)? = nil) {
        self.settingsLoader = settingsLoader; self.now = now; self.commandTransport = commandTransport
    }
    private func bakedCore() throws -> PixooBakedRenderer {
        if let bakedRenderer { return bakedRenderer }
        let core = try PixooBakedRenderer(); bakedRenderer = core; return core
    }
    private func loopEnabled(_ device: PixooDevice, at date: Date) -> Bool {
        device.isBakedLoop && date >= (deviceLoopCooldownUntil[device.ip] ?? .distantPast)
    }
    // Long-lived session for probes/pushes. NOT `let`: when the NW stack wedges
    // this session deep-hangs while fresh sessions (sweep probes, curl) still
    // work, so recovery replaces it wholesale — see rebuildURLSession().
    private var urlSession: URLSession = PixooModule.makeURLSession()

    private static func makeURLSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 3
        config.httpMaximumConnectionsPerHost = 1
        config.waitsForConnectivity = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }

    /// Self-heal for the documented "outbound HTTP stuck NW-stack-deep" state:
    /// drop every in-flight request with the wedged session and start clean.
    private func rebuildURLSession(reason: String) {
        DaemonLogger.shared.info("[Pixoo] Rebuilding URLSession (\(reason))")
        urlSession.invalidateAndCancel()
        urlSession = Self.makeURLSession()
    }
    private var atmosphere = ""
    func setAtmosphere(_ stamp: String) {
        guard stamp != atmosphere else { return }
        atmosphere = stamp
        lastBakedDigestByIP.removeAll()
        deviceTideUploaded.removeAll()
        lastStateDigest = nil
    }

    private let frameWidth = 64
    private let frameHeight = 64
    private let requestTimeout: TimeInterval = 2
    private let picIdResyncThreshold = PixooLoopPolicy.picIdResyncThreshold
    private let successLogInterval = 30
    private let successLogMinInterval: TimeInterval = 30
    private static let gammaLUT: [UInt8] = PixooLoopPolicy.gammaLUT.map { UInt8($0) }

    func start() async {
        isStopped = false
        await reloadDevicesFromSettings(reason: "startup", force: true)

        // Capture immutable intervals into Tasks so the unstructured closures
        // don't need to hop back onto the actor just to read a let.
        let probeInterval = probeIntervalSec
        let settingsReloadInterval = settingsReloadIntervalSec
        let reassertInterval = channelReassertIntervalSec

        // Start render loop — check for state changes and push sequences
        renderTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                await self?.checkAndPush()
            }
        }

        // Probe loop — check backed-off devices periodically for recovery
        probeTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(probeInterval))
                await self?.probeBackedOffDevices()
            }
        }

        // Channel reassert loop — Node bridge does this every 30s to nudge
        // Pixoo firmware back into Custom channel after brownouts. Skipped for
        // backed-off devices (probe path handles those).
        reassertTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(reassertInterval))
                await self?.reassertChannels()
            }
        }

        // Settings can be edited from the dashboard while the daemon is
        // already running. Keep Pixoo alive even when startup had zero
        // configured devices, otherwise the UI reports a ghost offline device
        // until a manual restart.
        settingsReloadTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(settingsReloadInterval))
                await self?.reloadDevicesFromSettings(reason: "settings reload")
            }
        }

        // Zero-config: Pixoo doesn't advertise over mDNS, so when nothing is
        // configured run a one-shot bounded LAN subnet sweep in the background
        // (no permission prompt — plain local HTTP, App-Store-safe). Found
        // devices are persisted and picked up by the settings reload. Skipped
        // once any device is configured.
        Task { [weak self] in await self?.autoDiscoverIfNeeded() }

        refreshShadow()
    }

    func stop() async {
        isStopped = true; displayEpoch += 1
        // Cancel the render loop and wait for the in-flight iteration to finish
        // its current URLSession request. Without the await, stop() returns
        // immediately while pushFrame() is still blocked on a 2s HTTP timeout to
        // an unreachable Pixoo — the orphaned URL requests stretch shutdown past
        // the 10s semaphore and leave the process in `?E` state at exit.
        probeTask?.cancel()
        await probeTask?.value
        probeTask = nil
        reassertTask?.cancel()
        await reassertTask?.value
        reassertTask = nil
        settingsReloadTask?.cancel()
        await settingsReloadTask?.value
        settingsReloadTask = nil
        renderTask?.cancel()
        await renderTask?.value
        renderTask = nil

        displayEpoch += 1
        bakedRenderer?.clear(); lastBakedDigestByIP.removeAll()
        // Replace the last rendered frame with an OFFLINE placeholder before
        // tearing down, so the Pixoo hardware doesn't stay frozen on a stale
        // creature scene after the daemon goes away. Matches Node's
        // stopPixooBridge() behavior.
        await pushOfflineFrame()
        deviceTideUploaded.removeAll()
        deviceTideRetryAt.removeAll()
        deviceLoopCooldownUntil.removeAll(); bakedRenderer?.clear(); lastBakedDigestByIP.removeAll(); displayEpoch += 1
    }

    private func pushOfflineFrame() async {
        await pushOfflineFrame(to: devices, updateShadow: true)
    }

    /// Push the OFFLINE placeholder to a specific set of devices.
    ///
    /// Used for full teardown (`stop()`, which also refreshes the shadow) and for
    /// devices the user just removed in Settings. A Pixoo holds the last frame it was
    /// sent, so dropping one from the roster without a farewell leaves a stale creature
    /// scene on hardware AgentDeck no longer drives. Removal passes
    /// `updateShadow: false` because the remaining devices still own the shadow frame.
    private func pushOfflineFrame(to list: [PixooDevice], updateShadow: Bool) async {
        let targets = list.filter { !isBackedOff($0.ip) }
        guard !targets.isEmpty else { return }
        let frame = renderer.renderDisconnectedFrame()
        if updateShadow { shadow.writeFrame(frame) }

        let pushes = Task { [weak self] in
            guard let self else { return }
            await withTaskGroup(of: Void.self) { group in
                for device in targets {
                    group.addTask { await self.pushSequenceToDevice(device, frames: [frame]) }
                }
            }
        }
        let deadline = Task {
            try? await Task.sleep(for: .seconds(2))
            pushes.cancel()
        }
        await pushes.value
        deadline.cancel()
        refreshShadow()
    }

    func handleWake() async {
        await reloadDevicesFromSettings(reason: "wake")
        DaemonLogger.shared.info("Pixoo wake recovery — clearing PicID cache for \(devices.count) device(s)")
        devicePicIds.removeAll()
        deviceLogStates.removeAll()
        lastPushedFrames.removeAll()
        deviceLastPushTime.removeAll()
        deviceTideUploaded.removeAll()
        deviceTideRetryAt.removeAll()
        deviceLoopCooldownUntil.removeAll(); bakedRenderer?.clear(); lastBakedDigestByIP.removeAll(); displayEpoch += 1
        lastPushError = nil
        // Re-sync PicID from each device (may have rebooted during sleep)
        for device in devices {
            await prepareDevice(device)
        }
        refreshShadow()
    }

    nonisolated func statusSnapshot() -> [String: Any] {
        shadow.readSnapshot()
    }

    nonisolated func currentFrame() -> Data? {
        shadow.readFrame()
    }

    /// Rebuilds the shadow and broadcasts when the digest of user-visible
    /// fields changes. `lastPushAtMs` is excluded (333ms render tick).
    private func refreshShadow() {
        let snapshot = buildSnapshot()
        shadow.writeSnapshot(snapshot)
        let digest = broadcastDigest(snapshot: snapshot)
        if digest != lastBroadcastDigest {
            lastBroadcastDigest = digest
            onStateChanged?()
        }
    }

    private func broadcastDigest(snapshot: [String: Any]) -> String {
        var parts: [String] = []
        parts.append("count=\(snapshot["configuredDeviceCount"] as? Int ?? 0)")
        parts.append("dimmed=\((snapshot["displayDimmed"] as? Bool) ?? false)")
        parts.append("frame=\((snapshot["hasFrame"] as? Bool) ?? false)")
        if let devs = snapshot["devices"] as? [[String: Any]] {
            for d in devs {
                let ip = d["ip"] as? String ?? ""
                let online = (d["online"] as? Bool) ?? false
                let failures = (d["failures"] as? Int) ?? 0
                let backedOff = (d["backedOff"] as? Bool) ?? false
                parts.append("\(ip):o=\(online),f=\(failures),b=\(backedOff)")
            }
        }
        return parts.joined(separator: "|")
    }

    private func buildSnapshot() -> [String: Any] {
        let active = cachedState == "processing"
            || cachedState.hasPrefix("awaiting")
            || cachedSessions.contains {
                let state = $0["state"] as? String ?? ""
                return state == "processing" || state.hasPrefix("awaiting")
            }
        return [
            "configuredDeviceCount": devices.count,
            "deviceIps": devices.map(\.ip),
            "hasFrame": shadow.readFrame() != nil,
            "displayDimmed": displayDimmed,
            "lastPushAtMs": lastPushAt.map { Int($0.timeIntervalSince1970 * 1000) } as Any,
            "lastPushError": lastPushError as Any,
            "devices": devices.map { d -> [String: Any] in
                let logState = deviceLogStates[d.ip]
                return [
                    "ip": d.ip,
                    "name": d.name ?? "",
                    "online": !(logState.map { $0.consecutiveFailures >= backoffThreshold } ?? false),
                    "failures": logState?.consecutiveFailures ?? 0,
                    "backedOff": isBackedOff(d.ip),
                    "animationMode": d.isTide ? "tide" : PixooAdaptivePushPolicy.mode(active: active, loopEnabled: loopEnabled(d, at: now())).rawValue,
                ]
            },
        ]
    }

    // Cached state for rendering (actor-isolated; consumed by pushFrame's render)
    private var cachedState: String = "disconnected"
    private var cachedProject: String?
    private var cachedModel: String?
    private var cachedTool: String?
    private var cachedAgentType: String?
    private var cachedSessions: [[String: Any]] = []
    private var cachedAssistants: [DeckAssistant] = []
    #if AGENTDECK_DOT_PREVIEW
    private var cachedDot: DotSurfaceSnapshot?
    #endif
    /// An empty-but-received list draws an empty tank instead of a ghost creature.
    private var cachedSessionsListReceived = false
    private var cached5h: Double?
    private var cached7d: Double?
    private var cached5hResetsAt: String?
    private var cached7dResetsAt: String?
    private var cachedCodexRateLimits: CodexRateLimits?
    private var cachedZaiRateLimits: ZaiRateLimits?
    private var cachedCodexSubscriptionUntil: String?
    private var cachedGatewayAvailable = false
    private var cachedGatewayConnected = false
    private var cachedGatewayHasError = false

    private var displayDimmed = false
    /// Last applied dim instruction signature ("enabled|mode|level"). Lets us
    /// re-apply a changed dim level while the display stays asleep (displayOn
    /// unchanged) instead of being swallowed by the `displayDimmed` guard.
    private var lastDimSignature = ""

    private static func bakedTimelineProjection(_ row: [String: Any]) -> [String: Any] {
        let raw = row["raw"] as? String ?? ""
        let prefix = String(String.UnicodeScalarView(raw.unicodeScalars.prefix(PixooLoopPolicy.maxTimelineRawScalars)))
        var result: [String: Any] = ["raw": prefix]
        for key in ["sessionId", "type", "ts", "startedAt", "endedAt", "subagentId"] { result[key] = row[key] }
        return result
    }

    /// Handle broadcast events — update cached state for next render
    func handleEvent(_ event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        switch type {
        case "state_update":
            bakedState = event
            let eventAgentType = event["agentType"] as? String
            // Only update primary state from creature agents — daemon/openclaw
            // events would otherwise overwrite the coding agent's PROCESSING state
            // Kiro included: MicroGlyphs already carries its official 24/9/8px
            // masks and violet, so leaving it out of this gate was the only thing
            // keeping the ghost off the dot-matrix devices.
            let creatureAgents: Set<String> = ["claude-code", "codex-cli", "codex-app", "opencode", "antigravity", "kiro-cli", "kiro-ide", "hermes"]
            if let at = eventAgentType, creatureAgents.contains(at) {
                cachedState = event["state"] as? String ?? "disconnected"
                cachedProject = event["projectName"] as? String
                cachedModel = event["modelName"] as? String
                cachedTool = event["currentTool"] as? String
                cachedAgentType = eventAgentType
            } else if cachedAgentType == nil {
                // No creature agent seen yet — accept any state to avoid blank screen
                cachedState = event["state"] as? String ?? "disconnected"
                cachedAgentType = eventAgentType
            }
            // Gateway fields are always updated regardless of agent type
            cachedGatewayAvailable = event["gatewayAvailable"] as? Bool ?? cachedGatewayAvailable
            cachedGatewayConnected = event["gatewayConnected"] as? Bool ?? cachedGatewayConnected
            cachedGatewayHasError = event["gatewayHasError"] as? Bool ?? cachedGatewayHasError
        case "usage_update":
            bakedUsage = event
            cached5h = event["fiveHourPercent"] as? Double
            cached7d = event["sevenDayPercent"] as? Double
            cached5hResetsAt = event["fiveHourResetsAt"] as? String
            cached7dResetsAt = event["sevenDayResetsAt"] as? String
            cachedCodexRateLimits = dotMatrixCodexRateLimits(from: event["codexRateLimits"])
            cachedZaiRateLimits = Self.decodePayload(ZaiRateLimits.self, from: event["zaiRateLimits"])
            cachedCodexSubscriptionUntil = event["codexSubscriptionActiveUntil"] as? String
        case "sessions_list":
            cachedSessions = event["sessions"] as? [[String: Any]] ?? []
            cachedAssistants = ExternalTaskSnapshot.displays(event)
            #if AGENTDECK_DOT_PREVIEW
            cachedDot = Self.decodePayload(DotSurfaceSnapshot.self, from: event["dot"])
            #endif
            cachedSessionsListReceived = true
        case "connection":
            if event["status"] as? String == "disconnected" {
                displayEpoch += 1
                bakedState = nil; bakedUsage = nil; bakedTimeline = []; bakedRenderer?.clear(); lastBakedDigestByIP.removeAll()
                cachedState = "disconnected"; cachedAgentType = nil; cachedSessions = []; cachedSessionsListReceived = false
                cachedAssistants = []
                #if AGENTDECK_DOT_PREVIEW
                cachedDot = nil
                #endif
            }
        case "timeline_history":
            bakedTimeline = ((event["entries"] as? [[String: Any]]) ?? []).filter { $0["toolEvent"] as? Bool != true }
                .sorted { ($0["ts"] as? Double ?? 0) < ($1["ts"] as? Double ?? 0) }.suffix(PixooLoopPolicy.maxTimelineEntries).map(Self.bakedTimelineProjection)
        case "timeline_event":
            if let entry = event["entry"] as? [String: Any], entry["toolEvent"] as? Bool != true {
                if event["upsert"] as? Bool == true { bakedTimeline.removeAll { ($0["ts"] as? Double) == (entry["ts"] as? Double) && ($0["type"] as? String) == (entry["type"] as? String) } }
                bakedTimeline.append(entry)
                bakedTimeline = bakedTimeline.sorted { ($0["ts"] as? Double ?? 0) < ($1["ts"] as? Double ?? 0) }.suffix(PixooLoopPolicy.maxTimelineEntries).map(Self.bakedTimelineProjection)
            }
        case "display_state":
            let displayOn = event["displayOn"] as? Bool ?? true
            // Resolve the dim instruction (absent ⇒ legacy enabled/full-off).
            let dim = event["dim"] as? [String: Any]
            let dimEnabled = dim?["enabled"] as? Bool ?? true
            let dimMode = (dim?["mode"] as? String) == "min" ? "min" : "off"
            let dimLevel = max(1, min(100, dim?["level"] as? Int ?? 10))
            let signature = "\(dimEnabled)|\(dimMode)|\(dimLevel)"
            let willDim = !displayOn && dimEnabled
            if willDim != displayDimmed || (willDim && signature != lastDimSignature) { displayEpoch += 1; lastBakedDigestByIP.removeAll() }

            if !displayOn {
                if !dimEnabled {
                    // Dimming disabled — leave the screen lit. If we were dimmed
                    // (user just disabled while asleep), restore brightness.
                    if displayDimmed {
                        displayDimmed = false
                        Task { await restorePixoo() }
                    }
                } else if !displayDimmed || signature != lastDimSignature {
                    // Apply on first sleep OR when the dim instruction changed
                    // live (e.g. user moved the slider while already asleep).
                    displayDimmed = true
                    let target = dimMode == "off" ? 0 : dimLevel
                    Task { await dimPixoo(level: target) }
                }
            } else if displayDimmed {
                displayDimmed = false
                Task { await restorePixoo() }
            }
            lastDimSignature = signature
            refreshShadow()
            return // Don't re-render on display_state
        default: break
        }
    }

    // MARK: - Circuit Breaker

    private func isBackedOff(_ ip: String) -> Bool {
        guard let state = deviceLogStates[ip] else { return false }
        return state.consecutiveFailures >= backoffThreshold
    }

    private func isProbeDue(_ ip: String) -> Bool {
        guard let state = deviceLogStates[ip],
              state.consecutiveFailures >= backoffThreshold else { return false }
        guard let until = state.backoffUntil else { return true }
        return Date() >= until
    }

    private func probeBackedOffDevices() async {
        for device in devices {
            guard isProbeDue(device.ip) else { continue }
            let payload: [String: Any] = ["Command": "Channel/GetAllConf"]
            if await postCommand(device.ip, payload: payload, logFailures: false) != nil {
                DaemonLogger.shared.info("[Pixoo] \(device.ip) recovered — waiting for 2s stabilization grace period before re-seeding custom frame")
                devicePicIds.removeValue(forKey: device.ip)
                lastPushedFrames.removeValue(forKey: device.ip)
                deviceLastPushTime.removeValue(forKey: device.ip)
                forgetTide(device.ip)

                // Keep the device untouched during the grace period. Sending
                // Channel/SetIndex too early can expose the Pixoo firmware's
                // built-in Custom/default screen until the next SendHttpGif.
                try? await Task.sleep(for: .seconds(2))

                if devices.contains(where: { $0.ip == device.ip }) {
                    await prepareDevice(device)
                    await seedCurrentFrame(device, reason: "recovery")
                    if !isBackedOff(device.ip) {
                        DaemonLogger.shared.info("[Pixoo] \(device.ip) stabilization grace period complete — custom frame re-seeded, resuming frame pushes")
                    } else {
                        DaemonLogger.shared.info("[Pixoo] \(device.ip) answered probe but frame re-seed still failed — keeping backoff active")
                    }
                }
            } else {
                lastPushError = "probe failed for \(device.ip)"
                recordPushFailure(ip: device.ip, reason: "probe failed")

                // A Pixoo can keep answering fresh clients while a long-lived
                // URLSession is wedged in Network.framework. Confirm that split
                // immediately at the first backed-off probe instead of waiting
                // for the full deep-hang / subnet-rediscovery threshold.
                if commandTransport == nil, await Self.probeIsPixoo(ip: device.ip, timeoutSec: 0.8) {
                    rebuildURLSession(reason: "fresh probe reached \(device.ip) while module probe failed")
                    devicePicIds.removeValue(forKey: device.ip)
                    lastPushedFrames.removeValue(forKey: device.ip)
                    deviceLastPushTime.removeValue(forKey: device.ip)
                    forgetTide(device.ip)
                    if var state = deviceLogStates[device.ip] {
                        state.backoffUntil = nil
                        deviceLogStates[device.ip] = state
                    }
                    try? await Task.sleep(for: .seconds(1))
                    await prepareDevice(device)
                    await seedCurrentFrame(device, reason: "fresh-session recovery")
                    continue
                }

                // Deep hang surfacing: when push-fail (6) + probe-fail (6)
                // accumulate without recovery, the daemon's outbound HTTP path
                // is likely stuck NW-stack-deep — local circuit breaker can't
                // unstick it. Log once at the boundary so the user knows the
                // app needs a restart, and try a best-effort PicID re-sync.
                if let state = deviceLogStates[device.ip],
                   state.consecutiveFailures == backoffThreshold + deepHangProbeFailures {
                    DaemonLogger.shared.error("[Pixoo] \(device.ip) deep hang — \(state.consecutiveFailures) total failures (push+probe). Outbound HTTP may be stuck NW-stack-deep; rebuilding URLSession. Restart AgentDeck if push doesn't resume.")
                    rebuildURLSession(reason: "deep-hang boundary for \(device.ip)")
                    devicePicIds.removeValue(forKey: device.ip)
                    await prepareDevice(device)
                }
            }
        }
        await attemptRediscoverIfStuck()
        refreshShadow()
    }

    // MARK: - Re-discovery (configured device IP changed, e.g. DHCP)
    //
    // `autoDiscoverIfNeeded()` only sweeps when ZERO devices are configured, so
    // once a device is saved a DHCP lease change leaves us probing a dead IP
    // forever — the panel simply "vanishes" with no recovery short of a manual
    // edit. When the single configured device has been unreachable past the
    // deep-hang boundary, sweep the LAN once (throttled) and, if a single other
    // Pixoo answers, treat it as the same panel that moved and rewrite its saved
    // IP. Conservative: only the unambiguous single-device case is auto-healed
    // (consistent with auto-discover already treating any LAN Pixoo as yours);
    // multi-candidate setups just log and leave the configured IP untouched.
    private var lastRediscoverAt: Date?
    private let rediscoverThrottleSec: TimeInterval = 300

    private func attemptRediscoverIfStuck() async {
        // Deliberately NOT gated on `isAutoDiscoverEnabled()`. That setting
        // governs finding a panel the user never told us about; this path
        // re-locates a panel the user explicitly configured and which has since
        // stopped answering. Gating it made a DHCP lease change a permanent
        // blackout with no recovery in the App Store app, which has no CLI to
        // re-scan from — the exact failure the block comment above describes.
        // It stays bounded by the guards below: one configured device, already
        // past the deep-hang boundary, at most once per 300s.
        // Only the single-device case can be safely re-mapped purely by IP.
        guard devices.count == 1, let device = devices.first else { return }
        guard let state = deviceLogStates[device.ip],
              state.consecutiveFailures >= backoffThreshold + deepHangProbeFailures else { return }
        if let last = lastRediscoverAt, Date().timeIntervalSince(last) < rediscoverThrottleSec { return }
        lastRediscoverAt = Date()

        let currentIPs = Set(devices.map(\.ip))
        var found: [String] = []
        for (base, selfIP) in Self.localIPv4Subnets() {
            found += await Self.sweepSubnet(base: base, selfIP: selfIP, concurrency: 32, timeoutSec: 0.6)
        }
        // The sweep probes with FRESH ephemeral sessions, so a hit on the
        // configured IP while the module's long-lived session keeps failing is
        // proof the network path is fine and the wedged session is the problem —
        // rebuild it instead of reporting "no relocated device" forever.
        if found.contains(device.ip) {
            rebuildURLSession(reason: "\(device.ip) alive on sweep probe but module session failing")
            // Clear only the backoff window: the next probe cycle (≤15s) re-probes
            // on the fresh session and runs the normal recovery path (grace
            // period + re-seed) instead of duplicating it here.
            if var state = deviceLogStates[device.ip] {
                state.backoffUntil = nil
                deviceLogStates[device.ip] = state
            }
            return
        }
        let candidates = found.filter { !currentIPs.contains($0) }
        guard !candidates.isEmpty else {
            DaemonLogger.shared.debug("Pixoo", "Re-discovery sweep found no relocated device for \(device.ip)")
            return
        }
        // Prefer a single match on the old device's /24 (DHCP normally keeps the
        // same subnet); fall back to a single LAN-wide match.
        let oldBase = device.ip.split(separator: ".").dropLast().joined(separator: ".")
        let sameSubnet = candidates.filter { $0.split(separator: ".").dropLast().joined(separator: ".") == oldBase }
        let newIP: String
        if sameSubnet.count == 1 { newIP = sameSubnet[0] }
        else if candidates.count == 1 { newIP = candidates[0] }
        else {
            DaemonLogger.shared.info("[Pixoo] Re-discovery ambiguous (\(candidates.count) candidates: \(candidates.joined(separator: ", "))) — leaving \(device.ip) as configured")
            return
        }
        DaemonLogger.shared.info("[Pixoo] \(device.ip) unreachable — relocated to \(newIP) (likely DHCP change); updating settings.json")
        Self.persistUpdatedIp(old: device.ip, new: newIP)
        await reloadDevicesFromSettings(reason: "re-discovery", force: true)
    }

    /// Rewrite a configured device's `ip` in settings.json in place, preserving
    /// its `name`/`brightness`. Mirrors `persistDiscovered`'s queue-confined R/W.
    private static func persistUpdatedIp(old: String, new: String) {
        let semaphore = DispatchSemaphore(value: 0)
        settingsReadQueue.async {
            var root: [String: Any] = [:]
            if let data = try? Data(contentsOf: settingsFile),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                root = json
            }
            var arr = (root["pixooDevices"] as? [[String: Any]]) ?? []
            for i in arr.indices {
                let ip = (arr[i]["ip"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                if ip == old { arr[i]["ip"] = new }
            }
            root["pixooDevices"] = arr
            if let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted]) {
                try? out.write(to: settingsFile)
            }
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + .milliseconds(1500))
    }

    /// Re-issues `Channel/SetIndex` on each healthy device every 30s. Mirrors
    /// the Node bridge's CHANNEL_REASSERT_MS so a Pixoo that drifted out of
    /// Custom channel mode (brownout, firmware hiccup) recovers in 30s instead
    /// of waiting for the 80s PicID overflow cycle.
    ///
    /// Honors the same `displayDimmed` guard as `pushFrame` — when the user's
    /// monitor is asleep we have already dropped Pixoo brightness to 0, and
    /// some firmware versions reset brightness on `Channel/SetIndex`, which
    /// would un-dim the matrix on a sleeping desk every 30 seconds.
    private func reassertChannels() async {
        guard !displayDimmed else { return }
        guard !isPushing else { return }
        isPushing = true
        defer { isPushing = false }

        // Tide devices are left alone: their 30 s verify (checkDeviceContent)
        // already catches a drifted channel, and re-seeding would upload — and
        // flash the panel's loading hourglass — every five minutes for nothing.
        for device in devices where !isBackedOff(device.ip) && !device.isTide {
            // The adaptive scheduler already refreshes active frames every
            // 2.5s and idle frames every 10s. Do not duplicate a channel switch
            // + upload when a recent attempt proves the custom path is active;
            // keep this only as a stalled-scheduler safety net.
            if let lastAttempt = deviceLastPushTime[device.ip],
               Date().timeIntervalSince(lastAttempt) < PixooAdaptivePushPolicy.channelReassertGuardSec {
                continue
            }
            _ = await postCommand(device.ip, payload: [
                "Command": "Channel/SetIndex",
                "SelectIndex": 3,
            ], logFailures: false)
            await seedCurrentFrame(device, reason: "channel reassert")
        }
    }

    private func buildStateDigest(state: DashboardState) -> String {
        let stateStr = state.state.rawValue
        let gatewayConnected = state.gatewayConnected
        let gatewayHasError = state.gatewayHasError

        let r5 = renderer.formatResetDetailed(state.fiveHourResetsAt)
        let r7 = renderer.formatResetDetailed(state.sevenDayResetsAt)
        let u5 = state.fiveHourPercent != nil ? Int(floor(state.fiveHourPercent!)) : -1
        let u7 = state.sevenDayPercent != nil ? Int(floor(state.sevenDayPercent!)) : -1
        let cx1 = state.codexRateLimits?.primary?.usedPercent.map { Int(floor($0)) } ?? -1
        let cx2 = state.codexRateLimits?.secondary?.usedPercent.map { Int(floor($0)) } ?? -1
        let cxStale = "\(state.codexRateLimits?.primary?.stale == true)|\(state.codexRateLimits?.secondary?.stale == true)"

        let sessionInfo = state.siblingSessions.map { "\($0.id):\($0.agentType ?? ""):\($0.state ?? "")" }.joined(separator: ",")

        return "\(stateStr)|\(gatewayConnected)|\(gatewayHasError)|\(r5)|\(r7)|\(u5)|\(u7)|\(cx1)|\(cx2)|\(cxStale)|\(sessionInfo)|\(displayDimmed)"
    }

    func checkAndPush() async {
        guard !isStopped, !devices.isEmpty, !displayDimmed else { return }
        guard !isPushing else { return }
        isPushing = true
        defer { isPushing = false }

        await pushTideIfDue()
        let classicDevices = devices.filter { !$0.isTide }
        guard !classicDevices.isEmpty else { return }

        let state = currentDashboardState()
        let isDisconnectedPlaceholder = state.state == .disconnected && cachedAgentType == nil && cachedSessions.isEmpty && cachedAssistants.isEmpty

        let now = self.now()
        let nowMs = now.timeIntervalSince1970 * 1000
        let signals = AssistantMatrixTiles.pixooSignature(state, nowMs: nowMs)
        let currentDigest = isDisconnectedPlaceholder ? "offline|\(displayDimmed)" : buildStateDigest(state: state) + signals
        let stateChanged = currentDigest != lastStateDigest
        let active = !isDisconnectedPlaceholder && isAnimationActive(state)
        let hasBaked = classicDevices.contains { $0.isBakedLoop }
        let bakedActive = hasBaked ? ((try? bakedCore().isActive(state: bakedState, sessions: cachedSessions, timeline: bakedTimeline, nowMs: now.timeIntervalSince1970 * 1000)) ?? active) : active
        let bakedDigest = hasBaked ? ((try? bakedCore().signature(state: bakedState, usage: bakedUsage, sessions: cachedSessions, timeline: bakedTimeline, nowMs: nowMs)) ?? "invalid-baked-input") + signals : ""

        var due: [PixooDevice] = []
        for device in classicDevices where !isBackedOff(device.ip) {
            let mode = PixooAdaptivePushPolicy.mode(active: device.isBakedLoop ? bakedActive : active, loopEnabled: loopEnabled(device, at: now))
            let elapsed = deviceLastPushTime[device.ip].map { now.timeIntervalSince($0) } ?? 99999
            let changed = device.isBakedLoop ? bakedDigest != lastBakedDigestByIP[device.ip] : stateChanged
            let interval = PixooAdaptivePushPolicy.interval(stateChanged: changed, mode: mode)
            if elapsed >= interval { due.append(device) }
        }
        guard !due.isEmpty else { return }

        lastStateDigest = currentDigest
        var firstFrameForPreview: Data?
        for device in due {
            if device.isBakedLoop {
                lastBakedDigestByIP[device.ip] = bakedDigest
                await uploadBaked(device, reason: "scheduled", at: now)
                continue
            }
            let frames: [Data]
            if isDisconnectedPlaceholder {
                frames = [renderer.renderDisconnectedFrame()]
            } else {
                frames = renderer.renderSequence(dashboardState: state, frameCount: 1, nowMs: nowMs)
            }
            if firstFrameForPreview == nil { firstFrameForPreview = frames.first }
            await pushSequenceToDevice(device, frames: frames)
        }
        if let firstFrameForPreview { shadow.writeFrame(MatrixExpression.ambient(firstFrameForPreview, width: frameWidth, stamp: atmosphere)) }
        refreshShadow()
    }

    private func isAnimationActive(_ state: DashboardState) -> Bool {
        switch state.state {
        case .processing, .awaitingPermission, .awaitingOption, .awaitingDiff:
            return true
        default:
            return state.siblingSessions.contains {
                guard $0.alive else { return false }
                return $0.state == "processing" || ($0.state?.hasPrefix("awaiting") ?? false)
            }
        }
    }

    private func seedCurrentFrame(_ device: PixooDevice, reason: String) async {
        guard !isStopped, !displayDimmed else { return }
        if device.isTide {
            await uploadTide(device, scene: currentTideScene(), reason: reason)
            return
        }
        let state = currentDashboardState()
        if device.isBakedLoop {
            await uploadBaked(device, reason: reason); return
        }
        let frames: [Data]
        if state.state == .disconnected && cachedAgentType == nil && cachedSessions.isEmpty && cachedAssistants.isEmpty {
            frames = [renderer.renderDisconnectedFrame()]
        } else {
            frames = renderer.renderSequence(dashboardState: state, frameCount: 1)
        }

        if let firstFrame = frames.first {
            shadow.writeFrame(MatrixExpression.ambient(firstFrame, width: frameWidth, stamp: atmosphere))
        }

        await pushSequenceToDevice(device, frames: frames, force: true, reason: reason)
    }

    private func pushSequenceToDevice(
        _ device: PixooDevice,
        frames: [Data],
        force: Bool = false,
        reason: String = "scheduled"
    ) async {
        let ip = device.ip
        let now = self.now()
        let effectiveFrames = frames.map { MatrixExpression.ambient($0, width: frameWidth, stamp: atmosphere) }

        // Rate-limit attempts as well as successes. A failed Pixoo endpoint
        // must not turn the 500 ms scheduler into a retry flood while its HTTP
        // server or GIF buffer is recovering.
        deviceLastPushTime[ip] = now

        guard let picId = await acquirePicId(for: device) else { return }

        var combinedData = Data()
        for frame in effectiveFrames {
            let boosted = Data(frame.enumerated().map { Self.gammaLUT[Int($0.element)] })
            combinedData.append(boosted)
        }

        let payload: [String: Any] = [
            "Command": "Draw/SendHttpGif",
            "PicNum": effectiveFrames.count,
            "PicWidth": frameWidth,
            "PicOffset": 0,
            "PicID": picId,
            "PicSpeed": effectiveFrames.count > 1 ? 180 : 1000,
            "PicData": combinedData.base64EncodedString(),
        ]

        if let response = await postCommand(device.ip, payload: payload, timeout: pushTimeout, logFailures: false),
           Self.isPixooSuccess(response) {
            lastPushError = nil
            lastPushAt = Date()
            recordPushSuccess(ip: device.ip, picId: picId, response: response)
            lastPushedFrames[ip] = effectiveFrames[0]
            deviceLastPushTime[ip] = now
        } else {
            lastPushError = "push failed for \(device.ip)"
            devicePicIds.removeValue(forKey: device.ip)
            lastPushedFrames.removeValue(forKey: device.ip)
            recordPushFailure(ip: device.ip, reason: "push failed (picId=\(picId), count=\(effectiveFrames.count), reason=\(reason))")
        }
    }

    /// The next PicID for `device`, or nil after recording the failure. Shared by the
    /// single-frame push and the tide upload.
    private func acquirePicId(for device: PixooDevice) async -> Int? {
        let epoch = displayEpoch
        if let picId = await nextPicId(for: device.ip) { return picId }
        guard epoch == displayEpoch, !isStopped, !displayDimmed, !Task.isCancelled else { return nil }
        recordPushFailure(ip: device.ip, reason: "failed to acquire PicID")
        lastPushError = "failed to acquire PicID for \(device.ip)"
        // If a fresh one-shot probe reaches the same device, the Pixoo is
        // alive and only this module's long-lived URLSession is wedged.
        // Replace it immediately instead of consuming six 30s failures
        // before the circuit-breaker probe can make the same distinction.
        if commandTransport == nil, await Self.probeIsPixoo(ip: device.ip, timeoutSec: 0.8) {
            rebuildURLSession(reason: "fresh PicID probe reached \(device.ip)")
            devicePicIds.removeValue(forKey: device.ip)
            deviceLastPushTime.removeValue(forKey: device.ip)
        }
        return nil
    }

    private static func isPixooSuccess(_ response: [String: Any]) -> Bool {
        guard let code = (response["error_code"] ?? response["errorCode"]) as? NSNumber,
              CFGetTypeID(code) != CFBooleanGetTypeID() else { return false }
        return code.doubleValue == 0
    }

    private func uploadBaked(_ device: PixooDevice, reason: String, at captureDate: Date? = nil) async {
        let captureDate = captureDate ?? now()
        let epoch = displayEpoch
        deviceLastPushTime[device.ip] = now()
        do {
            let state = currentDashboardState()
            let nowMs = captureDate.timeIntervalSince1970 * 1000
            let signals = AssistantMatrixTiles.pixooSignature(state, nowMs: nowMs)
            lastBakedDigestByIP[device.ip] = (try bakedCore().signature(state: bakedState, usage: bakedUsage, sessions: cachedSessions, timeline: bakedTimeline, nowMs: nowMs) ?? "invalid-baked-input") + signals
            let active = try bakedCore().isActive(state: bakedState, sessions: cachedSessions, timeline: bakedTimeline, nowMs: nowMs)
            let loop = loopEnabled(device, at: now()) && active
            var frames = try bakedCore().render(state: bakedState, usage: bakedUsage, sessions: cachedSessionsListReceived ? cachedSessions : nil,
                                                timeline: bakedTimeline, nowMs: nowMs, loop: loop)
            #if AGENTDECK_DOT_PREVIEW
            let bottom = 64 - renderer.hudProviderCount(from: currentDashboardState()) * TerrariumRules.pixooUsageRowHeight
            frames = frames.map { DotPixelOverlay.paint($0, width: 64, dot: cachedDot,
                anchorX: Int((64 * DotHabitatRules.homeX).rounded()),
                anchorY: min(Int((64 * DotHabitatRules.homeY).rounded()), bottom - 3)) }
            #endif
            if !signals.isEmpty {
                frames = frames.map { AssistantMatrixTiles.pixoo($0, state: state, nowMs: nowMs) }
            }
            if let first = frames.first { shadow.writeFrame(MatrixExpression.ambient(first, width: frameWidth, stamp: atmosphere)) }
            if !loop { await pushSequenceToDevice(device, frames: frames, reason: reason); return }
            let ok = await pushLoopToDevice(device, frames: frames, speedMs: PixooLoopPolicy.picSpeedMs, reason: reason)
            guard epoch == displayEpoch, !displayDimmed, !Task.isCancelled else { return }
            DaemonLogger.shared.debug("Pixoo", "→ \(device.ip): \(ok ? "OK" : "FAIL") (loop, \(frames.count) frames, \(reason))")
            if !ok { deviceLoopCooldownUntil[device.ip] = now().addingTimeInterval(Double(PixooLoopPolicy.loopFailureCooldownMs) / 1000) }
        } catch {
            deviceLoopCooldownUntil[device.ip] = now().addingTimeInterval(Double(PixooLoopPolicy.loopFailureCooldownMs) / 1000)
            lastPushError = "baked aquarium unavailable"
        }
        refreshShadow()
    }

    // MARK: - Tide (a closed loop the device plays by itself)
    //
    // The panel shows a loading hourglass while it ingests an upload, so a tide
    // device is NOT pushed on a timer: `PixooTide.decision` uploads only when what
    // the panel would show changed, otherwise asks two tiny read-only questions
    // (`checkDeviceContent`) and re-uploads only a device that no longer shows our
    // loop. A failed upload backs off for a minute and never falls back to single
    // frames — a one-frame upload after a multi-frame one tangled the picture
    // (measured 2026-10-08, Node daemon).

    /// Divoom documents PicNum < 60; the Node client allows 40. One request per frame.
    private static let maxAnimationFrames = PixooLoopPolicy.maxAnimationFrames
    /// Pause between the per-frame POSTs of one upload (Node: PIXOO_ANIMATION_FRAME_GAP_MS).
    private static let animationFrameGap: Duration = .milliseconds(PixooLoopPolicy.frameGapMs)

    private struct TideScene {
        let nowMs: Double
        let state: DashboardState
        let marks: PixooTide.Marks
        let signature: PixooTide.Signature
    }

    private func forgetTide(_ ip: String) {
        deviceTideUploaded.removeValue(forKey: ip)
        deviceTideRetryAt.removeValue(forKey: ip)
    }

    private func currentTideScene() -> TideScene {
        let state = currentDashboardState()
        let sessions: [[String: Any]]? = cachedSessionsListReceived ? cachedSessions : nil
        let primary: (agentType: String, state: String)? = cachedState == "disconnected"
            ? nil : (cachedAgentType ?? "claude-code", cachedState)
        var marks = PixooTide.resolveMarks(
            sessions: sessions, primary: primary, gatewayHasError: cachedGatewayHasError,
            glyphFor: { renderer.officialGlyph(forAgentType: $0) }
        )
        #if AGENTDECK_DOT_PREVIEW
        if cachedDot?.configured == true, marks.marks.count == PixooTide.maxMarks {
            marks.marks.removeLast()
            marks.overflow += 1
        }
        #endif
        let nowMs = now().timeIntervalSince1970 * 1000
        return TideScene(
            nowMs: nowMs, state: state, marks: marks,
            signature: { let signature = PixooTide.signature(marks: marks, sessions: sessions, usage: state)
                #if AGENTDECK_DOT_PREVIEW
                let cue = cachedDot.flatMap { $0.configured ? "|Dot:" + String($0.effectiveCode) + "|" + ($0.appearance?.id ?? "") : nil } ?? ""
                #else
                let cue = ""
                #endif
                let signals = AssistantMatrixTiles.pixooSignature(state, nowMs: nowMs)
                return PixooTide.Signature(scene: signature.scene + cue + signals, hud: signature.hud) }()
        )
    }

    private func pushTideIfDue() async {
        let tideDevices = devices.filter { $0.isTide && !isBackedOff($0.ip) }
        guard !tideDevices.isEmpty else { return }
        let scene = currentTideScene()
        for device in tideDevices {
            let ip = device.ip
            let now = Date()
            let decision = PixooTide.decision(
                signature: scene.signature, uploaded: deviceTideUploaded[ip],
                lastAttemptAt: deviceLastPushTime[ip], retryAt: deviceTideRetryAt[ip], now: now
            )
            if decision == .wait { continue }
            // Rate-limit attempts as well as successes, so a failing endpoint is
            // not retried on every 500 ms scheduler tick.
            deviceLastPushTime[ip] = now
            if decision == .verify {
                let content = await checkDeviceContent(ip)
                DaemonLogger.shared.debug("Pixoo", "→ \(ip): verify \(content) (tide)")
                if content != .stale { continue }
            }
            await uploadTide(device, scene: scene, reason: decision == .verify ? "tide re-seed" : "tide scene")
        }
        refreshShadow()
    }

    private func uploadTide(_ device: PixooDevice, scene: TideScene, reason: String) async {
        let ip = device.ip
        let frames = renderer.renderTideLoop(dashboardState: scene.state, marks: scene.marks, nowMs: scene.nowMs)
        if let first = frames.first { shadow.writeFrame(MatrixExpression.ambient(first, width: frameWidth, stamp: atmosphere)) }
        let started = Date()
        let ok = await pushLoopToDevice(device, frames: frames, speedMs: PixooTide.picSpeedMs, reason: reason)
        // One line per upload: each one makes the panel show its loading hourglass,
        // so "how often" is the number to watch (Node logs the same in pixoo-bridge).
        DaemonLogger.shared.debug("Pixoo", "→ \(ip): \(ok ? "OK" : "FAIL") (tide, \(frames.count) frames, \(reason), \(String(format: "%.1f", Date().timeIntervalSince(started)))s) scene=\(scene.signature.scene)")
        if ok {
            deviceTideUploaded[ip] = PixooTide.UploadRecord(signature: scene.signature, at: Date())
            deviceTideRetryAt.removeValue(forKey: ip)
        } else {
            deviceTideRetryAt[ip] = Date().addingTimeInterval(PixooTide.Policy.retry)
        }
    }

    /// Two tiny queries, no upload (so no loading hourglass): the active channel is
    /// Custom (3) and the device's PicID counter has not fallen below ours. NOT
    /// equality — the counter does not track the uploaded ID one-for-one (measured
    /// 2026-10-08: 215 → 217 after a single-frame upload, → 218 after a four-frame
    /// one). A reboot resets the counter (lower), a button press changes the
    /// channel: those are the two things worth catching.
    private func checkDeviceContent(_ ip: String) async -> PixooDeviceContent {
        if isBackedOff(ip) { return .unknown }
        guard let expected = devicePicIds[ip] else { return .stale }
        guard let channel = await postCommand(ip, payload: ["Command": "Channel/GetIndex"], logFailures: false),
              let picId = await getHttpGifId(ip) else { return .unknown }
        guard Self.isPixooSuccess(channel), let selected = (channel["SelectIndex"] as? NSNumber)?.intValue else { return .unknown }
        return selected == 3 && picId >= expected ? .ours : .stale
    }

    /// Upload one device-side animation as the Divoom LAN API specifies it: ONE
    /// request per frame, every request carrying the same `PicID` and `PicNum`, with
    /// `PicOffset` = that frame's index and `PicData` = exactly one 64×64 RGB frame.
    /// (The 2026-06/07 multi-frame failures concatenated every frame into one oversized
    /// `PicData`.) Strictly sequential and spaced; the first failed frame aborts the
    /// upload and forces a PicID re-sync.
    private func pushLoopToDevice(_ device: PixooDevice, frames: [Data], speedMs: Int, reason: String) async -> Bool {
        let ip = device.ip
        let epoch = displayEpoch
        guard !isStopped, !displayDimmed, !Task.isCancelled, !frames.isEmpty, frames.count <= Self.maxAnimationFrames,
              frames.allSatisfy({ $0.count == frameWidth * frameHeight * 3 }) else { return false }
        deviceLastPushTime[ip] = now()

        guard let picId = await acquirePicId(for: device) else { return false }

        var lastResponse: [String: Any] = [:]
        let stamp = atmosphere
        for (offset, original) in frames.enumerated() {
            let frame = MatrixExpression.ambient(original, width: frameWidth, stamp: stamp)
            guard epoch == displayEpoch, !displayDimmed, !Task.isCancelled else { devicePicIds.removeValue(forKey: ip); return false }
            if offset > 0 { try? await Task.sleep(for: Self.animationFrameGap) }
            guard epoch == displayEpoch, !displayDimmed, !Task.isCancelled else { devicePicIds.removeValue(forKey: ip); return false }
            let payload: [String: Any] = [
                "Command": "Draw/SendHttpGif",
                "PicNum": frames.count,
                "PicWidth": frameWidth,
                "PicOffset": offset,
                "PicID": picId,
                "PicSpeed": speedMs,
                "PicData": Data(frame.map { Self.gammaLUT[Int($0)] }).base64EncodedString(),
            ]
            let response = await postCommand(ip, payload: payload, timeout: pushTimeout, logFailures: false)
            guard epoch == displayEpoch, !displayDimmed, !Task.isCancelled else { devicePicIds.removeValue(forKey: ip); return false }
            guard let response, Self.isPixooSuccess(response) else {
                lastPushError = "loop upload failed for \(ip) at frame \(offset + 1)/\(frames.count)"
                devicePicIds.removeValue(forKey: ip)
                lastPushedFrames.removeValue(forKey: ip)
                recordPushFailure(ip: ip, reason: "loop upload failed at frame \(offset + 1)/\(frames.count) (picId=\(picId), reason=\(reason))")
                return false
            }
            lastResponse = response
        }
        lastPushError = nil
        lastPushAt = Date()
        recordPushSuccess(ip: ip, picId: picId, response: lastResponse)
        lastPushedFrames[ip] = MatrixExpression.ambient(frames[0], width: frameWidth, stamp: stamp)
        deviceLastPushTime[ip] = now()
        return true
    }

    private static func decodePayload<T: Decodable>(_ type: T.Type, from raw: Any?) -> T? {
        guard let raw, JSONSerialization.isValidJSONObject(raw),
              let data = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    /// Set brightness for all devices
    func setBrightness(_ level: Int) async {
        var failed = false
        for device in devices {
            guard let reply = await postCommand(device.ip, payload: ["Command": "Channel/SetBrightness", "Brightness": max(0, min(100, level))]),
                  Self.isPixooSuccess(reply) else { failed = true; continue }
        }
        lastPushError = failed ? "brightness update failed" : nil
        refreshShadow()
    }

    // MARK: - Display Sleep

    private func dimPixoo(level: Int = 0) async {
        await setBrightness(level)
        DaemonLogger.shared.debug("Pixoo", "Display sleep → brightness \(level)")
    }

    private func restorePixoo() async {
        var failed = false
        for device in devices {
            guard let reply = await postCommand(device.ip, payload: ["Command": "Channel/SetBrightness", "Brightness": max(0, min(100, device.brightness ?? PixooLoopPolicy.defaultBrightness))]),
                  Self.isPixooSuccess(reply) else { failed = true; continue }
        }
        lastPushError = failed ? "brightness restore failed" : nil
        bakedRenderer?.clear(); lastBakedDigestByIP.removeAll(); lastStateDigest = nil
        refreshShadow()
        DaemonLogger.shared.debug("Pixoo", "Display wake → per-device brightness restored")
    }

    private func currentDashboardState() -> DashboardState {
        var state = DashboardState()
        state.bridgeConnected = cachedState != "disconnected"
        state.sessionId = firstAliveSession(in: cachedSessions)?["id"] as? String
        state.state = AgentConnectionState(rawValue: cachedState) ?? .idle
        state.agentType = cachedAgentType ?? firstAliveSession(in: cachedSessions)?["agentType"] as? String
        state.projectName = cachedProject ?? firstAliveSession(in: cachedSessions)?["projectName"] as? String
        state.modelName = cachedModel
        state.currentTool = cachedTool
        state.fiveHourPercent = cached5h
        state.sevenDayPercent = cached7d
        state.fiveHourResetsAt = cached5hResetsAt
        state.sevenDayResetsAt = cached7dResetsAt
        state.codexRateLimits = cachedCodexRateLimits
        state.zaiRateLimits = cachedZaiRateLimits
        state.codexSubscriptionActiveUntil = cachedCodexSubscriptionUntil
        // Gateway flags come straight from the daemon broadcast — no OR
        // fallback on "siblingSessions contains openclaw". DaemonServer only
        // injects the virtual openclaw session when `cachedGatewayConnected`
        // is already true, so the old OR was redundant and made the code
        // read as "any openclaw session implies authenticated" which is the
        // opposite of the intended gate for crayfish rendering.
        state.gatewayAvailable = cachedGatewayAvailable
        state.gatewayConnected = cachedGatewayConnected
        state.gatewayHasError = cachedGatewayHasError
        state.siblingSessions = cachedSessions.compactMap(Self.makeSessionInfo)
        state.assistants = cachedAssistants
        #if AGENTDECK_DOT_PREVIEW
        state.dot = cachedDot
        #endif
        state.sessionsListReceived = cachedSessionsListReceived
        return state
    }

    private func firstAliveSession(in sessions: [[String: Any]]) -> [String: Any]? {
        sessions.first { ($0["alive"] as? Bool) ?? true }
    }

    // MARK: - Settings

    private static let settingsFile = AuthManager.agentDeckDir.appendingPathComponent("settings.json")
    // .userInteractive: PixooModule.start() runs reloadDevicesFromSettings on
    // the main actor and sync-waits via DispatchSemaphore. Anything below
    // User-interactive (incl. .userInitiated) leaves a one-step priority
    // inversion that Thread Performance Checker still flags. The work is a
    // single Data(contentsOf:) capped at 700 ms, so the elevated QoS is
    // bounded and aligned with the main-actor critical path.
    private static let settingsReadQueue = DispatchQueue(label: "dev.agentdeck.pixoo.settings-read", qos: .userInteractive)
    private static let settingsReadTimeout: DispatchTimeInterval = .milliseconds(700)

    /// UI-triggered reload that bypasses the 5s polling cadence. `force` skips
    /// the equality guard for non-IP field changes (e.g. brightness).
    func reloadFromSettingsExternal() async {
        await reloadDevicesFromSettings(reason: "ui-trigger", force: true)
    }

    private func reloadDevicesFromSettings(reason: String, force: Bool = false) async {
        let latest = settingsLoader()
        guard force || latest != devices else { return }

        var previousByIP: [String: PixooDevice] = [:]
        for device in devices {
            previousByIP[device.ip] = device
        }
        let previousIPs = Set(devices.map(\.ip))
        let latestIPs = Set(latest.map(\.ip))

        displayEpoch += 1
        devices = latest
        lastPushError = nil

        // Farewell before we forget them: a removed Pixoo keeps displaying the last
        // frame it was sent. Push OFFLINE while the PicID cache is still populated,
        // then drop the per-device state.
        let removedIPs = previousIPs.subtracting(latestIPs)
        let removedDevices = removedIPs.compactMap { previousByIP[$0] }
        if !removedDevices.isEmpty {
            await pushOfflineFrame(to: removedDevices, updateShadow: false)
        }

        for removedIP in removedIPs {
            devicePicIds.removeValue(forKey: removedIP)
            deviceLogStates.removeValue(forKey: removedIP)
            lastPushedFrames.removeValue(forKey: removedIP)
            deviceLastPushTime.removeValue(forKey: removedIP)
            forgetTide(removedIP)
            deviceLoopCooldownUntil.removeValue(forKey: removedIP)
            lastBakedDigestByIP.removeValue(forKey: removedIP)
        }

        if devices.isEmpty {
            shadow.writeFrame(nil)
            DaemonLogger.shared.debug("Pixoo", "No devices configured; watching settings.json for changes")
            refreshShadow()
            return
        }

        let ipList = devices.map(\.ip).joined(separator: ", ")
        DaemonLogger.shared.info("Pixoo \(reason): \(devices.count) configured device(s) [\(ipList)]")
        refreshShadow()

        for device in devices where force || previousByIP[device.ip] != device {
            // A changed entry (animation mode, brightness) is a new device as far as
            // "what is on the panel" goes: the next tick uploads it afresh.
            forgetTide(device.ip)
            deviceLoopCooldownUntil.removeValue(forKey: device.ip)
            deviceLastPushTime.removeValue(forKey: device.ip)
            bakedRenderer?.clear(); lastBakedDigestByIP.removeAll()
            await prepareDevice(device)
        }
        refreshShadow()
    }

    static func loadDevices() -> [PixooDevice] {
        let box = PixooSettingsDataBox()
        let semaphore = DispatchSemaphore(value: 0)
        settingsReadQueue.async {
            box.set(try? Data(contentsOf: settingsFile))
            semaphore.signal()
        }
        guard semaphore.wait(timeout: .now() + settingsReadTimeout) == .success else {
            DaemonLogger.shared.debug("Pixoo", "Settings read timed out; treating as no configured devices")
            return []
        }

        guard let data = box.get(),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pixooArray = json["pixooDevices"] as? [[String: Any]] else { return [] }

        return pixooArray.compactMap { d in
            guard let rawIP = d["ip"] as? String else { return nil }
            let ip = rawIP.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !ip.isEmpty else { return nil }
            return PixooDevice(
                ip: ip, name: d["name"] as? String, brightness: d["brightness"] as? Int,
                animation: (d["animation"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            )
        }
    }

    // MARK: - Auto-discovery (LAN subnet sweep)
    //
    // Mirrors the Node bridge's pixoo-discover.ts. Pixoo has no mDNS, so we probe
    // each host on the local /24 with `Channel/GetAllConf` and treat a reply that
    // carries `Brightness` as a Pixoo. Only local HTTP (no external service, no
    // subprocess, no permission prompt), so this is App-Store-safe.

    /// `pixooAutoDiscover` gate — **defaults to false**; set `true` in settings to opt in.
    ///
    /// Mirrors `isPixooAutoDiscoverEnabled()` in `bridge/src/pixoo/pixoo-settings.ts`.
    /// The default flipped because an unattended /24 sweep (plus the Divoom cloud
    /// lookup on the Node side) on every daemon start is undeclared scanning on a
    /// shared network. An unreadable settings file therefore means "off", not "on":
    /// the failure mode of a missing file must not be the scanning one.
    private static func isAutoDiscoverEnabled() -> Bool {
        let box = PixooSettingsDataBox()
        let semaphore = DispatchSemaphore(value: 0)
        settingsReadQueue.async {
            box.set(try? Data(contentsOf: settingsFile))
            semaphore.signal()
        }
        guard semaphore.wait(timeout: .now() + settingsReadTimeout) == .success,
              let data = box.get(),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return (json["pixooAutoDiscover"] as? Bool) == true
    }

    /// Local non-internal IPv4 /24 subnets, with this host's address to skip.
    /// Internal (not private) so the Settings sheet's **Scan LAN** button can
    /// run the same sweep this module does. Auto-discovery is off by default,
    /// and the App Store app has no `agentdeck pixoo scan` to fall back on, so
    /// the UI needs a first-class way to find a panel — user-initiated, in the
    /// foreground, with the result on screen. Pure `getifaddrs`; no actor state.
    static func localIPv4Subnets() -> [(base: String, selfIP: String)] {
        var subnets: [(String, String)] = []
        var ifaddrPtr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddrPtr) == 0 else { return [] }
        defer { freeifaddrs(ifaddrPtr) }
        var cursor = ifaddrPtr
        while let p = cursor {
            defer { cursor = p.pointee.ifa_next }
            let flags = Int32(p.pointee.ifa_flags)
            guard (flags & IFF_UP) == IFF_UP, (flags & IFF_LOOPBACK) == 0,
                  let addr = p.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count),
                              nil, 0, NI_NUMERICHOST) == 0 else { continue }
            let ip = String(
                decoding: host.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) },
                as: UTF8.self
            )
            let parts = ip.split(separator: ".")
            guard parts.count == 4 else { continue }
            let base = parts[0...2].joined(separator: ".")
            if !subnets.contains(where: { $0.0 == base }) { subnets.append((base, ip)) }
        }
        return subnets
    }

    /// Probe one host: POST GetAllConf, accept if the reply carries `Brightness`.
    /// `nonisolated` + a fresh ephemeral session so the sweep runs concurrently
    /// instead of serializing on the actor (a 254-host serial sweep would take
    /// minutes).
    nonisolated private static func probeIsPixoo(ip: String, timeoutSec: TimeInterval) async -> Bool {
        guard let url = URL(string: "http://\(ip):80/post") else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeoutSec
        config.timeoutIntervalForResource = timeoutSec
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("close", forHTTPHeaderField: "Connection")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["Command": "Channel/GetAllConf"])
        request.timeoutInterval = timeoutSec
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
            return json["Brightness"] != nil
        } catch {
            return false
        }
    }

    /// Sweep a /24, `concurrency` probes in flight at a time.
    /// Internal for the same reason as `localIPv4Subnets()` — the Settings
    /// sheet's Scan LAN button reuses it rather than hand-mirroring the probe.
    nonisolated static func sweepSubnet(base: String, selfIP: String,
                                        concurrency: Int, timeoutSec: TimeInterval) async -> [String] {
        var hosts: [String] = []
        for i in 1...254 {
            let ip = "\(base).\(i)"
            if ip != selfIP { hosts.append(ip) }
        }
        var found: [String] = []
        var index = 0
        await withTaskGroup(of: (String, Bool).self) { group in
            func addNext() {
                guard index < hosts.count else { return }
                let ip = hosts[index]; index += 1
                group.addTask { (ip, await probeIsPixoo(ip: ip, timeoutSec: timeoutSec)) }
            }
            for _ in 0..<min(concurrency, hosts.count) { addNext() }
            while let (ip, ok) = await group.next() {
                if ok { found.append(ip) }
                addNext()
            }
        }
        return found
    }

    /// Persist newly-discovered IPs into settings.json under `pixooDevices`,
    /// skipping any already present.
    private static func persistDiscovered(ips: [String]) {
        let semaphore = DispatchSemaphore(value: 0)
        settingsReadQueue.async {
            var root: [String: Any] = [:]
            if let data = try? Data(contentsOf: settingsFile),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                root = json
            }
            var arr = (root["pixooDevices"] as? [[String: Any]]) ?? []
            let existing = Set(arr.compactMap { $0["ip"] as? String })
            for ip in ips where !existing.contains(ip) {
                arr.append(["ip": ip, "name": "Pixoo64"])
            }
            root["pixooDevices"] = arr
            if let out = try? JSONSerialization.data(withJSONObject: root, options: [.prettyPrinted]) {
                try? out.write(to: settingsFile)
            }
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + .milliseconds(1500))
    }

    private func autoDiscoverIfNeeded() async {
        guard devices.isEmpty, Self.isAutoDiscoverEnabled() else { return }
        var discovered: [String] = []
        for (base, selfIP) in Self.localIPv4Subnets() {
            discovered += await Self.sweepSubnet(base: base, selfIP: selfIP, concurrency: 32, timeoutSec: 0.6)
        }
        guard !discovered.isEmpty else { return }
        Self.persistDiscovered(ips: discovered)
        DaemonLogger.shared.info("Pixoo auto-discovered \(discovered.count) device(s): \(discovered.joined(separator: ", "))")
        await reloadDevicesFromSettings(reason: "auto-discover", force: true)
    }

    private func prepareDevice(_ device: PixooDevice) async {
        _ = await postCommand(device.ip, payload: [
            "Command": "Channel/SetIndex",
            "SelectIndex": 3,
        ])
        _ = await postCommand(device.ip, payload: [
            "Command": "Channel/SetBrightness",
            "Brightness": max(0, min(100, device.brightness ?? 100)),
        ])
        if let picId = await getHttpGifId(device.ip) {
            devicePicIds[device.ip] = picId
            DaemonLogger.shared.debug("Pixoo", "Synced PicID for \(device.ip): \(picId)")
        }
    }

    private func nextPicId(for ip: String) async -> Int? {
        let epoch = displayEpoch
        var picId = devicePicIds[ip]
        if picId == nil {
            guard let synced = await getHttpGifId(ip) else {
                return nil
            }
            picId = synced
        }
        guard epoch == displayEpoch, !displayDimmed, !Task.isCancelled else { devicePicIds.removeValue(forKey: ip); return nil }
        guard var next = picId else { return nil }
        next += 1
        if next >= picIdResyncThreshold {
            DaemonLogger.shared.info("[Pixoo] PicID \(next) near threshold for \(ip), resetting GIF ID and sleeping 2s for stabilization")
            guard let reply = await postCommand(ip, payload: ["Command": "Draw/ResetHttpGifId"]), Self.isPixooSuccess(reply) else { return nil }
            try? await Task.sleep(for: .milliseconds(PixooLoopPolicy.picIdResetDelayMs))
            next = 1
        }
        devicePicIds[ip] = next
        return next
    }

    private func getHttpGifId(_ ip: String) async -> Int? {
        guard let response = await postCommand(ip, payload: ["Command": "Draw/GetHttpGifId"]) else {
            return nil
        }
        guard Self.isPixooSuccess(response), let value = (response["PicId"] ?? response["PicID"]) as? NSNumber,
              CFGetTypeID(value) != CFBooleanGetTypeID(), value.doubleValue.isFinite,
              value.doubleValue >= 0, value.doubleValue <= Double(PixooLoopPolicy.maxPicCounter), value.doubleValue.rounded(.towardZero) == value.doubleValue else { return nil }
        return value.intValue
    }

    private func postCommand(_ ip: String, payload: [String: Any], timeout: TimeInterval? = nil, logFailures: Bool = true) async -> [String: Any]? {
        guard let url = URL(string: "http://\(ip):80/post") else { return nil }
        let currentTimeout = timeout ?? requestTimeout
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("close", forHTTPHeaderField: "Connection")
        guard JSONSerialization.isValidJSONObject(payload), let body = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        if let commandTransport {
            guard let data = await commandTransport(ip, body, currentTimeout) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
        request.httpBody = body
        request.timeoutInterval = currentTimeout

        do {
            let (data, response) = try await urlSession.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                if logFailures {
                    DaemonLogger.shared.debug("Pixoo", "No HTTP response from \(ip)")
                }
                return nil
            }
            guard (200..<300).contains(http.statusCode) else {
                let body = String(data: data, encoding: .utf8) ?? ""
                if logFailures {
                    DaemonLogger.shared.debug("Pixoo", "HTTP \(http.statusCode) from \(ip): \(body)")
                }
                return nil
            }
            if data.isEmpty { return [:] }
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                return json
            }
            return [:]
        } catch {
            if logFailures {
                DaemonLogger.shared.debug("Pixoo", "Request failed to \(ip): \(error.localizedDescription)")
            }
            return nil
        }
    }

    private func recordPushSuccess(ip: String, picId: Int, response: [String: Any]) {
        var state = deviceLogStates[ip] ?? DeviceLogState()
        let now = Date()
        let recoveredFromFailures = state.consecutiveFailures > 0
        let failedCount = state.consecutiveFailures
        state.consecutiveFailures = 0
        state.lastFailureMessage = nil
        state.backoffUntil = nil
        state.successCount += 1

        let shouldLogPeriodicSuccess: Bool
        if state.successCount == 1 {
            shouldLogPeriodicSuccess = true
        } else if state.successCount % successLogInterval == 0 {
            let enoughTimePassed = state.lastSuccessLogAt.map { now.timeIntervalSince($0) >= successLogMinInterval } ?? true
            shouldLogPeriodicSuccess = enoughTimePassed
        } else {
            shouldLogPeriodicSuccess = false
        }

        if recoveredFromFailures {
            DaemonLogger.shared.info("Pixoo recovered on \(ip) after \(failedCount) failed push(es); picId=\(picId)")
            state.lastSuccessLogAt = now
        } else if shouldLogPeriodicSuccess {
            let errorCode = (response["error_code"] as? Int) ?? (response["errorCode"] as? Int)
            if let errorCode {
                DaemonLogger.shared.debug("Pixoo", "Healthy → \(ip) pushes=\(state.successCount) picId=\(picId) error_code=\(errorCode)")
            } else {
                DaemonLogger.shared.debug("Pixoo", "Healthy → \(ip) pushes=\(state.successCount) picId=\(picId)")
            }
            state.lastSuccessLogAt = now
        }

        deviceLogStates[ip] = state
    }

    private func recordPushFailure(ip: String, reason: String) {
        var state = deviceLogStates[ip] ?? DeviceLogState()
        state.consecutiveFailures += 1
        let changedReason = state.lastFailureMessage != reason
        state.lastFailureMessage = reason

        // Circuit breaker: exponential backoff after threshold
        if state.consecutiveFailures >= backoffThreshold {
            let power = state.consecutiveFailures - backoffThreshold
            let delay = min(backoffInitialSec * pow(2.0, Double(power)), backoffMaxSec)
            state.backoffUntil = Date().addingTimeInterval(delay)

            if state.consecutiveFailures == backoffThreshold {
                DaemonLogger.shared.error("[Pixoo] \(ip) offline — \(backoffThreshold) consecutive failures. Pausing frame pushes and probing with exponential backoff. Power-cycle the device if it doesn't recover.")
            }
        }

        if state.consecutiveFailures == 1 || state.consecutiveFailures == 5 || state.consecutiveFailures % 20 == 0 || changedReason {
            DaemonLogger.shared.error("Pixoo failure on \(ip): \(reason) [count=\(state.consecutiveFailures)]")
        }

        deviceLogStates[ip] = state
    }

    private static func makeSessionInfo(from raw: [String: Any]) -> SessionInfo? {
        guard let id = raw["id"] as? String else { return nil }

        let port: Int
        if let portValue = raw["port"] as? Int {
            port = portValue
        } else if let number = raw["port"] as? NSNumber {
            port = number.intValue
        } else {
            port = 0
        }

        return SessionInfo(
            id: id,
            port: port,
            projectName: raw["projectName"] as? String,
            agentType: raw["agentType"] as? String,
            alive: (raw["alive"] as? Bool) ?? true,
            state: raw["state"] as? String,
            waitingOn: decodePayload(CiWaitStatus.self, from: raw["waitingOn"]),
            subagents: decodePayload(SubagentSummary.self, from: raw["subagents"]),
            backgroundTaskCount: BackgroundDevicePolicy.decode(raw["backgroundTaskCount"])
        )
    }
}
#endif
