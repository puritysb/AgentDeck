import { describe, it, expect } from 'vitest';
import { buildSessionDeck } from '../d200h-layout.js';

// Ulanzi Studio QA on plugin-ulanzi 1.8.1 (Windows, 2026-10-19) — the layout
// engine half of the fixes. The plugin half (which Studio contexts lay out, the
// sticky first-seen order) is in plugin-ulanzi/src/__tests__.

const ROW0 = ['0_0', '1_0', '2_0', '3_0', '4_0'];

const session = (id: string, agentType: string, projectName: string, extra: Record<string, unknown> = {}) => ({
  id, alive: true, port: 0, projectName, agentType, state: 'idle', ...extra,
});

const openIds = (deck: Map<string, { action: unknown }>, order: string[]) =>
  order.map((pos) => {
    const action = deck.get(pos)?.action as { kind?: string; sessionId?: string } | null | undefined;
    return action?.kind === 'open' ? action.sessionId : null;
  });

describe('buildSessionDeck — one cell per key', () => {
  it('a position listed twice still gets its session, not a later empty cell', () => {
    // Two Studio contexts on one key used to put the key in the position list
    // twice. The deck is a Map keyed by position, so the second pass overwrote
    // the session tile with an empty one and the row went blank.
    const ev = { state: 'IDLE', allSessions: [session('a', 'claude-code', 'alpha'), session('b', 'codex-cli', 'beta')] };
    const deck = buildSessionDeck(ev, { mode: 'list' }, ['0_0', '1_0', '0_0', '1_0']);
    expect(deck.size).toBe(2);
    expect(openIds(deck, ['0_0', '1_0'])).toEqual(['a', 'b']);
  });

  it('the detail view does not shift when a position is duplicated', () => {
    const ev = { state: 'IDLE', allSessions: [session('a', 'claude-code', 'alpha')] };
    const once = buildSessionDeck(ev, { mode: 'detail', openSessionId: 'a' }, ROW0);
    const twice = buildSessionDeck(ev, { mode: 'detail', openSessionId: 'a' }, [...ROW0, '0_0', '4_0']);
    expect([...twice.keys()].sort()).toEqual([...once.keys()].sort());
    for (const pos of ROW0) expect(twice.get(pos)!.svg).toBe(once.get(pos)!.svg);
  });
});

describe('buildSessionDeck — caller-held list order (DeckView.sessionOrder)', () => {
  const codexFirst = session('cx', 'codex-cli', 'zeta');
  const claudeLater = session('cl', 'claude-code', 'alpha');

  it('without an order, keeps the global sortSessions order (other surfaces rely on it)', () => {
    const deck = buildSessionDeck({ state: 'IDLE', allSessions: [codexFirst, claudeLater] }, { mode: 'list' }, ROW0);
    expect(openIds(deck, ROW0).slice(0, 2)).toEqual(['cl', 'cx']);
  });

  it('with an order, a newer session appends instead of jumping ahead by agent kind', () => {
    const deck = buildSessionDeck(
      { state: 'IDLE', allSessions: [claudeLater, codexFirst] },
      { mode: 'list', sessionOrder: ['cx', 'cl'] },
      ROW0,
    );
    expect(openIds(deck, ROW0).slice(0, 2)).toEqual(['cx', 'cl']);
  });

  it('an explicit weight still outranks the caller order', () => {
    const pinned = session('w', 'opencode', 'pinned', { weight: -1 });
    const deck = buildSessionDeck(
      { state: 'IDLE', allSessions: [codexFirst, claudeLater, pinned] },
      { mode: 'list', sessionOrder: ['cx', 'cl', 'w'] },
      ROW0,
    );
    expect(openIds(deck, ROW0).slice(0, 3)).toEqual(['w', 'cx', 'cl']);
  });

  it('a session the caller has not placed yet follows the placed ones', () => {
    const fresh = session('new', 'claude-code', 'aaa');
    const deck = buildSessionDeck(
      { state: 'IDLE', allSessions: [fresh, codexFirst] },
      { mode: 'list', sessionOrder: ['cx'] },
      ROW0,
    );
    expect(openIds(deck, ROW0).slice(0, 2)).toEqual(['cx', 'new']);
  });
});

describe('buildSessionDeck — the detail view names its session on BACK', () => {
  it('BACK carries the session name instead of the generic "sessions"', () => {
    const ev = { state: 'IDLE', allSessions: [session('a', 'claude-code', 'payments-api')] };
    const deck = buildSessionDeck(ev, { mode: 'detail', openSessionId: 'a' }, ROW0);
    const back = deck.get('0_0')!;
    expect(back.action).toEqual({ kind: 'back' });
    expect(back.svg).toContain('BACK');
    expect(back.svg).toContain('payments-api');
    expect(back.svg).not.toContain('>sessions<');
  });

  it('two sessions of one project keep their distinguishing tag on BACK', () => {
    const ev = {
      state: 'IDLE',
      allSessions: [session('11111111-aaaa', 'claude-code', 'web'), session('22222222-bbbb', 'claude-code', 'web')],
    };
    const a = buildSessionDeck(ev, { mode: 'detail', openSessionId: '11111111-aaaa' }, ROW0).get('0_0')!.svg;
    const b = buildSessionDeck(ev, { mode: 'detail', openSessionId: '22222222-bbbb' }, ROW0).get('0_0')!.svg;
    expect(a).not.toBe(b);
  });
});

describe('buildSessionDeck — a usage provider with no data takes no key', () => {
  const POS = ['0_0', '1_0', '2_0', '3_0', '4_0', '0_1', '1_1', '2_1', '3_1', '4_1', '0_2', '1_2', '2_2', '3_2', '4_2'];
  const base = (codexRateLimits: unknown) => ({
    state: 'IDLE', allSessions: [session('a', 'claude-code', 'alpha')], usageKnown: false, codexRateLimits,
  });

  it('a windowless Codex block with only a limit id draws no "CODEX —" tile', () => {
    const deck = buildSessionDeck(base({ limitId: 'codex' }), { mode: 'list', showUsage: true }, POS);
    const svgs = [...deck.values()].map((c) => c.svg).join('');
    expect(svgs).not.toContain('>CODEX<');
    expect(svgs).not.toContain('CREDITS');
  });

  it('a credits object with no balance is no reading either', () => {
    const deck = buildSessionDeck(base({ limitId: 'premium', credits: { hasCredits: false } }), { mode: 'list', showUsage: true }, POS);
    expect([...deck.values()].map((c) => c.svg).join('')).not.toContain('CREDITS');
  });

  it('a real balance still draws the credits readout', () => {
    const deck = buildSessionDeck(base({ limitId: 'premium', credits: { balance: '12' } }), { mode: 'list', showUsage: true }, POS);
    expect([...deck.values()].map((c) => c.svg).join('')).toContain('CREDITS');
  });
});

// Ulanzi Studio QA on 2.0.0 (macOS, 2026-11-05): two sessions, AgentDeck on four
// keys — keys 3 and 4 were the near-black quiet tile and read as a missing icon.
describe('buildSessionDeck — keys without a session', () => {
  it('a list key with no session shows the OPEN SLOT card, not a blank tile', () => {
    const ev = { state: 'IDLE', allSessions: [session('a', 'claude-code', 'alpha'), session('b', 'codex-cli', 'beta')] };
    const deck = buildSessionDeck(ev, { mode: 'list' }, ['0_0', '1_0', '2_0', '3_0']);
    expect(openIds(deck, ['0_0', '1_0'])).toEqual(['a', 'b']);
    for (const pos of ['2_0', '3_0']) {
      expect(deck.get(pos)!.svg).toContain('>OPEN SLOT<');
      expect(deck.get(pos)!.action).toBeNull();
    }
  });

  it('with no sessions, keys past the single status card are OPEN SLOT too', () => {
    const deck = buildSessionDeck({ state: 'IDLE', allSessions: [] }, { mode: 'list' }, ROW0);
    expect(deck.get('3_0')!.svg).toContain('>OPEN SLOT<');
    expect(deck.get('4_0')!.svg).toContain('>OPEN SLOT<');
  });
});

describe('sparse Ulanzi layouts', () => {
  const sessions = Array.from({ length: 7 }, (_, i) => session('row' + i, 'claude-code', 'P' + i));
  const evt = { daemonConnected: true, allSessions: sessions, fiveHourPercent: 25, sevenDayPercent: 45 };
  it.each([1, 2, 3, 4, 5])('shows actual sessions on each page with usage enabled and %i keys', count => {
    const shown = new Set<string>();
    for (let page = 0; page < sessions.length; page++) {
      const cells = [...buildSessionDeck(evt, { mode: 'list', showUsage: true, page }, ROW0.slice(0, count)).values()];
      expect(cells.some(c => c.action?.kind === 'page')).toBe(true);
      if (count === 1) {
        expect(cells[0].svg).toContain('NEXT');
        expect(cells[0].svg).toContain('P' + page);
      } else {
        expect(cells.some(c => c.action?.kind === 'open')).toBe(true);
        for (const c of cells) if (c.action?.kind === 'open') shown.add(c.action.sessionId);
      }
    }
    if (count > 1) expect(shown.size).toBe(sessions.length);
  });

  const gateway = session('gw', 'openclaw', 'OpenClaw', {
    state: 'awaiting_permission', liveAnswerable: true, controlMode: 'managed',
    promptInstanceId: 'instance', question: 'Read files?',
    options: ['Once', 'Always', 'Deny'].map((label, index) => ({ label, index })),
  });
  it.each([1, 2, 3, 4, 5])('preserves BACK and the approval subject on %i keys', count => {
    const seen = new Set<number>();
    for (let page = 0; page < 4; page++) {
      const deck = buildSessionDeck({ daemonConnected: true, allSessions: [gateway] },
        { mode: 'detail', openSessionId: gateway.id, page }, ROW0.slice(0, count));
      expect(deck.get('0_0')?.action?.kind).toBe('back');
      if (count >= 2) expect(deck.get('1_0')?.svg).toContain('Read files?');
      if (count === 3) expect(deck.get('2_0')?.svg).toContain('check Gateway');
      for (const c of deck.values()) {
        if (c.action?.kind === 'decision') seen.add(c.action.index);
        expect(c.action?.kind).not.toBe('command');
      }
    }
    expect([...seen]).toEqual(count >= 4 ? [0, 1, 2] : []);
  });

  it.each([['awaiting_option', 'QUESTION'], ['awaiting_permission', 'PERMIT?']])(
    'shows where to answer a Hermes %s without offering a command', (state, label) => {
      const h = session('h', 'hermes', 'Hermes', { controlMode: 'observed', state, liveAnswerable: false });
      const deck = buildSessionDeck({ daemonConnected: true, allSessions: [h] }, { mode: 'detail', openSessionId: 'h' }, ROW0);
      expect(deck.get('2_0')?.svg).toContain(label);
      expect(deck.get('2_0')?.svg).toContain('answer in Hermes');
      expect(deck.get('2_0')?.action).toBeNull();
    });
});
