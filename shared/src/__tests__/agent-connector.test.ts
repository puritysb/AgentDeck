import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { connectorAccessibility } from '../agent-connector-ax.js';
import { agentKeys, observeConnectors, runFromInspector, invokeAgent, saveConnectors } from '../agent-connector-mac.js';
import { agentBinding, deckAssistants, renderAgentKey, taskKeys, connectorKeys, connectorSettings, type AgentKey } from '../agent-connector.js';
import { PanelPress, panelRequest } from '../dot-panel.js';
import { buildSessionDeck } from '../d200h-layout.js';

it('keeps Gemini and Duet on the same keys throughout concurrent replies when both fit', () => {
  const make = (provider: string, suffix: string, state: string, revision: number) =>
    ({ provider, id: suffix.padStart(16, '0'), state, revision, canFocus: true });
  // The daemon sends urgent work first, newest revision first for ties.
  const g = (state: string, r: number) => make('gemini', 'e166', state, r);
  const d = (state: string, r: number) => make('claude-duet', '5496', state, r);
  for (const items of [
    [d('watching', 2), g('watching', 1)],
    [g('working', 3), d('watching', 2)],
    [d('working', 4), g('working', 3)],
    [d('working', 4), g('ended', 5)],
    [d('ended', 6), g('ended', 5)],
  ]) {
    const keys = taskKeys({ version: 1, items });
    const visible = connectorKeys(keys, 4, 2);
    expect(visible.map(k => k.id === 'task' && k.task.provider)).toEqual(['claude-duet', 'gemini']);
    expect(connectorKeys(keys, 3, 2)).toEqual([keys[0]]); // scarce space still prioritizes live work
    const grid = buildSessionDeck({ state: 'idle', daemonConnected: true, allSessions: [] },
      { mode: 'list', agentKeys: keys }, ['0_0', '1_0']);
    expect([...grid.values()].map(cell => cell.action?.kind === 'open-panel' && cell.action.agent))
      .toEqual(visible);
    expect(keys[0].task).toEqual(items[0]); // preserve wire order for smaller clients
  }
  const twoTabs = taskKeys({ version: 1, items: [g('working', 2), make('gemini','0001','ended',1)] });
  expect(connectorKeys(twoTabs, 2, 0)).toEqual([twoTabs[1], twoTabs[0]]);
  const hook = taskKeys({ version: 1, items: [
    { ...make('copilot-cli', 'cafe', 'input_requested', 7), canFocus: false },
  ] })[0]!;
  expect(connectorKeys([hook, ...twoTabs], 3, 0)).toEqual([hook, twoTabs[1], twoTabs[0]]);
  expect(connectorKeys([twoTabs[0]!, hook, twoTabs[1]!], 3, 0)).toEqual([twoTabs[1], hook, twoTabs[0]]);
});

const calls = vi.hoisted(() => ({ actions: [] as string[], data: [] as string[], stages: '', result: '', portraitTimeouts: 0 }));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  release: () => '25.0.0',
}));
vi.mock('node:child_process', () => ({
  execFile(file: string, args: string[], _options: object, done: (err: Error | null, out: string) => void) {
    calls.actions.push(file + args.join(' '));
    const ax = file.endsWith('/osascript');
    return {
      stderr: {
        on(_name: string, cb: (data: string) => void) {
          if (ax) cb(calls.stages);
        },
      },
      stdin: {
        on() {},
        end(text: string) {
          if (ax) calls.data.push(text);
          if (ax && calls.portraitTimeouts && args.at(-1)?.includes('function loadPortrait()')) {
            calls.portraitTimeouts--;
            return done(new Error('portrait timed out'), '');
          }
          done(null, ax ? calls.result : '');
        },
      },
    };
  },
}));

it.runIf(process.platform === 'darwin')('recovers a timed-out portrait without replaying the saved task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-portrait-'));
  vi.stubEnv('AGENTDECK_DATA_DIR', dir);
  vi.useFakeTimers();
  let timer: ReturnType<typeof observeConnectors> = undefined;
  const original = calls.result;
  const start = calls.actions.length;
  const first = calls.data.length;
  try {
    saveConnectors({ muse: { mode: 'task', task: 'never replay' }, pickle: { mode: 'off' } });
    calls.portraitTimeouts = 1;
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    calls.result = JSON.stringify({ png, rgba: Array(1024).fill(255), crop: 'hatch' });
    const updates: AgentKey[][] = [];
    timer = observeConnectors(value => updates.push(value));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).toMatchObject({ id: 'muse', badge: 'RUN' });
    expect(updates[0][0].art).toBeUndefined();
    expect(calls.data.slice(first)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(updates).toHaveLength(2);
    expect(updates[1][0]).toMatchObject({ ...updates[0][0], art: { png } });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(updates).toHaveLength(2);
    const reads = calls.data.slice(first);
    expect(reads).toHaveLength(2);
    for (const data of reads) expect(Object.keys(JSON.parse(data))).toEqual(['candidates']);
    const commands = calls.actions.slice(start);
    expect(commands).toHaveLength(4);
    for (const i of [0, 2]) {
      expect(commands[i]).toContain('codesign--verify');
      expect(commands[i + 1]).toContain('function loadPortrait()');
    }
  } finally {
    if (timer) clearInterval(timer);
    calls.portraitTimeouts = 0;
    calls.result = original;
    calls.actions.length = start;
    calls.data.length = first;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

const keys: AgentKey[] = [
  { id: 'muse', badge: 'RUN', revision: 'a' },
  { id: 'pickle', badge: 'DONE', revision: 'a' },
];
it('keeps Dot first on both online and offline Ulanzi layouts, leaving room to page', () => {
  for (const daemonConnected of [true, false]) {
    const deck = buildSessionDeck({ daemonConnected }, { mode: 'list', panelMode: 'launcher', agentKeys: keys }, [
      '0_0',
      '1_0',
      '2_0',
    ]);
    expect(deck.get('0_0')?.action).toEqual({ kind: 'open-panel' });
    for (const [i, key] of keys.entries()) {
      const cell = deck.get(i + 1 + '_0');
      expect(cell?.action).toEqual({ kind: 'open-panel', agent: key });
      expect(cell?.svg).toContain(key.id.toUpperCase());
    }
  }
  expect(connectorKeys(keys, 3, 5)).toEqual([keys[0]]);
  expect(connectorKeys(keys, 2, 5)).toEqual([]);
});
it('rejects invalid settings and ignores remapped keys during a press', () => {
  expect(() => connectorSettings({ muse: { mode: 'task', task: 'a\nb' }, pickle: { mode: 'off' } })).toThrow();
  expect(() =>
    connectorSettings({ muse: { mode: 'task', task: 'x'.repeat(501) }, pickle: { mode: 'off' } }),
  ).toThrow();
  const hold = new PanelPress();
  hold.begin('key', 'RUN', 0, 'muse/1');
  expect(hold.release('key', 30, 'pickle/1')).toBeUndefined();
  hold.begin('key', 'RUN', 0, 'muse/1');
  expect(hold.release('key', 30, 'muse/2')).toBeUndefined();
});
it.runIf(process.platform === 'darwin')(
  'pins app identity, avoids re-sends across hosts, and checks completed events',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-connectors-'));
    vi.stubEnv('AGENTDECK_DATA_DIR', dir);
    const settings = {
      muse: { mode: 'task', task: 'my-private-task' },
      pickle: { mode: 'task', task: 'another-task' },
    };
    try {
      expect(agentKeys()).toEqual([]);
      saveConnectors(settings);
      expect(await runFromInspector('ulanzi', 'muse', 'not saved')).toBe('Check saved task');
      expect(await runFromInspector('streamdeck', 'dot', 'injected')).toBe('Wait for RUN');
      expect(calls.actions).toEqual([]);
      saveConnectors({ ...settings, muse: { mode: 'task', task: 'old task' } });
      const stale = agentKeys()[0];
      saveConnectors(settings);
      const tap = (key: AgentKey, host: 'streamdeck' | 'ulanzi') => invokeAgent({ host, key, action: 'tap' });
      expect(await tap(stale, 'streamdeck')).toBe(false);
      expect(calls.actions).toEqual([]);
      calls.stages = 'confirmed\nverified\nwritten\nattempt\npressed\ncleared\n';
      calls.result = 'TIMEOUT';
      expect(await tap(agentKeys()[0], 'streamdeck')).toBe(false);
      expect(calls.actions[0]).toContain('-R =anchor apple generic and identifier "com.meta.endo"');
      expect(calls.actions[1]).toContain('/Applications/Muse.app');
      expect(agentKeys(Date.now() + 40000)[0].badge).toBe('UNKNOWN');
      calls.stages = 'cleared\nreply\n';
      calls.result = 'DONE';
      expect(await tap(agentKeys()[0], 'ulanzi')).toBe(true);
      const [initial, retry] = calls.data.map((s) => JSON.parse(s));
      expect(retry.recheck).toBe(true);
      expect(retry.success).toBe(initial.success);
      expect(agentKeys().map((k) => k.badge)).toEqual(['DONE', 'RUN']);
      expect(agentKeys(Date.now() + 3001)[0].badge).toBe('RUN');
      expect(await tap(agentKeys()[1], 'ulanzi')).toBe(false);
      expect(calls.actions.at(-3)).toContain('com.pickle.desktop');
      expect(calls.actions.join('')).not.toContain('my-private-task');
      expect(readFileSync(join(dir, 'agent-muse-history.json'), 'utf8')).not.toContain('my-private-task');
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// Exercise the shipped script with a fake native AX tree and clock.
function run(scenario: string) {
  const input = {
    ...panelRequest('create a guide', '1234'),
    bundle: scenario.startsWith('pickle') ? 'com.pickle.desktop' : 'com.meta.endo',
    name: 'Muse',
    task: 'create a guide',
    waitMs: 6000,
    previous: 'DONE previous',
    path: '/Applications/Muse.app',
    recheck: scenario === 'recheck',
    probe: scenario.startsWith('probe'),
  };
  let now = 0,
    presses = 0,
    writes = 0,
    confirmed = 0;
  const list = (...items: object[]) => ({ count: items.length, objectAtIndex: (n: number) => items[n] });
  const win: Record<string, unknown> = { AXRole: 'AXWindow' };
  const field = {
    AXRole: 'AXTextArea',
    AXEnabled: true,
    AXWindow: win,
    AXValue: scenario === 'draft' ? 'draft' : '',
    AXPlaceholderValue: scenario === 'login' ? 'Email' : '메시지 보내기',
  };
  const button = {
    AXRole: 'AXButton',
    AXTitle: scenario === 'probePickle' ? '카카오로 시작하기' : 'Send',
    AXEnabled: true,
    AXWindow: win,
  };
  const reply = {
    AXRole: 'AXStaticText',
    AXValue: scenario === 'first' || scenario === 'cancel' ? '' : input.recheck ? input.success : input.previous,
    AXParent: win,
  };
  win.AXChildren = list(field, button, reply, ...(scenario === 'two' ? [button] : []));
  if (scenario.startsWith('pickle')) {
    if (scenario === 'pickleOmitted') Object.assign(field, { AXEnabled: null });
    if (scenario === 'pickleDisabled') field.AXEnabled = false;
    const tab = {
      AXRole: 'AXButton',
      AXTitle: '기본 채팅',
      AXSelected: true,
      AXParent: { AXRole: 'AXScrollArea', AXParent: win },
    };
    Object.assign(reply, {
      AXValue: '',
      AXRole: 'AXTextArea',
      AXEnabled: true,
      AXDescription: '메시지',
      AXParent: { AXRole: 'AXTable', AXParent: win },
    });
    win.AXChildren = list(field, button, reply, tab);
  }
  if (scenario.startsWith('muse')) {
    const web = {
      AXRole: 'AXWebArea',
      AXURL: { absoluteString: scenario === 'museSide' ? 'https://muse.ai/side' : 'https://muse.ai/' },
      AXParent: win,
      AXChildren: list({ AXRole: 'AXGroup', AXDescription: '채팅 대화' }, field, button, reply),
    };
    if (scenario === 'museProxy') {
      web.AXParent = { AXRole: 'AXRemoteFrame' };
      reply.AXParent = web;
    }
    win.AXIdentifier = 'hatch-full';
    Object.assign(field, { AXParent: web, AXWindow: null });
    Object.assign(button, { AXParent: web, AXWindow: null });
    reply.AXValue = '';
    win.AXChildren = list(web);
  }
  const target = { AXFocusedWindow: win, AXFrontmost: true, AXFocusedUIElement: field };
  const api = Object.assign((s: string) => s, {
    NSRunningApplication: {
      runningApplicationsWithBundleIdentifier: () =>
        list({ bundleURL: { path: scenario === 'other' ? 'wrong' : input.path } }),
    },
    NSLocale: { preferredLanguages: { firstObject: 'ko' } },
    AXIsProcessTrusted: () => true,
    AXUIElementCreateApplication: () => target,
    CFEqual: (a: unknown, b: unknown) => a === b,
    AXUIElementSetMessagingTimeout() {},
    AXUIElementIsAttributeSettable(node: object, key: string, flag: boolean[]) {
      flag[0] = node === field && key === 'AXValue';
      return 0;
    },
    AXUIElementCopyAttributeValue(node: Record<string, unknown>, key: string, ref: unknown[]) {
      ref[0] = node[key];
      return key in node ? 0 : 1;
    },
    AXUIElementSetAttributeValue(node: Record<string, unknown>, key: string, value: string) {
      writes++;
      node[key] = value;
      return 0;
    },
    AXUIElementPerformAction() {
      presses++;
      if (scenario !== 'uncleared') field.AXValue = '';
      reply.AXValue =
        scenario === 'old' ? 'DONE other' : scenario === 'blocked' ? input.failure : 'result\n' + input.success;
      if (scenario === 'sidebar') reply.AXParent = { AXRole: 'AXOutline', AXParent: win };
      return 0;
    },
  });
  const result = runInNewContext(
    connectorAccessibility.replace(/function report\(name\) \{[^}]+\}/, 'function report() {}'),
    {
      input,
      $: api,
      app: {
        displayDialog() {
          confirmed++;
          return { buttonReturned: scenario === 'cancel' ? '취소' : '내 비서에 보내기' };
        },
      },
      Ref: () => [],
      ObjC: { import() {}, castRefToObject: (x: unknown) => x, unwrap: (x: unknown) => x },
      Date: { now: () => now },
      delay: (t: number) => {
        now += t * 1000;
      },
    },
    { timeout: 1000 },
  );
  return { result, presses, writes, confirmed };
}
it.each([
  ['pickleOmitted', 'DONE', 1, 1, 0],
  ['pickleDisabled', 'FIELD', 0, 0, 0],
  ['pickleNative', 'DONE', 1, 1, 0],
  ['museProxy', 'DONE', 1, 1, 0],
  ['musePrimary', 'DONE', 1, 1, 0],
  ['museSide', 'DONE', 1, 1, 1],
  ['probe', 'FIELD_FOUND', 0, 0, 0],
  ['probePickle', 'LOGIN', 0, 0, 0],
  ['first', 'DONE', 1, 1, 1],
  ['linked', 'DONE', 1, 1, 0],
  ['blocked', 'BLOCKED', 1, 1, 0],
  ['recheck', 'DONE', 0, 0, 0],
  ['cancel', 'PANEL', 0, 0, 1],
  ['login', 'FIELD', 0, 0, 0],
  ['other', 'APP', 0, 0, 0],
  ['draft', 'DRAFT', 0, 0, 0],
  ['two', 'BUTTON', 0, 1, 0],
  ['old', 'TIMEOUT', 1, 1, 0],
  ['sidebar', 'TIMEOUT', 1, 1, 0],
  ['uncleared', 'UNKNOWN', 1, 1, 0],
] as const)('handles %s without a second send', (scenario, result, presses, writes, confirmed) => {
  expect(run(scenario)).toEqual({ result, presses, writes, confirmed });
});

it.runIf(process.platform === 'darwin')('keeps pending Muse work across saves, app changes and checks from the other host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-pending-'));
  vi.stubEnv('AGENTDECK_DATA_DIR', dir);
  const settings = { muse: { mode: 'task', task: 'original' }, pickle: { mode: 'off' } };
  try {
    saveConnectors(settings);
    calls.data.length = 0;
    calls.stages = 'confirmed\nverified\nwritten\nattempt\npressed\ncleared\n';
    calls.result = 'TIMEOUT';
    const first = agentKeys()[0];
    expect(await invokeAgent({ host: 'streamdeck', key: first, action: 'tap' })).toBe(false);
    const pending = agentKeys()[0];
    expect(pending.badge).toBe('UNKNOWN');
    expect(agentBinding(first)).not.toBe(agentBinding(pending));
    saveConnectors(settings);
    expect(agentKeys()[0]).toEqual(pending);
    saveConnectors({ ...settings, pickle: { mode: 'open' } });
    expect(agentKeys()[0]).toEqual(pending);
    saveConnectors({ ...settings, muse: { mode: 'task', task: 'replacement' } });
    const edited = agentKeys()[0];
    expect(edited.revision).not.toBe(pending.revision);
    expect(edited.requestId).toBe(pending.requestId);
    expect(edited.badge).toBe('UNKNOWN');
    expect(await invokeAgent({ host: 'ulanzi', key: pending, action: 'tap' })).toBe(false);
    calls.result = 'DONE';
    calls.stages = 'cleared\nreply\n';
    expect(await invokeAgent({ host: 'ulanzi', key: edited, action: 'check' })).toBe(true);
    expect(calls.data).toHaveLength(2);
    const [sent, check] = calls.data.map(raw => JSON.parse(raw));
    expect(check).toMatchObject({ success: sent.success, recheck: true });
    expect(check).not.toHaveProperty('prompt');
    expect(calls.data[1]).not.toMatch(/original|replacement/);
    expect(agentKeys()[0].badge).toBe('DONE');
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'darwin')('never reports a previous Pickle success if the inspector could not acquire the lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-busy-'));
  vi.stubEnv('AGENTDECK_DATA_DIR', dir);
  vi.useFakeTimers();
  try {
    saveConnectors({ muse: { mode: 'off' }, pickle: { mode: 'task', task: 'saved' } });
    calls.data.length = 0;
    calls.stages = 'recognized\nverified\nwritten\nattempt\npressed\ncleared\nreply\n';
    calls.result = 'DONE';
    expect(await runFromInspector('streamdeck', 'pickle', 'saved')).toBe('Pickle · DONE · reply received');
    vi.advanceTimersByTime(5000);
    writeFileSync(join(dir, 'dot-panel.lock'), 'other');
    expect(await runFromInspector('ulanzi', 'pickle', 'saved')).toBe('Pickle · Not started · another action is in progress');
    expect(calls.data).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'darwin')('clears an unresolved desktop request only after confirmation, without sending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-dismiss-'));
  vi.stubEnv('AGENTDECK_DATA_DIR', dir);
  try {
    saveConnectors({ muse: { mode: 'off' }, pickle: { mode: 'task', task: 'saved' } });
    calls.data.length = 0;
    calls.stages = 'recognized\nverified\nwritten\nattempt\npressed\n';
    calls.result = 'UNKNOWN';
    await invokeAgent({ host: 'streamdeck', key: agentKeys()[0], action: 'tap' });
    const key = agentKeys()[0];
    calls.stages = '';
    calls.result = '0';
    expect(await invokeAgent({ host: 'ulanzi', key, action: 'dismiss' })).toBe(false);
    expect(agentKeys()[0]).toEqual(key);
    calls.result = '1';
    expect(await invokeAgent({ host: 'ulanzi', key, action: 'dismiss' })).toBe(true);
    expect(agentKeys()[0].badge).toBe('RUN');
    expect(calls.data.filter(line => line.includes('Request ID:'))).toHaveLength(1);
    expect(await invokeAgent({ host: 'streamdeck', key, action: 'check' })).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps the large portrait, action and request binding local to the launcher', () => {
  const art = {png:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', portrait:Buffer.alloc(1024).toString('base64'), tile:Buffer.alloc(64).toString('base64')};
  const key = { ...keys[0], badge:'TIMEOUT' as const, requestId:'private', art };
  expect(deckAssistants([key])).toEqual([{id:'muse',phase:'unknown',portrait:art.portrait,tile:art.tile}]);
  const portrait2x = Buffer.alloc(4096, 128).toString('base64');
  expect(deckAssistants([{...key, art:{...art,portrait2x}}])).toEqual([
    {id:'muse',phase:'unknown',portrait:art.portrait,portrait2x,tile:art.tile},
  ]);
  expect(renderAgentKey(key)).toContain('data:image/png;base64,' + art.png);
  expect(renderAgentKey({...key,art:{...art,png:'https://example.org'}})).not.toContain('href=');
});

it('shows a task code only to separate the same provider, independent of slot capacity and state', () => {
  const g = {id:'000000000000a40a',provider:'gemini',revision:2,state:'working',canFocus:true};
  const d = {...g, id:'000000000000c9ca',provider:'claude-duet'};
  const cli = {...g,id:'0000000000006677',provider:'copilot-cli',canFocus:false};
  const keys = (...items: unknown[]) => taskKeys({version:1, items});
  const single = keys(d, g, cli);
  expect(single).toHaveLength(3);
  const faces = single.map(renderAgentKey).join('');
  expect(faces).not.toMatch(/ · (A40A|C9CA|6677)/);
  expect(faces).toContain('OPEN TAB');
  expect(faces).toContain('READ ONLY');
  const other = {...g, id:'0000000000001111', state:'ended'};
  const both = keys(g,other,d);
  expect(renderAgentKey(connectorKeys(both,1,0)[0]!)).toContain('OPEN TAB · A40A');
  expect(renderAgentKey(both[1]!)).toContain('OPEN TAB · 1111');
  expect(renderAgentKey(both[2]!)).not.toContain(' · C9CA');
  expect(agentBinding(both[0])).toBe(agentBinding(single[1]));
  const collision = keys({...g, id:'111100000000a40a'},g);
  expect(renderAgentKey(collision[1]!)).toContain('OPEN TAB · A40A-1');
  expect(renderAgentKey(collision[0]!)).toContain('OPEN TAB · A40A-2');
  expect(renderAgentKey(keys(g)[0]!)).not.toContain(' · A40A');
});
