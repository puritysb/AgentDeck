// CreatureLayout.swift — Multi-session creature positioning
// Ported from android CreatureLayout.kt

import Foundation
import simd

struct CreatureSlot {
    let x: Float
    let y: Float
    let scale: Float
}

enum CreatureLayout {
    /// Layout octopus positions for N agents
    static func layoutOctopuses(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.20,
            xMax: 0.50,
            frontY: 0.42,
            backY: 0.52,
            singleRowLimit: 4,
            baseScale: 1.0,
            minScale: 0.58,
            creatureWidth: 0.11
        )
    }

    static func layoutCloudCreatures(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.30,
            xMax: 0.55,
            frontY: 0.16,
            backY: 0.28,
            singleRowLimit: 3,
            baseScale: 0.98,
            minScale: 0.56,
            creatureWidth: 0.080
        )
    }

    static func layoutOpenCodeCreatures(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.45,
            xMax: 0.68,
            frontY: 0.34,
            backY: 0.46,
            singleRowLimit: 3,
            baseScale: 0.96,
            minScale: 0.56,
            creatureWidth: 0.078
        )
    }

    /// Antigravity peak/arc creatures — upper-right band, distinct from
    /// octopus/cloud/opencode zones.
    static func layoutAntigravityCreatures(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.58,
            xMax: 0.82,
            frontY: 0.22,
            backY: 0.34,
            singleRowLimit: 3,
            baseScale: 0.96,
            minScale: 0.56,
            creatureWidth: 0.096
        )
    }

    /// Kiro ghosts — top-left band, INSIDE the visible tank. Above the
    /// octopuses and left of the Codex clouds (0.30+). The x floor is 0.21,
    /// not the tank edge: the session-list HUD covers roughly the left 0.19,
    /// and a band starting at 0.08 put the ghosts behind it. The right side is
    /// the upstream HUD plus the Antigravity strip and crayfish floor.
    static func layoutKiroCreatures(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.21,
            xMax: 0.32,
            frontY: 0.10,
            backY: 0.20,
            singleRowLimit: 3,
            baseScale: 0.96,
            minScale: 0.56,
            creatureWidth: 0.086
        )
    }

    /// Hermes mermaids — left mid-water band (shared/src/creature-layout.ts
    /// `layoutHermesCreatures`): below the Kiro ghosts, clear of the
    /// session-list HUD, the crayfish floor territory and the floor strip.
    static func layoutHermesCreatures(count: Int) -> [CreatureSlot] {
        layoutBand(
            count: count,
            xMin: 0.21,
            xMax: 0.30,
            frontY: 0.26,
            backY: 0.36,
            singleRowLimit: 2,
            baseScale: 0.96,
            minScale: 0.56,
            creatureWidth: 0.086
        )
    }

    /// Hard floor for the crowd-driven shrink. Below the per-band `minScale`
    /// so tightly packed bands can still shrink enough to honor the overlap cap
    /// before we give up and accept brief overlap.
    private static let crowdedMinScale: Float = 0.40

    /// Max fraction of a creature's width that two neighbors may overlap.
    /// 0.5 → centers stay at least half a body-width apart (≤50% overlap).
    private static let maxOverlapFraction: Float = 0.5

    private static func layoutBand(
        count: Int,
        xMin: Float,
        xMax: Float,
        frontY: Float,
        backY: Float,
        singleRowLimit: Int,
        baseScale: Float,
        minScale: Float,
        creatureWidth: Float
    ) -> [CreatureSlot] {
        guard count > 0 else { return [] }

        let rows: Int
        if count <= singleRowLimit {
            rows = 1
        } else if count <= singleRowLimit * 2 {
            rows = 2
        } else {
            rows = 3
        }

        let scale = max(minScale, baseScale - Float(max(0, count - 1)) * 0.055)
        let rowCounts = distribute(count: count, rows: rows)
        var slots: [CreatureSlot] = []
        var absoluteIndex = 0

        for row in 0..<rows {
            let rowCount = rowCounts[row]
            guard rowCount > 0 else { continue }

            let rowT = rows == 1 ? 0 : Float(row) / Float(rows - 1)
            let rowY = frontY + (backY - frontY) * rowT
            let rowInset = 0.015 + Float(row) * 0.02
            let rowMinX = xMin + rowInset
            let rowMaxX = xMax - rowInset
            // Alternating jitter magnitude — constant within a row.
            let spread = max(0.003, min(0.012, (rowMaxX - rowMinX) / Float(max(rowCount * 5, 1))))

            // Overlap cap: keep neighbor center-spacing ≥ maxOverlapFraction of
            // the on-screen body width so creatures never overlap by more than
            // ~half. When the band is too tight to honor that at the count-based
            // scale, shrink every creature in the row by the same ratio (down to
            // crowdedMinScale) instead of letting them pile up.
            var rowScale = max(minScale, scale - Float(row) * 0.04)
            if rowCount >= 2 {
                // Worst-case gap after the alternating jitter squeezes a pair.
                let spacing = (rowMaxX - rowMinX) / Float(rowCount - 1) - 2 * spread
                let overlapCapScale = max(0, spacing) / (maxOverlapFraction * creatureWidth)
                rowScale = max(crowdedMinScale, min(rowScale, overlapCapScale))
            }

            for col in 0..<rowCount {
                let t = rowCount == 1 ? 0.5 : Float(col) / Float(rowCount - 1)
                let baseX = rowMinX + (rowMaxX - rowMinX) * t
                let phase: Float = ((absoluteIndex + row) % 2 == 0) ? -1 : 1
                let x = min(xMax, max(xMin, baseX + spread * phase))
                let yJitter = Float((absoluteIndex % 3) - 1) * 0.008
                slots.append(CreatureSlot(x: x, y: rowY + yJitter, scale: rowScale))
                absoluteIndex += 1
            }
        }

        return slots
    }

    private static func distribute(count: Int, rows: Int) -> [Int] {
        guard rows > 0 else { return [] }
        var result = Array(repeating: count / rows, count: rows)
        for index in 0..<(count % rows) {
            result[index] += 1
        }
        return result
    }
}

extension CreatureLayout {
    /// Spreads floor-resting creatures apart — hand mirror of
    /// `spreadFloorResidents` in shared/src/creature-layout.ts, pinned by
    /// shared/floor-spacing-vectors.json (DESIGN.md §6.4).
    static func spreadFloorResidents(_ items: [(x: Float, width: Float)], minX: Float, maxX: Float, minGapRatio: Float) -> [Float] {
        let n = items.count
        guard n > 0 else { return [] }
        let order = items.indices.sorted { items[$0].x == items[$1].x ? $0 < $1 : items[$0].x < items[$1].x }
        func need(_ k: Int) -> Float { minGapRatio * (items[order[k - 1]].width + items[order[k]].width) / 2 }
        var xs = order.map { items[$0].x }
        let pairs = Array(1..<n)
        let required = pairs.reduce(Float(0)) { $0 + need($1) }
        if required > maxX - minX {
            // Not enough room: spread evenly, proportional to each pair's need.
            let scale = n > 1 ? (maxX - minX) / required : 0
            xs[0] = n > 1 ? minX : (minX + maxX) / 2
            for k in pairs { xs[k] = xs[k - 1] + need(k) * scale }
        } else {
            xs[0] = max(minX, xs[0])
            for k in pairs { xs[k] = max(xs[k], xs[k - 1] + need(k)) }
            xs[n - 1] = min(maxX, xs[n - 1])
            for k in pairs.reversed() { xs[k - 1] = min(xs[k - 1], xs[k] - need(k)) }
            xs[0] = max(minX, xs[0])
            for k in pairs { xs[k] = max(xs[k], xs[k - 1] + need(k)) }
        }
        var out = [Float](repeating: 0, count: n)
        for (k, i) in order.enumerated() { out[i] = xs[k] }
        return out
    }
}

/// Renderer-owned adjustment layered on a creature's own simulation: the
/// spacing offset that keeps residents of different kinds apart, and the
/// floor line its body may not sink below. The creature keeps steering its
/// own simulation; only what it reports and draws passes through here.
struct ResidentPlacement {
    var offset: SIMD2<Float> = .zero
    var floorCeiling: Float = .greatestFiniteMagnitude

    func x(_ simulationX: Float) -> Float { simulationX + offset.x }
    func y(_ simulationY: Float) -> Float { min(simulationY + offset.y, floorCeiling) }
}

/// One spacing pass over every resident on the canvas, whatever its kind.
///
/// Each species lays itself out in its own band, and the bands overlap, so
/// before this pass a swimming Claude robot could sit on a Codex cloud and an
/// idle resident could rest half inside the timeline that covers the sand.
/// Positions are x by width and y by height; distances are measured in width
/// units, so a circle stays a circle on a wide canvas.
enum ResidentSpacing {
    struct Body {
        var position: SIMD2<Float>
        /// Half the body's width, in width units.
        var radius: Float
        /// Distance from the centre to the lowest point of the body, in width units.
        var bottom: Float
        /// Fixed bodies (the gateway crayfish, Hermes' own swim) push others but never move.
        var movable: Bool
    }

    /// Centres stay this many summed radii apart: bodies touch, never stack.
    static let clearance: Float = 1.12
    /// Two bodies at about the same height put their name tags on one row, and
    /// a tag is wider than its body: side by side they keep this much room.
    static let rowClearance: Float = 1.6
    /// Gap kept between a resting body and the floor line, as a fraction of height.
    static let floorMargin: Float = TerrariumRules.residentFloorMargin
    static let edgeMargin: Float = 0.03
    /// How fast spacing may move a body, in widths per second (faster than any swim).
    static let maxSpeed: Float = 1.2

    /// The lowest centre y a body may take so its lowest point stays above `floorY`.
    static func floorCeiling(floorY: Float, bottom: Float, aspect: Float) -> Float {
        floorY - bottom * aspect - floorMargin
    }

    /// Pushes overlapping bodies apart in place, then holds every body above
    /// the floor. Order-independent for a given input: ties break by index.
    static func settle(_ bodies: inout [Body], aspect: Float, floorY: Float, iterations: Int = 10) {
        let aspect = max(aspect, 0.1)
        for index in bodies.indices { clampToFloor(&bodies[index], aspect: aspect, floorY: floorY) }
        guard bodies.count > 1 else { return }
        for _ in 0..<iterations {
            var moved = false
            for i in 0..<(bodies.count - 1) {
                for j in (i + 1)..<bodies.count {
                    let a = bodies[i], b = bodies[j]
                    guard a.movable || b.movable else { continue }
                    let shareA: Float = !a.movable ? 0 : (b.movable ? 0.5 : 1)
                    let shareB: Float = !b.movable ? 0 : (a.movable ? 0.5 : 1)
                    let reach = a.radius + b.radius
                    var delta = SIMD2(b.position.x - a.position.x, (b.position.y - a.position.y) / aspect)
                    // Same row: part sideways until the tags clear each other.
                    if abs(delta.y) < reach * 0.8, abs(delta.x) < reach * rowClearance {
                        let side: Float = delta.x < 0 ? -1 : 1
                        let push = reach * rowClearance - abs(delta.x)
                        bodies[i].position.x -= side * push * shareA
                        bodies[j].position.x += side * push * shareB
                        moved = true
                        continue
                    }
                    let minimum = reach * clearance
                    let distance = simd_length(delta)
                    guard distance < minimum else { continue }
                    // Stacked bodies part sideways: there is more water across
                    // than up and down, and a resting body cannot go down.
                    let sideways = minimum * 0.35
                    if abs(delta.x) < sideways { delta.x = delta.x < 0 ? -sideways : sideways }
                    let normal = simd_normalize(delta)
                    let push = minimum - distance
                    bodies[i].position -= SIMD2(normal.x, normal.y * aspect) * push * shareA
                    bodies[j].position += SIMD2(normal.x, normal.y * aspect) * push * shareB
                    moved = true
                }
            }
            for index in bodies.indices where bodies[index].movable {
                bodies[index].position.x = min(1 - edgeMargin, max(edgeMargin, bodies[index].position.x))
                clampToFloor(&bodies[index], aspect: aspect, floorY: floorY)
            }
            if !moved { break }
        }
    }

    private static func clampToFloor(_ body: inout Body, aspect: Float, floorY: Float) {
        guard body.movable else { return }
        body.position.y = min(body.position.y, floorCeiling(floorY: floorY, bottom: body.bottom, aspect: aspect))
    }
}
