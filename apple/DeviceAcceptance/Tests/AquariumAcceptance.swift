import XCTest

final class AquariumAcceptance: XCTestCase {
    @MainActor func testDashboardOrientations() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "bound.serendipity.agent.deck")
        let prior = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = prior }
        for appearance in ["standard", "aquarium3d"] {
            app.launchArguments = ["-prefs.dashboardType", appearance]
            app.launch()
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
            for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
                XCUIDevice.shared.orientation = orientation
                let name = "\(appearance)-\(orientation.rawValue)"
                let dashboard = app.descendants(matching: .any).matching(NSPredicate(
                    format: "identifier BEGINSWITH %@ OR label CONTAINS[c] %@",
                    "dashboard-", "OpenClaw"
                )).firstMatch
                let found = dashboard.waitForExistence(timeout: 12)
                Thread.sleep(forTimeInterval: 2)
                let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                image.name = name
                image.lifetime = .keepAlways
                add(image)
                XCTAssertTrue(found, "Dashboard unavailable")
                XCTAssertEqual(app.state, .runningForeground)
                XCTAssertEqual(app.frame.width > app.frame.height, orientation.isLandscape)
            }
            app.terminate()
        }
    }
}
