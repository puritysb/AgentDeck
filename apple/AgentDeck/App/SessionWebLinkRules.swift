import Foundation

/// Mirror of `shared/src/session-web-link.ts`: the web UI that opens a session
/// with no window on this Mac. Both suites replay
/// `shared/session-web-link-vectors.json` (`SessionWebLinkRulesTests`).
enum SessionWebLinkRules {
    static let hermesDashboardSessionsURL = "http://127.0.0.1:9119/sessions"

    private static let uuidTail = try! NSRegularExpression(
        pattern: "([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$",
        options: [.caseInsensitive])
    private static let gatewayURL = try! NSRegularExpression(
        pattern: #"^(wss?)://([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::([0-9]{1,5}))?(?:[/?#].*)?$"#,
        options: [.caseInsensitive])
    /// `encodeURIComponent`'s unreserved set.
    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    private static func encode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    private static func literal(_ segment: String) -> String {
        if segment == "." { return "~dot" }
        if segment == ".." { return "~dotdot" }
        return encode(segment.hasPrefix("~") ? "~" + segment : segment)
    }

    private static func group(_ match: NSTextCheckingResult, _ index: Int, in text: String) -> String? {
        Range(match.range(at: index), in: text).map { String(text[$0]) }
    }

    static func openClawChatPath(_ sessionKey: String?) -> String {
        guard let sessionKey, sessionKey.utf16.count <= 512, sessionKey.hasPrefix("agent:") else { return "/chat" }
        let body = sessionKey.dropFirst("agent:".count)
        guard let colon = body.firstIndex(of: ":") else { return "/chat" }
        let agent = String(body[..<colon]), rest = String(body[body.index(after: colon)...])
        guard !agent.isEmpty, !rest.isEmpty else { return "/chat" }
        let base = "/chat/" + encode(agent)
        if rest == "main" { return base }
        let segments = rest.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        if segments.contains(where: \.isEmpty) { return "/chat" }
        if !segments.contains(where: { $0.hasPrefix("incognito-") }),
           let match = uuidTail.firstMatch(in: rest, range: NSRange(rest.startIndex..., in: rest)) {
            let hex = (1...5).compactMap { group(match, $0, in: rest) }.joined().lowercased()
            return base + "/" + hex
        }
        let marker = segments.count == 1 ? "/~key" : ""
        return base + marker + "/" + segments.map(literal).joined(separator: "/")
    }

    #if os(macOS)
    /// A session page answers 404 to a request without the browser's login,
    /// so the Control UI itself is what must answer; the browser opens the
    /// session page. Hermes serves its pages only when the web UI is on
    /// (`hermes serve` answers 404), so its page is its own probe.
    static func openClawOrigin(gatewayURL: String, sessionKey: String?) -> IslandOrigin? {
        guard let url = openClawControlUiURL(gatewayURL: gatewayURL, sessionKey: sessionKey),
              let probe = openClawControlUiURL(gatewayURL: gatewayURL, sessionKey: nil) else { return nil }
        return .web(url, probe: probe)
    }

    static var hermesDashboardOrigin: IslandOrigin? {
        URL(string: hermesDashboardSessionsURL).map { .web($0, probe: $0) }
    }
    #endif

    static func openClawControlUiURL(gatewayURL url: String, sessionKey: String?) -> URL? {
        guard let match = gatewayURL.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)),
              let scheme = group(match, 1, in: url), let host = group(match, 2, in: url) else { return nil }
        let secure = scheme.lowercased() == "wss"
        var port: Int?
        if let text = group(match, 3, in: url) {
            guard let value = Int(text), (1...65535).contains(value) else { return nil }
            port = value == (secure ? 443 : 80) ? nil : value
        }
        let authority = host.lowercased() + (port.map { ":\($0)" } ?? "")
        return URL(string: "\(secure ? "https" : "http")://\(authority)\(openClawChatPath(sessionKey))")
    }
}
