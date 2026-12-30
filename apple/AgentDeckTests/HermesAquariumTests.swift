#if os(macOS)
import XCTest
import RealityKit
@testable import AgentDeck

final class HermesAquariumTests: XCTestCase {
    @MainActor
    func testPersonalSwimmersAreIndependentAndNeverSessionTargets() throws {
        func tab(_ id: String, _ provider: String, _ state: String) throws -> DeckAssistant {
            try XCTUnwrap(ExternalTaskObservation(id: id, provider: provider, revision: 1,
                state: state, canFocus: false).display)
        }
        let panorama = AquariumResidents.layout(count: 4, aspect: 3)
        XCTAssertEqual(Set(panorama.positions.map { $0.x }).count, 4)
        let g = try tab("000000000000a40a", "gemini", "working")
        let d = try tab("000000000000c9ca", "claude-duet", "watching")
        let hook = try tab("0000000000000033", "copilot-cli", "ended")
        let scene = AquariumResidents()
        let apps = [DeckAssistant(id: "muse", phase: "waiting"), DeckAssistant(id: "pickle", phase: "opening")]
        scene.assistants = [g, d, hook] + apps
        scene.sync(TerrariumState(), aspect: 1.6)
        XCTAssertEqual(Set(scene.descriptors.map(\.title)), ["Gemini","Claude Duet","Muse","Pickle"])
        XCTAssertEqual(scene.descriptors.filter { $0.activity == .working }.count, 2)
        XCTAssertEqual(scene.descriptors.first { $0.kind == "muse" }?.activity, .waiting)
        XCTAssertEqual(scene.residents.count, 4)
        for _ in 0..<36 { scene.step(1/30) }
        for item in scene.descriptors {
            let entity = try XCTUnwrap(scene.residents[item.id])
            let volume = try XCTUnwrap(entity.findEntity(named: "resident_" + item.kind))
            XCTAssertNil(AquariumResidents.sessionID(for: volume))
            XCTAssertGreaterThan(volume.visualBounds(relativeTo: volume).extents.z, 0.3)
            let start = volume.transform
            for _ in 0..<9 { scene.step(1/30) }
            XCTAssertNotEqual(start.translation, volume.position)
        }
        let original = try XCTUnwrap(scene.residents["assistant|" + g.id])
        let second = try tab("000000000000a40b", "gemini", "watching")
        scene.assistants = [d, second, g] + apps
        scene.sync(TerrariumState(), aspect: 0.7)
        XCTAssertEqual(scene.descriptors.filter { $0.title.contains(" · ") }.count, 2)
        XCTAssertTrue(original === scene.residents["assistant|" + g.id])
        scene.animate = false
        scene.assistants = [try tab(g.id, "gemini", "ended")]
        scene.sync(TerrariumState(), aspect: 0.7)
        XCTAssertEqual(scene.descriptors.first?.observation, "Turn ended")
        XCTAssertEqual(scene.descriptors.first?.title, "Gemini")
        XCTAssertEqual(original.findEntity(named: "activity")?.isEnabled, false)
        let resting = original.position
        scene.step(1)
        XCTAssertEqual(original.position, resting)
        scene.assistants = []
        scene.sync(TerrariumState(), aspect: 1)
        XCTAssertTrue(scene.residents.isEmpty)
        XCTAssertNil(original.parent)
    }

    @MainActor
    func testPersonalAgentsUseDistinctUnderwaterHomesRetireSmoothlyAndWorkIn2D() throws {
        func tab(_ id: String, _ provider: String, _ state: String) throws -> DeckAssistant {
            try XCTUnwrap(ExternalTaskObservation(id: id, provider: provider, revision: 1,
                state: state, canFocus: true).display)
        }
        let g = try tab("000000000000a40a", "gemini", "working")
        let d = try tab("000000000000c9ca", "claude-duet", "watching")
        let m = DeckAssistant(id: "muse", phase: "waiting")
        let p = DeckAssistant(id: "pickle", phase: "ready")
        let all = [g, d, m, p]

        // 3D: each personal agent starts at its underwater home, emerges smoothly to its
        // perimeter sanctuary at companion scale, exposes assistantID (never sessionID),
        // and glides back home before despawning on removal.
        let scene = AquariumResidents()
        scene.assistants = all
        scene.sync(TerrariumState(), aspect: 1.6)
        let gemEntity = try XCTUnwrap(scene.residents["assistant|" + g.id])
        let duetEntity = try XCTUnwrap(scene.residents["assistant|" + d.id])
        let museEntity = try XCTUnwrap(scene.residents["assistant|" + m.id])
        let pickleEntity = try XCTUnwrap(scene.residents["assistant|" + p.id])
        XCTAssertEqual(AquariumResidents.assistantID(for: gemEntity), g.id)
        XCTAssertNil(AquariumResidents.sessionID(for: gemEntity))
        XCTAssertGreaterThan(gemEntity.position.y, 4.5, "Gemini descends from upper sunlit water")
        XCTAssertLessThan(pickleEntity.position.y, 0.5, "Pickle emerges from lower-left kelp hollow")
        XCTAssertGreaterThan(duetEntity.position.x, 2.5, "Claude Duet emerges from right coral alcove")
        XCTAssertLessThan(museEntity.position.x, -2.5, "Muse emerges from left driftwood perch")
        for entity in [gemEntity, duetEntity, museEntity, pickleEntity] {
            XCTAssertLessThan(entity.scale.x, 0.70, "Personal companions stay below coding resident scale")
        }
        for _ in 0..<80 { scene.step(1.0 / 30) }
        XCTAssertLessThan(gemEntity.position.y, 4.0, "Gemini settles into sunlit upper-right berth")
        XCTAssertGreaterThan(pickleEntity.position.y, 0.9, "Pickle rises into lower-left kelp cove")
        XCTAssertGreaterThan(gemEntity.position.y - duetEntity.position.y, 0.8)
        XCTAssertGreaterThan(museEntity.position.y - pickleEntity.position.y, 0.8)

        // Removing a personal agent while animating glides it home before removal.
        scene.assistants = [d, m, p]
        scene.sync(TerrariumState(), aspect: 1.6)
        XCTAssertNotNil(scene.residents["assistant|" + g.id], "Retiring personal agent glides home before despawn")
        for _ in 0..<90 { scene.step(1.0 / 30) }
        XCTAssertNil(scene.residents["assistant|" + g.id], "Retired personal agent is removed after reaching home")

        // 2D Pixel Aquarium: renders personal agents at SSOT canvas berths with separate hit-testing.
        let renderer = TerrariumRenderer()
        renderer.animateHermes = false
        renderer.update(dt: 0, state: TerrariumState(), assistants: all)
        let gBerth = PersonalHabitat.canvasBerth(kind: "gemini", siblingIndex: 0, siblingCount: 1)
        XCTAssertEqual(renderer.personalAgentAtPoint(nx: gBerth.x, ny: gBerth.y), g.id)
        XCTAssertNil(renderer.creatureAtPoint(nx: gBerth.x, ny: gBerth.y))
    }


    func testAquariumFallbackPersistsUntilTheCurrentRendererDeliversItsFirstFrame() {
        var lifetime = AquariumRendererLifetime()
        let initial = lifetime.identity
        lifetime.receivedFirstFrame(for: initial)
        XCTAssertFalse(lifetime.hasFirstFrame, "An offscreen update must not hide the fallback")

        lifetime.appear()
        XCTAssertFalse(lifetime.hasFirstFrame, "Mounting alone does not make the scene ready")
        lifetime.receivedFirstFrame(for: initial)
        XCTAssertTrue(lifetime.hasFirstFrame)

        lifetime.invalidateRenderer()
        lifetime.receivedFirstFrame(for: initial)
        XCTAssertFalse(lifetime.hasFirstFrame, "A late update from the suspended renderer must be ignored")

        lifetime.receivedFirstFrame(for: lifetime.identity)
        XCTAssertTrue(lifetime.hasFirstFrame)
        lifetime.disappear()
        lifetime.appear()
        XCTAssertFalse(lifetime.hasFirstFrame, "Returning from a different view requires a new frame")
    }

    @MainActor
    func testAquariumUpdateWithDetachedRootsDoesNotHideFallback() {
        let scene = AquariumSceneState()
        scene.cameraRig.camera = PerspectiveCamera()
        let mount = UUID()
        scene.beginMount(mount)
        scene.updatePlayback(active: true, reduceMotion: false)
        XCTAssertTrue(scene.step(1 / 60, mountID: mount) {
            XCTFail("The camera and habitat must be attached to the same scene")
        })
    }

    @MainActor
    func testAquariumRemountCancelsOldSubscriptionAndRejectsLateFramesAndDisappearance() throws {
        let scene = AquariumSceneState()
        let camera = PerspectiveCamera()
        scene.cameraRig.camera = camera
        var cancellations = 0
        var previous: UUID?

        for index in 0..<20 {
            let mount = UUID()
            scene.beginMount(mount)
            scene.synchronize(TerrariumState(), size: CGSize(width: 800, height: 600),
                              viewingMode: true, reduceMotion: false, active: true)
            scene.installSubscription(mountID: mount) { cancellations += 1 }
            XCTAssertEqual(cancellations, index)
            if let previous {
                let transform = camera.transform
                XCTAssertFalse(scene.step(1, mountID: previous))
                XCTAssertEqual(camera.transform, transform, "A queued frame from the removed renderer cannot move the camera")
                scene.endMount(previous)
                XCTAssertTrue(scene.isMounted(mount), "The old child's onDisappear cannot tear down its replacement")
                XCTAssertEqual(cancellations, index)
            }
            XCTAssertTrue(scene.step(1 / 60, mountID: mount))
            previous = mount
        }

        let last = try XCTUnwrap(previous)
        scene.suspend()
        scene.endMount(last)
        scene.suspend()
        XCTAssertEqual(cancellations, 20, "Each renderer subscription is cancelled exactly once")
        XCTAssertFalse(scene.step(1, mountID: last))
        scene.installSubscription(mountID: last) { cancellations += 1 }
        XCTAssertEqual(cancellations, 21, "A late subscription is immediately cancelled instead of retained")
    }

    @MainActor
    func testAquariumRemountDetachesOldContentAfterStoppingFramesAndReleasesItsOwner() {
        let scene = AquariumSceneState()
        let first = UUID()
        let second = UUID()
        var operations: [String] = []
        var oldContent: NSObject? = NSObject()
        let retainedContent = { [weak oldContent] in oldContent }
        scene.beginMount(first)
        scene.synchronize(TerrariumState(), size: CGSize(width: 800, height: 600),
                          viewingMode: false, reduceMotion: false, active: true)
        scene.installSubscription(mountID: first) { operations.append("cancel first") }
        scene.installDetachment(mountID: first) { [owner = oldContent!] in
            withExtendedLifetime(owner) {
                XCTAssertFalse(scene.step(1, mountID: first))
                XCTAssertFalse(scene.residents.animate)
                operations.append("detach first")
            }
        }
        oldContent = nil
        XCTAssertNotNil(retainedContent(), "Content remains available for explicit removal while mounted")
        scene.beginMount(second)
        XCTAssertEqual(operations, ["cancel first", "detach first"])
        XCTAssertNil(retainedContent(), "An old RealityView content/renderer cannot be retained after detach")

        scene.installSubscription(mountID: second) { operations.append("cancel second") }
        scene.installDetachment(mountID: second) { operations.append("detach second") }
        scene.endMount(first)
        XCTAssertEqual(operations.count, 2, "Late disappearance must not remove the new renderer's entities")
        scene.endMount(second)
        scene.suspend()
        XCTAssertEqual(operations, ["cancel first", "detach first", "cancel second", "detach second"])
    }

    @MainActor
    func testAquariumSuspensionPreservesGraphCameraAndResidentsThenAppliesLatestRoster() async throws {
        let loader = AquariumAssetLoader()
        await loader.load()
        let loaded = try XCTUnwrap(loader.loaded)
        let scene = AquariumSceneState()
        try scene.prepare(loaded)
        let originalModels = scene.entities.dropFirst().map(ObjectIdentifier.init)
        var state = TerrariumState()
        state.hermesCreatures = [
            .init(id: "keep", projectName: "Hermes", activity: .working),
            .init(id: "departed", projectName: "Hermes", activity: .idle),
        ]
        var lifetime = AquariumRendererLifetime()
        lifetime.appear()
        let first = lifetime.identity
        scene.beginMount(first)
        var camera = try XCTUnwrap(scene.cameraRig.camera)
        scene.synchronize(state, size: CGSize(width: 800, height: 600),
                          viewingMode: true, reduceMotion: false, active: true)
        let resident = try XCTUnwrap(scene.residents.residents["keep"])
        for _ in 0..<60 { XCTAssertTrue(scene.step(1 / 60, mountID: first)) }
        let cameraTransform = camera.transform
        let residentTransform = resident.transform
        lifetime.disappear()
        scene.suspend()
        XCTAssertFalse(lifetime.isVisible)

        for _ in 0..<3 { try scene.prepare(loaded) }
        XCTAssertEqual(scene.entities.dropFirst().map(ObjectIdentifier.init), originalModels)
        XCTAssertTrue(scene.cameraRig.camera === camera)
        XCTAssertEqual(camera.transform, cameraTransform)
        XCTAssertEqual(resident.transform, residentTransform)
        XCTAssertEqual(scene.residents.templateCount, 7)
        XCTAssertEqual(scene.residents.shoal.positions.count, 14, "Reattachment must not append duplicate fish")

        state.hermesCreatures = [
            .init(id: "keep", projectName: "Hermes", activity: .waiting),
            .init(id: "arrived", projectName: "Hermes", activity: .idle),
        ]
        // Even if SwiftUI skips the covered view's intermediate body, this
        // identity change prevents reuse of the renderer whose make has run.
        lifetime.appear()
        let second = lifetime.identity
        XCTAssertNotEqual(second, first)
        XCTAssertTrue(lifetime.isVisible)
        scene.beginMount(second)
        let previousCamera = camera
        camera = try XCTUnwrap(scene.cameraRig.camera)
        XCTAssertFalse(camera === previousCamera, "Each renderer gets a fresh camera registration")
        XCTAssertEqual(camera.transform, previousCamera.transform)
        XCTAssertEqual(camera.camera, previousCamera.camera)
        XCTAssertTrue(scene.residents.camera === camera)
        scene.synchronize(state, size: CGSize(width: 1800, height: 600),
                          viewingMode: false, reduceMotion: false, active: true)
        XCTAssertTrue(scene.residents.residents["keep"] === resident)
        XCTAssertNil(scene.residents.residents["departed"])
        XCTAssertNotNil(scene.residents.residents["arrived"])
        XCTAssertEqual(scene.residents.descriptors.first(where: { $0.id == "keep" })?.activity, .waiting)
        XCTAssertTrue(scene.residents.labelsVisible)
        XCTAssertFalse(scene.cameraRig.viewing)
        XCTAssertEqual(camera.camera.fieldOfViewInDegrees, TerrariumRules.nativeCameraWideFov)
        XCTAssertEqual(camera.transform, cameraTransform, "The first resumed frame starts from the retained camera pose")
        XCTAssertTrue(scene.step(1 / 60, mountID: second))
        XCTAssertNotEqual(camera.transform, cameraTransform)
        let resumedTransform = camera.transform
        lifetime.invalidateRenderer()
        scene.suspend()
        XCTAssertTrue(lifetime.isVisible, "Settings may suspend rendering while the Dashboard's outer view remains visible")
        XCTAssertNotEqual(lifetime.identity, second, "Settings dismissal must not reuse the prior RealityView host identity")
        try scene.prepare(loaded)
        scene.beginMount(lifetime.identity)
        let settingsCamera = camera
        camera = try XCTUnwrap(scene.cameraRig.camera)
        XCTAssertFalse(camera === settingsCamera)
        XCTAssertEqual(camera.camera, settingsCamera.camera)
        scene.synchronize(state, size: CGSize(width: 1800, height: 600),
                          viewingMode: false, reduceMotion: false, active: true)
        XCTAssertEqual(scene.entities.dropFirst().map(ObjectIdentifier.init), originalModels)
        XCTAssertEqual(camera.transform, resumedTransform)
        XCTAssertTrue(scene.residents.residents["keep"] === resident)
        scene.suspend()
    }

    @MainActor
    func testAquariumInactiveFramesStopButReduceMotionKeepsActiveFrameUpdates() {
        let scene = AquariumSceneState()
        scene.cameraRig.camera = PerspectiveCamera()
        let mount = UUID()
        scene.beginMount(mount)
        scene.synchronize(TerrariumState(), size: CGSize(width: 800, height: 600),
                          viewingMode: true, reduceMotion: true, active: true)
        XCTAssertFalse(scene.residents.animate)
        let initial = scene.cameraRig.camera?.transform
        XCTAssertTrue(scene.step(1 / 60, mountID: mount), "Reduce Motion must retain the existing expiry-check path")
        XCTAssertNotEqual(scene.cameraRig.camera?.transform, initial, "Reduce Motion applies the requested camera view without animation")
        let transform = scene.cameraRig.camera?.transform
        scene.updatePlayback(active: false, reduceMotion: true)
        XCTAssertFalse(scene.step(60, mountID: mount))
        XCTAssertEqual(scene.cameraRig.camera?.transform, transform)
        scene.updatePlayback(active: true, reduceMotion: false)
        XCTAssertTrue(scene.residents.animate)
        XCTAssertTrue(scene.step(1 / 60, mountID: mount))
        scene.suspend()
    }

    @MainActor
    func testCameraSurvivesInvalidFrameIntervalsAndContinuesViewingMotion() throws {
        let rig = AquariumCameraRig()
        let camera = PerspectiveCamera()
        rig.camera = camera
        rig.step(1 / 60)
        let initial = camera.transform
        for interval in [Double.nan, .infinity, -.infinity, -3600] {
            XCTAssertFalse(rig.step(interval))
            XCTAssertEqual(camera.transform, initial, "An invalid interval must leave the last valid camera intact")
        }
        rig.viewing = true
        for _ in 0..<120 { rig.step(1 / 60) }
        XCTAssertNotEqual(camera.position, initial.translation, "Valid frames must still move the camera after rejected intervals")
        for value in [camera.position.x, camera.position.y, camera.position.z,
                      camera.orientation.vector.x, camera.orientation.vector.y,
                      camera.orientation.vector.z, camera.orientation.vector.w] {
            XCTAssertTrue(value.isFinite)
        }
        // A long but finite occlusion uses the existing bounded integration.
        rig.step(3600)
        XCTAssertTrue(camera.position.x.isFinite && camera.position.y.isFinite && camera.position.z.isFinite)
    }

    @MainActor
    func testIdleRestsOnFixedShellAndReturnsAfterWork() async throws {
        let library = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz")))
        let scene = AquariumResidents()
        scene.loadHermesTemplate(library)
        var state = TerrariumState()
        state.hermesCreatures = [.init(id: "rest", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        let resident = try XCTUnwrap(scene.residents["rest"])
        let shell = try XCTUnwrap(scene.root.findEntity(named: "hermes-shell"))
        XCTAssertNotNil(shell.findEntity(named: "shell-seat") as? ModelEntity)
        XCTAssertNotNil(shell.findEntity(named: "shell-lid") as? ModelEntity)
        let home = resident.position, support = shell.transformMatrix(relativeTo: nil)
        let body = try XCTUnwrap(resident.findEntity(named: "body"))
        XCTAssertFalse(body.isEnabled, "A newly loaded idle mermaid rests inside the closed shell")
        for _ in 0..<1200 { scene.step(1/60) }
        XCTAssertEqual(resident.position, home, "Idle must not drift away from the shell")
        state.hermesCreatures = [.init(id: "rest", projectName: "Hermes", activity: .working)]
        scene.sync(state, aspect: 1.6)
        for _ in 0..<1200 { scene.step(1/60) }
        XCTAssertGreaterThan(resident.position.y, home.y + 0.25)
        XCTAssertTrue(body.isEnabled)
        XCTAssertGreaterThanOrEqual(body.visualBounds(relativeTo: scene.root).min.y,
                                    shell.position(relativeTo: scene.root).y,
                                    "The emerging tail must clear the substrate")
        XCTAssertEqual(shell.transformMatrix(relativeTo: nil), support)
        state.hermesCreatures = [.init(id: "rest", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        XCTAssertFalse(try XCTUnwrap(resident.findEntity(named: "activity")).isEnabled)
        for _ in 0..<1200 { scene.step(1/60) }
        XCTAssertEqual(resident.position, home)
        XCTAssertEqual(shell.transformMatrix(relativeTo: nil), support)
        XCTAssertNil(AquariumResidents.sessionID(for: try XCTUnwrap(shell.findEntity(named: "shell-seat"))),
                       "A shared entrance must not impersonate one of its occupants")
        state.hermesCreatures = []
        scene.sync(state, aspect: 1.6)
        XCTAssertNil(scene.root.findEntity(named: "hermes-shell"))
    }

    func testDisconnectedDashboardCannotAnimateCachedWorkingResidents() {
        var dashboard = DashboardState()
        dashboard.state = .processing
        dashboard.agentType = "hermes"; dashboard.sessionId = "h"
        dashboard.siblingSessions = [SessionInfo(id: "h", port: 0, projectName: "Hermes", agentType: "hermes", state: "processing")]
        let working = dashboard.toTerrariumState(activityAvailable: true)
        XCTAssertEqual(working.hermesCreatures.first?.activity, .working)
        let offline = dashboard.toTerrariumState(previous: working, activityAvailable: false)
        XCTAssertTrue(AquariumResident.project(offline).isEmpty)
        XCTAssertEqual(dashboard.siblingSessions.first?.state, "processing", "History is preserved, not relabeled as completion")
        dashboard.state = .idle
        dashboard.siblingSessions[0].state = "idle"
        XCTAssertEqual(dashboard.toTerrariumState(previous: offline, activityAvailable: true).hermesCreatures.first?.activity, .idle)
    }

    func testProjectionDeduplicatesPrimaryAndRejectsProviderGuessing() {
        var dashboard = DashboardState()
        dashboard.agentType = "hermes"; dashboard.sessionId = "h"; dashboard.state = .processing
        dashboard.siblingSessions = [
            SessionInfo(id: "h", port: 1, projectName: "Work", agentType: "hermes", state: "processing"),
            SessionInfo(id: "h2", port: 2, projectName: "Work", agentType: "hermes", state: "awaiting_option"),
            SessionInfo(id: "dead", port: 3, projectName: "Work", agentType: "hermes", alive: false),
            SessionInfo(id: "c", port: 4, projectName: "Hermes", agentType: "claude-code", state: "idle")]
        let state = dashboard.toTerrariumState()
        XCTAssertEqual(state.hermesCreatures.map(\.id), ["h", "h2"])
        XCTAssertEqual(state.hermesCreatures.map(\.activity), [.working, .waiting])
        XCTAssertEqual(state.creatures.map(\.id), ["c"])
        XCTAssertEqual(AquariumResident.project(state).filter { $0.kind == "hermes" }.count, 2)
    }

    func testCanvasFallbackKeepsHermesSelectableAndReducedMotionStable() {
        let renderer = TerrariumRenderer()
        renderer.animateHermes = false
        var state = TerrariumState()
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .working)]
        renderer.update(dt: 0.05, state: state)
        let pose=renderer.residentPose("h")!
        XCTAssertEqual(renderer.creatureAtPoint(nx:pose.center.x,ny:pose.center.y),"h")
        XCTAssertTrue(SessionBrand.hasBrandMark(for: "hermes"))
        state.hermesCreatures = []
        renderer.update(dt: 0.05, state: state)
        XCTAssertNil(renderer.creatureAtPoint(nx: 0.5, ny: TerrariumRules.hermesHomeCanvasRestY))
    }

    func testShellOpensBeforeDepartureAndClosesOnlyAfterMermaidReturns() {
        let home: SIMD3<Float> = [0, 2, 0]
        var swim = HermesSwim(id: "shell", position: home)
        for _ in 0..<50 { swim.step(1/60, home: home, size: 0.8, activity: .working, neighbours: [], aspect: 1.6) }
        XCTAssertLessThan(swim.shellOpen, 0.98)
        XCTAssertEqual(swim.emergence, 0)
        XCTAssertEqual(swim.position, home, "She must not swim through the unopened lid")
        var frozen = swim
        frozen.step(0, home: home, size: 0.8, activity: .working, neighbours: [], aspect: 1.6)
        XCTAssertEqual(frozen.shellOpen, 1)
        XCTAssertEqual(frozen.emergence, 1)
        for _ in 0..<600 { swim.step(1/60, home: home, size: 0.8, activity: .working, neighbours: [], aspect: 1.6) }
        XCTAssertEqual(swim.shellOpen, 1)
        XCTAssertEqual(swim.emergence, 1)
        XCTAssertGreaterThan(swim.position.y, home.y + 0.2)
        for _ in 0..<1800 {
            swim.step(1/60, home: home, size: 0.8, activity: .idle, neighbours: [], aspect: 1.6)
            if simd_distance(swim.position, home) > 0.05 { XCTAssertEqual(swim.shellOpen, 1) }
            if swim.emergence > 0 { XCTAssertEqual(swim.shellOpen, 1) }
        }
        XCTAssertEqual(swim.position, home)
        XCTAssertEqual(swim.emergence, 0)
        XCTAssertEqual(swim.shellOpen, 0)
        swim.step(0, home: home, size: 0.8, activity: .working, neighbours: [], aspect: 1.6)
        XCTAssertEqual(swim.shellOpen, 1, "Reduced Motion shows a readable static active pose")
        XCTAssertEqual(swim.emergence, 1)
    }

    @MainActor
    func testAuthoredShellImportsItsHingeAndOnlyTheLidMoves() async throws {
        let source = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-shell", withExtension: "usdz")))
        let shell = HermesMermaid.makeShell(template: source)
        let lid = try XCTUnwrap(shell.findEntity(named: "shell-lid"))
        let seat = try XCTUnwrap(shell.findEntity(named: "shell-seat"))
        XCTAssertGreaterThan(shell.visualBounds(relativeTo: shell).extents.x, 1.5)
        let bedding = try XCTUnwrap(shell.findEntity(named: "shell_bedding"))
        let contact = bedding.visualBounds(relativeTo: nil)
        XCTAssertLessThan(contact.extents.y, contact.extents.x * 0.2)
        XCTAssertLessThan(TerrariumRules.hermesHomeSharedFloor + contact.min.y * TerrariumRules.hermesHomeSharedSize, 0)
        let seatRest = seat.transform
        var swim = HermesSwim(id: "hinge", position: .zero)
        swim.step(0, home: .zero, size: 1, activity: .working, neighbours: [], aspect: 1.6)
        HermesMermaid.poseHome(shell, body: nil, swim: swim)
        XCTAssertEqual(seat.transform, seatRest)
        XCTAssertNotEqual(lid.orientation, simd_quatf())
    }

    @MainActor
    func testMultipleResidentsShareOneFixedHouseAndDepartToSeparateBerths() async throws {
        let scene=AquariumResidents()
        scene.loadHermesTemplate(try await Entity(contentsOf:XCTUnwrap(Bundle.main.url(forResource:"hermes-mermaid",withExtension:"usdz"))))
        scene.loadHermesShell(try await Entity(contentsOf:XCTUnwrap(Bundle.main.url(forResource:"hermes-shell",withExtension:"usdz"))))
        var state=TerrariumState()
        state.hermesCreatures=(0..<3).map { .init(id:"home-"+String($0),projectName:"Hermes",activity:.working) }
        scene.sync(state,aspect:1.6)
        XCTAssertEqual(scene.root.children.filter { $0.name=="shared-shell-home" }.count,1)
        let house=try XCTUnwrap(scene.root.findEntity(named:"shared-shell-home"))
        let fixed=house.transform
        for frame in 0..<1800 {
            scene.step(1/60)
            guard frame % 4 == 0 else { continue }
            let bodies=scene.residents.values.compactMap { $0.findEntity(named:"body") }.filter(\.isEnabled)
            for i in bodies.indices {
                let a=bodies[i].visualBounds(relativeTo:scene.root)
                for b in bodies.dropFirst(i+1).map({ $0.visualBounds(relativeTo:scene.root) }) {
                    XCTAssertTrue(a.max.x<=b.min.x || b.max.x<=a.min.x || a.max.y<=b.min.y || b.max.y<=a.min.y || a.max.z<=b.min.z || b.max.z<=a.min.z,"frame=\(frame) pair=\(i) a=\(a) b=\(b)")
                }
            }
        }
        let outside=scene.residents.values.filter { $0.findEntity(named:"body")?.isEnabled==true }
        XCTAssertEqual(outside.count,3)
        XCTAssertGreaterThan((outside.map { $0.position.x }.max() ?? 0)-(outside.map { $0.position.x }.min() ?? 0),0.8)
        XCTAssertEqual(house.transform,fixed)
        state.hermesCreatures=[];scene.sync(state,aspect:1.6)
        XCTAssertEqual(scene.residents.count,3,"Removed sessions finish returning before their geometry is released")
        for _ in 0..<3600 { scene.step(1/60) }
        XCTAssertTrue(scene.residents.isEmpty)
    }

    @MainActor
    func testTuckedResidentsHideLabelsAndRestoreThemOnNextDeparture() async throws {
        let scene = AquariumResidents()
        scene.loadHermesTemplate(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz"))))
        var state = TerrariumState()
        state.hermesCreatures = [.init(id: "quiet", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        let resident = try XCTUnwrap(scene.residents["quiet"])
        XCTAssertFalse(resident.findEntity(named: "body")?.isEnabled == true)
        XCTAssertFalse(resident.findEntity(named: "label")?.isEnabled == true)
        state.hermesCreatures = [.init(id: "quiet", projectName: "Hermes", activity: .working)]
        scene.sync(state, aspect: 1.6)
        for _ in 0..<900 { scene.step(1/60) }
        XCTAssertTrue(resident.findEntity(named: "label")?.isEnabled == true)
        state.hermesCreatures = [.init(id: "quiet", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        for _ in 0..<3000 { scene.step(1/60) }
        XCTAssertFalse(resident.findEntity(named: "body")?.isEnabled == true)
        XCTAssertFalse(resident.findEntity(named: "label")?.isEnabled == true)
        scene.labelsVisible = false; scene.labelsVisible = true
        XCTAssertFalse(resident.findEntity(named: "label")?.isEnabled == true)
        scene.animate = false
        state.hermesCreatures = [.init(id: "quiet", projectName: "Hermes", activity: .working)]
        scene.sync(state, aspect: 1.6)
        XCTAssertTrue(resident.findEntity(named: "label")?.isEnabled == true)
    }

    @MainActor
    func testActivityBarsStayBesideActualBodyAndShellBerthsClearTheCentralCloud() async throws {
        let scene = AquariumResidents()
        scene.loadTemplates(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "3d-residents", withExtension: "usdz"))))
        scene.loadHermesTemplate(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz"))))
        var state = TerrariumState()
        state.hermesCreatures = [.init(id:"left",projectName:"Hermes",activity:.working),.init(id:"right",projectName:"Hermes",activity:.working)]
        state.cloudCreatures = [.init(id:"cloud",projectName:"Codex",modelName:nil,state:.pulsing,homeX:0.5,homeY:0.5,scale:1)]
        state.crayfishVisible = true; state.crayfishState = .routing
        for aspect:Float in [0.6,1.6] {
            scene.sync(state,aspect:aspect)
            for frame in 0..<2400 {
                scene.step(1/60)
                guard frame > 600 && frame % 60 == 0 else { continue }
                let cloud = try XCTUnwrap(scene.residents["cloud"]?.findEntity(named:"body")).visualBounds(relativeTo:scene.root)
                for id in ["left","right"] {
                    let resident = try XCTUnwrap(scene.residents[id])
                    let body = try XCTUnwrap(resident.findEntity(named:"body"))
                    let bounds = body.visualBounds(relativeTo:scene.root)
                    XCTAssertTrue(bounds.max.x < cloud.min.x || bounds.min.x > cloud.max.x || bounds.max.y < cloud.min.y || bounds.min.y > cloud.max.y || bounds.max.z < cloud.min.z || bounds.min.z > cloud.max.z, "\(id) must clear the cloud in portrait and landscape")
                    let bar = try XCTUnwrap(resident.findEntity(named:"activity")?.children.first)
                    let localBody = body.visualBounds(relativeTo:resident)
                    XCTAssertLessThan(bar.position(relativeTo:resident).x-localBody.max.x,0.25)
                }
            }
        }
    }

    @MainActor
    func testShellDoorwayKeepsGroundedNeighboursInSeparateSideLanes() {
        for aspect:Float in [0.6,1.6,2.4] {
            let one = AquariumResidents.shellNeighbour(index:0,count:1,aspect:aspect)
            let left = AquariumResidents.shellNeighbour(index:0,count:2,aspect:aspect)
            let right = AquariumResidents.shellNeighbour(index:1,count:2,aspect:aspect)
            XCTAssertGreaterThan(one.x,1.7)
            XCTAssertLessThan(left.x,-1.7)
            XCTAssertEqual(right.x,-left.x)
            // Room for the clam, the complete support stone and a working step.
            let shellReach:Float = 1.27 * TerrariumRules.hermesHomeSharedSize
            let stoneReach:Float = 1.18 * TerrariumRules.hermesHomeNeighbourSize * TerrariumRules.hermesHomeNeighbourRockWidth
            XCTAssertGreaterThan(abs(one.x),shellReach+stoneReach)
        }
    }

    func testSharedEntranceKeepsOneLeaseAcrossSimultaneousDirectionChanges() {
        var traffic=SharedShellTraffic()
        traffic.update([.init(id:"b",wantsOut:true,emergence:0,distance:0),.init(id:"a",wantsOut:true,emergence:0,distance:0)])
        XCTAssertEqual(traffic.owner,"a");XCTAssertFalse(traffic.active("b",wantsOut:true,emergence:0))
        traffic.update([.init(id:"a",wantsOut:true,emergence:1,distance:2),.init(id:"b",wantsOut:true,emergence:0,distance:0)])
        XCTAssertEqual(traffic.owner,"b")
        traffic.update([.init(id:"a",wantsOut:false,emergence:1,distance:2),.init(id:"b",wantsOut:true,emergence:0.5,distance:0.1)])
        XCTAssertEqual(traffic.owner,"b");XCTAssertTrue(traffic.active("a",wantsOut:false,emergence:1))
        traffic.update([]);XCTAssertNil(traffic.owner)
    }

    @MainActor
    func testReturningBodiesStayAboveSealedBowlAndGatewayUsesAvailabilityNotWork() async throws {
        let scene = AquariumResidents()
        scene.loadTemplates(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource:"3d-residents",withExtension:"usdz"))))
        scene.loadHermesTemplate(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource:"hermes-mermaid",withExtension:"usdz"))))
        scene.loadHermesShell(try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource:"hermes-shell",withExtension:"usdz"))))
        var state = TerrariumState()
        state.crayfishVisible = true; state.crayfishState = .sitting
        state.hermesCreatures = [.init(id:"returner",projectName:"Hermes",activity:.working)]
        scene.sync(state,aspect:0.6)
        for _ in 0..<2400 { scene.step(1/60) }
        let claw = try XCTUnwrap(scene.residents["crayfish"])
        XCTAssertTrue(claw.findEntity(named:"body")?.isEnabled == true,"An available idle gateway remains on its rock")
        XCTAssertGreaterThan(abs(claw.position.x),1)
        XCTAssertNotNil(scene.root.findEntity(named:"substrate|crayfish"))
        state.hermesCreatures = [.init(id:"returner",projectName:"Hermes",activity:.idle)]
        state.crayfishVisible = false
        scene.sync(state,aspect:0.6)
        XCTAssertNotNil(scene.residents["crayfish"],"Connection loss retains geometry through its return")
        var sawCompact = false
        for _ in 0..<3600 {
            scene.step(1/60)
            for entity in scene.residents.values {
                guard let body=entity.findEntity(named:"body"),body.isEnabled else { continue }
                if body.scale.x<0.9 { sawCompact=true }
                let bounds=body.visualBounds(relativeTo:scene.root)
                XCTAssertGreaterThan(bounds.min.y,0,"No visible tail or foot may tunnel under the sealed shell or sand")
            }
        }
        XCTAssertTrue(sawCompact)
        XCTAssertNil(scene.residents["crayfish"])
        XCTAssertFalse(scene.residents["returner"]?.findEntity(named:"body")?.isEnabled == true)
    }

    @MainActor
    func testReducedMotionDropsDepartedShellResidentsWithoutAQueue() async throws {
        let scene=AquariumResidents()
        scene.loadTemplates(try await Entity(contentsOf:XCTUnwrap(Bundle.main.url(forResource:"3d-residents",withExtension:"usdz"))))
        scene.loadHermesTemplate(try await Entity(contentsOf:XCTUnwrap(Bundle.main.url(forResource:"hermes-mermaid",withExtension:"usdz"))))
        scene.animate=false
        var state=TerrariumState()
        state.crayfishVisible=true;state.crayfishState = .sitting
        state.hermesCreatures=[.init(id:"static",projectName:"Hermes",activity:.working)]
        scene.sync(state,aspect:1.6)
        XCTAssertEqual(scene.residents.count,2)
        scene.sync(TerrariumState(),aspect:1.6)
        XCTAssertTrue(scene.residents.isEmpty,"Reduced Motion has no return frames to retain")
    }

    func testSharedLidMustClearBeforeDockingAndPartialReturnCanReverse() {
        let home=SIMD3<Float>(0,1,1.6)
        var swim=HermesSwim(id:"door",position:home)
        for _ in 0..<900 { swim.step(1/60,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1]) }
        for _ in 0..<1800 { swim.step(1/60,home:home,size:0.8,activity:.idle,neighbours:[],aspect:1.6,berth:[2,1.5,1],aperture:0) }
        XCTAssertEqual(swim.emergence,1)
        XCTAssertLessThan(simd_distance(swim.position,HermesSwim.mouth(home:home,size:0.8)),0.02)
        for _ in 0..<60 { swim.step(1/60,home:home,size:0.8,activity:.idle,neighbours:[],aspect:1.6,berth:[2,1.5,1],aperture:1) }
        XCTAssertGreaterThan(swim.emergence,0);XCTAssertLessThan(swim.emergence,1)
        let before=swim.position
        swim.step(1/60,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1],aperture:1)
        XCTAssertLessThan(simd_distance(before,swim.position),0.03,"Mid-dock interruption reverses without teleporting")
        for _ in 0..<900 { swim.step(1/60,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1],aperture:1) }
        XCTAssertEqual(swim.emergence,1);XCTAssertGreaterThan(swim.position.x,1)
    }

    func testShortTurnsAndResumedWorkReverseTheirCurrentLaneWithoutCornerCuts() {
        let home=SIMD3<Float>(0,1,1.6)
        for cut in stride(from:2,through:18,by:2) {
            var swim=HermesSwim(id:"reverse",position:home)
            for frame in 0..<4800 {
                let t=Float(frame)/60
                let active=t<Float(cut) || (t>=Float(cut)+1.5 && t<Float(cut)+3.5)
                let before=swim.position
                swim.step(1/60,home:home,size:0.8,activity:active ? .working:.idle,neighbours:[],aspect:1.6,berth:[2,1.5,1.3])
                XCTAssertLessThan(simd_distance(before,swim.position),0.04)
                if swim.emergence == 1 && swim.position.x>0.2 && swim.position.x<1.7 {
                    XCTAssertEqual(swim.position.z,HermesSwim.mouth(home:home,size:0.8).z,accuracy:0.15,"Direction changes must use the front lane rather than cross a valve")
                }
            }
            XCTAssertEqual(swim.emergence,0)
        }
    }

    func testReducedMotionDuringDepartureResumesAtItsResolvedBerth() {
        let home=SIMD3<Float>(0,1,1.6)
        var swim=HermesSwim(id:"reduce",position:home)
        for _ in 0..<180 { swim.step(1/60,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1.3]) }
        swim.step(0,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1.3])
        for _ in 0..<600 {
            swim.step(1/60,home:home,size:0.8,activity:.working,neighbours:[],aspect:1.6,berth:[2,1.5,1.3])
            XCTAssertGreaterThan(swim.position.x,1.7,"Resuming animation must not replay a completed departure")
        }
    }

    func testSwimIsBoundedSmoothAndDoesNotJumpOnStateChangesOrSleep() {
        let home: SIMD3<Float> = [0, 3, TerrariumRules.hermesHomeSharedZ + 0.8 * 0.35]
        var swim = HermesSwim(id: "h", position: home)
        var last = home
        var seen: [SIMD3<Float>] = []
        for i in 0..<7200 {
            let activity: HermesSwim.Activity = i < 1800 ? .idle : i < 3600 ? .working : i < 5400 ? .waiting : .idle
            swim.step(i == 3600 ? 600 : 1/60, home: home, size: 0.8,
                      activity: activity, neighbours: [[0.8,3,0]], aspect: 0.6)
            XCTAssertLessThan(simd_distance(last, swim.position), 0.033)
            XCTAssertLessThan(abs(swim.position.x), 1.8)
            XCTAssertTrue(swim.position.y.isFinite)
            XCTAssertGreaterThan(swim.position.y, 1.5)
            last = swim.position
            if i % 300 == 0 { seen.append(last) }
        }
        XCTAssertGreaterThan((seen.map(\.z).max() ?? 0) - (seen.map(\.z).min() ?? 0), 0.15)
        XCTAssertGreaterThan((seen.map(\.y).max() ?? 0) - (seen.map(\.y).min() ?? 0), 0.1)
        let frozen = swim.position
        swim.step(0, home: home, size: 1, activity: .working, neighbours: [], aspect: 1)
        XCTAssertEqual(swim.position, frozen)
    }

    func testWorkDrivesArticulationAndCompletionOnlyTriggersOnObservedTransition() {
        var swim = HermesSwim(id: "h", position: [0,3,0])
        for _ in 0..<120 { swim.step(1/60, home: [0,3,0], size: 1, activity: .idle, neighbours: [], aspect: 1.6) }
        XCTAssertEqual(swim.celebration, 0)
        for _ in 0..<120 { swim.step(1/60, home: [0,3,0], size: 1, activity: .working, neighbours: [], aspect: 1.6) }
        XCTAssertGreaterThan(swim.effort, 0.98)
        swim.step(1/60, home: [0,3,0], size: 1, activity: .idle, neighbours: [], aspect: 1.6)
        XCTAssertGreaterThan(swim.celebration, 0.9)
        for _ in 0..<240 { swim.step(1/60, home: [0,3,0], size: 1, activity: .idle, neighbours: [], aspect: 1.6) }
        XCTAssertEqual(swim.celebration, 0)
    }

    func testNeighbourGreetingIsCosmeticAndSettlesWhenWorking() {
        var swim = HermesSwim(id: "greeting", position: [0,3,0])
        var sawGreeting = false
        for _ in 0..<3600 {
            swim.step(1/60, home: [0,3,0], size: 0.8, activity: .idle, neighbours: [[0.9,3,0]], aspect: 1.6)
            sawGreeting = sawGreeting || swim.greeting > 0.5
        }
        XCTAssertTrue(sawGreeting)
        for _ in 0..<600 {
            swim.step(1/60, home: [0,3,0], size: 0.8, activity: .working, neighbours: [[0.9,3,0]], aspect: 1.6)
        }
        XCTAssertLessThan(swim.greeting, 0.01)
    }

    func testFrameRateIndependentTravelAndStableIndividualPhase() {
        func run(_ dt: Float) -> HermesSwim {
            var swim = HermesSwim(id: "h", position: [0,3,0])
            for _ in 0..<Int(12/dt) { swim.step(dt, home: [0,3,0], size: 0.8, activity: .working, neighbours: [], aspect: 1.6) }
            return swim
        }
        XCTAssertLessThan(simd_distance(run(1/30).position, run(1/120).position), 0.025)
        XCTAssertNotEqual(HermesSwim(id: "a", position: .zero).phase, HermesSwim(id: "b", position: .zero).phase)
    }


    func testExpressivePoseHasDelayedTailIndependentLimbsAndBoundedGaze() throws {
        var swim = HermesSwim(id: "portrait", position: [0,3,0])
        var blinkCount = 0
        var lastOpen: Float = 1
        for i in 0..<1800 {
            let activity: HermesSwim.Activity = i < 600 ? .working : i < 1200 ? .waiting : .error
            swim.step(1/60, home: [0,3,0], size: 0.8, activity: activity,
                      neighbours: [[0.9,3.2,0]], aspect: 1.6)
            let pose = swim.pose
            if lastOpen > 0.12 && pose.eyeLeft <= 0.12 { blinkCount += 1 }
            lastOpen = pose.eyeLeft
            XCTAssertTrue(pose.pupil.x.isFinite)
            XCTAssertLessThanOrEqual(abs(pose.pupil.x), 0.0061)
            XCTAssertGreaterThanOrEqual(pose.eyeLeft, 0)
            XCTAssertLessThanOrEqual(pose.eyeRight, 1)
            // Every pose must remain serializable: the review uses this exact contract.
            if i % 300 == 0 { XCTAssertNoThrow(try JSONEncoder().encode(pose)) }
        }
        XCTAssertGreaterThan(blinkCount, 3)
        XCTAssertGreaterThan(swim.pose.browRight, 0.1)
        XCTAssertLessThan(swim.pose.mouthCurve, 0)
        for _ in 0..<120 { swim.step(1/60, home: [0,3,0], size: 0.8, activity: .working, neighbours: [], aspect: 1.6) }
        let pose = swim.pose
        XCTAssertNotEqual(pose.tailBase.x, pose.tailMid.x)
        XCTAssertNotEqual(pose.tailMid.x, pose.tailTip.x)
        XCTAssertNotEqual(pose.wristLeft.x, pose.wristRight.x)
        // Waiting is shown with the laptop she holds: she turns it round to the
        // viewer and its amber screen comes on. (A raised arm went up behind
        // the laptop and her hair and never read on screen.)
        for _ in 0..<180 { swim.step(1/60, home: [0,3,0], size: 0.8, activity: .waiting, neighbours: [], aspect: 1.6) }
        XCTAssertGreaterThan(swim.pose.laptopTurn, 0.9)
        XCTAssertGreaterThan(swim.pose.laptopAlert, 0.5)
        // Error: the lid sags shut; idle: screen toward her, no alert.
        for _ in 0..<180 { swim.step(1/60, home: [0,3,0], size: 0.8, activity: .error, neighbours: [], aspect: 1.6) }
        XCTAssertLessThan(swim.pose.laptopLid, -0.6)
        XCTAssertEqual(swim.pose.laptopAlert, 0)
        for _ in 0..<300 { swim.step(1/60, home: [0,3,0], size: 0.8, activity: .idle, neighbours: [], aspect: 1.6) }
        XCTAssertLessThan(swim.pose.laptopTurn, 0.05)
    }

    @MainActor
    func testSkinAndFaceControlsAreIndependentAndPoseApplicationDoesNotAccumulate() async throws {
        let root = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz")))
        let copy = root.clone(recursive: true)
        let rig = HermesMermaid.Rig(root), other = HermesMermaid.Rig(copy)
        XCTAssertTrue(rig.isComplete)
        let originalOther = try XCTUnwrap(other.skins.first).entity.jointTransforms
        var swim = HermesSwim(id: "rig", position: [0,3,0])
        for _ in 0..<120 { swim.step(1/60, home: [0,3,0], size: 1, activity: .waiting, neighbours: [], aspect: 1.6) }
        var pose = swim.pose
        pose.eyeLeft = 0; pose.eyeRight = 1
        pose.pupil = [0.004, -0.001]
        rig.apply(pose)
        let first = try XCTUnwrap(rig.skins.first).entity.jointTransforms
        for _ in 0..<20 { rig.apply(pose) }
        XCTAssertEqual(try XCTUnwrap(rig.skins.first).entity.jointTransforms, first)
        XCTAssertEqual(try XCTUnwrap(other.skins.first).entity.jointTransforms, originalOther)
        XCTAssertFalse(try XCTUnwrap(root.findEntity(named: "hermes_eye_left")).isEnabled)
        XCTAssertTrue(try XCTUnwrap(root.findEntity(named: "hermes_lid_left")).isEnabled)
        XCTAssertTrue(try XCTUnwrap(root.findEntity(named: "closed_lid_left")).isEnabled)
        XCTAssertTrue(try XCTUnwrap(root.findEntity(named: "hermes_eye_right")).isEnabled)
        XCTAssertFalse(try XCTUnwrap(root.findEntity(named: "hermes_lid_right")).isEnabled)
        XCTAssertEqual(try XCTUnwrap(root.findEntity(named: "hermes_pupil_right")).position.x, 0.004, accuracy: 0.0001)
    }

    @MainActor
    func testBundledModelArticulatesInRealScenePausesAndRemovesCleanly() async throws {
        let library = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz")))
        let scene = AquariumResidents()
        scene.loadHermesTemplate(library)
        var state = TerrariumState()
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .working)]
        scene.sync(state, aspect: 1.6)
        let resident = try XCTUnwrap(scene.residents["h"])
        let rig = HermesMermaid.Rig(resident)
        XCTAssertTrue(rig.isComplete)
        let skin = try XCTUnwrap(rig.skins.first)
        let tailIndex = try XCTUnwrap(skin.names.firstIndex(of: "tail_mid"))
        let face = try XCTUnwrap(resident.findEntity(named: "face"))
        XCTAssertEqual(AquariumResidents.sessionID(for: face), "h")
        let body = try XCTUnwrap(resident.findEntity(named: "body"))
        for _ in 0..<900 { scene.step(1/60) }
        let bounds = body.visualBounds(relativeTo: resident)
        XCTAssertGreaterThan(bounds.extents.y, 0.8)
        XCTAssertLessThan(bounds.extents.y, 1.3)
        // The swept-back tail now occupies real depth; still bound its footprint.
        XCTAssertLessThan(bounds.extents.z, bounds.extents.y * 0.75)
        let rest = skin.entity.jointTransforms[tailIndex]
        for _ in 0..<120 { scene.step(1/60) }
        XCTAssertNotEqual(skin.entity.jointTransforms[tailIndex], rest)
        let position = resident.position
        scene.animate = false
        let frozen = skin.entity.jointTransforms[tailIndex]
        scene.step(600)
        XCTAssertEqual(skin.entity.jointTransforms[tailIndex], frozen)
        XCTAssertEqual(resident.position, position)
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .waiting)]
        scene.sync(state, aspect: 1.6)
        XCTAssertEqual(resident.findEntity(named: "activity")?.isEnabled, false)
        let pausedPosition = resident.position
        scene.animate = true
        scene.step(1/60)
        XCTAssertLessThan(simd_distance(resident.position, pausedPosition), 0.02)
        state.hermesCreatures = []
        scene.sync(state, aspect: 1.6)
        for _ in 0..<2400 { scene.step(1/60) }
        XCTAssertTrue(scene.residents.isEmpty)
    }

    @MainActor
    func testPausedHermesStopsTypingWhenTheTurnBecomesIdle() async throws {
        let library = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz")))
        let scene = AquariumResidents()
        scene.loadHermesTemplate(library)
        scene.animate = false
        var state = TerrariumState()
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        let resident = try XCTUnwrap(scene.residents["h"])
        let rig = HermesMermaid.Rig(resident)
        let skin = try XCTUnwrap(rig.skins.first)
        let wrist = try XCTUnwrap(skin.names.firstIndex(of: "wrist_left"))
        let idle = skin.entity.jointTransforms[wrist]
        scene.animate = true
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .working)]
        scene.sync(state, aspect: 1.6)
        for _ in 0..<120 { scene.step(1/60) }
        XCTAssertNotEqual(skin.entity.jointTransforms[wrist], idle)
        scene.animate = false
        state.hermesCreatures = [.init(id: "h", projectName: "Hermes", activity: .idle)]
        scene.sync(state, aspect: 1.6)
        XCTAssertEqual(skin.entity.jointTransforms[wrist], idle)
        let frozen = skin.entity.jointTransforms[wrist]
        scene.step(600)
        XCTAssertEqual(skin.entity.jointTransforms[wrist], frozen)
        XCTAssertEqual(resident.findEntity(named: "activity")?.isEnabled, false)
    }
    @MainActor
    func testWaitingTurnsTheLaptopInPlaceAndShowsTheAlert() async throws {
        let library = try await Entity(contentsOf: XCTUnwrap(Bundle.main.url(forResource: "hermes-mermaid", withExtension: "usdz")))
        let root = try XCTUnwrap(library.findEntity(named: "resident_hermes")).clone(recursive: true)
        let rig = HermesMermaid.Rig(root)
        let laptop = try XCTUnwrap(root.findEntity(named: "laptop"))
        // USD writes a mesh as an Xform and a Mesh prim of the same name; the
        // rig toggles the innermost one, which is what draws
        var alert = try XCTUnwrap(root.findEntity(named: "laptop_screen_alert"))
        while let inner = alert.children.first(where: { $0.name == alert.name }) { alert = inner }
        let parent = try XCTUnwrap(laptop.parent)
        XCTAssertFalse(alert.isEnabled)
        let centre = laptop.visualBounds(relativeTo: parent).center
        var swim = HermesSwim(id: "w", position: [0, 3, 0])
        for _ in 0..<240 { swim.step(1/60, home: [0, 3, 0], size: 0.8, activity: .waiting, neighbours: [], aspect: 1.6) }
        rig.pose(swim)
        XCTAssertTrue(alert.isEnabled)
        // turned about its own centre: it stays in her hands, not swung behind her
        XCTAssertLessThan(simd_distance(laptop.visualBounds(relativeTo: parent).center, centre), 0.02)
        for _ in 0..<300 { swim.step(1/60, home: [0, 3, 0], size: 0.8, activity: .idle, neighbours: [], aspect: 1.6) }
        rig.pose(swim)
        XCTAssertFalse(alert.isEnabled)
    }
    @MainActor
    func testAquariumAssetLifecycleIgnoresCancellationRetriesAndRejectsStaleCompletions() async throws {
        let loader = AquariumAssetLoader()
        await loader.load { _ in throw CancellationError() }
        XCTAssertNil(loader.failure)
        XCTAssertNil(loader.loaded)
        await loader.load { _ in throw CocoaError(.fileReadCorruptFile) }
        XCTAssertNotNil(loader.failure, "Actual import errors remain visible")
        var gate: CheckedContinuation<Entity, Error>?
        let obsolete = Task { await loader.load { _ in try await withCheckedThrowingContinuation { gate = $0 } } }
        while gate == nil { await Task.yield() }
        loader.invalidate()
        await loader.load { _ in Entity() }
        let current = try XCTUnwrap(loader.loaded?.habitat)
        gate?.resume(throwing: CocoaError(.fileReadCorruptFile))
        await obsolete.value
        XCTAssertTrue(loader.loaded?.habitat === current)
        XCTAssertNil(loader.failure, "An obsolete load cannot replace a newer successful scene")
    }

    @MainActor
    func testAquariumAssetLoaderImportsEveryBundledNativeResource() async throws {
        let loader = AquariumAssetLoader()
        await loader.load()
        XCTAssertNil(loader.failure)
        let loaded = try XCTUnwrap(loader.loaded)
        XCTAssertFalse(loaded.habitat.visualBounds(relativeTo: nil).isEmpty)
        XCTAssertFalse(loaded.ciCompanion.visualBounds(relativeTo: nil).isEmpty)
        let artwork = try XCTUnwrap(loaded.ciCompanion.findEntity(named: "Original_Octocat_alpha_silhouette") as? ModelEntity)
        let materials = try XCTUnwrap(artwork.model?.materials)
        XCTAssertTrue(materials.contains {
            ($0 as? PhysicallyBasedMaterial)?.emissiveColor.texture != nil
        }, "Original Octocat pixels must survive USD export and RealityKit import")
        let scene = AquariumResidents()
        scene.loadTemplates(loaded.residents)
        scene.loadHermesTemplate(loaded.hermes)
        XCTAssertEqual(scene.templateCount, 7)
    }

}
#endif
