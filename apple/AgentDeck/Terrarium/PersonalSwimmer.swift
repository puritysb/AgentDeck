import SwiftUI
import RealityKit
#if os(macOS)
import AppKit
private typealias ShellColor = NSColor
#else
import UIKit
private typealias ShellColor = UIColor
#endif

/// These observations have no session identity. Keep the task handle out of
/// labels, session selection, background counts and command routing.
extension AquariumResident {
    static func swimmers(_ rows: [DeckAssistant]) -> [Self] {
        var seen = Set<String>()
        return DeckAssistant.stableTabPositions(rows.filter(\.personal)).compactMap { row in
            let kind = row.task?.provider ?? row.id
            guard row.task != nil || DeckAssistant.ids.contains(kind),
                  seen.insert(row.id).inserted else { return nil }
            let activity: Activity = switch row.phase {
            case "working", "opening": .working
            case "waiting": .waiting
            case "error", "blocked": .error
            default: .idle
            }
            let suffix = row.taskTag(in: rows).map { " · " + $0 } ?? ""
            return Self(id: "assistant|" + row.id, kind: kind, title: row.name + suffix,
                        activity: activity, observation: row.label)
        }
    }
}

@available(iOS 18.0, macOS 15.0, *)
@MainActor
enum PersonalSwimmer {
    typealias Point = SIMD3<Float>

    /// Closed latitude rings around a front-facing axis. The equator is the
    /// actual outline, with a convex back and continuously varying depth.
    private static func volume(star: Bool) -> MeshResource {
        let sides = 80, rings = 28
        let depth: Float = star ? 0.19 : 0.32
        var points = [Point(0, 0, depth)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let latitude = Float(j) * .pi / Float(rings)
            let t = sin(latitude)
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                let c = cos(a), s = sin(a)
                if star {
                    // A softly rounded astroid, with a fuller centre at the poles.
                    let p = 1.78 * min(1, t * 1.9)
                    let x = c * pow(abs(c), p), y = s * pow(abs(s), p)
                    points.append([0.54 * t * x, 0.54 * t * y, depth * cos(latitude)])
                } else {
                    let r = t * (0.445 - 0.068 * cos(4 * a) * t * t)
                    points.append([r * c, r * s, depth * cos(latitude)])
                }
            }
        }
        points.append([0, 0, -depth])
        func slot(_ row: Int, _ i: Int) -> UInt32 {
            if row == 0 { return 0 }
            if row == rings { return UInt32(points.count - 1) }
            return UInt32(1 + (row - 1) * sides + i % sides)
        }
        for j in 0..<rings {
            for i in 0..<sides {
                let a = slot(j,i), b = slot(j+1,i), c = slot(j+1,i+1), d = slot(j,i+1)
                if j < rings - 1 { faces += [a,b,c] }
                if j > 0 { faces += [a,c,d] }
            }
        }
        var mesh = MeshDescriptor(name: star ? "Prism" : "Clover")
        mesh.positions = MeshBuffers.Positions(points)
        mesh.primitives = .triangles(faces)
        if star {
            let uv = points.map { SIMD2<Float>(0.5 + $0.x * 0.79, 0.5 + $0.y * 0.79) }
            mesh.textureCoordinates = MeshBuffers.TextureCoordinates(uv)
        }
        return (try? MeshResource.generate(from: [mesh])) ?? .generateSphere(radius: 0.4)
    }

    /// Sweep a round cord along the two turns of the Duet mark. The returning
    /// strand crosses at a different depth, so both loops stay open in profile.
    private static func cord() -> MeshResource {
        var points = [Point](), faces = [UInt32]()
        let sides = 10, steps = 120
        func center(_ t: Float) -> Point {
            let angle = 4 * Float.pi * t
            let x = 0.86 * (t - 0.5) + 0.177 * sin(angle)
            let y = 0.014 - 0.158 * cos(angle)
            return [x, y, 0.276 + 0.028 * sin(angle)]
        }
        for i in 0...steps {
            let t = Float(i) / Float(steps)
            let tangent = simd_normalize(center(t + 0.001) - center(t - 0.001))
            let normal = simd_normalize(simd_cross([0,0,1], tangent))
            let binormal = simd_cross(tangent, normal)
            for k in 0..<sides {
                let a = 2 * Float.pi * Float(k) / Float(sides)
                points.append(center(t) + 0.028 * (normal * cos(a) + binormal * sin(a)))
                guard i < steps else { continue }
                let a0 = UInt32(i * sides + k), a1 = UInt32(i * sides + (k + 1) % sides)
                let n = UInt32(sides)
                faces += [a0,a1,a0+n, a1,a1+n,a0+n]
            }
        }
        var mesh = MeshDescriptor(name: "Double loop")
        mesh.positions = MeshBuffers.Positions(points)
        mesh.primitives = .triangles(faces)
        return (try? MeshResource.generate(from: [mesh])) ?? .generateSphere(radius: 0.03)
    }

    static func make(_ kind: String) -> Entity {
        let root = Entity()
        root.name = "resident_" + kind
        let sphere = MeshResource.generateSphere(radius: 1)
        let dark = ShellColor(DesignTokens.Ink.s900)
        func clay(_ color: ShellColor) -> SimpleMaterial {
            SimpleMaterial(color: color, roughness: 0.74, isMetallic: false)
        }
        func part(_ name: String, _ pos: Point, _ scale: Point, _ color: ShellColor,
                  mesh: MeshResource? = nil) -> ModelEntity {
            let node = ModelEntity(mesh: mesh ?? sphere, materials: [clay(color)])
            node.name = name
            node.position = pos
            node.scale = scale
            root.addChild(node)
            return node
        }
        let unit = Point(repeating: 1)
        switch kind {
        case "gemini":
            let lens = part("prism", .zero, unit, ShellColor(DesignTokens.UI.cyan), mesh: volume(star: true))
            if let image = DashboardTaskMarks.image(for: kind),
               let texture = try? TextureResource(image: image, options: .init(semantic: .color)) {
                var glass = SimpleMaterial()
                glass.color = .init(texture: .init(texture))
                glass.roughness = 0.36
                lens.model?.materials = [glass]
            }
        case "claude-duet":
            _ = part("sun", [0,0.02,0], [0.411,0.411,0.23],
                     ShellColor(red: 0.89, green: 0.45, blue: 0.30, alpha: 1))
            _ = part("ribbon", .zero, unit, dark, mesh: cord())
        case "muse", "pickle":
            let muse = kind == "muse"
            let cream = ShellColor(red: 0.94, green: 0.84, blue: 0.69, alpha: 1)
            let green = ShellColor(red: 0.04, green: 0.88, blue: 0.32, alpha: 1)
            if muse {
                _ = part("hood", [0,0.028,0], [0.352,0.427,0.317], cream)
                _ = part("hem", [0,-0.235,0], [0.398,0.185,0.35], cream)
                _ = part("face", [0,0.103,0.247], [0.23,0.17,0.094],
                         ShellColor(red: 1, green: 0.91, blue: 0.79, alpha: 1))
                _ = part("beak", [0,0.052,0.341], [0.061,0.033,0.04],
                         ShellColor(red: 0.94, green: 0.52, blue: 0.24, alpha: 1))
            } else {
                _ = part("clover", .zero, unit, green, mesh: volume(star: false))
            }
            for side: Float in [-1,1] {
                let suffix = side < 0 ? "L" : "R"
                if muse {
                    _ = part("wing" + suffix, [side * 0.31,-0.145,0.08], [0.086,0.20,0.115], cream)
                }
                let pos: Point = muse ? [side * 0.103,0.118,0.331] : [side * 0.128,0.026,0.306]
                let r: Point = muse ? [0.024,0.037,0.018] : [0.058,0.119,0.039]
                let eye = part("eye" + suffix, pos, r, dark)
                let glint = ModelEntity(mesh: sphere, materials: [UnlitMaterial(color: ShellColor(DesignTokens.UI.hudText))])
                glint.scale = [0.22,0.12,0.16]
                glint.position = [-0.21,0.43,0.85]
                eye.addChild(glint)
            }
        default: break
        }
        return root
    }

    /// Cache articulated parts once per clone. Every pose is absolute, so a
    /// paused or newly disconnected scene never keeps a half-finished gesture.
    @MainActor
    struct Rig {
        let body: Entity
        let kind: String
        let detail: Entity?
        let eyes: [(Entity, Float)]
        let wings: [(Entity, Float)]
        var arrival: Float = 0

        init(_ kind: String, body: Entity) {
            self.kind = kind
            self.body = body
            detail = body.findEntity(named: kind == "gemini" ? "prism" : "ribbon")
            eyes = ["eyeL","eyeR"].compactMap { body.findEntity(named: $0) }.map { ($0,$0.scale.y) }
            wings = ["wingL","wingR"].compactMap { body.findEntity(named: $0) }.map { ($0,$0.position.x.sign == .minus ? -1 : 1) }
        }

        mutating func pose(dt: Float, phase: Float, effort: Float, attention: Float, fatigue: Float) {
            arrival = dt == 0 ? 1 : min(1, arrival + dt / 0.85)
            let rise = pow(1 - arrival, 3)
            let swing = sin(phase)
            let work = swing * effort
            var pitch = 0.22 * fatigue - 0.12 * attention
            var roll = Float(0.04) * sin(phase * 0.74)
            var lift = Float(0.036) * sin(phase * 0.82) - 0.28 * rise
            var stretch: Float = 0
            switch kind {
            case "gemini":
                lift += 0.115 * effort * pow(max(0, swing), 3)
                detail?.orientation = simd_quatf(angle: work * 0.26, axis: [0,0,1])
                pitch += work * 0.21
            case "claude-duet":
                roll += 0.19 * work
                detail?.orientation = simd_quatf(angle: -0.11 * sin(phase - 0.55) * effort, axis: [0,0,1])
            case "muse":
                pitch += 0.22 * work
                roll += 0.16 * attention
                for (wing, side) in wings {
                    wing.orientation = simd_quatf(angle: side * (0.22 + 0.38 * attention + 0.31 * effort * (1 + swing)), axis: [0,0,1])
                }
            case "pickle":
                let bounce = max(0, sin(phase * 2)) * (0.76 + 0.24 * swing)
                lift += 0.14 * bounce * (effort + attention)
                stretch = dt == 0 ? 0 : 0.088 * (effort + attention) * sin(phase * 2 + 0.8)
                roll += 0.10 * work
            default: break
            }
            let blink: Float = dt == 0 ? 0 : pow(max(0, cos(phase * 1.52)), 80)
            for (eye, height) in eyes { eye.scale.y = height * (1 - 0.88 * blink) }
            body.position = [0, lift - 0.07 * fatigue, -0.34 * rise + 0.12 * attention]
            body.orientation = simd_quatf(angle: roll, axis: [0,0,1]) * simd_quatf(angle: pitch, axis: [1,0,0])
            let scale = 1 - 0.53 * rise
            body.scale = [scale * (1 - stretch / 2),scale * (1 + stretch),scale]
        }
    }
}
