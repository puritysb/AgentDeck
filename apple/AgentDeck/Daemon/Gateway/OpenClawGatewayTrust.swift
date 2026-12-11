#if os(macOS)
import Foundation
import Security

/// Trust material comes from the operator's selected public certificate file.
struct OpenClawGatewayTrust: Sendable {
    static let host = "localhost"
    static let port = 18789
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

    private final class Delegate: NSObject, URLSessionTaskDelegate {
        let trust: OpenClawGatewayTrust

        init(trust: OpenClawGatewayTrust) {
            self.trust = trust
        }

        func urlSession(
            _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let endpoint = challenge.protectionSpace
            guard endpoint.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let peer = endpoint.serverTrust, trust.accepts(peer, host: endpoint.host, port: endpoint.port) else {
                completionHandler(.cancelAuthenticationChallenge, nil)
                return
            }
            completionHandler(.useCredential, URLCredential(trust: peer))
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
}
#endif
