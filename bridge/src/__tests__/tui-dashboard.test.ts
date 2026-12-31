import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import stripAnsi from 'strip-ansi';
import type { StateUpdateEvent } from '@agentdeck/shared';
import { renderDashboard, defaultView } from '../tui/renderer.js';
import { buildRoster } from '../tui/model.js';
import { applyStateUpdate, connectDashboard, type DashboardState } from '../tui/dashboard.js';

function makeState(overrides: Partial<DashboardState> = {}): DashboardState {
  return {
    state: 'idle',
    connectionStatus: 'connected',
    isStale: false,
    projectName: 'AgentDeck',
    modelName: 'opus-4',
    currentTool: null,
    sessions: [],
    usage: null,
    modelCatalog: [],
    moduleHealth: {},
    timeline: [],
    helpVisible: false,
    currentPort: 9120,
    agentType: 'claude-code',
    gatewayAvailable: false,
    gatewayHasError: false,
    voiceAssistantState: 'disabled',
    voiceAssistantText: null,
    voiceAssistantResponseText: null,
    ...overrides,
  };
}

describe('TUI dashboard models', () => {
  it.each([
    ['wide', 140],
    ['standard', 100],
    ['narrow', 70],
  ])('renders Codex Plus 5h and 7d limits in the %s layout', (_layout, cols) => {
    const output = stripAnsi(renderDashboard(
      makeState({
        usage: {
          type: 'usage_update',
          sessionDurationSec: 0,
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
          codexRateLimits: {
            primary: { usedPercent: 31, windowMinutes: 300 },
            secondary: { usedPercent: 67, windowMinutes: 10080 },
            planType: 'plus',
          },
        },
      }),
      cols,
      34,
      [],
      0,
      0,
      // Narrow shows one named panel at a time (DESIGN.md §5.13).
      { ...defaultView(), tab: cols < 80 ? 'usage' : 'sessions' },
    ));

    expect(output).toContain('Codex');
    expect(output).toMatch(/5h\s+\S+\s+31%/);
    expect(output).toMatch(/7d\s+\S+\s+67%/);
    expect(output).toContain('Plus');
  });

  it.each([
    ['wide', 140],
    ['standard', 100],
    ['narrow', 70],
  ])('renders a Codex Pro weekly-only primary window without a phantom 5h row in the %s layout', (_layout, cols) => {
    const output = stripAnsi(renderDashboard(
      makeState({
        usage: {
          type: 'usage_update',
          sessionDurationSec: 0,
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
          codexRateLimits: {
            primary: { usedPercent: 44, windowMinutes: 10080 },
            planType: 'pro',
          },
        },
      }),
      cols,
      34,
      [],
      0,
      0,
      { ...defaultView(), tab: cols < 80 ? 'usage' : 'sessions' },
    ));

    // Labelled by duration, never by slot: the Pro weekly window sits in
    // `primary` and must not become a phantom 5h row.
    expect(output).toMatch(/7d\s+\S+\s+44%/);
    expect(output).not.toMatch(/5h\s+\S+\s+44%/);
  });

  it('stores modelCatalog from state_update', () => {
    const state = makeState({
      modelCatalog: [{ name: 'old-model', role: 'configured', available: true }],
    });

    applyStateUpdate(state, {
      type: 'state_update',
      state: 'idle',
      permissionMode: 'default',
      modelCatalog: [
        { name: 'opus-4', role: 'default', available: true },
        { name: 'sonnet-4', role: 'fallback-1', available: true },
      ],
    } as StateUpdateEvent);

    expect(state.modelCatalog.map((m) => m.name)).toEqual(['opus-4', 'sonnet-4']);
  });

  it('renders OAuth catalog and Ollama models in wide layout', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        usage: {
          type: 'usage_update',
          sessionDurationSec: 90,
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
          oauthConnected: true,
          ollamaStatus: {
            available: true,
            models: [
              { name: 'qwen2.5:7b', size: 4_500_000_000, sizeVram: 4_500_000_000 },
              { name: 'llama3.2:3b', size: 2_000_000_000, sizeVram: 0 },
            ],
          },
        },
        modelCatalog: [
          { name: 'opus-4', role: 'default', available: true },
          { name: 'sonnet-4', role: 'fallback-1', available: true },
        ],
      }),
      140,
      28,
      [],
      0,
      0,
    ));

    expect(output).toContain('MODELS');
    expect(output).toContain('OAuth: opus-4, sonnet-4');
    expect(output).toContain('Ollama: qwen2.5:7b 4.5G');
    expect(output).toContain('Ollama: llama3.2:3b 2.0G');
  });

  it('renders disconnected OAuth state', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        usage: {
          type: 'usage_update',
          sessionDurationSec: 30,
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
          oauthConnected: false,
          ollamaStatus: { available: false, models: [] },
        },
      }),
      100,
      24,
      [],
      0,
      0,
    ));

    expect(output).toContain('OAuth: disconnected');
    expect(output).toContain('Ollama: stopped');
  });

  it('renders downstream module health compactly', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        moduleHealth: {
          serial: {
            connectionCount: 2,
            connections: [
              { connected: true, deviceInfo: { board: 'ips_35' } },
              { connected: true, deviceInfo: { board: 'ulanzi_tc001' } },
            ],
          },
          pixoo: {
            configuredDeviceCount: 1,
            devices: [{ online: true, backedOff: false }],
          },
          d200h: { connected: true, driver: 'ulanzi-plugin' },
          adb: { available: true, devices: ['CREMA'], reverseReadyCount: 1 },
        },
      }),
      180,
      32,
      [],
      0,
      0,
    ));

    expect(output).toContain('DEVICES');
    expect(output).toContain('Serial 2: ips_35, ulanzi_tc001');
    expect(output).toContain('Pixoo 1/1');
    expect(output).toContain('D200H ready plugin');
    expect(output).toContain('ADB 1 reverse');
  });

  it('renders Stream Deck, WiFi-only ESP32, and TUI dashboard downstream rows', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        moduleHealth: {
          streamDeck: {
            available: true,
            devices: [{ name: 'Stream Deck +', columns: 4, rows: 2 }],
          },
          // Dual-homed ulanzi_tc001 (serialActive:true) must be filtered out —
          // it already shows in the Serial row; only the WiFi-only boards get
          // their own "Wi-Fi ESP32" rows (mirrors TopologyRail dedup).
          esp32Wifi: {
            available: true,
            devices: [
              { board: 'ips_35', ip: '192.168.68.69', stale: false, serialActive: false },
              { board: 'ulanzi_tc001', ip: '192.168.68.57', stale: false, serialActive: true },
            ],
          },
          tuiDashboards: {
            available: true,
            devices: [{ id: 'host#1', name: 'sbstudio.local', kind: 'tui' }],
          },
        },
      }),
      200,
      36,
      [],
      0,
      0,
    ));

    expect(output).toContain('Stream Deck + 4×2');
    expect(output).toContain('Wi-Fi ESP32 ips_35');
    expect(output).toContain('192.168.68.69');
    // Dual-homed board is deduped out of the WiFi rows entirely (shown only in
    // the Serial row, which this fixture omits) — so it appears nowhere here.
    expect(output).not.toContain('ulanzi_tc001');
    expect(output).toContain('TUI Dashboard sbstudio.local');
  });

  it('shows current session summary and control hints', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        projectName: 'my-project',
        modelName: 'sonnet-4',
        state: 'processing',
        sessions: [{ id: 's1', port: 9121, projectName: 'other', alive: true, state: 'idle' }],
      }),
      100,
      24,
      [],
      0,
      0,
    ));

    expect(output).toContain('my-project');
    expect(output).toContain('sonnet-4');
    expect(output).toContain('◉ WORKING');
    expect(output).toContain('1 working');
    expect(output).toContain('1-9 switch');
    expect(output).toContain('q quit');
  });

  it('renders agent list secondary line as model dash compact state', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        projectName: 'my-project',
        modelName: 'sonnet-4',
        state: 'processing',
      }),
      120,
      28,
      [],
      0,
      0,
    ));

    expect(output).toContain('sonnet-4');
    expect(output).toContain('◉ WORKING');
  });

  it('renders sibling models in session bridge mode and omits uptime label', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        projectName: 'primary',
        modelName: 'opus-4',
        state: 'idle',
        sessions: [
          { id: 's1', port: 9121, projectName: 'other', alive: true, state: 'processing', modelName: 'codex-mini' },
        ],
        usage: {
          type: 'usage_update',
          sessionDurationSec: 90,
          inputTokens: 1200,
          outputTokens: 3400,
          toolCalls: 2,
        },
      }),
      120,
      28,
      [],
      0,
      0,
    ));

    expect(output).toContain('codex-mini');
    expect(output).toContain('WORKING');
    expect(output).not.toContain('Up:');
  });

  it('renders help overlay when helpVisible is on', () => {
    const output = stripAnsi(renderDashboard(
      makeState({
        helpVisible: true,
      }),
      100,
      30,
      [],
      0,
      0,
    ));

    expect(output).toContain('AgentDeck TUI Help');
    expect(output).toContain('? / h      toggle help');
    expect(output).toContain('f          follow');
    expect(output).toContain('Press ? or Esc to return');
  });

  it('shows numbered session badges', () => {
    const state = makeState({
      sessions: [
        { id: 's1', port: 9121, projectName: 'build', alive: true, state: 'processing' },
        { id: 's2', port: 9122, projectName: 'docs', alive: true, state: 'idle' },
        { id: 'observed:claude:abc', port: 0, projectName: 'watch', alive: true, state: 'idle', controlMode: 'observed' },
      ],
    });
    const hotkeys = Object.fromEntries(buildRoster(state).map(c => [c.projectName, c.hotkey]));
    expect(hotkeys).toMatchObject({ build: 1, docs: 2, watch: null });
    const output = stripAnsi(renderDashboard(state, 140, 28, [], 0, 0));
    expect(output).toMatch(/1 \S+ build/);
    expect(output).toMatch(/2 \S+ docs/);
  });
});

it('shows assistant receipts separately without polluting the session list or surviving disconnect', () => {
  const state = makeState({ assistants: [{id:'muse',phase:'waiting'}, {id:'pickle',phase:'unknown'}] });
  const render = () => stripAnsi(renderDashboard(state, 140, 34, [], 0, 0, defaultView()));
  expect(render()).toContain('Muse waiting');
  expect(render()).toContain('Pickle unknown');
  expect(buildRoster(state)).toEqual(buildRoster(makeState()));
  state.connectionStatus = 'disconnected';
  expect(render()).not.toContain('Muse waiting');
});

it('gives external work its own heading on an empty daemon and hides idle launchers', () => {
  const state = makeState({
    agentType: 'daemon', sessions: [], state: 'idle',
    assistants: [{id:'muse',phase:'waiting'}, {id:'pickle',phase:'ready'}],
    externalTasks: {version:1,items:[{id:'0011223344556677',provider:'copilot-cli',
      state:'input_requested', revision:1, canFocus:false}]},
  });
  const screen = stripAnsi(renderDashboard(state,118,33,[],0,0,defaultView()));
  expect(screen).toContain('Muse waiting');
  expect(screen).not.toContain('Pickle ready');
  expect(screen).not.toContain('SESSIONS ◂ 0');
  expect(screen.match(/CODING CLI/g)).toHaveLength(1);
  expect(screen).not.toContain('PERSONAL AGENTS · 1');
  expect(screen).toContain('Copilot CLI');
  expect(screen).not.toContain('6677');
  expect(screen).toContain('Input request');
  expect(buildRoster(state)).toHaveLength(0);
});

it('distinguishes native personal agents and linked tabs from coding tools without renumbering sessions', () => {
  const state = makeState({
    agentType: 'daemon', sessions: [
      { id: 'oc', port: 0, agentType: 'openclaw', projectName: 'OpenClaw', state: 'idle' },
      { id: 'h', port: 0, agentType: 'hermes', projectName: 'Hermes', state: 'processing' },
      { id: 'c', port: 9122, agentType: 'codex-cli', projectName: 'Project', state: 'idle' },
    ] as DashboardState['sessions'],
    externalTasks: {version:1,items:[
      {id:'123400000000e166',provider:'gemini',state:'working',revision:3,canFocus:false},
      {id:'1234000000000001',provider:'copilot-cli',state:'input_requested',revision:1,canFocus:false},
    ]},
  });
  const text = stripAnsi(renderDashboard(state,176,48,[],0,0,defaultView()));
  expect(text).toMatch(/Agent OpenClaw/);
  expect(text).toMatch(/Agent Hermes/);
  expect(text).not.toContain('Agent Project');
  expect(text).toContain('Agent Gemini');
  expect(text).toContain('Copilot CLI');
  expect(text).not.toMatch(/E166|0001/);
  expect(text).not.toContain('Agent Copilot');
  expect(buildRoster(state).map(row => row.id).sort()).toEqual(['c','h','oc']);
});

it('keeps both visible task rows still while priority order changes', () => {
  const g = {id:'000000000000e166',provider:'gemini',state:'working',revision:3,canFocus:false} as const;
  const d = {id:'0000000000005496',provider:'claude-duet',state:'watching',revision:2,canFocus:false} as const;
  for (const items of [[g,d], [{...d, state:'working' as const, revision:4},g]]) {
    const state = makeState({externalTasks:{version:1,items}});
    const text = stripAnsi(renderDashboard(state,118,33,[],0,0,defaultView()));
    expect(text).toMatch(/Claude Duet[\s\S]*Gemini/);
    expect(text).not.toMatch(/5496|E166/);
  }
});

it('distinguishes two tabs without adding a session, hotkey or stale display', () => {
  const task = {id:'0011223344556677',provider:'gemini',state:'watching',revision:1,canFocus:true} as const;
  const state = makeState({ externalTasks:{version:1,items:[task,{ ...task,id:'0123456789abcdef',state:'working' }]} });
  const render = () => stripAnsi(renderDashboard(state,140,34,[],0,0,defaultView()));
  expect(render()).toContain('2 linked');
  expect(render()).toContain('PERSONAL AGENTS');
  expect(render()).not.toContain('No sessions');
  expect(render()).toContain('Gemini · 6677');
  expect(render()).toContain('Gemini · CDEF');
  expect(render()).toContain('Tab linked');
  expect(render()).not.toContain('Pickle');
  expect(buildRoster(state)).toEqual(buildRoster(makeState()));
  state.isStale=true;
  expect(render()).not.toContain('Gemini');
});

it.skipIf(process.platform === 'win32')('follows the local daemon between the Swift owner socket and TCP', async () => {
  const dir = mkdtempSync('/tmp/adk-tui-');
  const socketPath = join(dir, 'owner.sock');
  const tcp = createServer();
  const owner = createServer();
  const servers = [owner, tcp].map(server => new WebSocketServer({ server }));
  try {
    await Promise.all([
      once(tcp.listen(0, '127.0.0.1'), 'listening'),
      once(owner.listen(socketPath), 'listening'),
    ]);
    const address = tcp.address();
    if (!address || typeof address === 'string') throw new Error('missing TCP address');
    const { port } = address;
    const routes = [socketPath, undefined];
    const lookup = (requested: number) => requested === port ? routes.shift() : undefined;
    for (const server of servers) {
      const accepted = once(server, 'connection', { signal: AbortSignal.timeout(5000) });
      const client = connectDashboard(port, lookup);
      try {
        const [[, request]] = await Promise.all([accepted, once(client, 'open')]);
        expect(request.headers.host).toBe(`127.0.0.1:${port}`);
        expect(request.url).toBe('/');
        expect(request.headers.authorization).toBeUndefined();
      } finally {
        client.terminate();
      }
    }
  } finally {
    for (const server of servers) server.close();
    tcp.close();
    owner.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
