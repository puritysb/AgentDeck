// Guards the terrarium rules SSOT (terrarium-rules.ts):
//  1. the clearance invariant that motivated it (610fe15c) holds, and
//  2. the generated Swift/Kotlin/C++ mirrors on disk match what the
//     generator emits from the current source — hand edits or a skipped
//     `pnpm generate-terrarium-rules` fail here in CI.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TERRARIUM_RULES, NATIVE_AQUARIUM_LAYOUT, ciCompanionSeed } from '../terrarium-rules.js';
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
    for (const mark of [sky.sun, sky.moon]) expect(mark.every(row => row.length === mark.length)).toBe(true);
    expect(sky.cycle % sky.pixelHz).toBe(0);
    expect(sky.cycle % sky.livingHz).toBe(0);
    const codes = Object.values(sky.conditions).flat();
    expect(new Set(codes).size).toBe(codes.length);
    expect(sky.refreshMs).toBeLessThan(sky.maxAgeMs);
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
});

describe('generated mirrors in sync', () => {
  for (const [rel, emit] of OUTPUTS) {
    it(`${rel} matches the SSOT`, () => {
      const onDisk = readFileSync(`${repoRoot}${rel}`, 'utf8');
      expect(onDisk).toBe(emit({ ...TERRARIUM_RULES, ...NATIVE_AQUARIUM_LAYOUT }));
    });
  }
});
