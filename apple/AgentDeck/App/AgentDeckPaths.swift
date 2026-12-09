// AgentDeckPaths.swift — Central source of truth for AgentDeck data paths.
//
// App Store blocker #7: The `~/.agentdeck/` directory lived behind the
// `com.apple.security.temporary-exception.files.home-relative-path.read-write`
// entitlement, which App Review rejects. App Sandbox requires data to live
// inside the app's own container or a declared Group Container. The App Store
// build uses the app's own sandbox container so the provisioning profile does
// not need the optional App Groups capability.
//
// Runtime behavior:
//   - Sandboxed App Store runs write to:
//     `~/Library/Containers/bound.serendipity.agent.deck/Data/Library/Application Support/AgentDeck/`.
//   - iOS uses its data container’s Library/Application Support/AgentDeck.
//   - Unsandboxed macOS dev builds and xctest continue to use the legacy
//     `~/.agentdeck/` path so local CLI/plugin workflows remain unchanged.
//
// Migration: Users who were on a pre-Group-Container build have data in
// `~/.agentdeck/`. `migrateLegacyDataIfNeeded()` was intended to copy those
// files while the legacy entitlement exception was still present. That
// exception was removed on 2026-04-17, so the shipped App Store binary can no
// longer read the legacy directory — `stat(2)` still reports it as existing
// across the sandbox, but `contentsOfDirectory` throws NSCocoaErrorDomain 257.
// The migration therefore short-circuits under `AgentDeckRuntime.isSandboxed`
// and remains functional only for unsandboxed dev builds / xctest.

import Darwin
import Foundation

enum AgentDeckPaths {
    /// Root directory for all AgentDeck persistent state. Sandboxed App Store
    /// runs use the app container's Application Support directory; unsandboxed
    /// dev builds and xctest use the legacy `~/.agentdeck/` layout.
    static var baseDirectory: URL {
        if let envPath = ProcessInfo.processInfo.environment["AGENTDECK_DATA_DIR"] {
            let container = URL(fileURLWithPath: envPath)
            try? FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
            return container
        }
        return cachedBaseDirectory
    }

    private static let cachedBaseDirectory: URL = {
        let fm = FileManager.default
        #if os(iOS)
        // iOS is always containerized. The macOS sandbox environment flag is
        // absent there; it must not select the home-root CLI data directory.
        let useApplicationSupport = true
        #else
        let useApplicationSupport = AgentDeckRuntime.isSandboxed
        #endif
        if useApplicationSupport,
           let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let container = appSupport.appendingPathComponent("AgentDeck", isDirectory: true)
            try? fm.createDirectory(at: container, withIntermediateDirectories: true)
            return container
        }
        let fallback = URL(fileURLWithPath: NSHomeDirectory())
            .appendingPathComponent(".agentdeck", isDirectory: true)
        try? fm.createDirectory(at: fallback, withIntermediateDirectories: true)
        return fallback
    }()

    /// Legacy location (`~/.agentdeck/` in the user's REAL home, reached via
    /// `getpwuid` to bypass the sandbox container redirect). Used only by
    /// `migrateLegacyDataIfNeeded()`; all normal reads/writes go through
    /// `baseDirectory`.
    static let legacyRealHomeDirectory: URL? = {
        guard let pw = getpwuid(getuid()), let ptr = pw.pointee.pw_dir else { return nil }
        let home = String(cString: ptr)
        return URL(fileURLWithPath: home).appendingPathComponent(".agentdeck", isDirectory: true)
    }()

    // MARK: - Convenience file URLs

    static var daemonJson: URL { baseDirectory.appendingPathComponent("daemon.json") }
    static var daemonCrashLog: URL { baseDirectory.appendingPathComponent("daemon-crash.log") }
    #if os(macOS)
    static var daemonOwnerSocketDirectory: URL {
        // Keep the socket path short enough for sockaddr_un, including in the
        // App Store container, and leave temporary-directory cleanup out of its lifecycle.
        let profile = ProcessInfo.processInfo.environment["AGENTDECK_DATA_DIR"] == nil && AgentDeckRuntime.isSandboxed
            ? URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            : baseDirectory
        return profile.appendingPathComponent("adk", isDirectory: true)
    }
    static var daemonHandoverKeyDirectory: URL? {
        guard ProcessInfo.processInfo.environment["AGENTDECK_DATA_DIR"] == nil, AgentDeckRuntime.isSandboxed else { return nil }
        // The Swift sandbox and the user's login service can both read regular
        // files here. Darwin applies stricter rules to Unix sockets.
        let capacity = confstr(_CS_DARWIN_USER_CACHE_DIR, nil, 0)
        guard capacity > 1 else { return nil }
        var bytes = [CChar](repeating: 0, count: capacity)
        guard confstr(_CS_DARWIN_USER_CACHE_DIR, &bytes, capacity) == capacity else { return nil }
        let path = String(decoding: bytes.dropLast().map { UInt8(bitPattern: $0) }, as: UTF8.self)
        return URL(fileURLWithPath: path, isDirectory: true).appendingPathComponent("adk", isDirectory: true)
    }
    static func deviceSecurity(in directory: URL) -> URL { directory.appendingPathComponent("device-security.json") }
    static func deviceCredentials(in directory: URL) -> URL { directory.appendingPathComponent("device-credentials.json") }
    static func authCredentials(in directory: URL) -> URL { directory.appendingPathComponent(PairingCredentialRules.file) }
    static func authCredentialLock(in directory: URL) -> URL { directory.appendingPathComponent(PairingCredentialRules.lockFile) }
    static var authCredentials: URL { authCredentials(in: baseDirectory) }
    #endif
    static func authToken(in directory: URL) -> URL { directory.appendingPathComponent("auth-token") }
    static func authTokenAccepted(in directory: URL) -> URL { directory.appendingPathComponent("auth-token-accepted") }
    static var authToken: URL { baseDirectory.appendingPathComponent("auth-token") }
    /// Tokens still accepted but no longer handed out — see `AuthManager.adoptPeerToken`.
    static var authTokenAccepted: URL { baseDirectory.appendingPathComponent("auth-token-accepted") }
    /// Peers the operator approved from the app instead of spending a pairing
    /// code. Persisted so an approval survives a restart — an approval the user
    /// has to repeat every launch is not an approval.
    static var pairingApproved: URL { baseDirectory.appendingPathComponent("pairing-approved.json") }
    static var sessionsJson: URL { baseDirectory.appendingPathComponent("sessions.json") }
    static var settingsJson: URL { baseDirectory.appendingPathComponent("settings.json") }
    static var pocketAutonomyJson: URL { baseDirectory.appendingPathComponent("pocket-autonomy.json") }
    static var timelineJson: URL { baseDirectory.appendingPathComponent("timeline.json") }
    static var apmeSqlite: URL { baseDirectory.appendingPathComponent("apme.sqlite") }
    static var compatibilityJson: URL { baseDirectory.appendingPathComponent("compatibility.json") }
    static var swiftDaemonLog: URL { baseDirectory.appendingPathComponent("swift-daemon.log") }

    /// Path suitable for building shell commands that run OUTSIDE the app
    /// process (hook installer commands the CLI writes into Claude Code's
    /// settings). Returns a POSIX path string.
    static var daemonJsonShellPath: String { daemonJson.path }

    // MARK: - Migration

    /// Copy any files present in `~/.agentdeck/` (real-home) into the App
    /// Group container. Skips files that already exist in the destination so
    /// we never overwrite newer data. Silent by design — per-file errors are
    /// logged via NSLog but never thrown; migration is best-effort.
    ///
    /// Idempotent: if the destination already has `daemon.json` and the source
    /// has nothing newer, this is a no-op. If the legacy directory is absent
    /// (fresh install, or a later build that dropped the home-relative-path
    /// entitlement so the source is unreadable), returns immediately.
    @discardableResult
    static func migrateLegacyDataIfNeeded() -> Int {
        migrateLegacyData(
            from: legacyRealHomeDirectory,
            to: baseDirectory,
            isSandboxed: AgentDeckRuntime.isSandboxed,
            hasExplicitDataDirectory: ProcessInfo.processInfo.environment["AGENTDECK_DATA_DIR"] != nil
        )
    }

    /// An explicit data directory is an isolation boundary, not a migration
    /// destination. In particular, never import the user's daemon registry or
    /// credentials into a QA instance that chose an empty directory.
    @discardableResult
    static func migrateLegacyData(from legacy: URL?, to destination: URL,
                                  isSandboxed: Bool, hasExplicitDataDirectory: Bool) -> Int {
        // Sandboxed App Store builds cannot read `~/.agentdeck/` — the
        // home-relative-path entitlement was removed on 2026-04-17, so
        // `contentsOfDirectory` will always throw NSCocoaErrorDomain 257 here.
        // `fileExists` returns true via cross-container stat(2), so we can't
        // rely on it to early-exit. Skip explicitly to avoid logging a
        // recurring failure on every launch.
        guard !isSandboxed, !hasExplicitDataDirectory else { return 0 }
        guard let legacy else { return 0 }
        let fm = FileManager.default
        guard fm.fileExists(atPath: legacy.path) else { return 0 }

        // If source == destination (fallback mode before sandbox routing is
        // active), nothing to do. We canonicalize by resolving symlinks and
        // comparing standardized paths.
        let legacyStd = legacy.standardizedFileURL.resolvingSymlinksInPath().path
        let baseStd = destination.standardizedFileURL.resolvingSymlinksInPath().path
        if legacyStd == baseStd { return 0 }

        var copied = 0
        do {
            let items = try fm.contentsOfDirectory(at: legacy, includingPropertiesForKeys: nil)
            for src in items {
                let dst = destination.appendingPathComponent(src.lastPathComponent)
                if fm.fileExists(atPath: dst.path) { continue }
                do {
                    try fm.copyItem(at: src, to: dst)
                    copied += 1
                } catch {
                    NSLog("[AgentDeckPaths] Migration copy failed for \(src.lastPathComponent): \(error.localizedDescription)")
                }
            }
        } catch {
            NSLog("[AgentDeckPaths] Migration listing failed: \(error.localizedDescription)")
        }
        if copied > 0 {
            NSLog("[AgentDeckPaths] Migrated \(copied) file(s) from \(legacy.path) → \(destination.path)")
        }
        return copied
    }
}

/// Runtime feature gates that depend on the process's execution environment.
///
/// Single source of truth for "am I running inside App Sandbox?" so
/// sandbox-gated features (subprocess spawn, arbitrary file I/O outside the
/// container, etc.) all agree. macOS sets `APP_SANDBOX_CONTAINER_ID` in the
/// environment of any sandboxed process — this is the standard detection
/// mechanism.
///
/// Fallback: on non-macOS platforms we always return `false`. On macOS unit
/// tests the variable is unset (xctest runs outside the sandbox even for
/// sandboxed targets), which matches the behavior we want — tests can
/// exercise the deterministic path without a special override.
enum AgentDeckRuntime {
    /// True when the current process is running inside macOS App Sandbox.
    /// Phase 0 (App Store MVP) uses this to graceful-disable APME Layer 1
    /// deterministic checks, which need subprocess spawn (git/pnpm/xcodebuild)
    /// that the sandbox denies.
    static var isSandboxed: Bool {
        #if os(macOS)
        return ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] != nil
        #else
        return false
        #endif
    }
}
