#if os(macOS)
import Foundation
import Security
import os

/// Trust material comes from the operator's selected public certificate file.
struct OpenClawGatewayTrust: Sendable {
    static let host = "localhost"
    static let port = 18789
    static let certificateRequired = "Enable Gateway TLS and import its public certificate for localhost in OpenClaw settings."
    static let certificateUnverified = "Check that Gateway TLS is enabled and the imported public certificate matches localhost."
    static let maximumCertificateBytes = 32 * 1024
    static let url = URL(string: "wss://localhost:18789")!

    private static let preference = "prefs.openClawGatewayCertificate"
    let certificateDER: Data

    static func saved(defaults: UserDefaults = .standard) -> OpenClawGatewayTrust? {
        defaults.data(forKey: preference).flatMap { OpenClawGatewayTrust(certificateData: $0) }
    }

    func save(defaults: UserDefaults = .standard) {
        defaults.set(certificateDER, forKey: Self.preference)
    }

    func isCurrent(defaults: UserDefaults = .standard) -> Bool {
        defaults.data(forKey: Self.preference) == certificateDER
    }

    init?(certificateData: Data) {
        guard !certificateData.isEmpty, certificateData.count <= Self.maximumCertificateBytes else { return nil }
        let bytes: Data
        if let pem = String(data: certificateData, encoding: .utf8),
           let start = pem.range(of: "-----BEGIN CERTIFICATE-----"),
           let end = pem.range(of: "-----END CERTIFICATE-----", range: start.upperBound..<pem.endIndex) {
            guard let der = Data(base64Encoded: String(pem[start.upperBound..<end.lowerBound]).filter { !$0.isWhitespace }) else {
                return nil
            }
            bytes = der
        } else {
            bytes = certificateData
        }
        guard SecCertificateCreateWithData(nil, bytes as CFData) != nil else { return nil }
        certificateDER = bytes
    }

    func accepts(_ trust: SecTrust, host: String, port: Int) -> Bool {
        // Restrict the trust policy before asking Security to evaluate or
        // resolve a chain, including for a connection we will refuse.
        guard host == Self.host, port == Self.port,
              let anchor = SecCertificateCreateWithData(nil, certificateDER as CFData),
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil),
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else { return false }
        return SecCertificateCopyData(leaf) as Data == certificateDER
    }

    func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: Delegate(trust: self), delegateQueue: nil)
    }

    // Every socket owns a fresh session. Never infer peer authentication from
    // successful TCP, a WebSocket frame, or a previous session's TLS challenge.
    static func authenticated(_ session: URLSession?, defaults: UserDefaults = .standard) -> Bool {
        guard let delegate = session?.delegate as? Delegate else { return false }
        return delegate.verified.withLock { $0 } && delegate.trust.isCurrent(defaults: defaults)
    }

    final class Delegate: NSObject, URLSessionTaskDelegate {
        fileprivate let verified = OSAllocatedUnfairLock(initialState: false)
        let trust: OpenClawGatewayTrust

        init(trust: OpenClawGatewayTrust) {
            self.trust = trust
        }

        func verify(_ peer: SecTrust, host: String, port: Int) -> Bool {
            let accepted = trust.accepts(peer, host: host, port: port)
            verified.withLock { $0 = accepted }
            return accepted
        }

        func urlSession(
            _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let endpoint = challenge.protectionSpace
            guard endpoint.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let peer = endpoint.serverTrust, verify(peer, host: endpoint.host, port: endpoint.port) else {
                verified.withLock { $0 = false }
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }
            completionHandler(.useCredential, URLCredential(trust: peer))
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            verified.withLock { $0 = false }
            completionHandler(nil)
        }
    }
}
#endif
