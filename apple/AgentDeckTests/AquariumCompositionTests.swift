#if os(macOS)
import XCTest
import SwiftUI
import RealityKit
import simd
@testable import AgentDeck

/// The 2D aquarium as one composition: residents of every kind share the
/// water without stacking, resting bodies stand on the floor line where the
/// timeline begins, and nearer bodies paint over farther ones.
@MainActor
final class AquariumCompositionTests: XCTestCase {
    func testWeatherFitsTheHeaderAndLeavesTheMoonPathClear() {
        let weather = DashboardWeatherSnapshot(
            place: "Current location", tempC: -11, code: 0, summary: "Clear",
            todayMinC: -13, todayMaxC: -2,
            source: .init(id: "apple-weather", displayName: "Weather",
                          attributionUrl: "https://weather.apple.com/", markUrlDark: nil))
        for width: CGFloat in [900, 960, 1440] {
            for button in [true, false] {
                let card = DashboardHUDLayout.weatherWidth(availableWidth: width, hasUsageButton: button)
                let view = DashboardWeatherPill(weather: weather, reading: AquariumReading())
                    .frame(width: card).fixedSize(horizontal: false, vertical: true)
                let measured = NSHostingView(rootView: view).fittingSize
                XCTAssertLessThanOrEqual(measured.height, DashboardHUDLayout.headerHeight)
                let controls = button ? DashboardHUDLayout.usageButtonWidth + DashboardHUDLayout.edgePadding : 0
                let left = width - DashboardHUDLayout.edgePadding - controls - measured.width
                let lastCenter = width * (1 - TerrariumRules.skyOrbitInset)
                XCTAssertGreaterThan(left, lastCenter + AquariumSky.macBandLimit * TerrariumRules.skyDiskSize / 2)
            }
        }
    }

    func testLocalSkyAndWeatherExpiry() throws {
        let utc = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let jan = Date(timeIntervalSince1970: 0)
        let north = AquariumSky(date: jan, reading: AquariumReading(), zone: utc)
        XCTAssertEqual(north.season, "winter")
        XCTAssertEqual(north.daylight, 0)
        XCTAssertNil(north.condition)
        let reading = AquariumReading(southern: true, code: 63, issuedAt: 0, validUntil: 1000, source: "met-no")
        XCTAssertEqual(reading.condition(at: jan), "rain")
        XCTAssertNil(reading.condition(at: jan.addingTimeInterval(1)))
        XCTAssertNil(reading.condition(at: jan.addingTimeInterval(-1)))
        let south = AquariumSky(date: jan.addingTimeInterval(43200), reading: reading, zone: utc)
        XCTAssertEqual(south.season, "summer")
        XCTAssertEqual(south.daylight, 1)
        XCTAssertNil(south.condition)
        XCTAssertEqual(north.displayStamp, "030")
        XCTAssertEqual(south.displayStamp, "210")
        let stamp = AquariumSky(date: jan, reading: reading, zone: utc).displayStamp
        XCTAssertEqual(stamp, "014")
        var pixels = Data(repeating: 0, count: 11 * 11 * 3)
        pixels[0] = 255
        let painted = MatrixExpression.ambient(pixels, width: 11, stamp: stamp)
        XCTAssertEqual(painted[0], 255)
        XCTAssertEqual(Array(painted[12..<15]), [81, 159, 223])
        XCTAssertEqual(pixels[12], 0)
    }

    func testMoonIlluminationAndProjectedLimb() throws {
        let utc = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        func sky(_ instant: String, southern: Bool = false) throws -> AquariumSky {
            let date = try XCTUnwrap(ISO8601DateFormatter().date(from: instant))
            return AquariumSky(date: date, reading: AquariumReading(southern: southern), zone: utc)
        }
        // US Naval Observatory primary phase times, December 2026 (UT).
        let new = try sky("2026-12-09T00:52:00Z").moon
        let first = try sky("2026-12-17T05:42:00Z").moon
        let full = try sky("2026-12-24T01:28:00Z").moon
        let last = try sky("2026-12-30T18:59:00Z").moon
        let south = try sky("2026-12-17T05:42:00Z", southern: true).moon
        XCTAssertEqual(new.fraction, 0, accuracy: 0.005)
        XCTAssertEqual(first.fraction, 0.5, accuracy: 0.005)
        XCTAssertEqual(full.fraction, 1, accuracy: 0.005)
        XCTAssertEqual(last.fraction, 0.5, accuracy: 0.005)
        XCTAssertEqual(south.fraction, first.fraction)
        let rect = CGRect(x: 10, y: 20, width: 40, height: 40)
        let left = CGPoint(x: 20, y: 40), right = CGPoint(x: 40, y: 40)
        XCTAssertTrue(new.path(in: rect).isEmpty)
        for (moon, litLeft, litRight) in [(first, false, true), (last, true, false),
                                         (south, true, false), (full, true, true)] {
            let path = moon.path(in: rect)
            XCTAssertEqual(path.contains(left), litLeft)
            XCTAssertEqual(path.contains(right), litRight)
        }
        let crescent = try sky("2026-12-13T12:00:00Z").moon.path(in: rect)
        XCTAssertFalse(crescent.contains(right))
        XCTAssertTrue(crescent.contains(CGPoint(x: 48, y: 40)))
        let gibbous = try sky("2026-12-26T14:00:00Z").moon.path(in: rect)
        XCTAssertTrue(gibbous.contains(right))
        XCTAssertFalse(gibbous.contains(CGPoint(x: 48, y: 40)))
    }

    func testSkyOrbitFadesBeforeChangingSides() throws {
        let utc = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        func sky(_ hour: Int, _ minute: Int = 0) -> AquariumSky {
            AquariumSky(date: Date(timeIntervalSince1970: Double(hour * 3600 + minute * 60)),
                        reading: AquariumReading(), zone: utc)
        }
        XCTAssertGreaterThan(sky(18, 30).orbit, sky(17, 59).orbit)
        XCTAssertEqual(sky(23, 59).orbit, sky(0).orbit, accuracy: 0.002)
        for hour in [6, 19] {
            XCTAssertNotEqual(sky(hour - 1, 59).night, sky(hour).night)
            XCTAssertLessThan(sky(hour - 1, 59).visibility, 0.03)
            XCTAssertEqual(sky(hour).visibility, 0)
        }
    }

    func testOpenClawUsesForegroundSizeButStillFitsCrowdedFloor() async throws {
        let scene = AquariumResidents()
        let url = try XCTUnwrap(Bundle.main.url(forResource: "3d-residents", withExtension: "usdz"))
        let library = try await Entity(contentsOf: url)
        scene.loadTemplates(library)
        scene.animate = false
        var state = TerrariumState()
        state.crayfishVisible = true
        state.crayfishState = .routing
        scene.sync(state, aspect: 1.6)
        let crayfish = try XCTUnwrap(scene.residents["crayfish"])
        let source = try XCTUnwrap(library.findEntity(named: "resident_openclaw"))
        let body = try XCTUnwrap(crayfish.findEntity(named: "body"))
        let fullWidth = source.visualBounds(relativeTo: nil).extents.x
        XCTAssertEqual(body.visualBounds(relativeTo: scene.root).extents.x, fullWidth * 0.95, accuracy: 0.02)

        let crowded = AquariumResidents.bottomLayout(count: 8, aspect: 0.6)
        XCTAssertEqual(crowded.openClawSize, crowded.size, accuracy: 0.001)
        XCTAssertLessThan(crowded.openClawSize, 0.75)
    }

    private static let floorY = 1 - TerrariumLayout.sandHeightFraction

    private static func dashboard(_ rows: [(id: String, name: String, agent: String, state: String)]) throws -> TerrariumState {
        var dashboard = DashboardState()
        dashboard.siblingSessions = try rows.map { row in
            let json = #"{"id":"\#(row.id)","port":0,"projectName":"\#(row.name)","agentType":"\#(row.agent)","alive":true,"state":"\#(row.state)"}"#
            return try JSONDecoder().decode(SessionInfo.self, from: Data(json.utf8))
        }
        return dashboard.toTerrariumState()
    }

    /// The release-capture roster: one of each common kind, mixed states.
    static func releaseRoster(_ states: [String]) throws -> TerrariumState {
        try dashboard([
            ("openclaw", "OpenClaw", "openclaw", states[0]),
            ("design", "Design System", "claude-code", states[1]),
            ("sample", "Sample Workspace", "claude-code", states[2]),
            ("api", "API Client", "codex-cli", states[3]),
            ("docs", "Documentation", "opencode", states[4]),
        ])
    }

    private static func settle(_ renderer: TerrariumRenderer, _ state: TerrariumState, seconds: Float, size: CGSize) {
        // One draw first so the renderer knows the canvas aspect.
        _ = ImageRenderer(content: Canvas { context, size in renderer.draw(context: &context, size: size) }
            .frame(width: size.width, height: size.height)).cgImage
        for _ in 0..<Int(seconds * 30) { renderer.update(dt: 1.0 / 30, state: state) }
        // The crayfish settles its pose while drawing.
        _ = ImageRenderer(content: Canvas { context, size in renderer.draw(context: &context, size: size) }
            .frame(width: size.width, height: size.height)).cgImage
    }

    func testSettleKeepsBodiesApartAndPartsStackedOnesSideways() {
        var bodies: [ResidentSpacing.Body] = [
            .init(position: [0.4, 0.4], radius: 0.05, bottom: 0.03, movable: true),
            .init(position: [0.4, 0.4], radius: 0.04, bottom: 0.03, movable: true),
            .init(position: [0.42, 0.3], radius: 0.055, bottom: 0, movable: false),
        ]
        let fixed = bodies[2].position
        ResidentSpacing.settle(&bodies, aspect: 1.6, floorY: 0.65, iterations: 12)
        XCTAssertEqual(bodies[2].position, fixed, "A fixed body is never moved")
        for i in 0..<bodies.count {
            for j in (i + 1)..<bodies.count {
                let a = bodies[i], b = bodies[j]
                let distance = simd_length(SIMD2(b.position.x - a.position.x, (b.position.y - a.position.y) / 1.6))
                XCTAssertGreaterThanOrEqual(distance, (a.radius + b.radius) * 0.98, "bodies \(i) and \(j) still overlap")
            }
        }
        XCTAssertNotEqual(bodies[0].position.x, bodies[1].position.x, "Identical centres part sideways")
    }

    func testFloorCeilingKeepsTheLowestPointAboveTheFloorLine() {
        var bodies: [ResidentSpacing.Body] = [.init(position: [0.3, 0.9], radius: 0.05, bottom: 0.04, movable: true)]
        ResidentSpacing.settle(&bodies, aspect: 1.6, floorY: 0.65)
        XCTAssertLessThanOrEqual(bodies[0].position.y + 0.04 * 1.6, 0.65)
        XCTAssertGreaterThan(bodies[0].position.y + 0.04 * 1.6, 0.63, "Rests on the line, does not float above it")
    }

    func testRestingResidentsStandOnTheFloorInsteadOfInsideTheTimeline() throws {
        let state = try Self.releaseRoster(["idle", "idle", "awaiting_permission", "idle", "idle"])
        let renderer = TerrariumRenderer()
        let size = CGSize(width: 1280, height: 800)
        Self.settle(renderer, state, seconds: 4, size: size)
        let aspect = Float(size.width / size.height)
        var checked = 0
        for id in ["design", "sample", "api", "docs"] {
            guard let pose = renderer.residentPose(id), let bottom = renderer.spacingBottom(of: id) else { continue }
            XCTAssertLessThanOrEqual(pose.center.y + bottom * aspect, Self.floorY + 0.001, "\(id) sinks into the timeline")
            checked += 1
        }
        XCTAssertEqual(checked, 4)
        if let crayfish = renderer.residentPose("crayfish") {
            XCTAssertLessThanOrEqual(crayfish.center.y + TerrariumLayout.crayfishWidthFraction * CrayfishCreature.bottomFraction * aspect,
                                     Self.floorY + 0.001, "The crayfish's tail fan stays above the timeline")
        }
    }

    func testWorkingResidentsOfDifferentKindsNeverStack() throws {
        let state = try Self.dashboard([
            ("c1", "One", "claude-code", "processing"), ("c2", "Two", "claude-code", "processing"),
            ("c3", "Three", "claude-code", "processing"), ("x1", "Four", "codex-cli", "processing"),
            ("x2", "Five", "codex-cli", "processing"), ("o1", "Six", "opencode", "processing"),
        ])
        let renderer = TerrariumRenderer()
        let size = CGSize(width: 1280, height: 800)
        Self.settle(renderer, state, seconds: 1, size: size)
        let ids = ["c1", "c2", "c3", "x1", "x2", "o1"]
        var worst: Float = .greatestFiniteMagnitude
        // Sample a stretch of swimming, not one lucky frame.
        for _ in 0..<600 {
            renderer.update(dt: 1.0 / 30, state: state)
            for i in 0..<ids.count {
                for j in (i + 1)..<ids.count {
                    guard let a = renderer.residentPose(ids[i]), let b = renderer.residentPose(ids[j]) else { continue }
                    let distance = simd_length(SIMD2(b.center.x - a.center.x, (b.center.y - a.center.y) / 1.6))
                    worst = min(worst, distance / (a.radius + b.radius))
                }
            }
        }
        // The spacing eases in, so allow a little contact; never a stack.
        XCTAssertGreaterThan(worst, 0.8, "two residents stacked (closest pair at \(worst) of touching distance)")
    }

    /// Review evidence only: set AGENTDECK_AQUARIUM_REVIEW_OUTPUT to write frames.
    func testAquariumFramesForVisualReview() throws {
        guard let output = ProcessInfo.processInfo.environment["AGENTDECK_AQUARIUM_REVIEW_OUTPUT"] else {
            throw XCTSkip("Set AGENTDECK_AQUARIUM_REVIEW_OUTPUT to render aquarium frames")
        }
        let folder = URL(fileURLWithPath: output, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let samples = [("dawn", 6, 0), ("rain", 12, 63), ("snow", 19, 75), ("night", 23, 0)]
        let sampleState = try Self.releaseRoster(["processing", "processing", "awaiting_permission", "processing", "idle"])
        let sampleSize = CGSize(width: 1000, height: 560)
        let sampleRenderer = TerrariumRenderer()
        Self.settle(sampleRenderer, sampleState, seconds: 2, size: sampleSize)
        for (label, hour, code) in samples {
            let date = Date(timeIntervalSince1970: Double(hour * 3600))
            let ms = date.timeIntervalSince1970 * 1000
            let weather = AquariumReading(code: code, issuedAt: ms, validUntil: ms + 60000, source: "met-no")
            let sky = AquariumSky(date: date, reading: weather, zone: TimeZone(secondsFromGMT: 0)!)
            let image = ImageRenderer(content: Canvas { context, size in
                sampleRenderer.draw(context: &context, size: size, sky: sky, skyTick: 2)
            }.frame(width: sampleSize.width, height: sampleSize.height))
            let data = try XCTUnwrap(image.nsImage?.tiffRepresentation)
            try XCTUnwrap(NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]))
                .write(to: folder.appendingPathComponent("sky-\(label).png"))
        }
        let scenes: [(String, TerrariumState)] = [
            ("mixed", try Self.releaseRoster(["processing", "processing", "awaiting_permission", "processing", "idle"])),
            ("idle", try Self.releaseRoster(["idle", "idle", "idle", "idle", "idle"])),
            ("crowded", try Self.dashboard([
                ("c1", "AgentDeck", "claude-code", "processing"), ("c2", "Release", "claude-code", "processing"),
                ("c3", "Website", "claude-code", "awaiting_permission"), ("c4", "Notes", "claude-code", "idle"),
                ("x1", "API Client", "codex-cli", "processing"), ("x2", "Billing", "codex-cli", "idle"),
                ("o1", "Docs", "opencode", "awaiting_permission"), ("oc", "Gateway", "openclaw", "processing"),
            ])),
        ]
        for (name, state) in scenes {
            for size in [CGSize(width: 1280, height: 800), CGSize(width: 1000, height: 560)] {
                let renderer = TerrariumRenderer()
                renderer.animateHermes = false
                Self.settle(renderer, state, seconds: 3, size: size)
                for frame in 0..<3 {
                    for _ in 0..<20 { renderer.update(dt: 1.0 / 30, state: state) }
                    let image = ImageRenderer(content: Canvas { context, size in
                        renderer.draw(context: &context, size: size)
                        // Stand-in for the timeline panel that covers the sand on the Dashboard.
                        let top = size.height * CGFloat(Self.floorY)
                        context.fill(Path(CGRect(x: 0, y: top, width: size.width, height: size.height - top)),
                                     with: .color(TerrariumColors.sandBase.opacity(0.9)))
                    }.frame(width: size.width, height: size.height))
                    image.scale = 2
                    let data = try XCTUnwrap(image.nsImage?.tiffRepresentation)
                    try XCTUnwrap(NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:]))
                        .write(to: folder.appendingPathComponent("\(name)-\(Int(size.width))-\(frame).png"))
                }
            }
        }
    }
}
#endif
