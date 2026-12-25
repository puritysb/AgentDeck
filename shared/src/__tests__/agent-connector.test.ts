import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { connectorAccessibility } from '../agent-connector-ax.js';
import { agentKeys, runFromInspector, invokeAgent, saveConnectors } from '../agent-connector-mac.js';
import { connectorKeys, connectorSettings, type AgentKey } from '../agent-connector.js';
import { PanelPress, panelRequest } from '../dot-panel.js';
import { buildSessionDeck } from '../d200h-layout.js';

const calls = vi.hoisted(() => ({ actions: [] as string[], data: [] as string[], stages: '', result: '' }));
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  release: () => '25.0.0',
}));
vi.mock('node:child_process', () => ({
  execFile(file: string, args: string[], _options: object, done: (err: null, out: string) => void) {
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
          done(null, ax ? calls.result : '');
        },
      },
    };
  },
}));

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
