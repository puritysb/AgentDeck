// Guards the terrarium rules SSOT (terrarium-rules.ts):
//  1. the clearance invariant that motivated it (610fe15c) holds, and
//  2. the generated Swift/Kotlin/C++ mirrors on disk match what the
//     generator emits from the current source — hand edits or a skipped
//     `pnpm generate-terrarium-rules` fail here in CI.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TERRARIUM_RULES, NATIVE_AQUARIUM_LAYOUT, ciCompanionSeed, moonPhase, moonRow, skyOrbit } from '../terrarium-rules.js';
import { OUTPUTS } from '../../../scripts/generate-terrarium-rules.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

describe('terrarium rules invariants', () => {
  it('keeps the sky continuous at midnight and WMO groups disjoint', () => {
    const sky = NATIVE_AQUARIUM_LAYOUT.atmosphere;
    for (const curve of [sky.day, sky.glow]) {
      expect(curve).toHaveLength(24);
      expect(curve[0]).toBe(curve[23]);
      expect(curve.every(x => x >= 0 && x <= 1)).toBe(true);
    }
    expect(sky.seasons).toHaveLength(12);
    for (const [names, colors, marks] of [
      [sky.phases, sky.phaseInk, sky.rimPhase],
      [sky.seasonNames, sky.seasonInk, sky.rimSeason],
      [sky.weatherNames, sky.weatherInk, sky.rimWeather],
    ] as const) {
      expect(names.length).toBeLessThanOrEqual(10);
      expect(colors).toHaveLength(names.length);
      expect(marks).toHaveLength(names.length);
      expect(marks.every(mask => /^[.#]{12}$/.test(mask))).toBe(true);
    }
    expect(sky.sun.every(row => row.length === sky.sun.length && /^\.*#+\.*$/.test(row))).toBe(true);
    expect(sky.cycle % sky.pixelHz).toBe(0);
    expect(sky.cycle % sky.livingHz).toBe(0);
    const codes = Object.values(sky.conditions).flat();
    expect(new Set(codes).size).toBe(codes.length);
    expect(sky.refreshMs).toBeLessThan(sky.maxAgeMs);
  });

  // US Naval Observatory, primary phases (UT), December 2026.
  // https://aa.usno.navy.mil/calculated/moon/phases?date=2026-12-01&format=p&nump=8
  it.each([
    ['2026-12-09T00:52Z', 0, undefined],
    ['2026-12-17T05:42Z', 0.5, true],
    ['2026-12-24T01:28Z', 1, undefined],
    ['2026-12-30T18:59Z', 0.5, false],
  ] as const)('tracks lunar illumination at %s in both hemispheres', (iso, fraction, right) => {
    const time = Date.parse(iso);
    const north = moonPhase(time);
    const south = moonPhase(time, true);
    expect(north.fraction).toBeCloseTo(fraction, 2);
    expect(south.fraction).toBe(north.fraction);
    if (right !== undefined) {
      expect(north.right).toBe(right);
      expect(south.right).toBe(!right);
    }
  });

  it('preserves illuminated area and mirrors even a subpixel crescent', () => {
    const { sun } = NATIVE_AQUARIUM_LAYOUT.atmosphere;
    for (const fraction of [0, 0.03, 0.24, 0.5, 0.9, 1]) {
      sun.forEach((mask, i) => {
        const left = moonRow(i, { fraction, right: false });
        const right = moonRow(i, { fraction, right: true });
        expect(right.start).toBe(mask.length - left.end);
        expect(right.fringe).toBe(mask.length - left.fringe - 1);
        expect(right.end - right.start + right.partial).toBeCloseTo(mask.replaceAll('.', '').length * fraction);
      });
    }
  });

  it('fades at the change of body and crosses midnight without resetting the arc', () => {
    for (const hour of [6, 19]) {
      expect(skyOrbit(hour).visibility).toBe(0);
      expect(skyOrbit(hour - 1 / 60).visibility).toBeLessThan(0.03);
      expect(skyOrbit(hour - 1 / 60).night).not.toBe(skyOrbit(hour).night);
    }
    expect(skyOrbit(18).orbit).toBeGreaterThan(skyOrbit(17).orbit);
    expect(skyOrbit(0).orbit).toBeCloseTo(skyOrbit(23 + 59 / 60).orbit, 2);
    const sky = NATIVE_AQUARIUM_LAYOUT.atmosphere;
    expect(sky.orbitLow - sky.orbitRise).toBeGreaterThan(sky.diskSize / 2);
    expect(sky.orbitLow + sky.diskSize / 2).toBeLessThan(sky.waterline);
  });

  it('tiles the reef without a seam and keeps both depth ramps nonempty', () => {
    const { depthBands, reef, shortEdgeCells, columnCells, rimOpacity } = NATIVE_AQUARIUM_LAYOUT.pixelHabitat;
    expect(depthBands).toBeGreaterThanOrEqual(4);
    expect(depthBands % 2).toBe(0);
    expect(reef[0]).toBe(reef.at(-1));
    expect(reef.length * columnCells).toBe(shortEdgeCells);
    expect(reef.every(height => height > 0 && height < shortEdgeCells)).toBe(true);
    expect(rimOpacity).toBeGreaterThan(0);
    expect(rimOpacity).toBeLessThan(1);
  });

  it('floor-rest clear anchor stays left of the crayfish claws', () => {
    const { crayfish, resterMaxWidthFrac } = TERRARIUM_RULES;
    const clawLeftEdge = crayfish.homeX - crayfish.widthFrac;
    expect(crayfish.clearMaxX + resterMaxWidthFrac / 2).toBeLessThan(clawLeftEdge);
  });

  it('CI companion motion and footprint fit the visible session surface', () => {
    const orbit = TERRARIUM_RULES.ciCompanion;
    expect(orbit.orbitRadiusX).toBeGreaterThan(orbit.sizeFrac);
    expect(orbit.orbitRadiusY).toBeGreaterThan(orbit.sizeFrac);
    expect(orbit.edgeInset).toBeGreaterThanOrEqual(orbit.sizeFrac / 2);
    expect(orbit.nativeRadiusX).toBeGreaterThan(orbit.nativeSize);
    expect(orbit.resultSeconds).toBeGreaterThan(0);
    expect(orbit.unknownSpeed).toBeLessThan(orbit.queuedSpeed);
    expect(orbit.queuedSpeed).toBeLessThan(1);
  });

  it('identity phase uses deterministic unsigned FNV-1a over UTF-8', () => {
    expect(ciCompanionSeed('hello')).toBe(0.1723);
    expect(ciCompanionSeed('')).toBe(0.6261);
    expect(ciCompanionSeed('ci:한글')).toBe(0.1909);
    expect(ciCompanionSeed('ci:한글')).not.toBe(ciCompanionSeed('ci:다른'));
  });

  it('rest strips sit above the crayfish, below mid-water', () => {
    const { floorRestStrip, antigravityHoverStrip } = TERRARIUM_RULES;
    expect(floorRestStrip.yMin).toBeLessThan(floorRestStrip.yMax);
    expect(antigravityHoverStrip.yMax).toBeLessThan(floorRestStrip.yMin);
  });

  it('personal agent habitats stay distinct, below coding scale, and clear of the scallop doorway', () => {
    const h = TERRARIUM_RULES.personalHabitat;
    // Companion scale stays smaller than standard coding water residents (0.85) and OpenClaw (0.95).
    for (const scale of [h.geminiScale, h.duetScale, h.museScale, h.pickleScale]) {
      expect(scale).toBeGreaterThan(0.45);
      expect(scale).toBeLessThan(0.75);
    }
    // Left flank (Muse above Pickle) and right flank (Gemini above Claude Duet) never overlap.
    expect(h.museBerthX).toBeLessThan(-1.5);
    expect(h.pickleBerthX).toBeLessThan(-1.5);
    expect(h.museBerthY - h.pickleBerthY).toBeGreaterThan(1.0);
    expect(h.geminiBerthX).toBeGreaterThan(1.5);
    expect(h.duetBerthX).toBeGreaterThan(1.5);
    expect(h.geminiBerthY - h.duetBerthY).toBeGreaterThan(1.0);
    // Narrative homes differ meaningfully from berths so every agent visibly emerges.
    expect(h.geminiHomeY).toBeGreaterThan(h.geminiBerthY + 1.0);
    expect(h.duetHomeX).toBeGreaterThan(h.duetBerthX + 0.4);
    expect(h.museHomeX).toBeLessThan(h.museBerthX - 0.4);
    expect(h.pickleHomeY).toBeLessThan(h.pickleBerthY - 0.7);
    // 2D canvas berths stay clear of the crayfish floor and separate vertically per flank.
    expect(h.geminiCanvasBerthY).toBeLessThan(h.duetCanvasBerthY - 0.12);
    expect(h.museCanvasBerthY).toBeLessThan(h.pickleCanvasBerthY - 0.12);
    expect(h.duetCanvasBerthY).toBeLessThan(TERRARIUM_RULES.crayfish.sittingY - 0.15);
  });
});

describe('generated mirrors in sync', () => {
  for (const [rel, emit] of OUTPUTS) {
    it(`${rel} matches the SSOT`, () => {
      const onDisk = readFileSync(`${repoRoot}${rel}`, 'utf8');
      expect(onDisk).toBe(emit({ ...TERRARIUM_RULES, ...NATIVE_AQUARIUM_LAYOUT }));
    });
  }
});
