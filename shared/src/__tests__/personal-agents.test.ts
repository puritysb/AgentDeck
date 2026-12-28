import { describe, expect, it } from 'vitest';
import { assistantTile } from '../assistant-portrait-mac.js';
import { renderAgentKey, taskKeys } from '../agent-connector.js';
import { defaultDotRGBA } from '../dot-appearance.js';
import { renderDotDeckSlot } from '../dot-deck.js';
import { renderSessionSlot } from '../svg-renderers/session-slot-renderer.js';
import type { AgentKey } from '../agent-connector.js';
import type { ExternalTask, SessionInfo } from '../protocol.js';
import { UI } from '../design-tokens.js';

const dot = { configured: true, hosting: true, reportState: null, reportedAt: null, expiresAt: null };
const local = (agentType: string, state: string = 'processing', projectName = agentType) =>
  ({ id: 'r', port: 0, projectName, state, agentType, alive: true }) as SessionInfo;
const tab = (provider: ExternalTask['provider']): ExternalTask =>
  ({ id: '0123456789abcdef', revision: 1, provider, state: 'working', canFocus: provider !== 'copilot-cli' });

describe('personal agents and coding sessions', () => {
  it('preserves both eyes and outer transparency without recoloring a fallback app icon', () => {
    const rgba = Array.from({ length: 1024 }, () => 255);
    for (let i = 0; i < 4; i++) rgba[(Math.floor(i / 2) * 16 + i % 2) * 4 + 3] = 0;
    for (const x of [5, 6, 9, 10]) {
      const p = (6 * 16 + x) * 4;
      rgba[p] = rgba[p + 1] = rgba[p + 2] = 0;
    }
    const tile = assistantTile(rgba, 'pieup');
    expect(tile[0]).toBe(0);
    expect([...tile.subarray(26, 30)]).toEqual([1, 255, 255, 1]);
    expect(assistantTile(rgba, 'icon')[26]).not.toBe(1);
  });

  it.each(['openclaw', 'hermes'])('keeps a %s session actionable while its portrait joins the other agents', type => {
    const working = renderSessionSlot(local(type), false, 0);
    expect(working).toContain('>AGENT<');
    expect(working).toContain('>WORKING<');
    expect(working).toContain(UI.cyan);
    expect(working).not.toContain('translate(92, 80)');
    const waiting = renderSessionSlot(local(type, 'awaiting_permission'), true, 0, 'ops & <qa>');
    expect(waiting).toContain('PERMIT?');
    expect(waiting).toContain('ops &amp; &lt;qa&gt;');
    expect(renderSessionSlot(local(type), false, 0, undefined, { isStale: true })).toContain('STALE');
    const page = renderSessionSlot(local(type), false, 0, 'NEXT 1/3 · review');
    expect(page).toContain('NEXT 1/3');
  });

  it('keeps CLI hooks and code sessions out of the personal-agent group', () => {
    for (const type of ['claude-code', 'codex-cli', 'codex-app', 'opencode']) {
      expect(renderSessionSlot(local(type), false, 0)).not.toContain('>AGENT<');
    }
    const cli = renderAgentKey({ id: 'task', badge: 'WAIT', task: tab('copilot-cli') });
    expect(cli).not.toContain('>AGENT<');
    expect(cli).not.toContain('OPEN TAB');
  });

  it('shows a tab code only to distinguish two chats from the same provider', () => {
    for (const provider of ['gemini', 'claude-duet'] as const) {
      const svg = renderAgentKey({ id: 'task', badge: 'OPEN', task: tab(provider) });
      expect(svg).toContain('>AGENT<');
      expect(svg).toContain('>WORKING<');
      expect(svg).toContain('OPEN TAB');
      expect(svg).not.toContain('CDEF');
      const tasks = [tab(provider), { ...tab(provider), id: 'fedcba987654cdef' }];
      const twins = taskKeys({version: 1, items: tasks});
      expect(twins.map(t => t.tag)).toEqual(['CDEF-1', 'CDEF-2']);
      expect(renderAgentKey(twins[0]!)).toContain('OPEN TAB · CDEF-1');
      expect(renderAgentKey(twins[1]!)).toContain('OPEN TAB · CDEF-2');
      expect(svg).toContain('data:image/png;base64,');
    }
    for (const id of ['muse','pickle'] as const) {
      const svg = renderAgentKey({ id, badge: 'RUN', revision: 'test' } as AgentKey);
      expect(svg).toContain('>AGENT<');
      expect(svg).toContain('RUN TASK');
      expect(svg).not.toContain('WORKING');
    }
  });

  it('uses the bundled transparent Dot and gives a custom face priority on compact data too', () => {
    const plain = renderDotDeckSlot(dot);
    expect(plain).toContain('>AGENT<');
    expect(plain).toContain('data:image/png;base64,');
    expect(plain).not.toContain('url(#pearl)');
    const rgba = Buffer.alloc(1024);
    rgba.set([19, 83, 237, 255]);
    const custom = renderDotDeckSlot({ ...dot, appearance: {
      version: 1, id: 'a'.repeat(64), rgba: rgba.toString('base64'),
    } });
    expect(custom).not.toContain('data:image/png;base64,');
    expect(custom).toContain('rgb(19,83,237)');
  });

  it.each([7, 9, 16, 24, 32])('preserves two separate eyes and a petal silhouette at %i pixels', size => {
    const rgba = defaultDotRGBA(size);
    const darkAt = (x: number, y: number) => {
      const i = (y * size + x) * 4;
      return rgba[i + 3] > 128 && rgba[i] < 70;
    };
    expect(rgba.length).toBe(size * size * 4);
    expect(rgba[3]).toBe(0);
    const offsets = (y: number) => Array.from({ length: size }, (_, x) => x)
      .filter(x => rgba[(y * size + x) * 4 + 3] > 0);
    const above = offsets(Math.floor(size * 0.34));
    const below = offsets(size - 1 - Math.floor(size * 0.34));
    // A rotationally staggered outline. The old pearl and four-lobe masks
    // were both mirror symmetric at this size and read as a different agent.
    expect(above[0]).toBeLessThan(below[0]);
    let eyes = false;
    for (let y = 0; y < size; y++) {
      const starts = Array.from({ length: size }, (_, x) =>
        darkAt(x, y) && (x === 0 || !darkAt(x - 1, y))).filter(Boolean);
      if (starts.length === 2) eyes = true;
    }
    expect(eyes).toBe(true);
    const profile = Array.from({ length: size }, (_, x) => {
      for (let y = 0; y < size; y++) if (rgba[(y * size + x) * 4 + 3] >= 128) return y;
      return size;
    });
    expect(profile.some((v, x) => x > 1 && x < size - 1 &&
      Math.min(...profile.slice(0, x)) < v && Math.min(...profile.slice(x + 1)) < v)).toBe(true);
  });
});
