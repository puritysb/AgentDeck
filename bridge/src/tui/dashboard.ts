/**
 * TUI Dashboard — main entry point.
 * WS client connects to running Bridge/Daemon, renders real-time state.
 */

import { readExternalTasks } from '@agentdeck/shared';
import { assistantRows } from '../assistant-registry.js';
import WebSocket from 'ws';
import { connect as connectLocal } from 'node:net';
import { localHandshakeTimeout, swiftOwnerSocketPath } from '@agentdeck/shared/mac-owner-socket';
import { hostname } from 'os';
import type {
  BridgeEvent, StateUpdateEvent, UsageEvent,
  SessionsListEvent, SessionInfo, TimelineEventMsg, TimelineHistoryMsg,
  ModelCatalogEntry,
} from '@agentdeck/shared';
import type { TimelineEntry } from '@agentdeck/shared';
import { listActive, findDaemonPort, findDaemonPortAsync, DAEMON_DEFAULT_PORT } from '../session-registry.js';
import { ReefWeather } from './atmosphere.js';
import { Screen } from './screen.js';
import {
  renderDashboard, renderDashboardRows, aquariumSize, defaultView, followTarget, type ViewState, type ViewTab,
} from './renderer.js';
import { FrameDiff } from './frame-diff.js';
import { buildRoster, buildTimelineRows, crayfishSession } from './model.js';
import {
  initTerrarium, updateTerrarium, setOctopi, setJellyfish, setOpenCode, setCrayfish,
  setResidents, setVoiceAssistantState, renderTerrariumFrame,
} from './terrarium.js';

// ===== Types =====

export type LayoutMode = 'wide' | 'standard' | 'narrow';

export interface DashboardState {
  hasReefWeather?: boolean;
  assistants?: import("@agentdeck/shared").DeckAssistant[];
  externalTasks?: import("@agentdeck/shared").ExternalTaskSnapshot;
  dot?: import("@agentdeck/shared").DotDeckSnapshot | null;
  state: string;
  connectionStatus: 'connected' | 'reconnecting' | 'disconnected';
  /** A connection succeeded at least once (names the Reconnecting phase). */
  hasConnected?: boolean;
  isStale: boolean;
  projectName: string | null;
  modelName: string | null;
  currentTool: string | null;
  sessions: SessionInfo[];
  usage: UsageEvent | null;
  modelCatalog: ModelCatalogEntry[];
  moduleHealth: Record<string, unknown>;
  timeline: TimelineEntry[];
  helpVisible: boolean;
  currentPort: number | null;
  agentType: string | null;
  gatewayAvailable: boolean;
  gatewayHasError: boolean;
  voiceAssistantState: string;
  voiceAssistantText: string | null;
  voiceAssistantResponseText: string | null;
}

export interface DashboardOptions {
  port?: string;
  session?: string;
}

export function applyStateUpdate(state: DashboardState, e: StateUpdateEvent): void {
  state.state = e.state;
  state.projectName = e.projectName || state.projectName;
  state.modelName = e.modelName || state.modelName;
  state.currentTool = e.currentTool || null;
  state.agentType = e.agentType || state.agentType;
  if (e.modelCatalog !== undefined) {
    state.modelCatalog = e.modelCatalog;
  }
  if (e.moduleHealth !== undefined) {
    state.moduleHealth = e.moduleHealth;
  }
  state.gatewayAvailable = e.gatewayAvailable || false;
  state.gatewayHasError = e.gatewayHasError || false;
  if (e.voiceAssistantState !== undefined) {
    state.voiceAssistantState = e.voiceAssistantState;
  }
  state.voiceAssistantText = e.voiceAssistantText || null;
  state.voiceAssistantResponseText = e.voiceAssistantResponseText || null;
}

// ===== Dashboard =====

/**
 * Animation rate. 20 fps locally; 10 over SSH, where every frame crosses the
 * network. `AGENTDECK_TUI_FPS` (1–60) overrides both.
 */
export function tuiFps(env: NodeJS.ProcessEnv = process.env): number {
  const forced = Number(env.AGENTDECK_TUI_FPS);
  if (Number.isFinite(forced) && forced >= 1) return Math.min(60, Math.round(forced));
  return env.SSH_CONNECTION || env.SSH_TTY ? 10 : 20;
}

// Resolve on each reconnect. The listener can change between the CLI and
// the sandboxed Swift app, which verifies the owner on its private socket.
export function connectDashboard(port: number, findOwner = swiftOwnerSocketPath): WebSocket {
  const socketPath = findOwner(port);
  return new WebSocket(`ws://127.0.0.1:${port}`, {
    handshakeTimeout: localHandshakeTimeout(5000, socketPath),
    ...(socketPath ? { createConnection: () => connectLocal(socketPath) } : {}),
  });
}

export async function startDashboard(opts: DashboardOptions): Promise<void> {
  // Check TTY
  if (!process.stdout.isTTY) {
    // Non-TTY: output JSON snapshot and exit
    const sessions = listActive();
    process.stdout.write(JSON.stringify({ sessions }, null, 2) + '\n');
    return;
  }

  // Discover target port
  let targetPort: number;
  if (opts.port) {
    targetPort = parseInt(opts.port, 10);
  } else {
    const daemonPort = findDaemonPort();
    if (daemonPort) {
      targetPort = daemonPort;
    } else {
      // File-based discovery (daemon.json / sessions.json) misses an App Store
      // Swift daemon: it writes daemon.json into a sandbox container the CLI
      // cannot read. `findDaemonPortAsync` probes the daemon port window's
      // /health to recover it — the same blind-spot workaround the session
      // bridge relies on. If even that comes back empty, don't bail: the Swift
      // daemon's @MainActor /health can lag past the probe's 2s timeout, so a
      // present daemon on the canonical port would be misread as absent. Fall
      // back to the canonical port and let the WS reconnect loop attach — the
      // WebSocket handshake succeeds even when the HTTP probe times out (and
      // when no daemon is running, the dashboard simply shows "reconnecting"
      // and connects automatically once one comes up).
      const discovered = await findDaemonPortAsync();
      targetPort = discovered?.port ?? DAEMON_DEFAULT_PORT;
    }
  }

  // State
  const state: DashboardState = {
    state: 'disconnected',
    connectionStatus: 'disconnected',
    isStale: false,
    projectName: null,
    modelName: null,
    currentTool: null,
    sessions: [],
    usage: null,
    modelCatalog: [],
    moduleHealth: {},
    timeline: [],
    helpVisible: false,
    currentPort: targetPort,
    agentType: null,
    gatewayAvailable: false,
    gatewayHasError: false,
    voiceAssistantState: 'disabled',
    voiceAssistantText: null,
    voiceAssistantResponseText: null,
  };

  const terrCtx = initTerrarium();
  const weather = new ReefWeather();
  let frame = 0;
  let scrollOffset = 0;
  const view: ViewState = defaultView();
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let terrariumTimer: ReturnType<typeof setInterval> | null = null;

  // Screen
  const screen = new Screen({
    onResize: () => { diff.invalidate(); screen.write('\x1b[2J'); render(); },
    onKey: handleKey,
  });
  const diff = new FrameDiff();

  function render(): void {
    // Never advance the diff baseline while a slow terminal drains its previous frame.
    if (process.stdout.writableNeedDrain) return;
    const { cols, rows } = screen;

    // Update terrarium creatures from state
    // Daemon-like: sessions list already contains all agents. Just pass through.
    // Session bridge: sessions has siblings only — prepend self.
    const octSessions: Array<{ id?: string; state: string; name?: string; agentType?: string }> = state.sessions
      .map(s => ({ id: s.id, state: s.state || 'idle', name: s.projectName, agentType: s.agentType as string | undefined }));

    // Narrow on purpose. The shorter form this replaces — "any session shares
    // my agentType" — matches the focused session's OWN row whenever the list
    // contains it, and in daemon mode it always does. In session-bridge mode
    // the list holds siblings only, so a second session of the same agent made
    // this true and the focused session was never prepended: its octopus
    // vanished for no reason but having a namesake. `selfInList` below is what
    // actually prevents a duplicate; this flag is only about aggregate rows.
    const isDaemonLikeRender = state.agentType === 'daemon' ||
      (state.agentType === 'openclaw' && state.sessions.some(s => s.agentType === 'openclaw'));
    if (!isDaemonLikeRender && state.state && state.state !== 'disconnected') {
      // Session bridge mode: add self if not already present
      const selfInList = octSessions.some(s => s.name === state.projectName && s.agentType === (state.agentType ?? undefined));
      if (!selfInList) {
        octSessions.unshift({ id: 'primary', state: state.state, name: state.projectName ?? undefined, agentType: state.agentType ?? undefined });
      }
    }
    setOctopi(terrCtx, octSessions);
    setJellyfish(terrCtx, octSessions);
    setOpenCode(terrCtx, octSessions);
    setResidents(terrCtx, octSessions);

    // Match the roster and the native dashboards. The host publishes this
    // session after authentication, and removes it on loss of authorization.
    const oc = crayfishSession(state);
    setCrayfish(terrCtx, !!oc, oc?.state === 'processing', oc?.projectName, state.gatewayHasError);

    // Render terrarium at the size the layout reserves for it.
    const aq = aquariumSize(cols, rows, view.reef);
    let terrLines: string[] = [];
    if (aq) {
      setVoiceAssistantState(terrCtx, state.voiceAssistantState);
      const sky = weather.current(state.connectionStatus === 'connected' ? targetPort : undefined);
      state.hasReefWeather = !!sky.condition;
      terrLines = renderTerrariumFrame(terrCtx, aq.width, aq.height, frame, sky);
    }

    if (state.helpVisible || cols < 40 || rows < 10) {
      // Full-screen overlays are positioned writes; repaint them whole.
      diff.invalidate();
      screen.write(renderDashboard(state, cols, rows, terrLines, frame, scrollOffset, view));
      return;
    }
    const out = diff.render(renderDashboardRows(state, cols, rows, terrLines, frame, scrollOffset, view), cols);
    if (out) screen.write(out);
  }

  const TABS: ViewTab[] = ['sessions', 'usage', 'activity', 'devices'];

  function moveSelection(delta: number): void {
    const cards = buildRoster(state);
    if (cards.length === 0) return;
    const i = Math.max(0, cards.findIndex(c => c.id === view.selectedId));
    view.selectedId = cards[Math.max(0, Math.min(cards.length - 1, i + delta))]!.id;
    if (view.follow) scrollOffset = 0;
  }

  function scrollActivity(delta: number): void {
    const cards = buildRoster(state);
    const card = cards.find(c => c.id === view.selectedId);
    const total = buildTimelineRows(state.timeline, view.follow && card ? followTarget(card) : undefined).length;
    scrollOffset = Math.max(0, Math.min(Math.max(0, total - 3), scrollOffset + delta));
  }

  function handleKey(key: string): void {
    if (key === 'q') { shutdown(); return; }
    if (key === 'h' || key === '?') { state.helpVisible = !state.helpVisible; render(); return; }
    if (state.helpVisible) {
      if (key === '\x1b') { state.helpVisible = false; render(); }
      return;
    }
    const narrow = process.stdout.columns < 80;
    switch (key) {
      case '\x1b':
        view.detail = false;
        break;
      case 'up': case 'k':
        if (view.focus === 'activity' || (narrow && view.tab === 'activity')) scrollActivity(1);
        else moveSelection(-1);
        break;
      case 'down': case 'j':
        if (view.focus === 'activity' || (narrow && view.tab === 'activity')) scrollActivity(-1);
        else moveSelection(1);
        break;
      case '\t':
        if (narrow) view.tab = TABS[(TABS.indexOf(view.tab) + 1) % TABS.length]!;
        else view.focus = view.focus === 'roster' ? 'activity' : 'roster';
        break;
      case 's': view.tab = 'sessions'; view.focus = 'roster'; break;
      case 'u': view.tab = 'usage'; break;
      case 'a': view.tab = 'activity'; view.focus = 'activity'; break;
      case 'd': view.tab = 'devices'; break;
      case 'enter':
        view.detail = !view.detail;
        if (narrow) view.tab = 'sessions';
        break;
      case 'n': {
        // Next session that needs the operator, wrapping, with its detail open.
        const cards = buildRoster(state);
        const waiting = cards.filter(c => c.tone === 'awaiting');
        if (waiting.length) {
          const at = waiting.findIndex(c => c.id === view.selectedId);
          view.selectedId = waiting[(at + 1) % waiting.length]!.id;
          view.detail = true; view.focus = 'roster'; view.tab = 'sessions';
          if (view.follow) scrollOffset = 0;
        }
        break;
      }
      case 'z':
        view.reef = !view.reef;
        break;
      case 'f':
        view.follow = !view.follow;
        scrollOffset = 0;
        break;
      default:
        // 1-9: switch to a numbered managed session — the same numbering the
        // roster draws (observed sessions, primary and virtual rows have none).
        if (key >= '1' && key <= '9') {
          const card = buildRoster(state).find(c => c.hotkey === Number(key));
          if (card && card.port !== undefined && card.port !== targetPort) {
            targetPort = card.port;
            state.currentPort = targetPort;
            reconnect();
          }
        }
        return render();
    }
    render();
  }

  function shutdown(): void {
    if (terrariumTimer) clearInterval(terrariumTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    clearActivityTimer();
    closeSocket();
    screen.cleanup();
    process.exit(0);
  }

  function closeSocket(): void {
    weather.reset();
    if (!ws) return;
    const socket = ws;
    ws = null;

    // `ws` throws/aborts on CONNECTING close(). Swallow shutdown noise and
    // ignore any late events from stale sockets.
    socket.on('error', () => {});
    socket.on('close', () => {});

    try {
      socket.close();
    } catch {
      // Ignore reconnect/shutdown race errors.
    }
  }

  // Activity timeout: if no WS message arrives within this window, the
  // connection is considered stale (daemon crashed / port in TIME_WAIT).
  const ACTIVITY_TIMEOUT_MS = 20_000;
  const PING_INTERVAL_MS = 10_000;
  let activityTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  function resetActivityTimer(socket: WebSocket): void {
    if (activityTimer) clearTimeout(activityTimer);
    activityTimer = setTimeout(() => {
      if (socket !== ws) return;
      // No message from daemon for 20s — treat as dead connection.
      weather.reset();
      state.connectionStatus = 'disconnected';
      state.assistants = [];
      state.externalTasks = undefined;
      state.dot = null;
      state.isStale = true;
      receivingBridgeTimeline = false;
      render();
      closeSocket();
      scheduleReconnect();
    }, ACTIVITY_TIMEOUT_MS);
  }

  function clearActivityTimer(): void {
    if (activityTimer) { clearTimeout(activityTimer); activityTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  }

  function connect(): void {
    closeSocket();
    clearActivityTimer();

    state.connectionStatus = 'reconnecting';

    let socket: WebSocket;
    try {
      socket = connectDashboard(targetPort);
    } catch {
      scheduleReconnect();
      return;
    }
    ws = socket;

    socket.on('open', () => {
      if (socket !== ws) return;
      state.connectionStatus = 'connected';
      state.hasConnected = true;
      state.isStale = false;
      state.currentPort = targetPort;
      // Identify as a TUI dashboard so the daemon can surface a topology row
      // on the other dashboards (macOS/iOS/Android). Volunteer-roster model —
      // presence is tied to this WS, re-announced on every reconnect.
      try {
        socket.send(JSON.stringify({
          type: 'client_register',
          clientType: 'tui',
          devices: [{ id: `${hostname()}#${process.pid}`, name: hostname(), kind: 'tui' }],
        }));
      } catch { /* daemon may be mid-handshake; re-sent on next reconnect */ }
      resetActivityTimer(socket);
      // Periodic ping so the daemon sends pong — keeps the activity timer fed.
      pingTimer = setInterval(() => {
        try { if (socket === ws && socket.readyState === WebSocket.OPEN) socket.ping(); } catch { /* ignore */ }
      }, PING_INTERVAL_MS);
      render();
    });

    socket.on('message', (data) => {
      if (socket !== ws) return;
      resetActivityTimer(socket);
      try {
        const event = JSON.parse(data.toString()) as BridgeEvent;
        handleEvent(event);
      } catch {
        // Ignore malformed messages
      }
    });

    socket.on('pong', () => {
      if (socket !== ws) return;
      resetActivityTimer(socket);
    });

    socket.on('close', () => {
      if (socket !== ws) return;
      clearActivityTimer();
      weather.reset();
      state.connectionStatus = 'disconnected';
      state.assistants = [];
      state.externalTasks = undefined;
      state.dot = null;
      state.isStale = true;
      receivingBridgeTimeline = false;
      render();
      scheduleReconnect();
    });

    socket.on('error', () => {
      if (socket !== ws) return;
      // close event will fire after this
    });
  }

  function scheduleReconnect(): void {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      connect();
    }, 3000);
  }

  function reconnect(): void {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    connect();
  }

  let receivingBridgeTimeline = false;
  let prevState = '';
  let prevTool = '';

  /** Generate local timeline entry from state transitions (like Android StateTimelineGenerator) */
  function generateLocalTimeline(e: StateUpdateEvent): void {
    if (receivingBridgeTimeline) return;
    const now = Date.now();

    if (e.state !== prevState) {
      // First state_update after connect — log initial state
      if (prevState === '') {
        const stateLabel = e.state.toUpperCase().replace(/_/g, ' ');
        const project = e.projectName || '';
        const model = e.modelName ? ` \u00B7 ${e.modelName}` : '';
        pushTimeline({ ts: now, type: 'chat_start', raw: `Connected: ${project}${model} [${stateLabel}]` });
      }
      // State transitions
      else if (e.state === 'processing') {
        pushTimeline({ ts: now, type: 'chat_start', raw: e.currentTool ? `Tool: ${e.currentTool}` : 'Processing started' });
      } else if (e.state === 'idle' && (prevState === 'processing' || prevState.startsWith('awaiting'))) {
        pushTimeline({ ts: now, type: 'chat_end', raw: `Completed \u00B7 ${e.modelName || ''}` });
      } else if (e.state.startsWith('awaiting')) {
        const label = e.state === 'awaiting_permission' ? 'Permission required' :
                      e.state === 'awaiting_diff' ? 'Diff review' : 'Selection required';
        pushTimeline({ ts: now, type: 'user_action', raw: label });
      }

      prevState = e.state;
    }

    // Tool activity — track tool changes during processing
    const tool = e.currentTool || '';
    if (e.state === 'processing' && tool && tool !== prevTool) {
      pushTimeline({ ts: now, type: 'tool_request', raw: tool });
    }
    prevTool = tool;
  }

  function pushTimeline(entry: TimelineEntry): void {
    state.timeline.push(entry);
    if (state.timeline.length > 200) state.timeline = state.timeline.slice(-200);
    if (scrollOffset > 0) scrollOffset++;
  }

  function handleEvent(event: BridgeEvent): void {
    switch (event.type) {
      case 'state_update': {
        const e = event as StateUpdateEvent;
        generateLocalTimeline(e);
        applyStateUpdate(state, e);
        break;
      }
      case 'usage_update': {
        state.usage = event as UsageEvent;
        break;
      }
      case 'sessions_list': {
        const e = event as SessionsListEvent;
        state.sessions = e.sessions;
        state.dot = e.dot ?? null;
        state.assistants = assistantRows(e.assistants);
        state.externalTasks = { version:1, items: readExternalTasks(e.externalTasks) };
        break;
      }
      case 'timeline_event': {
        receivingBridgeTimeline = true; // Bridge sends richer events, suppress local generation
        const e = event as TimelineEventMsg;
        if (e.upsert) {
          // Update existing entry with same ts+type
          const idx = state.timeline.findIndex(
            t => t.ts === e.entry.ts && t.type === e.entry.type
          );
          if (idx >= 0) {
            state.timeline[idx] = e.entry;
          } else {
            state.timeline.push(e.entry);
          }
        } else {
          state.timeline.push(e.entry);
        }
        // Keep last 200 entries
        if (state.timeline.length > 200) {
          state.timeline = state.timeline.slice(-200);
        }
        // Live view follows new rows; a scrolled-back view stays where the
        // reader left it (the new row lands below the window).
        if (scrollOffset > 0 && !e.upsert) scrollOffset++;
        break;
      }
      case 'timeline_history': {
        receivingBridgeTimeline = true;
        const e = event as TimelineHistoryMsg;
        // Merge, dedup by ts
        const existing = new Set(state.timeline.map(t => `${t.ts}:${t.type}`));
        for (const entry of e.entries) {
          const key = `${entry.ts}:${entry.type}`;
          if (!existing.has(key)) {
            state.timeline.push(entry);
            existing.add(key);
          }
        }
        state.timeline.sort((a, b) => a.ts - b.ts);
        if (state.timeline.length > 200) {
          state.timeline = state.timeline.slice(-200);
        }
        break;
      }
    }
  }

  // ===== Start =====

  screen.enter();

  // One loop: advance the reef by real elapsed time and draw. Only changed
  // cells reach the terminal (FrameDiff), so panels that did not change cost
  // nothing. `frame` stays a 10 Hz tick for the panels' spinner and pulse.
  const fps = tuiFps();
  const started = Date.now();
  let last = started;
  terrariumTimer = setInterval(() => {
    const now = Date.now();
    updateTerrarium(terrCtx, frame, (now - last) / 1000);
    last = now;
    frame = Math.floor((now - started) / 100);
    render();
  }, Math.round(1000 / fps));

  // Initial render
  render();

  // Connect
  connect();
}
