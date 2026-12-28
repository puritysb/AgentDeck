/**
 * TUI Terrarium — a living reef drawn into terminal cells.
 *
 * Rendering (see reef-canvas.ts): every cell is two truecolor pixels, so the
 * tank is `cols × rows*2` pixels, with one glyph layer on top for bubbles,
 * sparks and name tags. The scene is simulated in seconds, not frames, so the
 * dashboard may draw at any rate.
 *
 * Back to front: water gradient with a moving surface, drifting light shafts,
 * a far rock ridge, swaying kelp and an anemone, rippled sand with caustics,
 * marine snow, rising bubbles, a neon-tetra shoal (boids), and the agents.
 *
 * Agents keep their canonical marks (OFFICIAL_DOT_GLYPHS, area sampled — never
 * redrawn by hand) and share one behaviour grammar (DESIGN.md §6.4):
 * - idle: rests on the sand over its own shadow, now and then a small hop that
 *   puffs silt; disconnected rests dim and grey
 * - working: swims a slow patrol in open water with a cyan glow, a cyan
 *   orbiting spark and a bubble trail; the shoal is drawn toward it
 * - needs you: rises to mid-water, amber halo breathing, a solid amber `!`
 * - OpenClaw gateway crayfish keeps its floor territory on the right
 *   (TERRARIUM_RULES.crayfish); routing lifts it with signal rings
 * Agents share the floor left of the crayfish's clear line, evenly spaced.
 */

import { terminalCaps } from './ansi.js';
import type { ReefSky } from './atmosphere.js';
import { NATIVE_AQUARIUM_LAYOUT, TERRARIUM_RULES, UI, Coral, Kelp, Tide, agentBrandColor, moonRow, type AgentType } from '@agentdeck/shared';
import { OFFICIAL_DOT_GLYPHS, OFFICIAL_DOT_GLYPH_SIZE, OFFICIAL_STANDARD_FEATURES } from '../pixoo/official-dot-glyphs.generated.js';
import { ReefCanvas, desaturate, hexRGB, mix, scale, type RGB } from './reef-canvas.js';

// ===== Canonical sprite sampling =====

type SpriteScale = 'small' | 'large' | 'xlarge';

export const TUI_SPRITE_SCALE_RULES = [
  { scale: 'xlarge', minWidth: 160, minHeight: 35 },
  { scale: 'large', minWidth: 100, minHeight: 20 },
] as const;

// Cell footprints of the canonical half-block sprites. The live aquarium sizes
// its creatures from the tank instead; these remain the source the native
// Device Preview mirror is generated from (scripts/generate-tui-creatures.mjs).
const TERMINAL_FOOTPRINTS = {
  claudeCode: { small: [7, 2], large: [14, 3], xlarge: [21, 4] },
  codex: { small: [5, 2], large: [10, 4], xlarge: [15, 6] },
  openClaw: { small: [8, 2], large: [16, 4], xlarge: [24, 6] },
  openCode: { small: [5, 3], large: [5, 5], xlarge: [6, 7] },
  antigravity: { small: [5, 2], large: [10, 4], xlarge: [15, 6] },
  kiro: { small: [5, 2], large: [10, 4], xlarge: [15, 6] },
  hermes: { small: [5, 2], large: [10, 4], xlarge: [15, 6] },
} as const;
type GlyphKey = keyof typeof TERMINAL_FOOTPRINTS;
const GLYPH_AGENT: Record<GlyphKey, string> = {
  claudeCode: 'claude-code', codex: 'codex-cli', openClaw: 'openclaw', openCode: 'opencode',
  antigravity: 'antigravity', kiro: 'kiro-cli', hermes: 'hermes',
};
interface TerminalPixel { rgb: number[]; alpha: number; }
interface TerminalCell { char: string; top: TerminalPixel | null; bottom: TerminalPixel | null; }
interface TerminalSprite { braille: string[]; cells: TerminalCell[][]; color: string; }

/** Premultiplied canonical mark with its semantic feature layers composited. */
function canonicalLayers(key: GlyphKey, rgb: number[]): { alpha: number[]; channels: number[][] } {
  const n = OFFICIAL_DOT_GLYPH_SIZE;
  const mask = OFFICIAL_DOT_GLYPHS[key];
  const alpha = Array.from(mask, a => a / 255);
  const channels = alpha.map(a => rgb.map(c => c * a));
  for (const layer of OFFICIAL_STANDARD_FEATURES[key]) for (let y = 0; y < layer.height; y++) for (let x = 0; x < layer.width; x++) {
    const i = (layer.y + y) * n + layer.x + x, a = layer.alpha[y * layer.width + x] / 255;
    channels[i] = channels[i].map((c, channel) => c * (1 - a) + layer.rgb[channel] * a);
    alpha[i] = alpha[i] * (1 - a) + a;
  }
  return { alpha, channels };
}

/** Area-sample the canonical mark into a `side × side` pixel square. */
function areaSampler(key: GlyphKey, rgb: number[], side: number) {
  const n = OFFICIAL_DOT_GLYPH_SIZE;
  const { alpha, channels } = canonicalLayers(key, rgb);
  return (x: number, y: number): TerminalPixel | null => {
    if (x < 0 || y < 0 || x >= side || y >= side) return null;
    const x0 = x * n / side, x1 = (x + 1) * n / side, y0 = y * n / side, y1 = (y + 1) * n / side;
    const sum = [0, 0, 0]; let a = 0;
    for (let sy = Math.floor(y0); sy < Math.ceil(y1); sy++) for (let sx = Math.floor(x0); sx < Math.ceil(x1); sx++) {
      const weight = (Math.min(x1, sx + 1) - Math.max(x0, sx)) * (Math.min(y1, sy + 1) - Math.max(y0, sy));
      const i = sy * n + sx; a += alpha[i] * weight;
      channels[i].forEach((c, k) => { sum[k] += c * weight; });
    }
    if (a === 0) return null;
    return { rgb: sum.map(c => c / a), alpha: Math.min(1, a / ((x1 - x0) * (y1 - y0))) };
  };
}

function glyphRGB(key: GlyphKey, color: string): number[] {
  const hex = agentBrandColor(GLYPH_AGENT[key] as AgentType);
  const sourceRGB = color.match(/38;2;(\d+);(\d+);(\d+)m/);
  return sourceRGB ? sourceRGB.slice(1).map(Number) : [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

export function canonicalTerminalSprite(glyph: string, scale: SpriteScale, color: string): TerminalSprite {
  if (!Object.hasOwn(TERMINAL_FOOTPRINTS, glyph)) return { braille: [], cells: [], color };
  const key = glyph as GlyphKey;
  const [cols, rows] = TERMINAL_FOOTPRINTS[key][scale];
  const side = Math.min(cols, rows * 2), left = Math.floor((cols - side) / 2), top = Math.floor((rows * 2 - side) / 2);
  const sampleSquare = areaSampler(key, glyphRGB(key, color), side);
  const sample = (x: number, y: number) => sampleSquare(x - left, y - top);
  const cells = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => {
    const upper = sample(col, row * 2), lower = sample(col, row * 2 + 1);
    return { char: upper ? '▀' : lower ? '▄' : ' ', top: upper, bottom: lower };
  }));
  return { braille: cells.map(row => row.map(c => c.char).join('')), cells, color };
}

/** Body colours of the marks in the tank (unchanged from the cell sprites). */
const BODY_RGB: Record<GlyphKey, RGB> = {
  claudeCode: [192, 112, 88],
  codex: [99, 102, 241],
  openClaw: [255, 77, 77],
  openCode: [241, 236, 236],
  antigravity: hexRGB(agentBrandColor('antigravity' as AgentType)),
  kiro: hexRGB(agentBrandColor('kiro-cli' as AgentType)),
  hermes: hexRGB(agentBrandColor('hermes' as AgentType)),
};

type PixelSprite = Array<Array<TerminalPixel | null>>;
const spriteCache = new Map<string, PixelSprite>();
function pixelSprite(key: GlyphKey, side: number): PixelSprite {
  const id = `${key}:${side}`;
  let sprite = spriteCache.get(id);
  if (!sprite) {
    const sample = areaSampler(key, BODY_RGB[key], side);
    sprite = Array.from({ length: side }, (_, y) => Array.from({ length: side }, (_, x) => sample(x, y)));
    spriteCache.set(id, sprite);
  }
  return sprite;
}

// ===== Palette =====

const P = {
  surface: [58, 120, 150] as RGB,
  shallow: [22, 70, 100] as RGB,
  mid: hexRGB(UI.waterMid),
  deep: [6, 18, 32] as RGB,
  shaft: [46, 92, 96] as RGB,
  foam: [170, 222, 240] as RGB,
  sun: hexRGB(Tide.s100),
  sand: [168, 146, 104] as RGB,
  sandDark: [96, 82, 60] as RGB,
  sandLit: [222, 204, 160] as RGB,
  caustic: [80, 96, 80] as RGB,
  rockFar: [16, 44, 60] as RGB,
  rock: [58, 74, 82] as RGB,
  rockLit: [104, 126, 128] as RGB,
  kelpDark: hexRGB(Kelp.s700),
  kelp: hexRGB(Kelp.s500),
  kelpLit: hexRGB(Kelp.s300),
  anemone: hexRGB(Coral.s500),
  anemoneTip: [255, 170, 140] as RGB,
  tetraNeon: [0, 200, 255] as RGB,
  tetraRed: [235, 70, 60] as RGB,
  tetraSilver: [170, 186, 196] as RGB,
  bubble: [160, 214, 240] as RGB,
  snow: [120, 150, 160] as RGB,
  cyan: hexRGB(UI.cyan),
  attn: hexRGB(UI.attn),
  tagText: hexRGB(UI.hudText),
  tagSub: hexRGB(UI.hudSubtext),
  tagBg: [6, 14, 22] as RGB,
  error: hexRGB(UI.error),
  voiceListen: [0, 220, 220] as RGB,
  voiceSpeak: [80, 220, 80] as RGB,
  voiceThink: [220, 180, 50] as RGB,
};

// ===== Model =====

interface Fish { x: number; y: number; vx: number; vy: number; phase: number; }
interface FishSchool { fish: Fish[]; centerX: number; centerY: number; }
interface Bubble { x: number; y: number; char: string; speed: number; size: number; wobble: number; }
interface Silt { x: number; y: number; vx: number; vy: number; life: number; }

interface CreatureBase {
  id: string; x: number; y: number; homeX: number; state: string; name?: string; phaseOffset: number;
  vx?: number; vy?: number;
  /** Seconds until the next idle hop; and the hop clock while one runs. */
  nextHop?: number; hop?: number;
  /** Seconds until the next trail bubble while working. */
  trail?: number;
}
export type OctopusInstance = CreatureBase;
export type JellyfishInstance = CreatureBase;
export type OpenCodeInstance = CreatureBase;
export type ResidentGlyph = 'antigravity' | 'kiro' | 'hermes';
export interface ResidentInstance extends CreatureBase { glyph: ResidentGlyph; }
interface CrayfishState {
  visible: boolean; routing: boolean; sick: boolean; x: number; y: number; name?: string;
  vy?: number; homeX?: number;
}

interface TerrariumContext {
  /** Simulation clock in seconds. */
  time: number;
  bubbles: Bubble[];
  silt: Silt[];
  schools: FishSchool[];
  octopi: OctopusInstance[];
  jellyfish: JellyfishInstance[];
  opencode: OpenCodeInstance[];
  residents: ResidentInstance[];
  crayfish: CrayfishState;
  voiceAssistantState: string;
  /** Pixel aspect of the last rendered tank (width / pixel height). */
  aspect: number;
}

const RESIDENT_GLYPH: Record<string, ResidentGlyph> = {
  antigravity: 'antigravity', 'kiro-cli': 'kiro', 'kiro-ide': 'kiro', hermes: 'hermes',
};

/** Normalized depth of the sand line (pixel rows below it are seabed). */
const SAND_Y = 0.86;
const BUBBLE_CHARS = ['°', '∘', 'o', '○'];
const MAX_BUBBLES = 48;

function newBubble(x: number, y: number, size = Math.random()): Bubble {
  const s = Math.min(3, Math.floor(size * 4));
  return { x, y, size: s, char: BUBBLE_CHARS[s]!, speed: 0.05 + s * 0.025 + Math.random() * 0.03, wobble: Math.random() * 6.28 };
}

function initSchool(count: number, seed: number): FishSchool {
  const fish: Fish[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    fish.push({
      x: 0.4 + seed * 0.2 + Math.cos(angle) * 0.08,
      y: 0.3 + Math.sin(angle) * 0.06,
      vx: (seed % 2 === 0 ? 1 : -1) * (0.03 + Math.random() * 0.02),
      vy: (Math.random() - 0.5) * 0.02,
      phase: Math.random() * 6.28,
    });
  }
  return { fish, centerX: 0.4 + seed * 0.2, centerY: 0.3 + seed * 0.1 };
}

export function initTerrarium(): TerrariumContext {
  const bubbles: Bubble[] = [];
  for (let i = 0; i < 8; i++) bubbles.push(newBubble(0.1 + Math.random() * 0.8, 0.3 + Math.random() * 0.55));
  return {
    time: 0,
    bubbles,
    silt: [],
    schools: [initSchool(6, 0), initSchool(5, 1)],
    octopi: [],
    jellyfish: [],
    opencode: [],
    residents: [],
    crayfish: { visible: false, routing: false, sick: false, x: TERRARIUM_RULES.crayfish.homeX, y: 1 },
    voiceAssistantState: 'disabled',
    aspect: 3,
  };
}

// ===== Session → creature binding =====

type SessionLike = { id?: string; state: string; name?: string; agentType?: string };

function displayNames(list: SessionLike[]): string[] {
  const counts = new Map<string, number>();
  for (const s of list) counts.set(s.name || '', (counts.get(s.name || '') || 0) + 1);
  const seq = new Map<string, number>();
  return list.map(s => {
    const base = s.name || '';
    const n = (seq.get(base) || 0) + 1;
    seq.set(base, n);
    return (counts.get(base) || 0) > 1 ? `${base} #${n}` : base;
  });
}

function bind<T extends CreatureBase>(existing: T[], list: SessionLike[], prefix: string, make: (s: SessionLike, i: number) => Partial<T>): T[] {
  const names = displayNames(list);
  return list.map((s, i) => {
    const id = s.id || `${prefix}-${i}`;
    const prior = existing.find(o => o.id === id);
    const extra = make(s, i);
    if (prior) {
      Object.assign(prior, extra, { state: s.state, name: names[i] || undefined });
      return prior;
    }
    // x < 0: not placed yet — the next update puts it at its floor home.
    return {
      id, x: -1, y: 1, homeX: 0.3, state: s.state, name: names[i] || undefined,
      phaseOffset: Math.floor(Math.random() * 40), vx: 0, vy: 0, nextHop: 6 + Math.random() * 14, hop: 0, trail: 0,
      ...extra,
    } as T;
  });
}

export function setOctopi(ctx: TerrariumContext, sessions: SessionLike[]): void {
  // Allow-list, not a deny-list: every agent added later once swam as Claude.
  // An unknown agent renders as nothing (AGENTS.md wire semantics). Mirrors
  // `isOctopusAgent` (Swift) / `isOctopusAgentType` (Kotlin).
  ctx.octopi = bind(ctx.octopi, sessions.filter(s => (s.agentType as string) === 'claude-code'), 'oct', () => ({}));
}

export function setJellyfish(ctx: TerrariumContext, sessions: SessionLike[]): void {
  ctx.jellyfish = bind(ctx.jellyfish, sessions.filter(s => s.agentType === 'codex-cli' || s.agentType === 'codex-app'), 'jf', () => ({}));
}

export function setOpenCode(ctx: TerrariumContext, sessions: SessionLike[]): void {
  ctx.opencode = bind(ctx.opencode, sessions.filter(s => s.agentType === 'opencode'), 'oc', () => ({}));
}

export function setResidents(ctx: TerrariumContext, sessions: SessionLike[]): void {
  ctx.residents = bind(ctx.residents, sessions.filter(s => RESIDENT_GLYPH[s.agentType ?? ''] !== undefined), 'res',
    s => ({ glyph: RESIDENT_GLYPH[s.agentType!]! }));
}

export function setCrayfish(ctx: TerrariumContext, visible: boolean, routing: boolean, name?: string, sick?: boolean): void {
  ctx.crayfish.visible = visible;
  ctx.crayfish.routing = routing;
  ctx.crayfish.sick = sick || false;
  if (name !== undefined) ctx.crayfish.name = name;
}

export function setVoiceAssistantState(ctx: TerrariumContext, state: string): void {
  ctx.voiceAssistantState = state;
}

interface Mover { c: CreatureBase; key: GlyphKey; }
function movers(ctx: TerrariumContext): Mover[] {
  return [
    ...ctx.octopi.map(c => ({ c, key: 'claudeCode' as GlyphKey })),
    ...ctx.jellyfish.map(c => ({ c, key: 'codex' as GlyphKey })),
    ...ctx.opencode.map(c => ({ c, key: 'openCode' as GlyphKey })),
    ...ctx.residents.map(c => ({ c, key: c.glyph as GlyphKey })),
  ];
}

const isWorking = (s: string) => s === 'processing';
const isAwaiting = (s: string) => s.startsWith('awaiting');
const isOffline = (s: string) => s === 'disconnected';

// ===== Simulation =====

/**
 * Advance the reef by `dt` seconds. `frame` is kept for callers that count
 * ticks; only `dt` moves the simulation.
 */
export function updateTerrarium(ctx: TerrariumContext, _frame: number, dt = 0.1): void {
  dt = Math.max(0, Math.min(0.25, dt));
  ctx.time += dt;
  const t = ctx.time;
  const all = movers(ctx);

  // Floor homes: one even spread over the open sand left of the crayfish's
  // clear line (TERRARIUM_RULES.crayfish.clearMaxX), whatever the species mix.
  const lo = 0.1, hi = ctx.crayfish.visible ? TERRARIUM_RULES.crayfish.clearMaxX : 0.9;
  all.forEach(({ c }, i) => { c.homeX = all.length === 1 ? Math.min(hi, 0.34) : lo + (i + 0.5) * (hi - lo) / all.length; });

  for (const { c } of all) {
    if (c.x < 0) c.x = c.homeX;
    const phase = c.phaseOffset * 0.37;
    let tx = c.homeX, ty = 1, k = 2.2, damp = 2.6;
    if (isWorking(c.state)) {
      tx = c.homeX + 0.09 * Math.sin(t * 0.33 + phase) + 0.03 * Math.sin(t * 0.9 + phase * 2);
      ty = 0.3 + 0.1 * Math.sin(t * 0.52 + phase * 1.7);
      k = 1.4; damp = 1.8;
    } else if (isAwaiting(c.state)) {
      tx = c.homeX; ty = 0.46 + 0.02 * Math.sin(t * 1.4 + phase);
      k = 2.6; damp = 3;
    }
    tx = Math.max(0.06, Math.min(0.94, tx));
    c.vx = ((c.vx ?? 0) + ((tx - c.x) * k - (c.vx ?? 0) * damp) * dt);
    c.vy = ((c.vy ?? 0) + ((ty - c.y) * k - (c.vy ?? 0) * damp) * dt);
    c.x += c.vx * dt;
    c.y = Math.min(1, c.y + c.vy * dt);

    // Idle hop: a short lift off the sand that ends in a puff of silt.
    const resting = !isWorking(c.state) && !isAwaiting(c.state) && !isOffline(c.state) && c.y > 0.97;
    if ((c.hop ?? 0) > 0) {
      c.hop = (c.hop ?? 0) + dt;
      if (c.hop > 1.1) {
        c.hop = 0;
        for (let i = 0; i < 6; i++) ctx.silt.push({ x: c.x + (Math.random() - 0.5) * 0.04, y: SAND_Y - 0.01, vx: (Math.random() - 0.5) * 0.12, vy: -0.05 - Math.random() * 0.08, life: 1.2 + Math.random() });
      }
    } else if (resting) {
      c.nextHop = (c.nextHop ?? 10) - dt;
      if (c.nextHop <= 0) { c.hop = dt; c.nextHop = 9 + Math.random() * 16; }
    }

    // Working: a trail of small bubbles from the top of the body.
    if (isWorking(c.state)) {
      c.trail = (c.trail ?? 0) - dt;
      if (c.trail <= 0 && ctx.bubbles.length < MAX_BUBBLES) {
        ctx.bubbles.push(newBubble(c.x + (Math.random() - 0.5) * 0.02, c.y - 0.12, Math.random() * 0.5));
        c.trail = 0.35 + Math.random() * 0.4;
      }
    }
  }

  // Keep bodies from stacking: horizontal separation.
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!.c, b = all[j]!.c;
    const dx = b.x - a.x, dy = b.y - a.y;
    if (Math.abs(dx) < 0.07 && Math.abs(dy) < 0.25) {
      const push = (0.07 - Math.abs(dx)) * 1.5 * dt * (dx >= 0 ? 1 : -1);
      a.x -= push; b.x += push;
    }
  }

  // Crayfish: floor at its home, lifted while routing.
  const cf = ctx.crayfish;
  const cfTarget = cf.routing ? 0.5 : 1;
  cf.vy = (cf.vy ?? 0) + ((cfTarget - cf.y) * 1.8 - (cf.vy ?? 0) * 2.4) * dt;
  cf.y = Math.min(1, cf.y + cf.vy * dt);
  cf.x = TERRARIUM_RULES.crayfish.homeX + (cf.routing ? 0.02 * Math.sin(t * 0.7) : 0);

  // Bubbles rise, wobble and pop at the surface; the vent keeps a slow supply.
  for (const b of ctx.bubbles) {
    b.y -= b.speed * dt;
    b.x += Math.sin(t * 2.2 + b.wobble) * 0.008 * dt * 3;
  }
  ctx.bubbles = ctx.bubbles.filter(b => b.y > 0.05);
  const ambient = ctx.bubbles.length;
  if (ambient < 8 || (ambient < 14 && Math.random() < dt * 0.9)) {
    const vent = Math.random() < 0.6 ? 0.9 : 0.06;
    ctx.bubbles.push(newBubble(vent + (Math.random() - 0.5) * 0.02, SAND_Y - 0.02));
  }

  for (const s of ctx.silt) {
    s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 0.06 * dt; s.vx *= 1 - dt; s.life -= dt;
  }
  ctx.silt = ctx.silt.filter(s => s.life > 0 && s.y < SAND_Y);

  // Shoal: boids (cohesion, separation, alignment) around a wandering centre,
  // drawn toward whichever agent is working and away from every body.
  const attract = all.find(m => isWorking(m.c.state))?.c ?? (cf.visible && cf.routing ? cf : undefined);
  const aspect = ctx.aspect;
  for (let si = 0; si < ctx.schools.length; si++) {
    const school = ctx.schools[si]!;
    school.centerX = 0.5 + 0.34 * Math.sin(t * 0.07 * (1 + si * 0.5) + si * 2);
    school.centerY = 0.32 + 0.16 * Math.cos(t * 0.11 * (0.8 + si * 0.4) + si);
    let tx = school.centerX, ty = school.centerY;
    if (attract) { tx = tx * 0.6 + attract.x * 0.4; ty = ty * 0.6 + (attract.y - 0.12) * 0.4; }
    let avx = 0, avy = 0;
    for (const f of school.fish) { avx += f.vx; avy += f.vy; }
    avx /= school.fish.length; avy /= school.fish.length;
    for (const f of school.fish) {
      let ax = (tx - f.x) * 0.25 + (avx - f.vx) * 0.6;
      let ay = (ty - f.y) * 0.25 + (avy - f.vy) * 0.6;
      for (const o of school.fish) {
        if (o === f) continue;
        const sx = (f.x - o.x) * aspect, sy = f.y - o.y;
        const d = Math.hypot(sx, sy);
        if (d > 0 && d < 0.16) { ax += (sx / d) * 0.5 * (1 - d / 0.16) / aspect; ay += (sy / d) * 0.5 * (1 - d / 0.16); }
      }
      for (const { c } of all) {
        const sx = (f.x - c.x) * aspect, sy = f.y - (Math.min(c.y, 1) - 0.1);
        const d = Math.hypot(sx, sy);
        if (d > 0 && d < 0.22) { ax += (sx / d) * 0.6 / aspect; ay += (sy / d) * 0.6; }
      }
      f.vx += ax * dt; f.vy += ay * dt;
      const sp = Math.hypot(f.vx * aspect, f.vy);
      const max = 0.32, min = 0.08;
      if (sp > max) { f.vx *= max / sp; f.vy *= max / sp; }
      if (sp < min && sp > 0) { f.vx *= min / sp; f.vy *= min / sp; }
      f.x += f.vx * dt / aspect * 0.6; f.y += f.vy * dt * 0.6;
      if (f.x > 0.96) { f.x = 0.96; f.vx = -Math.abs(f.vx); }
      if (f.x < 0.04) { f.x = 0.04; f.vx = Math.abs(f.vx); }
      if (f.y > 0.72) { f.y = 0.72; f.vy = -Math.abs(f.vy); }
      if (f.y < 0.12) { f.y = 0.12; f.vy = Math.abs(f.vy); }
    }
  }
}

// ===== Rendering =====

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

interface Env { W: number; H: number; sandTop: Int16Array; skyDepth: number; }

function sandLine(W: number, H: number): Int16Array {
  const top = new Int16Array(W);
  const base = H * SAND_Y;
  for (let x = 0; x < W; x++) {
    top[x] = Math.round(base + Math.sin(x * 0.045 + 1.3) * H * 0.025 + Math.sin(x * 0.13) * 0.6);
  }
  return top;
}

const skyRules = NATIVE_AQUARIUM_LAYOUT.atmosphere;

// Text symbols with neutral East Asian width keep the terminal grid intact.
function compactMoon({ fraction, right }: ReefSky['moon']): string {
  if (fraction < 1 / 3) return right ? '☽' : '☾';
  if (fraction < 2 / 3) return right ? '◗' : '◖';
  return '⬤';
}

function drawAtmosphere(cv: ReefCanvas, sky: ReefSky, t: number, depth: number): void {
  const { daylight, twilight, condition, season, moon, night, visibility } = sky;
  const tint = season === 'spring' ? P.kelpLit : season === 'summer' ? P.kelp
    : season === 'autumn' ? P.anemone : P.foam;
  const overcast = condition && condition !== 'clear';
  const light = overcast ? skyRules.lightOvercast : skyRules.lightClear;
  const tintDepth = Math.max(1, depth);
  for (let y = 0; y < tintDepth; y++) {
    const fade = 1 - y / tintDepth;
    for (let x = 0; x < cv.width; x++) {
      cv.blend(x, y, tint, fade * (skyRules.lightBase + daylight * light));
      cv.blend(x, y, P.anemone, fade * twilight * light);
      cv.blend(x, y, P.deep, fade * (1 - daylight) * skyRules.shadow);
      if (overcast) cv.blend(x, y, condition === 'storm' ? P.deep : P.tetraSilver,
        fade * (condition === 'fog' ? skyRules.mist : skyRules.haze));
    }
  }
  // Reserve tiny tanks for the residents. Larger tanks get one-cell marks
  // or the shared sprite when the surface has seven half-block rows.
  if (!depth) return;
  const { sun, orbitInset, moonCutoff, diskOpacity } = skyRules;
  const center = Math.round((cv.width - 1) * (orbitInset + sky.orbit * (1 - 2 * orbitInset)));
  const visible = !overcast && visibility > 0 && (!night || moon.fraction >= moonCutoff);
  const large = depth >= sun.length;
  const radius = large ? Math.floor(sun.length / 2) : 0;
  if (visible) {
    const color = night ? P.foam : P.sun;
    const opacity = diskOpacity * visibility;
    if (large) {
      const arc = skyRules.orbitLow - skyRules.orbitRise * Math.sin(sky.orbit * Math.PI);
      const top = Math.max(0, Math.round(depth * arc - sun.length / 2));
      const lit = night ? moon : { fraction: 1, right: true };
      for (let y = 0; y < sun.length; y++) {
        const { start, end, fringe, partial } = moonRow(y, lit);
        for (let i = start; i < end; i++) {
          cv.blend(center + i - radius, top + y, color, opacity);
        }
        if (partial > 0) cv.blend(center + fringe - radius, top + y, color, opacity * partial);
      }
    } else {
      const background = mix(cv.get(center, 0), cv.get(center, 1), 0.5);
      cv.glyph(center, 0, { ch: night ? compactMoon(moon) : '☼', rgb: mix(background, color, opacity), z: 1 });
    }
  }
  const rain = condition === 'rain' || condition === 'storm';
  const snow = condition === 'snow';
  if (!rain && !snow && (overcast || !night)) return;
  const count = Math.min(skyRules.maxDrops, Math.max(2, Math.floor(cv.width / 8)));
  const tick = Math.floor(t * skyRules.pixelHz);
  for (let i = 0; i < count; i++) {
    const x = Math.floor((i + hash(i)) * cv.width / count);
    const phase = ((rain ? skyRules.rainStep : 1) * tick + i * skyRules.phaseStride) % skyRules.cycle / skyRules.cycle;
    if (rain || snow) {
      if (depth < 3) {
        cv.glyph(x, 0, { ch: snow ? '*' : phase < skyRules.splashStart ? '/' : '-',
          rgb: mix(P.surface, P.foam, 1 - phase), z: 1 });
        continue;
      }
      const y = Math.floor(phase * depth);
      cv.blend(x, y, P.foam, snow ? 0.95 : 0.66);
      if (rain && phase >= skyRules.splashStart) cv.blend(x + 1, y, P.foam, 1 - phase);
    } else if (!visible || Math.abs(x - center) > Math.max(1, radius * skyRules.starClearance)) {
      const starY = skyRules.starTop + hash(i + 1) * skyRules.starDepth;
      cv.blend(x, Math.floor(starY * depth), P.foam, 0.48 * visibility);
    }
  }
}

function drawWater(cv: ReefCanvas, env: Env, t: number, sky?: ReefSky): void {
  const { W, H, skyDepth } = env;
  for (let x = 0; x < W; x++) {
    const surf = skyDepth + 1 + Math.round(Math.sin(x * 0.3 + t * 1.7) * 0.55 + Math.sin(x * 0.11 - t * 0.9) * 0.45);
    for (let y = 0; y < H; y++) {
      const d = y / H;
      let c: RGB = d < 0.45 ? mix(P.shallow, P.mid, d / 0.45) : mix(P.mid, P.deep, Math.min(1, (d - 0.45) / 0.55));
      if (y < surf) c = mix(P.surface, P.shallow, y / Math.max(1, surf));
      cv.set(x, y, c);
      if (y === surf) {
        const sparkle = Math.sin(x * 0.9 + t * 3.1) * Math.sin(x * 0.23 - t * 1.3);
        cv.blend(x, y, P.foam, 0.28 + Math.max(0, sparkle) * 0.45);
      }
    }
  }
  if (sky) drawAtmosphere(cv, sky, t, skyDepth);
  // Light shafts: three slanted bands drifting slowly, fading with depth.
  t = Math.floor(t * 2) / 2;
  for (let k = 0; k < 3; k++) {
    const center = W * (0.2 + 0.3 * k) + Math.sin(t * 0.13 + k * 2.1) * W * 0.08;
    const width = Math.max(3, W * (0.04 + 0.02 * Math.sin(t * 0.21 + k)));
    const strength = (0.32 + 0.14 * Math.sin(t * 0.37 + k * 1.7))
      * (sky ? sky.daylight * (sky.condition && sky.condition !== 'clear' ? 0.4 : 1) : 1);
    for (let y = skyDepth; y < H; y++) {
      const fade = Math.pow(1 - y / H, 1.6) * strength;
      const cx = center + y * 0.55;
      for (let x = Math.floor(cx - width); x <= Math.ceil(cx + width); x++) {
        const u = 1 - Math.abs(x - cx) / width;
        if (u > 0) cv.add(x, y, P.shaft, u * u * fade);
      }
    }
  }
}

function drawRidge(cv: ReefCanvas, env: Env): void {
  const { W, H, sandTop } = env;
  for (let x = 0; x < W; x++) {
    const h = H * (0.1 + 0.07 * Math.sin(x * 0.05 + 2) + 0.05 * Math.sin(x * 0.017 + 4) + 0.02 * Math.sin(x * 0.21));
    const top = Math.round(sandTop[x]! - h);
    for (let y = Math.max(0, top); y < sandTop[x]!; y++) cv.blend(x, y, P.rockFar, 0.7);
  }
}

function drawSand(cv: ReefCanvas, env: Env, t: number): void {
  const { W, H, sandTop } = env;
  for (let x = 0; x < W; x++) {
    const top = sandTop[x]!;
    const crest = sandTop[x]! < (sandTop[x - 1] ?? top) || (sandTop[x]! < (sandTop[x + 1] ?? top));
    for (let y = top; y < H; y++) {
      const depth = (y - top) / Math.max(1, H - top);
      const grain = hash(x * 7.3 + y * 13.1) * 0.16 - 0.08;
      let c = mix(P.sand, P.sandDark, Math.min(1, depth * 0.9 + grain + 0.1));
      if (y === top) c = crest ? P.sandLit : mix(P.sand, P.sandLit, 0.35);
      cv.set(x, y, c);
      // Caustics: interfering ripples of light on the top of the seabed.
      if (y <= top + 1) {
        const v = Math.sin(x * 0.42 + t * 1.3) + Math.sin(x * 0.17 - t * 0.8 + y) + Math.sin((x + y * 3) * 0.29 + t * 1.9);
        if (v > 1.5) cv.add(x, y, P.caustic, (v - 1.5) * 0.9);
      }
    }
  }
  // A rock on the sand, lit from above.
  const rx = Math.round(W * 0.9), rw = Math.max(3, Math.round(W * 0.05)), rh = Math.max(2, Math.round(H * 0.1));
  for (let dx = -rw; dx <= rw; dx++) {
    const x = rx + dx;
    if (x < 0 || x >= W) continue;
    const h = Math.round(rh * Math.sqrt(Math.max(0, 1 - (dx / rw) ** 2)));
    const base = sandTop[x]!;
    for (let y = base - h; y <= base; y++) cv.set(x, y, y === base - h ? P.rockLit : mix(P.rock, P.rockFar, (y - (base - h)) / Math.max(1, h) * 0.5));
  }
}

function drawKelp(cv: ReefCanvas, env: Env, t: number, bodies: Array<{ x: number; y: number }>): void {
  const { W, H, sandTop } = env;
  const strands = [0.025, 0.055, 0.075, 0.955, 0.975];
  strands.forEach((fx, k) => {
    const rootX = Math.round(fx * W);
    if (rootX < 0 || rootX >= W) return;
    const len = Math.round(H * (0.42 + 0.22 * hash(k + 3)));
    let x = rootX, y = sandTop[rootX]!;
    let angle = 0;
    for (let i = 0; i < len; i++) {
      const along = i / len;
      angle = Math.sin(t * 0.8 + k * 1.3 - i * 0.18) * 0.5 * along;
      for (const b of bodies) {
        const dx = x - b.x, dy = y - b.y;
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) angle += Math.sign(dx || 1) * 0.35 * (1 - Math.abs(dx) / 6);
      }
      x += Math.sin(angle);
      y -= Math.cos(angle) * 0.9;
      const c = mix(P.kelpDark, i % 4 < 2 ? P.kelp : P.kelpLit, along * 0.9);
      cv.set(x, y, c);
      if (i % 3 === 1 && i > 1) cv.set(x + (i % 6 === 1 ? 1 : -1), y, mix(c, P.kelpLit, 0.25));
    }
  });
}

function drawAnemone(cv: ReefCanvas, env: Env, t: number): void {
  const { W, H, sandTop } = env;
  const cx = Math.round(W * 0.15);
  if (cx >= W) return;
  const base = sandTop[cx]!;
  const len = Math.max(2, Math.round(H * 0.18));
  for (let k = -4; k <= 4; k++) {
    let x = cx + k * 0.9, y = base;
    for (let i = 0; i < len; i++) {
      const a = k * 0.16 + Math.sin(t * 1.1 + k * 0.7 - i * 0.5) * 0.35 * (i / len);
      x += Math.sin(a) * 0.9; y -= Math.cos(a) * 0.9;
      cv.set(x, y, mix(P.anemone, P.anemoneTip, i / len));
    }
  }
  for (let dx = -2; dx <= 2; dx++) cv.set(cx + dx, base, mix(P.anemone, P.sandDark, 0.4));
}

function drawShoal(cv: ReefCanvas, ctx: TerrariumContext, env: Env, t: number): void {
  const { W, H } = env;
  for (const school of ctx.schools) for (const f of school.fish) {
    const x = Math.round(f.x * W), y = Math.round(f.y * H);
    const dir = f.vx >= 0 ? 1 : -1;
    const tail = Math.sin(t * 9 + f.phase) > 0 ? 0 : 1;
    // A neon tetra in four pixels: silver head, neon stripe, red tail-root,
    // and a tail that flicks between the two pixel rows.
    cv.set(x + dir, y, P.tetraSilver);
    cv.set(x, y, P.tetraNeon);
    cv.set(x - dir, y, P.tetraNeon);
    cv.set(x - 2 * dir, y, P.tetraRed);
    cv.blend(x - 3 * dir, y + tail, P.tetraRed, 0.55);
  }
}

function drawParticles(cv: ReefCanvas, ctx: TerrariumContext, env: Env, t: number, slow: number): void {
  const { W, H } = env;
  // Particle glyphs replace both half-blocks, even across an odd-height sky.
  const waterTop = env.skyDepth + env.skyDepth % 2;
  // Marine snow: stateless drifting specks.
  const n = Math.round((W * H) / 260);
  for (let i = 0; i < n; i++) {
    const x = ((hash(i) + slow * 0.004 * (0.5 + hash(i + 9))) % 1) * W;
    const y = ((hash(i + 3) + slow * 0.012 * (0.4 + hash(i + 5))) % 1) * H * SAND_Y;
    if (y >= waterTop) cv.glyphPx(x, y, { ch: '·', rgb: mix(P.snow, P.deep, 0.3 + hash(i + 1) * 0.4), z: 1 });
  }
  for (const s of ctx.silt) {
    cv.glyphPx(s.x * W, s.y * H, { ch: s.life > 0.8 ? '∙' : '·', rgb: mix(P.sandLit, P.deep, 1 - Math.min(1, s.life)), z: 2 });
  }
  for (const b of ctx.bubbles) {
    if (b.y * H >= waterTop) cv.glyphPx(b.x * W, b.y * H, { ch: b.char, rgb: mix(P.bubble, P.foam, b.size / 3), z: 3 });
  }
}

interface Placed { cx: number; cy: number; top: number; bottom: number; left: number; right: number; side: number; }

function drawGlow(cv: ReefCanvas, cx: number, cy: number, r: number, c: RGB, k: number): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r * 1.2); x <= Math.ceil(cx + r * 1.2); x++) {
    const d = Math.hypot((x - cx) / 1.2, y - cy) / r;
    if (d < 1) cv.add(x, y, c, (1 - d) * (1 - d) * k);
  }
}

function drawCreature(
  cv: ReefCanvas, env: Env, key: GlyphKey, side: number, nx: number, ny: number, lift: number,
  look: { dim?: number; grey?: number; glow?: RGB; glowK?: number; halo?: RGB; haloK?: number },
): Placed {
  const { W, H, sandTop } = env;
  const cx = nx * W;
  const col = Math.max(0, Math.min(W - 1, Math.round(cx)));
  const floor = sandTop[col]! + Math.round(side * 0.12);
  let bottom = Math.min(ny * H + side / 2, floor);
  bottom -= lift;
  const top = Math.round(bottom - side);
  const left = Math.round(cx - side / 2);
  const cy = top + side / 2;

  // Shadow on the sand: darker and tighter the closer the body is.
  const alt = Math.max(0, (floor - (top + side)) / H);
  const sw = side * (0.55 + alt * 1.2), sk = 0.5 * Math.max(0, 1 - alt * 3);
  for (let x = Math.floor(cx - sw); x <= Math.ceil(cx + sw); x++) {
    if (x < 0 || x >= W) continue;
    const u = 1 - Math.abs(x - cx) / sw;
    if (u <= 0) continue;
    for (let y = sandTop[x]!; y <= sandTop[x]! + 1; y++) cv.blend(x, y, [0, 0, 0], u * sk);
  }
  if (look.glow) drawGlow(cv, cx, cy, side * 1.1, look.glow, look.glowK ?? 0.4);
  if (look.halo) drawGlow(cv, cx, cy, side * 0.95, look.halo, look.haloK ?? 0.4);

  const sprite = pixelSprite(key, side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const p = sprite[y]![x];
    if (!p) continue;
    let c: RGB = [p.rgb[0]!, p.rgb[1]!, p.rgb[2]!];
    if (look.grey) c = desaturate(c, look.grey);
    if (look.dim) c = scale(c, 1 - look.dim);
    cv.blend(left + x, top + y, c, Math.min(1, p.alpha * 1.15), true);
  }
  return { cx, cy, top, bottom: top + side - 1, left, right: left + side - 1, side };
}

interface Label { text: string; at: Placed; tone: RGB; dot: string; rank: number; }

function placeLabel(cv: ReefCanvas, l: Label): void {
  const name = l.text.length > 14 ? l.text.slice(0, 13) + '…' : l.text;
  const text = `${l.dot} ${name}`;
  const startCol = Math.round(l.at.cx - text.length / 2);
  const rows = [Math.floor(l.at.top / 2) - 1, Math.floor(l.at.bottom / 2) + 1];
  for (const row of rows) {
    if (row < 0 || row >= cv.rows) continue;
    const s = Math.max(0, Math.min(cv.width - text.length, startCol));
    let ok = true;
    for (let i = 0; i < text.length; i++) {
      const g = cv.glyphAt(s + i, row);
      if (cv.cellHasBody(s + i, row) || (g && g.z >= 10)) { ok = false; break; }
    }
    if (!ok) continue;
    for (let i = 0; i < text.length; i++) {
      const under = mix(cv.get(s + i, row * 2), cv.get(s + i, row * 2 + 1), 0.5);
      cv.glyph(s + i, row, {
        ch: text[i]!, rgb: i === 0 ? l.tone : P.tagText, bold: i === 0, bg: mix(under, P.tagBg, 0.7), z: 10,
      });
    }
    return;
  }
}

/** Tag priority: needs-you, working, then quiet (DESIGN.md §6.4). */
function labelRank(state: string): number {
  return isAwaiting(state) ? 0 : isWorking(state) ? 1 : 2;
}

function tone(state: string): { rgb: RGB; dot: string } {
  if (isAwaiting(state)) return { rgb: P.attn, dot: '◆' };
  if (isWorking(state)) return { rgb: P.cyan, dot: '●' };
  if (isOffline(state)) return { rgb: hexRGB(UI.idleDark), dot: '○' };
  return { rgb: hexRGB(UI.idle), dot: '○' };
}

function creatureSide(W: number, H: number, count: number): number {
  const byHeight = Math.round(H * 0.3);
  const byWidth = Math.floor((W * 0.7) / Math.max(1, count + 1));
  return Math.max(4, Math.min(16, byHeight, Math.max(4, byWidth)));
}

export function renderTerrariumFrame(ctx: TerrariumContext, width: number, height: number, _frame = 0, sky?: ReefSky): string[] {
  return renderTerrariumScene(ctx, width, height, sky).lines;
}

export interface TerrariumScene {
  lines: string[];
  /** Pixel boxes of every drawn creature (`crayfish` for the gateway). */
  bodies: Array<{ id: string; top: number; bottom: number; left: number; right: number }>;
  /** Pixel row of the sand surface per column. */
  sandTop: ArrayLike<number>;
  canvas: ReefCanvas | null;
}

export function renderTerrariumScene(ctx: TerrariumContext, width: number, height: number, sky?: ReefSky): TerrariumScene {
  const bodiesOut: TerrariumScene['bodies'] = [];
  if (height < 3 || width < 20) return { lines: [], bodies: bodiesOut, sandTop: [], canvas: null };
  const t = ctx.time;
  const cv = new ReefCanvas(width, height);
  const H = cv.height;
  const skyDepth = sky && height >= 6 ? Math.max(2, Math.round(H * skyRules.fraction)) : 0;
  const env: Env = { W: width, H, sandTop: sandLine(width, H), skyDepth };
  ctx.aspect = width / H;

  const all = movers(ctx);
  const side = creatureSide(width, H, all.length + (ctx.crayfish.visible ? 1 : 0));
  const bodies = all.map(({ c }) => ({ x: c.x * width, y: Math.min(c.y * H, H * SAND_Y - side / 2) }));
  if (ctx.crayfish.visible) bodies.push({ x: ctx.crayfish.x * width, y: ctx.crayfish.y * H });

  // Ambient light (surface, shafts, caustics) and plants move slowly; stepping
  // their clock at 6 Hz looks the same and keeps most water cells unchanged
  // between frames, which is what the cell differ streams.
  const slow = Math.floor(t * 6) / 6;
  drawWater(cv, env, slow, sky);
  drawRidge(cv, env);
  drawKelp(cv, env, slow, bodies);
  drawSand(cv, env, slow);
  drawAnemone(cv, env, slow);
  drawShoal(cv, ctx, env, t);

  const labels: Label[] = [];
  const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);

  // Crayfish first: it sits behind the agents that swim over its territory.
  if (ctx.crayfish.visible) {
    const cf = ctx.crayfish;
    const cside = Math.round(side * 1.3);
    const beat = (t % 2.5) < 0.18 || ((t % 2.5) > 0.36 && (t % 2.5) < 0.54);
    const at = drawCreature(cv, env, 'openClaw', cside, cf.x, cf.y, 0, cf.sick
      ? { grey: 0.6, dim: 0.25 }
      : { dim: cf.routing || beat ? 0 : 0.18, glow: cf.routing ? hexRGB('#ff4d4d') : undefined, glowK: 0.25 });
    if (cf.routing) {
      for (let k = 0; k < 3; k++) {
        const r = cside * 0.7 + ((t * 7 + k * cside * 0.8) % (cside * 2.4));
        const fade = 1 - (r - cside * 0.7) / (cside * 2.4);
        for (let a = 0; a < 28; a++) {
          const ang = Math.PI + (a / 27) * Math.PI;
          cv.blend(at.cx + Math.cos(ang) * r * 1.3, at.cy + Math.sin(ang) * r * 0.75, [255, 110, 110], fade * 0.55);
        }
      }
      for (let d = 0; d < 4; d++) {
        const ang = (d / 4) * Math.PI * 2 + t * 1.8;
        cv.glyphPx(at.cx + Math.cos(ang) * cside * 1.4, at.cy + Math.sin(ang) * cside * 0.7, { ch: '✦', rgb: P.tetraNeon, z: 5 });
      }
    }
    const name = cf.name || 'OpenClaw';
    bodiesOut.push({ id: 'crayfish', top: at.top, bottom: at.bottom, left: at.left, right: at.right });
    labels.push({ text: cf.sick ? `⚠ ${name}` : name, at, tone: cf.sick ? P.error : cf.routing ? P.cyan : hexRGB(UI.idle), dot: cf.sick ? '◆' : cf.routing ? '●' : '○', rank: cf.sick ? 0 : cf.routing ? 1 : 2 });
  }

  // Agents: quiet ones first so the active ones draw on top.
  const order = [...all].sort((a, b) => labelRank(b.c.state) - labelRank(a.c.state));
  const voiceOn = ctx.voiceAssistantState !== 'disabled' && ctx.voiceAssistantState !== 'idle';
  const voiceTarget = ctx.octopi.find(o => isWorking(o.state)) ?? ctx.octopi[0];
  for (const { c, key } of order) {
    const working = isWorking(c.state), awaiting = isAwaiting(c.state), offline = isOffline(c.state);
    const lift = c.hop ? Math.round(Math.sin(Math.PI * Math.min(1, c.hop / 1.1)) * side * 0.6) : 0;
    const bob = working ? Math.sin(t * 2.4 + c.phaseOffset) * 1.2 : awaiting ? Math.sin(t * 1.6 + c.phaseOffset) * 0.8 : 0;
    const at = drawCreature(cv, env, key, side, c.x, c.y + bob / H, lift, offline
      ? { grey: 0.7, dim: 0.45 }
      : working ? { glow: P.cyan, glowK: 0.32 }
      : awaiting ? { halo: P.attn, haloK: 0.18 + 0.3 * pulse }
      : {});

    bodiesOut.push({ id: c.id, top: at.top, bottom: at.bottom, left: at.left, right: at.right });
    if (working) {
      // Working spark: a cyan geometric orbit (DESIGN.md §6.4).
      for (let p = 0; p < 3; p++) {
        const ang = (p / 3) * Math.PI * 2 + t * 1.6 + c.phaseOffset;
        cv.glyphPx(at.cx + Math.cos(ang) * side * 0.95, at.cy + Math.sin(ang) * side * 0.55, { ch: p === 0 ? '✦' : '✧', rgb: P.cyan, z: 5 });
      }
    }
    if (awaiting) {
      const row = Math.floor(at.top / 2);
      const placed = cv.glyph(Math.round(at.right + 2), row, { ch: '!', rgb: P.attn, bold: true, z: 12 })
        || cv.glyph(Math.round(at.left - 2), row, { ch: '!', rgb: P.attn, bold: true, z: 12 });
      if (!placed) cv.glyph(Math.round(at.cx), Math.floor(at.bottom / 2) + 1, { ch: '!', rgb: P.attn, bold: true, z: 12 });
    }
    if (voiceOn && c === voiceTarget) drawVoice(cv, ctx.voiceAssistantState, at, t);
    if (c.name && (cv.rows >= 12 || labelRank(c.state) < 2)) {
      const tn = tone(c.state);
      labels.push({ text: c.name, at, tone: tn.rgb, dot: tn.dot, rank: labelRank(c.state) });
    }
  }

  drawParticles(cv, ctx, env, t, slow);

  // Tags last, most urgent first; a tag never covers a body or another tag.
  labels.sort((a, b) => a.rank - b.rank);
  for (const l of labels) placeLabel(cv, l);

  return { lines: cv.toLines(terminalCaps.trueColor), bodies: bodiesOut, sandTop: env.sandTop, canvas: cv };
}

function drawVoice(cv: ReefCanvas, state: string, at: Placed, t: number): void {
  const row = Math.floor(at.top / 2) - 1;
  const col = Math.round(at.right + 2);
  if (state === 'listening') {
    for (let k = 0; k < 2; k++) {
      const r = at.side * 0.7 + ((t * 5 + k * at.side) % (at.side * 2));
      for (let a = 0; a < 24; a++) {
        const ang = (a / 24) * Math.PI * 2;
        cv.blend(at.cx + Math.cos(ang) * r * 1.3, at.cy + Math.sin(ang) * r * 0.7, P.voiceListen, 0.35 * (1 - (r - at.side * 0.7) / (at.side * 2)));
      }
    }
    cv.glyph(col, row, { ch: '♪', rgb: P.voiceListen, z: 6 });
  } else if (state === 'processing') {
    const n = (Math.floor(t * 3) % 3) + 1;
    for (let i = 0; i < n; i++) cv.glyph(col + i, row, { ch: '.', rgb: P.voiceThink, z: 6 });
  } else if (state === 'speaking') {
    cv.glyph(col, row - (Math.floor(t * 2) % 2), { ch: '♫', rgb: P.voiceSpeak, z: 6 });
    for (let w = 0; w < 4; w++) {
      const ang = (w / 4) * Math.PI * 2 + t * 2;
      cv.glyphPx(at.cx + Math.cos(ang) * at.side * 1.1, at.cy + Math.sin(ang) * at.side * 0.6, { ch: '∿', rgb: P.voiceSpeak, z: 6 });
    }
  }
}
