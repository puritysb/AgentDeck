import { deckAssistants } from '@agentdeck/shared';
import { randomUUID } from 'node:crypto';
import { DecisionKeys } from './decision-keys.js';
import { runFromInspector, checkAgents, observeConnectors, saveConnectors, loadConnectors } from '@agentdeck/shared/agent-connector-mac';
import { agentBinding, taskKeys, taskFocus, type ConnectorKey as AgentKey } from '@agentdeck/shared';
import { invokeAgent } from '@agentdeck/shared/agent-connector-mac';
import { chooseRunRecovery, observePanel, loadPanel, savePanel, panelSupported } from '@agentdeck/shared/dot-panel-mac';
import { PanelPress, panelGesture, type PanelMode, type PanelBadge } from '@agentdeck/shared';
import { canRevealSession, revealSession } from '@agentdeck/shared/reveal-session';
import { DeckIdleReturn, hasControllerInput, hasControllerAnswer } from '@agentdeck/shared';
import { nextClaudeWeeklyMode, isClaudeWeeklyMode, type ClaudeWeeklyMode } from '@agentdeck/shared';
import { nextZaiPairMode, isZaiPairMode, type ZaiPairMode } from '@agentdeck/shared';
/**
 * AgentDeck Ulanzi Studio plugin — Node.js main service entry.
 *
 * ONE dynamic action ("AgentDeck"): the user fills the D200H or D200X LCD
 * keys with it. Both devices expose the same 14-key surface to Studio; D200X
 * encoders are intentionally a separate action/UX and are not claimed here.
 * Session-centric two-level UX (AgentDeck v4):
 *   • LIST  — one session per key (fixed position, awaiting emphasized).
 *   • DETAIL — press a session → keys reflow to its options / permission /
 *     quick-actions + BACK + STOP.
 * Ulanzi addresses keys as `col_row`; we lay out over whatever keys the user
 * placed the action on. The view (list/detail, focused session, page) is tracked
 * here; `buildSessionDeck` (shared) is the stateless layout engine.
 *
 *   daemon broadcasts → recompute deck → per-key PNG/GIF → Ulanzi
 *   key press → cell action → view change and/or daemon command
 */
import {
  buildSessionDeck, type DeckView, RECONNECT_BACKOFF_MS, OPENCLAW_GATEWAY_PORT,
  VoicePttHold, voiceCommandForAction,
} from '@agentdeck/shared';
import {
  ANIM_FRAMES,
  ANIM_DELAY_MS,
  ANIM_PROBE_FRAME,
  animFrameAt,
  frameOrderFor,
} from './anim-schedule.js';
import { UlanziApiCtor, type UlanziApi, type UlanziMessage } from './ulanzi.js';
import { DaemonClient } from './daemon-client.js';
import { ReconnectSupervisor } from './reconnect-supervisor.js';
import { readStudioEndpoint, studioConnector } from './studio-endpoint.js';
import { StateStore } from './state-store.js';
import { settingsPickerAfterResponse } from './setting-picker-state.js';
import { deckViewSignature } from './deck-signature.js';
import { KeyRegistry } from './key-registry.js';
import { StickySessionOrder } from './session-order.js';
import { svgToBase64Png, GIF_ICON_SIZE, initRaster, rasterReady, rasterFailureCount } from './raster.js';
import { RasterRecovery } from './raster-recovery.js';
import { framesToGifBase64 } from './gif.js';
import { launchCompanionApp } from './launch.js';
import { dinfo, dlog, derr, flog } from './log.js';

// resvg is the WASM build (see raster.ts): its module load is async and every
// tile render is synchronous, so the whole service waits here once — before the
// Studio bridge opens, i.e. before any onAdd can ask us for a key image. ~16ms.
await initRaster();

const PLUGIN_UUID = 'com.ulanzi.ulanzistudio.agentdeck';
const TAG = 'app';

// GIF animation is ON: encodes are cached per tile appearance, run off the hot
// path a frame at a time, and ship as delta frames, so the churn that forced this
// off originally (re-encoding every render, synchronously, at full frame size) is
// gone. `AGENTDECK_ULANZI_ANIM=0` falls back to static PNG tiles.
const ANIMATE = process.env.AGENTDECK_ULANZI_ANIM !== '0';
// Encoded GIFs keyed by the tile's own SVG — a session returning to a state it
// already showed re-pushes instantly instead of re-encoding.
const GIF_CACHE_MAX = 64;
const gifCache = new Map<string, string>();
function cacheGif(key: string, gif: string): void {
  if (gifCache.size >= GIF_CACHE_MAX) {
    const oldest = gifCache.keys().next().value;
    if (oldest !== undefined) gifCache.delete(oldest);
  }
  gifCache.set(key, gif);
}

const $UD: UlanziApi = new UlanziApiCtor();
const daemon = new DaemonClient();
const store = new StateStore();

/** Placed keys; only active contexts lay out (see key-registry.ts). */
const keys = new KeyRegistry();
/** List order: a session keeps the slot it first took (see session-order.ts). */
const stickyOrder = new StickySessionOrder();
let sessionOrder: string[] | undefined;
let claudeWeeklyMode: ClaudeWeeklyMode = 'both';
let savedSettings: Record<string, unknown> = {};
let weeklyModeTouched = false;
let zaiPairMode: ZaiPairMode = 'both';
let zaiModeTouched = false;
let view: DeckView = { mode: 'list', page: 0 };

// Coalesce bursts of daemon broadcasts into at most one render per MIN_GAP.
// Pushing on every event floods Studio→hardware (the LCD can't keep up and
// drops frames, leaving the device stale while Studio's UI stays current).
const MIN_RENDER_GAP_MS = 120;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let lastRenderAt = 0;
function scheduleRender(): void {
  if (renderTimer) return;
  const wait = Math.max(0, MIN_RENDER_GAP_MS - (Date.now() - lastRenderAt));
  renderTimer = setTimeout(() => {
    renderTimer = null;
    lastRenderAt = Date.now();
    renderAll();
  }, wait);
}

function positions(): string[] {
  return keys.positions();
}

/** Forget every pushed tile and the deck signature, so the next render repaints
 *  every active key. Any change to WHICH context holds a key needs this: the
 *  sorted key list can be identical before and after. */
function invalidateDeck(): void {
  keys.invalidate();
  lastDeckSig = '';
}



// Paced per-key push to the device. Map keeps only the latest image per key.
const decisionKeys = new DecisionKeys();
interface QueueItem { dataUri: string; isGif: boolean; decision?: string; }
const pushQueue = new Map<string, QueueItem>();
// Override for measuring: a large value drains the whole deck in one tick, which
// is how you find out whether the socket pushes back at all (see pushBurst).
const PUSH_PER_TICK = Number(process.env.AGENTDECK_ULANZI_PUSH_PER_TICK) || 6;
const PUSH_TICK_MS = 30;

/**
 * Depth of our own send queue to Ulanzi Studio.
 *
 * The ONLY backpressure signal on this path. An image push is never acknowledged
 * — neither the device nor Studio replies, and the plugin's inbound events are
 * all input and lifecycle — so a push that the panel drops is indistinguishable
 * from one it drew. This number covers the plugin→Studio leg only; anything
 * queued inside Studio or on the device is invisible from here.
 */
function socketQueueBytes(): number {
  return ($UD as unknown as { websocket?: { bufferedAmount?: number } })
    .websocket?.bufferedAmount ?? 0;
}

// Per-burst push accounting, reported when the queue empties (DEBUG only).
let burstStartedAt = 0;
let burstBytes = 0;
let burstPushes = 0;
let burstPeakQueue = 0;

let drainTimer: ReturnType<typeof setInterval> | null = null;
function ensureDrainer(): void {
  if (drainTimer) return;
  drainTimer = setInterval(() => {
    if (pushQueue.size === 0) {
      if (burstStartedAt !== 0) {
        const ms = Math.max(1, Date.now() - burstStartedAt);
        dlog(TAG, `push burst: ${burstPushes} key(s), ${(burstBytes / 1024).toFixed(0)}KB in ${ms}ms `
          + `(${(burstBytes / 1024 / (ms / 1000)).toFixed(0)}KB/s offered), peak socket queue ${burstPeakQueue}B`);
        burstStartedAt = 0;
      }
      if (drainTimer) clearInterval(drainTimer); drainTimer = null; return;
    }
    if (burstStartedAt === 0) {
      burstStartedAt = Date.now(); burstBytes = 0; burstPushes = 0; burstPeakQueue = 0;
    }
    let n = 0;
    for (const [ctx, item] of pushQueue) {
      pushQueue.delete(ctx);
      try {
        if (item.isGif) $UD.setGifDataIcon(ctx, item.dataUri);
        else $UD.setBaseDataIcon(ctx, item.dataUri);
        decisionKeys.pushed(ctx, item.decision);
        burstBytes += item.dataUri.length;
        burstPushes++;
        const queued = socketQueueBytes();
        if (queued > burstPeakQueue) burstPeakQueue = queued;
      } catch (err) { derr(TAG, `push failed: ${err}`); }
      if (++n >= PUSH_PER_TICK) break;
    }
  }, PUSH_TICK_MS);
}

let desktopKeys: AgentKey[] = [];
let observedKeys: ReturnType<typeof taskKeys> = [];
function connectorKeys() { return [...desktopKeys, ...observedKeys]; }
let panelAppearance: import('@agentdeck/shared').DotAppearance | undefined;
let panelMode: PanelMode = 'off';
let dotBinding: string | undefined;
let panelBadge: PanelBadge = 'OPEN';
const panelPress = new PanelPress();

async function launchPanel(action: ReturnType<typeof panelGesture>, key?: AgentKey, runOnly = false) {
  if (key?.id === 'task') {
    const focus = action && taskFocus(key.task, action === 'menu' && key.task.canCompose ? 'compose' : undefined);
    if (focus) daemon.send({ ...focus });
    return;
  }
  // Keep the original binding through the native chooser. invokeAgent checks it
  // against the current request again before a read or confirmed dismissal.
  const binding = dotBinding;
  if (runOnly && action === 'check') action = await chooseRunRecovery();
  if (action && !await invokeAgent({ host: 'ulanzi', action, key, dotBinding: binding, sessions: store.roster() })) {
    flog(TAG, 'Panel unavailable');
  }
}
function layoutInput(): Record<string, unknown> {
  const selectedSessionId = view.mode === 'detail' ? view.openSessionId : undefined;
  return { ...store.toLayoutInput(selectedSessionId), dot: null };
}

/** The open session's agent-native settings (#463), as the daemon last answered. */
function openSettings() {
  return view.mode === 'detail' && view.openSessionId ? store.settingsFor(view.openSessionId) : undefined;
}

function selectedRow() { return store.roster().find(s => s.id === view.openSessionId); }

const idleReturn = new DeckIdleReturn();
setInterval(() => {
  if (view.mode !== 'detail') { idleReturn.reset(); return; }
  const ev = layoutInput();
  const row = (ev.allSessions as ReturnType<typeof store.roster>).find(s => s.id === view.openSessionId);
  if (idleReturn.due(row, ev.state, !!view.picker || !!ev.requestId || !!(ev.options as unknown[])?.length
    || store.voiceState !== 'idle' || (store.voiceDeliverySessionId === row?.id && store.voiceDeliveryStatus === 'held'))) {
    store.cancelSettings();
    view = { mode: 'list', page: 0 };
    flog(TAG, 'idle detail returned to list');
    renderAll();
  }
}, 1000).unref();

let revealSequence = 0;
async function locateSelectedSession(): Promise<void> {
  const row = selectedRow();
  if (!row || !canRevealSession(row) || view.revealStatus === 'Locating…') return;
  const seq = ++revealSequence;
  const current = () => seq === revealSequence && view.mode === 'detail' && view.openSessionId === row.id;
  view.revealStatus = 'Locating…';
  renderAll();
  const status = await revealSession(row, current);
  if (current()) { view.revealStatus = status; renderAll(); }
}

function deckFor(animFrame: number, animated: boolean) {
  // showUsage pins the bottom-row keys left of the D200H clock widget to the
  // quota gauges — this surface has no encoder LCD to carry usage.
  return buildSessionDeck(
    layoutInput(),
    { ...view, decision: store.decisionFor(view.openSessionId), panelMode, panelBadge, panelAppearance, agentKeys: connectorKeys(), canReveal: canRevealSession(selectedRow()), claudeWeeklyMode, zaiPairMode, animFrame, animated, showUsage: true, voiceState: store.voiceState, voiceDeliveryStatus:store.voiceDeliveryStatus, voiceDeliverySessionId:store.voiceDeliverySessionId, settings: openSettings(), sessionOrder },
    positions(),
  );
}

let lastDeckSig = '';
/** Question the open detail view was last rendered for — a change resets paging. */
let lastOpenQuestion = '';

// Host display asleep. The D200H has no brightness command exposed through the
// Studio SDK, so "dark" has to be pixels: push a black icon to every key and
// stop rendering until wake. Mirrors the Stream Deck plugin's dimAllActions().
const BLACK_KEY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" fill="#000"/></svg>';
let displayDimmed = false;

function dimAllKeys(): void {
  // Drop queued loops — a GIF landing after the dim would relight the key. Wake
  // clears every cached signature, so they all re-queue then.
  animPending.clear();
  const dataUri = `data:image/png;base64,${svgToBase64Png(BLACK_KEY_SVG)}`;
  for (const inst of keys.activeInstances()) {
    // Clear lastSig so the wake repaint is not swallowed by the per-key dedup.
    inst.lastSig = '';
    pushQueue.set(inst.context, { dataUri, isGif: false });
  }
  lastDeckSig = '';
  if (keys.size > 0) ensureDrainer();
}

// ---- Background GIF encoding ----
// Encoding runs on the same thread that services Ulanzi Studio's socket, so it
// must never sit in the render path: a synchronous multi-frame encode is what made
// BACK feel unresponsive. Instead a changed key ships its static PNG immediately
// and joins this queue, which encodes one tile at a time and upgrades the key when
// the GIF is ready.
const animPending = new Set<string>(); // contexts awaiting a GIF
let animDraining = false;
// Bumped on every state change; the frame decks memo keys off it, so the 24 decks
// are rebuilt at most once per change no matter how many keys ask for them.
let deckVersion = 0;
let frameDeckMemo: { version: number; decks: ReturnType<typeof deckFor>[] } | null = null;

function frameDecks(): ReturnType<typeof deckFor>[] {
  if (frameDeckMemo?.version !== deckVersion) {
    frameDeckMemo = {
      version: deckVersion,
      decks: Array.from({ length: ANIM_FRAMES }, (_, i) => deckFor(animFrameAt(i), true)),
    };
  }
  return frameDeckMemo.decks;
}

async function drainAnimQueue(): Promise<void> {
  if (animDraining) return; // the running loop picks up whatever gets queued
  animDraining = true;
  try {
    while (animPending.size > 0) {
      if (displayDimmed) break;
      const context: string = animPending.values().next().value!;
      animPending.delete(context);
      const inst = keys.get(context);
      if (!inst || !inst.active) continue;
      // Rotate this key's start point into the cycle so neighbouring buttons do
      // not orbit as one block. The decks are an even sample of a full cycle, so
      // the rotation is a pure phase shift — no extra frames are rendered.
      const order = frameOrderFor(inst.key);
      const frames = order.map((f) => frameDecks()[f].get(inst.key)?.svg);
      if (frames.some((f) => !f)) continue;
      // This key's OWN first frame identifies its whole loop: every other frame is
      // a deterministic function of the same session state and the same rotation.
      // It must be read through `order[0]`, never deck 0 — see frameOrderFor.
      const cacheKey = frames[0]!;
      const decision = DecisionKeys.binding(frameDecks()[order[0]].get(inst.key)?.action);
      // Abandon only when THIS tile changed, not on any deck change at all. Most
      // renders during a live turn move some other key (a tool name, another
      // session's state) and leave this tile's pixels identical, so keying the
      // abort on `deckVersion` alone would restart the encode over and over and
      // an animation could never finish while anything else was busy.
      const tileChanged = () => {
        const current = frameDecks()[order[0]].get(inst.key);
        return current?.svg !== cacheKey || DecisionKeys.binding(current?.action) !== decision;
      };
      let gif = gifCache.get(cacheKey);
      const cached = gif !== undefined;
      const startedAt = Date.now();
      if (gif === undefined) {
        const encoded = await framesToGifBase64(
          { frames: frames as string[], delayMs: ANIM_DELAY_MS },
          GIF_ICON_SIZE,
          { get cancelled() { return tileChanged(); } },
        );
        if (tileChanged()) { animPending.add(context); continue; }
        if (!encoded) continue; // encode failed — the static PNG already on the key stands
        cacheGif(cacheKey, encoded);
        gif = encoded;
      }
      // The one line that tells a hardware session whether animation actually
      // landed: without it a key stuck on its static PNG is indistinguishable
      // from a key whose loop is playing.
      dlog(TAG, `gif ${inst.key} ${Math.round((gif.length * 3) / 4 / 1024)}KB `
        + (cached ? 'cached' : `encoded in ${Date.now() - startedAt}ms`));
      pushQueue.set(context, { dataUri: `data:image/gif;base64,${gif}`, isGif: true, decision });
      ensureDrainer();
    }
  } catch (err) {
    derr(TAG, `anim encode failed: ${err}`);
  } finally {
    animDraining = false;
  }
}

// A blank fallback tile is recorded as painted by the per-key signature, so a
// raster failure would otherwise leave that key blank until some unrelated
// change. Retry with backoff instead (#730).
const rasterRecovery = new RasterRecovery({
  failureCount: rasterFailureCount,
  ready: rasterReady,
  init: () => initRaster(),
  repaint: () => { if (displayDimmed) return; invalidateDeck(); scheduleRender(); },
  log: (m) => derr(TAG, m),
});

function renderAll(): void {
  if (displayDimmed) return;
  const failuresBefore = rasterRecovery.before();
  try {
    renderDeck();
  } finally {
    rasterRecovery.after(failuresBefore);
  }
}

function renderDeck(): void {
  const ev = layoutInput();

  // If the focused session vanished, drop back to the list.
  if (view.mode === 'detail' && view.openSessionId) {
    const sessions = (ev.allSessions as Array<{ id: string }>) ?? [];
    if (!sessions.some((s) => s.id === view.openSessionId)) view = { mode: 'list', page: 0 };
  }
  // A new question means a new option list, and page 2 of the old one is not
  // page 2 of the new one — carrying the page over shows the wrong options (or
  // an empty page). Only the question identity resets it; paging by hand stays.
  const openQuestion = view.mode === 'detail' ? selectedRow()?.promptInstanceId ?? ((ev.question as string) ?? '') : '';
  if (openQuestion !== lastOpenQuestion) {
    lastOpenQuestion = openQuestion;
    if (view.mode === 'detail' && (view.page ?? 0) !== 0) view = { ...view, page: 0 };
  }

  // Skip the rebuild+raster when neither the view nor the visible state changed.
  // voiceState is part of the signature: the VOICE tile is the only key that
  // changes on a voice_state event, and a sig that omits it swallows exactly
  // that repaint (the recurring deckSignature failure mode).
  const sig = deckViewSignature(
    ev,
    { ...view, decision: store.decisionFor(view.openSessionId), panelMode, panelBadge, panelAppearance, agentKeys: connectorKeys(), canReveal: canRevealSession(selectedRow()), claudeWeeklyMode, zaiPairMode, voiceState: store.voiceState, voiceDeliveryStatus:store.voiceDeliveryStatus, voiceDeliverySessionId:store.voiceDeliverySessionId, settings: openSettings(), sessionOrder },
    positions(),
    keys.layoutContexts(),
  );
  if (sig === lastDeckSig) return;
  lastDeckSig = sig;
  lastRenderAt = Date.now();

  deckVersion++;

  const staticDeck = deckFor(0, false);
  // Compare the animated frame 0 against a half-cycle frame: a tile animates iff
  // those differ. Comparing against the STATIC tile would be wrong — `animated`
  // changes the border markup on its own, so every state tile would look animated.
  const animBaseDeck = ANIMATE ? deckFor(0, true) : null;
  const probeDeck = ANIMATE ? deckFor(ANIM_PROBE_FRAME, true) : null;

  // Enqueue changed keys; the drainer paces them to the device (a few per tick).
  // Blasting 12–13 keys at once on a view switch overruns the device — Studio's
  // UI updates but the hardware drops most, leaving stale keys.
  let changed = 0;
  let queuedAnim = 0;
  // Inactive contexts (another page, or a key another context took) get no
  // push: their lastSig is cleared when they deactivate, so they repaint in
  // full the moment they come back.
  for (const inst of keys.activeInstances()) {
    try {
      const cell = staticDeck.get(inst.key);
      const staticSvg = cell?.svg ?? '';
      const animBase = animBaseDeck?.get(inst.key)?.svg ?? '';
      const animates = ANIMATE && !!cell && probeDeck!.get(inst.key)?.svg !== animBase;
      // A key that stopped animating must leave the queue, or a pending encode
      // would later overwrite its current static tile with a stale loop.
      if (!animates) animPending.delete(inst.context);
      const decision = DecisionKeys.binding(cell?.action);
      const sig = `${animates ? 'A' : 'S'}|${staticSvg}${decision ?? ''}`;
      if (sig === inst.lastSig) continue;
      inst.lastSig = sig;
      if (!cell) continue;
      // Full data URI — the device firmware needs the `data:` prefix to decode
      // (Studio's preview accepts bare base64, the hardware does not).
      const cachedGif = animates ? gifCache.get(animBase) : undefined;
      if (cachedGif !== undefined) {
        pushQueue.set(inst.context, { dataUri: `data:image/gif;base64,${cachedGif}`, isGif: true, decision });
      } else {
        // Static tile now, GIF when it is encoded — a view switch stays instant
        // even when several tiles need a loop built from scratch.
        pushQueue.set(inst.context, { dataUri: `data:image/png;base64,${svgToBase64Png(staticSvg)}`, isGif: false, decision });
        if (animates) { animPending.add(inst.context); queuedAnim++; }
      }
      changed++;
    } catch (err) {
      derr(TAG, `render ${inst.key} failed: ${err}`);
    }
  }
  if (changed > 0) {
    dlog(TAG, `queue ${changed} key(s), ${queuedAnim} to animate (view=${view.mode})`);
    ensureDrainer();
  }
  if (animPending.size > 0) void drainAnimQueue();
}

// ---- Ulanzi Studio side ----
// The vendored SDK never reconnects its Studio socket; a supervisor mirrors the
// daemon link's wake-watchdog + backoff so the device recovers after sleep/wake
// (USB detach drops the Studio socket and it would otherwise stay dead forever).
// On re-open, force a full re-render: the keys we already know about may not be
// re-announced via onAdd, so invalidate every cached signature and re-push.
function resyncStudioBridge(): void {
  invalidateDeck();
  scheduleRender();
}
const studioSupervisor = new ReconnectSupervisor({
  // Studio's launch endpoint, read before the SDK's first connect consumes argv,
  // so a reconnect after a drop or wake targets the same port (#730).
  connect: studioConnector($UD, PLUGIN_UUID, readStudioEndpoint(process.argv)),
  backoffMs: RECONNECT_BACKOFF_MS,
  onReconnect: resyncStudioBridge,
  log: (m) => dlog(TAG, m),
});
// Register handlers BEFORE the first connect so the initial open isn't missed.
$UD.onSendToPlugin(m => {
  if (!panelSupported || !m.context) return;
  const payload = m.payload as { event?: string; panel?: unknown; connectors?: unknown; id?: unknown; displayed?: unknown } | undefined;
  if (payload?.event === 'runSavedAgent') {
    void runFromInspector('ulanzi', payload.id, payload.displayed).then(status =>
      $UD.sendToPropertyInspector({ event: 'agentStatus', status }, m.context)).catch(() => {});
    return;
  }
  if (payload?.event === 'checkAgents') {
    void checkAgents().then(status => $UD.sendToPropertyInspector({ event: 'agentStatus', status }, m.context)).catch(() => {});
    return;
  }
  if (payload?.event === 'tryPanel') {
    launchPanel('menu');
    return;
  }
  if (payload?.event !== 'getPanel' && payload?.event !== 'setPanel' && payload?.event !== 'setConnectors') return;
  try {
    const panel = payload.event === 'setPanel' ? savePanel(payload.panel) : loadPanel();
    const connectors = payload.event === 'setConnectors' ? saveConnectors(payload.connectors) : loadConnectors();
    $UD.sendToPropertyInspector({ event: 'panel', panel, connectors }, m.context);
  } catch {
    $UD.sendToPropertyInspector({ event: 'panelError' }, m.context);
  }
});
$UD.onDidReceiveGlobalSettings((m) => {
  const settings = m.settings ?? m.param;
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
  savedSettings = settings as Record<string, unknown>;
  if (!weeklyModeTouched && isClaudeWeeklyMode(savedSettings.claudeWeeklyMode)) {
    claudeWeeklyMode = savedSettings.claudeWeeklyMode;
    scheduleRender();
  }
  if (!zaiModeTouched && isZaiPairMode(savedSettings.zaiPairMode)) {
    zaiPairMode = savedSettings.zaiPairMode;
    scheduleRender();
  }
});
$UD.onConnected(() => { dinfo(TAG, 'Ulanzi Studio bridge connected'); studioSupervisor.noteOpen(); $UD.getGlobalSettings(); });
$UD.onClose(() => { dlog(TAG, 'Ulanzi Studio bridge closed'); cancelActiveHold('studio socket closed'); studioSupervisor.noteClosed(); });
$UD.onError((e) => { derr(TAG, `Ulanzi bridge error: ${e}`); studioSupervisor.noteClosed(); });
studioSupervisor.start();

/** A context lost its key (cleared, deactivated, or displaced by another). */
function contextLeft(context: string, why: string): void {
  decisionKeys.clear(context);
  panelPress.cancel(context);
  animPending.delete(context);
  pushQueue.delete(context);
  // A key that disappears mid-hold (page change, profile switch) would
  // otherwise leave the daemon capturing until its 30s cap.
  const dispatch = voiceHold.disappear(context);
  if (!dispatch) return;
  const cmd = voiceCommandForAction(dispatch.action, dispatch.sessionId);
  if (cmd) { dlog(TAG, `voice hold cancelled (${why})`); daemon.send({ ...cmd }); }
}

$UD.onAdd((m: UlanziMessage) => {
  flog('RAW', 'onAdd', m);
  const displaced = keys.add(m.context, m.key, m.active !== false);
  for (const ctx of displaced) contextLeft(ctx, 'key replaced');
  dlog(TAG, `add key ${m.key}${displaced.length ? ` (took it from ${displaced.length} other context(s))` : ''}`);
  invalidateDeck();
  scheduleRender(); // coalesce the burst of per-key onAdd at startup
});

$UD.onSetActive((m: UlanziMessage) => {
  flog('RAW', 'setactive', m);
  const active = m.active === true;
  const displaced = keys.setActive(m.context, m.key, active);
  if (!active) contextLeft(m.context, 'key inactive');
  for (const ctx of displaced) contextLeft(ctx, 'key replaced');
  dlog(TAG, `setactive ${m.key} ${active}`);
  invalidateDeck();
  scheduleRender();
});

$UD.onClear((m: UlanziMessage) => {
  flog('RAW', 'clear', m);
  const param = m.param as unknown;
  const items = Array.isArray(param) ? (param as Array<{ context: string }>) : [];
  keys.clear(items.map((it) => it.context));
  for (const it of items) contextLeft(it.context, 'key removed');
  // Removing a key can hand its position back to a context that was waiting on
  // it, and always changes what the remaining keys lay out: repaint, and do not
  // let an unchanged-looking signature swallow it.
  invalidateDeck();
  scheduleRender();
});

/** One hold at a time, shared with the Stream Deck key's semantics. */
const voiceHold = new VoicePttHold();

/**
 * End a hold whose key release can no longer reach us.
 *
 * The capture's whole lifetime is the keydown/keyUp pair, so anything that can
 * eat the release — Studio's socket dropping, the daemon link flapping — would
 * otherwise leave the daemon recording to its 30s cap and then delivering 30s
 * of room noise into the user's session as a prompt.
 */
function cancelActiveHold(why: string): void {
  panelPress.clear();
  const dispatch = voiceHold.cancelActive();
  if (!dispatch) return;
  const cmd = voiceCommandForAction(dispatch.action, dispatch.sessionId);
  dlog(TAG, `voice hold cancelled (${why})`);
  if (cmd) daemon.send({ ...cmd });
}

/**
 * A press proves its context is on screen. An unknown or inactive context is
 * (re)activated and the deck repainted before anything is dispatched — the old
 * layout was computed without it, so acting on it would act on a stale cell.
 * Returns false when the press must not be acted on.
 */
function claimPressedKey(m: UlanziMessage, phase: string): boolean {
  const inst = keys.get(m.context);
  if (inst?.active) return true;
  flog(TAG, `${phase}: ${inst ? 'inactive' : 'unknown'} context ${m.context} (key=${m.key}) — activating`);
  const displaced = keys.setActive(m.context, m.key, true);
  for (const ctx of displaced) contextLeft(ctx, 'key replaced');
  invalidateDeck();
  renderAll();
  return false;
}

function onPress(m: UlanziMessage): void {
  flog('RAW', 'press', m);
  if (!claimPressedKey(m, 'press') || panelPress.pending(m.context)) return;
  idleReturn.reset();
  const inst = keys.get(m.context)!;
  const known = positions().sort();
  flog(TAG, `press key=${inst.key} view=${view.mode} positions=[${known.join(',')}]`);
  // VOICE is hold-to-talk, driven by the keydown/keyUp pair below. `run` fires
  // for the same physical press, so it must not also fire the capture.
  const action = deckFor(0, false).get(inst.key)?.action;
  if (!decisionKeys.matches(m.context, action)) return;
  if (action?.kind === 'command' && action.command.type === 'voice') { flog(TAG, `press ${inst.key} → voice (held, run ignored)`); return; }
  if (!action) { dlog(TAG, `press ${inst.key} (inert)`); return; }
  switch (action.kind) {
    case 'open-panel':
      if (!panelPress.acceptsRun(m.context) || displayDimmed || pushQueue.has(m.context)) return;
      if (inst.lastSig?.slice(2) !== deckFor(0, false).get(inst.key)?.svg) return;
      void launchPanel(panelGesture(action.agent?.badge ?? panelBadge), action.agent, true); // Studio versions that emit run without keydown.
      break;
    case 'open-gateway':
      $UD.openUrl(`http://127.0.0.1:${OPENCLAW_GATEWAY_PORT}`);
      break;
    case 'locate':
      void locateSelectedSession();
      break;
    case 'open': {
      revealSequence++;
      store.prepareFocus(action.sessionId);
      view = { mode: 'detail', openSessionId: action.sessionId, page: 0 };
      daemon.send({ type: 'focus_session', sessionId: action.sessionId });
      renderAll();
      const row = selectedRow();
      if (row && canRevealSession(row) && !hasControllerInput(row) && !hasControllerAnswer(row)) void locateSelectedSession();
      break;
    }
    case 'back':
      revealSequence++;
      store.cancelSettings();
      view = { mode: 'list', page: 0 };
      renderAll();
      break;
    case 'weekly-mode':
      claudeWeeklyMode = nextClaudeWeeklyMode(claudeWeeklyMode);
      weeklyModeTouched = true;
      savedSettings = { ...savedSettings, claudeWeeklyMode };
      $UD.setGlobalSettings(savedSettings);
      renderAll();
      break;
    case 'zai-mode':
      zaiPairMode = nextZaiPairMode(zaiPairMode);
      zaiModeTouched = true;
      savedSettings = { ...savedSettings, zaiPairMode };
      $UD.setGlobalSettings(savedSettings);
      renderAll();
      break;
    case 'page':
      view = { ...view, page: (view.page ?? 0) + action.delta };
      renderAll();
      break;
    // Agent-native setting picker (#463): opening asks the daemon for the
    // agent's own values; a choice stays open until its matching acknowledgement.
    case 'picker-open':
      view = { ...view, picker: action.key, page: 0 };
      if (view.openSessionId) daemon.send({ ...store.beginSettingsQuery(view.openSessionId) });
      renderAll();
      break;
    case 'picker-close':
      store.cancelSettings();
      view = { ...view, picker: undefined, page: 0 };
      renderAll();
      break;
    case 'setting-select': {
      const command = store.beginSettingMutation(action.sessionId, action.key, action.value);
      if (command) daemon.send({ ...command });
      renderAll();
      break;
    }
    case 'decision': {
      if (action.sessionId !== view.openSessionId || displayDimmed || pushQueue.has(m.context)) return;
      const command = store.beginDecision(action, randomUUID());
      if (command) {
        daemon.send({ ...command });
        renderAll();
      }
      break;
    }
    case 'command':
      dlog(TAG, `press ${inst.key} → ${action.command.type}`);
      // Settings are local choices until the tracker binds their request and target.
      if (action.command.type === 'set_session_setting') break;
      daemon.send(action.command);
      // REVIEW must acknowledge the press instantly: flip the tile to
      // REVIEWING locally before the daemon's review_status/sessions_list
      // round trip (which can lag many seconds while a judge is busy).
      if (action.command.type === 'review_run') {
        const sid = (action.command as { sessionId?: string }).sessionId;
        if (sid) { store.markReviewPending(sid); renderAll(); }
      }
      break;
    case 'launch':
      // Daemon down → there's no WS to send to; open the companion app instead.
      dlog(TAG, `press ${inst.key} → launch companion app`);
      void launchCompanionApp().catch((e) => derr(TAG, `launch failed: ${e}`));
      break;
  }
}
// IMPORTANT: the device fires BOTH `keydown` AND `run` for one physical press
// (~2ms apart, measured on hardware). Handle ONLY `run` (the SDK's documented
// main trigger) so a single press is a single action — wiring both double-fires
// and cancels out (open→back).
//
// VOICE and the panel use the down/up pair. A capture ends when the user
// lets go, which `run` cannot express. The device does deliver a truthful
// keydown/keyUp pair (measured: down 17:35:10.399, up 17:35:13.298 for a 2.9 s
// hold), so the VOICE key rides that pair and `run` skips it. This also
// takes the stop off the tile's state — the previous tap-toggle could only stop
// once `voice_state` had come back and repainted the key, so a user who simply
// held it, as they would on a Stream Deck, never stopped the capture at all.
$UD.onRun(onPress);
observeConnectors(keys => {
  desktopKeys = keys;
  daemon.setAssistants(deckAssistants(keys));
  lastDeckSig = '';
  scheduleRender();
});
observePanel('ulanzi', (value, badge, binding, appearance) => {
  panelAppearance = appearance;
  dotBinding = binding;
  panelBadge = badge;
  panelMode = value.mode;
  lastDeckSig = '';
  scheduleRender();
});

$UD.onKeyDown((m: UlanziMessage) => {
  // Recover an unknown context the same way `run` does. keydown precedes `run`
  // by ~2ms, so without this the first press after a re-add would be lost
  // entirely: keydown ignored, `run` registers the key and then skips it as a
  // VOICE tile, keyUp finds no hold.
  if (!keys.get(m.context)?.active) claimPressedKey(m, 'keydown');
  decisionKeys.down(m.context);
  const inst = keys.get(m.context);
  const cell = inst && deckFor(0, false).get(inst.key);
  const action = cell?.action;
  if (action?.kind === 'open-panel') {
    // Do not turn a stale or still-queued image into a submission. Consume
    // the key pair even when it is rejected, including any Studio run echo.
    const ready = inst && cell && !displayDimmed && !pushQueue.has(m.context) && inst.lastSig?.slice(2) === cell.svg;
    panelPress.begin(m.context, ready ? (action.agent?.badge ?? panelBadge) : 'WAIT', Date.now(), agentBinding(action.agent, dotBinding));
    return;
  }
  const sessionId = action?.kind === 'command' && action.command.type === 'voice'
    ? (action.command as { sessionId?: string }).sessionId ?? '' : undefined;
  if (sessionId === undefined || !decisionKeys.matches(m.context, action)) { flog('RAW', 'keydown(ignored)', m.key); return; }
  idleReturn.reset();
  voiceHold.begin(m.context, sessionId || undefined);
  const cmd = voiceCommandForAction('voice-ptt-begin', sessionId || undefined);
  if (cmd) { dlog(TAG, `voice hold begin on ${inst!.key}`); daemon.send({ ...cmd }); }
});

$UD.onKeyUp((m: UlanziMessage) => {
  decisionKeys.up(m.context);
  if (panelPress.pending(m.context)) {
    const inst = keys.get(m.context);
    const cell = inst?.active && deckFor(0, false).get(inst.key)?.action;
    if (!cell || cell.kind !== 'open-panel') { panelPress.cancel(m.context); return; }
    launchPanel(panelPress.release(m.context, Date.now(), agentBinding(cell.agent, dotBinding)), cell.agent);
    return;
  }
  const dispatch = voiceHold.release(m.context);
  if (!dispatch) { flog('RAW', 'keyUp(ignored)', m.key); return; }
  const cmd = voiceCommandForAction(dispatch.action, dispatch.sessionId);
  if (cmd) { dlog(TAG, `voice hold ${dispatch.action}`); daemon.send({ ...cmd }); }
});


// ---- AgentDeck daemon side ----
let voiceErrorResetTimer: ReturnType<typeof setTimeout> | null = null;
daemon.on('event', (ev) => {
  // The daemon parks on 'error' after a failed capture; without a local
  // reset the VOICE tile would read "no speech" until the next dictation.
  if ((ev as { type?: string }).type === 'voice_state') {
    if (voiceErrorResetTimer) { clearTimeout(voiceErrorResetTimer); voiceErrorResetTimer = null; }
    if ((ev as { state?: string }).state === 'error') {
      voiceErrorResetTimer = setTimeout(() => {
        voiceErrorResetTimer = null;
        store.voiceState = 'idle';
        scheduleRender();
      }, 3000);
    }
  }
  if ((ev as { type?: string }).type === 'display_state') {
    const e = ev as { displayOn?: boolean; dim?: { enabled?: boolean } };
    // `dim.enabled === false` means the user asked us to leave hardware lit.
    const shouldDim = e.displayOn === false && e.dim?.enabled !== false;
    if (shouldDim && !displayDimmed) {
      displayDimmed = true;
      dimAllKeys();
    } else if (!shouldDim && displayDimmed) {
      displayDimmed = false;
      scheduleRender();
    }
    return;
  }
  const pending = ev.type === 'session_settings' && view.openSessionId ? store.settingsFor(view.openSessionId)?.pending : undefined;
  if (store.apply(ev)) {
    if (ev.type === 'sessions_list') {
      observedKeys = taskKeys(ev.externalTasks);
      sessionOrder = stickyOrder.update(store.roster());
    }
    if (ev.type === 'session_settings') view = settingsPickerAfterResponse(view, ev, pending);
    scheduleRender();
  }
});
store.onSettingsChanged = () => scheduleRender();
daemon.on('connected', () => {
  dinfo(TAG, 'daemon connected');
  store.setConnected(true);
  // Pull fresh quota immediately so the pinned 5H/7D gauges aren't blank until
  // the next session IDLE transition triggers a usage fetch on the daemon.
  daemon.send({ type: 'query_usage' });
  scheduleRender();
});
daemon.on('disconnected', () => { dlog(TAG, 'daemon disconnected'); observedKeys = []; cancelActiveHold('daemon disconnected'); store.setConnected(false); view = { mode: 'list', page: 0 }; scheduleRender(); });
daemon.start();

dinfo(TAG, 'AgentDeck Ulanzi plugin started');
