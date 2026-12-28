import { deckAssistants } from '@agentdeck/shared';
import { runFromInspector, checkAgents, observeConnectors, saveConnectors, loadConnectors } from '@agentdeck/shared/agent-connector-mac';
import { loadPanel, observePanel, panelSupported, savePanel } from '@agentdeck/shared/dot-panel-mac';
import { panelActive } from '@agentdeck/shared';
import { randomUUID } from 'node:crypto';
import { canRevealSession, revealSession } from './system/reveal-session.js';
import { hasControllerAnswer, hasControllerInput } from '@agentdeck/shared';
import { captureRuntimeIdentity, writeRuntimeIdentity } from './runtime-identity.js';
import streamDeck from '@elgato/streamdeck';
import {
  StateUpdateEvent,
  PromptOptionsEvent,
  UsageEvent,
  ConnectionEvent,
  UserPromptEvent,
  State,
  OPENCLAW_GATEWAY_PORT,
  type AgentType,
  type DeckSlotConfig,
  type DeckSlotMapEvent,
  type SessionInfo,
  modelProvider,
} from '@agentdeck/shared';

import { ConnectionManager } from './connection-manager.js';
import {
  buildConnectionStatusPayload,
  isRetryNowMessage,
  isRequestConnectionStatusMessage,
} from './connection-status-pi.js';
import {
  type UsageProviderId,
  modelProviderToUsageProvider,
  noteUsageProviderActivity,
  updateUsageModeData,
  setUsageRefreshCallback,
  restoreUsageDialPreferences, usageDialPreferences, onUsageDialSelectionChanged,
} from './utility-modes/usage.js';
import { setEncoderDaemonConnected } from './encoder-registry.js';
import { dlog, dinfo, dwarn } from './log.js';
import { deviceTypeFromUnknown, familyForDeviceType } from './device-profile.js';

// Encoder actions
import {
  ResponseDialAction,
  initOptionDial,
  updateClaudeUsageDial,
  refreshClaudeUsageDial,
} from './actions/option-dial.js';
import {
  UsageLimitButtonAction,
  updateUsageLimitButtons,
  refreshUsageLimitButtons,
} from './actions/usage-limit-button.js';
import {
  LauncherDialAction,
  initLauncherDial,
  updateLauncherDialState, setLauncherPanel,
} from './actions/launcher-dial.js';
import {
  UtilityDialAction,
  updateUtilityDialState,
} from './actions/utility-dial.js';
import {
  UsageDialAction,
  initUsageDial,
  updateUsageDialData,
  updateUsageDialState,
} from './actions/iterm-dial.js';
import {
  SessionSlotButtonAction,
  initSessionSlots, setAgentKeys, setExternalTasks, setPanelMode, openPanelMenu,
  updateSessionSlotSessions,
  updateDetailViewState,
  exitDetailView,
  isInDetailView,
  getSessionSlotManager,
  getFocusedSession,
  setDaemonConnected,
  setDaemonStale,
  updateSlotUsage,
  markSessionReviewPending,
  clearSessionReviewPending,
  refreshSessionSlots,
} from './actions/session-slot-button.js';
import { isDisplayDimmed, setDisplayDimmed, dimActionIfNeeded } from './display-dim.js';
import { FocusedDetailState, permissionCommandForDetail } from './focused-detail-state.js';
import { voiceCommandForAction } from '@agentdeck/shared';

let runtimeIdentity: ReturnType<typeof captureRuntimeIdentity> | undefined;
try { runtimeIdentity = captureRuntimeIdentity(import.meta.url); }
catch (error) { console.warn('Plugin build identity unavailable', error); }

// ---- Shared state ----
let currentState = State.DISCONNECTED;
let proxiedAgentType: AgentType | null = null;

const focusedDetailState = new FocusedDetailState();

function primeDetailViewFromSession(session?: SessionInfo): void {
  if (!session) {
    focusedDetailState.clear();
    return;
  }
  updateDetailViewState(focusedDetailState.prime(session));
}

function sendFocusedSessionCommand(command: { type: string; [key: string]: unknown }): void {
  const focused = getFocusedSession();
  const detail = focusedDetailState.snapshot;
  if (command.type === 'select_option' && (focused?.promptInstanceId || detail?.promptInstanceId
      || getSessionSlotManager().requiresGatewayInstance(focused))) {
    if (focused?.liveAnswerable && focused.promptInstanceId && detail?.sessionId === focused.id
      && detail.promptInstanceId === focused.promptInstanceId && focused.question
      && command.question === focused.question && detail.question === focused.question
      && typeof command.index === 'number' && focused.options?.some(o => o.index === command.index)) {
      const decisionId = randomUUID();
      if (!getSessionSlotManager().beginDecision(focused, decisionId)) return;
      refreshSessionSlots();
      connMgr.send({ type: 'prompt_decision', sessionId: focused.id, promptInstanceId: focused.promptInstanceId,
        decisionId, question: focused.question, index: command.index });
    }
    return;
  }
  if (command.type === 'select_option' && (focused?.requestId?.startsWith('ocperm:') || detail?.requestId?.startsWith('ocperm:'))) {
    const decision = permissionCommandForDetail(focused, detail, command.index, command.question);
    if (decision) connMgr.send(decision as any);
    return;
  }
  // Wrap in session_command for any session the daemon can route: managed
  // bridges (port > 0) get PTY delivery; observed sessions get the daemon's
  // hook-steering primitives (soft STOP / turn-end queue / gate resolution).
  // The old code excluded observed here, which made their buttons fall through
  // to a bare daemon command that was silently dropped.
  if (
    focused &&
    focused.agentType !== 'openclaw' &&
    (focused.port > 0 || focused.controlMode === 'observed')
  ) {
    connMgr.send({ type: 'session_command', sessionId: focused.id, command } as any);
    return;
  }
  connMgr.send(command as any);
}

// ---- Instances ----
const connMgr = new ConnectionManager();

let locateSequence = 0;

async function locateSelectedSession(): Promise<void> {
  const manager = getSessionSlotManager();
  const session = manager.getFocusedSession();
  if (!session || manager.revealStatus === 'Locating…') return;
  const sequence = ++locateSequence;
  manager.revealStatus = 'Locating…';
  refreshSessionSlots();
  const current = () => sequence === locateSequence && manager.getFocusedSession()?.id === session.id && manager.view === 'detail';
  const status = await revealSession(session, current);
  if (current()) {
    manager.revealStatus = status;
    refreshSessionSlots();
  }
}

// ---- Initialize action modules ----
initOptionDial(connMgr);
initLauncherDial();
initUsageDial(connMgr);

// ---- Initialize v4 utility mode callbacks ----
setUsageRefreshCallback(() => {
  connMgr.send({ type: 'query_usage' });
});
// ---- Initialize v4 session slot buttons ----
initSessionSlots((result) => {
  dlog('Plugin', `sessionSlot action: ${result.action} session=${result.sessionId ?? '-'} port=${result.sessionPort ?? '-'}`);

  const voiceCommand = voiceCommandForAction(result.action, result.sessionId);
  if (voiceCommand) {
    connMgr.send(voiceCommand as any);
    return;
  }

  switch (result.action) {
    case 'reveal-session':
      void locateSelectedSession();
      break;

    case 'enter-detail': {
      locateSequence++;
      if (!result.sessionId) break;
      const mgr = getSessionSlotManager();
      mgr.enterDetailView(result.sessionId);

      // Tell daemon to focus this session (daemon relays its state)
      const session = mgr.getFocusedSession();
      if (session?.agentType === 'openclaw') {
        connMgr.switchToOpenClaw();
      } else {
        connMgr.focusSession(result.sessionId);
      }

      // Prime with the selected session's own list-state. The focused
      // session relay will replace this with full tool/options shortly.
      primeDetailViewFromSession(session);
      if (session && canRevealSession(session) && !hasControllerInput(session) && !hasControllerAnswer(session)) {
        void locateSelectedSession();
      }
      broadcastStateUpdate();  // refresh encoders (timeline ↔ normal)
      break;
    }

    case 'exit-detail':
      locateSequence++;
      focusedDetailState.clear();
      exitDetailView();
      broadcastStateUpdate();  // refresh encoders (timeline ↔ normal)
      break;

    case 'select-option':
      if (result.optionIndex != null) {
        // Echo the question these options belong to: one AskUserQuestion call
        // can hold several, and the daemon advances to the next as each is
        // answered — the echo lets it reject a press aimed at the previous one
        // instead of applying its index to the new list.
        const answering = getSessionSlotManager().detailQuestion;
        sendFocusedSessionCommand({
          type: 'select_option',
          index: result.optionIndex,
          ...(answering ? { question: answering } : {}),
        });
      }
      break;

    case 'send-prompt':
      if (result.promptText) {
        sendFocusedSessionCommand({ type: 'send_prompt', text: result.promptText });
      }
      break;

    case 'open-gateway':
      import('./system/index.js').then(({ openOrFocusBrowserTab }) => {
        void openOrFocusBrowserTab(`http://127.0.0.1:${OPENCLAW_GATEWAY_PORT}`).catch(() => {});
      });
      break;

    // Agent-native setting picker (#463): open asks the daemon for the agent's
    // own values; a choice is sent back verbatim (null = the agent's default).
    case 'open-setting-picker': {
      const focused = getFocusedSession();
      if (focused && result.settingKey) {
        const command = getSessionSlotManager().openPicker(result.settingKey);
        if (command) connMgr.send(command);
        refreshSessionSlots();
      }
      break;
    }

    case 'set-setting': {
      const focused = getFocusedSession();
      if (focused && result.settingKey && result.settingValue !== undefined) {
        const command = getSessionSlotManager().beginSettingMutation(result.settingKey, result.settingValue);
        if (command) connMgr.send(command);
        refreshSessionSlots();
      }
      break;
    }

    case 'close-picker':
      getSessionSlotManager().closePicker();
      refreshSessionSlots();
      break;

    case 'review-run': {
      // Independent on-demand eval — a daemon-level command (the daemon
      // resolves the session's work product + judge), never a PTY prompt.
      const focused = getFocusedSession();
      if (focused) {
        connMgr.send({ type: 'review_run', sessionId: focused.id } as any);
        // Instant press-ack: flip the tile to REVIEWING before the daemon's
        // review_status/sessions_list round trip (which can lag many seconds
        // while a judge is busy). Cleared on refusal via review_status error.
        markSessionReviewPending(focused.id);
      }
      break;
    }

    case 'stop':
      sendFocusedSessionCommand({ type: 'interrupt' });
      break;

    case 'esc':
      sendFocusedSessionCommand({ type: 'escape' });
      break;

    case 'refresh-usage':
      connMgr.send({ type: 'query_usage' });
      break;
  }
});

// ---- Connection status → Property Inspector (#307) ----
//
// `sendToPropertyInspector` only delivers when a PI for one of this plugin's
// actions is actually open, so pushing on every connect/disconnect/retry is
// cheap even though most of the time nothing is listening. The mapping from
// snapshot to wire payload lives in connection-status-pi.ts — this is just
// the plumbing that calls it.
let localAssistants: ReturnType<typeof deckAssistants> = [];
observeConnectors(keys => {
  setAgentKeys(keys);
  localAssistants = deckAssistants(keys);
  sendClientRegister('assistant change');
});
observePanel('streamdeck', (value, badge, binding, appearance) => {
  setPanelMode(value.mode, badge, binding, appearance);
  setLauncherPanel(panelActive(value.mode));
});

function pushConnectionStatusToPi(): void {
  void streamDeck.ui
    .sendToPropertyInspector({
      ...buildConnectionStatusPayload(connMgr.getConnectionSnapshot()),
      ...(panelSupported ? { panel: { ...loadPanel() }, connectors: loadConnectors() } : {}),
    })
    .catch(() => {});
}

streamDeck.ui.onDidAppear(() => pushConnectionStatusToPi());

streamDeck.ui.onSendToPlugin((ev) => {
  const payload = ev.payload;
  if (panelSupported && payload && typeof payload === 'object' && 'event' in payload && payload.event === 'tryPanel') {
    void openPanelMenu();
    return;
  }
  if (panelSupported && payload && typeof payload === 'object' && 'event' in payload && payload.event === 'setPanel' && 'panel' in payload) {
    try { savePanel(payload.panel); } catch { dwarn('Plugin', 'Panel settings could not be saved'); }
    pushConnectionStatusToPi();
    return;
  }
  if (panelSupported && payload && typeof payload === 'object' && 'event' in payload && payload.event === 'setConnectors' && 'connectors' in payload) {
    try { saveConnectors(payload.connectors); } catch { dwarn('Plugin', 'Agent settings could not be saved'); }
    pushConnectionStatusToPi();
    return;
  }
  if (panelSupported && payload && typeof payload === 'object' && 'event' in payload && payload.event === 'runSavedAgent' && 'id' in payload && 'displayed' in payload) {
    void runFromInspector('streamdeck', payload.id, payload.displayed).then(status =>
      streamDeck.ui.sendToPropertyInspector({ event: 'agentStatus', status })).catch(() => {});
    return;
  }
  if (panelSupported && payload && typeof payload === 'object' && 'event' in payload && payload.event === 'checkAgents') {
    void checkAgents().then(status => streamDeck.ui.sendToPropertyInspector({ event: 'agentStatus', status })).catch(() => {});
    return;
  }
  if (isRetryNowMessage(payload)) {
    dinfo('Plugin', 'PI: retryNow()');
    connMgr.retryNow();
    pushConnectionStatusToPi();
    return;
  }
  if (isRequestConnectionStatusMessage(payload)) {
    pushConnectionStatusToPi();
  }
});

// ---- Bridge event handlers ----

connMgr.on('state_update', (ev: StateUpdateEvent) => {
  dlog('Plugin', `state_update: ${ev.state} mode=${ev.permissionMode} tool=${ev.currentTool || '-'} project=${ev.projectName || '-'} opts=${ev.options?.length ?? '-'} nav=${ev.navigable ?? '-'}`);

  currentState = ev.state;

  // Track proxied agent type from daemon (state_update.agentType overrides connection-level detection)
  if (ev.agentType === 'openclaw' || ev.agentType === 'claude-code' || ev.agentType === 'codex-cli' || ev.agentType === 'codex-app' || ev.agentType === 'opencode' || ev.agentType === 'antigravity' || ev.agentType === 'kiro-cli' || ev.agentType === 'kiro-ide' || ev.agentType === 'hermes') {
    proxiedAgentType = ev.agentType;
  }

  // Only the focused session owns keypad prompts.
  if (isInDetailView()) {
    const focused = getFocusedSession();
    const detail = focused ? focusedDetailState.applyState(ev, focused) : null;
    if (detail) {
      updateDetailViewState(detail);
    } else if (focused) {
      dlog('Plugin', `drop detail state_update source=${ev.focusedSessionId || ev.sessionId || '-'} focused=${focused.id}`);
    }
  }

  broadcastStateUpdate();
});

connMgr.on('prompt_options', (ev: PromptOptionsEvent) => {
  dlog('Plugin', `prompt_options: source=${ev.focusedSessionId || ev.sessionId || '-'} type=${ev.promptType} count=${ev.options.length}`);
  if (isInDetailView()) {
    const focused = getFocusedSession();
    const detail = focused ? focusedDetailState.applyOptions(ev, focused) : null;
    if (detail) {
      updateDetailViewState(detail);
    } else if (focused) {
      dlog('Plugin', `drop prompt_options source=${ev.focusedSessionId || ev.sessionId || '-'} focused=${focused.id}`);
    }
  }
  broadcastStateUpdate();
});

connMgr.on('usage_update', (ev: UsageEvent) => {
  dlog('Plugin', `usage_update: 5h=${ev.fiveHourPercent ?? '-'}% 7d=${ev.sevenDayPercent ?? '-'}% extra=${ev.extraUsageEnabled ? 'on' : 'off'} tokens=${ev.inputTokens + ev.outputTokens}`);

  // Feed usage data to shared store + dedicated E3 Usage Dial
  const usageData = {
    fiveHourPercent: ev.fiveHourPercent,
    fiveHourResetsAt: ev.fiveHourResetsAt,
    sevenDayPercent: ev.sevenDayPercent,
    sevenDayResetsAt: ev.sevenDayResetsAt,
    scopedLimits: ev.scopedLimits,
    inputTokens: ev.inputTokens,
    outputTokens: ev.outputTokens,
    estimatedCostUsd: ev.estimatedCostUsd,
    sessionDurationSec: ev.sessionDurationSec,
    extraUsageEnabled: ev.extraUsageEnabled,
    extraUsageUtilization: ev.extraUsageUtilization,
    extraUsageMonthlyLimit: ev.extraUsageMonthlyLimit,
    extraUsageUsedCredits: ev.extraUsageUsedCredits,
    subscriptions: ev.subscriptions,
    antigravityStatus: ev.antigravityStatus,
    usageStale: ev.usageStale,
  };
  // Codex rate limits (primary≈5h, secondary≈7d) ride alongside the Claude
  // 5h/7d quota so every usage surface can draw both agents; z.ai the same (#348).
  const merged = { ...usageData, codexRateLimits: ev.codexRateLimits, zaiRateLimits: ev.zaiRateLimits };
  updateUsageModeData(merged);
  // SD+ encoders: the E2 and E3 usage dials (Claude and Codex by default).
  updateClaudeUsageDial(merged);
  updateUsageDialData(merged);
  // Dedicated "Model Limit" keypad key: worst active per-model scoped cap.
  updateUsageLimitButtons(merged);
  // v4: feed the pinned list-view water-tank usage tiles (classic SD / XL — no
  // encoder, so usage lives on the bottom keypad row).
  updateSlotUsage(merged);
});

connMgr.on('connection', (ev: ConnectionEvent) => {
  dinfo('Plugin', `connection: ${ev.status}`);
  if (ev.status === 'disconnected') {
    locateSequence++;
    getSessionSlotManager().revealStatus = undefined;
    focusedDetailState.clear();
    currentState = State.DISCONNECTED;
    broadcastStateUpdate();
  }
  // 'connected' case: state_update (sent before connection event) already
  // set the correct state — don't clobber it to IDLE here.
});

// ---- v4 Session Slot: sessions_list → slot assignment ----
connMgr.on('prompt_decision_result', (ev: import('@agentdeck/shared').PromptDecisionResultEvent) => {
  if (getSessionSlotManager().receiveDecision(ev)) refreshSessionSlots();
});

connMgr.on('sessions_list', (ev: import('@agentdeck/shared').SessionsListEvent) => {
  dlog('Plugin', `sessions_list: ${ev.sessions.length} sessions`);
  setExternalTasks(ev.externalTasks, command => connMgr.send(command));
  updateSessionSlotSessions(ev.sessions);
  // Provider "last heavy use" signal for the auto usage dial (#349): the wire
  // carries no per-row activity stamp, so the honest proxy is PROCESSING
  // counts first, then the newest session-start per provider.
  {
    const processing: Partial<Record<UsageProviderId, number>> = {};
    const recency: Partial<Record<UsageProviderId, number>> = {};
    for (const s of ev.sessions) {
      const p = modelProviderToUsageProvider(modelProvider(s.modelName));
      if (!p) continue;
      processing[p] = (processing[p] ?? 0) + (s.state === 'processing' ? 1 : 0);
      const started = s.startedAt ? Date.parse(s.startedAt) : NaN;
      if (Number.isFinite(started)) recency[p] = Math.max(recency[p] ?? 0, started);
    }
    for (const p of ['claude', 'codex', 'zai'] as const) {
      noteUsageProviderActivity(p, processing[p] ?? 0, recency[p] ?? 0);
    }
  }
  if (isInDetailView()) {
    const focused = getFocusedSession();
    const snapshot = focusedDetailState.snapshot;
    // Legacy folded rows can replace a selected thread id. Observed sessions have
    // no focused bridge relay, so their sessions_list row is always canonical.
    if (focused && (snapshot?.sessionId !== focused.id || focused.controlMode === 'observed' || focused.promptInstanceId || snapshot?.promptInstanceId)) {
      primeDetailViewFromSession(focused);
    }
  } else {
    focusedDetailState.clear();
  }
});

connMgr.on('user_prompt', (ev: UserPromptEvent) => {
  dlog('Plugin', `user_prompt: "${ev.text.slice(0, 60)}"`);
});

// Review lifecycle: an error (mid-turn refusal, judge failure) must clear the
// optimistic REVIEWING flip set at press time — success flows through the
// sessions_list reviewStatus badge instead.
connMgr.on('review_status', (ev: { type: 'review_status'; sessionId: string; status: string; message?: string }) => {
  dlog('Plugin', `review_status: ${ev.sessionId} ${ev.status}${ev.message ? ` (${ev.message})` : ''}`);
  if (ev.status === 'error' && ev.sessionId) clearSessionReviewPending(ev.sessionId);
});

// Agent-native settings (#463): the answer to a picker query or a switch.
getSessionSlotManager().onSettingsChanged = () => refreshSessionSlots();
connMgr.on('session_settings', (ev: import('@agentdeck/shared').SessionSettingsEvent) => {
  dlog('Plugin', `session_settings: ${ev.sessionId} ${ev.settings?.length ?? 0}${ev.error ? ` (${ev.error})` : ''}`);
  if (getSessionSlotManager().applySessionSettings(ev) && isInDetailView()) refreshSessionSlots();
});

// Host push-to-talk progress -> VOICE key facelift. Error is transient by
// design: the daemon parks on 'error' after a failed capture, and without the
// reset the key would read "no speech" forever.
let voiceErrorResetTimer: ReturnType<typeof setTimeout> | null = null;
connMgr.on('voice_state', (ev: { type: 'voice_state'; state: 'idle' | 'recording' | 'transcribing' | 'error'; text?: string; error?: string; deliveryStatus?: import('@agentdeck/shared').VoiceDeliveryStatus | null; sessionId?: string }) => {
  dlog('Plugin', `voice_state: ${ev.state}${ev.text ? ` "${ev.text.slice(0, 40)}"` : ''}${ev.error ? ` (${ev.error})` : ''}`);
  if (voiceErrorResetTimer) { clearTimeout(voiceErrorResetTimer); voiceErrorResetTimer = null; }
  const changed = getSessionSlotManager().updateVoiceState(ev.state,ev.deliveryStatus,ev.sessionId);
  if (ev.state === 'error') {
    voiceErrorResetTimer = setTimeout(() => {
      voiceErrorResetTimer = null;
      if (getSessionSlotManager().updateVoiceState('idle') && isInDetailView()) refreshSessionSlots();
    }, 3000);
  }
  if (changed && isInDetailView()) refreshSessionSlots();
});

// ---- Display sleep/wake dimming ----
// The gate itself lives in display-dim.ts so the per-action repaint paths that
// never pass through broadcastStateUpdate() (usage ticks, the volume poll, the
// awaiting animation) can consult it too.

function dimAllActions(): void {
  for (const [actionId, entry] of appearedActions.entries()) {
    const act = streamDeck.actions.getActionById(actionId);
    if (!act) continue;
    dimActionIfNeeded(act, entry.controller);
  }
}

connMgr.on('display_state', (ev: {
  type: 'display_state';
  displayOn: boolean;
  dim?: { enabled?: boolean; mode?: 'off' | 'min'; level?: number };
}) => {
  // The SDK exposes no key brightness, so "dark" can only be black pixels.
  // That makes mode "min" (dim but readable) unrepresentable — blanking would
  // hide more than it dims — so only "off" blanks; "min" stays lit. Honor
  // `enabled: false` too: the user turned dimming off, and blanking anyway was
  // the previous behavior because this handler never parsed `dim` at all.
  const dimEnabled = ev.dim?.enabled !== false;
  const blanks = ev.dim?.mode !== 'min';
  const shouldDim = !ev.displayOn && dimEnabled && blanks;
  dinfo('Plugin', `display_state: displayOn=${ev.displayOn} enabled=${dimEnabled} mode=${ev.dim?.mode ?? 'off'}`);
  if (shouldDim && !isDisplayDimmed()) {
    setDisplayDimmed(true);
    dimAllActions();
  } else if (!shouldDim && isDisplayDimmed()) {
    setDisplayDimmed(false);
    broadcastStateUpdate(); // Re-render everything
  }
});

// Announce ourselves so the daemon's Dashboard → Downstream rail can surface
// a "Stream Deck" row with the physical devices this plugin sees. Called
// from `connected` (initial registration) and from device hot-plug events
// (so the row updates without waiting for the daemon's 120 s TTL eviction).
function sendClientRegister(reason: string): void {
  // The initial connector read runs before the socket exists. Cache the
  // snapshot and let the connected handler send it exactly once.
  if (!connMgr.isConnected()) return;
  const devices = Array.from(streamDeck.devices).map((d: any) => ({
    id: String(d.id ?? ''),
    name: String(d.name ?? ''),
    family: familyForDeviceType(deviceTypeFromUnknown(d.type)),
    columns: d.size?.columns as number | undefined,
    rows: d.size?.rows as number | undefined,
  }));
  dinfo('Plugin', `client_register (${reason}) devices=${devices.length} families=[${devices.map(d => d.family).join(',')}]`);
  connMgr.send({
    type: 'client_register',
    clientType: 'streamdeck-plugin',
    assistants: localAssistants,
    clientLabel: 'Stream Deck',
    devices,
  });
}

// Re-announce on hot-plug. The Elgato SDK fires these for each physical
// device add/remove; SDK-side `streamDeck.devices` is updated *before* the
// listener runs, so the snapshot inside sendClientRegister picks up the
// change. send() is a no-op if WS is down — the `connected` handler below
// will resend on reconnect.
streamDeck.devices.onDeviceDidConnect(() => sendClientRegister('deviceDidConnect'));
streamDeck.devices.onDeviceDidDisconnect(() => sendClientRegister('deviceDidDisconnect'));

connMgr.on('connected', () => {
  dinfo('Plugin', `connected (agentType=${proxiedAgentType} prevState=${currentState})`);
  setDaemonConnected(true);
  setEncoderDaemonConnected(true);
  currentState = State.IDLE;
  // Re-send slot map so bridge knows our layout when the WS comes up after
  // the plugin has already loaded (onWillAppear's first send may have been
  // dropped because the bridge was not yet connected).
  sendSlotMap();
  sendClientRegister('connected');
  // Request fresh usage data immediately on connect (covers sleep/wake recovery)
  connMgr.send({ type: 'query_usage' });
  broadcastStateUpdate();
  pushConnectionStatusToPi();
});

connMgr.on('stale-changed', (stale: boolean) => {
  dinfo('Plugin', `daemon stale-changed: ${stale}`);
  setDaemonStale(stale);
});

connMgr.on('disconnected', () => {
  getSessionSlotManager().updateVoiceState('idle',null);
  getSessionSlotManager().disconnectSettings();
  dinfo('Plugin', `disconnected (agentType=${proxiedAgentType} prevState=${currentState})`);
  setDaemonConnected(false);
  setEncoderDaemonConnected(false);
  proxiedAgentType = null;
  currentState = State.DISCONNECTED;
  broadcastStateUpdate();
  pushConnectionStatusToPi();
});

function broadcastStateUpdate(): void {
  // Skip rendering while display is dimmed (Mac display asleep)
  if (isDisplayDimmed()) return;

  dlog('Plugin', `broadcast: state=${currentState}`);

  // Phase 2 SD+ encoder roles are fixed: E1 utility, E2 Claude usage, E3 Codex
  // usage, E4 launcher. None get commandeered for AWAITING anymore — option /
  // permission selection lives on the keypad detail view (session-slot), which
  // is driven by updateDetailViewState. The encoders are permanent; we still
  // repaint them here so display-wake restores them. (Each refresh is a no-op
  // SVG redraw and self-gates on daemon-down.)
  updateLauncherDialState();
  updateUtilityDialState(currentState);
  refreshClaudeUsageDial();
  updateUsageDialState();
  refreshUsageLimitButtons();
  // Keypad slots too — on display wake nothing else will repaint them, since
  // sessions_list only fires when the session set actually changes.
  refreshSessionSlots();
}

// ---- Register actions ----
streamDeck.actions.registerAction(new ResponseDialAction());
streamDeck.actions.registerAction(new LauncherDialAction());
streamDeck.actions.registerAction(new UtilityDialAction());
streamDeck.actions.registerAction(new UsageDialAction());
streamDeck.actions.registerAction(new SessionSlotButtonAction());
streamDeck.actions.registerAction(new UsageLimitButtonAction());

// ---- Slot Map Reporting (Phase A7) ----

// UUID suffix → actionType mapping
const UUID_TO_ACTION_TYPE: Record<string, string> = {
  'session-slot': 'session-slot',
  'response-dial': 'option-dial',
  'launcher': 'launcher',
  'utility-dial': 'utility-dial',
  'iterm-dial': 'iterm-dial',
  'limit-key': 'limit-key',
};

interface SlotEntry {
  slot: number;
  controller: 'Keypad' | 'Encoder';
  actionType: string;
  settings?: Record<string, unknown>;
}

const appearedActions = new Map<string, SlotEntry>();
let slotMapTimer: ReturnType<typeof setTimeout> | null = null;

// Global willAppear listener — tracks all actions without modifying individual action files
streamDeck.actions.onWillAppear((ev) => {
  const uuid = ev.action.manifestId;
  const suffix = uuid.replace('bound.serendipity.agentdeck.', '');
  const actionType = UUID_TO_ACTION_TYPE[suffix] || suffix;
  const payload = ev.payload as any;
  const controller = payload.controller || 'Keypad';
  const column = payload.coordinates?.column ?? 0;
  const row = payload.coordinates?.row ?? 0;
  const device = (ev.action as any)?.device;
  const columns = Number(device?.size?.columns ?? 4);
  const keyColumns = Number.isFinite(columns) && columns > 0 ? columns : 4;

  appearedActions.set(ev.action.id, {
    slot: row * keyColumns + column,
    controller,
    actionType,
    settings: payload.settings,
  });

  // Debounce: wait for all actions to appear before sending
  if (slotMapTimer) clearTimeout(slotMapTimer);
  slotMapTimer = setTimeout(sendSlotMap, 500);

  // Sync state to newly appeared dial/button immediately
  broadcastStateUpdate();
});

function sendSlotMap(): void {
  const buttons: DeckSlotConfig[] = [];
  const encoders: DeckSlotConfig[] = [];

  for (const entry of appearedActions.values()) {
    const config: DeckSlotConfig = {
      slot: entry.slot,
      actionType: entry.actionType,
      settings: entry.settings,
    };
    if (entry.controller === 'Encoder') {
      encoders.push(config);
    } else {
      buttons.push(config);
    }
  }

  // Sort by slot
  buttons.sort((a, b) => a.slot - b.slot);
  encoders.sort((a, b) => a.slot - b.slot);

  const slotMap: DeckSlotMapEvent = {
    type: 'deck_slot_map',
    buttons,
    encoders,
  };

  dinfo('Plugin', `Sending slot map: ${buttons.length} buttons, ${encoders.length} encoders`);
  connMgr.send(slotMap as any);
}

// ---- Connect ----

// Message identifiers for settings are available starting in Stream Deck 7.1.
// Keep the legacy request behavior for the supported 6.9 and 7.0 hosts.
streamDeck.settings.useLegacySettingsBehavior = true;
streamDeck.connect().then(async () => {
  try { if (runtimeIdentity) writeRuntimeIdentity(runtimeIdentity); }
  catch (error) { console.warn('Plugin runtime receipt unavailable', error); }
  // Bound host settings retrieval so a silent host cannot block daemon startup.
  try {
    const settings = await Promise.race([
      streamDeck.settings.getGlobalSettings(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('settings timeout')), 2000)),
    ]);
    restoreUsageDialPreferences(settings.usageDialProviders);
    onUsageDialSelectionChanged(() => {
      settings.usageDialProviders = usageDialPreferences();
      void streamDeck.settings.setGlobalSettings(settings).catch(error => console.warn('Usage selection save failed', error));
    });
  } catch (error) { console.warn('Usage selection restore unavailable', error); }
  dinfo('Plugin', 'Stream Deck connected, starting daemon-only connection');
  connMgr.start();
});
