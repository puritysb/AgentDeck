import { describe, expect, it } from 'vitest';
import {
  PermissionMode,
  State,
  type PromptOptionsEvent,
  type SessionInfo,
  type StateUpdateEvent,
} from '@agentdeck/shared';
import { FocusedDetailState, permissionCommandForDetail } from '../focused-detail-state.js';

const claude: SessionInfo = {
  id: 'claude:enhance-timeline',
  port: 9121,
  projectName: 'enhance-timeline',
  agentType: 'claude-code',
  alive: true,
  state: State.PROCESSING,
};

function state(overrides: Partial<StateUpdateEvent>): StateUpdateEvent {
  return {
    type: 'state_update',
    state: State.PROCESSING,
    permissionMode: PermissionMode.DEFAULT,
    ...overrides,
  };
}

describe('FocusedDetailState', () => {
  it('keeps turn suggestions out of the keypad snapshot', () => {
    const store = new FocusedDetailState();
    const snapshot = store.applyState(state({
      sessionId: claude.id, state: State.IDLE, suggestedPrompt: 'run the test suite',
    }), claude);
    expect(snapshot?.state).toBe(State.IDLE);
    expect(snapshot).not.toHaveProperty('suggestedPrompt');
  });

  it('does not carry an OpenClaw GLM model into a focused Claude session', () => {
    const store = new FocusedDetailState();
    store.prime(claude);

    expect(store.applyState(state({
      sessionId: 'openclaw-gateway',
      focusedSessionId: 'openclaw-gateway',
      agentType: 'openclaw',
      modelName: 'GLM-5.2 (1M)',
    }), claude)).toBeNull();

    const detail = store.applyState(state({
      sessionId: claude.id,
      focusedSessionId: claude.id,
      agentType: 'claude-code',
      currentTool: 'Edit',
    }), claude);

    expect(detail).toMatchObject({ sessionId: claude.id, tool: 'Edit' });
    expect(detail?.modelName).toBeUndefined();
  });

  it('drops late options from another session and unscoped legacy options', () => {
    const store = new FocusedDetailState();
    store.prime(claude);
    const foreign: PromptOptionsEvent = {
      type: 'prompt_options',
      sessionId: 'openclaw-gateway',
      focusedSessionId: 'openclaw-gateway',
      promptType: 'multi_select',
      options: [{ index: 0, label: 'Switch to GLM' }],
    };
    const unscoped: PromptOptionsEvent = {
      type: 'prompt_options',
      promptType: 'multi_select',
      options: [{ index: 0, label: 'Run unrelated task' }],
    };

    expect(store.applyOptions(foreign, claude)).toBeNull();
    expect(store.applyOptions(unscoped, claude)).toBeNull();
    expect(store.snapshot?.options).toEqual([]);
  });

  it('accepts options correlated to the selected session', () => {
    const store = new FocusedDetailState();
    store.prime(claude);
    const options: PromptOptionsEvent = {
      type: 'prompt_options',
      sessionId: claude.id,
      focusedSessionId: claude.id,
      promptType: 'yes_no',
      question: 'Allow Edit?',
      options: [{ index: 0, label: 'Yes' }, { index: 1, label: 'No' }],
    };

    expect(store.applyOptions(options, claude)).toMatchObject({
      question: 'Allow Edit?',
      options: [{ index: 0, label: 'Yes' }, { index: 1, label: 'No' }],
    });
  });

  // An observed session has no live state channel — its prompt only ever
  // arrives on its sessions_list row. Opening one sends `focus_session`, and
  // the daemon replies with its GLOBAL snapshot stamped with that session's
  // focusedSessionId: it passes the attribution check, so applied as a
  // replacement it blanked the live question and its options off the deck.
  it('keeps an observed session\'s live prompt when the focus reply lands', () => {
    const observed: SessionInfo = {
      id: 'observed:claude:abc-123',
      port: 0,
      projectName: 'AgentDeck',
      agentType: 'claude-code',
      alive: true,
      controlMode: 'observed',
      state: State.AWAITING_OPTION,
      question: 'Pick a language',
      options: [{ index: 0, label: 'TypeScript' }, { index: 1, label: 'Swift' }],
      liveAnswerable: true,
    };
    const store = new FocusedDetailState();
    store.prime(observed);

    const focusReply = state({ state: State.IDLE, focusedSessionId: observed.id });
    expect(store.applyState(focusReply, observed)).toMatchObject({
      state: State.AWAITING_OPTION,
      question: 'Pick a language',
      options: [{ index: 0, label: 'TypeScript' }, { index: 1, label: 'Swift' }],
    });
  });

  it('still lets a managed session\'s live state replace its detail snapshot', () => {
    const store = new FocusedDetailState();
    store.prime(claude);
    expect(store.applyState(
      state({
        state: State.AWAITING_OPTION,
        sessionId: claude.id,
        question: 'Allow Edit?',
        options: [{ index: 0, label: 'Yes' }],
      }),
      claude,
    )).toMatchObject({
      state: State.AWAITING_OPTION,
      question: 'Allow Edit?',
      options: [{ index: 0, label: 'Yes' }],
    });
  });
});


it('binds one-time approval to the displayed request and drops cross-question and superseded presses', () => {
  const store = new FocusedDetailState();
  const permission: SessionInfo = { ...claude, id: 'observed:opencode:p', port: 0, agentType: 'opencode',
    controlMode: 'observed', liveAnswerable: true, state: State.AWAITING_PERMISSION,
    requestId: 'ocperm:p:first', question: 'bash: harmless probe' };
  const displayed = store.prime(permission);
  expect(permissionCommandForDetail(permission, displayed, 0, permission.question)).toEqual({ type: 'permission_decision', requestId: 'ocperm:p:first', decision: 'allow' });
  expect(permissionCommandForDetail(permission, displayed, 1, permission.question)?.decision).toBe('deny');
  expect(permissionCommandForDetail(permission, displayed, 2, permission.question)).toBeUndefined();
  expect(permissionCommandForDetail(permission, displayed, 0, 'Choose target')).toBeUndefined();
  expect(permissionCommandForDetail({ ...permission, requestId: 'ocperm:p:next' }, displayed, 0, permission.question)).toBeUndefined();
  expect(permissionCommandForDetail({ ...permission, id: 'observed:opencode:other' }, displayed, 0, permission.question)).toBeUndefined();
  expect(permissionCommandForDetail({ ...permission, liveAnswerable: false }, displayed, 0, permission.question)).toBeUndefined();
  expect(store.prime({ ...claude, question: 'Choose target' }).requestId).toBeUndefined();
});

it('locks only the displayed held group and ignores late receipts', async () => {
  const { SessionSlotManager } = await import('../session-slot-manager.js');
  const manager = new SessionSlotManager();
  const row = { ...claude, question: 'Again?', promptInstanceId: 'one' };
  const next = { ...row, promptInstanceId: 'two' };
  const detail = new FocusedDetailState();
  detail.prime(row);
  expect(detail.applyOptions({ type: 'prompt_options', sessionId: row.id, promptType: 'yes_no', options: [] },
    next)?.promptInstanceId).toBe('two');
  expect(manager.beginDecision(row, 'a')).toBe(true);
  expect(manager.beginDecision(row, 'b')).toBe(false);
  manager.updateSessions([next]);
  expect(manager.beginDecision(next, 'c')).toBe(true);
  const receipt = { type: 'prompt_decision_result', sessionId: row.id, promptInstanceId: 'one',
    decisionId: 'a', status: 'recorded' } as const;
  expect(manager.receiveDecision(receipt)).toBe(false);
  expect(manager.receiveDecision({ ...receipt, promptInstanceId: 'two', decisionId: 'c' })).toBe(true);
  manager.updateSessions([]);
  expect(manager.beginDecision(next, 'd')).toBe(true);
});
