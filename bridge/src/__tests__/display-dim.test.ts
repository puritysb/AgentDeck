import { mkdtempSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, it } from 'vitest';
import { displaySky, matrixSky } from '../display-atmosphere.js';
import { renderTideFrame, TIDE_LOOP } from '../pixoo/pixoo-tide.js';
import { buildDisplayStateEvent, hostLocalHm, loadDisplayDimInstruction, normalizeDisplayDimInstruction } from '../display-dim.js';

const originalDataDir = process.env.AGENTDECK_DATA_DIR;

afterEach(() => {
  if (originalDataDir === undefined) {
    delete process.env.AGENTDECK_DATA_DIR;
  } else {
    process.env.AGENTDECK_DATA_DIR = originalDataDir;
  }
});

describe('display dim settings', () => {
  it('defaults to enabled full-off when settings are missing', () => {
    process.env.AGENTDECK_DATA_DIR = mkdtempSync(join(tmpdir(), 'agentdeck-display-dim-'));
    expect(loadDisplayDimInstruction()).toEqual({ enabled: true, mode: 'off', level: 10 });
  });

  it('normalizes minimum-brightness settings', () => {
    expect(normalizeDisplayDimInstruction({ enabled: false, mode: 'min', level: 250 })).toEqual({
      enabled: false,
      mode: 'min',
      level: 100,
    });
  });

  it('embeds the resolved dim instruction in display_state events', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentdeck-display-dim-'));
    process.env.AGENTDECK_DATA_DIR = dir;
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({
      displaySleepDim: { enabled: true, mode: 'min', level: 25 },
    }));

    const at = new Date(2026, 9, 7, 9, 5, 59);
    expect(buildDisplayStateEvent(false, at)).toEqual({
      type: 'display_state',
      displayOn: false,
      dim: { enabled: true, mode: 'min', level: 25 },
      hostHm: '09:05',
    });
  });

  it('stamps host-local HH:MM, zero-padded, on every build', () => {
    expect(hostLocalHm(new Date(2026, 0, 1, 0, 0, 0))).toBe('00:00');
    expect(hostLocalHm(new Date(2026, 0, 1, 23, 59, 59))).toBe('23:59');
    // The default reads the clock at call time — each re-sync is fresh.
    expect(buildDisplayStateEvent(true).hostHm).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
  });
});

describe('compact aquarium signals', () => {
  it('encodes only local light, season and fresh portable conditions', () => {
    const jan = new Date(2026, 0, 15, 0);
    const now = jan.getTime();
    const reading = { source: 'met-no', code: 63, southern: true, issuedAt: now, validUntil: now + 1000 };
    expect(displaySky(jan)).toBe('030');
    expect(displaySky(jan, reading)).toBe('014');
    expect(displaySky(new Date(now + 1000), reading)).toBe('010');
    expect(displaySky(new Date(2026, 0, 15, 12), reading)).toBe('210');
    expect(displaySky(jan, { ...reading, source: 'apple-weather' })).toBe('010');
  });

  it('preserves lit foreground, cached bytes and the closed Tide loop', () => {
    for (const width of [11, 32, 64]) {
      const frame = new Uint8Array(width * width * 3);
      frame[0] = 255;
      const rain = matrixSky(frame, width, '014');
      expect(rain[0]).toBe(255);
      expect(frame.slice(1).some(Boolean)).toBe(false);
      if (width === 11) expect([...rain.slice(12, 15)]).toEqual([81, 159, 223]);
      expect(rain).not.toEqual(matrixSky(frame, width, '015'));
      expect(rain.slice(width * 9)).toEqual(frame.slice(width * 9));
    }
    const tide = (tick: number) => renderTideFrame(null, null, [], 0, tick);
    expect(matrixSky(tide(0), 64, '014')).not.toEqual(tide(0));
    expect(matrixSky(tide(0), 64, '014')).toEqual(matrixSky(tide(TIDE_LOOP.frames), 64, '014'));
  });
});
