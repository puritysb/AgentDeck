import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_SETTINGS_RULES, State, taskKeys, type SessionInfo } from '@agentdeck/shared';
import { renderSlotConfig } from '../renderers/slot-svg.js';
import { SessionSlotManager, isPlusFamily, type DeckLayout } from '../session-slot-manager.js';

const SD_PLUS_LAYOUT: DeckLayout = {
  columns: 4,
  rows: 2,
  keyCount: 8,
  family: 'streamdeckplus',
};

// Classic Stream Deck (15 keys, no encoder) — carries usage on the last 2 keys.
const SD_CLASSIC_LAYOUT: DeckLayout = {
  columns: 5,
  rows: 3,
  keyCount: 15,
  family: 'streamdeck',
};

// Stream Deck + XL (36 keys, 6 dials) — Plus family: usage rides the dials, so no
// keypad key is reserved and all 36 keys are session-fillable.
const SD_PLUS_XL_LAYOUT: DeckLayout = {
  columns: 9,
  rows: 4,
  keyCount: 36,
  family: 'streamdeckplusxl',
};

// Stream Deck XL (32 keys, no encoder) — carries usage on its last keypad keys.
const SD_XL_LAYOUT: DeckLayout = {
  columns: 8,
  rows: 4,
  keyCount: 32,
  family: 'streamdeckxl',
};

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: 'session-1',
    port: 9121,
    projectName: 'AgentDeck',
    agentType: 'claude-code',
    alive: true,
    state: State.IDLE,
    modelName: 'opus-4',
    effortLevel: 'high',
    ...overrides,
  };
}

describe('SessionSlotManager with linked tasks on multiple devices', () => {
  const mini = { columns: 3, rows: 2, keyCount: 6, family: 'streamdeckmini', deviceId: 'mini' };
  const rows = [
    makeSession({ id: 'oc', projectName: 'A', agentType: 'openclaw' }),
    makeSession({ id: 'hermes', projectName: 'B', agentType: 'hermes' }),
    ...['C', 'D', 'E', 'F'].map(id => makeSession({ id, projectName: id })),
  ];
  function tabs(count: number) {
    return taskKeys({ version: 1, items: Array.from({ length: count }, (_, i) => ({
      provider: 'gemini', id: i.toString(16).padStart(16, '0'), state: 'working', canFocus: true, revision: 100,
    })) });
  }
  function visible(manager: SessionSlotManager, layout: DeckLayout) {
    return Array.from({ length: layout.keyCount }, (_, slot) => manager.getSlotConfig(slot, layout))
      .flatMap(cell => cell.session ? [cell.session.id] : []);
  }

  it('preserves the Mini page on a task refresh when all sessions fit on the Plus', () => {
    const manager = new SessionSlotManager();
    manager.updateConnectors(tabs(1));
    manager.updateSessions(rows);
    const first = visible(manager, mini);
    manager.nextPage(mini);
    const second = visible(manager, mini);
    expect(first.length).toBe(4);
    expect(second.length).toBe(2);
    manager.updateConnectors(tabs(1));
    manager.updateSessions(rows);
    expect(visible(manager, mini)).toEqual(second);
    expect(manager.getSlotConfig(5, mini).label).toBe('2/2');
    expect(manager.handleSlotPress(1, mini)).toMatchObject({ action: 'enter-detail', sessionId: second[0] });
  });

  it('keeps other decks usable when only one deck moves to its second page', () => {
    const manager = new SessionSlotManager();
    manager.updateConnectors(tabs(1));
    manager.updateSessions(rows);
    const first = visible(manager, mini);
    manager.nextPage(mini);
    expect(visible(manager, SD_PLUS_LAYOUT)).toEqual(manager.sessions.map(row => row.id));
    expect(visible(manager, { ...mini, deviceId: 'other' })).toEqual(first);
  });

  it('clamps the selected page as soon as an external key disappears, even without a new roster', () => {
    const manager = new SessionSlotManager();
    manager.updateConnectors(tabs(1));
    manager.updateSessions(rows);
    manager.nextPage(mini);
    manager.updateConnectors([]);
    expect(visible(manager, mini)).toEqual(manager.sessions.map(row => row.id));
    manager.updateConnectors(tabs(1));
    expect(manager.getSlotConfig(5, mini).label).toBe('1/2');
  });

  it('keeps OpenClaw and Hermes reachable through every refresh at the task limit', () => {
    const manager = new SessionSlotManager();
    const seen = new Set<string>();
    for (let page = 0; page < rows.length; page++) {
      manager.updateConnectors(tabs(8));
      manager.updateSessions(rows);
      for (const id of visible(manager, mini)) seen.add(id);
      expect(manager.handleSlotPress(5, mini).action).toBe('next-page');
      manager.nextPage(mini);
    }
    expect(seen).toEqual(new Set(rows.map(row => row.id)));
  });
});

describe('SessionSlotManager same-project labels (#544)', () => {
  it('tags session keys that share project and agent, and leaves a lone one as-is', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({ id: '5f8f5c2a-1111', projectName: 'chezmoi', startedAt: '2026-10-14T10:00:00Z' }),
      makeSession({ id: 'b80ccccf-2222', projectName: 'chezmoi', startedAt: '2026-10-14T11:00:00Z' }),
      makeSession({ id: 'aaaa0000-3333', projectName: 'solo' }),
    ]);
    const labels = [0, 1, 2, 3, 4, 5, 6, 7]
      .map((slot) => manager.getSlotConfig(slot, SD_PLUS_LAYOUT))
      .filter((c) => c.type === 'session')
      .map((c) => c.label);
    expect(labels).toEqual(expect.arrayContaining(['chezmoi #5f8f', 'chezmoi #b80c', 'solo']));
  });
});

describe('SessionSlotManager detail layout', () => {
  it('keeps detail focus on its session when an independent same-project thread appears', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({ id: 'codex:old', agentType: 'codex-cli', state: State.IDLE, startedAt: '2026-04-11T10:00:00Z' }),
    ]);
    manager.enterDetailView('codex:old');
    expect(manager.focusedSessionId).toBe('codex:old');

    manager.updateSessions([
      makeSession({ id: 'codex:old', agentType: 'codex-cli', state: State.IDLE, startedAt: '2026-04-11T10:00:00Z' }),
      makeSession({ id: 'codex:new', agentType: 'codex-cli', state: State.PROCESSING, startedAt: '2026-04-11T10:02:00Z' }),
    ]);

    expect(manager.view).toBe('detail');
    expect(manager.focusedSessionId).toBe('codex:old');
    expect(manager.getFocusedSession()?.id).toBe('codex:old');
    expect(manager.sessions).toHaveLength(2);
  });

  it('exits detail view when the focused session is gone with no fold successor', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({ id: 'claude:1', agentType: 'claude-code', state: State.IDLE }),
    ]);
    manager.enterDetailView('claude:1');

    manager.updateSessions([]);

    expect(manager.view).toBe('list');
    expect(manager.focusedSessionId).toBeNull();
  });

  it('assigns separate slots to independent same-project Codex threads', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({
        id: 'codex:old',
        agentType: 'codex-cli',
        state: State.IDLE,
        startedAt: '2026-04-11T10:00:00Z',
      }),
      makeSession({
        id: 'codex:new',
        agentType: 'codex-cli',
        state: State.PROCESSING,
        currentTool: 'exec',
        startedAt: '2026-04-11T10:02:00Z',
      }),
      makeSession({
        id: 'claude:1',
        agentType: 'claude-code',
        state: State.IDLE,
        startedAt: '2026-04-11T10:01:00Z',
      }),
    ]);

    expect(manager.sessions.map(s => s.id)).toEqual(['claude:1', 'codex:old', 'codex:new']);
    expect(manager.sessions[2]).toMatchObject({
      currentTool: 'exec',
      state: State.PROCESSING,
    });
  });

  it('shows one connected empty-state readout after local shortcuts', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([]);
    manager.updateConnectors([{ id: 'muse', badge: 'OPEN', revision: '1' }]);
    expect(manager.getSlotConfig(0, SD_PLUS_LAYOUT).agent?.id).toBe('muse');
    expect(manager.getSlotConfig(1, SD_PLUS_LAYOUT)).toMatchObject({
      type: 'status', label: 'HUB READY', subtitle: 'NO SESSION', icon: 'hub',
    });
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).type).toBe('empty');
  });

  it.each([[State.AWAITING_OPTION, 'QUESTION'], [State.AWAITING_PERMISSION, 'PERMIT?']] as const)(
    'directs display-only %s waits back to Hermes', (state, label) => {
      const manager = new SessionSlotManager();
      const row = makeSession({ id: 'hermes', agentType: 'hermes', controlMode: 'observed', state, liveAnswerable: false });
      manager.updateSessions([row]);
      manager.enterDetailView(row.id);
      expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status', label, subtitle: 'answer in Hermes' });
    },
  );

  it('renders the OpenClaw exec approval from the row when the relay says idle', () => {
    // `focus_session` is answered with the daemon's GLOBAL state_update, and
    // that machine is fed by every observed hook session — so an unrelated
    // Claude turn ending relays IDLE for the focused Gateway session and wipes
    // the approval out of the detail cache. The row still asserts it, and the
    // row is the only per-session source there is.
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({
        id: 'openclaw-gateway',
        agentType: 'openclaw',
        controlMode: 'managed',
        state: State.AWAITING_PERMISSION,
        question: 'rg --files-with-matches TODO src',
        options: [
          { index: 0, label: 'Allow once', shortcut: 'y' },
          { index: 1, label: 'Always allow', shortcut: 'a' },
          { index: 2, label: 'Deny', shortcut: 'n' },
        ],
        liveAnswerable: true,
      }),
    ]);
    manager.enterDetailView('openclaw-gateway');
    // The contaminated relay.
    manager.updateDetailState(State.IDLE, []);

    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({
      type: 'option', optionIndex: 0, option: { label: 'Allow once' },
    });
    expect(manager.getSlotConfig(3, SD_PLUS_LAYOUT)).toMatchObject({
      type: 'option', optionIndex: 1, option: { label: 'Always allow' },
    });
    expect(manager.getSlotConfig(4, SD_PLUS_LAYOUT)).toMatchObject({
      type: 'option', optionIndex: 2, option: { label: 'Deny' },
    });
  });

  it('shows an OpenClaw approval as display-only when it is not deliverable', () => {
    // No fabricated buttons: without `liveAnswerable` a press has nowhere to go.
    const manager = new SessionSlotManager();
    manager.updateSessions([
      makeSession({
        id: 'openclaw-gateway',
        agentType: 'openclaw',
        controlMode: 'managed',
        state: State.AWAITING_PERMISSION,
        question: 'rm -rf build',
        options: [{ index: 0, label: 'Allow once', shortcut: 'y' }],
      }),
    ]);
    manager.enterDetailView('openclaw-gateway');
    manager.updateDetailState(State.IDLE, []);

    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status' });
  });

  it.each([SD_CLASSIC_LAYOUT, SD_PLUS_LAYOUT])('keeps Gateway controls in place and shows routing on INFO for $family', layout => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ id: 'openclaw', projectName: 'OpenClaw', agentType: 'openclaw' })]);
    manager.enterDetailView('openclaw');
    const controls = () => Array.from({ length: layout.keyCount }, (_, i) => manager.getSlotConfig(i, layout))
      .map(cell => cell.preset?.localAction);
    const hero = () => renderSlotConfig(manager.getSlotConfig(1, layout), {
      layout, animFrame: 0, isStale: false, detail: { state: manager.detailState },
    });
    const idle = controls();
    expect(idle.slice(2, 6)).toEqual(['pick_model', 'open_gateway', 'pick_effort', 'voice_ptt']);
    manager.updateDetailState(State.PROCESSING, []);
    expect(controls()).toEqual(idle);
    expect(hero()).toContain('sd-bg-detail-openclaw');
    expect(hero()).toContain('>ROUTING<');
    expect(manager.getSlotConfig(layout.keyCount - 1, layout).type).toBe('stop');
    manager.updateDetailState(State.PROCESSING, [], 'logs.tail', 'tail latest logs');
    expect(hero()).toContain('logs.tail');
    expect(controls()).toEqual(idle);
  });

  it('aliases the model name on detail MODEL surfaces (status card + OpenClaw preset)', () => {
    // Claude Code IDLE: MODEL status card subtitle uses the alias, not the raw
    // upstream id. On the 8-key SD+ the VOICE key claims the last content slot,
    // so the MODEL card appears on layouts with more room (classic 15-key).
    const cc = new SessionSlotManager();
    cc.updateSessions([makeSession({ modelName: 'claude-sonnet-4-6', effortLevel: undefined })]);
    cc.enterDetailView('session-1');
    cc.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'claude-sonnet-4-6');
    const ccModelCard = Array.from({ length: SD_CLASSIC_LAYOUT.keyCount }, (_, i) => i)
      .map(i => cc.getSlotConfig(i, SD_CLASSIC_LAYOUT))
      .find(c => c.type === 'status' && c.label === 'MODEL');
    expect(ccModelCard).toMatchObject({ type: 'status', label: 'MODEL', subtitle: 'sonnet 4.6' });

    // OpenClaw IDLE: model preset subtitle is aliased too.
    const oc = new SessionSlotManager();
    oc.updateSessions([makeSession({ id: 'oc', agentType: 'openclaw', modelName: 'claude-opus-4-7' })]);
    oc.enterDetailView('oc');
    oc.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'claude-opus-4-7');
    const ocModelPreset = [0, 1, 2, 3, 4, 5, 6, 7]
      .map(i => oc.getSlotConfig(i, SD_PLUS_LAYOUT))
      .find(c => c.type === 'preset' && c.preset?.label === 'MODEL');
    expect(ocModelPreset?.preset?.subtitle).toBe('opus 4.7');
  });

  it('renders the MODEL tile exactly once in Claude PROCESSING detail (no duplicate)', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ state: State.PROCESSING, modelName: 'claude-opus-4-8' })]);
    manager.enterDetailView('session-1');
    manager.updateDetailState(State.PROCESSING, [], 'Edit', 'cli.ts', undefined, 'claude-opus-4-8', 'acceptEdits');

    const labels = [0, 1, 2, 3, 4, 5, 6, 7]
      .map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT))
      .filter(c => c.type === 'status' && c.label === 'MODEL');
    expect(labels).toHaveLength(1);
  });

  it('does not duplicate MODEL on OpenClaw idle (preset + status card)', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ id: 'oc', agentType: 'openclaw', modelName: 'gpt-5' })]);
    manager.enterDetailView('oc');
    manager.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'gpt-5');

    const modelSurfaces = [0, 1, 2, 3, 4, 5, 6, 7]
      .map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT))
      .filter(c => (c.type === 'status' && c.label === 'MODEL') || (c.type === 'preset' && c.preset?.label === 'MODEL'));
    expect(modelSurfaces).toHaveLength(1);
    expect(modelSurfaces[0].type).toBe('preset');
  });

  it('does not render a READY/idle tile while a Claude session is PROCESSING', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ state: State.PROCESSING, modelName: 'claude-opus-4-8' })]);
    manager.enterDetailView('session-1');
    manager.updateDetailState(State.PROCESSING, [], 'Edit', 'cli.ts', undefined, 'claude-opus-4-8', 'acceptEdits');

    const idleTiles = [0, 1, 2, 3, 4, 5, 6, 7]
      .map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT))
      .filter(c => c.type === 'status' && (c.label === 'READY' || c.subtitle === 'idle'));
    expect(idleTiles).toHaveLength(0);
  });

  it('keeps observed Claude PROCESSING free of queued task buttons', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({
      id: 'observed:claude:1',
      controlMode: 'observed',
      port: 0,
      state: State.PROCESSING,
      currentTool: 'Edit',
    })]);
    manager.enterDetailView('observed:claude:1');

    const configs = Array.from({ length: SD_PLUS_LAYOUT.keyCount }, (_, i) =>
      manager.getSlotConfig(i, SD_PLUS_LAYOUT));
    expect(configs.filter((config) => config.type === 'preset')).toHaveLength(0);
    expect(configs.filter((config) => config.type === 'stop')).toHaveLength(1);
  });

  it.each([SD_PLUS_LAYOUT, SD_CLASSIC_LAYOUT])('routes an observed question from the grid to its exact choice on $family', layout => {
    const manager = new SessionSlotManager();
    const row = makeSession({ id: 'observed:claude:film', agentType: 'claude-code', controlMode: 'observed',
      port: 0, state: State.AWAITING_OPTION, liveAnswerable: true, question: 'When?',
      options: [{ index: 0, label: 'Start now' }, { index: 1, label: 'Later' }] });
    const slots = () => Array.from({ length: layout.keyCount }, (_, i) => manager.getSlotConfig(i, layout));
    manager.updateSessions([row]);
    const press = manager.handleSlotPress(slots().findIndex(c => c.session?.id === row.id), layout);
    expect(press).toMatchObject({ action: 'enter-detail', sessionId: row.id });
    manager.enterDetailView(press.sessionId!);
    const choice = slots().findIndex(c => c.option?.label === 'Start now');
    expect(manager.handleSlotPress(choice, layout)).toMatchObject({ action: 'select-option', optionIndex: 0 });
    manager.updateSessions([{ ...row, liveAnswerable: false }]);
    expect(manager.handleSlotPress(choice, layout).action).toBe(process.platform === 'darwin' ? 'reveal-session' : 'none');
  });

  it('observed AskUserQuestion: options are inert without liveAnswerable, pressable with it', () => {
    const options = [
      { index: 0, label: '7 days' },
      { index: 1, label: '14 days' },
    ];
    const build = (liveAnswerable?: boolean) => {
      const manager = new SessionSlotManager();
      manager.updateSessions([makeSession({
        id: 'observed:claude:ask',
        controlMode: 'observed',
        port: 0,
        state: State.AWAITING_OPTION,
        question: 'Which cleanup window?',
        options,
        ...(liveAnswerable == null ? {} : { liveAnswerable }),
      })]);
      manager.enterDetailView('observed:claude:ask');
      return Array.from({ length: SD_PLUS_LAYOUT.keyCount }, (_, i) =>
        manager.getSlotConfig(i, SD_PLUS_LAYOUT));
    };

    // No reachable terminal host: mirror the prompt, never a dead button.
    const inert = build(undefined);
    expect(inert.filter((c) => c.type === 'option')).toHaveLength(0);
    expect(inert.filter((c) => c.type === 'status' && c.label === '7 days')).toHaveLength(1);
    // Explicit false must behave exactly like absent — the App Store daemon
    // sends it in that polarity on purpose.
    expect(build(false).filter((c) => c.type === 'option')).toHaveLength(0);

    // The CLI daemon found a host: the same labels become real presses.
    const live = build(true);
    const pressable = live.filter((c) => c.type === 'option');
    expect(pressable).toHaveLength(2);
    expect(pressable.map((c) => c.optionIndex)).toEqual([0, 1]);
    expect(pressable[0].option?.label).toBe('7 days');
  });

  it('renders no MODEL tile for observed Codex PROCESSING on every Stream Deck layout', () => {
    for (const layout of [SD_PLUS_LAYOUT, SD_CLASSIC_LAYOUT]) {
      const manager = new SessionSlotManager();
      manager.updateSessions([makeSession({
        id: 'observed:codex:1',
        agentType: 'codex-cli',
        controlMode: 'observed',
        port: 0,
        state: State.PROCESSING,
        modelName: 'gpt-5.6-sol high',
      })]);
      manager.enterDetailView('observed:codex:1');

      const configs = Array.from({ length: layout.keyCount }, (_, i) =>
        manager.getSlotConfig(i, layout));
      const modelSlots = configs.filter(
        config => config.type === 'status' && config.label === 'MODEL',
      );

      expect(modelSlots).toHaveLength(0);
      expect(configs.filter((config) => config.type === 'status' && config.label === 'WORKING')).toHaveLength(1);
      const locate = process.platform === 'darwin' ? ['reveal_session'] : [];
      expect(configs.filter(c => c.type === 'preset').map(c => c.preset?.localAction)).toEqual(locate);
      expect(configs.filter((config) => config.type === 'empty')).toHaveLength(layout.keyCount - 3 - locate.length);
    }
  });

  it('never renders MODEL as a key for any observed session state', () => {
    const scenarios: Partial<SessionInfo>[] = [
      { id: 'observed:claude:idle', agentType: 'claude-code', state: State.IDLE },
      { id: 'observed:opencode:idle', agentType: 'opencode', state: State.IDLE },
      { id: 'observed:claude:notice', agentType: 'claude-code', state: State.AWAITING_PERMISSION },
      {
        id: 'observed:claude:gate',
        agentType: 'claude-code',
        state: State.AWAITING_PERMISSION,
        requestId: 'request-1',
      },
    ];

    for (const layout of [SD_PLUS_LAYOUT, SD_CLASSIC_LAYOUT]) {
      for (const scenario of scenarios) {
        const manager = new SessionSlotManager();
        manager.updateSessions([makeSession({
          controlMode: 'observed',
          port: 0,
          modelName: 'must-not-render',
          ...scenario,
        })]);
        manager.enterDetailView(scenario.id!);

        const configs = Array.from({ length: layout.keyCount }, (_, i) =>
          manager.getSlotConfig(i, layout));
        expect(configs.some(config => config.type === 'status' && config.label === 'MODEL')).toBe(false);
      }
    }
  });

  it('does not render a STANDBY/idle tile while an OpenClaw session is PROCESSING', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ id: 'oc', agentType: 'openclaw', state: State.PROCESSING, modelName: 'gpt-5' })]);
    manager.enterDetailView('oc');
    manager.updateDetailState(State.PROCESSING, [], 'route', undefined, undefined, 'gpt-5');

    const idleTiles = [0, 1, 2, 3, 4, 5, 6, 7]
      .map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT))
      .filter(c => c.type === 'status' && (c.label === 'STANDBY' || c.subtitle === 'idle'));
    expect(idleTiles).toHaveLength(0);
  });

  it('uses actual parser options and reserves MORE only when awaiting overflow exists', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ state: State.AWAITING_OPTION })]);
    manager.enterDetailView('session-1');
    manager.updateDetailState(State.AWAITING_OPTION, [
      { index: 0, label: 'Yes' },
      { index: 1, label: 'No' },
      { index: 2, label: 'Always allow' },
      { index: 3, label: 'Deny' },
      { index: 4, label: 'Explain' },
    ]);

    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 0 });
    expect(manager.getSlotConfig(5, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 3 });
    expect(manager.getSlotConfig(6, SD_PLUS_LAYOUT)).toMatchObject({ type: 'next-page', label: '1/2' });
    expect(manager.getSlotConfig(7, SD_PLUS_LAYOUT)).toMatchObject({ type: 'esc', label: 'active' });
  });

  // A single AskUserQuestion call can hold several questions and swaps between
  // them without ever leaving the awaiting state — so the page clamp (which only
  // ever shrinks the page to fit) would carry a stale page into a new question.
  it('resets option paging when the question changes, not just when awaiting ends', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ state: State.AWAITING_OPTION })]);
    manager.enterDetailView('session-1');
    const fiveOptions = [
      { index: 0, label: 'Yes' }, { index: 1, label: 'No' }, { index: 2, label: 'Always allow' },
      { index: 3, label: 'Deny' }, { index: 4, label: 'Explain' },
    ];
    manager.updateDetailState(State.AWAITING_OPTION, fiveOptions, undefined, undefined, 'Pick a language');
    expect(manager.handleSlotPress(6, SD_PLUS_LAYOUT)).toMatchObject({ action: 'next-page' });
    manager.nextPage(SD_PLUS_LAYOUT); // the plugin applies it
    expect(manager.getSlotConfig(6, SD_PLUS_LAYOUT)).toMatchObject({ label: '2/2' });

    // Next question, same awaiting state and same option count.
    manager.updateDetailState(State.AWAITING_OPTION, fiveOptions, undefined, undefined, 'Pick a target');
    expect(manager.getSlotConfig(6, SD_PLUS_LAYOUT)).toMatchObject({ label: '1/2' });
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 0 });
    // And the echo a press carries names the question actually on screen.
    expect(manager.detailQuestion).toBe('Pick a target');
  });

  // Whether an observed session's options are pressable is the daemon's call:
  // it may be able to type into that session's terminal, or be holding its
  // AskUserQuestion hook open. Reading controlMode alone made both cases inert.
  it('makes observed options pressable exactly when the daemon says they are answerable', () => {
    const options = [{ index: 0, label: 'TypeScript' }, { index: 1, label: 'Swift' }];
    const observed = (liveAnswerable?: boolean) => makeSession({
      id: 'observed:claude:abc',
      state: State.AWAITING_OPTION,
      controlMode: 'observed',
      question: 'Pick a language',
      options,
      ...(liveAnswerable === undefined ? {} : { liveAnswerable }),
    });

    const answerable = new SessionSlotManager();
    answerable.updateSessions([observed(true)]);
    answerable.enterDetailView('observed:claude:abc');
    expect(answerable.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 0 });
    expect(answerable.getSlotConfig(3, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 1 });

    // Absent flag ⇒ inert mirror of the terminal, never a button going nowhere.
    for (const session of [observed(false), observed(undefined)]) {
      const inert = new SessionSlotManager();
      inert.updateSessions([session]);
      inert.enterDetailView('observed:claude:abc');
      expect(inert.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({
        type: 'status', subtitle: 'answer in terminal',
      });
    }
  });
});

// Phase 2: SD+ relocates AWAITING option/permission selection AND the suggested-
// prompt quick-send onto the keypad (encoders now show usage permanently).
describe('SD+ keypad relocation (Phase 2)', () => {
  it('AWAITING permission renders selectable option buttons + ESC on the SD+ keypad', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ state: State.AWAITING_PERMISSION })]);
    manager.enterDetailView('session-1');
    manager.updateDetailState(State.AWAITING_PERMISSION, [
      { index: 0, label: 'Yes', shortcut: 'y' },
      { index: 1, label: "Yes, and don't ask again", shortcut: 'a' },
      { index: 2, label: 'No', shortcut: 'n' },
    ]);

    // Options are pressable keypad buttons that dispatch select-option.
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', optionIndex: 0 });
    expect(manager.handleSlotPress(2, SD_PLUS_LAYOUT)).toMatchObject({ action: 'select-option', optionIndex: 0 });
    expect(manager.handleSlotPress(4, SD_PLUS_LAYOUT)).toMatchObject({ action: 'select-option', optionIndex: 2 });
    // ESC remains on the last key to cancel.
    expect(manager.getSlotConfig(7, SD_PLUS_LAYOUT)).toMatchObject({ type: 'esc', label: 'active' });
    expect(manager.handleSlotPress(7, SD_PLUS_LAYOUT)).toMatchObject({ action: 'esc' });
  });

  it('keeps canned prompts off every keypad family', () => {
    for (const layout of [SD_PLUS_LAYOUT, SD_CLASSIC_LAYOUT]) {
      const manager = new SessionSlotManager();
      manager.updateSessions([makeSession({ state: State.IDLE })]);
      manager.enterDetailView('session-1');
      manager.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'claude-opus-4-8');
      const configs = Array.from({ length: layout.keyCount }, (_, i) => manager.getSlotConfig(i, layout));
      expect(configs.filter(c => c.type === 'preset' && (c.preset?.prompt || c.preset?.localAction === 'review_run'))).toEqual([]);
      expect(configs.some(c => c.type === 'preset' && c.preset?.localAction === 'voice_ptt')).toBe(true);
      expect(manager.handleSlotPress(layout.keyCount - 1, layout)).toEqual({ action: 'none' });
    }
  });
});

describe('SessionSlotManager list-view usage tiles', () => {
  const fewSessions = (n: number) =>
    Array.from({ length: n }, (_, i) => makeSession({ id: `s${i}`, port: 9121 + i, projectName: `p${i}` }));

  const CODEX_LIMITS = {
    primary: { usedPercent: 30, windowMinutes: 300, resetsAt: '2099-01-01T00:00:00Z' },
    secondary: { usedPercent: 12, windowMinutes: 10080, resetsAt: '2099-01-08T00:00:00Z' },
  };

  it('pins Claude 5H/7D to the last two keys of a classic Stream Deck (no Codex)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17 });
    manager.updateSessions(fewSessions(3));

    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usagePercent: 17, usageKnown: true, usageAgent: 'claude', usageWindow: '7d' });
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usagePercent: 42, usageKnown: true, usageAgent: 'claude', usageWindow: '5h' });
    // Sessions fill the front keys.
    expect(manager.getSlotConfig(0, SD_CLASSIC_LAYOUT).type).toBe('session');
  });

  it('reserves 4 keys (Claude 5h/7d + Codex 5h/7d), left-aligned, when both agents report quota', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({
      fiveHourPercent: 42,
      fiveHourResetsAt: '2099-01-01T00:00:00Z',
      sevenDayPercent: 17,
      sevenDayResetsAt: '2099-01-02T00:00:00Z',
      codexRateLimits: CODEX_LIMITS,
    });
    manager.updateSessions(fewSessions(3));

    // Block is the last 4 keys: 11=C5h, 12=C7d, 13=CX5h, 14=CX7d.
    expect(manager.getSlotConfig(11, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usageAgent: 'claude', usageWindow: '5h', usagePercent: 42 });
    expect(manager.getSlotConfig(12, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usageAgent: 'claude', usageWindow: '7d', usagePercent: 17 });
    // Codex windows use the same short labels — agent rides usageAgent/brand dot.
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usageAgent: 'codex', usageWindow: '5h', usagePercent: 30 });
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usageAgent: 'codex', usageWindow: '7d', usagePercent: 12 });
    // Sessions still fill the front keys (before the reserved block).
    expect(manager.getSlotConfig(0, SD_CLASSIC_LAYOUT).type).toBe('session');
  });

  it('hides Codex tiles when only Claude reports quota (reserve 2, not 4)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17 });
    manager.updateSessions(fewSessions(3));

    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(2);
    // No Codex tiles anywhere (agent identity rides usageAgent, not a label).
    const agents = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).usageAgent);
    expect(agents.some((a) => a === 'codex')).toBe(false);
  });

  it('hides Claude tiles when only Codex reports quota (reserve 2 Codex tiles)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ codexRateLimits: CODEX_LIMITS });
    manager.updateSessions(fewSessions(3));

    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usageAgent: 'codex' });
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usageAgent: 'codex' });
    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(2);
  });

  it('replaces the Codex 5h/7d keys with one LUNA gauge while account quota is exhausted', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({
      fiveHourPercent: 42,
      sevenDayPercent: 17,
      codexRateLimits: {
        ...CODEX_LIMITS,
        secondary: { ...CODEX_LIMITS.secondary!, usedPercent: 100 },
        lunaReserve: { usedPercent: 32, regularResetsAt: '2099-01-01T00:00:00Z', available: true },
      },
    });
    manager.updateSessions(fewSessions(3));

    // 3 usage keys: Claude 5H/7D + one LUNA gauge carrying the reserve itself
    // (usagePercent = reserve used, usageLuna drives the crescent renderer).
    expect(manager.getSlotConfig(12, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usageAgent: 'claude', usagePercent: 42 });
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usageAgent: 'claude', usagePercent: 17 });
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({
      type: 'usage', usageLabel: 'LUNA', usageAgent: 'codex', usagePercent: 32,
      usageLuna: { usedPercent: 32, regularResetsAt: '2099-01-01T00:00:00Z', available: true },
    });
    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(3);

    // Without the reserve the same report seats the Codex windows again (4 keys).
    const plain = new SessionSlotManager();
    plain.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: CODEX_LIMITS });
    plain.updateSessions(fewSessions(3));
    expect(plain.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '5H', usageAgent: 'codex', usagePercent: 30 });
    expect(plain.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'usage', usageLabel: '7D', usageAgent: 'codex', usagePercent: 12 });
    const plainTypes = Array.from({ length: 15 }, (_, i) => plain.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(plainTypes.filter((t) => t === 'usage')).toHaveLength(4);
  });

  it('seats the purchased-credit balance ahead of the Luna reserve once a Codex window is exhausted', () => {
    const credits = { hasCredits: true, unlimited: false, balance: '62500' };
    const exhausted = { ...CODEX_LIMITS, secondary: { ...CODEX_LIMITS.secondary!, usedPercent: 100 }, credits };
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: exhausted });
    manager.updateSessions(fewSessions(3));
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({
      type: 'usage', usageLabel: 'CREDITS', usageAgent: 'codex',
      usageCredits: { balance: 62500 },
    });
    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(3);

    // With a reserve too, both are keys: credits first, then LUNA.
    const both = new SessionSlotManager();
    both.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: {
      ...exhausted, lunaReserve: { usedPercent: 32, available: true },
    } });
    both.updateSessions(fewSessions(3));
    expect(both.getSlotConfig(13, SD_CLASSIC_LAYOUT)).toMatchObject({ usageLabel: 'CREDITS' });
    expect(both.getSlotConfig(14, SD_CLASSIC_LAYOUT)).toMatchObject({ usageLabel: 'LUNA' });

    // A zero balance is not being spent: the exhausted window stays.
    const broke = new SessionSlotManager();
    broke.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: {
      ...exhausted, credits: { hasCredits: false, unlimited: false, balance: '0' },
    } });
    broke.updateSessions(fewSessions(3));
    const labels = Array.from({ length: 15 }, (_, i) => broke.getSlotConfig(i, SD_CLASSIC_LAYOUT))
      .filter((c) => c.type === 'usage').map((c) => c.usageLabel);
    expect(labels).not.toContain('CREDITS');
    expect(labels).toContain('7D');
  });

  it('does NOT reserve usage on Stream Deck+ (encoder carries usage)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: CODEX_LIMITS });
    manager.updateSessions(fewSessions(3));

    for (let slot = 0; slot < 8; slot++) {
      expect(manager.getSlotConfig(slot, SD_PLUS_LAYOUT).type).not.toBe('usage');
    }
  });

  it('does NOT reserve usage on the Stream Deck + XL (6 dials carry usage)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: CODEX_LIMITS });
    manager.updateSessions(fewSessions(3));

    // All 36 keys stay session/status — none pinned to usage (it lives on the dials).
    for (let slot = 0; slot < SD_PLUS_XL_LAYOUT.keyCount; slot++) {
      expect(manager.getSlotConfig(slot, SD_PLUS_XL_LAYOUT).type).not.toBe('usage');
    }
  });

  it('pins usage to the last keys of the Stream Deck XL (no encoder, 32 keys)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, codexRateLimits: CODEX_LIMITS });
    manager.updateSessions(fewSessions(3));

    // Same keypad-usage path as the classic deck, scaled to 32 keys: the reserved
    // block is the last 4 keys (Claude 5h/7d + Codex 5h/7d).
    expect(manager.getSlotConfig(28, SD_XL_LAYOUT)).toMatchObject({ type: 'usage', usageAgent: 'claude', usageWindow: '5h' });
    expect(manager.getSlotConfig(31, SD_XL_LAYOUT)).toMatchObject({ type: 'usage', usageAgent: 'codex', usageWindow: '7d' });
    expect(manager.getSlotConfig(0, SD_XL_LAYOUT).type).toBe('session');
  });

  it('isPlusFamily covers both dial-bearing families but not the plain XL', () => {
    expect(isPlusFamily('streamdeckplus')).toBe(true);
    expect(isPlusFamily('streamdeckplusxl')).toBe(true);
    expect(isPlusFamily('streamdeckxl')).toBe(false);
    expect(isPlusFamily('streamdeck')).toBe(false);
    expect(isPlusFamily(undefined)).toBe(false);
  });

  it('reserves NO usage keys when no quota was fed (hide-if-absent)', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions(fewSessions(1));
    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(0);
  });

  it('drops Claude tiles when its quota goes stale (hide-if-absent on stale)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17 });
    manager.updateSessions(fewSessions(3));
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT).type).toBe('usage');

    manager.updateUsage({ fiveHourPercent: 42, sevenDayPercent: 17, usageStale: true });
    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'usage')).toHaveLength(0);
  });

  it('fits 13 sessions on a classic deck without paging (15 keys − 2 usage)', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 1, sevenDayPercent: 2 });
    manager.updateSessions(fewSessions(13));

    const types = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type);
    expect(types.filter((t) => t === 'session')).toHaveLength(13);
    expect(types.filter((t) => t === 'next-page')).toHaveLength(0);
    expect(types.filter((t) => t === 'usage')).toHaveLength(2);
  });

  it('paginates over capacity: NEXT→ at slot 12, usage at 13/14', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 1, sevenDayPercent: 2 });
    manager.updateSessions(fewSessions(15)); // > 13 cap → 12/page + NEXT

    expect(manager.getSlotConfig(12, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'next-page', label: '1/2' });
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT).type).toBe('usage');
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT).type).toBe('usage');
    const sessionCount = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type)
      .filter((t) => t === 'session').length;
    expect(sessionCount).toBe(12);
  });

  it('repositions NEXT→ ahead of a 4-key usage block when paginating', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 1, sevenDayPercent: 2, codexRateLimits: CODEX_LIMITS });
    manager.updateSessions(fewSessions(15)); // > (15 − 4) cap → paginate

    // NEXT→ sits just before the reserved block: keyCount(15) − 1 − reserve(4) = 10.
    expect(manager.getSlotConfig(10, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'next-page' });
    for (const s of [11, 12, 13, 14]) {
      expect(manager.getSlotConfig(s, SD_CLASSIC_LAYOUT).type).toBe('usage');
    }
    const sessionCount = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT).type)
      .filter((t) => t === 'session').length;
    expect(sessionCount).toBe(10); // cap(11) − 1 NEXT key
  });

  it('pressing a usage tile resolves to refresh-usage', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 5, sevenDayPercent: 6 });
    manager.updateSessions(fewSessions(2));
    expect(manager.handleSlotPress(14, SD_CLASSIC_LAYOUT)).toEqual({ action: 'refresh-usage' });
  });

  it('shows usage tiles even with zero sessions', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 5, sevenDayPercent: 6 });
    manager.updateSessions([]);
    expect(manager.getSlotConfig(13, SD_CLASSIC_LAYOUT).type).toBe('usage');
    expect(manager.getSlotConfig(14, SD_CLASSIC_LAYOUT).type).toBe('usage');
    // Status cards still render on the front keys.
    expect(manager.getSlotConfig(0, SD_CLASSIC_LAYOUT)).toMatchObject({ type: 'status', label: 'HUB READY' });
  });
});

describe('VOICE hold-to-talk key', () => {
  const allSlots = (mgr: SessionSlotManager, layout: DeckLayout) =>
    Array.from({ length: layout.keyCount }, (_, i) => mgr.getSlotConfig(i, layout));

  function idleDetailManager(): SessionSlotManager {
    const mgr = new SessionSlotManager();
    mgr.updateSessions([makeSession({})]);
    mgr.enterDetailView('session-1');
    mgr.updateDetailState(State.IDLE, []);
    return mgr;
  }

  it('renders VOICE after the CC idle presets and maps its press to voice-ptt-begin', () => {
    const mgr = idleDetailManager();
    const configs = allSlots(mgr, SD_PLUS_LAYOUT);
    const voiceSlot = configs.findIndex(c => c.type === 'preset' && c.preset?.localAction === 'voice_ptt');
    expect(voiceSlot).toBeGreaterThanOrEqual(0);
    expect(configs[voiceSlot].preset).toMatchObject({ label: 'VOICE', subtitle: 'hold to talk' });

    const press = mgr.handleSlotPress(voiceSlot, SD_PLUS_LAYOUT);
    expect(press).toMatchObject({ action: 'voice-ptt-begin', sessionId: 'session-1' });
  });

  it('keeps evaluation outside the primary controller keys', () => {
    expect(allSlots(idleDetailManager(), SD_PLUS_LAYOUT).some(c => c.preset?.localAction === 'review_run')).toBe(false);
  });

  it('shows scoped held/refused receipts independently of capture and clears them for a new capture', () => {
    const mgr = idleDetailManager();
    const subtitle = () => allSlots(mgr, SD_PLUS_LAYOUT).find(c => c.preset?.localAction === 'voice_ptt')?.preset?.subtitle;
    expect(mgr.updateVoiceState('idle','held','session-1')).toBe(true);
    expect(subtitle()).toBe('approve in Claude');
    expect(mgr.updateVoiceState('idle','refused','session-1')).toBe(true);
    expect(subtitle()).toBe('Claude refused');
    mgr.updateVoiceState('idle','held','other-session');expect(subtitle()).toBe('hold to talk');
    mgr.updateVoiceState('recording');mgr.updateVoiceState('idle');expect(subtitle()).toBe('hold to talk');
  });

  it('restyles the VOICE key from daemon voice_state transitions', () => {
    const mgr = idleDetailManager();
    expect(mgr.updateVoiceState('recording')).toBe(true);
    expect(mgr.updateVoiceState('recording')).toBe(false); // no repaint on no-op
    const voice = allSlots(mgr, SD_PLUS_LAYOUT)
      .find(c => c.type === 'preset' && c.preset?.localAction === 'voice_ptt');
    expect(voice?.preset?.subtitle).toBe('● listening');
  });

  it.each([
    ['peer-first', 'PEER VOICE', 'inbox first'],
    ['terminal', 'VOICE', 'to terminal'],
    ['turn-end', 'VOICE', 'at turn end'],
  ] as const)('shows the observed Claude %s route before capture', (route, label, subtitle) => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ id: 'observed:claude:1', controlMode: 'observed', voiceInputRoute: route })]);
    manager.enterDetailView('observed:claude:1');
    expect(allSlots(manager, SD_PLUS_LAYOUT).find(c => c.preset?.localAction === 'voice_ptt')?.preset)
      .toMatchObject({label, subtitle});
  });

  it('offers user-authored VOICE on observed Claude idle (terminal-injection delivery)', () => {
    const mgr = new SessionSlotManager();
    mgr.updateSessions([makeSession({
      id: 'observed:claude:abc',
      controlMode: 'observed',
      state: State.IDLE,
    })]);
    mgr.enterDetailView('observed:claude:abc');
    const configs = allSlots(mgr, SD_PLUS_LAYOUT);
    const voice = configs.find(c => c.type === 'preset' && c.preset?.localAction === 'voice_ptt');
    expect(voice?.preset?.label).toBe('VOICE');
    // The honest "control in terminal" tile survives the insertion.
    expect(configs.some(c => c.type === 'status' && c.label === 'IDLE')).toBe(true);
  });
});

describe('SessionSlotManager detail cache ownership', () => {
  // The 2026-07-17 guards stop a *foreign* event from being applied to the
  // focused session. They cannot help when the field was cached while another
  // session was focused and no event ever arrives for the new one — an idle or
  // mid-turn session emits nothing. That combination is what put OpenClaw's
  // GLM model on a Claude session's detail.
  const OPENCLAW = makeSession({
    id: 'openclaw-gateway', agentType: 'openclaw',
    projectName: 'OpenClaw', modelName: 'GLM-5.2 (1M)', effortLevel: undefined,
  });
  const CLAUDE = makeSession({
    id: 'claude-1', agentType: 'claude-code',
    projectName: 'AgentDeck', modelName: 'claude-opus-5', state: State.PROCESSING,
  });

  function managerWithBothSessions(): SessionSlotManager {
    const manager = new SessionSlotManager();
    manager.updateSessions([CLAUDE, OPENCLAW]);
    return manager;
  }

  it('does not carry the previous session model into the next detail view', () => {
    const manager = managerWithBothSessions();
    manager.enterDetailView('openclaw-gateway');
    manager.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'GLM-5.2 (1M)');
    expect(manager.detailModelName).toBe('GLM-5.2 (1M)');

    // Straight to another session's detail, with no state_update in between.
    manager.exitDetailView();
    manager.enterDetailView('claude-1');

    expect(manager.detailModelName).toBe('claude-opus-5');
  });

  it('seeds the detail readout from the session row rather than blanking it', () => {
    const manager = managerWithBothSessions();
    manager.enterDetailView('claude-1');

    // INFO renders manager.detailState directly, so a cleared cache would show
    // DISCONNECTED for a live session.
    expect(manager.detailState).toBe(State.PROCESSING);
    expect(manager.detailEffortLevel).toBe('high');
  });

  it('drops the cached model when re-entering a session that has none', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([
      OPENCLAW,
      makeSession({ id: 'unknown-1', modelName: undefined, effortLevel: undefined }),
    ]);
    manager.enterDetailView('openclaw-gateway');
    manager.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'GLM-5.2 (1M)');
    manager.enterDetailView('unknown-1');

    expect(manager.detailModelName).toBeUndefined();
  });
});

// The scoped per-model cap (e.g. the weekly "Fable" limit) and the keypad key it
// competes with Codex for. `scopedLimitClaimsUsageKey` is the shared arbiter —
// the D200H strip runs the same rule, so the two decks can never disagree about
// which limit the user is looking at.
describe('SessionSlotManager scoped cap vs the Codex usage keys', () => {
  const fewSessions = (n: number) =>
    Array.from({ length: n }, (_, i) => makeSession({ id: `s${i}`, port: 9121 + i, projectName: `p${i}` }));

  const CODEX_WEEKLY = { secondary: { usedPercent: 12, windowMinutes: 10080, resetsAt: '2099-01-08T00:00:00Z' } };
  // What a free ChatGPT tier reaches the plugin as: the account tier survives so
  // surfaces can still name the plan, but there are no rolling windows at all.
  const CODEX_FREE = { planType: 'free' };
  const FABLE = { label: 'Fable', percent: 98, active: true };
  const FABLE_IDLE = { label: 'Fable', percent: 61, active: false };

  const gauges = (usage: Parameters<SessionSlotManager['updateUsage']>[0]) => {
    const manager = new SessionSlotManager();
    manager.updateUsage(usage);
    manager.updateSessions(fewSessions(3));
    return Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT))
      .filter((c) => c.type === 'usage');
  };

  it('uses the entire Classic bottom row for Claude, weekly Codex and z.ai without MORE', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 22, sevenDayPercent: 46,
      codexRateLimits: CODEX_WEEKLY,
      zaiRateLimits: { primary: { usedPercent: 36, windowMinutes: 300 },
        secondary: { usedPercent: 42, windowMinutes: 10080 } },
    });
    const slots = Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT));
    expect(slots.slice(10).map(s => s.usageAgent)).toEqual(['claude', 'claude', 'codex', 'zai', 'zai']);
    expect(slots.some(s => s.type === 'usage-page')).toBe(false);
  });

  it('folds z.ai onto one key instead of paging when that makes the row fit', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 22, sevenDayPercent: 46,
      codexRateLimits: { primary: { usedPercent: 30, windowMinutes: 300 }, secondary: { usedPercent: 12, windowMinutes: 10080 } },
      zaiRateLimits: { primary: { usedPercent: 36, windowMinutes: 300 }, secondary: { usedPercent: 42, windowMinutes: 1440, quantity: 'mcp' } },
    });
    // Six readings on a five-key row: z.ai 5H + MCP share the last key.
    const row = [10, 11, 12, 13, 14].map((i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT));
    expect(row.some((s) => s.type === 'usage-page')).toBe(false);
    expect(row.map((s) => s.usageAgent)).toEqual(['claude', 'claude', 'codex', 'codex', 'zai']);
    expect(row[4]).toMatchObject({ usageZaiCycle: true });
    expect(row[4].usageZai?.map((g) => g.label)).toEqual(['5H', 'MCP']);
    // A press cycles both → 5H → MCP → both.
    expect(manager.handleSlotPress(14, SD_CLASSIC_LAYOUT)).toMatchObject({ action: 'cycle-zai-mode' });
    const shown = () => manager.getSlotConfig(14, SD_CLASSIC_LAYOUT).usageZai?.map((g) => g.label);
    expect(manager.cycleZaiMode(SD_CLASSIC_LAYOUT)).toBe('first');
    expect(shown()).toEqual(['5H']);
    expect(manager.cycleZaiMode(SD_CLASSIC_LAYOUT)).toBe('second');
    expect(shown()).toEqual(['MCP']);
    expect(manager.cycleZaiMode(SD_CLASSIC_LAYOUT)).toBe('both');
    expect(shown()).toEqual(['5H', 'MCP']);
  });

  it('keeps one z.ai window per key when the row has room', () => {
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 22, sevenDayPercent: 46,
      zaiRateLimits: { primary: { usedPercent: 36, windowMinutes: 300 }, secondary: { usedPercent: 42, windowMinutes: 1440, quantity: 'mcp' } },
    });
    const row = [11, 12, 13, 14].map((i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT));
    expect(row.map((s) => s.usageLabel)).toEqual(['5H', '7D', '5H', 'MCP']);
    expect(row.some((s) => s.usageZaiCycle)).toBe(false);
  });

  it('pages only when the row still overflows after folding, and recovers when the usage set shrinks', () => {
    // Stream Deck Neo: four keys per row, three of them free for usage.
    const NEO: DeckLayout = { columns: 4, rows: 2, keyCount: 8, family: 'streamdeckneo' };
    const manager = new SessionSlotManager();
    manager.updateUsage({ fiveHourPercent: 22, sevenDayPercent: 46,
      codexRateLimits: { primary: { usedPercent: 30, windowMinutes: 300 }, secondary: { usedPercent: 12, windowMinutes: 10080 } },
      zaiRateLimits: { primary: { usedPercent: 36, windowMinutes: 300 }, secondary: { usedPercent: 42, windowMinutes: 10080 } },
    });
    expect(manager.getSlotConfig(7, NEO)).toMatchObject({ type: 'usage-page', label: '1/2' });
    manager.cycleUsagePage(NEO);
    expect(manager.getSlotConfig(7, NEO)).toMatchObject({ type: 'usage-page', label: '2/2' });
    manager.updateUsage({ fiveHourPercent: 22, sevenDayPercent: 46, codexRateLimits: {}, zaiRateLimits: {} });
    expect(manager.getSlotConfig(6, NEO)).toMatchObject({ type: 'usage', usageAgent: 'claude' });
  });

  it('shares the weekly key with Fable even when there is spare capacity', () => {
    const tiles = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: CODEX_FREE, scopedLimits: [FABLE_IDLE],
    });
    expect(tiles).toHaveLength(2);
    expect(tiles.some((t) => t.usageAgent === 'codex')).toBe(false);
    expect(tiles[1].usageWeekly?.[1]).toMatchObject({ label: 'FABLE', percent: 61, inactive: true });
  });

  it('shows Claude 5H, 7D, active Fable, and Codex weekly together on 3 reserved keys', () => {
    const tiles = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: CODEX_WEEKLY, scopedLimits: [FABLE],
    });
    // On 15+ key Stream Deck devices, up to 4 keys are reserved.
    // Claude 5H, 7D, Fable, and Codex 7D (weekly) all show together across 4 keys.
    expect(tiles.map((t) => t.usageLabel)).toEqual(['5H', '7D', '7D']);
    expect(tiles[1].usageWeekly?.[1]).toMatchObject({ inactive: false, agent: 'claude' });
    expect(tiles[2]).toMatchObject({ usageAgent: 'codex' });
  });

  it('seats five readings canonically across the whole bottom row', () => {
    // Two questions, two answers. RANK decides what a scarce strip shows first:
    // an informational (inactive) cap must not push a live Codex window onto
    // page two, so it ranks last. SEAT decides where the survivors sit: within
    // whatever page you are looking at, the Claude cap still comes before Codex.
    const manager = new SessionSlotManager();
    manager.updateUsage({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: {
        primary: { usedPercent: 30, windowMinutes: 300 },
        secondary: { usedPercent: 12, windowMinutes: 10080 },
      },
      scopedLimits: [FABLE_IDLE],
    });
    manager.updateSessions(fewSessions(3));
    const page = () => Array.from({ length: 15 }, (_, i) => manager.getSlotConfig(i, SD_CLASSIC_LAYOUT))
      .filter((c) => c.type === 'usage')
      .map((c) => c.usageLabel);
    expect(page()).toEqual(['5H', '7D', '5H', '7D']);
    manager.cycleUsagePage(SD_CLASSIC_LAYOUT);
    expect(page()).toEqual(['5H', '7D', '5H', '7D']);
  });

  it('keeps both Codex windows beside active Fable across four keys', () => {
    const tiles = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: {
        primary: { usedPercent: 30, windowMinutes: 300 },
        secondary: { usedPercent: 12, windowMinutes: 10080 },
      },
      scopedLimits: [FABLE],
    });
    expect(tiles.map((t) => t.usageLabel)).toEqual(['5H', '7D', '5H', '7D']);
  });

  it('seats an inactive cap where the active one sat — ramp changes, position does not', () => {
    // The regression: the cap is a Claude limit but was ordered by whether it
    // was BINDING, so the same strip read `5H 7D FABLE CODEX` while Fable was
    // active and `5H 7D CODEX FABLE` an hour later. Nothing on screen said why,
    // and position is what a user's muscle memory is built on. `active` may
    // still change the ramp (`usageInactive`) and the paging rank — never the
    // seat.
    const idle = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: CODEX_WEEKLY, scopedLimits: [FABLE_IDLE],
    });
    const active = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17,
      codexRateLimits: CODEX_WEEKLY, scopedLimits: [FABLE],
    });
    expect(idle.map((t) => t.usageLabel)).toEqual(['5H', '7D', '7D']);
    expect(idle.map((t) => t.usageLabel)).toEqual(active.map((t) => t.usageLabel));
    expect(idle.map((t) => t.usageAgent)).toEqual(active.map((t) => t.usageAgent));
    expect(idle[1].usageWeekly?.[1]).toMatchObject({ label: 'FABLE', inactive: true });
    expect(active[1].usageWeekly?.[1]).toMatchObject({ label: 'FABLE', inactive: false });
    expect(idle[2]).toMatchObject({ usageAgent: 'codex' });
  });

  it('reserves no key for a Claude window the API did not report', () => {
    // 5h and 7d are reported independently, so a subscription can carry one and
    // not the other. Pushing the pair whenever EITHER was known spent a reserved
    // key drawing "—" for a window that does not exist — `updateUsage`'s own
    // comment already called that hide-if-absent.
    const sevenOnly = gauges({ sevenDayPercent: 17, codexRateLimits: CODEX_FREE });
    expect(sevenOnly.map((t) => t.usageLabel)).toEqual(['7D']);

    const fiveOnly = gauges({ fiveHourPercent: 42, codexRateLimits: CODEX_FREE });
    expect(fiveOnly.map((t) => t.usageLabel)).toEqual(['5H']);

    // A measured zero is a reading, not an absence.
    const zeros = gauges({ fiveHourPercent: 0, sevenDayPercent: 0, codexRateLimits: CODEX_FREE });
    expect(zeros.map((t) => t.usageLabel)).toEqual(['5H', '7D']);
    expect(zeros.every((t) => t.usageKnown)).toBe(true);
  });

  it('drops the scoped cap along with the Claude gauges when usage goes stale', () => {
    // `usageStale` says the whole Claude account half is untrustworthy; a scoped
    // cap read from that same payload is no more current than the 5H/7D beside it.
    const tiles = gauges({
      fiveHourPercent: 42, sevenDayPercent: 17, usageStale: true,
      codexRateLimits: CODEX_FREE, scopedLimits: [FABLE],
    });
    expect(tiles).toHaveLength(0);
  });

  it('shows Claude 5H, 7D, Fable, and a lone 30-day Codex window together across 3 reserved keys', () => {
    const tiles = gauges({
      fiveHourPercent: 45, sevenDayPercent: 65,
      codexRateLimits: {
        secondary: { usedPercent: 0, windowMinutes: 43200, resetsAt: '2026-09-07T05:06:33.000Z' },
        planType: 'free', limitId: 'codex',
        credits: { hasCredits: false, unlimited: false },
      },
      scopedLimits: [{ label: 'Fable', percent: 76, active: true }],
    });
    expect(tiles.map((t) => t.usageLabel)).toEqual(['5H', '7D', '30D']);
  });

  it('shows the scoped cap for a Codex-less, Claude-only user too', () => {
    const tiles = gauges({ fiveHourPercent: 42, sevenDayPercent: 17, scopedLimits: [FABLE] });
    expect(tiles.map((t) => t.usageLabel)).toEqual(['5H', '7D']);
  });
});

describe('OpenClaw setting picker (#463)', () => {
  afterEach(() => vi.useRealTimers());

  it('times out a silent daemon and ignores its late answer', () => {
    vi.useFakeTimers();
    const manager = openClaw();
    const query = manager.openPicker('effort')!;
    vi.advanceTimersByTime(SESSION_SETTINGS_RULES.requestTimeoutMs);
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ label: 'UNAVAILABLE', subtitle: expect.stringContaining('No response from daem') });
    expect(manager.applySessionSettings({ ...query, type: 'session_settings', settings: [] })).toBe(false);
  });

  it('keeps a refused mutation visible and closes only after matching success', () => {
    const manager = openClaw();
    const query = manager.openPicker('effort')!;
    const settings = [{ key: 'effort' as const, options: LEVELS }];
    manager.applySessionSettings({ ...query, type: 'session_settings', targetSessionKey: 'agent:main', settings });
    const set = manager.beginSettingMutation('effort', null)!;
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ label: 'SAVING' });
    manager.applySessionSettings({ ...set, type: 'session_settings', settings, error: 'not allowed' });
    expect(manager.pickerOpen).toBe('effort');
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ label: 'REFUSED', subtitle: 'not allowed' });
    const retry = manager.beginSettingMutation('effort', 'high')!;
    expect(manager.applySessionSettings({ ...set, type: 'session_settings', settings })).toBe(false);
    manager.applySessionSettings({ ...retry, type: 'session_settings', settings });
    expect(manager.pickerOpen).toBeNull();
  });


  const LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((id) => ({ id }));
  function openClaw(): SessionSlotManager {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({ id: 'openclaw-gateway', port: 18789, agentType: 'openclaw', state: State.IDLE, modelName: 'zai/glm-5.3' })]);
    manager.enterDetailView('openclaw-gateway');
    manager.updateDetailState(State.IDLE, [], undefined, undefined, undefined, 'zai/glm-5.3');
    return manager;
  }

  it('idle offers Gateway controls and a VOICE hold addressed to the Gateway', () => {
    const manager = openClaw();
    expect([2, 3, 4].map((slot) => (manager.getSlotConfig(slot, SD_PLUS_LAYOUT) as any).preset?.label))
      .toEqual(['MODEL', 'GATEWAY', 'THINKING']);
    for (const layout of [SD_PLUS_LAYOUT, { ...SD_PLUS_LAYOUT, keyCount: 6 }]) {
      const voice = Array.from({length: layout.keyCount}, (_, i) => i)
        .find(i => manager.getSlotConfig(i, layout).preset?.localAction === 'voice_ptt');
      expect(voice).toBeDefined();
      expect(manager.handleSlotPress(voice!, layout)).toMatchObject({action: 'voice-ptt-begin', sessionId: 'openclaw-gateway'});
    }
    expect(manager.handleSlotPress(4, SD_PLUS_LAYOUT)).toEqual({ action: 'open-setting-picker', settingKey: 'effort' });
    expect(manager.handleSlotPress(2, SD_PLUS_LAYOUT)).toEqual({ action: 'open-setting-picker', settingKey: 'model' });
  });

  it('pages the agent\'s own levels, marks current/default, and sends ids verbatim (null = default)', () => {
    const manager = openClaw();
    const query = manager.openPicker('effort')!;
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status', label: 'LOADING' });
    manager.applySessionSettings({
      type: 'session_settings', requestId: query.requestId, targetSessionKey: 'agent:main',
      sessionId: 'openclaw-gateway',
      settings: [{ key: 'effort', current: 'medium', default: 'high', options: LEVELS }],
    });
    // 8 cells (DEFAULT + 7 levels) over SD+ content keys 2-5 with MORE reserved.
    expect(manager.getSlotConfig(6, SD_PLUS_LAYOUT)).toMatchObject({ type: 'next-page', label: '1/2' });
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'setting-option', label: 'DEFAULT', subtitle: 'high', settingValue: null });
    expect(manager.handleSlotPress(2, SD_PLUS_LAYOUT)).toEqual({ action: 'set-setting', settingKey: 'effort', settingValue: null });
    expect(manager.getSlotConfig(5, SD_PLUS_LAYOUT)).toMatchObject({ label: 'medium', subtitle: 'current', tone: 'ready' });
    manager.nextPage(SD_PLUS_LAYOUT);
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ label: 'high', subtitle: 'default' });
    expect(manager.handleSlotPress(4, SD_PLUS_LAYOUT)).toEqual({ action: 'set-setting', settingKey: 'effort', settingValue: 'max' });
    // BACK leaves the picker, not the session.
    expect(manager.handleSlotPress(0, SD_PLUS_LAYOUT)).toEqual({ action: 'close-picker' });
  });

  it('shows the agent\'s refusal instead of a value, and the THINKING subtitle follows the agent', () => {
    const manager = openClaw();
    const effortQuery = manager.openPicker('effort')!;
    manager.applySessionSettings({ type: 'session_settings', requestId: effortQuery.requestId, targetSessionKey: 'agent:main', sessionId: 'openclaw-gateway', settings: [{ key: 'effort', current: 'xhigh', options: LEVELS }] });
    manager.closePicker();
    expect((manager.getSlotConfig(4, SD_PLUS_LAYOUT) as any).preset.subtitle).toBe('xhigh');
    const modelQuery = manager.openPicker('model')!;
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status', label: 'LOADING' });
    manager.applySessionSettings({ type: 'session_settings', requestId: modelQuery.requestId, targetSessionKey: 'agent:main', sessionId: 'openclaw-gateway', settings: [], error: 'model not allowed' });
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status', label: 'UNAVAILABLE', subtitle: 'model not allowed' });
  });

  it('a picker never survives a session switch', () => {
    const manager = openClaw();
    manager.openPicker('effort');
    manager.exitDetailView();
    expect(manager.pickerOpen).toBeNull();
  });
});

describe('Observed NOW card (#463)', () => {
  it('idle shows the row\'s activity, subagent fan-out and context in place of OBSERVED', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({
      id: 'observed:claude:a', port: 0, controlMode: 'observed', agentType: 'claude-code', state: State.IDLE,
      activity: 'Reviewing picker', contextPercent: 63, subagents: { active: 1, peak: 1, completed: 0 },
    })]);
    manager.enterDetailView('observed:claude:a');
    // SD+ content keys start with VOICE, then the real NOW readout.
    expect(manager.getSlotConfig(3, SD_PLUS_LAYOUT)).toMatchObject({
      type: 'status', label: '1 SUBAGENT', subtitle: 'Reviewing picker', detail: 'context 63%',
    });
  });

  it('mid-turn adds the goal next to the running tool', () => {
    const manager = new SessionSlotManager();
    manager.updateSessions([makeSession({
      id: 'observed:claude:a', port: 0, controlMode: 'observed', agentType: 'claude-code', state: State.PROCESSING,
      currentTool: 'Edit', activity: 'Editing deck.ts', goal: 'add the picker',
    })]);
    manager.enterDetailView('observed:claude:a');
    expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ label: 'Edit' });
    expect(manager.getSlotConfig(3, SD_PLUS_LAYOUT)).toMatchObject({ label: 'NOW', subtitle: 'add the picker' });
  });
});

describe('Dot integration first-key reservation', () => {
  const dot = { configured: true, hosting: true, reportState: null, reportedAt: null, expiresAt: null };
  it('prepends Dot without changing Hermes/OpenClaw order and clears on an absent snapshot', () => {
    const manager = new SessionSlotManager();
    const sessions = [makeSession({ id: 'oc', agentType: 'openclaw', projectName: 'A' }), makeSession({ id: 'hermes', agentType: 'hermes', projectName: 'B' }), makeSession({ id: 'code' })];
    manager.updateSessions(sessions);
    const before = [0, 1, 2].map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT).session?.id);
    manager.updateDot(dot);
    expect(manager.getSlotConfig(0, SD_PLUS_LAYOUT).type).toBe('dot');
    expect([1, 2, 3].map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT).session?.id)).toEqual(before);
    manager.updateDot({ ...dot, hosting: false });
    expect([1, 2, 3].map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT).session?.id)).toEqual(before);
    manager.updateDot(undefined);
    expect([0, 1, 2].map(i => manager.getSlotConfig(i, SD_PLUS_LAYOUT).session?.id)).toEqual(before);
  });
  it('pins Dot on every page without losing a session to pagination', () => {
    const manager = new SessionSlotManager(); manager.updateDot(dot);
    const sessions = Array.from({ length: 17 }, (_, i) => makeSession({ id: `s${i}`, projectName: `p${i}` }));
    manager.updateSessions(sessions);
    const found = new Set<string>();
    for (let page = 0; page < 3; page++) {
      expect(manager.getSlotConfig(0, SD_PLUS_LAYOUT).type).toBe('dot');
      for (let key = 1; key < 8; key++) { const s = manager.getSlotConfig(key, SD_PLUS_LAYOUT).session; if (s) found.add(s.id); }
      manager.nextPage(SD_PLUS_LAYOUT);
    }
    expect(found.size).toBe(17);
  });
});

it('pages observed OpenCode choices without repeating the first page', () => {
  const manager = new SessionSlotManager();
  manager.updateSessions([makeSession({ id: 'observed:opencode:q', agentType: 'opencode',
    controlMode: 'observed', liveAnswerable: true, state: State.AWAITING_OPTION,
    question: 'Choose a target', options: Array.from({ length: 9 }, (_, index) => ({ index, label: `Choice ${index}`, description: `Target details ${index}` })) })]);
  manager.enterDetailView('observed:opencode:q');
  const first = manager.getSlotConfig(2, SD_PLUS_LAYOUT);
  manager.nextPage(SD_PLUS_LAYOUT);
  const second = manager.getSlotConfig(2, SD_PLUS_LAYOUT);
  expect(first).toMatchObject({ type: 'option', optionIndex: 0, option: { description: 'Target details 0' } });
  expect(second.type).toBe('option');
  expect(second.optionIndex).toBeGreaterThan(0);
});

it('offers OpenCode one-time permission only with a live native response channel', () => {
  const manager = new SessionSlotManager();
  const row = makeSession({ id: 'observed:opencode:p', agentType: 'opencode', controlMode: 'observed',
    liveAnswerable: true, state: State.AWAITING_PERMISSION, requestId: 'ocperm:p:permission1', question: 'bash: harmless probe' });
  manager.updateSessions([row]); manager.enterDetailView(row.id);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', option: { label: 'Allow once' }, optionIndex: 0 });
  expect(manager.getSlotConfig(3, SD_PLUS_LAYOUT)).toMatchObject({ type: 'option', option: { label: 'Deny' }, optionIndex: 1 });
  manager.updateSessions([{ ...row, liveAnswerable: false }]);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).type).not.toBe('option');
});

it('refreshes friendly labels without changing deck targets (#544/#632)', () => {
  const manager = new SessionSlotManager();
  const a = makeSession({id:'5f8faaaa', displayName:'Alpha'});
  const b = makeSession({id:'b80cbbbb', displayName:'Beta'});
  manager.updateSessions([a,b]);
  expect(manager.displayNameFor(a,10)).toBe('Alp… #5f8f');
  manager.updateSessions([{...a,displayName:undefined},b]);
  expect(manager.displayNameFor(a)).toBe('Alpha #5f8f');
  manager.updateSessions([{...a,displayName:''}, {...b,displayName:'Renamed'}]);
  expect(manager.displayNameFor(a)).toBe('AgentDeck #5f8f');
  expect(manager.sessions.map(s=>s.id)).toEqual(['5f8faaaa','b80cbbbb']);
});


describe('observed question page controls', () => {
  it.each([SD_PLUS_LAYOUT, { columns: 3, rows: 2, keyCount: 6, family: 'streamdeck' } as DeckLayout])('exposes a reachable NEXT button for every original option on $keyCount keys', layout => {
    const manager = new SessionSlotManager();
    const options = Array.from({ length: 9 }, (_, i) => ({ index: 30 + i, label: `Choice ${i}` }));
    const session = makeSession({ id: 'observed:opencode:pages', agentType: 'opencode', controlMode: 'observed',
      state: State.AWAITING_OPTION, question: 'Which target?', liveAnswerable: true, options });
    manager.updateSessions([session]);
    manager.enterDetailView(session.id);
    const seen = new Set<number>();
    for (let page = 0; page < options.length; page++) {
      const cells = Array.from({ length: layout.keyCount }, (_, slot) => manager.getSlotConfig(slot, layout));
      for (const cell of cells) if (cell.type === 'option' && typeof cell.optionIndex === 'number') seen.add(cell.optionIndex);
      if (seen.size === options.length) break;
      const next = cells.findIndex(cell => cell.type === 'next-page');
      expect(next).toBeGreaterThanOrEqual(0);
      expect(manager.handleSlotPress(next, layout).action).toBe('next-page');
      manager.nextPage(layout);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual(options.map(option => option.index));
  });
});

it('keeps observed question pages across unrelated relay updates and resets on a new prompt', () => {
  const manager = new SessionSlotManager();
  const row = makeSession({ id: 'observed:opencode:stable', agentType: 'opencode', controlMode: 'observed',
    state: State.AWAITING_OPTION, question: 'First question', liveAnswerable: true,
    options: Array.from({length: 9}, (_, index) => ({index, label: `Option ${index}`})) });
  manager.updateSessions([row]); manager.enterDetailView(row.id); manager.nextPage(SD_PLUS_LAYOUT);
  const secondPage = manager.getSlotConfig(2, SD_PLUS_LAYOUT).optionIndex;
  expect(secondPage).toBeGreaterThan(0);
  manager.updateDetailState(State.IDLE, [], undefined, undefined, 'Another session');
  manager.updateSessions([{...row}]);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).optionIndex).toBe(secondPage);
  manager.updateSessions([{...row, question: 'New question'}]);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).optionIndex).toBe(0);
});

it('pages the identified gateway prompt even when the relay has fewer choices', () => {
  const manager = new SessionSlotManager();
  const row = makeSession({
    id: 'openclaw-gateway', agentType: 'openclaw', controlMode: 'managed',
    state: State.AWAITING_OPTION, liveAnswerable: true, promptInstanceId: 'first',
    options: Array.from({ length: 8 }, (_, index) => ({ index, label: `Choice ${index}` })),
  });
  manager.updateSessions([row]);
  manager.enterDetailView(row.id);
  expect(manager.getSlotConfig(7, SD_PLUS_LAYOUT)).toEqual({ type: 'empty' });
  manager.updateDetailState(State.AWAITING_OPTION, [{ index: 0, label: 'Unrelated' }]);
  expect(manager.getSlotConfig(6, SD_PLUS_LAYOUT)).toMatchObject({ type: 'next-page', label: '1/2' });
  manager.nextPage(SD_PLUS_LAYOUT);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).option?.label).toBe('Choice 4');
  manager.updateSessions([{ ...row, promptInstanceId: 'second' }]);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT).option?.label).toBe('Choice 0');
});

it('does not re-arm stale options when one identified gateway loses its prompt ID', () => {
  const manager = new SessionSlotManager();
  const row = makeSession({
    id: 'gw', agentType: 'openclaw', controlMode: 'managed', liveAnswerable: true,
    state: State.AWAITING_PERMISSION, question: 'Read files?', options: [{ label: 'Once', index: 0 }],
  });
  const other = { ...row, id: 'legacy' };
  manager.updateSessions([{ ...row, promptInstanceId: 'A' }, other]);
  manager.enterDetailView(row.id);
  manager.updateDetailState(State.AWAITING_PERMISSION, row.options ?? []);
  manager.updateSessions([row, other]);
  expect(manager.getSlotConfig(2, SD_PLUS_LAYOUT)).toMatchObject({ type: 'status', subtitle: 'check Gateway' });
  expect(manager.requiresGatewayInstance(other)).toBe(false);
  manager.disconnectSettings();
  expect(manager.requiresGatewayInstance(row)).toBe(false);
});
