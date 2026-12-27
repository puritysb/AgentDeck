/**
 * Behaviour tests for the TUI reef (terrarium) renderer.
 * Tests the exported API functions: initTerrarium, setOctopi, setCrayfish,
 * setJellyfish, updateTerrarium, renderTerrariumFrame.
 *
 * Math.random is mocked for deterministic bubble/school initialization.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';

import * as localPeer from '../local-peer.js';
import { ReefWeather, reefSky } from '../tui/atmosphere.js';
import { displayWidth } from '../tui/width.js';

type TerrariumModule = typeof import('../tui/terrarium.js');

let initTerrarium: TerrariumModule['initTerrarium'];
let setOctopi: TerrariumModule['setOctopi'];
let setCrayfish: TerrariumModule['setCrayfish'];
let setJellyfish: TerrariumModule['setJellyfish'];
let setOpenCode: TerrariumModule['setOpenCode'];
let updateTerrarium: TerrariumModule['updateTerrarium'];
let renderTerrariumFrame: TerrariumModule['renderTerrariumFrame'];
let canonicalTerminalSprite: TerrariumModule['canonicalTerminalSprite'];
let renderTerrariumScene: TerrariumModule['renderTerrariumScene'];
let setResidents: TerrariumModule['setResidents'];

let randomIndex = 0;
const RANDOM_SEQ = [
  0.5, 0.3, 0.7, 0.1, 0.9, 0.4, 0.6, 0.2, 0.8, 0.15,
  0.55, 0.35, 0.75, 0.25, 0.65, 0.45, 0.85, 0.95, 0.05, 0.50,
  0.33, 0.66, 0.11, 0.88, 0.44, 0.77, 0.22, 0.99, 0.01, 0.51,
  0.42, 0.58, 0.31, 0.69, 0.18, 0.82, 0.37, 0.63, 0.29, 0.71,
  0.5, 0.3, 0.7, 0.1, 0.9, 0.4, 0.6, 0.2, 0.8, 0.15,
  0.55, 0.35, 0.75, 0.25, 0.65, 0.45, 0.85, 0.95, 0.05, 0.50,
];

let randomSpy: ReturnType<typeof vi.spyOn>;
const originalColorTerm = process.env.COLORTERM;
const originalTerm = process.env.TERM;
const originalLang = process.env.LANG;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  process.env.COLORTERM = 'truecolor';
  process.env.TERM = 'xterm-direct';
  process.env.LANG = process.env.LANG || 'en_US.UTF-8';
  vi.resetModules();

  const terrarium = await import('../tui/terrarium.js');
  initTerrarium = terrarium.initTerrarium;
  setOctopi = terrarium.setOctopi;
  setCrayfish = terrarium.setCrayfish;
  setJellyfish = terrarium.setJellyfish;
  setOpenCode = terrarium.setOpenCode;
  updateTerrarium = terrarium.updateTerrarium;
  renderTerrariumFrame = terrarium.renderTerrariumFrame;
  canonicalTerminalSprite = terrarium.canonicalTerminalSprite;
  renderTerrariumScene = terrarium.renderTerrariumScene;
  setResidents = terrarium.setResidents;
});

beforeEach(() => {
  randomIndex = 0;
  randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
    const val = RANDOM_SEQ[randomIndex % RANDOM_SEQ.length];
    randomIndex++;
    return val;
  });
});

afterEach(() => {
  randomSpy.mockRestore();
});

afterAll(() => {
  restoreEnv('COLORTERM', originalColorTerm);
  restoreEnv('TERM', originalTerm);
  restoreEnv('LANG', originalLang);
});

describe('TUI terrarium snapshots', () => {
  it('initTerrarium creates context with expected structure', () => {
    const ctx = initTerrarium();
    expect(ctx.octopi).toHaveLength(0);
    expect(ctx.jellyfish).toHaveLength(0);
    expect(ctx.crayfish.visible).toBe(false);
    expect(ctx.bubbles.length).toBeGreaterThan(0);
    expect(ctx.schools.length).toBeGreaterThan(0);
  });

  it('setOctopi configures octopus instances', () => {
    const ctx = initTerrarium();
    setOctopi(ctx, [
      { id: 'a', state: 'idle', name: 'TestProject', agentType: 'claude-code' },
      { id: 'b', state: 'processing', name: 'AgentDeck', agentType: 'claude-code' },
    ]);
    expect(ctx.octopi).toHaveLength(2);
    expect(ctx.octopi[0].name).toBe('TestProject');
    expect(ctx.octopi[1].state).toBe('processing');
  });

  it('draws an octopus for Claude and for nobody else', () => {
    // The filter used to be a deny-list — "everything that is not one of these
    // five is a Claude octopus" — so every agent added after it was written
    // swam as Claude. Kiro and Antigravity sessions were drawn with Claude's
    // creature here while the Stream Deck, Pixoo and both apps had them right.
    //
    // This pins the POLARITY, not the membership: adding a real agent needs no
    // edit here, but spelling the filter as an exclusion again fails.
    const ctx = initTerrarium();
    setOctopi(ctx, [
      { id: 'claude', state: 'idle', name: 'Claude', agentType: 'claude-code' },
      { id: 'kiro', state: 'idle', name: 'Kiro', agentType: 'kiro-cli' },
      { id: 'kiro-ide', state: 'idle', name: 'KiroIDE', agentType: 'kiro-ide' },
      { id: 'agy', state: 'idle', name: 'Antigravity', agentType: 'antigravity' },
      { id: 'future', state: 'idle', name: 'NotYetInvented', agentType: 'some-2027-agent' },
      { id: 'none', state: 'idle', name: 'NoType' },
    ]);
    expect(ctx.octopi.map(o => o.name)).toEqual(['Claude']);
  });

  it('setCrayfish configures crayfish state', () => {
    const ctx = initTerrarium();
    setCrayfish(ctx, true, true, 'Gateway', false);
    expect(ctx.crayfish.visible).toBe(true);
    expect(ctx.crayfish.routing).toBe(true);
  });

  it('setJellyfish configures jellyfish instances', () => {
    const ctx = initTerrarium();
    setJellyfish(ctx, [
      { id: 'j1', state: 'idle', name: 'Codex', agentType: 'codex-cli' },
    ]);
    expect(ctx.jellyfish).toHaveLength(1);
    expect(ctx.jellyfish[0].name).toBe('Codex');
  });

  const plain = (lines: string[]) => lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, ''));
  const settle = (ctx: ReturnType<typeof initTerrarium>, seconds: number) => {
    for (let i = 0; i < seconds * 20; i++) updateTerrarium(ctx, i, 0.05);
  };

  it('fills every row edge to edge at every tank size', () => {
    const ctx = initTerrarium();
    setOctopi(ctx, [{ id: 'a', state: 'processing', name: 'AgentDeck', agentType: 'claude-code' }]);
    setCrayfish(ctx, true, true, 'OpenClaw');
    settle(ctx, 3);
    for (const [w, h] of [[34, 5], [60, 15], [120, 25], [200, 50]]) {
      const lines = plain(renderTerrariumFrame(ctx, w, h, 0));
      expect(lines).toHaveLength(h);
      for (const line of lines) expect([...line].length).toBe(w);
    }
  });

  it('rests an idle agent on the sand and lifts a working one into open water', () => {
    const ctx = initTerrarium();
    setOctopi(ctx, [
      { id: 'idle', state: 'idle', name: 'rest', agentType: 'claude-code' },
      { id: 'work', state: 'processing', name: 'swim', agentType: 'claude-code' },
    ]);
    settle(ctx, 12);
    const scene = renderTerrariumScene(ctx, 120, 24);
    const idle = scene.bodies.find(b => b.id === 'idle')!;
    const work = scene.bodies.find(b => b.id === 'work')!;
    const floor = scene.sandTop[Math.round((idle.left + idle.right) / 2)]!;
    expect(Math.abs(idle.bottom - floor)).toBeLessThanOrEqual(3);
    expect(work.bottom).toBeLessThan(idle.top);
  });

  it('marks needs-you with a solid amber "!" and the crayfish keeps its right-hand territory', () => {
    const ctx = initTerrarium();
    setJellyfish(ctx, [{ id: 'q', state: 'awaiting_permission', name: 'ask', agentType: 'codex-cli' }]);
    setCrayfish(ctx, true, false, 'Gateway');
    settle(ctx, 8);
    const scene = renderTerrariumScene(ctx, 120, 24);
    const text = plain(scene.lines).join('\n');
    expect(text).toContain('!');
    expect(text).not.toContain('?');
    const cf = scene.bodies.find(b => b.id === 'crayfish')!;
    const ask = scene.bodies.find(b => b.id === 'q')!;
    expect((cf.left + cf.right) / 2 / 120).toBeGreaterThan(0.7);
    expect(ask.right / 120).toBeLessThan(0.7);
  });

  it('never lets a tag, spark or bubble cover a body cell', () => {
    const ctx = initTerrarium();
    const sessions = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, state: ['idle', 'processing', 'awaiting_option'][i % 3]!, name: `session-${i}`, agentType: 'claude-code' }));
    setOctopi(ctx, sessions);
    setCrayfish(ctx, true, true, 'OpenClaw');
    settle(ctx, 6);
    const scene = renderTerrariumScene(ctx, 100, 20);
    const cv = scene.canvas!;
    for (let row = 0; row < cv.rows; row++) for (let col = 0; col < cv.width; col++) {
      const g = cv.glyphAt(col, row);
      if (g && g.ch !== '!') expect(cv.cellHasBody(col, row)).toBe(false);
    }
  });

  it('greys out a disconnected agent and flags a sick gateway in its tag', () => {
    const ctx = initTerrarium();
    setOpenCode(ctx, [{ id: 'oc', state: 'disconnected', name: 'OpenCode', agentType: 'opencode' }]);
    setCrayfish(ctx, true, false, 'Gateway', true);
    settle(ctx, 4);
    const text = plain(renderTerrariumFrame(ctx, 100, 20, 0)).join('\n');
    expect(text).toContain('⚠ Gateway');
    expect(text).toContain('OpenCode');
  });

  it('draws only what the agent allow-lists name: an unknown agent gets no creature', () => {
    const ctx = initTerrarium();
    const sessions = [{ id: 'x', state: 'processing', name: 'Future', agentType: 'some-2027-agent' }];
    setOctopi(ctx, sessions); setJellyfish(ctx, sessions); setOpenCode(ctx, sessions); setResidents(ctx, sessions);
    settle(ctx, 2);
    expect(renderTerrariumScene(ctx, 100, 20).bodies).toHaveLength(0);
  });

  it('stays inside its frame budget: render time and streamed bytes', async () => {
    const { FrameDiff } = await import('../tui/frame-diff.js');
    const ctx = initTerrarium();
    setOctopi(ctx, [{ id: 'a', state: 'processing', name: 'AgentDeck', agentType: 'claude-code' }, { id: 'b', state: 'idle', name: 'blog', agentType: 'claude-code' }]);
    setJellyfish(ctx, [{ id: 'c', state: 'awaiting_permission', name: 'codex', agentType: 'codex-cli' }]);
    setCrayfish(ctx, true, true, 'OpenClaw');
    settle(ctx, 4);
    const diff = new FrameDiff();
    const full = diff.render(renderTerrariumFrame(ctx, 120, 24, 0), 120).length;
    let streamed = 0;
    // Measure synchronous renderer work without charging other scheduled
    // processes to this frame. Older Node builds only expose process CPU.
    // Warm the JIT and differ on an independent scene. Keep the measured
    // scene, 40 frame sequence, byte ceiling and CPU budget unchanged.
    const warm = structuredClone(ctx);
    const warmDiff = new FrameDiff();
    for (let i = 0; i < 20; i++) {
      updateTerrarium(warm, i, 0.05);
      warmDiff.render(renderTerrariumFrame(warm, 120, 24, 0), 120);
    }
    const cpu = process.threadCpuUsage ?? process.cpuUsage;
    const t0 = cpu();
    for (let i = 0; i < 40; i++) {
      updateTerrarium(ctx, i, 0.05);
      streamed += diff.render(renderTerrariumFrame(ctx, 120, 24, 0), 120).length;
    }
    const elapsed = cpu(t0);
    const perFrameMs = (elapsed.user + elapsed.system) / 1000 / 40;
    // 20 fps leaves 50 ms; a loaded CI host still has to fit comfortably.
    expect(perFrameMs).toBeLessThan(25);
    // The differ must send well under a full repaint per animated frame.
    expect(streamed / 40).toBeLessThan(full * 0.6);
  });

  it('renderTerrariumFrame too small returns empty', () => {
    const ctx = initTerrarium();
    const lines = renderTerrariumFrame(ctx, 10, 2, 0);
    expect(lines).toHaveLength(0);
  });

  it('updateTerrarium advances bubble positions', () => {
    const ctx = initTerrarium();
    const y0 = ctx.bubbles[0].y;
    updateTerrarium(ctx, 0);
    updateTerrarium(ctx, 1);
    // Bubbles should move up (y decreases)
    expect(ctx.bubbles[0].y).toBeLessThan(y0);
  });
});


describe('canonical colored terminal creatures', () => {
  it('retains all existing terminal footprints at each scale', () => {
    const expected = {
      claudeCode: [[7, 2], [14, 3], [21, 4]], codex: [[5, 2], [10, 4], [15, 6]],
      openClaw: [[8, 2], [16, 4], [24, 6]], openCode: [[5, 3], [5, 5], [6, 7]],
    };
    for (const [glyph, sizes] of Object.entries(expected)) for (const [i, scale] of ['small', 'large', 'xlarge'].entries()) {
      const sprite = canonicalTerminalSprite(glyph, scale as 'small' | 'large' | 'xlarge', '\x1b[38;2;99;102;241m');
      expect(sprite.braille).toHaveLength(sizes[i][1]);
      expect(sprite.braille.every(row => row.length === sizes[i][0])).toBe(true);
      expect(sprite.cells.flat().some(c => c.top || c.bottom)).toBe(true);
    }
    expect(canonicalTerminalSprite('future-agent', 'small', '').braille).toEqual([]);
    expect(canonicalTerminalSprite('__proto__', 'small', '').braille).toEqual([]);
  });

  it('keeps the OpenCode centre transparent instead of erasing water behind it', () => {
    const ring = canonicalTerminalSprite('openCode', 'xlarge', '\x1b[38;2;241;236;236m');
    expect(ring.cells[3][2]).toEqual({ char: ' ', top: null, bottom: null });
    expect(ring.cells[3][3]).toEqual({ char: ' ', top: null, bottom: null });
  });

  it('fills the original Codex marking and does not blink its geometry away', () => {
    const sprite = canonicalTerminalSprite('codex', 'xlarge', '\x1b[38;2;99;102;241m');
    const samples = sprite.cells.flat().flatMap(c => [c.top, c.bottom]).filter(p => p !== null);
    expect(samples.some(p => p.alpha > .8 && p.rgb[0] > 180 && p.rgb[1] > 180)).toBe(true);
    const ctx = initTerrarium(); ctx.bubbles = []; ctx.schools = [];
    setJellyfish(ctx, [{ id: 'canonical', state: 'idle', agentType: 'codex-cli' }]);
    ctx.jellyfish[0].phaseOffset = 0; ctx.jellyfish[0].x = .5; ctx.jellyfish[0].y = .5;
    expect(renderTerrariumFrame(ctx, 120, 25, 0).slice(1)).toEqual(renderTerrariumFrame(ctx, 120, 25, 6).slice(1));
  });

  it('renders bounded lines after multi-color cells and restores each water-row background', () => {
    const ctx = initTerrarium(); ctx.bubbles = []; ctx.schools = [];
    setOctopi(ctx, [{ id: 'canonical', state: 'idle', agentType: 'claude-code' }]);
    setCrayfish(ctx, true, false, undefined, false);
    for (const [width, height] of [[60, 15], [120, 25], [180, 40]]) {
      const lines = renderTerrariumFrame(ctx, width, height, 0);
      expect(lines).toHaveLength(height);
      for (const line of lines) expect(line.replace(/\x1b\[[0-9;]*m/g, '').length).toBe(width);
      expect(lines.some(line => /[▀▄]/.test(line))).toBe(true);
    }
  });
});


it('native canonical cell data is generated by the real TUI sampler', async () => {
  const { readFileSync } = await import('node:fs');
  const { emitTuiCells, OUTPUT } = await import('../../../scripts/generate-tui-creatures.mjs');
  expect(readFileSync(OUTPUT, 'utf8')).toBe(emitTuiCells());
});

it('bounds Swift type checking to one typed frame per initializer', async () => {
  const { emitTuiCells } = await import('../../../scripts/generate-tui-creatures.mjs');
  const source = emitTuiCells();
  const table = source.match(/static let cells: \[String: \[\[TuiCanonicalCell\]\]\] = \[\n([\s\S]*?)\n {4}\]/)?.[1];
  expect(table).toBeDefined();
  const entries = table!.trim().split('\n').map(line => line.trim());
  expect(entries).toHaveLength(12);
  for (const glyph of ['claudeCode', 'codex', 'openClaw', 'openCode']) {
    for (const scale of ['small', 'large', 'xlarge']) {
      expect(entries).toContain(`"${glyph}.${scale}": ${glyph}_${scale},`);
      expect(source).toContain(`private static let ${glyph}_${scale}: [[TuiCanonicalCell]] = [`);
    }
  }
});

it.runIf(process.platform === 'darwin')('executes the native TUI samples against Node colors, coverage and footprints', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'tui-native-parity-'));
  try {
    writeFileSync(join(dir, 'main.swift'), `import Foundation
var output = [[[[String: Any]]]]()
for key in ["claudeCode","codex","openClaw","openCode"] { for scale in ["small","large","xlarge"] {
 for body in [[40.0,73,105],[212.0,231,171]] {
  let rows = TuiCanonicalCells.cells[key + "." + scale]!.map { row in row.map { cell -> [String:Any] in
   func value(_ p:TuiCanonicalPixel?) -> Any { p.map { ["alpha":$0.alpha,"rgb":$0.rgb(body:body)] } ?? NSNull() }
   return ["top":value(cell.top),"bottom":value(cell.bottom)]
  } }
  output.append(rows)
 }
} }
let boundaries = [[99,20],[100,19],[100,20],[159,35],[160,34],[160,35],[160,19]]
let scales = boundaries.map { TuiCanonicalCells.scale(width:$0[0],height:$0[1]) }
print(String(data:try! JSONSerialization.data(withJSONObject:["frames":output as Any,"scales":scales as Any]),encoding:.utf8)!)
`);
    execFileSync('xcrun', ['swiftc', 'apple/AgentDeck/Rendering/TuiCanonicalCells.generated.swift', join(dir, 'main.swift'), '-o', join(dir, 'replay')], { timeout: 30_000 });
    const packet = JSON.parse(execFileSync(join(dir, 'replay'), { encoding: 'utf8', timeout: 10_000 }));
    expect(packet.scales).toEqual(['small','small','large','large','large','xlarge','small']);
    const actual = packet.frames;
    let i = 0;
    for (const glyph of ['claudeCode','codex','openClaw','openCode']) for (const scale of ['small','large','xlarge'] as const) for (const rgb of [[40,73,105],[212,231,171]]) {
      const expected = canonicalTerminalSprite(glyph, scale, `\x1b[38;2;${rgb.join(';')}m`).cells;
      expect(actual[i]).toHaveLength(expected.length);
      for (let y = 0; y < expected.length; y++) for (let x = 0; x < expected[y].length; x++) for (const half of ['top','bottom'] as const) {
        const a = actual[i][y][x][half], e = expected[y][x][half];
        if (!e) expect(a).toBeNull();
        else { expect(a.alpha).toBeCloseTo(e.alpha, 10); for (let c = 0; c < 3; c++) expect(a.rgb[c]).toBeCloseTo(e.rgb[c], 9); }
      }
      i++;
    }
    expect(i).toBe(24);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // swiftc alone may take 30 s on a cold or busy host; the 10 s default timed out a pre-release run.
}, 60_000);


describe('terminal aquarium atmosphere', () => {
  const noon = new Date(2026, 0, 15, 12);
  const issuedAt = noon.getTime();
  const rain = { source: 'met-no', code: 63, issuedAt, validUntil: issuedAt + 60000 };

  it('follows local civil time and ignores future, expired and nonportable weather', () => {
    expect(reefSky(noon).season).toBe('winter');
    expect(reefSky(noon, { southern: true }).season).toBe('summer');
    expect(reefSky(new Date(2026, 0, 15, 0)).daylight).toBeLessThan(reefSky(noon).daylight);
    expect(reefSky(noon, rain).condition).toBe('rain');
    expect(reefSky(noon, { ...rain, code: 75 }).condition).toBe('snow');
    expect(reefSky(new Date(issuedAt - 1), rain).condition).toBeUndefined();
    expect(reefSky(new Date(rain.validUntil), rain).condition).toBeUndefined();
    expect(reefSky(noon, { ...rain, source: 'apple-weather' }).condition).toBeUndefined();
  });

  it('shows the lit side in one cell and leaves a new or obscured moon out', () => {
    const ctx = initTerrarium();
    const midnight = { ...reefSky(new Date(2026, 0, 15, 0)), orbit: 0.5 };
    const compact = (fraction: number, right: boolean, condition?: string) => {
      const sky = { ...midnight, condition, moon: { fraction, right } };
      const scene = renderTerrariumScene(ctx, 81, 8, sky);
      expect(displayWidth(scene.lines[0]!)).toBe(81);
      return scene.canvas!.glyphAt(40, 0)?.ch;
    };
    expect(compact(0, true)).toBeUndefined();
    expect(compact(0.15, true)).toBe('☽');
    expect(compact(0.15, false)).toBe('☾');
    expect(compact(0.5, true)).toBe('◗');
    expect(compact(0.5, false)).toBe('◖');
    expect(compact(1, true)).toBe('⬤');
    expect(compact(1, true, 'cloud')).toBeUndefined();
  });

  it('mirrors the illuminated pixels of the expanded moon without covering them with bubbles', () => {
    const ctx = initTerrarium();
    ctx.bubbles[0]!.x = 40 / 81;
    ctx.bubbles[0]!.y = 3 / 60;
    const midnight = { ...reefSky(new Date(2026, 0, 15, 0)), orbit: 0.5 };
    const disc = (right: boolean) => renderTerrariumScene(ctx, 81, 30, {
      ...midnight, moon: { fraction: 0.5, right },
    }).canvas!;
    const waxing = disc(true);
    const waning = disc(false);
    expect(waxing.glyphAt(40, 1)).toBeUndefined();
    expect(waxing.get(42, 3)[0]).toBeGreaterThan(waning.get(42, 3)[0]);
    expect(waxing.get(38, 3)[0]).toBeLessThan(waning.get(38, 3)[0]);
  });

  it('keeps the roster and request markers in place at compact and full size', () => {
    const ctx = initTerrarium();
    setJellyfish(ctx, [{ id: 'q', state: 'awaiting_permission', name: 'ask', agentType: 'codex-cli' }]);
    updateTerrarium(ctx, 0, 0.05); // Place newly bound residents before comparing frames.
    for (const [width, height] of [[38, 8], [120, 32]] as const) {
      const dry = renderTerrariumScene(ctx, width, height, reefSky(noon));
      const wet = renderTerrariumScene(ctx, width, height, reefSky(noon, rain));
      expect(wet.lines).toHaveLength(height);
      expect(wet.lines).not.toEqual(dry.lines);
      expect(wet.bodies).toEqual(dry.bodies);
      expect(wet.bodies).toHaveLength(1);
      expect(wet.lines.join('')).toContain('!');
    }
  });

  it('fetches once across frames and discards a late response after a socket switch', async () => {
    const weather = new ReefWeather();
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>(done => { resolve = done; });
    const fetchWeather = vi.spyOn(localPeer, 'fetchLocalOperator')
      .mockReturnValueOnce(pending).mockResolvedValue(Response.json({ ...rain, code: 75 }));
    try {
      weather.current(9120, noon);
      weather.current(9120, noon);
      expect(fetchWeather).toHaveBeenCalledTimes(1);
      expect(fetchWeather).toHaveBeenCalledWith(9120, '/dashboard/atmosphere', {
        signal: expect.any(AbortSignal), redirect: 'error',
      });
      weather.reset();
      expect(fetchWeather.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
      weather.current(9121, noon);
      await vi.waitFor(() => expect(weather.current(9121, noon).condition).toBe('snow'));
      resolve(Response.json(rain));
      await new Promise(done => setImmediate(done));
      expect(weather.current(9121, noon).condition).toBe('snow');
    } finally {
      fetchWeather.mockRestore();
    }
  });
});
