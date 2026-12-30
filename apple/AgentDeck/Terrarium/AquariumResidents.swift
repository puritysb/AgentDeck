import SwiftUI
import RealityKit

/// Background tasks drawn as jar buddies: small clay jars with a face, fins
/// and a tail that orbit their creature the way a moon circles its planet,
/// one per running task; tasks beyond the three jars ride the same orbit as
/// tiny pearl moonlets. They share one gently tilted orbit, evenly spaced,
/// at a constant angular speed: across the front of the creature (larger,
/// drawn over it) and around the back (smaller, a little faded, hidden behind
/// it). While a task runs its lid jiggles and bubbles simmer from the mouth;
/// a finished task pops its lid with a spin and a sparkle and the buddy
/// shrinks away where it was. Generic: any creature kind, 2D or 3D, with a
/// background-task count gets buddies. Shared by the Apple Canvas and
/// RealityKit accents. Buddies are tasks, never extra residents or a second
/// count of child agents: subagents are wired satellites on a dashed ring
/// tilted the other way, while buddies orbit with no ring or wire. Only
/// geometry and opacity move; nothing pulses in brightness (DESIGN.md §10 rule 4).
///
/// Every offset is in body-radius units relative to the creature centre,
/// x toward screen right, y up, z toward the viewer.
enum BackgroundWorkPresentation {
    static let maxBuddies = 3
    /// Jiggle rate; the phase only advances while motion is allowed.
    static let radiansPerSecond: Float = 0.85
    /// One full orbit, seconds. The angular speed is constant.
    static let lapSeconds: Float = 12
    static let finishSeconds: Float = 1.4
    static let bubblesPerFinish = 3
    static let simmerPerBuddy = 2
    /// Belly radius, about a quarter of the creature's height with lid and fins.
    static let buddyRadius: Float = 0.18
    /// The orbit: half-width and half-height as seen (a circle viewed from a
    /// little above), a slight tilt the opposite way to the subagent ring
    /// (-0.28), and its centre a touch below the body centre so the far half
    /// stays under the name tag.
    static let orbitRadius: Float = 1.62
    static let orbitHeight: Float = 0.3
    static let orbitTilt: Float = 0.1
    static let orbitCenterY: Float = -0.12
    /// Size and opacity on the far side; the near side is a touch larger and opaque.
    static let farScale: Float = 0.86
    static let nearScale: Float = 1.08
    static let farOpacity: Float = 0.72
    /// How quickly the orbit catches up when its creature swims (per second),
    /// and how quickly buddies re-space when the count changes.
    static let followRate: Float = 2.5
    static let settleRate: Float = 3
    /// The name tag above a creature, in body radii: a finish never pops into it.
    static let tagHalfWidth: Float = 1.3
    static let tagBottom: Float = 0.55
    static let tagTop: Float = 1.7
    /// Smallest orbit half-width: the body's half width plus the jar and its fins.
    static let bodyClearance: Float = 1 + buddyRadius * 1.3

    /// Tasks beyond the jars are pearl moonlets: tiny clay beads on the same
    /// orbit, strung evenly through the gaps between the jars like beads on a
    /// necklace, one per task up to this cap (12 tasks drawn one to one); the
    /// label carries any count beyond it.
    static let maxPearls = 9
    static let pearlRadius: Float = buddyRadius / 3
    /// Most finishes in flight at once: one group's jars plus as many pearls.
    static let maxFinishes = maxBuddies * 2

    /// Smallest legible sizes on screen (points): below these a creature shows
    /// its task label without pearls, then without jars.
    static let minJarPoints: Float = 2.6
    static let minPearlPoints: Float = 1.5
    static func showsJars(bodyPixels r: Float) -> Bool { buddyRadius * farScale * r >= minJarPoints }
    static func showsPearls(bodyPixels r: Float) -> Bool { pearlRadius * farScale * r >= minPearlPoints }

    enum Axis { case horizontal, vertical }
    /// Holds an orbit centre (points) so the whole orbit, jars and their lids
    /// included, stays on the canvas; a canvas smaller than the orbit centres it.
    static func onCanvas(_ value: Float, body r: Float, extent: Float, axis: Axis) -> Float {
        let low: Float, high: Float
        switch axis {
        case .horizontal:
            low = (orbitRadius + buddyRadius * nearScale * 1.4) * r
            high = low
        case .vertical:
            // Screen y grows downward: the far half rises, the near half dips.
            low = (orbitCenterY + orbitHeight + 0.04 + buddyRadius * 2.2) * r
            high = (orbitHeight - orbitCenterY + 0.04 + buddyRadius * nearScale * 1.2) * r
        }
        guard extent > low + high else { return extent / 2 }
        return min(max(value, low), extent - high)
    }

    /// Pearl colours: sand blushed with coral, so a pearl reads warm and solid
    /// next to the cool, hollow air bubbles. Mixed once from tokens.
    static let pearlBody = mix(DesignTokens.Tide.s100, DesignTokens.Coral.s500, 0.3)
    static let pearlShade = mix(DesignTokens.Tide.s300, DesignTokens.Coral.s500, 0.45)
    private static func mix(_ a: Color, _ b: Color, _ t: Float) -> Color {
        let env = EnvironmentValues()
        let x = a.resolve(in: env), y = b.resolve(in: env)
        return Color(Color.Resolved(red: x.red + (y.red - x.red) * t, green: x.green + (y.green - x.green) * t,
                                    blue: x.blue + (y.blue - x.blue) * t, opacity: 1))
    }

    static func visibleCount(_ count: Int) -> Int { min(maxBuddies, max(0, count)) }
    static func pearlCount(_ count: Int) -> Int { min(maxPearls, max(0, count - maxBuddies)) }
    static func label(_ count: Int) -> String {
        "\(count) background task" + (count == 1 ? "" : "s")
    }
    /// Orbit angle for a jiggle phase: constant angular speed, one lap per `lapSeconds`.
    static func orbitAngle(_ phase: Float) -> Float { phase / radiansPerSecond * 2 * .pi / lapSeconds }

    /// Free water around a creature: the distance (body radii) to the nearest
    /// other creature centre on each side, within a vertical band.
    struct Room: Equatable {
        var left: Float = .infinity
        var right: Float = .infinity
        var nearest: Float { min(left, right) }
        /// Adds one neighbour at `offset` (body radii, relative to the owner).
        mutating func note(_ offset: SIMD2<Float>, band: Float = 2.5) {
            guard abs(offset.y) < band, abs(offset.x) > 0.01 else { return }
            if offset.x > 0 { right = min(right, offset.x) } else { left = min(left, -offset.x) }
        }
    }

    /// The orbit's half-width for the room around its owner. The orbit is
    /// centred on its owner, so ownership is never in doubt; with a neighbour
    /// close by it shrinks (and flattens with it) so buddies stay nearer their
    /// own creature, down to just clear of the body.
    static func reach(_ room: Room) -> Float {
        max(bodyClearance, min(orbitRadius, room.nearest * 0.5 - 0.1))
    }

    /// Evenly spaced slot `index` of `count`, radians.
    static func spacing(index: Int, count: Int) -> Float {
        Float(index) * 2 * .pi / Float(max(1, visibleCount(count)))
    }

    /// Pearl `index` of `pearls`, as an offset from jar 0: pearls fill the
    /// gaps between the jars round-robin and spread evenly within each gap.
    /// Pearls only exist with all jars out, so the gaps are equal.
    static func pearlSpacing(index: Int, pearls: Int) -> Float {
        let n = maxBuddies, gap = 2 * Float.pi / Float(n)
        let g = index % n, slot = index / n
        let inGap = pearls / n + (g < pearls % n ? 1 : 0)
        return Float(g) * gap + gap * Float(slot + 1) / Float(max(1, inGap) + 1)
    }

    /// Under Reduce Motion the orbit holds still with every buddy on the near
    /// side, spread across the front of the creature.
    static func stillAngle(index: Int, count: Int) -> Float {
        let n = Float(max(1, visibleCount(count)))
        return -.pi / 2 + (Float(index) - (n - 1) / 2) * 0.85
    }

    /// Pearls under Reduce Motion: strung across the same near arc as the jars.
    static func stillPearlAngle(index: Int, pearls: Int) -> Float {
        let p = Float(max(1, pearls))
        return -.pi / 2 + ((Float(index) + 0.5) / p - 0.5) * 2.2
    }

    /// The point on the orbit at angle `theta`. sin θ > 0 is the far half
    /// (behind the creature, z < 0), sin θ < 0 the near half.
    static func orbit(_ theta: Float, room: Room = Room()) -> SIMD3<Float> {
        let a = reach(room)
        let b = orbitHeight * a / orbitRadius
        let x0 = a * cos(theta), y0 = b * sin(theta)
        let c = cos(orbitTilt), s = sin(orbitTilt)
        return SIMD3(x0 * c - y0 * s, orbitCenterY + x0 * s + y0 * c, -a * sin(theta))
    }

    struct Buddy: Equatable {
        /// Belly centre.
        var center: SIMD3<Float>
        /// Belly radius in body radii, depth size included.
        var radius: Float
        /// Turn toward the direction of travel: +1 swimming toward screen
        /// right, -1 toward the left, passing quickly through 0 as it rounds a side.
        var facing: Float
        /// Lean along the orbit's slope, radians.
        var tilt: Float
        /// +1 nearest the viewer, -1 farthest (behind the creature).
        var depth: Float
        var opacity: Float
        /// Lid hop above its seat, in buddy radii.
        var lidLift: Float
        /// Fin beat 0…1 and tail swing, radians.
        var fin: Float
        var tail: Float
        var isBehind: Bool { depth < 0 }
    }

    /// Buddy `index` at orbit angle `theta`. `index` only staggers the jiggle,
    /// fins and tail so buddies never move in step.
    static func buddy(index: Int, theta: Float, phase: Float, room: Room = Room()) -> Buddy {
        let here = orbit(theta, room: room)
        let ahead = orbit(theta + 0.02, room: room)
        let dx = ahead.x - here.x, dy = ahead.y - here.y
        let depth = -sin(theta)
        let near = (depth + 1) / 2
        let i = Float(index)
        // Staggered little hops: the lid sits still most of the time.
        let hop = pow(max(0, sin(phase * 3.4 + i * 2.3)), 6)
        return Buddy(center: here, radius: buddyRadius * (farScale + (nearScale - farScale) * near),
                     facing: max(-1, min(1, depth * 4)),
                     tilt: max(-0.3, min(0.3, atan2(dy, abs(dx) + 1e-4))) * (dx >= 0 ? 1 : -1),
                     depth: depth, opacity: farOpacity + (1 - farOpacity) * near,
                     lidLift: hop * 0.18,
                     fin: abs(sin(phase * 6 + i)), tail: sin(phase * 7 + i * 1.7) * 0.45)
    }

    /// A pearl moonlet on the orbit: a tiny bead with no face, sized and
    /// faded by depth exactly like a jar.
    struct Pearl: Equatable {
        var center: SIMD3<Float>
        var radius: Float
        var depth: Float
        var opacity: Float
        var isBehind: Bool { depth < 0 }
    }

    static func pearl(theta: Float, room: Room = Room()) -> Pearl {
        let depth = -sin(theta)
        let near = (depth + 1) / 2
        return Pearl(center: orbit(theta, room: room),
                     radius: pearlRadius * (farScale + (nearScale - farScale) * near),
                     depth: depth, opacity: farOpacity + (1 - farOpacity) * near)
    }

    /// Moves a finish clear of its creature's name tag: a pop rises about
    /// three buddy radii above its centre (lid, spin and sparkle).
    static func clearOfTag(_ p: SIMD3<Float>) -> SIMD3<Float> {
        let top = p.y + buddyRadius * 3, bottom = p.y - buddyRadius
        guard abs(p.x) < tagHalfWidth + buddyRadius, top > tagBottom, bottom < tagTop else { return p }
        let side: Float = p.x < 0 ? -1 : 1
        return SIMD3(side * (tagHalfWidth + buddyRadius * 1.5), p.y, p.z)
    }

    struct Bubble: Equatable {
        var center: SIMD3<Float>
        var radius: Float
        var opacity: Float
    }

    /// The jar mouth, where bubbles leave.
    static func mouth(_ buddy: Buddy) -> SIMD3<Float> { buddy.center + SIMD3(0, buddy.radius * 1.35, 0.02) }

    /// Simmer bubble `k` of a running buddy: it rises from the mouth and fades
    /// before the next leaves. `slot` staggers buddies.
    static func simmer(_ buddy: Buddy, slot: Int, k: Int, phase: Float) -> Bubble {
        let raw = phase * 0.45 + Float(slot) * 0.37 + Float(k) * 0.5
        let t = raw - floor(raw)
        return Bubble(center: mouth(buddy) + SIMD3(sin(t * 6 + Float(slot)) * 0.03, t * 0.4, 0),
                      radius: 0.022 + 0.012 * Float(k),
                      opacity: (1 - t) * 0.8 * buddy.opacity)
    }

    /// One finished buddy, `age` seconds after its count dropped.
    struct FinishPose: Equatable {
        /// Buddy scale, 1 → 0, and its opacity.
        var scale: Float
        var opacity: Float
        /// Lid offset above its seat (buddy radii), spin (radians) and opacity.
        var lidLift: Float
        var lidSpin: Float
        var lidOpacity: Float
        /// Sparkle reach (buddy radii) and opacity.
        var sparkle: Float
        var sparkleOpacity: Float
    }

    static func finish(age: Float) -> FinishPose? {
        guard age >= 0, age < finishSeconds else { return nil }
        let p = age / finishSeconds
        let pop = min(1, p * 2.5)
        let fade = max(0, min(1, (p - 0.35) / 0.65))
        return FinishPose(scale: 1 - fade * fade, opacity: 1 - fade,
                          lidLift: (1 - (1 - pop) * (1 - pop)) * 1.6, lidSpin: pop * .pi * 1.5,
                          lidOpacity: max(0, 1 - p * 1.6),
                          sparkle: 0.6 + pop * 0.9, sparkleOpacity: max(0, 1 - p * 2))
    }

    /// Puff bubble `k` of a finish: it rises once from the mouth and fades.
    static func puff(mouth: SIMD3<Float>, age: Float, k: Int) -> Bubble? {
        guard age >= 0, age < finishSeconds else { return nil }
        let progress = age / finishSeconds
        let lift = age * (0.7 + 0.25 * Float(k))
        let wobble = sin(age * 5 + Float(k) * 2) * 0.05
        return Bubble(center: mouth + SIMD3(wobble + (Float(k) - 1) * 0.07, lift, 0.02),
                      radius: 0.035 + 0.015 * Float(k % 2) + 0.02 * progress,
                      opacity: 1 - progress)
    }
}

/// Per-creature buddy memory: the last explicit task count, where the orbit
/// is centred (it lags the creature), each buddy's spacing on the orbit, the
/// room around the owner and the finishes still playing.
struct BackgroundBrood: Equatable {
    typealias P = BackgroundWorkPresentation
    /// A finish plays where its buddy was, not with the creature: `base` is the
    /// followed position (caller's coordinates) when the count dropped.
    struct Finish: Equatable {
        /// The jar that leaves; for a pearl, only its centre, radius, depth
        /// and opacity matter.
        var buddy: P.Buddy
        var base: SIMD2<Float>
        var age: Float
        /// A pearl moonlet's finish: a small sparkle pop, no lid or puff.
        var isPearl = false
    }
    /// Last explicit count from the producer; nil until one arrives.
    private(set) var known: Int?
    private(set) var working = false
    private(set) var finishes: [Finish] = []
    /// The orbit centre: it lags the creature when it swims.
    private(set) var follow: SIMD2<Float>?
    /// Free water around the owner, from the last advance.
    private(set) var room = P.Room()
    /// Reduce Motion: the orbit holds still on the near side.
    private(set) var still = false
    /// Each buddy's angular offset on the orbit: it eases toward even spacing
    /// when the count changes, so buddies glide apart or together. Sized once.
    /// Fixed-size vectors, not arrays: the per-frame easing never touches the heap.
    private var offsets = SIMD4<Float>(repeating: 0)
    /// Each pearl's offset from jar 0, easing the same way.
    private var pearlOffsets = SIMD16<Float>(repeating: 0)
    private(set) var hasSettled = false

    /// Buddies to show: only a working creature has them out.
    var count: Int { working ? known ?? 0 : 0 }
    var isEmpty: Bool { count == 0 && finishes.isEmpty }

    /// Offset of the orbit centre from the creature, in caller coordinates.
    func lag(from position: SIMD2<Float>) -> SIMD2<Float> { (follow ?? position) - position }

    /// Orbit angle of buddy `index` at `phase`.
    func angle(index: Int, phase: Float) -> Float {
        if still { return P.stillAngle(index: index, count: count) }
        let offset = hasSettled && index < P.maxBuddies ? offsets[index] : P.spacing(index: index, count: count)
        return P.orbitAngle(phase) + offset
    }

    /// Buddy `index` as drawn.
    func buddy(index: Int, phase: Float) -> P.Buddy {
        P.buddy(index: index, theta: angle(index: index, phase: phase), phase: phase, room: room)
    }

    /// Pearl moonlets to show: tasks beyond the jars, capped.
    var pearls: Int { P.pearlCount(count) }

    /// Orbit angle of pearl `index` at `phase`: it turns with the jars.
    func pearlAngle(index: Int, phase: Float) -> Float {
        if still { return P.stillPearlAngle(index: index, pearls: pearls) }
        let offset = hasSettled && index < P.maxPearls ? pearlOffsets[index] : P.pearlSpacing(index: index, pearls: pearls)
        return P.orbitAngle(phase) + (hasSettled ? offsets[0] : 0) + offset
    }

    func pearl(index: Int, phase: Float) -> P.Pearl {
        P.pearl(theta: pearlAngle(index: index, phase: phase), room: room)
    }

    /// Records one snapshot. `explicit` is the producer's count; nil means
    /// unknown (a daemon restart, a compacted session, a snapshot without the
    /// field) and is never read as zero. A buddy finishes only on an explicit
    /// lower count, and only while buddies were showing. The last task
    /// finishing usually turns the creature idle in the same snapshot; an
    /// explicit zero still finishes them then. Leaving the working state with
    /// tasks remaining (an approval prompt, an error) hides the buddies
    /// without finishing them. Nothing finishes under Reduce Motion, where the
    /// animation could never play out.
    mutating func observe(explicit: Int?, working nowWorking: Bool, position: SIMD2<Float>, phase: Float, animate: Bool) {
        let shown = count
        let previous = known ?? 0
        if let explicit {
            known = max(0, explicit)
        } else if !nowWorking {
            // An unknown count is retained only while the creature works.
            known = nil
        }
        working = nowWorking
        still = !animate
        if !animate { finishes.removeAll(); return }
        guard let now = known, explicit != nil, now < previous, shown > 0, nowWorking || now == 0 else { return }
        // Only what visibly leaves pops, from the end: pearls go first, the
        // last pearl with a small sparkle, and jars only once no pearl
        // remains. A drop that stays above every cap (20 → 19) changes the
        // label alone.
        let base = follow ?? position
        let firstPearl = nowWorking ? P.pearlCount(now) : 0
        for index in (firstPearl..<P.pearlCount(shown)).reversed() {
            let theta = P.orbitAngle(phase) + (hasSettled ? offsets[0] + pearlOffsets[index] : P.pearlSpacing(index: index, pearls: P.pearlCount(shown)))
            let pearl = P.pearl(theta: theta, room: room)
            var bead = P.buddy(index: index, theta: theta, phase: phase, room: room)
            bead.center = pearl.center
            bead.radius = pearl.radius
            finishes.append(Finish(buddy: bead, base: base, age: 0, isPearl: true))
        }
        let first = nowWorking ? P.visibleCount(now) : 0
        for index in first..<P.visibleCount(shown) {
            let theta = P.orbitAngle(phase) + (hasSettled ? offsets[index] : P.spacing(index: index, count: shown))
            finishes.append(Finish(buddy: P.buddy(index: index, theta: theta, phase: phase, room: room), base: base, age: 0))
        }
        // Bounded: the oldest (pearls first) give way, so jars always play.
        if finishes.count > P.maxFinishes {
            finishes.removeFirst(finishes.count - P.maxFinishes)
        }
    }

    /// Advances the orbit centre, the spacing and finish ages. Without time
    /// (Reduce Motion, a paused scene, the first frame) spacing snaps in place.
    mutating func advance(dt: Float, position: SIMD2<Float>, room: P.Room, phase: Float) {
        self.room = room
        let blend: Float = dt <= 0 || !hasSettled ? 1 : 1 - exp(-dt * P.settleRate)
        let n = count, p = pearls
        for index in 0..<P.maxBuddies {
            // Shortest way round, so re-spacing never sends a buddy the long way.
            offsets[index] += remainder(P.spacing(index: index, count: n) - offsets[index], 2 * .pi) * blend
        }
        for index in 0..<P.maxPearls {
            pearlOffsets[index] += remainder(P.pearlSpacing(index: index, pearls: p) - pearlOffsets[index], 2 * .pi) * blend
        }
        hasSettled = true
        guard dt > 0, let current = follow else { follow = position; return }
        follow = current + (position - current) * (1 - exp(-dt * P.followRate))
        guard !finishes.isEmpty else { return }
        for index in finishes.indices { finishes[index].age += dt }
        finishes.removeAll { $0.age >= P.finishSeconds }
    }
}


/// A presentation projection of canonical live residents, never inferred providers.
struct AquariumResident: Equatable {
    enum Activity: String { case idle = "IDLE", working = "WORKING", waiting = "WAITING", error = "ERROR" }
    let id: String
    let kind: String
    let title: String
    let activity: Activity
    var helpers: Int = 0
    var backgroundTasks: Int = 0
    var ciWaitLabel: String? = nil
    var ciWait: CiWaitStatus? = nil
    var observation: String? = nil

    static func foreground(_ items: [Self], focusedID: String?) -> [Self] {
        func priority(_ item: Self) -> Int {
            if item.id == focusedID || (item.id == "crayfish" && focusedID == "openclaw-gateway") { return 0 }
            if item.activity == .waiting { return 1 }
            if item.ciWait?.agentWaiting == true || item.ciWait?.phase == "failed" { return 2 }
            if item.activity == .working { return 3 }
            return 4
        }
        return Array(items.sorted {
            let a = priority($0), b = priority($1)
            if a != b { return a < b }
            if a == 2 {
                let first = $0.ciWait?.openedAt ?? 0, second = $1.ciWait?.openedAt ?? 0
                if first != second { return first < second }
            }
            return $0.id < $1.id
        }.prefix(TerrariumRules.nativeResidentLimit))
    }

    static func project(_ state: TerrariumState) -> [Self] {
        var items: [Self] = state.creatures.map {
            Self(id: $0.id, kind: "claudecode", title: $0.projectName ?? "Claude", activity: $0.state == .asking ? .waiting : $0.state == .working ? .working : .idle, helpers: $0.subagentActivity.activeCount)
        }
        items += state.cloudCreatures.filter { $0.state != .dormant }.map {
            Self(id: $0.id, kind: "codex", title: ($0.projectName ?? "Codex") + ($0.groupSize > 1 ? " ×\($0.groupSize)" : ""), activity: $0.state == .waiting ? .waiting : $0.state == .pulsing ? .working : .idle, helpers: $0.subagentActivity.activeCount)
        }
        items += state.opencodeCreatures.filter { $0.state != .dormant }.map {
            Self(id: $0.id, kind: "opencode", title: $0.projectName ?? "OpenCode", activity: $0.state == .waiting ? .waiting : $0.state == .pulsing ? .working : .idle, helpers: $0.subagentActivity.activeCount)
        }
        items += state.antigravityCreatures.map {
            Self(id: $0.id, kind: "antigravity", title: $0.projectName ?? "Antigravity", activity: $0.state == .asking ? .waiting : $0.state == .working ? .working : .idle, helpers: $0.subagentActivity.activeCount)
        }
        items += state.kiroCreatures.map {
            Self(id: $0.id, kind: "kiro", title: $0.projectName ?? "Kiro", activity: $0.state == .asking ? .waiting : $0.state == .working ? .working : .idle, helpers: $0.subagentActivity.activeCount)
        }
        items += state.hermesCreatures.map {
            Self(id: $0.id, kind: "hermes", title: $0.projectName ?? "Hermes",
                 activity: Activity(rawValue: $0.activity.rawValue.uppercased()) ?? .idle,
                 helpers: $0.subagentActivity.activeCount)
        }
        if state.crayfishVisible {
            items.append(Self(id: "crayfish", kind: "openclaw", title: "OpenClaw", activity: state.crayfishState == .sick ? .error : state.crayfishState == .waiting ? .waiting : state.crayfishState == .routing ? .working : .idle))
        }
        return items.map { item in
            var copy = item
            copy.backgroundTasks = item.activity == .working ? state.backgroundTaskCounts[item.id] ?? 0 : 0
            copy.ciWaitLabel = state.ciWaitLabels[item.id]
            copy.ciWait = state.ciWaits[item.id]
            return copy
        }.sorted { $0.id < $1.id }
    }
}

@available(iOS 18.0, macOS 15.0, *)
@MainActor
final class AquariumResidents {
    let root = Entity()
    private var ciTemplate: Entity?
    private var ciMotions: [String: CiCompanionMotion] = [:]
    var ciClock: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    func loadCiCompanion(_ library: Entity) {
        let imported = library.findEntity(named: "ci_companion") ?? library
        let template = imported.clone(recursive: true)
        template.transform = Transform(matrix: imported.transformMatrix(relativeTo: nil))
        ciTemplate = template
    }
    private var templates: [String: Entity] = [:]
    var assistants: [DeckAssistant] = []
    private var swimmerTemplates: [String: Entity] = [:]
    private var swimmers: [String: PersonalSwimmer.Rig] = [:]
    private var swimmerHabitats: [String: PersonalHabitat] = [:]
    private var swimmerMotions: [String: PersonalHabitatMotion] = [:]
    private var retiringSwimmerIDs = Set<String>()

    private func model(for item: AquariumResident) -> Entity? {
        guard item.observation != nil else { return templates[item.kind] }
        if let cached = swimmerTemplates[item.kind] { return cached }
        let model = PersonalSwimmer.make(item.kind)
        swimmerTemplates[item.kind] = model
        templateHalfWidths[item.kind] = model.visualBounds(relativeTo: nil).extents.x / 2
        return model
    }

    private var substrateTemplate: Entity?
    private(set) var residents: [String: Entity] = [:]
    /// What each tag and activity cue was last built from (read by tests).
    private(set) var descriptors: [AquariumResident] = []
    private var slotOrder: [String] = []
    private var targets: [String: SIMD3<Float>] = [:]
    private struct Motion {
        var phase: Float
        var effort: Float = 0
        var attention: Float = 0
        var fatigue: Float = 0
    }
    private var motions: [String: Motion] = [:]
    private(set) var presentedCount = 0
    private var lastState:TerrariumState?
    private var retiringShellIDs=Set<String>()
    #if AGENTDECK_DOT_PREVIEW
    private let dotTemplate = DotAquariumResident()
    private var dotSnapshot: DotSurfaceSnapshot?
    private var dotPhase: Int?
    var dotNow: () -> Int = { Int(Date().timeIntervalSince1970 * 1000) }
    func syncDot(_ snapshot: DotSurfaceSnapshot?) {
        let changed = snapshot?.appearance != dotSnapshot?.appearance
        dotSnapshot = snapshot
        dotTemplate.sync(snapshot, now: dotNow())
        templates["dot"] = dotTemplate.root
        footHeights["dot"] = Float(DotHabitatRules.pearlRadius); templateHalfWidths["dot"] = Float(DotHabitatRules.pearlRadius)
        if changed, let body = residents["habitat:dot"]?.findEntity(named: "body") {
            for child in Array(body.children) { child.removeFromParent() }
            body.addChild(dotTemplate.root.clone(recursive: true));body.generateCollisionShapes(recursive: true)
        }
    }
    private var dotIsOut: Bool { dotSnapshot?.inhabitsHabitat(at: dotNow()) == true }
    #endif
    private var hermesShellTemplate: Entity?
    func loadHermesShell(_ template: Entity) { hermesShellTemplate = template }

    private var sharedOpening:Float=0
    private var sharedSupport: Entity?
    private var shellTraffic = SharedShellTraffic()
    private var hermesSwims: [String: HermesSwim] = [:]
    private var hermesRigs: [String: HermesMermaid.Rig] = [:]

    func loadHermesTemplate(_ library: Entity) {
        guard let imported = library.findEntity(named: "resident_hermes") else { return }
        let template = imported.clone(recursive: true)
        template.transform = Transform(matrix: imported.transformMatrix(relativeTo: nil))
        guard HermesMermaid.Rig(template).isComplete else { return }
        templates["hermes"] = template
        footHeights["hermes"] = max(0, -template.visualBounds(relativeTo: nil).min.y)
    }
    private struct Joint {
        let entity: Entity
        let rest: Transform
    }
    private var joints: [String: [Joint]] = [:]
    private var supports: [String: Entity] = [:]
    private var footHeights: [String: Float] = [:]
    let shoal = AquariumShoal()
    private var time: Double = 0
    private var backgroundPhase: Float = 0
    private var broods: [String: BackgroundBrood] = [:]
    private var size: Float = 0.85
    var animate = true
    var labelsVisible = true {
        didSet {
            guard labelsVisible != oldValue else { return }
            for (id, entity) in residents {
                entity.findEntity(named: "label")?.isEnabled = labelsVisible && entity.findEntity(named: "body")?.isEnabled == true && labelDecisions[id]?.mode != .hidden
            }
        }
    }
    /// The scene camera, so tags can be placed in screen space (DESIGN.md §6.4).
    weak var camera: PerspectiveCamera?
    private var aspect: Float = 1.6
    private var labelDecisions: [String: ResidentLabelLayout.Decision] = [:]
    /// Tags draw in the resolved priority order, not RealityKit's depth order:
    /// one sort group with a post-pass depth write lets a rear awaiting tag
    /// paint over a nearer idle one.
    private let labelSortGroup = ModelSortGroup(depthPass: .postPass)
    private var labelDrawOrder: [String: Int] = [:]
    private var labelCompact: [String: Bool] = [:]

    func loadTemplates(_ library: Entity) {
        templates.removeAll()
        footHeights.removeAll()
        substrateTemplate = nil
        if let imported = library.findEntity(named: "aquarium_substrate") {
            let template = imported.clone(recursive: true)
            template.transform = Transform(matrix: imported.transformMatrix(relativeTo: nil))
            substrateTemplate = template
        }
        for kind in ["claudecode", "codex", "openclaw", "opencode", "antigravity", "kiro"] {
            if let imported = library.findEntity(named: "resident_" + kind) {
                let template = imported.clone(recursive: true)
                // USD stores Z-up → Y-up on an ancestor. Preserve that transform
                // when extracting a template, otherwise its face lies flat.
                template.transform = Transform(matrix: imported.transformMatrix(relativeTo: nil))
                templates[kind] = template
                footHeights[kind] = -template.visualBounds(relativeTo: nil).min.y
                templateHalfWidths[kind] = template.visualBounds(relativeTo: nil).extents.x / 2
            }
        }
    }

    var templateCount: Int { substrateTemplate == nil ? 0 : templates.count }

    func sync(_ state: TerrariumState, aspect: Float) {
        self.aspect = aspect
        focusedID = state.focusedSessionId
        lastState=state
        var all = AquariumResident.project(state) + AquariumResident.swimmers(assistants)
        #if AGENTDECK_DOT_PREVIEW
        let code = dotSnapshot?.phase(at: dotNow()) ?? 1
        dotPhase = code
        let returning = animate && (hermesSwims["habitat:dot"].map { $0.shellOpen > 0 || $0.emergence > 0 } ?? false)
        if dotSnapshot?.configured == true || returning {
            all.append(AquariumResident(id: "habitat:dot", kind: "dot", title: code == 0 ? "Dot" : "Dot · " + DotAppearanceRules.compactLabels[code],
                activity: code == 2 ? .working : code == 3 ? .waiting : code == 5 ? .error : .idle))
        }
        #endif
        let incomingIDs=Set(all.map(\.id))
        retiringShellIDs = animate ? Set(descriptors.filter { Self.hasShell($0.kind) && !incomingIDs.contains($0.id) && (hermesSwims[$0.id]?.shellOpen ?? 0)>0 }.map(\.id)) : []
        retiringSwimmerIDs = animate ? Set(descriptors.filter { $0.observation != nil && !incomingIDs.contains($0.id) && (swimmerMotions[$0.id]?.emergence ?? 0) > 0 }.map(\.id)) : []
        all += descriptors.filter { retiringShellIDs.contains($0.id) || retiringSwimmerIDs.contains($0.id) }.map { item in
            AquariumResident(id:item.id,kind:item.kind,title:item.title,activity:.idle,observation:item.observation)
        }
        presentedCount = all.count
        var next = AquariumResident.foreground(all, focusedID: state.focusedSessionId)
        // The brood owns the shown task count: it reads the raw count (nil is
        // unknown, never zero) and retains it, so the activity bars and the tag
        // follow what the buddies show instead of the snapshot's missing field.
        for index in next.indices {
            let item = next[index]
            let position = residents[item.id]?.position ?? .zero
            if broods[item.id] == nil { broods[item.id] = BackgroundBrood() }
            broods[item.id, default: BackgroundBrood()].observe(explicit: state.backgroundTaskCounts[item.id], working: item.activity == .working,
                                     position: SIMD2(position.x, position.y), phase: backgroundPhase, animate: animate)
            next[index].backgroundTasks = broods[item.id]?.count ?? 0
        }
        let ids = Set(next.map(\.id))
        for id in Array(residents.keys) where !ids.contains(id) {
            residents.removeValue(forKey: id)?.removeFromParent()
            targets.removeValue(forKey: id)
            labelDecisions.removeValue(forKey: id)
            labelDrawOrder.removeValue(forKey: id)
            labelCompact.removeValue(forKey: id)
            motions.removeValue(forKey: id)
            ciMotions.removeValue(forKey: id)
            hermesSwims.removeValue(forKey: id)
            hermesRigs.removeValue(forKey: id)
            swimmers.removeValue(forKey: id)
            swimmerHabitats.removeValue(forKey: id)
            swimmerMotions.removeValue(forKey: id)
            joints.removeValue(forKey: id)
            supports.removeValue(forKey: id)?.removeFromParent()
            broods.removeValue(forKey: id)
            broodRigs.removeValue(forKey: id)
            bodyReach.removeValue(forKey: id)
        }

        // Existing residents retain their relative order when sessions arrive or depart.
        let existing = slotOrder.filter(ids.contains)
        slotOrder = existing + next.map(\.id).filter { !existing.contains($0) }
        let bottomIDs = slotOrder.filter { id in next.contains { $0.id == id && (Self.isGrounded($0.kind) || Self.hasShell($0.kind)) } }
        let personalIDs = slotOrder.filter { id in next.contains { $0.id == id && $0.observation != nil } }
        let waterIDs = slotOrder.filter { !bottomIDs.contains($0) && !personalIDs.contains($0) }
        let waterLayout = Self.layout(count: waterIDs.count, aspect: aspect)
        let bottomLayout = Self.bottomLayout(count: bottomIDs.count, aspect: aspect)
        let shellIDs = bottomIDs.filter { id in next.contains { $0.id == id && Self.hasShell($0.kind) && $0.kind != "openclaw" } }
        let neighbours = bottomIDs.filter { id in next.contains { $0.id == id && (!Self.hasShell($0.kind) || $0.kind == "openclaw") } }
        let hasSharedHome = next.contains { Self.hasShell($0.kind) }
        for item in next {
            let onShell = Self.hasShell(item.kind) && item.kind != "openclaw"
            let grounded = Self.isGrounded(item.kind) || onShell
            if item.observation != nil {
                let peers = personalIDs.filter { pid in next.contains { $0.id == pid && $0.kind == item.kind } }
                let siblingIndex = peers.firstIndex(of: item.id) ?? 0
                let habitat = PersonalHabitat.slot(kind: item.kind, siblingIndex: siblingIndex, siblingCount: peers.count, aspect: aspect)
                swimmerHabitats[item.id] = habitat
                size = habitat.scale
                targets[item.id] = habitat.berth
            } else if grounded {
                let index = bottomIDs.firstIndex(of: item.id) ?? 0
                var surface = bottomLayout.positions[index]
                size = bottomLayout.size
                if onShell {
                    surface = Self.shellBerth(index: shellIDs.firstIndex(of: item.id) ?? 0, count: shellIDs.count, aspect: aspect)
                }
                if !onShell && hasSharedHome {
                    surface = Self.shellNeighbour(index: neighbours.firstIndex(of: item.id) ?? 0, count: neighbours.count, aspect: aspect)
                    // OpenClaw is a foreground resident berthed beside the shell.
                    // Fit its body and pedestal to the free slot together.
                    size = item.kind == "openclaw" ? bottomLayout.openClawSize : min(size, TerrariumRules.hermesHomeNeighbourSize)
                }
                targets[item.id] = surface + [0, (onShell ? ((footHeights[item.kind] ?? 0.7) + 0.10) * (item.kind == "hermes" ? Self.hermesScale : 1) : (footHeights[item.kind] ?? 0.43)) * size, onShell ? size * 0.35 : 0]
                // A broad, flat-topped substrate rock is fixed in habitat space.
                // It does not follow the resident's pacing or breathing.
                if !onShell && supports[item.id] == nil {
                    let support = makeSubstrate()
                    support.name = "substrate|" + item.id
                    root.addChild(support)
                    supports[item.id] = support
                }
                supports[item.id]?.position = [surface.x, 0, surface.z]
                let rock = supports[item.id]
                rock?.scale = hasSharedHome ? [max(TerrariumRules.hermesHomeNeighbourRockMinWidth, size * TerrariumRules.hermesHomeNeighbourRockWidth), surface.y, max(TerrariumRules.hermesHomeNeighbourRockMinDepth, size * TerrariumRules.hermesHomeNeighbourRockDepth)] : [max(0.65, size * 1.35), surface.y, max(0.55, size)]

            } else {
                let index = waterIDs.firstIndex(of: item.id) ?? 0
                size = waterLayout.size
                var position = waterLayout.positions[index]
                // Water residents occupy the clear region above the substrate.
                position.y += 0.5
                targets[item.id] = position
            }
            supports[item.id]?.isEnabled = true
            if residents[item.id] == nil, let template = model(for: item) {
                let resident = Entity()
                resident.name = item.observation == nil ? "session|" + item.id : item.id
                let body = Entity()
                body.addChild(template.clone(recursive: true))
                body.name = "body"
                resident.addChild(body)
                if item.observation != nil, let skin = body.children.first {
                    swimmers[item.id] = PersonalSwimmer.Rig(item.kind, body: skin)
                    let home = swimmerHabitats[item.id]?.home ?? targets[item.id]!
                    swimmerMotions[item.id] = PersonalHabitatMotion(id: item.id, kind: item.kind, home: home)
                    resident.components.set(CollisionComponent(shapes: [.generateSphere(radius: 0.49)]))
                } else {
                    body.generateCollisionShapes(recursive: true)
                }
                resident.components.set(InputTargetComponent())
                // Keep selection outside the silhouette: a rear glow can peek
                // through articulated limbs and look like broken geometry.
                let focus = Entity()
                focus.name = "focus"
                for side: Float in [-1, 1] {
                    let rail = ModelEntity(mesh: .generateBox(size: [TerrariumRules.nativeActivitySelectionWidth, TerrariumRules.nativeActivitySelectionHeight, 0.008]),
                        materials: [UnlitMaterial(color: nativeColor(TerrariumColors.tetraNeon), applyPostProcessToneMap: false)])
                    rail.position = [side * TerrariumRules.nativeActivitySelectionX, 0, 0.42]
                    focus.addChild(rail)
                }
                resident.addChild(focus)
                resident.addChild(makeActivityIndicator())
                let (brood, rig) = makeBackgroundWork()
                resident.addChild(brood)
                broodRigs[item.id] = rig
                bodyReach[item.id] = templateHalfWidths[item.kind] ?? Self.defaultBodyReach
                if Self.hasShell(item.kind) {
                    resident.position = shellHome(item,size:size * (item.kind == "hermes" ? Self.hermesScale : 1))
                } else if let habitat = swimmerHabitats[item.id] {
                    resident.position = animate ? habitat.home : habitat.berth
                } else {
                    resident.position = targets[item.id]!
                }
                root.addChild(resident)
                residents[item.id] = resident
                motions[item.id] = Motion(phase: Self.seed(item.id) * 6.28)
                func collect(_ node: Entity) -> [Joint] {
                    (node.name.hasPrefix("joint_") ? [Joint(entity: node, rest: node.transform)] : []) + node.children.flatMap { collect($0) }
                }
                joints[item.id] = collect(body)
                if Self.hasShell(item.kind) {
                    hermesSwims[item.id] = HermesSwim(id: item.id, position: resident.position)
                    if item.kind == "hermes" { hermesRigs[item.id] = HermesMermaid.Rig(body) }
                    if let swim = hermesSwims[item.id] {
                        HermesMermaid.poseHome(nil, body: body, swim: swim,footHeight:footHeights[item.kind] ?? 0)
                    }
                }
            }
            guard let resident = residents[item.id] else { continue }
            // Canonical state controls visibility immediately, even while paused.
            resident.findEntity(named: "activity")?.isEnabled = item.activity == .working && item.backgroundTasks == 0
            // First appearance snaps into even spacing on the real orbit, so a
            // spawn never glides in from a default pose.
            if !animate || broods[item.id]?.hasSettled == false {
                broods[item.id, default: BackgroundBrood()].advance(dt: 0, position: SIMD2(resident.position.x, resident.position.y),
                                         room: broodRoom(item.id, resident), phase: backgroundPhase)
            }
            updateBackgroundWork(resident, id: item.id)
            resident.scale = .init(repeating: size * (item.kind == "hermes" ? Self.hermesScale : 1))
            updateActivityAnchor(resident)
            if !animate {
                resident.position = targets[item.id]!
                if swimmers[item.id] != nil {
                    if let habitat = swimmerHabitats[item.id], var habitatMotion = swimmerMotions[item.id] {
                        habitatMotion.step(dt: 0, habitat: habitat, active: !retiringSwimmerIDs.contains(item.id), effort: 0,
                            attention: item.activity == .waiting ? 1 : 0, animate: false)
                        swimmerMotions[item.id] = habitatMotion
                        resident.position = habitatMotion.position
                        resident.findEntity(named: "body")?.isEnabled = habitatMotion.visible
                    }
                    resident.findEntity(named: "body")?.transform = Transform()
                    swimmers[item.id]?.pose(dt: 0, phase: 0, effort: 0,
                        attention: item.activity == .waiting ? 1 : 0, fatigue: item.activity == .error ? 1 : 0, dockScale: 1)
                }
                hermesSwims[item.id]?.relocate(resident.position)
                if var swim = hermesSwims[item.id] {
                    swim.step(0, home: shellHome(item,size:resident.scale.x), size:resident.scale.x,
                        activity: HermesSwim.Activity(rawValue: item.activity.rawValue.lowercased()) ?? .idle,
                        neighbours: [], aspect: aspect, shellActive: wantsOutside(item), berth: targets[item.id].map { $0 + SIMD3(0,0,item.kind == "openclaw" ? 0 : TerrariumRules.hermesHomeBerthFront) }, grounded:item.kind == "openclaw",aperture:sharedOpening)
                    hermesSwims[item.id] = swim
                    resident.position=swim.position
                    hermesRigs[item.id]?.pose(swim)
                    HermesMermaid.poseHome(nil,
                                           body: resident.findEntity(named: "body"), swim: swim,footHeight:footHeights[item.kind] ?? 0)
                }
            }
            if resident.findEntity(named: "label") == nil || descriptors.first(where: { $0.id == item.id }) != item {
                rebuildLabel(for: item, on: resident, compact: labelCompact[item.id] ?? false)
                resident.findEntity(named: "ci-cue")?.removeFromParent()
                if let wait = item.ciWait, item.activity != .waiting {
                    let mark = wait.phase == "passed" ? "✓" : wait.phase == "failed" ? "!" : "CI"
                    let mesh = MeshResource.generateText(mark, extrusionDepth: 0.002,
                        font: .init(name: "IBMPlexSans-Bold",size: 0.22) ?? .systemFont(ofSize: 0.22))
                    let cue = ModelEntity(mesh: mesh, materials: [UnlitMaterial(color: nativeColor(CiCompanionPresentation.color(wait)),applyPostProcessToneMap: false)])
                    cue.name = "ci-cue"
                    cue.position = [TerrariumRules.nativeActivityBarX,0,0.44]
                    resident.addChild(cue)
                }
            }
            if let wait = item.ciWait, item.activity != .waiting {
                var motion = ciMotions[item.id] ?? CiCompanionMotion(id:item.id)
                motion.update(wait,dt:0,now:ciClock())
                ciMotions[item.id] = motion
                if motion.visible(wait,now:ciClock()), resident.findEntity(named:"ci-companion") == nil, let ciTemplate {
                    let helper = Entity();helper.name="ci-companion"
                    helper.addChild(ciTemplate.clone(recursive:true));helper.scale = .init(repeating:TerrariumRules.ciCompanionNativeSize)
                    helper.generateCollisionShapes(recursive:true)
                    resident.addChild(helper)
                }
                resident.findEntity(named:"ci-companion")?.isEnabled = motion.visible(wait,now:ciClock())
                let angle = motion.angle
                resident.findEntity(named:"ci-companion")?.position = [cos(angle)*TerrariumRules.ciCompanionNativeRadiusX,
                    sin(angle)*TerrariumRules.ciCompanionNativeRadiusY,0.44+sin(angle)*TerrariumRules.ciCompanionNativeDepth]
            } else {
                resident.findEntity(named:"ci-companion")?.removeFromParent();ciMotions.removeValue(forKey:item.id)
            }
            resident.findEntity(named: "focus")?.isEnabled = state.focusedSessionId == item.id || (item.id == "crayfish" && state.focusedSessionId == "openclaw-gateway")
        }
        descriptors = next
        updateSharedShell()
        applyLabelLayout()
    }

    private var focusedID: String?

    private func rebuildLabel(for item: AquariumResident, on resident: Entity, compact: Bool) {
        resident.findEntity(named: "label")?.removeFromParent()
        let label = makeLabel(String(item.title.prefix(22)), activity: item.activity, helpers: item.helpers, backgroundTasks: item.backgroundTasks, compact: compact, ciWaitLabel: item.observation ?? item.ciWaitLabel, ciWait: item.ciWait)
        if item.observation != nil {
            label.position.y = Self.swimmerTagLift
            label.scale = [Self.swimmerTagWidth, 1, 1]
        }
        label.isEnabled = labelsVisible && resident.findEntity(named: "body")?.isEnabled == true && labelDecisions[item.id]?.mode != .hidden
        resident.addChild(label)
        labelCompact[item.id] = compact
        labelDecisions[item.id] = nil  // force opacity to be re-applied
    }

    /// Resident-local tag rects; must match `makeLabel`'s geometry.
    // Clear the rising star and both of Pickle’s hops. Keep a fixed width
    // under pressure so adjacent labels never pulse across each other.
    private static let swimmerTagLift: Float = 0.21
    private static let swimmerTagWidth: Float = 0.84
    private static let fullTagCorners: (min: SIMD2<Float>, max: SIMD2<Float>) = ([-1.025, 0.54], [1.025, 1.12])
    private static let compactTagCorners: (min: SIMD2<Float>, max: SIMD2<Float>) = ([-0.95, 0.56], [0.95, 0.84])

    /// Places every tag so none hides another resident (DESIGN.md §6.4).
    private func applyLabelLayout() {
        // Body and label retire together, including Reduced Motion and camera-less previews.
        for (id, resident) in residents {
            resident.findEntity(named: "label")?.isEnabled = labelsVisible && resident.findEntity(named: "body")?.isEnabled == true && labelDecisions[id]?.mode != .hidden
        }
        guard let camera else { return }
        let fov = camera.camera.fieldOfViewInDegrees * .pi / 180
        let f = 1 / tan(fov / 2)
        let near: Float = 0.1, far: Float = 100
        let projection = simd_float4x4(columns: (
            [f / max(aspect, 0.1), 0, 0, 0], [0, f, 0, 0],
            [0, 0, (far + near) / (near - far), -1], [0, 0, 2 * far * near / (near - far), 0]))
        let viewProjection = projection * camera.transformMatrix(relativeTo: nil).inverse
        func screenBox(_ points: [SIMD3<Float>]) -> ResidentLabelLayout.Box? {
            var box = ResidentLabelLayout.Box(left: .infinity, top: .infinity, right: -.infinity, bottom: -.infinity)
            for point in points {
                let clip = viewProjection * SIMD4<Float>(point, 1)
                guard clip.w > 0.0001 else { return nil }
                let x = clip.x / clip.w, y = -clip.y / clip.w
                box = .init(left: min(box.left, x), top: min(box.top, y), right: max(box.right, x), bottom: max(box.bottom, y))
            }
            return box
        }
        func tagBox(_ resident: Entity, _ corners: (min: SIMD2<Float>, max: SIMD2<Float>)) -> ResidentLabelLayout.Box? {
            let m = resident.transformMatrix(relativeTo: nil)
            let swimmer = resident.name.hasPrefix("assistant|")
            let z: Float = 0.40
            let local: [SIMD3<Float>] = [[corners.min.x, corners.min.y, z], [corners.max.x, corners.min.y, z],
                                         [corners.min.x, corners.max.y, z], [corners.max.x, corners.max.y, z]]
            return screenBox(local.map { point in
                var corner = point
                if swimmer {
                    corner.x *= Self.swimmerTagWidth
                    corner.y += Self.swimmerTagLift
                }
                let p = m * SIMD4<Float>(corner, 1)
                return SIMD3<Float>(p.x, p.y, p.z)
            })
        }
        var inputs: [ResidentLabelLayout.Input] = []
        for item in descriptors {
            guard let resident = residents[item.id], let body = resident.findEntity(named: "body") else { continue }
            guard body.isEnabled else { continue }
            let silhouette = body
            let bounds = silhouette.visualBounds(relativeTo: nil)
            let lo = bounds.min, hi = bounds.max
            guard let bodyBox = screenBox([[lo.x, lo.y, lo.z], [hi.x, lo.y, lo.z], [lo.x, hi.y, lo.z], [hi.x, hi.y, lo.z],
                                           [lo.x, lo.y, hi.z], [hi.x, lo.y, hi.z], [lo.x, hi.y, hi.z], [hi.x, hi.y, hi.z]]),
                  let full = tagBox(resident, Self.fullTagCorners), let compact = tagBox(resident, Self.compactTagCorners) else { continue }
            let focused = item.id == focusedID || (item.id == "crayfish" && focusedID == "openclaw-gateway")
            let rank: ResidentLabelLayout.Rank = focused ? .focused
                : item.activity == .waiting || item.activity == .error ? .awaiting
                : item.activity == .working ? .working : .idle
            inputs.append(.init(id: item.id, rank: rank, body: bodyBox, fullTag: full, compactTag: compact))
        }
        for (drawIndex, decision) in ResidentLabelLayout.resolve(inputs).enumerated() {
            guard let resident = residents[decision.id],
                  let item = descriptors.first(where: { $0.id == decision.id }) else { continue }
            let compact = decision.mode == .compact
            if labelCompact[decision.id] != compact && decision.mode != .hidden {
                rebuildLabel(for: item, on: resident, compact: compact)
            }
            guard labelDecisions[decision.id] != decision || labelDrawOrder[decision.id] != drawIndex,
                  let label = resident.findEntity(named: "label") else { continue }
            labelDecisions[decision.id] = decision
            labelDrawOrder[decision.id] = drawIndex
            label.isEnabled = labelsVisible && decision.mode != .hidden
            let working = item.activity == .working
            // Each part's opacity and its place in the priority order.
            let parts: [(name: String, opacity: Float)] = [
                ("backing", decision.backingOpacity),
                ("working-badge", decision.signalOpacity),
                ("title", decision.textOpacity),
                ("status", working ? decision.signalOpacity : decision.textOpacity),
            ]
            for (slot, part) in parts.enumerated() {
                guard let entity = label.findEntity(named: part.name) else { continue }
                entity.components.set(OpacityComponent(opacity: part.opacity))
                entity.components.set(ModelSortGroupComponent(group: labelSortGroup, order: Int32(drawIndex * parts.count + slot)))
            }
        }
    }

    func step(_ delta: Double) {
        if (!retiringShellIDs.isEmpty || !retiringSwimmerIDs.isEmpty), let lastState { sync(lastState, aspect: aspect) }
        #if AGENTDECK_DOT_PREVIEW
        let phase = dotSnapshot?.phase(at: dotNow()) ?? 1
        let hasReturningPearl = dotSnapshot?.configured != true && residents["habitat:dot"] != nil
        if (phase != dotPhase || hasReturningPearl), let lastState { sync(lastState, aspect: aspect) }
        #endif
        // Result lifetime is monotonic time, independent of animation/sleep.
        for item in descriptors {
            if let wait = item.ciWait, let motion = ciMotions[item.id] {
                residents[item.id]?.findEntity(named: "ci-companion")?.isEnabled = motion.visible(wait,now:ciClock())
            }
        }
        updateSharedShell(dt:Float(min(max(delta,0),0.05)))
        guard animate else { return }
        // Bound integration after occlusion/sleep; no wall-clock jump on resume.
        let dt = min(max(delta, 0), 1.0 / 20)
        time += dt
        backgroundPhase += Float(dt) * BackgroundWorkPresentation.radiansPerSecond
        let blend = Float(1 - exp(-dt * 3))
        var wakes: [AquariumShoal.WorkWake] = []
        let snapshot = residents.keys.sorted().compactMap { id in residents[id].map { (id, $0.position) } }
        let greetings = hermesSwims.keys.sorted().compactMap { id in hermesSwims[id].map { ($0.position, $0.greeting) } }
        shellTraffic.update(descriptors.filter { Self.hasShell($0.kind) }.compactMap { item in
            guard let swim=hermesSwims[item.id],let entity=residents[item.id] else { return nil }
            return .init(id:item.id,wantsOut:wantsOutside(item),emergence:swim.emergence,
                distance:simd_distance(swim.position,HermesSwim.mouth(home:shellHome(item,size:entity.scale.x),size:entity.scale.x))/max(0.1,entity.scale.x))
        })
        for item in descriptors {
            guard let entity = residents[item.id], var target = targets[item.id], var motion = motions[item.id] else { continue }
            if broods[item.id]?.isEmpty == false {
                broods[item.id, default: BackgroundBrood()].advance(dt: Float(dt), position: SIMD2(entity.position.x, entity.position.y),
                                         room: broodRoom(item.id, entity), phase: backgroundPhase)
            }
            updateBackgroundWork(entity, id: item.id)
            motion.effort += ((item.activity == .working ? 1 : 0) - motion.effort) * blend
            motion.attention += ((item.activity == .waiting ? 1 : 0) - motion.attention) * blend
            motion.fatigue += ((item.activity == .error ? 1 : 0) - motion.fatigue) * blend
            // Integrate phase rather than multiplying time by a state-dependent rate.
            // State transitions and changes in the roster must never snap a pose.
            let idle = TerrariumRules.nativeActivityIdleRate
            if item.observation != nil, let cycle = ExternalTaskArt.motion[item.kind] {
                let rate = 2000 * Float.pi / Float(cycle.period)
                motion.phase += Float(dt) * (idle + (rate - idle) * max(motion.effort, motion.attention))
            } else {
                motion.phase += Float(dt) * (idle + motion.effort * TerrariumRules.nativeActivityWorkRate)
            }
            if let wait = item.ciWait, var companion = ciMotions[item.id] {
                companion.update(wait,dt:Float(dt),now:ciClock());ciMotions[item.id] = companion
                if let helper=entity.findEntity(named:"ci-companion") {
                    helper.isEnabled=companion.visible(wait,now:ciClock())
                    let angle=companion.angle
                    helper.position=[cos(angle)*TerrariumRules.ciCompanionNativeRadiusX,
                        sin(angle)*TerrariumRules.ciCompanionNativeRadiusY,0.44+sin(angle)*TerrariumRules.ciCompanionNativeDepth]
                }
            }
            let phase = motion.phase
            motions[item.id] = motion
            // A short power stroke followed by a longer recovery. The same stroke
            // drives the pose and water disturbance, so fish react to visible action.
            let stroke = pow(max(0, sin(phase)), 6) * motion.effort
            let workSwing = sin(phase) * motion.effort
            var socialTurn: Float = 0
            var socialWave: Float = 0
            if item.activity == .idle && item.kind != "hermes" {
                for (position, greeting) in greetings {
                    let distance = simd_distance(position, entity.position)
                    let influence = greeting * max(0, 1 - distance / 2.5)
                    socialTurn += max(-1, min(1, position.x - entity.position.x)) * influence * 0.18
                    socialWave = max(socialWave, influence * 0.22)
                }
            }
            let grounded = Self.isGrounded(item.kind)
            let residentSize = entity.scale.x
            // Bottom dwellers pace horizontally with planted feet. No vertical
            // sine wave, spring settling, roll, or whole-body scale at contact.
            target.x += sin(phase * 0.5) * residentSize * (grounded ? motion.effort * TerrariumRules.nativeActivityGroundTravel : 0.18)
            if !grounded {
                target.x += workSwing * residentSize * TerrariumRules.nativeActivityWaterTravel
                target.z += sin(phase * 0.5) * 0.12 + stroke * residentSize * 0.24
            }
            if stroke > 0.001 && item.kind != "hermes" {
                wakes.append(.init(position: entity.position, strength: stroke, radius: max(1.2, residentSize * 2.8)))
            }
            if Self.hasShell(item.kind), var swim = hermesSwims[item.id] {
                swim.step(Float(dt), home: shellHome(item,size:residentSize), size: residentSize,
                    activity: HermesSwim.Activity(rawValue: item.activity.rawValue.lowercased()) ?? .idle,
                    neighbours: snapshot.filter { $0.0 != item.id }.map { $0.1 }, aspect: aspect, shellActive: shellTraffic.active(item.id,wantsOut:wantsOutside(item),emergence:swim.emergence), berth:targets[item.id].map { $0 + SIMD3(0,0,item.kind == "openclaw" ? 0 : TerrariumRules.hermesHomeBerthFront) }, grounded:item.kind == "openclaw",aperture:sharedOpening)
                hermesSwims[item.id] = swim
                entity.position = swim.position
                if let body = entity.findEntity(named: "body") {
                    let orientation = simd_quatf(angle: swim.yaw, axis: [0,1,0])
                        * simd_quatf(angle: swim.emergence < 1 || item.kind == "openclaw" ? 0 : swim.pitch, axis: [1,0,0])
                        * simd_quatf(angle: swim.emergence < 1 || item.kind == "openclaw" ? 0 : swim.roll, axis: [0,0,1])
                    body.orientation = simd_slerp(body.orientation, orientation, blend)
                }
                hermesRigs[item.id]?.pose(swim)
                HermesMermaid.poseHome(nil,
                                       body: entity.findEntity(named: "body"), swim: swim)
                if swim.effort > 0.01 {
                    wakes.append(.init(position: swim.position, strength: swim.effort * abs(swim.tail), radius: residentSize * 2))
                }
            } else if var habitatMotion = swimmerMotions[item.id], let habitat = swimmerHabitats[item.id] {
                let active = !retiringSwimmerIDs.contains(item.id)
                habitatMotion.step(dt: Float(dt), habitat: habitat, active: active,
                                   effort: motion.effort, attention: motion.attention, animate: animate)
                swimmerMotions[item.id] = habitatMotion
                entity.position = habitatMotion.position
                if let body = entity.findEntity(named: "body") {
                    body.isEnabled = habitatMotion.visible
                    let orientation = simd_quatf(angle: habitatMotion.yaw + socialTurn, axis: [0,1,0])
                    body.orientation = simd_slerp(body.orientation, orientation, blend)
                    body.scale = [1, 1, 1]
                }
                swimmers[item.id]?.pose(dt: Float(dt), phase: phase, effort: motion.effort,
                                        attention: motion.attention, fatigue: motion.fatigue,
                                        dockScale: habitatMotion.dockScale)
                if motion.effort > 0.15 && habitatMotion.visible {
                    wakes.append(.init(position: habitatMotion.position, strength: stroke * 0.65, radius: max(1.0, residentSize * 2.2)))
                }
            } else {
                entity.position += (target - entity.position) * blend
                if grounded { entity.position.y = target.y }
                if let body = entity.findEntity(named: "body") {
                    let yaw = sin(phase * 0.5) * (grounded ? motion.effort * TerrariumRules.nativeActivityGroundYaw : 0.20 + motion.effort * TerrariumRules.nativeActivityWorkYaw)
                    let orientation = simd_quatf(angle: yaw + socialTurn, axis: [0,1,0])
                        * simd_quatf(angle: grounded ? 0 : motion.fatigue * 0.16 + workSwing * TerrariumRules.nativeActivityWorkYaw, axis: [1,0,0])
                        * simd_quatf(angle: grounded ? 0 : -workSwing * TerrariumRules.nativeActivityWorkRoll, axis: [0,0,1])
                    body.orientation = simd_slerp(body.orientation, orientation, blend)
                    let breath = grounded ? Float(0) : sin(phase * 1.3) * 0.009 + workSwing * TerrariumRules.nativeActivityWorkBreath
                    body.scale = [1 + breath, 1 - breath * 0.6, 1 + breath]
                }
            }
            let limbEffort = item.kind == "openclaw" ? max(motion.effort, min(1, simd_length(hermesSwims[item.id]?.velocity ?? .zero) * 2)) : motion.effort
            for (index, pose) in (joints[item.id] ?? []).enumerated() {
                let joint = pose.entity
                let name = joint.name
                let side: Float = name.hasSuffix("_0") ? -1 : 1
                let wave = sin(phase * 2 + Float(index) * 1.8)
                joint.transform = pose.rest
                if name.hasPrefix("joint_foot") {
                    // Alternate original-foot steps; swing feet only rise above rest.
                    let number = Int(name.split(separator: "_").last ?? "0") ?? 0
                    let stride = sin(phase * 2 + Float(number % 2) * .pi)
                    joint.position.y += max(0, stride) * TerrariumRules.nativeActivityFootLift * limbEffort
                    joint.orientation = pose.rest.rotation * simd_quatf(angle: stride * 0.12 * limbEffort, axis: [0,1,0])
                } else {
                    let lift = motion.attention * 0.40 - motion.fatigue * 0.25 + socialWave
                    joint.orientation = pose.rest.rotation * simd_quatf(angle: side * (lift + wave * 0.025 + limbEffort * (0.20 + sin(phase) * 0.58)), axis: [0,0,1])
                }
            }
            if item.activity == .working, let indicator = entity.findEntity(named: "activity") {
                indicator.isEnabled = entity.findEntity(named: "body")?.isEnabled == true && item.backgroundTasks == 0
                updateActivityAnchor(entity)
                for (index, bar) in indicator.children.enumerated() {
                    bar.scale.y = TerrariumRules.nativeActivityBarMinimum + TerrariumRules.nativeActivityBarRange * (0.5 + 0.5 * sin(phase * TerrariumRules.nativeActivityBarRate + Float(index) * TerrariumRules.nativeActivityBarPhase))
                }
            }
            // Only awaiting attention pulses; other status colors stay steady.
            if let label = entity.findEntity(named: "label") {
                let pulse: Float = item.activity == .waiting ? 1 + sin(Float(time) * 2.5) * 0.035 : 1
                // Hermes swims larger; her tag keeps the shared text size
                if item.observation != nil {
                    label.scale = [Self.swimmerTagWidth, pulse, 1]
                } else {
                    label.scale = .init(repeating: pulse / (item.kind == "hermes" ? Self.hermesScale : 1))
                }
            }
        }
        shoal.step(dt, residents: residents.values.map { $0.position }, wakes: wakes)
        applyLabelLayout()
    }

    /// Slots are separated in camera projection, then unprojected to depth tiers.
    /// Merely changing world Z causes distant rows to overlap in screen space.
    static func layout(count: Int, aspect: Float) -> (positions: [SIMD3<Float>], size: Float) {
        guard count > 0 else { return ([], 0.85) }
        let width = min(6.2, max(1.6, 5.5 * aspect))
        // A panoramic tank can fit the four linked providers side by side.
        let columns = count == 4 && aspect >= 2 ? 4 :
            min(count, max(1, Int(ceil(sqrt(Float(count) * width / 3.5)))))
        let rows = (count + columns - 1) / columns
        let size = min(0.95, width / Float(columns) * 0.43, 2.9 / Float(rows) * 0.46)
        let positions = (0..<count).map { index -> SIMD3<Float> in
            let row = index / columns
            let rowCount = min(columns, count - row * columns)
            let x = (Float(index % columns) - Float(rowCount - 1) / 2) * width / Float(columns)
            let y: Float = rows == 1 ? 2.7 : 3.8 - Float(row) * 2.1 / Float(rows - 1)
            let z = Float((index + row) % 3) * 0.65 - 0.30
            let perspective = (14 - z) / 13
            return [x * perspective, 4.8 + (y - 4.8) * perspective, z]
        }
        return (positions, size)
    }

    /// Hermes is drawn larger than the other residents so her face and the
    /// Nous sticker on her laptop read at aquarium distance (2026-10-02).
    static let hermesScale: Float = 1.35
    /// The wide bivalve stays inside a bottom slot even with three Hermes homes.
    static let hermesShellScale: Float = 1.15

    private func shellHome(_ item:AquariumResident,size:Float)->SIMD3<Float> {
        [TerrariumRules.hermesHomeSharedX,TerrariumRules.hermesHomeSharedFloor + (footHeights[item.kind] ?? 0.7)*size + TerrariumRules.hermesHomeBasinClearance,TerrariumRules.hermesHomeSharedZ + size*0.35]
    }
    private func wantsOutside(_ item:AquariumResident)->Bool {
        if retiringShellIDs.contains(item.id) { return false }
        // Gateway availability, not a routing pulse, owns the resident lifetime.
        if item.kind == "openclaw" { return true }
        return shellActivity(for:item) ?? (item.activity == .working || item.activity == .waiting)
    }
    private func updateSharedShell(dt:Float=0) {
        let occupied = shellTraffic.owner != nil || descriptors.contains { item in
            guard Self.hasShell(item.kind) else { return false }
            let emergence = hermesSwims[item.id]?.emergence ?? 0
            return emergence < 1 && (wantsOutside(item) || emergence > 0)
        }
        if !animate { sharedOpening=0 }
        else { sharedOpening=occupied ? min(1,sharedOpening+dt*TerrariumRules.hermesHomeOpenRate) : max(0,sharedOpening-dt*TerrariumRules.hermesHomeCloseRate) }
        guard descriptors.contains(where:{Self.hasShell($0.kind)}) else { sharedSupport?.removeFromParent();sharedSupport=nil;return }
        if sharedSupport == nil {
            let support=Entity();support.name="shared-shell-home"
            let shell=HermesMermaid.makeShell(template:hermesShellTemplate)
            shell.position=[0,TerrariumRules.hermesHomeSharedFloor,0]
            shell.scale = .init(repeating:TerrariumRules.hermesHomeSharedSize)
            support.addChild(shell);root.addChild(support);sharedSupport=support
        }
        sharedSupport?.position=[TerrariumRules.hermesHomeSharedX,0,TerrariumRules.hermesHomeSharedZ]
        if let swim=hermesSwims.values.max(by:{$0.shellOpen<$1.shellOpen}) {
            HermesMermaid.poseHome(sharedSupport?.findEntity(named:"hermes-shell"),body:nil,swim:swim,opening:sharedOpening)
        }
    }

    static func hasShell(_ kind: String) -> Bool { kind == "hermes" || kind == "dot" || kind == "openclaw" }
    private func shellActivity(for item: AquariumResident) -> Bool? {
        #if AGENTDECK_DOT_PREVIEW
        if item.kind == "dot" { return dotIsOut }
        #endif
        return nil
    }

    static func isGrounded(_ kind: String) -> Bool {
        kind == "claudecode" || kind == "openclaw"
    }

    /// Floating berths do not inherit the row of an unrelated bottom dweller.
    static func shellBerth(index: Int, count: Int, aspect: Float) -> SIMD3<Float> {
        let width = min(TerrariumRules.hermesHomeNeighbourSceneMaxWidth, max(TerrariumRules.hermesHomeNeighbourSceneMinWidth, TerrariumRules.hermesHomeNeighbourSceneAspect * aspect))
        let lane = min(TerrariumRules.hermesHomeBerthLaneMaxX, max(TerrariumRules.hermesHomeBerthLaneMinX, width * TerrariumRules.hermesHomeBerthLaneWidthFraction))
        let side: Float = count > 1 && index % 2 == 0 ? -1 : 1
        return [side * lane, TerrariumRules.hermesHomeBerthFloor + Float(index / 2) * TerrariumRules.hermesHomeBerthRise,
                TerrariumRules.hermesHomeBerthZ - Float(index / 2) * TerrariumRules.hermesHomeBerthDepth]
    }

    /// The common doorway reserves the centre; bottom dwellers use the side lanes.
    static func shellNeighbour(index: Int, count: Int, aspect: Float) -> SIMD3<Float> {
        let width = min(TerrariumRules.hermesHomeNeighbourSceneMaxWidth, max(TerrariumRules.hermesHomeNeighbourSceneMinWidth, TerrariumRules.hermesHomeNeighbourSceneAspect * aspect))
        let lane = min(TerrariumRules.hermesHomeNeighbourLaneMaxX, max(TerrariumRules.hermesHomeNeighbourLaneMinX, width * TerrariumRules.hermesHomeNeighbourLaneWidthFraction))
        let side: Float = count > 1 && index % 2 == 0 ? -1 : 1
        return [side * lane, TerrariumRules.hermesHomeNeighbourFloor + Float(index / 2) * TerrariumRules.hermesHomeNeighbourRise,
                TerrariumRules.hermesHomeNeighbourZ - Float(index / 2) * TerrariumRules.hermesHomeNeighbourDepth]
    }

    static func bottomLayout(count: Int, aspect: Float) -> (positions: [SIMD3<Float>], size: Float, openClawSize: Float) {
        guard count > 0 else { return ([], 0.85, TerrariumRules.nativeOpenClawScale) }
        let width = min(TerrariumRules.nativeFloorMaxWidth, max(TerrariumRules.nativeFloorMinWidth, TerrariumRules.nativeFloorWidthPerAspect * aspect))
        let columns = min(count, max(1, Int(ceil(sqrt(Float(count) * width / TerrariumRules.nativeFloorColumnArea)))))
        let rows = (count + columns - 1) / columns
        let rise = min(0.48, 1.5 / Float(max(1, rows - 1)))
        let depth = min(1.4, 4 / Float(max(1, rows - 1)))
        let capacity = min(width / Float(columns) * TerrariumRules.nativeFloorCellScale, TerrariumRules.nativeFloorCrowdScale / sqrt(Float(count)))
        return ((0..<count).map { index in
            let row = index / columns
            let rowCount = min(columns, count - row * columns)
            return SIMD3<Float>((Float(index % columns) - Float(rowCount - 1) / 2) * width / Float(columns),
                                0.95 + Float(row) * rise, 1.0 - Float(row) * depth)
        }, min(0.85, capacity), min(TerrariumRules.nativeOpenClawScale, capacity))
    }

    private func makeSubstrate() -> Entity {
        // A wrapper preserves the exported Z-up conversion when the runtime
        // scales the shared shelf in the native scene's Y-up coordinates.
        let shelf = Entity()
        if let substrateTemplate { shelf.addChild(substrateTemplate.clone(recursive: true)) }
        return shelf
    }

    private static func seed(_ id: String) -> Float {
        let hash = id.utf8.reduce(UInt32(2166136261)) { ($0 ^ UInt32($1)) &* 16777619 }
        return Float(hash % 10000) / 10000
    }

    static func sessionID(for entity: Entity) -> String? {
        var current: Entity? = entity
        while let node = current {
            if node.name.hasPrefix("session|") { return String(node.name.dropFirst(8)) }
            if node.name.hasPrefix("substrate|") { return String(node.name.dropFirst(10)) }
            current = node.parent
        }
        return nil
    }

    /// Separate lookup for personal agent creatures so tapping a linked browser
    /// tab focuses it without ever treating the observation as a session target.
    static func assistantID(for entity: Entity) -> String? {
        var current: Entity? = entity
        while let node = current {
            if node.name.hasPrefix("assistant|") { return String(node.name.dropFirst(10)) }
            current = node.parent
        }
        return nil
    }

    /// A small equalizer beside (never behind) the body works for every provider.
    /// It remains visible in viewing mode and frozen under Reduce Motion.
    private func updateActivityAnchor(_ resident: Entity) {
        guard let body = resident.findEntity(named: "body"), let indicator = resident.findEntity(named: "activity") else { return }
        let edge = body.visualBounds(relativeTo: resident).max.x
        guard edge.isFinite else { return }
        indicator.position.x = edge + TerrariumRules.nativeActivityBarGap - TerrariumRules.nativeActivityBarX
    }

    private func makeActivityIndicator() -> Entity {
        let group = Entity()
        group.name = "activity"
        for index in 0..<Int(TerrariumRules.nativeActivityBarCount) {
            let bar = ModelEntity(mesh: .generateBox(size: [TerrariumRules.nativeActivityBarWidth, TerrariumRules.nativeActivityBarHeight, 0.012], cornerRadius: TerrariumRules.nativeActivityBarRadius),
                materials: [UnlitMaterial(color: nativeColor(DesignTokens.Tide.s50), applyPostProcessToneMap: false)])
            bar.position = [TerrariumRules.nativeActivityBarX + Float(index) * TerrariumRules.nativeActivityBarSpacing, TerrariumRules.nativeActivityBarY, 0.44]
            group.addChild(bar)
        }
        return group
    }

    /// One pooled jar buddy: its body, the lid that hops and spins, fins and tail.
    private struct BuddyRig {
        let root: Entity
        let lid: Entity
        let fins: [Entity]
        let tail: Entity
    }
    /// Pooled buddy entities per resident, cached so a frame never searches the tree.
    private struct BroodRig {
        let group: Entity
        let swimming: [BuddyRig]
        let finishing: [BuddyRig]
        let bubbles: [ModelEntity]
        /// Pearl moonlets on the orbit, and the pearls that are finishing.
        let pearls: [Entity]
        let pearlsFinishing: [Entity]
    }
    private var broodRigs: [String: BroodRig] = [:]
    /// A resident's half width in its own space, measured from its template:
    /// the body-radius unit for buddy placement, whatever the kind.
    private var bodyReach: [String: Float] = [:]
    private var templateHalfWidths: [String: Float] = [:]
    private static let defaultBodyReach: Float = 0.75
    private static let bubblePool = BackgroundWorkPresentation.maxBuddies * (2 + BackgroundWorkPresentation.bubblesPerFinish)

    private func makeBuddy(named name: String) -> BuddyRig {
        func clay(_ color: Color) -> SimpleMaterial { SimpleMaterial(color: nativeColor(color), roughness: 0.75, isMetallic: false) }
        func flat(_ color: Color) -> UnlitMaterial { UnlitMaterial(color: nativeColor(color), applyPostProcessToneMap: false) }
        let root = Entity()
        root.name = name
        let belly = ModelEntity(mesh: .generateSphere(radius: 1), materials: [clay(DesignTokens.Tide.s200)])
        belly.scale = [1, 0.9, 1]
        let belt = ModelEntity(mesh: .generateCylinder(height: 0.26, radius: 0.93), materials: [clay(DesignTokens.Tide.s300)])
        belt.position = [0, -0.42, 0]
        let neck = ModelEntity(mesh: .generateCylinder(height: 0.42, radius: 0.46), materials: [clay(DesignTokens.Tide.s200)])
        neck.position = [0, 0.95, 0]
        let rim = ModelEntity(mesh: .generateCylinder(height: 0.14, radius: 0.62), materials: [clay(DesignTokens.Tide.s300)])
        rim.position = [0, 1.2, 0]
        // The one cue of live work: a thin working-cyan band on the rim.
        let band = ModelEntity(mesh: .generateCylinder(height: 0.05, radius: 0.64), materials: [flat(DesignTokens.Session.working)])
        band.position = [0, 1.2, 0]
        for x: Float in [-0.32, 0.32] {
            let eye = ModelEntity(mesh: .generateSphere(radius: 0.1), materials: [flat(DesignTokens.Ink.s900)])
            eye.position = [x, 0.02, 0.9]
            eye.scale = [1, 1.2, 0.5]
            root.addChild(eye)
        }
        let fins = [Float(-1), 1].map { side -> Entity in
            let fin = ModelEntity(mesh: .generateSphere(radius: 1), materials: [clay(DesignTokens.Tide.s300)])
            fin.position = [side * 1.0, -0.15, 0]
            fin.scale = [0.32, 0.18, 0.08]
            return fin
        }
        let tail = ModelEntity(mesh: .generateSphere(radius: 1), materials: [clay(DesignTokens.Tide.s300)])
        tail.scale = [0.36, 0.24, 0.07]
        let lid = Entity()
        lid.name = "lid"
        let cap = ModelEntity(mesh: .generateCylinder(height: 0.14, radius: 0.58), materials: [clay(DesignTokens.Tide.s100)])
        let knob = ModelEntity(mesh: .generateSphere(radius: 0.15), materials: [clay(DesignTokens.Coral.s700)])
        knob.position = [0, 0.14, 0]
        lid.addChild(cap)
        lid.addChild(knob)
        for part in [belly, belt, neck, rim, band] + fins + [tail] { root.addChild(part) }
        root.addChild(lid)
        root.components.set(OpacityComponent(opacity: 1))
        return BuddyRig(root: root, lid: lid, fins: fins, tail: tail)
    }

    private static let yAxis = SIMD3<Float>(0, 1, 0)
    private static let zAxis = SIMD3<Float>(0, 0, 1)
    /// Writes an opacity only when it changes visibly: re-setting a component
    /// on every pooled entity every frame was the 3D path's main cost.
    private static func setOpacity(_ entity: Entity, _ value: Float) {
        if let current = entity.components[OpacityComponent.self]?.opacity, abs(current - value) < 0.01 { return }
        entity.components.set(OpacityComponent(opacity: value))
    }

    /// Pearl meshes are generated once and shared by every resident's pool.
    private static let pearlMesh = MeshResource.generateSphere(radius: 1)
    private static let pearlGlintMesh = MeshResource.generateSphere(radius: 0.3)

    /// One pooled pearl moonlet: a warm clay bead with a nacre glint. The
    /// deeper warm base keeps it peach, not white, under the scene's light.
    private func makePearl(named name: String) -> Entity {
        let root = Entity()
        root.name = name
        let bead = ModelEntity(mesh: Self.pearlMesh,
                               materials: [SimpleMaterial(color: nativeColor(BackgroundWorkPresentation.pearlShade), roughness: 0.45, isMetallic: false)])
        let glint = ModelEntity(mesh: Self.pearlGlintMesh,
                                materials: [UnlitMaterial(color: nativeColor(DesignTokens.Tide.s50), applyPostProcessToneMap: false)])
        glint.position = [-0.42, 0.42, 0.72]
        root.addChild(bead)
        root.addChild(glint)
        root.components.set(OpacityComponent(opacity: 1))
        return root
    }

    private func makeBackgroundWork() -> (Entity, BroodRig) {
        let group = Entity()
        group.name = "background-work"
        // Allocate a fixed pool once; frame updates only move and scale existing entities.
        let swimming = (0..<BackgroundWorkPresentation.maxBuddies).map { makeBuddy(named: "background-buddy-\($0)") }
        let finishing = (0..<BackgroundWorkPresentation.maxBuddies).map { makeBuddy(named: "background-finish-\($0)") }
        let bubbles = (0..<Self.bubblePool).map { index -> ModelEntity in
            var material = UnlitMaterial(color: nativeColor(DesignTokens.Tide.s50), applyPostProcessToneMap: false)
            material.blending = .transparent(opacity: .init(floatLiteral: 0.5))
            let bubble = ModelEntity(mesh: .generateSphere(radius: 1), materials: [material])
            bubble.name = "background-bubble-\(index)"
            bubble.components.set(OpacityComponent(opacity: 1))
            return bubble
        }
        let pearls = (0..<BackgroundWorkPresentation.maxPearls).map { makePearl(named: "background-pearl-\($0)") }
        let pearlsFinishing = (0..<BackgroundWorkPresentation.maxFinishes).map { makePearl(named: "background-pearl-finish-\($0)") }
        for entity in swimming.map(\.root) + finishing.map(\.root) + bubbles + pearls + pearlsFinishing { group.addChild(entity) }
        return (group, BroodRig(group: group, swimming: swimming, finishing: finishing, bubbles: bubbles,
                                pearls: pearls, pearlsFinishing: pearlsFinishing))
    }

    /// Free water around a resident, in its body radii: a close neighbour
    /// shrinks its buddies' orbit. Iterates in place, no allocation.
    private func broodRoom(_ id: String, _ entity: Entity) -> BackgroundWorkPresentation.Room {
        var room = BackgroundWorkPresentation.Room()
        let unit = max(0.001, (bodyReach[id] ?? Self.defaultBodyReach) * entity.scale.x)
        for (other, neighbour) in residents where other != id {
            room.note(SIMD2((neighbour.position.x - entity.position.x) / unit, (neighbour.position.y - entity.position.y) / unit))
        }
        return room
    }

    /// Positions the pooled buddies from the shared maths, for any resident
    /// kind. Pure placement: the count, follow point and finishes are owned
    /// by `broods`, updated in `sync` and `step`.
    private func updateBackgroundWork(_ resident: Entity, id: String) {
        guard let rig = broodRigs[id] else { return }
        guard let brood = broods[id], !brood.isEmpty else { rig.group.isEnabled = false; return }
        rig.group.isEnabled = true
        typealias P = BackgroundWorkPresentation
        let phase = backgroundPhase
        let r = max(0.001, bodyReach[id] ?? Self.defaultBodyReach)
        let current = SIMD2<Float>(resident.position.x, resident.position.y)
        let scale = max(0.001, resident.scale.x)
        let lag2 = brood.lag(from: current) / scale
        let lag = SIMD3<Float>(lag2.x, lag2.y, 0)
        // Native residents stand on a support: lifting the orbit keeps buddies off its rim.
        func place(_ p: SIMD3<Float>) -> SIMD3<Float> { SIMD3(p.x * r, (p.y + 0.32) * r, p.z * r + 0.12) }
        func pose(_ rig: BuddyRig, _ buddy: P.Buddy, at position: SIMD3<Float>, finish: P.FinishPose?, lidLift: Float) {
            let size = buddy.radius * r * (finish?.scale ?? 1)
            rig.root.position = position
            rig.root.scale = .init(repeating: max(0.0001, size))
            // Turn toward the direction of travel and lean into climbs and dives.
            rig.root.orientation = simd_quatf(angle: buddy.facing * 0.55, axis: Self.yAxis) * simd_quatf(angle: buddy.tilt, axis: Self.zAxis)
            Self.setOpacity(rig.root, (finish?.opacity ?? 1) * buddy.opacity)
            rig.lid.position = SIMD3(0, 1.34 + (finish?.lidLift ?? lidLift), 0)
            rig.lid.orientation = simd_quatf(angle: finish?.lidSpin ?? 0, axis: Self.zAxis)
            rig.lid.isEnabled = (finish?.lidOpacity ?? 1) > 0.05
            let beat = 0.2 + buddy.fin * 0.5
            rig.fins[0].orientation = simd_quatf(angle: -beat, axis: Self.zAxis)
            rig.fins[1].orientation = simd_quatf(angle: beat, axis: Self.zAxis)
            rig.tail.position = SIMD3(-buddy.facing * 1.02, -0.22, 0)
            rig.tail.orientation = simd_quatf(angle: buddy.tail, axis: Self.yAxis)
        }
        let shown = P.visibleCount(brood.count)
        for index in rig.swimming.indices {
            let buddyRig = rig.swimming[index]
            buddyRig.root.isEnabled = index < shown
            guard index < shown else { continue }
            let buddy = brood.buddy(index: index, phase: phase)
            pose(buddyRig, buddy, at: place(buddy.center) + lag, finish: nil, lidLift: buddy.lidLift)
        }
        // Bubbles: two simmer per swimming buddy, then each finish's puff. No allocation.
        var slot = 0
        func emit(_ bubble: P.Bubble, _ offset: SIMD3<Float>) {
            guard slot < rig.bubbles.count else { return }
            let entity = rig.bubbles[slot]
            entity.isEnabled = true
            entity.position = place(bubble.center) + offset
            entity.scale = .init(repeating: bubble.radius * r)
            Self.setOpacity(entity, bubble.opacity)
            slot += 1
        }
        for index in 0..<shown {
            let buddy = brood.buddy(index: index, phase: phase)
            for k in 0..<P.simmerPerBuddy { emit(P.simmer(buddy, slot: index, k: k, phase: phase), lag) }
        }
        // Finishes play where their buddy was, not with the creature, and
        // never pop into the creature's own name tag.
        var jarSlot = 0, pearlSlot = 0
        for item in brood.finishes {
            guard let finish = P.finish(age: item.age) else { continue }
            let drift2 = (item.base - current) / scale
            let at = P.clearOfTag(item.buddy.center + SIMD3(drift2.x / r, drift2.y / r, 0))
            if item.isPearl {
                guard pearlSlot < rig.pearlsFinishing.count else { continue }
                let bead = rig.pearlsFinishing[pearlSlot]
                pearlSlot += 1
                bead.isEnabled = true
                bead.position = place(at)
                bead.scale = .init(repeating: max(0.0001, item.buddy.radius * r * (0.4 + finish.scale * 0.8)))
                Self.setOpacity(bead, finish.opacity * item.buddy.opacity)
                continue
            }
            guard jarSlot < rig.finishing.count else { continue }
            let buddyRig = rig.finishing[jarSlot]
            jarSlot += 1
            var popped = item.buddy
            popped.center = at
            buddyRig.root.isEnabled = true
            pose(buddyRig, popped, at: place(popped.center), finish: finish, lidLift: 0)
            for k in 0..<P.bubblesPerFinish {
                if let bubble = P.puff(mouth: P.mouth(popped), age: item.age, k: k) { emit(bubble, .zero) }
            }
        }
        for index in jarSlot..<rig.finishing.count { rig.finishing[index].root.isEnabled = false }
        for index in pearlSlot..<rig.pearlsFinishing.count { rig.pearlsFinishing[index].isEnabled = false }
        for index in slot..<rig.bubbles.count { rig.bubbles[index].isEnabled = false }
        // Pearl moonlets: one per task beyond the jars, strung through the gaps
        // on the same orbit, sized and faded by depth.
        let pearls = brood.pearls
        for index in rig.pearls.indices {
            let bead = rig.pearls[index]
            bead.isEnabled = index < pearls
            guard index < pearls else { continue }
            let pearl = brood.pearl(index: index, phase: phase)
            bead.position = place(pearl.center) + lag
            bead.scale = .init(repeating: max(0.0001, pearl.radius * r))
            Self.setOpacity(bead, pearl.opacity)
        }
    }


    private func makeLabel(_ title: String, activity: AquariumResident.Activity, helpers: Int, backgroundTasks: Int = 0, compact: Bool = false, ciWaitLabel: String? = nil, ciWait: CiWaitStatus? = nil) -> Entity {
        let group = Entity()
        group.name = "label"
        let active = activity == .working
        // Session state colours (DESIGN.md §2.7), never the marketing Status palette.
        let stateColor: Color = switch activity {
        case .waiting: DesignTokens.Session.awaiting
        case .working: DesignTokens.Session.working
        case .error: DesignTokens.Session.error
        case .idle: DesignTokens.Session.idle
        }
        let color = ciWait.map { CiCompanionPresentation.color($0) } ?? stateColor
        func text(_ string: String, name: String, bold: Bool, size: Float, ink: Color, y: Float, maxWidth: Float) -> Entity {
            let mesh = MeshResource.generateText(string, extrusionDepth: 0.002,
                font: .init(name: bold ? "IBMPlexSans-Bold" : "IBMPlexSans", size: CGFloat(size))
                    ?? .systemFont(ofSize: CGFloat(size), weight: bold ? .bold : .regular))
            let entity = ModelEntity(mesh: mesh, materials: [UnlitMaterial(color: nativeColor(ink), applyPostProcessToneMap: false)])
            entity.name = name
            let bounds = entity.visualBounds(relativeTo: entity)
            let fit = min(1, maxWidth / max(0.01, bounds.extents.x))
            entity.scale = .init(repeating: fit)
            entity.position = [-bounds.center.x * fit, y - bounds.center.y * fit, 0.44]
            return entity
        }
        if compact {
            // A dense tank's idle tag: title only, low on the body (§6.4).
            let corners = Self.compactTagCorners
            let backing = ModelEntity(mesh: .generateBox(size: [corners.max.x - corners.min.x, corners.max.y - corners.min.y, 0.008], cornerRadius: 0.05),
                materials: [UnlitMaterial(color: nativeColor(TerrariumColors.deepSea), applyPostProcessToneMap: false)])
            backing.name = "backing"
            backing.position = [0, (corners.min.y + corners.max.y) / 2, 0.40]
            group.addChild(backing)
            group.addChild(text(title, name: "title", bold: false, size: 0.14, ink: DesignTokens.UI.hudSubtext, y: (corners.min.y + corners.max.y) / 2, maxWidth: 1.72))
            return group
        }
        let corners = Self.fullTagCorners
        let backing = ModelEntity(mesh: .generateBox(size: [corners.max.x - corners.min.x, corners.max.y - corners.min.y, 0.008], cornerRadius: 0.06),
            materials: [UnlitMaterial(color: nativeColor(TerrariumColors.deepSea), applyPostProcessToneMap: false)])
        backing.name = "backing"
        backing.position = [0, (corners.min.y + corners.max.y) / 2, 0.40]
        group.addChild(backing)
        if active {
            let badge = ModelEntity(mesh: .generateBox(size: [1.95, 0.26, 0.008], cornerRadius: 0.04),
                materials: [UnlitMaterial(color: nativeColor(color), applyPostProcessToneMap: false)])
            badge.name = "working-badge"
            badge.position = [0, 0.70, 0.42]
            group.addChild(badge)
        }
        group.addChild(text(title, name: "title", bold: false, size: 0.16, ink: TerrariumColors.hudText, y: 0.96, maxWidth: 1.82))
        let status = backgroundTasks > 0 ? BackgroundWorkPresentation.label(backgroundTasks) : activity.rawValue
        group.addChild(text((ciWaitLabel ?? status) + (helpers > 0 ? " · \(helpers) agents" : ""), name: "status", bold: active, size: 0.16,
                            ink: active ? DesignTokens.Ink.s900 : color, y: 0.70, maxWidth: 1.82))
        return group
    }

    #if os(macOS)
    private func nativeColor(_ color: Color) -> NSColor { NSColor(color) }
    #else
    private func nativeColor(_ color: Color) -> UIColor { UIColor(color) }
    #endif
}
