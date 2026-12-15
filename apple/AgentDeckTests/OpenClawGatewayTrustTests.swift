#if os(macOS)
import Foundation
import Security
import XCTest
@testable import AgentDeck

final class OpenClawGatewayTrustTests: XCTestCase {
    func testOnlyTheSelectedGatewayCertificateAuthenticatesTheLocalEndpoint() async throws {
        // SecTrust evaluation can block. Keep both trust objects on the worker,
        // as the URLSession delegate does during a real handshake.
        try await Task.detached {
            try Self.checkGatewayCertificates()
        }.value
    }

    private static func checkGatewayCertificates() throws {
        XCTAssertFalse(Thread.isMainThread)
        let saved = try XCTUnwrap(OpenClawGatewayTrust(certificateData: Data(Self.paired.utf8)))
        let other = try XCTUnwrap(OpenClawGatewayTrust(certificateData: Data(Self.other.utf8)))
        let pinned = try peerTrust(saved)
        let unpinned = try peerTrust(other)
        XCTAssertTrue(saved.accepts(pinned, host: "localhost", port: 18789))
        XCTAssertFalse(saved.accepts(unpinned, host: "localhost", port: 18789))
        XCTAssertFalse(saved.accepts(pinned, host: "elsewhere.invalid", port: 18789))
        XCTAssertFalse(saved.accepts(pinned, host: "localhost", port: 18790))
    }

    func testPersistsOnlyThePublicCertificate() throws {
        let name = "OpenClawGatewayTrustTests." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        XCTAssertNil(OpenClawGatewayTrust.saved(defaults: defaults))
        XCTAssertNil(OpenClawGatewayTrust(certificateData: Data("not a certificate".utf8)))
        let trust = try XCTUnwrap(OpenClawGatewayTrust(certificateData: Data(Self.paired.utf8)))
        trust.save(defaults: defaults)
        XCTAssertEqual(OpenClawGatewayTrust.saved(defaults: defaults)?.certificateDER, trust.certificateDER)
    }

    private static func peerTrust(_ trust: OpenClawGatewayTrust) throws -> SecTrust {
        let leaf = try XCTUnwrap(SecCertificateCreateWithData(nil, trust.certificateDER as CFData))
        var result: SecTrust?
        XCTAssertEqual(SecTrustCreateWithCertificates(leaf, SecPolicyCreateSSL(true, "localhost" as CFString), &result), errSecSuccess)
        let certificateTrust = try XCTUnwrap(result)
        let date = Date(timeIntervalSince1970: 1797105133)
        XCTAssertEqual(SecTrustSetVerifyDate(certificateTrust, date as CFDate), errSecSuccess)
        return certificateTrust
    }

    // Local-only public certificate fixtures. Their private keys are discarded.
    private static let paired = """
        -----BEGIN CERTIFICATE-----
        MIIDNDCCAhygAwIBAgIUZF6ZARfzHerGk2WYsrEIY3YEo0swDQYJKoZIhvcNAQEL
        BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIxMTE5NTIxM1oXDTI3MDEx
        MDE5NTIxM1owFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
        AAOCAQ8AMIIBCgKCAQEAyV510vaYpO3O89aY/iVWtC33KBfB3W4WfMGkCuM93fRv
        k35VVsQxOyU8fsaZ0A+NXRKNpdabOSoH7xRNiuzgSl2iisxh1PKu4FLtDl2QFDWv
        YrLheVBkSbBSBOMlnyRCsvukGRgTXIJoTDXxGMrJXbLD2OXkvV80axQ95jUk1Zno
        U8/y8pWSPp4Qsiti824PojFF3yakjDn9DEWpyA6t4+pkmYX3UxX7veP7vuCQTVz0
        FevAtbF6ZDus7HdHm6b5e9UKA5CRV/rOLBNJ7nMLdvc/2tRIUXtaYYRv+dt1VuwC
        AioytwXV7CIifsFWoeokRE64eu4BzHQRl2Piz87+5wIDAQABo34wfDAdBgNVHQ4E
        FgQUtmR3Q+BNAq4f8BrlvTCxUOthWLYwHwYDVR0jBBgwFoAUtmR3Q+BNAq4f8Brl
        vTCxUOthWLYwDwYDVR0TAQH/BAUwAwEB/zAUBgNVHREEDTALgglsb2NhbGhvc3Qw
        EwYDVR0lBAwwCgYIKwYBBQUHAwEwDQYJKoZIhvcNAQELBQADggEBAJtdNsyjKHuE
        eC6tMIejf5C5VmbTohr+jOUGH73eQ64qTCU+5lsTJPVxjva9zeVJjq3LrxOABZUj
        tJFukZXJoDIYEo7vycYiqfNHPK5Y0zHvojK6Lx7EwGF7Wy06r5f1MugK1eZM4DSM
        OfshQvFiHubRpC1YJUtC5wbDseN5+92teqYe+DBwUH3aChkoCyN5V+sRMpfoiubP
        df6pBapaSwvllgYjItQq4E1Kj/F3eyjAblEX+Yvgkzeo8ZOoho457ElYFcCv1cOV
        GN3ugv+vFi7z5H5gdue8urjDJm8S9qQj3bo08iRRlXy9cddOZzJzD41cfwi5R0Ec
        4FxhMEVFRRw=
        -----END CERTIFICATE-----
        """
    private static let other = """
        -----BEGIN CERTIFICATE-----
        MIIDNDCCAhygAwIBAgIUU3RyK2u3aKEuBA9U7ltzswmUM80wDQYJKoZIhvcNAQEL
        BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIxMTE5NTIxM1oXDTI3MDEx
        MDE5NTIxM1owFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
        AAOCAQ8AMIIBCgKCAQEAv2JVsJSi3NWkCdRqfmr8CI3aAZC2ZCvyYV13KPr4A/+d
        qPIDD+o1HMiAIgHdUz8eIXAG+eNdBhh56PgGzllkMdx+0uQ2rj5EVBxQl1REnjhU
        D/KUdO83yY1chRrLrWcxdrmz8EMUyD5iAh3w1u4Ol1LxZBsu5X7z8KbLunGHjTAC
        vTRGeoImBDyhp59iklsw0MaGQV1++rH+jUSaQ820RmPVrev6ViD0Ex5aj4NczGp9
        ro2NMXkB+g4ck1bnTeGmD5rwXehwRDmiw4hfXi0dOQHqEHwhcyc7+zWCQTGIVX4m
        fN7Zy9RLeQyZEvJKrkofsXZK6E4AdlGKUDzhjOhKxQIDAQABo34wfDAdBgNVHQ4E
        FgQUFWby/DQdhKhLJxwj2xw4yMmmaR8wHwYDVR0jBBgwFoAUFWby/DQdhKhLJxwj
        2xw4yMmmaR8wDwYDVR0TAQH/BAUwAwEB/zAUBgNVHREEDTALgglsb2NhbGhvc3Qw
        EwYDVR0lBAwwCgYIKwYBBQUHAwEwDQYJKoZIhvcNAQELBQADggEBAGBJU5WXKWXJ
        9JzTMeG53T3/G542gyoPmSyD2mElQuVH7A3cpb6dLJDod0TaDC9hDx9vVkrcC+Kv
        Q1E4YtlwRbEixjSefNR9f2Puh3KmSZPiN06Vpf21+E+7Jlqf1K6YLUDi405ob/cI
        RnH2T/bBh9CBGXH3SGjK6rTsWAI+Zkmn4mq21BRoaQqs6wmJdTxPLygAR0jHm7x7
        KIwyDzaU6UmV0Kqdhu+jCqLZxVsYOLYjmYDZ/k9T+L3j6tSVLu3n6Nnr9H0LF5tD
        36XdUf6VYxzr1tGjGGRHSZIyi+78VNIthhbnSO9R5pShFbGUAgcaIFX2eDTKU2re
        RROuR0kfBb4=
        -----END CERTIFICATE-----
        """
}
#endif
