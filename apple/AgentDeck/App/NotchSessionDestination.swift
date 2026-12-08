#if os(macOS)
import AppKit

@MainActor
struct NotchSessionDestination {
    let app: NSRunningApplication
    let sessionURL: URL?

    var title: String {
        if sessionURL != nil { return "Go to session" }
        return "Open \(app.localizedName ?? "app")"
    }

    static func navigate(_ reference: AttentionSessionReference, stateHolder: AgentStateHolder,
                         daemonService: DaemonService, dashboardOnly: Bool = false,
                         attentionAccess: AttentionSessionAccess = .shared,
                         dismiss: () -> Void = {}) async {
        if !dashboardOnly,
           let target = await resolve(reference, daemonService: daemonService),
           !Task.isCancelled,
           let snapshot = stateHolder.attentionSessionSnapshot,
           snapshot.endpoint == reference.endpoint, snapshot.isFresh(),
           snapshot.sessions.contains(where: { $0.id == reference.sessionID && $0.alive }),
           await target.reveal() {
            dismiss()
            return
        }
        guard !Task.isCancelled else { return }
        try? await attentionAccess.openSession(reference)
        dismiss()
    }

    static func resolve(_ reference: AttentionSessionReference, daemonService: DaemonService) async -> Self? {
        guard let source = await daemonService.localOriginForSession(reference), !Task.isCancelled else { return nil }
        if case .codex(let thread) = source {
            let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.openai.codex")
                .filter { !$0.isTerminated && $0.activationPolicy == .regular }
            guard apps.count == 1, let app = apps.first else { return nil }
            return Self(app: app, sessionURL: desktopURL(bundle: app.bundleIdentifier, thread: thread))
        }
        guard case .host(let origin, let chat) = source,
              let initial = ProcessEnumerator.localProcess(pid: Int(origin.identity.pid)),
              initial.identity == origin.identity else { return nil }
        var process = initial
        // Parent start times also fence a stale PID link after reparenting.
        for _ in 0..<32 {
            let command = process.command.lowercased()
            // A multiplexer can reattach to a different terminal. Its original
            // app ancestor and inherited iTerm2 ID cannot locate the pane.
            guard command != "screen", !command.hasPrefix("tmux") else { return nil }
            if let app = NSRunningApplication(processIdentifier: process.identity.pid),
               app.activationPolicy == .regular, !app.isTerminated,
               app.processIdentifier != ProcessInfo.processInfo.processIdentifier {
                let link = iTermSessionURL(app: app, sessionID: origin.iTermSessionID)
                    ?? desktopURL(bundle: app.bundleIdentifier, chat: chat)
                return Self(app: app, sessionURL: link)
            }
            guard let parent = ProcessEnumerator.localProcess(pid: Int(process.parentPID)),
                  parent.identity.pid != process.identity.pid,
                  parent.identity.startedAt <= process.identity.startedAt else { return nil }
            process = parent
        }
        return nil
    }

    func reveal() async -> Bool {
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

    private static func iTermSessionURL(app: NSRunningApplication,
                                        sessionID: String?) -> URL? {
        guard app.bundleIdentifier == "com.googlecode.iterm2", let bundleURL = app.bundleURL,
              let version = Bundle(url: bundleURL)?.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              version.compare("3.7", options: .numeric) != .orderedAscending,
              let id = sessionID else { return nil }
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
#endif
