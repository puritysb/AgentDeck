#if os(macOS)
import AppKit

/// Where a Session Island click goes: the session's own window, or its agent's
/// web UI when it has no window on this Mac. A session with neither has no
/// destination, and the island offers no link for it — it never falls back to
/// the AgentDeck Dashboard (that stays an explicit "View in Dashboard").
@MainActor
struct NotchSessionDestination {
    enum Target {
        case app(NSRunningApplication, URL?)
        case web(URL)
    }

    let target: Target

    var title: String {
        switch target {
        case .web: return String(localized: "Open in Browser")
        case .app(_, .some): return String(localized: "Go to session")
        case .app(let app, nil): return String(localized: "Open \(app.localizedName ?? "app")")
        }
    }

    /// Opens the session's destination. False when it has none or it failed;
    /// the caller then keeps the island as it is.
    @discardableResult
    static func navigate(_ reference: AttentionSessionReference, stateHolder: AgentStateHolder,
                         daemonService: DaemonService, dismiss: () -> Void = {}) async -> Bool {
        func isCurrent() -> Bool {
            guard let snapshot = stateHolder.attentionSessionSnapshot,
                  snapshot.endpoint == reference.endpoint, snapshot.isFresh() else { return false }
            return snapshot.sessions.contains { $0.id == reference.sessionID && $0.alive }
        }
        guard isCurrent(), let target = await resolve(reference, daemonService: daemonService),
              !Task.isCancelled, isCurrent(), await target.reveal() else { return false }
        dismiss()
        return true
    }

    /// The explicit "View in Dashboard" command.
    static func showInDashboard(_ reference: AttentionSessionReference,
                                attentionAccess: AttentionSessionAccess = .shared,
                                dismiss: () -> Void = {}) async {
        try? await attentionAccess.openSession(reference)
        dismiss()
    }

    static func resolve(_ reference: AttentionSessionReference, daemonService: DaemonService) async -> Self? {
        guard let source = await daemonService.localOriginForSession(reference), !Task.isCancelled else { return nil }
        switch source {
        case .web(let url, let probe):
            // Only a page served on this Mac: a remote Gateway is another
            // machine's session, which the island does not open.
            let local: Set<String> = ["127.0.0.1", "localhost", "::1"]
            guard local.contains(url.host?.lowercased() ?? ""), url.host == probe.host, url.port == probe.port,
                  await WebReachability.shared.answers(probe), !Task.isCancelled else { return nil }
            return Self(target: .web(url))
        case .codex(let thread):
            // The URL scheme routes to one Codex app however many are running.
            guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.openai.codex")
                .first(where: { !$0.isTerminated && $0.activationPolicy == .regular }) else { return nil }
            return Self(target: .app(app, desktopURL(bundle: app.bundleIdentifier, thread: thread)))
        case .host(let origin, let chat):
            return host(origin, chat: chat)
        }
    }

    private static func host(_ origin: LocalSessionOrigin, chat: String?) -> Self? {
        guard let initial = ProcessEnumerator.localProcess(pid: Int(origin.identity.pid)),
              initial.identity == origin.identity else { return nil }
        var process = initial
        // Parent start times also fence a stale PID link after reparenting.
        for _ in 0..<32 {
            let command = process.command.lowercased()
            // A multiplexer can reattach to a different terminal. Its original
            // app ancestor and inherited iTerm2 ID cannot locate the pane.
            guard command != "screen", !command.hasPrefix("tmux") else { return nil }
            // Persistent iTerm sessions survive the GUI quitting or upgrading.
            // Their server is a child of launchd, not of the running GUI.
            if command.hasPrefix("itermserver-") {
                guard isITermServer(process) else { return nil }
                let apps = NSRunningApplication.runningApplications(withBundleIdentifier: iTermBundleID)
                    .filter { !$0.isTerminated && $0.activationPolicy == .regular }
                guard apps.count == 1, let app = apps.first else { return nil }
                return Self(target: .app(app, iTermSessionURL(app: app, origin: origin)))
            }
            if let app = NSRunningApplication(processIdentifier: process.identity.pid),
               app.activationPolicy == .regular, !app.isTerminated,
               app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
                let link = iTermSessionURL(app: app, origin: origin)
                    ?? desktopURL(bundle: app.bundleIdentifier, chat: chat)
                return Self(target: .app(app, link))
            }
            guard let parent = ProcessEnumerator.localProcess(pid: Int(process.parentPID)),
                  parent.identity.pid != process.identity.pid,
                  parent.identity.startedAt <= process.identity.startedAt else { return nil }
            process = parent
        }
        return nil
    }

    func reveal() async -> Bool {
        switch target {
        case .web(let url):
            return NSWorkspace.shared.open(url)
        case .app(let app, let sessionURL):
            guard !app.isTerminated else { return false }
            if let sessionURL, let bundleURL = app.bundleURL {
                let configuration = NSWorkspace.OpenConfiguration()
                if (try? await NSWorkspace.shared.open([sessionURL], withApplicationAt: bundleURL,
                                                        configuration: configuration)) != nil {
                    return true
                }
            }
            return app.activate(options: [])
        }
    }

    static func desktopURL(bundle: String?, thread: String? = nil, chat: String? = nil) -> URL? {
        if bundle == "com.openai.codex", let thread, UUID(uuidString: thread) != nil {
            return URL(string: "codex://threads/" + thread)
        }
        if bundle == "com.anthropic.claudefordesktop", let chat,
           chat.range(of: #"\Alocal_[a-zA-Z0-9-]{1,64}\z"#, options: .regularExpression) != nil {
            return URL(string: "claude://code/continue?session=" + chat)
        }
        return nil
    }

    private static let iTermBundleID = "com.googlecode.iterm2"

    // p_comm is truncated (e.g. "iTermServer-3.7."). Check the actual
    // executable in this account's home, independent of the GUI version.
    private static func isITermServer(_ process: ProcessEnumerator.LocalProcess) -> Bool {
        var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN) * 4)
        let pid = process.identity.pid
        guard proc_pidpath(pid, &path, UInt32(path.count)) > 0,
              ProcessEnumerator.localProcess(pid: Int(pid))?.identity == process.identity,
              let home = accountHome else { return false }
        return isITermServer(path: String(decoding: path.prefix { $0 != 0 }, as: UTF8.self), home: home)
    }

    private static let accountHome: String? = {
        var entry = passwd()
        var result: UnsafeMutablePointer<passwd>?
        var buffer = [CChar](repeating: 0, count: 16384)
        return buffer.withUnsafeMutableBufferPointer { ptr in
            guard getpwuid_r(getuid(), &entry, ptr.baseAddress, ptr.count, &result) == 0,
                  result != nil, let home = entry.pw_dir else { return nil }
            return String(cString: home)
        }
    }()

    static func isITermServer(path: String, home: String) -> Bool {
        let prefix = home + "/Library/Application Support/iTerm2/iTermServer-"
        guard path.hasPrefix(prefix) else { return false }
        let version = String(path.dropFirst(prefix.count))
        return version.range(of: #"\A[0-9]+(?:\.[0-9]+){1,3}\z"#, options: .regularExpression) != nil
    }

    private static func iTermSessionURL(app: NSRunningApplication, origin: LocalSessionOrigin) -> URL? {
        guard app.bundleIdentifier == iTermBundleID, let bundleURL = app.bundleURL,
              let version = Bundle(url: bundleURL)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              version.compare("3.7", options: .numeric) != .orderedAscending,
              let id = origin.iTermSessionID ?? ProcessEnumerator.iTermSessionID(for: origin.identity) else { return nil }
        return iTermRevealURL(sessionID: id)
    }

    static func iTermRevealURL(sessionID: String) -> URL? {
        guard sessionID.utf8.count <= 128,
              sessionID.range(of: #"^w[0-9]+t[0-9]+p[0-9]+:[0-9A-Fa-f-]+$"#, options: .regularExpression) != nil,
              UUID(uuidString: String(sessionID.split(separator: ":").last ?? "")) != nil else { return nil }
        var parts = URLComponents()
        parts.scheme = "iterm2"
        parts.path = "reveal"
        parts.queryItems = [URLQueryItem(name: "sessionid", value: sessionID)]
        return parts.url
    }
}
/// Whether a session's web UI answers right now. A link is offered only for a
/// page that loads; results are kept briefly so hovering a list does not probe
/// once per row.
@MainActor
final class WebReachability {
    static let shared = WebReachability()
    private var verdicts: [URL: (ok: Bool, at: Date)] = [:]
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 2
        config.timeoutIntervalForResource = 2
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.connectionProxyDictionary = [:]
        return URLSession(configuration: config, delegate: IslandNoRedirect(), delegateQueue: nil)
    }()

    static func accepts(_ response: URLResponse, for url: URL) -> Bool {
        guard let http = response as? HTTPURLResponse, http.url == url else { return false }
        return (200..<300).contains(http.statusCode)
    }

    func answers(_ url: URL) async -> Bool {
        if let verdict = verdicts[url], Date().timeIntervalSince(verdict.at) < 15 { return verdict.ok }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        let result = try? await session.data(for: request)
        let ok = result.map { Self.accepts($0.1, for: url) } ?? false
        verdicts[url] = (ok, Date())
        if verdicts.count > 32 { verdicts = verdicts.filter { Date().timeIntervalSince($0.value.at) < 15 } }
        return ok
    }
}
#endif
