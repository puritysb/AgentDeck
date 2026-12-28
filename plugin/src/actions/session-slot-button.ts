import { agentBinding, renderAgentKey, taskFocus, taskKeys, type AgentKey, type ExternalTaskFocus } from '@agentdeck/shared';
import { invokeAgent } from '@agentdeck/shared/agent-connector-mac';
import { deckDot, panelActive, PanelPress, renderDotDeckSlot, type PanelMode, type PanelBadge } from '@agentdeck/shared';
import { invokePanel } from '@agentdeck/shared/dot-panel-mac';
import { isClaudeWeeklyMode, isZaiPairMode } from '@agentdeck/shared';
/**
 * SessionSlotButton — v4 dynamic session-per-button action.
 *
 * Single action UUID, 8 instances (SupportedInMultiActions).
 * Each instance auto-detects its physical slot from willAppear coordinates.
 * Central SessionSlotManager drives all rendering and press handling.
 */
import streamDeck, {
  action,
  SingletonAction,
  KeyDownEvent,
  KeyUpEvent,
  WillAppearEvent,
  WillDisappearEvent,
} from '@elgato/streamdeck';
import type { FocusedDetailSnapshot } from '../focused-detail-state.js';
import { PASSIVE_OFFLINE_LABEL, OPEN_AGENTDECK_LABEL } from '@agentdeck/shared';
import type { SessionInfo, CodexRateLimits, ScopedUsageLimit } from '@agentdeck/shared';
import { SessionSlotManager, type DeckLayout, type SessionSlotConfig } from '../session-slot-manager.js';
import {
  renderDisconnectedSlot,
  type DisconnectedSlotConfig,
} from '../renderers/session-slot-renderer.js';
import { svgToDataUrl } from '../renderers/button-renderer.js';
import { renderSlotConfig } from '../renderers/slot-svg.js';
import { dlog } from '../log.js';
import { isDisplayDimmed, dimActionIfNeeded } from '../display-dim.js';
import { openAgentDeckAppOrGitHub } from '../system/index.js';
import { VoicePttHold } from '@agentdeck/shared';
import { deviceTypeFromUnknown, familyForDeviceType } from '../device-profile.js';

// ---- Module state ----

const manager = new SessionSlotManager();
const panelPress = new PanelPress();
let panelAppearance: import('@agentdeck/shared').DotAppearance | undefined;
let panelMode: PanelMode = 'off';
let dotBinding: string | undefined;

let panelBadge: PanelBadge = 'OPEN';
let desktopKeys: AgentKey[] = [];
let observedKeys: ReturnType<typeof taskKeys> = [];
let focusTask: ((command: ExternalTaskFocus) => void) | undefined;
function refreshConnectors() {
  manager.updateConnectors([...desktopKeys, ...(daemonConnected && !daemonStale ? observedKeys : [])]);
}
export function setExternalTasks(snapshot: unknown, focus: (command: ExternalTaskFocus) => void) {
  observedKeys = taskKeys(snapshot);
  focusTask = focus;
  refreshConnectors();
}
export function setAgentKeys(keys: AgentKey[]) {
  desktopKeys = keys;
  refreshConnectors();
  refreshAll();
}
export function setPanelMode(mode: PanelMode, badge: PanelBadge = 'OPEN', binding?: string, appearance?: typeof panelAppearance) {
  panelAppearance = appearance;
  dotBinding = binding;
  panelBadge = badge;
  panelMode = mode;
  manager.updateDot(deckDot(mode, panelAppearance));
  refreshAll();
}

export function openPanelMenu() {
  return invokePanel('menu', manager.sessions);
}

function panelSlot(slot: number, layout: DeckLayout) {
  return panelActive(panelMode) && manager.getSlotConfig(slot, layout).type === 'dot';
}

function offlineSvg(slot: number, layout: DeckLayout) {
  const agent = manager.getSlotConfig(slot, layout).agent;
  if (agent) return renderAgentKey(agent);
  return panelSlot(slot, layout)
    ? renderDotDeckSlot(deckDot(panelMode, panelAppearance)!, Date.now(), true, panelBadge)
    : renderDisconnectedSlot(getDisconnectedSlotConfig(slot, layout));
}

/** Action instance ID → physical slot + physical device layout */
const slotMap = new Map<string, { slot: number; layout: DeckLayout }>();

/** All registered action instance IDs */
const actionIds: string[] = [];

/** Animation frame counter for orbiting session borders. */
let animFrame = 0;
let animTimer: ReturnType<typeof setInterval> | null = null;
const ANIM_INTERVAL_MS = 150;

/**
 * Per-session animFrame at which the session entered processing/awaiting.
 * Lets each button orbit out of phase with siblings — phase reflects real
 * start time instead of every PROCESSING button rotating in lockstep.
 * Kept across animation timer restarts so already-running sessions do not
 * re-enter in lockstep; cleared when sessions leave the animated state or
 * the visible slot set.
 */
const processingStartFrame = new Map<string, { state: string; frame: number }>();

/** Callback for press actions that need bridge interaction */
let onSlotAction: ((action: ReturnType<typeof manager.handleSlotPress>) => void) | null = null;

/** Whether daemon connection is alive */
let daemonConnected = false;

/** Tracks the VOICE key currently held across key-down/key-up/profile events. */
const voicePttHold = new VoicePttHold();

/** Soft-stale: daemon is still connected but has gone quiet past the stale
 *  window. Dims the last-known session renders until data resumes or the
 *  connection hard-disconnects (which flips to OFFLINE via daemonConnected). */
let daemonStale = false;

// ---- Public API ----

export function initSessionSlots(
  callback: (action: ReturnType<typeof manager.handleSlotPress>) => void,
): void {
  onSlotAction = callback;
  setInterval(() => {
    if (daemonConnected && manager.idleReturnDue()) {
      dlog('SesSlot', 'idle detail returned to list');
      callback({ action: 'exit-detail' });
    }
  }, 1000).unref();
}

export function updateSessionSlotSessions(sessions: SessionInfo[]): void {
  manager.updateSessions(sessions);
  refreshAll();
}


/** Feed latest Claude 5H/7D + Codex quota (and the scoped caps that stand in for
 *  Codex when it reports nothing); re-render only the list view (where usage
 *  tiles live). */
export function updateSlotUsage(usage: {
  fiveHourPercent?: number;
  fiveHourResetsAt?: string;
  sevenDayPercent?: number;
  sevenDayResetsAt?: string;
  usageStale?: boolean;
  codexRateLimits?: CodexRateLimits;
  zaiRateLimits?: import('@agentdeck/shared').ZaiRateLimits;
  scopedLimits?: ScopedUsageLimit[];
}): void {
  manager.updateUsage(usage);
  if (manager.view === 'list') refreshAll();
}

export function updateDetailViewState(detail: FocusedDetailSnapshot): void {
  const { state, options, tool, toolInput, question, modelName, mode, effortLevel } = detail;
  manager.updateDetailState(state, options, tool, toolInput, question, modelName, mode, effortLevel);
  if (manager.view === 'detail') refreshAll();
}

export function exitDetailView(): void {
  manager.exitDetailView();
  stopAnimation();
  refreshAll();
}

/**
 * Repaint every key from current state. Used on display wake, where nothing
 * changed except that the keys are allowed to light up again.
 */
export function refreshSessionSlots(): void {
  refreshAll();
}

export function getSessionSlotManager(): SessionSlotManager {
  return manager;
}

/** Instant press-ack: flip the REVIEW tile to REVIEWING before the daemon round trip. */
export function markSessionReviewPending(sessionId: string): void {
  manager.markReviewPending(sessionId);
  refreshAll();
}

/** Daemon refused/errored the review — drop the optimistic REVIEWING flip. */
export function clearSessionReviewPending(sessionId: string): void {
  manager.clearReviewPending(sessionId);
  refreshAll();
}

export function isInDetailView(): boolean {
  return manager.view === 'detail';
}

export function getFocusedSession(): SessionInfo | undefined {
  return manager.getFocusedSession();
}

export function setDaemonConnected(connected: boolean): void {
  daemonConnected = connected;
  if (!connected) {
    daemonStale = false;
    observedKeys = [];
    focusTask = undefined;
    // Clear sessions on daemon disconnect
    manager.updateDot(deckDot(panelMode, panelAppearance));
    manager.updateSessions([]);
    if (manager.view === 'detail') {
      manager.exitDetailView();
    }
  }
  refreshConnectors();
  refreshAll();
}

export function setDaemonStale(stale: boolean): void {
  if (daemonStale === stale) return;
  daemonStale = stale;
  refreshConnectors();
  refreshAll();
}

// ---- Animation ----

function startAnimation(): void {
  if (animTimer) return;
  animFrame = 0;
  animTimer = setInterval(() => {
    animFrame++;
    refreshAll();
  }, ANIM_INTERVAL_MS);
}

function stopAnimation(): void {
  if (animTimer) {
    clearInterval(animTimer);
    animTimer = null;
  }
}

/** Check if any visible session needs animation (active, awaiting, or processing border). */
function needsAnimation(): boolean {
  if (manager.view === 'detail') return false; // Detail view doesn't animate session buttons
  if (slotMap.size === 0) {
    return manager.sessions.some((session) =>
      session.state?.startsWith('awaiting') || session.state === 'processing',
    );
  }
  for (const { slot, layout } of slotMap.values()) {
    const config = manager.getSlotConfig(slot, layout);
    if (config.type !== 'session' || !config.session) continue;
    if (config.session.state?.startsWith('awaiting')) return true;
    if (config.session.state === 'processing') return true;
  }
  return false;
}

// ---- Rendering ----

function layoutForEvent(ev: WillAppearEvent | KeyDownEvent): DeckLayout {
  const device = (ev.action as any)?.device;
  const columns = Number(device?.size?.columns ?? 4);
  const rows = Number(device?.size?.rows ?? 2);
  return {
    columns: Number.isFinite(columns) && columns > 0 ? columns : 4,
    rows: Number.isFinite(rows) && rows > 0 ? rows : 2,
    keyCount: Math.max(1, (Number.isFinite(columns) && columns > 0 ? columns : 4) * (Number.isFinite(rows) && rows > 0 ? rows : 2)),
    deviceId: device?.id,
    family: familyForDeviceType(deviceTypeFromUnknown(device?.type)),
  };
}

function getDisconnectedSlotConfig(slot: number, layout: DeckLayout): DisconnectedSlotConfig {
  const cols = layout.columns;
  const rows = layout.rows;
  const col = slot % cols;
  const row = Math.floor(slot / cols);
  return {
    kind: 'open-app',
    label: PASSIVE_OFFLINE_LABEL,
    subtitle: OPEN_AGENTDECK_LABEL,
    col,
    row,
    cols,
    rows,
  };
}

function refreshAll(): void {
  // The awaiting/processing animation timer keeps ticking while the host
  // display sleeps; without this gate it would repaint over the black frame.
  if (isDisplayDimmed()) return;
  // Daemon not connected -> single OFFLINE hero on the center key, the rest empty.
  if (!daemonConnected) {
    for (const id of actionIds) {
      const entry = slotMap.get(id);
      if (entry == null) continue;
      const act = streamDeck.actions.getActionById(id);
      if (!act?.isKey()) continue;
      void act.setImage(svgToDataUrl(offlineSvg(entry.slot, entry.layout))).catch(() => {});
    }
    stopAnimation();
    return;
  }

  // Start/stop animation based on visible session border state.
  if (needsAnimation() && !animTimer) {
    startAnimation();
  } else if (!needsAnimation() && animTimer) {
    stopAnimation();
  }

  const liveSessionIds = new Set<string>();
  for (const id of actionIds) {
    const entry = slotMap.get(id);
    if (entry == null) continue;
    const act = streamDeck.actions.getActionById(id);
    if (!act?.isKey()) continue;

    const config = manager.getSlotConfig(entry.slot, entry.layout);
    if (config.type === 'session' && config.session) liveSessionIds.add(config.session.id);
    const svg = renderSlotSvg(config, entry.slot, entry.layout);
    void act.setImage(svgToDataUrl(svg)).catch(() => {});
  }
  // Drop phase entries for sessions that are no longer visible.
  for (const id of processingStartFrame.keys()) {
    if (!liveSessionIds.has(id)) processingStartFrame.delete(id);
  }
}

function stableSessionPhaseFrames(session: SessionInfo): number {
  const key = `${session.id}|${session.startedAt ?? ''}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 36;
}

function renderSlotSvg(config: SessionSlotConfig, _slot: number, layout?: DeckLayout): string {
  if (config.agent) return renderAgentKey(config.agent);
  // The per-session animation phase is this action's bookkeeping; the drawing
  // itself is the pure renderSlotConfig, shared with the marketplace generator.
  if (config.type === 'session' && config.session) {
    const sess = config.session;
    const animatedState = sess.state === 'processing' || (sess.state?.startsWith('awaiting') ?? false);
    const phaseState = animatedState ? sess.state ?? 'processing' : '';
    if (animatedState) {
      const existing = processingStartFrame.get(sess.id);
      if (!existing || existing.state !== phaseState) {
        processingStartFrame.set(sess.id, {
          state: phaseState,
          frame: animFrame - stableSessionPhaseFrames(sess),
        });
      }
    } else {
      processingStartFrame.delete(sess.id);
    }
  }
  if (config.type === 'dot' && panelActive(panelMode)) {
    return renderDotDeckSlot(config.dot!, Date.now(), true, panelBadge);
  }
  return renderSlotConfig(config, {
    animFrame,
    processingStartFrame: (id) => processingStartFrame.get(id)?.frame,
    isStale: daemonStale,
    layout,
    detail: {
      state: manager.detailState,
      modelName: manager.detailModelName,
      effortLevel: manager.detailEffortLevel,
      mode: manager.detailMode,
    },
  });
}

// ---- Action class ----

@action({ UUID: 'bound.serendipity.agentdeck.session-slot' })
export class SessionSlotButtonAction extends SingletonAction {
  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!ev.action.isKey()) return;
    const id = ev.action.id;
    if (!actionIds.includes(id)) {
      actionIds.push(id);
    }

    // Auto-detect physical slot from coordinates and actual device key grid.
    const col = ev.action.coordinates?.column ?? 0;
    const row = ev.action.coordinates?.row ?? 0;
    const layout = layoutForEvent(ev);
    const slot = row * layout.columns + col;
    slotMap.set(id, { slot, layout });
    const saved = ev.payload.settings?.claudeWeeklyMode;
    if (isClaudeWeeklyMode(saved)) manager.setWeeklyMode(saved, layout);
    const savedZai = ev.payload.settings?.zaiPairMode;
    if (isZaiPairMode(savedZai)) manager.setZaiMode(savedZai, layout);

    dlog('SesSlot', `willAppear: id=${id.slice(-6)} slot=${slot} (row=${row} col=${col} grid=${layout.columns}x${layout.rows}) daemon=${daemonConnected}`);

    // Render appropriate state
    if (dimActionIfNeeded(ev.action, 'Keypad')) return;
    if (!daemonConnected) {
      await ev.action.setImage(svgToDataUrl(offlineSvg(slot, layout)));
    } else {
      const config = manager.getSlotConfig(slot, layout);
      await ev.action.setImage(svgToDataUrl(renderSlotSvg(config, slot, layout)));
    }
  }

  override async onKeyDown(ev: KeyDownEvent): Promise<void> {
    const entry = slotMap.get(ev.action.id);
    if (entry == null) return;
    const { slot, layout } = entry;

    const agent = manager.getSlotConfig(slot, layout).agent;
    if (agent || panelSlot(slot, layout)) {
      panelPress.begin(ev.action.id, agent?.badge ?? panelBadge, Date.now(), agentBinding(agent, dotBinding));
      return;
    }
    if (!daemonConnected) {
      dlog('SesSlot', 'keyDown: launching AgentDeck app or GitHub');
      void openAgentDeckAppOrGitHub().catch(() => {});
      return;
    }

    manager.idleReturn.reset();
    const result = manager.handleSlotPress(slot, layout);
    dlog('SesSlot', `keyDown: slot=${slot} action=${result.action}`);

    if (result.action === 'voice-ptt-begin') {
      voicePttHold.begin(ev.action.id, result.sessionId);
    }

    if (result.action === 'next-page') {
      manager.nextPage(layout);
      refreshAll();
      return;
    }

    if (result.action === 'cycle-weekly-mode') {
      const mode = manager.cycleWeeklyMode(layout);
      refreshAll();
      // Save on every placed key of this device: a quota can move when the
      // roster changes, and an old key must not restore an obsolete mode.
      await Promise.all([...slotMap.entries()].filter(([, entry]) => entry.layout.deviceId === layout.deviceId)
        .map(async ([id]) => {
          const key = streamDeck.actions.getActionById(id);
          if (key) await key.setSettings({ ...await key.getSettings(), claudeWeeklyMode: mode });
        }));
      return;
    }

    if (result.action === 'cycle-zai-mode') {
      const mode = manager.cycleZaiMode(layout);
      refreshAll();
      await Promise.all([...slotMap.entries()].filter(([, entry]) => entry.layout.deviceId === layout.deviceId)
        .map(async ([id]) => {
          const key = streamDeck.actions.getActionById(id);
          if (key) await key.setSettings({ ...await key.getSettings(), zaiPairMode: mode });
        }));
      return;
    }

    if (result.action === 'cycle-usage-page') {
      manager.cycleUsagePage(layout);
      refreshAll();
      return;
    }

    // 'refresh-usage' has no local view change — fall through to the bridge
    // callback, which sends query_usage to pull fresh quota.

    if (result.action === 'exit-detail') {
      manager.exitDetailView();
      refreshAll();
    }

    // Delegate to bridge callback
    if (onSlotAction) {
      onSlotAction(result);
    }
  }

  override async onKeyUp(ev: KeyUpEvent): Promise<void> {
    if (panelPress.pending(ev.action.id)) {
      const entry = slotMap.get(ev.action.id);
      const key = entry && manager.getSlotConfig(entry.slot, entry.layout).agent;
      const action = panelPress.release(ev.action.id, Date.now(), agentBinding(key, dotBinding));
      if (key?.id === 'task') {
        const command = action && daemonConnected && !daemonStale && taskFocus(key.task, action === 'menu' && key.task.canCompose ? 'compose' : undefined);
        if (command) focusTask?.(command);
        return;
      }
      if (action && entry && (key || panelSlot(entry.slot, entry.layout)) &&
          !await invokeAgent({ host: 'streamdeck', key, action, dotBinding, sessions: manager.sessions })) {
        await ev.action.showAlert();
      }
      return;
    }
    const result = voicePttHold.release(ev.action.id);
    if (!result) return;
    dlog('SesSlot', `keyUp: voice ${result.action}`);
    onSlotAction?.(result as ReturnType<typeof manager.handleSlotPress>);
  }

  override onWillDisappear(ev: WillDisappearEvent): void {
    panelPress.cancel(ev.action.id);
    const result = voicePttHold.disappear(ev.action.id);
    if (result) {
      onSlotAction?.(result as ReturnType<typeof manager.handleSlotPress>);
    }
    const idx = actionIds.indexOf(ev.action.id);
    if (idx !== -1) actionIds.splice(idx, 1);
    slotMap.delete(ev.action.id);
  }
}
