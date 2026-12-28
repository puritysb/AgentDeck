import { expect, it } from 'vitest';
import { buildSessionDeck, type DeckAction, type SessionInfo, type BridgeEvent } from '@agentdeck/shared';
import { StateStore } from '../state-store.js';
import { DecisionKeys } from '../decision-keys.js';
import { deckSignature } from '../deck-signature.js';

const sid = 'openclaw-gateway';
const row: SessionInfo = {
  id: sid, agentType: 'openclaw', controlMode: 'managed', alive: true, port: 18789,
  state: 'awaiting_permission', liveAnswerable: true, question: 'Read files?',
  projectName: 'OpenClaw', options: [{ index: 3, label: 'Once' }, { index: 4, label: 'Deny' }],
};
const cells = (store: StateStore) => buildSessionDeck(store.toLayoutInput(sid),
  { mode: 'detail', openSessionId: sid, decision: store.decisionFor(sid) }, ['0_0', '1_0', '2_0', '3_0', '4_0']);
function show(store: StateStore, instance: string) {
  store.apply({ type: 'sessions_list', sessions: [{ ...row, promptInstanceId: instance }] });
  const action = cells(store).get('2_0')?.action;
  if (action?.kind !== 'decision') throw Error('unbound approval');
  return action;
}

it('cannot send a delayed decision to a new approval with an identical title', () => {
  const store = new StateStore();
  store.setConnected(true);
  const a = show(store, 'A');
  const old = deckSignature(store.toLayoutInput(sid));
  const keys = new DecisionKeys();
  keys.pushed('key', DecisionKeys.binding(a));
  keys.down('key');
  const b = show(store, 'B');
  expect(deckSignature(store.toLayoutInput(sid))).not.toBe(old);
  expect(keys.matches('key', b)).toBe(false);
  keys.pushed('key', DecisionKeys.binding(b));
  expect(keys.matches('key', b)).toBe(false);
  keys.up('key');
  expect(keys.matches('key', b)).toBe(true);
  expect(store.beginDecision(a, 'late')).toBeUndefined();
  expect(store.beginDecision({ ...b, index: 99 }, 'bad')).toBeUndefined();
  expect(store.beginDecision(b, 'ok')).toEqual({
    type: 'prompt_decision', sessionId: sid, promptInstanceId: 'B',
    decisionId: 'ok', index: 3, question: row.question,
  });
  expect(store.beginDecision(b, 'duplicate')).toBeUndefined();
  expect(cells(store).get('2_0')?.svg).toContain('SENT');
  const ack = { type: 'prompt_decision_result', sessionId: sid, decisionId: 'ok', status: 'expired' } as const;
  expect(store.apply({ ...ack, promptInstanceId: 'A' })).toBe(false);
  expect(store.apply({ ...ack, promptInstanceId: 'B' })).toBe(true);
  expect(cells(store).get('2_0')?.svg).toContain('EXPIRED');
  expect(show(store, 'C').promptInstanceId).toBe('C');
});

it('never downgrades an identified approval to a stale relay or a legacy command', () => {
  const store = new StateStore();
  store.setConnected(true);
  show(store, 'A');
  store.apply({ type: 'state_update', sessionId: sid, state: row.state, question: 'Old',
    options: [{ index: 1, label: 'stale' }] } as BridgeEvent);
  expect(show(store, 'B')).toMatchObject({ question: row.question, index: 3 });
  for (const next of [{ ...row, state: 'idle', question: undefined, options: [] }, row]) {
    store.apply({ type: 'sessions_list', sessions: [next] });
    const actions: DeckAction[] = [...cells(store).values()].map(c => c.action);
    expect(actions.some(a => a?.kind === 'decision' ||
      (a?.kind === 'command' && ['select_option', 'respond'].includes(a.command.type)))).toBe(false);
  }
});

it('keeps NEXT from opening an unrelated session when a one-key roster shrinks', () => {
  const keys = new DecisionKeys();
  const next = { kind: 'page', delta: 1 } as const;
  const open = { kind: 'open', sessionId: 'B' } as const;
  keys.pushed('one', DecisionKeys.binding(next));
  keys.down('one');
  expect(keys.matches('one', open)).toBe(false);
  keys.pushed('one', DecisionKeys.binding(open));
  expect(keys.matches('one', open)).toBe(false);
  keys.up('one');
  expect(keys.matches('one', open)).toBe(true);
  expect(keys.matches('one', { ...open, sessionId: 'C' })).toBe(false);
});

it('keeps a separate legacy gateway working and forgets capability on disconnect', () => {
  const store = new StateStore();
  store.setConnected(true);
  show(store, 'A');
  store.apply({ type: 'sessions_list', sessions: [row, { ...row, id: 'legacy' }] });
  expect(store.toLayoutInput(sid).requireGatewayInstance).toBe(true);
  expect(store.toLayoutInput('legacy').requireGatewayInstance).toBe(false);
  store.setConnected(false);
  store.setConnected(true);
  expect(store.toLayoutInput(sid).requireGatewayInstance).toBe(false);
});
