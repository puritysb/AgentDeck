// Pixoo64 "Tide" scene: a deterministic, closed 6-frame loop drawn for the
// panel, the marks it shows, and the upload policy that keeps the device's
// loading hourglass away (upload on visible change; otherwise verify, never
// re-upload).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  TIDE_LOOP, TIDE_POLICY, renderTideFrame, renderTideLoop, resolveTideMarks, tideDecision, tideSignature, tideComposition,
} from '../pixoo/pixoo-tide.js';
import { PIXOO_MAX_ANIMATION_FRAMES } from '../pixoo/pixoo-client.js';
import {
  pixooTideEnabled,
  resolvePixooPushMode,
} from '../pixoo/pixoo-bridge.js';
import type { StateUpdateEvent, UsageEvent } from '../types.js';
import type { SessionInfo } from '@agentdeck/shared/protocol';
import { TERRARIUM_RULES, UI } from '@agentdeck/shared';

const state = (s: string, extra: Record<string, unknown> = {}) =>
  ({ type: 'state_update', state: s, ...extra }) as unknown as StateUpdateEvent;
const session = (id: string, agentType: string, s: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, agentType, state: s, alive: true, projectName: id, port: 9121, ...extra }) as unknown as SessionInfo;
const usage = (five: number, seven: number) => ({
  type: 'usage_update', fiveHourPercent: five, sevenDayPercent: seven,
  fiveHourResetsAt: '2030-01-01T02:00:00.000Z', sevenDayResetsAt: '2030-01-04T00:00:00.000Z',
}) as unknown as UsageEvent;

/** Number of differing bytes between two frames. */
function diff(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}

const NOW = Date.UTC(2030, 0, 1);

describe('tide loop', () => {
  it('fits one device upload', () => {
    expect(TIDE_LOOP.frames).toBeLessThanOrEqual(PIXOO_MAX_ANIMATION_FRAMES);
    expect(renderTideLoop(null, null, [], NOW)).toHaveLength(TIDE_LOOP.frames);
  });

  it('is deterministic (a renderer output is identity)', () => {
    const sessions = [session('a', 'claude-code', 'processing'), session('b', 'codex-cli', 'awaiting_option')];
    const a = renderTideFrame(state('processing'), usage(40, 10), sessions, NOW, 5);
    const b = renderTideFrame(state('processing'), usage(40, 10), sessions, NOW + 99_999, 5);
    expect(diff(a, b)).toBe(0);
  });

  it('closes: the step from the last frame back to the first is no bigger than any other step', () => {
    const scenes: Array<[string, SessionInfo[]]> = [
      ['working', [session('a', 'claude-code', 'processing')]],
      ['background', [{ ...session('a', 'claude-code', 'processing'), backgroundTaskCount: 5 }]],
      ['asking', [session('a', 'codex-cli', 'awaiting_option'), session('b', 'claude-code', 'processing')]],
      ['idle', [session('a', 'opencode', 'idle'), session('b', 'kiro-cli', 'idle'), session('c', 'claude-code', 'idle')]],
      ['empty', []],
    ];
    for (const [name, sessions] of scenes) {
      const frames = renderTideLoop(state('processing'), usage(40, 10), sessions, NOW);
      const steps = frames.map((f, i) => diff(f, frames[(i + 1) % frames.length]));
      const wrap = steps[steps.length - 1];
      const others = Math.max(...steps.slice(0, -1));
      expect(wrap, `${name}: wrap step ${wrap} vs largest ${others}`).toBeLessThanOrEqual(others * 1.25);
      // ...and the scene really moves (a frozen loop would pass the check above).
      expect(Math.min(...steps), `${name}: frozen step`).toBeGreaterThan(0);
    }
  });

  it('tick wraps modulo the loop', () => {
    const sessions = [session('a', 'claude-code', 'processing')];
    expect(diff(
      renderTideFrame(state('processing'), null, sessions, NOW, 0),
      renderTideFrame(state('processing'), null, sessions, NOW, TIDE_LOOP.frames),
    )).toBe(0);
  });
});

describe('tide marks', () => {
  it('shows the loudest first and counts what does not fit', () => {
    const sessions = [
      session('i1', 'claude-code', 'idle'), session('i2', 'opencode', 'idle'), session('i3', 'kiro-cli', 'idle'),
      session('p1', 'claude-code', 'processing'), session('w1', 'claude-code', 'awaiting_option'),
    ];
    const { marks, overflow } = resolveTideMarks(null, sessions);
    expect(marks.map(m => m.id)).toEqual(['w1', 'p1', 'i1', 'i2']);
    expect(overflow).toBe(1);
  });

  it('draws an unknown agentType as nothing, never as another agent', () => {
    const { marks } = resolveTideMarks(null, [session('x', 'future-agent', 'processing')]);
    expect(marks).toEqual([]);
  });

  it('ignores dead sessions and keeps independent same-project Codex rows', () => {
    const { marks } = resolveTideMarks(null, [
      session('dead', 'claude-code', 'processing', { alive: false }),
      session('c1', 'codex-cli', 'idle', { projectName: 'p' }),
      session('c2', 'codex-cli', 'idle', { projectName: 'p' }),
    ]);
    expect(marks.map(m => m.glyph)).toEqual(['codex', 'codex']);
  });

  it('stands the state event in for one session only while sessions were never received', () => {
    expect(resolveTideMarks(state('processing', { agentType: 'claude-code' }), null).marks).toHaveLength(1);
    expect(resolveTideMarks(state('processing', { agentType: 'claude-code' }), []).marks).toHaveLength(0);
  });

  it('keeps the OpenClaw mark for a gateway session', () => {
    const { marks } = resolveTideMarks(state('idle', { gatewayHasError: true }), [session('o', 'openclaw', 'idle')]);
    expect(marks.map(m => m.glyph)).toContain('openClaw');
    expect(marks.find(m => m.glyph === 'openClaw')?.sick).toBe(true);
  });

  it('different states look different (amber ring vs sweep vs rest)', () => {
    const f = (s: string) => renderTideFrame(state('idle'), null, [session('a', 'claude-code', s)], NOW, 3);
    expect(diff(f('idle'), f('processing'))).toBeGreaterThan(0);
    expect(diff(f('idle'), f('awaiting_option'))).toBeGreaterThan(0);
  });
});

describe('tide keeps the usage HUD independent of the scene', () => {
  it('changing only a usage percentage changes HUD rows and nothing above them', () => {
    const sessions = [session('a', 'claude-code', 'idle')];
    const lo = renderTideFrame(state('idle'), usage(10, 10), sessions, NOW, 0);
    const hi = renderTideFrame(state('idle'), usage(90, 90), sessions, NOW, 0);
    const split = 64 * 3 * 50;                    // two providers would own rows 50-63; one owns 57-63
    expect(diff(lo.subarray(0, split), hi.subarray(0, split))).toBe(0);
    expect(diff(lo.subarray(split), hi.subarray(split))).toBeGreaterThan(0);
  });

  it('gives the scene the whole panel when there is no usage', () => {
    const none = renderTideFrame(state('idle'), null, [], NOW, 0);
    const withHud = renderTideFrame(state('idle'), usage(40, 10), [], NOW, 0);
    expect(diff(none, withHud)).toBeGreaterThan(0);
  });
});

describe('tide upload policy', () => {
  const sig = (scene: string, hud = 'h') => ({ scene, hud });
  const T0 = 1_000_000;

  it('is selected per device and never falls back to single frames', () => {
    expect(pixooTideEnabled({ ip: '1.2.3.4', animation: 'tide' })).toBe(true);
    expect(pixooTideEnabled({ ip: '1.2.3.4' })).toBe(false);
    expect(pixooTideEnabled({ ip: '1.2.3.4', animation: 'loop' })).toBe(false);
    expect(resolvePixooPushMode(true, true, true)).toBe('tide');
    expect(resolvePixooPushMode(true, true, false)).toBe('loop');
  });

  it('uploads first, then only verifies while nothing visible changed', () => {
    expect(tideDecision(sig('a'), undefined, 0, 0, T0)).toBe('upload');
    const up = { sig: sig('a'), at: T0 };
    expect(tideDecision(sig('a'), up, T0, 0, T0 + 5_000)).toBe('wait');
    expect(tideDecision(sig('a'), up, T0, 0, T0 + TIDE_POLICY.verifyMs)).toBe('verify');
  });

  it('lets a flapping scene buy at most one upload per floor', () => {
    const up = { sig: sig('a'), at: T0 };
    expect(tideDecision(sig('b'), up, T0, 0, T0 + 3_000)).toBe('wait');
    expect(tideDecision(sig('b'), up, T0, 0, T0 + TIDE_POLICY.sceneFloorMs)).toBe('upload');
  });

  it('treats a usage-only change as slow-moving', () => {
    const up = { sig: sig('a', 'h1'), at: T0 };
    expect(tideDecision(sig('a', 'h2'), up, T0, 0, T0 + TIDE_POLICY.sceneFloorMs)).not.toBe('upload');
    expect(tideDecision(sig('a', 'h2'), up, T0, 0, T0 + TIDE_POLICY.hudFloorMs)).toBe('upload');
  });

  it('backs off after a failed upload instead of retrying every tick', () => {
    expect(tideDecision(sig('a'), undefined, T0, T0 + TIDE_POLICY.retryMs, T0 + 1_000)).toBe('wait');
    expect(tideDecision(sig('a'), undefined, T0, T0 + TIDE_POLICY.retryMs, T0 + TIDE_POLICY.retryMs)).toBe('upload');
  });

  it('keeps the loop short enough to ingest quickly', () => {
    expect(TIDE_LOOP.frames).toBeLessThanOrEqual(6);
    expect(TIDE_LOOP.frames * TIDE_LOOP.picSpeedMs).toBe(3000);
  });
});

// The Swift twin (apple/AgentDeckTests/PixooTideTests.swift) pins the SAME table:
// changing either renderer fails the other side until it is ported. Scenarios use
// percentage-only usage because the reset countdown reads the wall clock.
describe('tide frame digests (shared with the Swift daemon)', () => {
  const sess = (id: string, agentType: string, s: string) => session(id, agentType, s);
  const usagePct = (a: number, b: number) =>
    ({ type: 'usage_update', fiveHourPercent: a, sevenDayPercent: b }) as unknown as UsageEvent;
  const AT = 1_900_000_000_000;
  const digests = (st: StateUpdateEvent | null, us: UsageEvent | null, ss: SessionInfo[]) =>
    renderTideLoop(st, us, ss, AT).map(f => createHash('sha256').update(f).digest('hex').slice(0, 16));

  it('renders the pinned frames', () => {
    expect(digests(null, null, [{ ...sess('a', 'claude-code', 'processing'), backgroundTaskCount: 5 }])).toEqual(["f75e913c8cf7b6ff", "1aa41950f7ea9521", "52c46ff83453ce79", "cb52503f4cf85a16", "3b02ac315a810d6d", "5a6e3e676ddac82c"]);
    expect(digests(null, null, [])).toEqual([
      '8e96cc0790f21a1c', 'da28e790ad7d69e9', 'a453a44fd386fe72', '530f2353682c7241', '28c12d7dc8082fc6', 'df20752288cb3b5a',
    ]);
    expect(digests(state('processing'), usagePct(40, 10), [sess('a', 'claude-code', 'processing'), sess('b', 'codex-cli', 'idle')])).toEqual([
      'ef10d2eec5397d22', 'bffb22733ae0dbc9', 'f5bb5a64dfc0e3f6', 'cd9bc59de2d38266', '3759377e4b50bc2c', 'c1e53456a471ad46',
    ]);
    expect(digests(null, usagePct(80, 55), [
      sess('a', 'claude-code', 'awaiting_option'), sess('b', 'codex-cli', 'processing'), sess('c', 'opencode', 'idle'),
      sess('d', 'kiro-cli', 'idle'), sess('e', 'antigravity', 'idle'),
    ])).toEqual([
      '500d561f5760f63f', 'a1b2b42b81c9143e', '60503215ea2ead24', 'f974267dfbb0b01b', 'b5c28ebc8c7ed7c9', 'df192aee5af166a3',
    ]);
    expect(digests(null, null, [
      sess('a', 'hermes', 'processing'), sess('b', 'antigravity', 'awaiting_permission'), sess('c', 'kiro-cli', 'idle'),
    ])).toEqual([
      '50d7749b5966355b', 'ccbc7c554d941095', '9238d2694abf881a', '10a52ad086ca0c35', 'ea66669f4bac2d8c', '95353b4556d79c2f',
    ]);
    expect(digests(state('idle', { gatewayHasError: true }), usagePct(5, 5), [
      sess('o', 'openclaw', 'idle'), sess('a', 'claude-code', 'idle'),
    ])).toEqual([
      '0478aa3b8c7bdded', '37b8c3c88423629e', '2ba6bc92ed86f12b', '2bd550cc0f04d291', '0e717bd9b73473a5', 'aecfeab96cf57020',
    ]);
  });
});

describe('tide signature', () => {
  it('sees a z.ai row and the Codex subscription date, which the strip draws too', () => {
    const sessions = [session('a', 'claude-code', 'idle')];
    const base = tideSignature(null, usage(40, 10), sessions);
    const zai = tideSignature(null, { ...usage(40, 10), zaiRateLimits: { primary: { usedPercent: 30 } } } as unknown as UsageEvent, sessions);
    const sub = tideSignature(null, { ...usage(40, 10), codexSubscriptionActiveUntil: '2030-02-01T00:00:00Z' } as unknown as UsageEvent, sessions);
    expect(zai.hud).not.toBe(base.hud);
    expect(sub.hud).not.toBe(base.hud);
    expect(zai.scene).toBe(base.scene);
  });

  const sessions = [session('a', 'claude-code', 'processing'), session('b', 'codex-cli', 'idle')];

  it('ignores a session the panel cannot show and a usage-only difference in the scene part', () => {
    const base = tideSignature(null, usage(40, 10), sessions);
    const hidden = tideSignature(null, usage(41, 10), [...sessions, session('z', 'future-agent', 'processing')]);
    expect(hidden.scene).toBe(base.scene);
    expect(hidden.hud).not.toBe(base.hud);
  });

  it('changes when a shown mark changes state', () => {
    const a = tideSignature(null, null, sessions);
    const b = tideSignature(null, null, [session('a', 'claude-code', 'awaiting_option'), sessions[1]]);
    expect(b.scene).not.toBe(a.scene);
  });
});


describe('Tide companion owns space above the usage HUD', () => {
  const dot = { configured: true, authorized: true, hosting: true,
    reportState: 'working' as const, reportedAt: NOW, expiresAt: NOW + 60_000 };
  const peers = ['claude-code', 'codex-cli', 'kiro-cli', 'opencode'].map((a, i) => session(String(i), a, 'processing'));

  it('reserves one independent Dot slot without claiming an extra session', () => {
    const resolved = tideComposition(null, peers, dot);
    expect(resolved.reserved).toBe(1);
    expect(resolved.marks.map(m => m.id)).toEqual(['0', '1', '2']);
    expect(resolved.overflow).toBe(1);
    expect(resolved.layout.xs).toHaveLength(4);
    expect(tideComposition(null, [], dot).overflow).toBe(0);
    expect(tideComposition(null, peers, null).overflow).toBe(0);
  });

  it('preserves every bottom HUD byte with 1, 2 and 3 providers, and closes the loop', () => {
    const usages = [usage(40, 10),
      { ...usage(40, 10), codexRateLimits: { primary: { usedPercent: 30 } } },
      { ...usage(40, 10), codexRateLimits: { primary: { usedPercent: 30 } }, zaiRateLimits: { primary: { usedPercent: 50 } } }];
    for (const [i, u] of usages.entries()) {
      const bottom = (64 - (i + 1) * TERRARIUM_RULES.pixooUsageRowHeight) * 64 * 3;
      for (let t = 0; t < TIDE_LOOP.frames; t++) {
        const plain = renderTideFrame(null, u as UsageEvent, peers, NOW, t);
        const withDot = renderTideFrame(null, u as UsageEvent, peers, NOW, t, dot);
        expect(withDot.slice(bottom)).toEqual(plain.slice(bottom));
        expect(withDot).not.toEqual(plain);
      }
    }
    expect(renderTideFrame(null, null, peers, NOW, TIDE_LOOP.frames, dot))
      .toEqual(renderTideFrame(null, null, peers, NOW, 0, dot));
  });

  it('draws a readable DOT caption and an attention punctuation cue', () => {
    const working = renderTideFrame(null, null, [], NOW, 0, dot);
    const needsYou = renderTideFrame(null, null, [], NOW, 0, { ...dot, reportState: 'needs_attention' });
    expect(working).not.toEqual(needsYou);
    // Caption is not silently dropped by the original numeric-only HUD font.
    let letters = 0;
    const color = [1, 3, 5].map(i => parseInt(UI.cyan.slice(i, i + 2), 16));
    for (let y = 42; y < 47; y++) for (let x = 26; x < 37; x++) {
      const p = (y * 64 + x) * 3;
      if (working[p] === color[0] && working[p + 1] === color[1] && working[p + 2] === color[2]) letters++;
    }
    expect(letters).toBeGreaterThan(15);
  });

  it('matches the default Blossie portrait and HUD in the Swift DotPreview frames', () => {
    const now = 1_900_000_000_000;
    const sessions = ['claude-code', 'codex-cli', 'kiro-cli', 'opencode']
      .map((type, i) => session('abcd'[i], type, i === 0 ? 'processing' : 'idle'));
    const frames = renderTideLoop(null, { type: 'usage_update', fiveHourPercent: 40, sevenDayPercent: 10 } as UsageEvent,
      sessions, now, { ...dot, reportState: 'needs_attention', reportedAt: now, expiresAt: now + 60_000 });
    expect(frames.map(f => createHash('sha256').update(f).digest('hex').slice(0, 16))).toEqual(['9d3d00ec3bf50c84', '1e003dd92b9898cc', '11937df74f12cb17', '8c09442b0d3b1ca4', '742806d6ea84bd50', '64f3d8dacd605bc6']);
  });

  it('treats a Dot report/expiry as a scene change, not a five-minute HUD update', () => {
    const a = tideSignature(null, null, peers, dot, NOW);
    const b = tideSignature(null, null, peers, { ...dot, reportState: 'needs_attention' }, NOW);
    const c = tideSignature(null, null, peers, dot, NOW + 60_000);
    expect(a.scene).not.toBe(b.scene);
    expect(a.scene).not.toBe(c.scene);
    expect(a.hud).toBe(b.hud);
    expect(tideDecision(b, { sig: a, at: NOW }, NOW, 0, NOW + TIDE_POLICY.sceneFloorMs)).toBe('upload');
  });
});
