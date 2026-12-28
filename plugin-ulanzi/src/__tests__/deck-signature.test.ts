import { StateStore } from '../state-store.js';
import { describe, expect, it } from 'vitest';
import { buildSessionDeck, taskKeys } from '@agentdeck/shared';
import { deckSignature, deckViewSignature } from '../deck-signature.js';

/**
 * The signature exists to skip repaints. Its only failure mode is a
 * render-affecting field that ISN'T in it: two visibly different states then
 * compare equal, the repaint is swallowed, and the device keeps showing the old
 * frame — which reads as a dead button rather than a stale image. Each case
 * below is a state pair that must NOT compare equal.
 */
describe('D200H deckSignature — every render-affecting change must be visible', () => {
  const base = {
    state: 'awaiting_option',
    allSessions: [{
      id: 'observed:claude:abc',
      state: 'awaiting_option',
      question: 'Pick a language',
      options: [{ label: 'TypeScript' }, { label: 'Swift' }],
      liveAnswerable: true,
    }],
  };

  const differsFrom = (patch: Record<string, unknown>) => {
    const changed = { ...base, allSessions: [{ ...base.allSessions[0], ...patch }] };
    return deckSignature(base) !== deckSignature(changed);
  };

  it('invalidates NOW and readout changes even without a state transition', () => {
    for (const patch of [{ activity: 'Reading' }, { goal: 'Ship fix' }, { contextPercent: 42 }, { subagents: { active: 2 } }, { effortLevel: 'high' }, { permissionMode: 'plan' },
      { backgroundTaskCount: 1 }, { backgroundStandbyCount: 1 }]) {
      expect(differsFrom(patch)).toBe(true);
    }
  });

  it('is stable when nothing changed', () => {
    expect(deckSignature(base)).toBe(deckSignature({ ...base, allSessions: [...base.allSessions] }));
  });

  it('changes when a multi-question prompt advances to the next question', () => {
    // The whole point: `state` stays awaiting_option and `currentTool` stays
    // empty across the swap, so only the question/options/group index move.
    expect(differsFrom({
      question: 'Pick a target',
      options: [{ label: 'macOS' }, { label: 'Android' }],
      askGroupIndex: 1,
    })).toBe(true);
  });

  it('changes when only the question text moves', () => {
    expect(differsFrom({ question: 'Ship it?' })).toBe(true);
  });

  it('changes when only the option labels move', () => {
    expect(differsFrom({ options: [{ label: 'Rust' }, { label: 'Go' }] })).toBe(true);
  });

  it('changes when only the group index moves', () => {
    expect(differsFrom({ askGroupIndex: 2 })).toBe(true);
  });

  it('changes when answerability flips (dead-button regression)', () => {
    expect(differsFrom({ liveAnswerable: false })).toBe(true);
  });

  it('changes when the prompt shape flips to multi-select', () => {
    expect(differsFrom({ promptType: 'multi_select' })).toBe(true);
  });

  it('changes on review badge transitions', () => {
    expect(differsFrom({ reviewStatus: 'running' })).toBe(true);
    expect(differsFrom({ reviewRisk: 'high', reviewFindings: 2 })).toBe(true);
  });

  it('changes on usage-only updates (quota gauges ride a separate event)', () => {
    expect(deckSignature(base)).not.toBe(deckSignature({ ...base, fiveHourPercent: 42 }));
    expect(deckSignature(base)).not.toBe(deckSignature({
      ...base, codexRateLimits: { primary: { usedPercent: 10 } },
    }));
    expect(deckSignature(base)).not.toBe(deckSignature({
      ...base, codexRateLimits: { lunaReserve: { usedPercent: 11, available: true } },
    }));
    expect(deckSignature({
      ...base, codexRateLimits: { lunaReserve: { usedPercent: 11, available: true } },
    })).not.toBe(deckSignature({
      ...base, codexRateLimits: { lunaReserve: { usedPercent: 12, available: true } },
    }));
    expect(deckSignature({
      ...base, codexRateLimits: { credits: { hasCredits: true, unlimited: false, balance: '62500' } },
    })).not.toBe(deckSignature({
      ...base, codexRateLimits: { credits: { hasCredits: true, unlimited: false, balance: '62400' } },
    }));
  });
});

describe('local weekly preference and quota-only repaint', () => {
  it('invalidates for every weekly view and changed key placement', () => {
    const modes = ['both', '7d', 'scoped'] as const;
    const signatures = modes.map(claudeWeeklyMode => deckViewSignature({}, { mode: 'list', claudeWeeklyMode }, ['0_2']));
    expect(new Set(signatures).size).toBe(3);
    expect(signatures[0]).not.toBe(deckViewSignature({}, { mode: 'list' }, ['0_2', '1_2']));
    expect(deckViewSignature({}, { mode: 'list' }, ['0_2', '1_2'])).toBe(deckViewSignature({}, { mode: 'list' }, ['1_2', '0_2']));
  });
  it('redraws Fable-only percent, binding and reset changes', () => {
    const cap = { label: 'Fable', percent: 82, active: false, resetsAt: '2099-01-01' };
    const initial = deckSignature({ scopedLimits: [cap] });
    for (const patch of [{ percent: 83 }, { active: true }, { resetsAt: '2099-01-02' }]) {
      expect(deckSignature({ scopedLimits: [{ ...cap, ...patch }] })).not.toBe(initial);
    }
    expect(deckSignature({ scopedLimits: [] })).not.toBe(initial);
  });
});

it('invalidates the deck when Dot appears, stops, ages or clears', () => {
  const dot = { configured: true, hosting: true, reportState: 'working', reportedAt: 1800000000000, expiresAt: 1800001800000 };
  const values = [null, dot, { ...dot, hosting: false }, { ...dot, reportState: 'stale' }].map(dot => deckSignature({ dot }));
  expect(new Set(values).size).toBe(4);
});


it('invalidates every name-only change that changes the actual shared deck pixels', () => {
  const positions = ['0_0', '1_0', '2_0', '3_0', '4_0', '0_1', '1_1', '2_1'];
  const view = { mode: 'list' as const };
  const session = { id: 'observed:claude:aaa1', port: 0, state: 'idle', alive: true,
    agentType: 'claude-code', controlMode: 'observed', projectName: 'same', displayName: 'Before' };
  const event = { state: 'idle', allSessions: [session, { ...session, id: 'observed:claude:bbb2' }] };
  const pixels = (ev: unknown) => [...buildSessionDeck(ev, view, positions).values()].map(cell => cell.svg).join('');
  for (const patch of [{ displayName: 'After' }, { displayName: '' }, { projectName: 'different' }]) {
    const changed = { ...event, allSessions: [{ ...session, ...patch }, event.allSessions[1]] };
    expect(pixels(changed)).not.toBe(pixels(event));
    expect(deckViewSignature(changed, view, positions)).not.toBe(deckViewSignature(event, view, positions));
  }
});

it('repaints a scoped peer receipt even when capture stays idle and clears it on disconnect', () => {
  const store = new StateStore();
  expect(store.apply({type:'voice_state',state:'idle',deliveryStatus:'held',sessionId:'session-a'})).toBe(true);
  const view = {mode:'detail' as const,openSessionId:'session-a',voiceState:store.voiceState,voiceDeliveryStatus:store.voiceDeliveryStatus,voiceDeliverySessionId:store.voiceDeliverySessionId};
  const before = deckViewSignature({},view,[]);
  expect(store.apply({type:'voice_state',state:'idle',deliveryStatus:'refused',sessionId:'session-a'})).toBe(true);
  expect(deckViewSignature({},{...view,voiceDeliveryStatus:store.voiceDeliveryStatus},[])).not.toBe(before);
  store.setConnected(false);expect(store.voiceDeliveryStatus).toBeUndefined();
});

it('repaints both offline and connected Dot keys when local task progress changes', () => {
  const positions = ['0_0', '1_0', '2_0'];
  for (const daemonConnected of [true, false]) {
    const ev = { daemonConnected };
    const signatures = new Set<string>();
    for (const panelBadge of ['RUN', 'TEST', 'OPENING', 'WAIT', 'DONE', 'BLOCKED', 'UNKNOWN'] as const) {
      const view = { mode: 'list', panelMode: 'launcher', panelBadge } as const;
      signatures.add(deckViewSignature(ev, view, positions));
      const cell = buildSessionDeck(ev, view, positions).get('0_0');
      const expected = ({ RUN: 'RUN TASK', WAIT: 'WAITING', DONE: 'ANSWERED' } as Record<string, string>)[panelBadge] ?? panelBadge;
      expect(cell?.svg).toContain('>' + expected + '<');
      if (panelBadge === 'DONE') expect(cell?.svg).toContain('Tap to chat');
      if (panelBadge === 'RUN') expect(cell?.svg).toContain('Hold to chat');
      expect(cell?.action).toEqual({kind: 'open-panel'});
    }
    expect(signatures.size).toBe(7);
  }
});

it('keeps hooks read-only and invalidates a tab key across reused positions and stale rosters', () => {
  const positions = ['0_0','1_0','2_0','3_0'];
  const tab = { id:'111111111111aabb',provider:'gemini',state:'working',revision:1,canFocus:true };
  const hook = { ...tab,id:'2222222222222222',provider:'copilot-cli',canFocus:false };
  const state = { state:'idle',daemonConnected:true,allSessions:[] };
  const view = {mode:'list' as const, agentKeys:taskKeys({version:1,items:[tab,hook]})};
  const cells = [...buildSessionDeck(state,view,positions).values()];
  expect(cells[0].svg).toContain('OPEN TAB');
  expect(cells[0].svg).not.toContain('AABB');
  const peer = { ...tab, id:'222222222222cccc' };
  const paired = { ...view, agentKeys:taskKeys({version:1, items:[tab,peer]}) };
  const pair = [...buildSessionDeck(state,paired,positions).values()];
  expect(pair[0].svg).toContain('AABB');
  expect(pair[1].svg).toContain('CCCC');
  expect(pair[0].action).not.toEqual(pair[1].action);
  expect(cells[0].action?.kind).toBe('open-panel');
  expect(cells[1].svg).toContain('READ ONLY');
  expect(cells[1].action).toBeNull();
  const changed = {...view,agentKeys:taskKeys({version:1,items:[{...tab,state:'ended',revision:2},hook]})};
  expect(deckViewSignature(state,view,positions)).not.toBe(deckViewSignature(state,changed,positions));
  const gone = [...buildSessionDeck({...state,daemonConnected:false},view,positions).values()];
  expect(gone.some(c => c.svg.includes('GEMINI'))).toBe(false);
});
