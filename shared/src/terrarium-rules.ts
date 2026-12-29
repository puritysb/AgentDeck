// terrarium-rules.ts — Cross-platform terrarium behavior rules (SSOT).
//
// This file is the single source of truth for terrarium *rules*: numeric
// invariants every surface must agree on regardless of its own world model
// (creature homes that are unified across dashboards, exclusion zones,
// rest strips). Surface-specific *tuning* (per-board Y offsets, swim lanes,
// sprite sizes) stays local to each platform.
//
// Consumers:
//   TypeScript  — import { TERRARIUM_RULES } from '@agentdeck/shared'
//                 (TUI terrarium, Pixoo renderer, future web surfaces)
//   Swift       — apple/AgentDeck/Terrarium/TerrariumRules.generated.swift
//   Kotlin      — android/.../terrarium/TerrariumRules.generated.kt
//   C++ (ESP32) — esp32/src/ui/terrarium/terrarium_rules_generated.h
//
// The Swift/Kotlin/C++ files are GENERATED — run `pnpm generate-terrarium-rules`
// after editing this file and commit the regenerated outputs. A vitest sync
// test (shared/src/__tests__/terrarium-rules.test.ts) fails CI when the
// generated files drift from this source, so hand-editing them cannot stick.
//
// When adding a new cross-platform rule (a coordinate, clamp, or zone that
// more than one surface must respect), add it HERE first, regenerate, and
// wire each surface to the generated constant — never introduce the literal
// in platform code. That is what keeps new features from re-fragmenting.

/**
 * Terrarium cross-platform rules.
 *
 * crayfish — the OpenClaw crayfish's unified dashboard home and territory.
 *   `clearMaxX` is the load-bearing invariant: idle/sleeping floor-resting
 *   drifters (OpenCode, sleeping Antigravity, idle Cloud) must clamp their
 *   rest anchor X to ≤ clearMaxX so the crayfish's floor territory (claws
 *   reach ~homeX − widthFrac) stays clear. Fix origin: 610fe15c — idle
 *   OpenCode landed exactly on the crayfish when two sessions were idle.
 *
 * floorRestStrip — the sand strip idle drifters converge to on the full
 *   dashboard surfaces (macOS/Android). Y is surface-tunable elsewhere
 *   (TUI floor ≈ 0.88, ESP32 SleepY per board); the strip here documents
 *   the canonical dashboard band.
 *
 * antigravityHoverStrip — Antigravity idles as a HOVER, not a floor rest:
 *   its band extends to x 0.82 (inside crayfish territory), so landing it
 *   would collide. Hover Y band for the full dashboard surfaces.
 *
 * resterMaxWidthFrac — widest floor-resting creature body (Antigravity,
 *   0.096; see creature-layout.ts band specs). Input to the clearance
 *   invariant: clearMaxX + resterMaxWidthFrac/2 < crayfish claw left edge.
 */
export const TERRARIUM_RULES = {
  /** Pixoo HUD rows reserve space for every live provider in both daemons. */
  pixooUsageRowHeight: 7,
  pixooUsageCreatureMargin: 11,
  /** Native 3D foreground budget; the full roster remains independently accessible. */
  nativeResidentLimit: 8,
  /** Readable scallop silhouette for 64px matrices; compact brand tiles keep their existing status cues. */
  hermesShellPixels: {
    closed: ['..###..', '.#...#.', '#######', '.#####.'],
    open: ['.#####.', '#..#..#', '#.###.#', '#..#..#', '#######', '.#####.'],
  },
  /** Open before emergence; return and tuck before closing, in simulation seconds. */
  hermesHome: {
    sharedX: 0, sharedFloor: 0.12, sharedZ: 1.35, sharedSize: 0.72, mouthClearance: 1.4, berthTravelScale: 0.35, berthInwardTravel: 0.12, berthFront: 0.3, frontLimit: 2.4,
    berthLaneMinX: 1.4, berthLaneMaxX: 1.8, berthLaneWidthFraction: 0.30, berthFloor: 0.95, berthRise: 0.48, berthZ: 1, berthDepth: 1.65,
    neighbourSceneMinWidth: 1.6, neighbourSceneMaxWidth: 6.2, neighbourSceneAspect: 5.5,
    neighbourLaneMinX: 1.8, neighbourLaneMaxX: 2.35, neighbourLaneWidthFraction: 0.38,
    neighbourFloor: 0.32, neighbourRise: 0.28, neighbourZ: 1, neighbourDepth: 1.4, neighbourSize: 0.75,
    neighbourRockWidth: 0.9, neighbourRockMinWidth: 0.5, neighbourRockDepth: 0.8, neighbourRockMinDepth: 0.45,
    canvasX: 0.5, canvasY: 0.74, canvasRadius: 0.06,
    blinkPeriod: 5.3, blinkClose: 0.075, blinkHold: 0.035, blinkOpen: 0.145,
    canvasRestY: 0.70, headScale: 0.78, bodyWidth: 1.18, bodyLength: 1.15, bodyDepth: 1.08,
    openRate: 0.9, closeRate: 0.7, emergeRate: 0.65, lidClearance: 0.98,
    lidAngle: 1.22,
    /** Folded 2D sprite departure threshold; native 3D uses the mouth/lanes below. */
    departureStart: 0.6,
    /** Enter over the front lip, never vertically through the sealed lower valve.
     * Compact around planted feet inside the basin; the shared aperture is leased
     * until the whole resident clears this waypoint. Native Y-up, +Z faces viewer. */
    mouthFront: 1.35, mouthLift: 0.65, laneLift: 0.20, laneDistance: 0.12, laneSpeed: 0.18, basinClearance: 0.10, compactScale: 0.12,
    settleDistance: 0.04, settleSpeed: 0.04, travelRate: 0.34,
    swimLift: 0.85, swimRadius: 0.85, workRadius: 0.35,
  },
  /** Personal companion underwater sanctuaries: each non-shell personal agent
   * emerges from its own habitat feature (surface sunbeam, coral alcove,
   * driftwood perch, kelp hollow) into a perimeter berth clear of coding
   * sessions and the central scallop doorway. */
  personalHabitat: {
    emergeRate: 0.55,
    retireRate: 0.50,
    compactScale: 0.24,
    idleOrbit: 0.12,
    workOrbit: 0.30,
    travelRate: 0.42,
    siblingStepX: 0.55,
    siblingStepY: 0.42,
    siblingStepZ: 0.28,
    laneMinScale: 0.46,
    laneMaxScale: 1.15,
    laneAspectReference: 5.5,
    canvasSizeFrac: 0.044,
    geminiScale: 0.64,
    geminiHomeX: 2.05, geminiHomeY: 5.05, geminiHomeZ: -0.20,
    geminiBerthX: 1.72, geminiBerthY: 3.15, geminiBerthZ: 0.20,
    geminiCanvasHomeX: 0.68, geminiCanvasHomeY: 0.06,
    geminiCanvasBerthX: 0.63, geminiCanvasBerthY: 0.22,
    duetScale: 0.64,
    duetHomeX: 2.85, duetHomeY: 1.05, duetHomeZ: -0.95,
    duetBerthX: 1.78, duetBerthY: 1.95, duetBerthZ: 0.35,
    duetCanvasHomeX: 0.74, duetCanvasHomeY: 0.52,
    duetCanvasBerthX: 0.64, duetCanvasBerthY: 0.41,
    museScale: 0.62,
    museHomeX: -2.95, museHomeY: 1.45, museHomeZ: -0.80,
    museBerthX: -1.95, museBerthY: 2.25, museBerthZ: 0.35,
    museCanvasHomeX: 0.20, museCanvasHomeY: 0.46,
    museCanvasBerthX: 0.31, museCanvasBerthY: 0.34,
    pickleScale: 0.58,
    pickleHomeX: -2.40, pickleHomeY: 0.18, pickleHomeZ: 1.15,
    pickleBerthX: -1.75, pickleBerthY: 1.08, pickleBerthZ: 1.25,
    pickleCanvasHomeX: 0.23, pickleCanvasHomeY: 0.66,
    pickleCanvasBerthX: 0.32, pickleCanvasBerthY: 0.54,
  },
  /** Per-session CI companion; no fixed territory or resident identity. */
  ciCompanion: {
    orbitRadiusX: 0.080, orbitRadiusY: 0.070, sizeFrac: 0.050, edgeInset: 0.035,
    radiansPerSecond: 0.9, queuedSpeed: 0.55, unknownSpeed: 0.35,
    nativeRadiusX: 1.0, nativeRadiusY: 0.36, nativeDepth: 0.45, nativeSize: 0.32,
    staticAngle: 0.7853981633974483, resultSeconds: 4, hopHeight: 0.035, hopSeconds: 1.2,
    seedOffset: 2166136261, seedPrime: 16777619, seedModulus: 10000,
  },
  /** Shared native activity rhythm and cue geometry; screen-space label sizing remains surface-specific. */
  nativeActivity: {
    idleRate: 0.65,
    workRate: 2.5,
    groundTravel: 0.32,
    waterTravel: 0.28,
    groundYaw: 0.38,
    workYaw: 0.24,
    workRoll: 0.22,
    workBreath: 0.095,
    footLift: 0.065,
    barMinimum: 0.45,
    barRange: 0.55,
    barRate: 2,
    barPhase: 1.2,
    barGap: 0.09,
    barCount: 3,
    barX: 0.82,
    barSpacing: 0.085,
    barY: 0.10,
    barWidth: 0.055,
    barHeight: 0.28,
    barRadius: 0.02,
    selectionX: 0.70,
    selectionWidth: 0.025,
    selectionHeight: 0.72,
  },
  /**
   * Resident name tags in the native aquarium (DESIGN.md §6.4). A tag never
   * hides another resident: backings are translucent, a tag lying over another
   * resident's body yields to it, and in a dense tank idle tags collapse to a
   * title chip (or drop out when they would collide — the roster keeps them).
   * Focused, awaiting and working tags stay whole and draw on top.
   */
  nativeLabel: {
    /** At or above this many foreground residents the tank counts as dense. */
    denseResidentCount: 5,
    backingOpacity: 0.72,
    compactBackingOpacity: 0.5,
    /** Backing of a tag that lies over another resident's body. */
    yieldBackingOpacity: 0.24,
    idleTextOpacity: 0.8,
    /** Text of an idle tag that lies over another resident's body. */
    yieldTextOpacity: 0.55,
    /** The WORKING badge (and its ink) of a tag that lies over another
     *  resident's body: still readable as the state, no longer a solid card. */
    yieldSignalOpacity: 0.5,
  },
  /** Vertical field of view for the same authored habitat across native engines. */
  nativeCameraFov: 38,
  nativeCameraWideFov: 32,
  nativeCameraWideAspect: 2,
  // Full-canvas underwater wash; shared by native tablet and desktop scenes.
  nativeViewingDistance: 0.82,
  nativeViewingResponseSeconds: 0.18,
  nativeWaterTint: 0.12,
  nativeDepthFadeStart: 0.4,
  nativeDepthFadeShoulder: 0.72,
  nativeDepthFadeShoulderOpacity: 0.85,
  nativeDepthFadeEndOpacity: 0.95,
  crayfish: {
    /** Unified dashboard home center X (Swift/Android agreed on 0.78). */
    homeX: 0.78,
    /** Unified dashboard sitting/home center Y. */
    sittingY: 0.64,
    /** Crayfish body width as fraction of world width. */
    widthFrac: 0.11,
    /** Idle floor-resters clamp rest-anchor X to ≤ this. */
    clearMaxX: 0.62,
  },
  floorRestStrip: { yMin: 0.56, yMax: 0.64 },
  /**
   * Floor-resting residents (idle, waiting, asleep) stand on one line, so the
   * band layout's allowed half-overlap reads as a pile rather than as depth.
   * On the dashboards they are spread apart to at least `minGapRatio` of their
   * combined half-widths, inside the band left of the crayfish's clear line
   * (`crayfish.clearMaxX`). Working residents swim freely and are not moved.
   */
  floorSpacing: { minX: 0.20, minGapRatio: 0.95 },
  antigravityHoverStrip: { yMin: 0.48, yMax: 0.54 },
  resterMaxWidthFrac: 0.096,
} as const;

export type TerrariumRules = typeof TERRARIUM_RULES;


/** Stable companion phase fraction, shared across TS/Swift/Kotlin/C++ over UTF-8 identity bytes. */
export function ciCompanionSeed(sessionId: string): number {
  const { seedOffset, seedPrime, seedModulus } = TERRARIUM_RULES.ciCompanion;
  let hash = seedOffset;
  for (const byte of new TextEncoder().encode(sessionId)) hash = Math.imul(hash ^ byte, seedPrime) >>> 0;
  return (hash % seedModulus) / seedModulus;
}

// Native composition is excluded from fixed pixel-display bundles.
export const NATIVE_AQUARIUM_LAYOUT = {
  // Local civil time, independent of session state and provider time zone.
  // Linear interpolation between hourly samples keeps the midnight seam dark.
  atmosphere: {
    // Wire order is append-only. Each display_state digit indexes one palette.
    phases: ['night','dawn','day','dusk'],
    seasonNames: ['spring','summer','autumn','winter'],
    weatherNames: ['none','clear','cloud','fog','rain','snow','storm'],
    phaseInk: ['374B82','E49371','64CEE0','CC7460'],
    seasonInk: ['82D5AB','23ADA7','E18A55','BCDCEE'],
    weatherInk: ['000000','FFE1A2','8795AE','B2B8BF','519FDF','D5F5FF','897AC8'],
    // A lost link must not freeze rain on an unattended display.
    leaseMs: 45000,
    // Three rows, four columns. Only Pixoo64 has room for silhouettes.
    rimPhase: ['.##.#...###.', '....###.####', '.##.####.##.', '#######.....'],
    rimSeason: ['.#..###..#..', '#.#..#.#..#.', '..##.##.#...', '##.#.##.#.##'],
    rimWeather: ['............', '.##.####.##.', '.##.####....', '###..###....', '.#.#....#.#.', '#..#.##.#..#', '.###.##..#..'],
    rimScale: 16, rimRed: 20, rimGreen: 46, rimBlue: 75,
    day:  [0,0,0,0,0,0,0.18,0.55,0.84,1,1,1,1,1,1,1,0.95,0.8,0.55,0.25,0.05,0,0,0],
    glow: [0,0,0,0,0,0.3,1,0.7,0.15,0,0,0,0,0,0,0,0.1,0.45,1,0.65,0.1,0,0,0],
    seasons: ['winter','winter','spring','spring','spring','summer','summer','summer','autumn','autumn','autumn','winter'],
    conditions: {
      clear: [0,1], cloud: [2,3], fog: [45,48],
      rain: [51,53,55,56,57,61,63,65,66,67,80,81,82],
      snow: [71,73,75,77,85,86], storm: [95,96,99],
    },
    path: '/dashboard/atmosphere',
    refreshMs: 1800000,
    maxAgeMs: 10800000,
    timeoutMs: 8000,
    fraction: 0.12,
    // One civil-time arc per body. The disk fades before it changes sides.
    dayStart: 6, nightStart: 19, edgeFade: 0.06,
    orbitInset: 0.32, orbitLow: 0.39, orbitRise: 0.14, diskSize: 0.38,
    // Both bodies use this silhouette. A pixel Moon lights a fraction of each row.
    sun: ['..###..','.#####.','#######','#######','#######','.#####.','..###..'],
    moonCutoff: 0.01,
    // Meeus, Astronomical Algorithms §48.4. Epoch and Julian century in ms.
    // Keep the angular elements in Double precision in both generated mirrors.
    j2000Ms: 946728000000, centuryMs: 3155760000000,
    lunarElongation: [297.8501921, 445267.1114034],
    lunarSolarAnomaly: [357.5291092, 35999.0502909],
    lunarAnomaly: [134.9633964, 477198.8675055],
    lunarCorrection: [6.289, -2.1, 1.274, 0.658, 0.214, 0.11],
    // Heights are fractions of the sky band. Reflections sit below the crest.
    diskOpacity: 0.94, haloSize: 2.8, haloOpacity: 0.22,
    reflectionWidths: [1.35, 0.82, 0.46],
    reflectionOffsets: [-0.09, 0.16, -0.05],
    reflectionStep: 0.075, reflectionOpacity: 0.36,
    starClearance: 1.6, starTop: 0.08, starDepth: 0.48,
    starStride: 73, starPeriod: 101,
    starSize: [0.25, 0.45], starAlpha: [0.25, 0.5],
    cloudSpacing: 160, cloudWidth: 1.45, cloudOpacity: 0.13,
    cloudTop: 0.2, cloudDepth: 0.3, cloudMinScale: 0.65, fogTop: 0.42, fogDepth: 0.22,
    // Cloud silhouette, back to front. Offsets and sizes use bank width and sky height.
    cloudX: [-0.5, -0.28, 0.01], cloudY: [0, -0.13, -0.07],
    cloudW: [1, 0.44, 0.32], cloudH: [0.12, 0.23, 0.16],
    // Size and opacity pairs give the base and the variation per particle.
    rainDrift: 0.12, rainLength: [0.07, 0.06], rainAlpha: [0.3, 0.32],
    splashAlpha: 0.45, snowDrift: 0.04, snowSize: [0.5, 0.5], snowAlpha: [0.35, 0.5],
    cycle: 48, rainStep: 5, pixelHz: 8, livingHz: 12,
    minDrops: 6, maxDrops: 40, spacing: 26,
    dropStride: 137, dropOffset: 41, dropPeriod: 997, phaseStride: 37,
    nightLevel: 0.25, splashStart: 0.7, waterline: 0.72,
    lightBase: 0.12, lightClear: 0.28, lightOvercast: 0.08,
    shadow: 0.32, mist: 0.42, haze: 0.24,
  },
  // Pixel Aquarium. A repeating reef in columns, measured up from the floor.
  // The same short-axis grid snaps the moving waterline on both color canvases.
  pixelHabitat: {
    shortEdgeCells: 128,
    depthBands: 8,
    columnCells: 4,
    rimOpacity: 0.55,
    reef: [18,18,21,22,22,27,27,31,31,26,26,21,20,20,16,16,
           13,13,15,13,12,12,16,16,19,23,23,20,19,19,18,18],
  },
  nativeCameraTargetY: 0.85,
  nativeCameraRise: 3.15,
  nativeOpenClawScale: 0.95,
  nativeFloorMinWidth: 1.6,
  nativeFloorMaxWidth: 6.2,
  nativeFloorWidthPerAspect: 5.5,
  nativeFloorColumnArea: 4,
  nativeFloorCellScale: 0.40,
  nativeFloorCrowdScale: 1.8,
  residentFloorMargin: 0.006,
} as const;


/** Local civil time drives the composition. Lunar illumination uses the UTC instant. */
export function skyOrbit(hour: number) {
  const { dayStart, nightStart, edgeFade } = NATIVE_AQUARIUM_LAYOUT.atmosphere;
  const night = hour < dayStart || hour >= nightStart;
  const dayLength = nightStart - dayStart;
  const orbit = night ? ((hour + 24 - nightStart) % 24) / (24 - dayLength) : (hour - dayStart) / dayLength;
  return { night, orbit, visibility: Math.min(1, Math.min(orbit, 1 - orbit) / edgeFade) };
}

export function moonPhase(nowMs: number, southern = false) {
  const sky = NATIVE_AQUARIUM_LAYOUT.atmosphere;
  const t = (nowMs - sky.j2000Ms) / sky.centuryMs;
  const rad = Math.PI / 180;
  const angle = ([base, rate]: readonly [number, number]) => (base + rate * t) * rad;
  const d = angle(sky.lunarElongation);
  const m = angle(sky.lunarSolarAnomaly);
  const p = angle(sky.lunarAnomaly);
  const c = sky.lunarCorrection;
  // Signed elongation preserves waxing vs waning across the new Moon.
  const phase = d + rad * (c[0] * Math.sin(p) + c[1] * Math.sin(m)
    + c[2] * Math.sin(2 * d - p) + c[3] * Math.sin(2 * d)
    + c[4] * Math.sin(2 * p) + c[5] * Math.sin(d));
  return { fraction: (1 - Math.cos(phase)) / 2, right: (Math.sin(phase) >= 0) !== southern };
}

/** Project the lit part of a sphere onto a row of the small disk, end exclusive. */
export function moonRow(row: number, moon: ReturnType<typeof moonPhase>) {
  const mask = NATIVE_AQUARIUM_LAYOUT.atmosphere.sun[row]!;
  const left = mask.indexOf('#');
  const right = mask.lastIndexOf('#') + 1;
  const lit = (right - left) * moon.fraction;
  const solid = Math.floor(lit);
  const start = moon.right ? right - solid : left;
  const end = start + solid;
  return { start, end, fringe: moon.right ? start - 1 : end, partial: lit - solid };
}
