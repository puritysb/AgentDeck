import SwiftUI
import ImageIO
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

/// Cross-platform habitat placement and arrival narrative for personal agents
/// outside the central scallop shell. Values come from TerrariumRules SSOT.
struct PersonalHabitat {
    let home: SIMD3<Float>
    let berth: SIMD3<Float>
    let scale: Float

    static func laneScale(aspect: Float) -> Float {
        let width = min(TerrariumRules.nativeFloorMaxWidth,
                        max(TerrariumRules.nativeFloorMinWidth, TerrariumRules.personalHabitatLaneAspectReference * aspect))
        return min(TerrariumRules.personalHabitatLaneMaxScale,
                   max(TerrariumRules.personalHabitatLaneMinScale, width / TerrariumRules.personalHabitatLaneAspectReference))
    }

    static func slot(kind: String, siblingIndex: Int, siblingCount: Int, aspect: Float) -> PersonalHabitat {
        let lane = laneScale(aspect: aspect)
        let offset = Float(siblingIndex) - Float(max(1, siblingCount) - 1) / 2
        let sx = offset * TerrariumRules.personalHabitatSiblingStepX
        let sy = offset * TerrariumRules.personalHabitatSiblingStepY
        let sz = offset * TerrariumRules.personalHabitatSiblingStepZ
        switch kind {
        case "gemini":
            return PersonalHabitat(
                home: [TerrariumRules.personalHabitatGeminiHomeX * lane + sx * 0.5,
                       TerrariumRules.personalHabitatGeminiHomeY,
                       TerrariumRules.personalHabitatGeminiHomeZ + sz * 0.5],
                berth: [TerrariumRules.personalHabitatGeminiBerthX * lane - sx,
                        TerrariumRules.personalHabitatGeminiBerthY - sy * 0.7,
                        TerrariumRules.personalHabitatGeminiBerthZ + sz],
                scale: TerrariumRules.personalHabitatGeminiScale
            )
        case "claude-duet":
            return PersonalHabitat(
                home: [TerrariumRules.personalHabitatDuetHomeX * lane,
                       TerrariumRules.personalHabitatDuetHomeY + sy * 0.35,
                       TerrariumRules.personalHabitatDuetHomeZ + sz * 0.5],
                berth: [TerrariumRules.personalHabitatDuetBerthX * lane - sx,
                        TerrariumRules.personalHabitatDuetBerthY + sy * 0.75,
                        TerrariumRules.personalHabitatDuetBerthZ + sz],
                scale: TerrariumRules.personalHabitatDuetScale
            )
        case "muse":
            return PersonalHabitat(
                home: [TerrariumRules.personalHabitatMuseHomeX * lane,
                       TerrariumRules.personalHabitatMuseHomeY + sy * 0.35,
                       TerrariumRules.personalHabitatMuseHomeZ + sz * 0.5],
                berth: [TerrariumRules.personalHabitatMuseBerthX * lane + sx,
                        TerrariumRules.personalHabitatMuseBerthY + sy * 0.75,
                        TerrariumRules.personalHabitatMuseBerthZ + sz],
                scale: TerrariumRules.personalHabitatMuseScale
            )
        default: // pickle
            return PersonalHabitat(
                home: [TerrariumRules.personalHabitatPickleHomeX * lane,
                       TerrariumRules.personalHabitatPickleHomeY,
                       TerrariumRules.personalHabitatPickleHomeZ + sz * 0.4],
                berth: [TerrariumRules.personalHabitatPickleBerthX * lane + sx,
                        TerrariumRules.personalHabitatPickleBerthY + sy * 0.65,
                        TerrariumRules.personalHabitatPickleBerthZ + sz],
                scale: TerrariumRules.personalHabitatPickleScale
            )
        }
    }

    static func canvasHome(kind: String) -> SIMD2<Float> {
        switch kind {
        case "gemini": [TerrariumRules.personalHabitatGeminiCanvasHomeX, TerrariumRules.personalHabitatGeminiCanvasHomeY]
        case "claude-duet": [TerrariumRules.personalHabitatDuetCanvasHomeX, TerrariumRules.personalHabitatDuetCanvasHomeY]
        case "muse": [TerrariumRules.personalHabitatMuseCanvasHomeX, TerrariumRules.personalHabitatMuseCanvasHomeY]
        default: [TerrariumRules.personalHabitatPickleCanvasHomeX, TerrariumRules.personalHabitatPickleCanvasHomeY]
        }
    }

    static func canvasBerth(kind: String, siblingIndex: Int, siblingCount: Int) -> SIMD2<Float> {
        let offset = Float(siblingIndex) - Float(max(1, siblingCount) - 1) / 2
        switch kind {
        case "gemini":
            return [TerrariumRules.personalHabitatGeminiCanvasBerthX - offset * 0.055,
                    TerrariumRules.personalHabitatGeminiCanvasBerthY + offset * 0.045]
        case "claude-duet":
            return [TerrariumRules.personalHabitatDuetCanvasBerthX - offset * 0.055,
                    TerrariumRules.personalHabitatDuetCanvasBerthY + offset * 0.045]
        case "muse":
            return [TerrariumRules.personalHabitatMuseCanvasBerthX + offset * 0.055,
                    TerrariumRules.personalHabitatMuseCanvasBerthY + offset * 0.045]
        default:
            return [TerrariumRules.personalHabitatPickleCanvasBerthX + offset * 0.055,
                    TerrariumRules.personalHabitatPickleCanvasBerthY - offset * 0.04]
        }
    }
}

/// Smooth narrative journey between a personal agent's underwater home and
/// its perimeter patrol berth. Reversible mid-transit, never snaps on pause.
struct PersonalHabitatMotion {
    let kind: String
    private let offset: Float
    private(set) var emergence: Float = 0
    private(set) var position: SIMD3<Float>
    private(set) var velocity: SIMD3<Float> = .zero
    private(set) var elapsed: Float = 0

    init(id: String, kind: String, home: SIMD3<Float>) {
        self.kind = kind
        let hash = id.utf8.reduce(UInt32(2166136261)) { ($0 ^ UInt32($1)) &* 16777619 }
        self.offset = Float(hash % 10000) / 10000 * 2 * .pi
        self.position = home
    }

    var visible: Bool { emergence > 0.02 }

    var dockScale: Float {
        let p = emergence * emergence * (3 - 2 * emergence)
        return TerrariumRules.personalHabitatCompactScale + (1 - TerrariumRules.personalHabitatCompactScale) * p
    }

    var yaw: Float {
        max(-0.42, min(0.42, atan2(velocity.x, 0.55 + abs(velocity.z)) * 0.72))
    }

    mutating func step(dt: Float, habitat: PersonalHabitat, active: Bool, effort: Float, attention: Float, animate: Bool) {
        guard animate, dt > 0 else {
            emergence = active ? 1 : 0
            position = active ? habitat.berth : habitat.home
            velocity = .zero
            return
        }
        let step = min(max(dt, 0), 0.05)
        elapsed += step
        if active {
            emergence = min(1, emergence + step * TerrariumRules.personalHabitatEmergeRate)
        } else {
            emergence = max(0, emergence - step * TerrariumRules.personalHabitatRetireRate)
        }
        let p = emergence * emergence * (3 - 2 * emergence)
        let arc = sin(p * .pi)
        var target = habitat.home + (habitat.berth - habitat.home) * p
        // Signature curved emergence arcs from each underwater home.
        switch kind {
        case "gemini":
            target.x += arc * 0.28 * sin(p * 1.5 * .pi)
            target.z += arc * 0.24
        case "claude-duet":
            target.z += arc * 0.36
            target.y += arc * 0.16
        case "muse":
            target.y += arc * 0.28
            target.z += arc * 0.22
        default: // pickle
            target.y += arc * 0.32
            target.z += arc * 0.18
        }
        // Gentle perimeter patrol once emerged; stays cleanly in its own sanctuary.
        let t = elapsed * TerrariumRules.personalHabitatTravelRate + offset
        let orbit = (TerrariumRules.personalHabitatIdleOrbit
            + (TerrariumRules.personalHabitatWorkOrbit - TerrariumRules.personalHabitatIdleOrbit) * effort)
            * (1 - attention * 0.75) * p
        let patrol: SIMD3<Float> = switch kind {
        case "gemini":
            [sin(t) * orbit * 0.9, sin(t * 2) * orbit * 0.35 + sin(elapsed * 1.1 + offset) * 0.04, cos(t) * orbit * 0.45]
        case "claude-duet":
            [sin(t * 0.85) * orbit, sin(t * 1.7) * orbit * 0.28, sin(t * 0.65) * orbit * 0.42]
        case "muse":
            [sin(t * 0.72) * orbit * 0.85, sin(t * 1.35) * orbit * 0.34, cos(t * 0.72) * orbit * 0.38]
        default: // pickle
            [sin(t * 0.95) * orbit * 0.85, abs(sin(t * 1.9)) * orbit * 0.42, sin(t * 0.75) * orbit * 0.30]
        }
        target += patrol
        if attention > 0.01 {
            target.z += 0.18 * attention * p
        }
        let blend = 1 - exp(-step * 4.2)
        let next = position + (target - position) * blend
        velocity = (next - position) / max(step, 0.001)
        position = next
    }
}

@available(iOS 18.0, macOS 15.0, *)
@MainActor
enum PersonalSwimmer {
    typealias Point = SIMD3<Float>

    private static func buildMesh(name: String, points: [Point], faces: [UInt32], uv: [SIMD2<Float>]? = nil) -> MeshResource {
        var normals = [Point](repeating: .zero, count: points.count)
        for i in stride(from: 0, to: faces.count, by: 3) {
            let a = Int(faces[i]), b = Int(faces[i + 1]), c = Int(faces[i + 2])
            let n = simd_cross(points[b] - points[a], points[c] - points[a])
            normals[a] += n; normals[b] += n; normals[c] += n
        }
        for i in normals.indices {
            let len = simd_length(normals[i])
            normals[i] = len > 1e-6 ? normals[i] / len : [0, 0, 1]
        }
        var mesh = MeshDescriptor(name: name)
        mesh.positions = MeshBuffers.Positions(points)
        mesh.normals = MeshBuffers.Normals(normals)
        mesh.primitives = .triangles(faces)
        if let uv { mesh.textureCoordinates = MeshBuffers.TextureCoordinates(uv) }
        return (try? MeshResource.generate(from: [mesh])) ?? .generateSphere(radius: 0.36)
    }

    /// Sculpted faceted 4-point sea-glass star (Gemini) or 4-leaf sea-clover (Pickle).
    private static func volume(star: Bool) -> MeshResource {
        let sides = 80, rings = 28
        let depth: Float = star ? 0.175 : 0.185
        var points = [Point(0, 0, depth)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let latitude = Float(j) * .pi / Float(rings)
            let t = sin(latitude), cz = cos(latitude)
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                let c = cos(a), s = sin(a)
                if star {
                    let p = 1.68 * min(1, t * 1.95)
                    let x = c * pow(abs(c), p), y = s * pow(abs(s), p)
                    let ridge = 1 + 0.14 * cos(4 * a) * t * abs(cz)
                    points.append([0.51 * t * x, 0.51 * t * y, depth * cz * ridge])
                } else {
                    let r = t * (0.415 - 0.095 * cos(4 * a) * t * t)
                    let dimple = 0.92 + 0.08 * t
                    points.append([r * c, r * s, depth * cz * dimple])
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
        let uv = star ? points.map { SIMD2<Float>(0.5 + $0.x * 0.84, 0.5 + $0.y * 0.84) } : nil
        return buildMesh(name: star ? "Prism" : "Clover", points: points, faces: faces, uv: uv)
    }

    /// Beveled satin coral medallion for Claude Duet.
    private static func bevelDisc() -> MeshResource {
        let radius: Float = 0.415, depth: Float = 0.16, sides = 64, rings = 24
        var points = [Point(0, 0, depth)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let lat = Float(j) * .pi / Float(rings)
            let s = sin(lat), c = cos(lat)
            let r = radius * pow(abs(s), 0.72)
            let z = depth * (c >= 0 ? 1 : -1) * pow(abs(c), 0.72)
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                points.append([r * cos(a), r * sin(a), z])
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
        return buildMesh(name: "CoralDisc", points: points, faces: faces)
    }

    /// Flush interwoven double-loop ribbon sitting cleanly across the sculpted Duet disc.
    private static func cord() -> MeshResource {
        var points = [Point](), faces = [UInt32]()
        let sides = 10, steps = 120
        func center(_ t: Float) -> Point {
            let angle = 4 * Float.pi * t
            let x = 0.78 * (t - 0.5) + 0.165 * sin(angle)
            let y = 0.012 - 0.146 * cos(angle)
            return [x, y, 0.156 + 0.018 * sin(angle)]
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
        return buildMesh(name: "DoubleLoop", points: points, faces: faces)
    }

    /// Continuous sculpted hooded sea-owl cloak with scalloped mantle hem (Muse).
    private static func museCloak() -> MeshResource {
        let sides = 48, rings = 30
        let topY: Float = 0.41, botY: Float = -0.36
        var points = [Point(0, topY, 0)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let v = Float(j) / Float(rings)
            let y = topY + (botY - topY) * v
            let crown = sin(min(1, v * 2.15) * .pi / 2)
            let flare: Float = v > 0.55 ? (v - 0.55) / 0.45 : 0
            let baseR = (0.295 * crown + 0.075 * flare) * (v > 0.86 ? cos((v - 0.86) / 0.14 * .pi / 2) : 1)
            let scallop = 0.026 * flare * flare
            let zScale: Float = 0.84
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                let r = baseR + scallop * cos(6 * a)
                points.append([r * cos(a), y, r * zScale * sin(a)])
            }
        }
        points.append([0, botY, 0])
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
        return buildMesh(name: "MuseCloak", points: points, faces: faces)
    }

    /// Sculpted swept-back tapered cloak-fin wing for Muse.
    private static func museWing(side: Float) -> MeshResource {
        let sides = 18, rings = 14
        var points = [Point(0, 0.14, 0)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let v = Float(j) / Float(rings)
            let env = sin(v * .pi)
            let y = 0.14 - 0.34 * v
            let xOff = side * (0.045 * sin(v * .pi * 0.85) + 0.02 * v * v)
            let zOff = -0.055 * v * v
            let rx = 0.068 * env, rz = 0.092 * env
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                points.append([xOff + rx * cos(a), y, zOff + rz * sin(a)])
            }
        }
        points.append([side * 0.065, -0.20, -0.055])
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
        return buildMesh(name: side < 0 ? "WingL" : "WingR", points: points, faces: faces)
    }

    /// Tiny curved marine kelp stem-tuft at Pickle's base.
    private static func kelpTuft() -> MeshResource {
        let sides = 14, rings = 10
        var points = [Point(0, 0, 0)]
        var faces = [UInt32]()
        for j in 1..<rings {
            let v = Float(j) / Float(rings)
            let env = sin(v * .pi)
            let y = -0.14 * v
            let x = 0.028 * sin(v * .pi * 0.9)
            let rx = 0.036 * env, rz = 0.024 * env
            for i in 0..<sides {
                let a = Float(i) * 2 * .pi / Float(sides)
                points.append([x + rx * cos(a), y, rz * sin(a)])
            }
        }
        points.append([0.02, -0.14, 0])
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
        return buildMesh(name: "KelpTuft", points: points, faces: faces)
    }

    static func make(_ kind: String) -> Entity {
        let root = Entity()
        root.name = "resident_" + kind
        let sphere = MeshResource.generateSphere(radius: 1)
        let ink = ShellColor(DesignTokens.Ink.s900)
        let sand = ShellColor(DesignTokens.Tide.s200)
        let faceCream = ShellColor(DesignTokens.Tide.s50)
        let coral = ShellColor(DesignTokens.Coral.s500)
        let terracotta = ShellColor(DesignTokens.Brand.claudeCode)
        let jade = ShellColor(DesignTokens.UI.ok)
        let kelp = ShellColor(DesignTokens.Kelp.s500)
        func satin(_ color: ShellColor, roughness: Float = 0.62) -> SimpleMaterial {
            SimpleMaterial(color: color, roughness: .init(floatLiteral: roughness), isMetallic: false)
        }
        func part(_ name: String, _ pos: Point, _ scale: Point, _ color: ShellColor,
                  mesh: MeshResource? = nil, roughness: Float = 0.62) -> ModelEntity {
            let node = ModelEntity(mesh: mesh ?? sphere, materials: [satin(color, roughness: roughness)])
            node.name = name
            node.position = pos
            node.scale = scale
            root.addChild(node)
            return node
        }
        let unit = Point(repeating: 1)
        switch kind {
        case "gemini":
            let lens = part("prism", .zero, unit, ShellColor(DesignTokens.UI.cyan), mesh: volume(star: true), roughness: 0.42)
            if let image = DashboardTaskMarks.image(for: kind),
               let texture = try? TextureResource(image: image, options: .init(semantic: .color)) {
                var glass = SimpleMaterial()
                glass.color = .init(texture: .init(texture))
                glass.roughness = 0.42
                lens.model?.materials = [glass]
            }
        case "claude-duet":
            _ = part("sun", [0, 0.01, 0], unit, terracotta, mesh: bevelDisc(), roughness: 0.56)
            _ = part("ribbon", .zero, unit, ink, mesh: cord(), roughness: 0.50)
        case "muse":
            _ = part("hood", .zero, unit, sand, mesh: museCloak(), roughness: 0.66)
            _ = part("face", [0, 0.115, 0.192], [0.195, 0.148, 0.082], faceCream, roughness: 0.62)
            _ = part("beak", [0, 0.052, 0.274], [0.042, 0.028, 0.044], coral, roughness: 0.58)
            for side: Float in [-1, 1] {
                let suffix = side < 0 ? "L" : "R"
                _ = part("wing" + suffix, [side * 0.265, -0.03, 0.02], unit, sand, mesh: museWing(side: side), roughness: 0.66)
                let eye = part("eye" + suffix, [side * 0.086, 0.126, 0.268], [0.023, 0.035, 0.017], ink, roughness: 0.40)
                let glint = ModelEntity(mesh: sphere, materials: [UnlitMaterial(color: ShellColor(DesignTokens.Tide.s50))])
                glint.scale = [0.22, 0.14, 0.18]
                glint.position = [-0.20, 0.38, 0.86]
                eye.addChild(glint)
            }
        case "pickle":
            _ = part("clover", .zero, unit, jade, mesh: volume(star: false), roughness: 0.58)
            _ = part("stem", [0, -0.335, -0.015], unit, kelp, mesh: kelpTuft(), roughness: 0.62)
            for side: Float in [-1, 1] {
                let suffix = side < 0 ? "L" : "R"
                let eye = part("eye" + suffix, [side * 0.112, 0.028, 0.172], [0.044, 0.088, 0.030], ink, roughness: 0.40)
                let glint = ModelEntity(mesh: sphere, materials: [UnlitMaterial(color: ShellColor(DesignTokens.Tide.s50))])
                glint.scale = [0.22, 0.12, 0.18]
                glint.position = [-0.20, 0.40, 0.86]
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

        init(_ kind: String, body: Entity) {
            self.kind = kind
            self.body = body
            detail = body.findEntity(named: kind == "gemini" ? "prism" : "ribbon")
            eyes = ["eyeL","eyeR"].compactMap { body.findEntity(named: $0) }.map { ($0,$0.scale.y) }
            wings = ["wingL","wingR"].compactMap { body.findEntity(named: $0) }.map { ($0,$0.position.x.sign == .minus ? -1 : 1) }
        }

        mutating func pose(dt: Float, phase: Float, effort: Float, attention: Float, fatigue: Float, dockScale: Float = 1) {
            let swing = sin(phase)
            let work = swing * effort
            var pitch = 0.18 * fatigue - 0.10 * attention
            var roll = Float(0.035) * sin(phase * 0.74)
            var lift = Float(0.028) * sin(phase * 0.82)
            var stretch: Float = 0
            switch kind {
            case "gemini":
                lift += 0.095 * effort * pow(max(0, swing), 3)
                detail?.orientation = simd_quatf(angle: work * 0.22, axis: [0,0,1])
                pitch += work * 0.16
            case "claude-duet":
                roll += 0.15 * work
                detail?.orientation = simd_quatf(angle: -0.09 * sin(phase - 0.55) * effort, axis: [0,0,1])
            case "muse":
                pitch += 0.16 * work
                roll += 0.16 * attention
                for (wing, side) in wings {
                    wing.orientation = simd_quatf(angle: side * (0.14 + 0.30 * attention + 0.24 * effort * (1 + swing)), axis: [0,0,1])
                }
            case "pickle":
                let bounce = max(0, sin(phase * 2)) * (0.76 + 0.24 * swing)
                lift += 0.11 * bounce * (effort + attention)
                stretch = dt == 0 ? 0 : 0.072 * (effort + attention) * sin(phase * 2 + 0.8)
                roll += 0.08 * work
            default: break
            }
            let blink: Float = dt == 0 ? 0 : pow(max(0, cos(phase * 1.52)), 80)
            for (eye, height) in eyes { eye.scale.y = height * (1 - 0.88 * blink) }
            body.position = [0, lift - 0.06 * fatigue, 0.08 * attention]
            body.orientation = simd_quatf(angle: roll, axis: [0,0,1]) * simd_quatf(angle: pitch, axis: [1,0,0])
            let scale = max(0.05, dockScale)
            body.scale = [scale * (1 - stretch / 2), scale * (1 + stretch), scale]
        }
    }
}

/// 2D Pixel Aquarium companion for personal agents (Gemini, Claude Duet, Muse,
/// Pickle), sharing the SSOT underwater homes, arrival arcs and Aquarium-Tide palette.
final class PersonalAgentCreature: Creature {
    private static let geminiMark: CGImage? = {
        guard let encoded = ExternalTaskArt.providers["gemini"]?.png,
              let png = Data(base64Encoded: encoded),
              let source = CGImageSourceCreateWithData(png as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }()
    let assistantId: String
    let kind: String
    var title: String
    var activity: AquariumResident.Activity
    var active: Bool = true
    var berth: SIMD2<Float>
    private let home: SIMD2<Float>
    private let offset: Float
    private(set) var emergence: Float = 0
    private var elapsed: Float = 0
    private var phase: Float
    private var effort: Float = 0
    private var attention: Float = 0
    private(set) var currentX: Float
    private(set) var currentY: Float

    init(assistantId: String, kind: String, title: String, activity: AquariumResident.Activity, berth: SIMD2<Float>) {
        self.assistantId = assistantId
        self.kind = kind
        self.title = title
        self.activity = activity
        self.home = PersonalHabitat.canvasHome(kind: kind)
        self.berth = berth
        let hash = assistantId.utf8.reduce(UInt32(2166136261)) { ($0 ^ UInt32($1)) &* 16777619 }
        self.offset = Float(hash % 10000) / 10000 * 2 * .pi
        self.phase = offset
        self.currentX = home.x
        self.currentY = home.y
    }

    var visible: Bool { emergence > 0.02 }

    func update(dt: Float, state: TerrariumState) {
        updateMotion(dt: dt, animate: true)
    }

    func updateMotion(dt: Float, animate: Bool) {
        guard animate, dt > 0 else {
            emergence = active ? 1 : 0
            effort = activity == .working ? 1 : 0
            attention = activity == .waiting ? 1 : 0
            let dest = active ? berth : home
            currentX = dest.x
            currentY = dest.y
            return
        }
        let step = min(max(dt, 0), 0.05)
        elapsed += step
        let blend = 1 - exp(-step * 3)
        effort += ((activity == .working ? 1 : 0) - effort) * blend
        attention += ((activity == .waiting ? 1 : 0) - attention) * blend
        let idle = TerrariumRules.nativeActivityIdleRate
        if let cycle = ExternalTaskArt.motion[kind] {
            let rate = 2000 * Float.pi / Float(cycle.period)
            phase += step * (idle + (rate - idle) * max(effort, attention))
        } else {
            phase += step * (idle + effort * TerrariumRules.nativeActivityWorkRate)
        }
        emergence = active
            ? min(1, emergence + step * TerrariumRules.personalHabitatEmergeRate)
            : max(0, emergence - step * TerrariumRules.personalHabitatRetireRate)
        let p = emergence * emergence * (3 - 2 * emergence)
        let arc = sin(p * .pi)
        var target = home + (berth - home) * p
        switch kind {
        case "gemini": target.x += arc * 0.025 * sin(p * 1.5 * .pi)
        case "claude-duet": target.y -= arc * 0.025
        case "muse": target.y -= arc * 0.032
        default: target.y -= arc * 0.042
        }
        let t = elapsed * TerrariumRules.personalHabitatTravelRate + offset
        let orbit = (0.008 + 0.014 * effort) * (1 - attention * 0.75) * p
        switch kind {
        case "gemini":
            target.x += sin(t) * orbit
            target.y += sin(t * 2) * orbit * 0.5
        case "claude-duet":
            target.x += sin(t * 0.85) * orbit * 1.1
            target.y += sin(t * 1.7) * orbit * 0.4
        case "muse":
            target.x += sin(t * 0.72) * orbit * 0.9
            target.y += sin(t * 1.35) * orbit * 0.45
        default:
            target.x += sin(t * 0.95) * orbit * 0.9
            target.y -= abs(sin(t * 1.9)) * orbit * 0.75
        }
        let moveBlend = 1 - exp(-step * 4.5)
        currentX += (target.x - currentX) * moveBlend
        currentY += (target.y - currentY) * moveBlend
    }

    func draw(context: inout GraphicsContext, size: CGSize) {
        guard visible else { return }
        let x = CGFloat(currentX) * size.width
        let y = CGFloat(currentY) * size.height
        let p = emergence * emergence * (3 - 2 * emergence)
        let dockScale = CGFloat(TerrariumRules.personalHabitatCompactScale + (1 - TerrariumRules.personalHabitatCompactScale) * p)
        let r = min(size.width, size.height) * CGFloat(TerrariumRules.personalHabitatCanvasSizeFrac) * dockScale
        let swing = sin(phase) * effort
        let blink = pow(max(0, cos(phase * 1.52)), 80)

        var c = context
        c.opacity *= Double(min(1, emergence * 1.35))
        c.translateBy(x: x, y: y)
        let tilt: Double = switch kind {
        case "gemini": Double(swing * 0.14)
        case "claude-duet": Double(swing * 0.16)
        case "muse": Double(attention * 0.16 + sin(phase * 0.7) * 0.04)
        default: Double(swing * 0.09)
        }
        c.rotate(by: .radians(tilt))

        switch kind {
        case "gemini":
            // Subtle descending sunbeam glow while emerging from the surface.
            if emergence < 0.98 {
                let ray = Path(ellipseIn: CGRect(x: -r * 0.65, y: -r * 2.2, width: r * 1.3, height: r * 2.4))
                c.fill(ray, with: .color(DesignTokens.Tide.s50.opacity(0.14 * Double(1 - emergence))))
            }
            if let cg = Self.geminiMark {
                let rect = CGRect(x: -r, y: -r, width: r * 2, height: r * 2)
                c.draw(Image(decorative: cg, scale: 1), in: rect)
            } else {
                var star = Path()
                star.move(to: CGPoint(x: 0, y: -r))
                star.addQuadCurve(to: CGPoint(x: r, y: 0), control: CGPoint(x: r * 0.16, y: -r * 0.16))
                star.addQuadCurve(to: CGPoint(x: 0, y: r), control: CGPoint(x: r * 0.16, y: r * 0.16))
                star.addQuadCurve(to: CGPoint(x: -r, y: 0), control: CGPoint(x: -r * 0.16, y: r * 0.16))
                star.addQuadCurve(to: CGPoint(x: 0, y: -r), control: CGPoint(x: -r * 0.16, y: -r * 0.16))
                c.fill(star, with: .color(DesignTokens.UI.cyan))
            }
        case "claude-duet":
            let disc = Path(ellipseIn: CGRect(x: -r * 0.92, y: -r * 0.92, width: r * 1.84, height: r * 1.84))
            c.fill(disc, with: .color(DesignTokens.Brand.claudeCode))
            c.stroke(disc, with: .color(DesignTokens.Coral.s700.opacity(0.45)), lineWidth: max(1, r * 0.08))
            var ribbon = Path()
            let steps = 48
            for i in 0...steps {
                let t = Double(i) / Double(steps)
                let a = 4 * Double.pi * t
                let px = CGFloat(0.78 * (t - 0.5) + 0.165 * sin(a)) * r * 1.65
                let py = CGFloat(0.012 + 0.146 * cos(a)) * r * 1.65
                if i == 0 { ribbon.move(to: CGPoint(x: px, y: py)) } else { ribbon.addLine(to: CGPoint(x: px, y: py)) }
            }
            c.stroke(ribbon, with: .color(DesignTokens.Ink.s900),
                     style: StrokeStyle(lineWidth: max(1.6, r * 0.17), lineCap: .round, lineJoin: .round))
        case "muse":
            // Swept cloak wings
            let flap = CGFloat(0.14 + 0.25 * attention + 0.20 * effort * (1 + sin(phase)))
            for side: CGFloat in [-1, 1] {
                var wc = c
                wc.translateBy(x: side * r * 0.62, y: r * 0.04)
                wc.rotate(by: .radians(Double(side * flap)))
                let wing = Path(ellipseIn: CGRect(x: -r * 0.22, y: -r * 0.12, width: r * 0.44, height: r * 0.72))
                wc.fill(wing, with: .color(DesignTokens.Tide.s200))
            }
            // Sculpted hooded sea-owl cloak
            var cloak = Path()
            cloak.move(to: CGPoint(x: 0, y: -r * 0.95))
            cloak.addCurve(to: CGPoint(x: r * 0.84, y: r * 0.78),
                           control1: CGPoint(x: r * 0.68, y: -r * 0.85), control2: CGPoint(x: r * 0.86, y: r * 0.12))
            cloak.addQuadCurve(to: CGPoint(x: r * 0.28, y: r * 0.88), control: CGPoint(x: r * 0.56, y: r * 0.98))
            cloak.addQuadCurve(to: CGPoint(x: -r * 0.28, y: r * 0.88), control: CGPoint(x: 0, y: r * 0.76))
            cloak.addQuadCurve(to: CGPoint(x: -r * 0.84, y: r * 0.78), control: CGPoint(x: -r * 0.56, y: r * 0.98))
            cloak.addCurve(to: CGPoint(x: 0, y: -r * 0.95),
                           control1: CGPoint(x: -r * 0.86, y: r * 0.12), control2: CGPoint(x: -r * 0.68, y: -r * 0.85))
            c.fill(cloak, with: .color(DesignTokens.Tide.s200))
            // Soft face crescent, beak & blinking eyes
            c.fill(Path(ellipseIn: CGRect(x: -r * 0.48, y: -r * 0.56, width: r * 0.96, height: r * 0.68)),
                   with: .color(DesignTokens.Tide.s50))
            var beak = Path()
            beak.move(to: CGPoint(x: -r * 0.11, y: -r * 0.14))
            beak.addLine(to: CGPoint(x: r * 0.11, y: -r * 0.14))
            beak.addLine(to: CGPoint(x: 0, y: -r * 0.01))
            beak.closeSubpath()
            c.fill(beak, with: .color(DesignTokens.Coral.s500))
            let eyeH = r * 0.17 * CGFloat(1 - 0.88 * blink)
            for side: CGFloat in [-1, 1] {
                c.fill(Path(ellipseIn: CGRect(x: side * r * 0.22 - r * 0.06, y: -r * 0.28 - eyeH / 2, width: r * 0.12, height: max(1, eyeH))),
                       with: .color(DesignTokens.Ink.s900))
            }
        default: // pickle
            // Tiny kelp stem tuft at base
            var stem = Path()
            stem.move(to: CGPoint(x: 0, y: r * 0.72))
            stem.addQuadCurve(to: CGPoint(x: r * 0.12, y: r * 1.10), control: CGPoint(x: -r * 0.10, y: r * 0.96))
            c.stroke(stem, with: .color(DesignTokens.Kelp.s500),
                     style: StrokeStyle(lineWidth: max(1.5, r * 0.14), lineCap: .round))
            // 4-leaf marine clover silhouette
            var clover = Path()
            let steps = 48
            for i in 0...steps {
                let a = Double(i) * 2 * Double.pi / Double(steps)
                let rad = CGFloat(0.84 - 0.19 * cos(4 * a)) * r
                let pt = CGPoint(x: rad * CGFloat(cos(a)), y: rad * CGFloat(sin(a)))
                if i == 0 { clover.move(to: pt) } else { clover.addLine(to: pt) }
            }
            clover.closeSubpath()
            c.fill(clover, with: .color(DesignTokens.UI.ok))
            c.stroke(clover, with: .color(DesignTokens.Kelp.s500.opacity(0.5)), lineWidth: max(1, r * 0.07))
            let eyeH = r * 0.36 * CGFloat(1 - 0.88 * blink)
            for side: CGFloat in [-1, 1] {
                let ex = side * r * 0.24
                c.fill(Path(ellipseIn: CGRect(x: ex - r * 0.09, y: -r * 0.06 - eyeH / 2, width: r * 0.18, height: max(1, eyeH))),
                       with: .color(DesignTokens.Ink.s900))
                if eyeH > r * 0.14 {
                    c.fill(Path(ellipseIn: CGRect(x: ex - r * 0.04, y: -r * 0.15, width: r * 0.05, height: r * 0.05)),
                           with: .color(DesignTokens.Tide.s50))
                }
            }
        }

        if activity == .working || activity == .waiting || activity == .error {
            let mark = activity == .working ? "···" : "!"
            let color: Color = activity == .working ? DesignTokens.Session.working
                : activity == .error ? DesignTokens.Session.error : DesignTokens.Session.awaiting
            c.draw(Text(mark).font(.system(size: r * 0.52, weight: .bold)).foregroundStyle(color),
                   at: CGPoint(x: r * 0.95, y: -r * 0.35))
        }

        drawTerrariumNameTag(context: &context, name: title, cx: x, bodyTopY: y - r * 1.05,
            bodyMetric: terrariumNameTagMetric(canvasWidth: size.width, scale: 0.78),
            backgroundColor: TerrariumColors.deepSea,
            rank: activity == .waiting || activity == .error ? .awaiting : activity == .working ? .working : .idle)
    }
}

