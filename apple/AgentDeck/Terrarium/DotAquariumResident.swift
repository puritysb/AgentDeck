import SwiftUI
import RealityKit
#if os(macOS)
import AppKit
private typealias DotNativeColor = NSColor
#else
import UIKit
private typealias DotNativeColor = UIColor
#endif

/// Portrait geometry only. The common resident layout, labels and shell clock own its presentation.
@available(iOS 18.0, macOS 15.0, *)
@MainActor
final class DotAquariumResident {
    let root = Entity()
    private let body: ModelEntity
    private let portrait = ModelEntity()
    private var appliedAppearance: DotAppearance?
    /// A rounded volume whose equator follows the bundled portrait. The
    /// poles are smooth so a turn does not look like a flat image rotating.
    private static let blossom: MeshResource = {
        let contour = DotAppearanceRules.contour
        let sides = contour.count
        let rings = 18
        let radius = Float(DotHabitatRules.pearlRadius)
        let depth = Float(DotHabitatRules.bodyDepth)
        var vertices = [SIMD3<Float>(0, 0, depth)]
        var normals = [SIMD3<Float>(0, 0, 1)]
        var faces: [UInt32] = []
        func point(_ ring: Int, _ col: Int) -> SIMD3<Float> {
            let i = (col + sides) % sides
            let theta = Float(i) * 2 * Float.pi / Float(sides)
            let phi = Float(ring) * Float.pi / Float(rings)
            let t = sin(phi)
            let r = radius * t * (0.9 + (contour[i] - 0.9) * t * t * t)
            return [r * cos(theta), r * sin(theta), depth * cos(phi)]
        }
        func index(_ ring: Int, _ col: Int) -> UInt32 {
            if ring == 0 { return 0 }
            if ring == rings { return UInt32(1 + (rings - 1) * sides) }
            return UInt32(1 + (ring - 1) * sides + (col % sides))
        }
        for ring in 1..<rings {
            for i in 0..<sides {
                vertices.append(point(ring, i))
                let latitude = point(ring + 1, i) - point(ring - 1, i)
                let longitude = point(ring, i + 1) - point(ring, i - 1)
                normals.append(simd_normalize(simd_cross(latitude, longitude)))
            }
        }
        vertices.append([0, 0, -depth])
        normals.append([0, 0, -1])
        for ring in 0..<rings {
            for i in 0..<sides {
                let a = index(ring, i), b = index(ring + 1, i)
                let c = index(ring + 1, i + 1), d = index(ring, i + 1)
                if ring < rings - 1 { faces.append(contentsOf: [a, b, c]) }
                if ring > 0 { faces.append(contentsOf: [a, c, d]) }
            }
        }
        var mesh = MeshDescriptor(name: "Dot")
        mesh.positions = MeshBuffers.Positions(vertices)
        mesh.normals = MeshBuffers.Normals(normals)
        mesh.primitives = .triangles(faces)
        return (try? MeshResource.generate(from: [mesh])) ?? .generateSphere(radius: radius)
    }()

    init() {
        root.name = "resident_dot"
        body = ModelEntity(mesh: Self.blossom,
            materials: [SimpleMaterial(color: DotNativeColor(DesignTokens.UI.hudText), roughness: 0.93, isMetallic: false)])
        body.name = "pearl"
        root.addChild(body)
        for x: Float in [-Float(DotHabitatRules.pearlEyeX), Float(DotHabitatRules.pearlEyeX)] {
            let eye = ModelEntity(mesh: .generateSphere(radius: Float(DotHabitatRules.pearlEyeRadius)), materials: [UnlitMaterial(color: DotNativeColor(DesignTokens.Ink.s900))])
            eye.name = "pearl-eye"; eye.scale = [1, Float(DotHabitatRules.pearlEyeAspect), Float(DotHabitatRules.pearlEyeDepth)]; eye.position = [x, Float(DotHabitatRules.pearlEyeY), Float(DotHabitatRules.pearlEyeZ)]
            root.addChild(eye)
        }
        portrait.name = "pearl-portrait"
        portrait.model = ModelComponent(mesh: .generatePlane(width: Float(DotHabitatRules.pearlDecalSize), depth: Float(DotHabitatRules.pearlDecalSize)), materials: [])
        portrait.orientation = simd_quatf(angle: .pi / 2, axis: [1,0,0]);portrait.position.z = Float(DotHabitatRules.pearlDecalZ)
        portrait.isEnabled = false;root.addChild(portrait)
        root.components.set(CollisionComponent(shapes: [.generateSphere(radius: 0.31)]))
        root.components.set(InputTargetComponent())
    }
    func sync(_ snapshot: DotSurfaceSnapshot?, now: Int) {
        // An abbreviated snapshot can carry the same asset ID without a PNG.
        // Retry when the full version arrives and restore the eyes on removal.
        guard snapshot?.appearance != appliedAppearance else { return }
        appliedAppearance = snapshot?.appearance
        portrait.isEnabled = false
        body.isEnabled = true
        for eye in root.children where eye.name == "pearl-eye" { eye.isEnabled = true }
        guard let image = appliedAppearance?.dashboardImage,
              let texture = try? TextureResource(image: image, options: .init(semantic: .color)) else { return }
        var material = UnlitMaterial();material.color = .init(texture:.init(texture));material.blending = .transparent(opacity:.init(floatLiteral:1))
        portrait.model?.materials = [material]
        body.isEnabled = false
        portrait.isEnabled = true
        for eye in root.children where eye.name == "pearl-eye" { eye.isEnabled = false }
    }
    static func contains(_ entity: Entity) -> Bool {
        var current: Entity? = entity
        while let node = current { if node.name == "resident_dot" || node.name == "session|habitat:dot" || node.name == "substrate|habitat:dot" { return true }; current=node.parent }
        return false
    }
}
