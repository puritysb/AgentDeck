import { PixooBakedRenderer } from './pixoo-baked.js';
import { PIXOO_LOOP_POLICY as LOOP_POLICY } from './pixoo-loop-policy.generated.js';
import { paintDotPixels, TERRARIUM_RULES, DOT_HABITAT_RULES, DOT_APPEARANCE_RULES, type DotDeckSnapshot } from '@agentdeck/shared';
/**
 * Pixoo64 Bridge — safe adaptive HTTP animation driver.
 *
 * Active states advance through moving single frames every 2.5s by default.
 * `animation: "tide"` is the Pixoo-native scene (pixoo-tide.ts): one closed 6-frame
 * loop the device plays itself, uploaded only when something visible changed and
 * otherwise verified with two tiny queries instead of re-uploaded, because every
 * upload makes the panel show its loading hourglass.
 *
 * A device-side looping animation is OPT-IN per device (`animation: "loop"`):
 * the 2026-06/07 multi-frame failures (HTTP and ICMP loss right after the
 * request) were measured with every frame concatenated into one oversized
 * `PicData`; the loop path now uses the documented one-frame-per-request
 * upload (pixoo-client `buildSendHttpGifCommands`). The bounded 14-frame path
 * has local hardware acceptance; it stays off unless the owner enables it, and
 * a failed loop upload drops that device back to single frames for a
 * cooldown. State latency is controlled separately from the motion cadence.
 */

import { MatrixExpression, deskSignal, dotDeckPresentation, matrixState, type MatrixBroadcast } from '@agentdeck/shared';
import { matrixSky } from '../display-atmosphere.js';
import { renderMatrixScene } from './matrix-art.js';
import { paintAssistantTiles, readAssistantTiles, visibleTiles, type AssistantTile } from './assistant-tiles.js';
import type { BridgeEvent, StateUpdateEvent, UsageEvent } from '../types.js';
import type { SessionInfo, SessionsListEvent } from '@agentdeck/shared/protocol';
import { DISPLAY_FORWARDED_EVENTS } from '@agentdeck/shared/protocol';
import {
  deriveSubagentActivity,
  type SubagentActivityBySession,
  type TimelineEntry,
} from '@agentdeck/shared';
import { pushFrame, pushFrames, setBrightness, clearText, getDeviceBackoffStatus, switchToCustomChannel, onDeviceStatusChange, stopProbeTimer, checkDeviceContent } from './pixoo-client.js';
import { renderFrame, renderDisconnectedFrame, formatResetDetailed, PIXOO_LOOP, getUsageProviderCount } from './pixoo-renderer.js';
import { renderTideFrame, renderTideLoop, TIDE_LOOP, tideSignature, tideDecision, TIDE_POLICY, type TideUploadRecord } from './pixoo-tide.js';
import { isToolEventRow } from '../board-timeline-entry.js';
import { debug } from '../logger.js';

const TAG = 'Pixoo';
const bakedRenderer = new PixooBakedRenderer();

// ===== Configuration =====

export interface PixooDevice {
  ip: string;
  name?: string;
  brightness?: number; // 0-100, default 100
  /** Motion. Default `single-frame`; `loop` bakes the aquarium into a device-side loop; `tide` is the Pixoo-native scene (always a loop). */
  animation?: 'single-frame' | 'loop' | 'tide';
}

// ===== Internal State =====

let devices: PixooDevice[] = [];
let streamTimer: ReturnType<typeof setInterval> | null = null;
let lastPushTime = 0;
let pushing = false; // guard against overlapping pushes
let lastStateHash = '';
const deviceLastBakedSignature = new Map<string,string>();
const deviceLastPushTime = new Map<string, number>();
const deviceLoopCooldownUntil = new Map<string, number>();
const deviceTideUploaded = new Map<string, TideUploadRecord>();
const deviceTideRetryAt = new Map<string, number>();

// Cached latest events
let skyStamp = '';
export function setMatrixSky(next: string): void {
  if (next === skyStamp) return;
  skyStamp = next;
  deviceLastBakedSignature.clear();
  deviceTideUploaded.clear();
}

let lastStateEvent: StateUpdateEvent | null = null;
let lastUsageEvent: UsageEvent | null = null;
const matrixExpression = new MatrixExpression();
let lastSessions: SessionInfo[] | null = null;
let lastDot: DotDeckSnapshot | null = null;
// LAN and BLE have independent subscriptions. Both replace the whole snapshot.
let pixooTiles: AssistantTile[] = [];
let matrixTiles: AssistantTile[] = [];
let matrixGatewayError = false;
let lastTimelineEntries: TimelineEntry[] = [];

// Display sleep state — when Mac display is off, dim Pixoo and pause stream
let displayDimmed = false;
let displayDimmedBrightness = 0;
let displayEpoch = 0;
let lastDisplayDimSignature = '';

// Frame listeners for SSE streaming
let frameListeners: Array<(frame: Uint8Array) => void> = [];
let previewTimer: ReturnType<typeof setInterval> | null = null;
let previewFps = 10; // Adjustable 1–10 FPS for /pixoo live preview

const STATE_CHECK_INTERVAL_MS = 500;
export const PIXOO_PUSH_POLICY = {
  stateChangeFloorMs: LOOP_POLICY.stateChangeFloorMs,
  idleRefreshMs: LOOP_POLICY.idleRefreshMs,
  activeFrameRefreshMs: LOOP_POLICY.activeFrameRefreshMs,
  loopRefreshMs: LOOP_POLICY.loopRefreshMs,
  loopStateChangeFloorMs: LOOP_POLICY.loopStateChangeFloorMs,
  loopFailureCooldownMs: LOOP_POLICY.loopFailureCooldownMs,
} as const;
export type PixooPushMode = 'single-frame' | 'loop' | 'idle' | 'tide';

export function resolvePixooPushMode(active: boolean, loopEnabled = false, tideEnabled = false): PixooPushMode {
  // Tide is the whole scene, idle or busy: the loop plays on the device for free.
  if (tideEnabled) return 'tide';
  if (!active) return 'idle';
  return loopEnabled ? 'loop' : 'single-frame';
}

export function pixooPushIntervalMs(stateChanged: boolean, mode: PixooPushMode): number {
  // 'tide' never reaches here: its cadence is `tideDecision` (pixoo-tide.ts).
  if (mode === 'loop') {
    return stateChanged ? PIXOO_PUSH_POLICY.loopStateChangeFloorMs : PIXOO_PUSH_POLICY.loopRefreshMs;
  }
  if (stateChanged) return PIXOO_PUSH_POLICY.stateChangeFloorMs;
  if (mode === 'single-frame') return PIXOO_PUSH_POLICY.activeFrameRefreshMs;
  return PIXOO_PUSH_POLICY.idleRefreshMs;
}

/** Whether `dev` may use the baked loop right now (opt-in and not cooling down). */
export function pixooLoopEnabled(dev: PixooDevice, now: number, cooldownUntil = 0): boolean {
  return dev.animation === 'loop' && now >= cooldownUntil;
}

/** Whether `dev` runs the tide scene. A failed upload never changes this: tide backs off its own uploads (`deviceTideRetryAt`) instead of falling back to single frames, because a one-frame upload after a multi-frame one tangled the panel's picture (2026-10-08). */
export function pixooTideEnabled(dev: PixooDevice): boolean {
  return dev.animation === 'tide';
}
const CHANNEL_REASSERT_MS = 30_000;     // Re-assert custom channel every 30s (fast recovery after reboots)
const DEFAULT_BRIGHTNESS = 100;

const FORWARDED_EVENTS = new Set([
  ...DISPLAY_FORWARDED_EVENTS,
  'timeline_event',
  'timeline_history',
]);

// Broadcast function injected by module for sending status notifications
let broadcastFn: ((event: BridgeEvent) => void) | null = null;

// ===== Public API =====

/** Set broadcast function for pushing Pixoo status events to WS clients. */
export function setPixooBroadcast(fn: (event: BridgeEvent) => void): void {
  broadcastFn = fn;
}

export function startPixooBridge(pixooDevices?: PixooDevice[]): void {
  displayEpoch++; bakedRenderer.clear(); deviceLastBakedSignature.clear();
  if (!pixooDevices || pixooDevices.length === 0) {
    debug(TAG, 'No Pixoo devices configured, skipping');
    return;
  }

  devices = pixooDevices;
  debug(TAG, `Starting with ${devices.length} device(s): ${devices.map(d => d.name || d.ip).join(', ')}`);

  // Switch to custom channel + set brightness (fire-and-forget, one-time only)
  // Do NOT repeat this call — it resets the HTTP GIF buffer, clearing the display.
  for (const dev of devices) {
    switchToCustomChannel(dev.ip).catch(() => {});
    setBrightness(dev.ip, dev.brightness ?? DEFAULT_BRIGHTNESS).catch(() => {});
  }

  // Wire device status change → WS notification
  onDeviceStatusChange((ip, online) => {
    const dev = devices.find(d => d.ip === ip);
    const name = dev?.name || 'Pixoo64';
    if (broadcastFn) {
      broadcastFn({
        type: 'device_status',
        device: 'pixoo',
        name,
        ip,
        online,
        message: online
          ? `${name} reconnected`
          : `${name} offline — power cycle may be needed`,
      } as any);
    }
    debug(TAG, online ? `${name} (${ip}) back online` : `${name} (${ip}) went offline`);
  });

  // Start state checking timer
  if (streamTimer) clearInterval(streamTimer);
  streamTimer = setInterval(doStateCheckAndPush, STATE_CHECK_INTERVAL_MS);

  const loopDevices = devices.filter(d => d.animation === 'loop').length;
  const tideDevices = devices.filter(d => d.animation === 'tide').length;
  debug(TAG, `Bridge started (2.5s active single-frame motion; ${loopDevices} device(s) opted into the baked loop, ${tideDevices} into tide)`);
}

/** Hot settings update: retain live subscriptions and never create a second timer. */
export function reloadPixooDevices(next: PixooDevice[]): void {
  const prior = devices;
  if (!streamTimer && next.length && !displayDimmed) { startPixooBridge(next); return; }
  displayEpoch++;
  devices = next;
  bakedRenderer.clear(); deviceLastBakedSignature.clear();
  deviceTideUploaded.clear(); deviceTideRetryAt.clear(); deviceLoopCooldownUntil.clear();
  for (const dev of next) {
    const old = prior.find(p => p.ip === dev.ip);
    if (!old) void switchToCustomChannel(dev.ip).catch(() => {});
    if (!old || old.brightness !== dev.brightness) void setBrightness(dev.ip, displayDimmed ? displayDimmedBrightness : dev.brightness ?? DEFAULT_BRIGHTNESS).catch(() => {});
  }
  if (!next.length && streamTimer) { clearInterval(streamTimer); streamTimer = null; stopProbeTimer(); }
  lastStateHash = '';
}

/** The daemon owns this subscription independently of the optional Pixoo LAN
 * module. BLE panels must work when there is no Pixoo64 or discovery is off. */
export function broadcastMatrix(event: BridgeEvent): void {
  const update = event as MatrixBroadcast;
  matrixExpression.ingest(update, Date.now());
  if (event.type === 'sessions_list') matrixTiles = readAssistantTiles((event as SessionsListEvent).assistants, (event as SessionsListEvent).externalTasks);
  else if (event.type === 'connection' && update.status === 'disconnected') {
    matrixTiles = [];
    matrixGatewayError = false;
  } else if (event.type === 'state_update' && typeof update.gatewayHasError === 'boolean') {
    matrixGatewayError = update.gatewayHasError;
  }
}

export function broadcastPixoo(event: BridgeEvent): void {
  if (!FORWARDED_EVENTS.has(event.type)) return;

  // Always cache state for live preview (even without Pixoo devices)
  switch (event.type) {
    case 'state_update':
      lastStateEvent = event as StateUpdateEvent;
      break;
    case 'usage_update':
      lastUsageEvent = event as UsageEvent;
      break;
    case 'sessions_list':
      lastSessions = (event as SessionsListEvent).sessions;
      lastDot = (event as SessionsListEvent).dot ?? null;
      pixooTiles = readAssistantTiles((event as SessionsListEvent).assistants, (event as SessionsListEvent).externalTasks);
      break;
    case 'timeline_event': {
      const entry = (event as { entry?: TimelineEntry }).entry;
      // Claude's opt-in tool rows carry nothing this panel reads, and two of
      // them per tool call, from any busy Claude session, push a subagent
      // dispatch row out of these 96 rows while its children still run.
      if (entry && !isToolEventRow(entry)) {
        const upsert = (event as { upsert?: boolean }).upsert === true;
        const index = upsert
          ? lastTimelineEntries.findIndex((item) =>
            item.ts === entry.ts && item.type === entry.type)
          : -1;
        if (index >= 0) lastTimelineEntries[index] = entry;
        else lastTimelineEntries.push(entry);
        lastTimelineEntries.sort((a, b) => a.ts - b.ts);
        if (lastTimelineEntries.length > LOOP_POLICY.maxTimelineEntries) {
          lastTimelineEntries.splice(0, lastTimelineEntries.length - LOOP_POLICY.maxTimelineEntries);
        }
      }
      break;
    }
    case 'timeline_history':
      lastTimelineEntries = ((event as { entries?: TimelineEntry[] }).entries ?? [])
        .filter((entry) => !isToolEventRow(entry))
        .sort((a, b) => a.ts - b.ts).slice(-LOOP_POLICY.maxTimelineEntries);
      break;
    case 'connection':
      if ((event as any).status === 'disconnected') {
        displayEpoch++; bakedRenderer.clear(); deviceLastBakedSignature.clear();
        lastStateEvent = null;
        lastSessions = null; lastDot = null; pixooTiles = [];
        lastUsageEvent = null;
        lastTimelineEntries = [];
      }
      break;
    case 'display_state': {
      const displayOn = (event as any).displayOn as boolean;
      const dim = (event as any).dim as Record<string, unknown> | undefined;
      const rawEnabled = dim?.enabled;
      const dimEnabled = typeof rawEnabled === 'boolean' ? rawEnabled : true;
      const dimMode = dim?.mode === 'min' ? 'min' : 'off';
      const rawLevel = dim?.level;
      const dimLevel = Math.max(1, Math.min(100, Math.round(typeof rawLevel === 'number' ? rawLevel : 10)));
      const signature = `${dimEnabled}|${dimMode}|${dimLevel}`;
      const willDim = !displayOn && dimEnabled;
      if (willDim !== displayDimmed || (willDim && signature !== lastDisplayDimSignature)) { displayEpoch++; bakedRenderer.clear(); deviceLastBakedSignature.clear(); }

      if (!displayOn && !dimEnabled) {
        if (displayDimmed) {
          displayDimmed = false;
          for (const dev of devices) {
            setBrightness(dev.ip, dev.brightness ?? DEFAULT_BRIGHTNESS).catch(() => {});
          }
          lastStateHash = '';
          if (!streamTimer && devices.length > 0) {
            streamTimer = setInterval(doStateCheckAndPush, STATE_CHECK_INTERVAL_MS);
            doStateCheckAndPush();
          }
        }
        debug(TAG, 'Display sleep — dim disabled, leaving Pixoo lit');
      } else if (!displayOn && (!displayDimmed || signature !== lastDisplayDimSignature)) {
        // Mac display off → dim Pixoo and pause stream
        const target = dimMode === 'min' ? dimLevel : 0;
        displayDimmedBrightness = target;
        displayDimmed = true;
        for (const dev of devices) {
          setBrightness(dev.ip, target).catch(() => {});
        }
        if (streamTimer) {
          clearInterval(streamTimer);
          streamTimer = null;
        }
        debug(TAG, `Display sleep — brightness ${target}, stream paused`);
      } else if (displayOn && displayDimmed) {
        // Mac display on → restore brightness and resume stream
        displayDimmed = false;
        for (const dev of devices) {
          setBrightness(dev.ip, dev.brightness ?? DEFAULT_BRIGHTNESS).catch(() => {});
        }
        // Resume stream after brief delay (let brightness restore first)
        setTimeout(() => {
          if (!displayDimmed && !streamTimer && devices.length > 0) {
            streamTimer = setInterval(doStateCheckAndPush, STATE_CHECK_INTERVAL_MS);
            lastStateHash = ''; // Force refresh
            doStateCheckAndPush(); // Immediate first sequence
          }
        }, 100);
        debug(TAG, 'Display wake — brightness restored, stream resumed');
      }
      lastDisplayDimSignature = signature;
      break;
    }
  }

  // Immediate push on major disconnections to feel snappy
  if (event.type === 'connection' && devices.length > 0) {
    if (!pushing) {
      lastStateHash = ''; // Force refresh
      doStateCheckAndPush();
    }
  }
}

export async function stopPixooBridge(): Promise<void> {
  displayEpoch++; bakedRenderer.clear(); deviceLastBakedSignature.clear();
  if (streamTimer) {
    clearInterval(streamTimer);
    streamTimer = null;
  }
  stopProbeTimer();

  // Push disconnected frame to all devices (best-effort, 2s cap)
  if (devices.length > 0) {
    const frame = renderDisconnectedFrame();
    await Promise.race([
      Promise.all(devices.map(dev => pushFrame(dev.ip, frame).catch(() => {}))),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]);
  }

  for (const dev of devices) {
    clearText(dev.ip).catch(() => {});
  }

  stopPreviewTimer();
  devices = [];
  lastStateEvent = null;
  lastUsageEvent = null;
  lastSessions = null; lastDot = null;
  pixooTiles = []; matrixTiles = []; matrixGatewayError = false;
  matrixExpression.reset();
  lastTimelineEntries = [];
  displayDimmed = false;
  lastDisplayDimSignature = '';
  broadcastFn = null;
  frameListeners = [];
  deviceLastPushTime.clear();
  deviceLoopCooldownUntil.clear();
  deviceTideUploaded.clear();
  deviceTideRetryAt.clear();
  debug(TAG, 'Bridge stopped');
}

/** Register a listener called whenever a new frame is rendered. */
export function onFrameRendered(listener: (frame: Uint8Array) => void): void {
  frameListeners.push(listener);
  startPreviewTimer();
}

/** Remove a frame listener. */
export function offFrameRendered(listener: (frame: Uint8Array) => void): void {
  frameListeners = frameListeners.filter(l => l !== listener);
  if (frameListeners.length === 0) stopPreviewTimer();
}

/**
 * Set the live preview frame rate (1–10 FPS).
 * Takes effect immediately by restarting the preview timer.
 */
export function setPreviewFps(fps: number): void {
  previewFps = Math.max(1, Math.min(10, Math.round(fps)));
  if (frameListeners.length > 0) {
    stopPreviewTimer();
    startPreviewTimer();
  }
  debug(TAG, `Preview FPS set to ${previewFps}`);
}

/** Get current preview FPS setting. */
export function getPreviewFps(): number {
  return previewFps;
}

export function pixooDeviceCount(): number {
  return devices.length;
}

/** Same live projection for the daemon health API and Settings consumers. */
export function getPixooModuleHealth() {
  const details = getPixooDeviceDetails();
  return {
    configuredDeviceCount: devices.length,
    deviceIps: details.map(d => d.ip),
    hasFrame: true, // previews are generated on demand; do not render in a health probe
    displayDimmed,
    devices: details.map(d => ({ ip: d.ip, name: d.name, online: !d.backedOff,
      failures: d.failures, backedOff: d.backedOff })),
  };
}

export function getPixooDeviceDetails(): Array<{
  ip: string;
  name: string;
  backedOff: boolean;
  failures: number;
  nextProbeMs: number;
  lastPushAgo: number;
  animationMode: PixooPushMode;
}> {
  return devices.map(dev => {
    const backoff = getDeviceBackoffStatus(dev.ip);
    return {
      ip: dev.ip,
      name: dev.name || 'Pixoo64',
      backedOff: backoff.backedOff,
      failures: backoff.failures,
      nextProbeMs: backoff.nextProbeMs,
      lastPushAgo: lastPushTime > 0 ? Date.now() - lastPushTime : -1,
      animationMode: resolvePixooPushMode(
        isAnimationActive(),
        pixooLoopEnabled(dev, Date.now(), deviceLoopCooldownUntil.get(dev.ip)),
        pixooTideEnabled(dev),
      ),
    };
  });
}

// ===== Internal =====

/**
 * Compute a hash string representing the variables influencing the visual state of the aquarium.
 */
function calculateStateHash(): string {
  const stateStr = lastStateEvent?.state ?? 'disconnected';
  const gatewayConnected = lastStateEvent?.gatewayConnected ?? false;
  const gatewayHasError = lastStateEvent?.gatewayHasError ?? false;

  const r5 = lastUsageEvent ? formatResetDetailed(lastUsageEvent.fiveHourResetsAt) : '';
  const r7 = lastUsageEvent ? formatResetDetailed(lastUsageEvent.sevenDayResetsAt) : '';
  const u5 = lastUsageEvent?.fiveHourPercent != null ? Math.floor(lastUsageEvent.fiveHourPercent) : -1;
  const u7 = lastUsageEvent?.sevenDayPercent != null ? Math.floor(lastUsageEvent.sevenDayPercent) : -1;
  const cx1 = lastUsageEvent?.codexRateLimits?.primary?.usedPercent != null
    ? Math.floor(lastUsageEvent.codexRateLimits.primary.usedPercent) : -1;
  const cx2 = lastUsageEvent?.codexRateLimits?.secondary?.usedPercent != null
    ? Math.floor(lastUsageEvent.codexRateLimits.secondary.usedPercent) : -1;
  const cxStale = `${lastUsageEvent?.codexRateLimits?.primary?.stale === true}|${lastUsageEvent?.codexRateLimits?.secondary?.stale === true}`;
  const uStale = lastUsageEvent?.usageStale ?? false;

  const sessionInfo = lastSessions
    ? lastSessions.map(s => `${s.id}:${s.agentType}:${s.state}:${s.backgroundTaskCount ?? "?"}`).join(',')
    : '';
  const subagentInfo = Object.entries(currentSubagentActivity())
    .map(([sessionId, activity]) =>
      `${sessionId}:${activity.activeCount}:${activity.lastCompletedAt ?? 0}`)
    .sort()
    .join(',');

  return `${stateStr}|${gatewayConnected}|${gatewayHasError}|${r5}|${r7}|${u5}|${u7}|${cx1}|${cx2}|${cxStale}|${uStale}|${sessionInfo}|${subagentInfo}|${displayDimmed}`;
}

function isAnimationActive(): boolean {
  const state = lastStateEvent?.state ?? 'disconnected';
  if (state === 'processing' || state.startsWith('awaiting')) return true;
  if (Object.values(currentSubagentActivity()).some((activity) => activity.activeCount > 0)) {
    return true;
  }
  return lastSessions?.some(s => s.alive && (s.state === 'processing' || s.state?.startsWith('awaiting'))) ?? false;
}

/** Keep passive tiles out of the way of tasks, CI, failures and fresh results. */
function quietPixooTiles(now: number): AssistantTile[] {
  if (!pixooTiles.length || !lastSessions || lastStateEvent?.gatewayHasError ||
      matrixState(lastStateEvent?.state) !== 'idle' || isAnimationActive() ||
      deskSignal(lastSessions, lastTimelineEntries, now).kind !== 'idle' ||
      lastSessions.some(s => s.alive && (s.waitingOn?.agentWaiting || s.subagents?.active || s.backgroundTaskCount))) return [];
  if (lastDot?.configured && ['WORKING', 'NEEDS YOU', 'COMPLETED', 'FAILED'].includes(dotDeckPresentation(lastDot, now).label)) return [];
  return visibleTiles(pixooTiles, 64, now);
}

function finishPixooFrame(frame: Uint8Array, now: number): Uint8Array {
  return matrixSky(paintAssistantTiles(frame, 64, quietPixooTiles(now), now), 64, skyStamp);
}

/** @internal Exported for testing only */
export function currentSubagentActivity(now = Date.now()): SubagentActivityBySession {
  return deriveSubagentActivity(lastTimelineEntries, { now });
}

/**
 * State Check and Push tick using per-device adaptive modes.
 */
function doStateCheckAndPush(): void {
  if (devices.length === 0) return;
  if (pushing) return;
  if (displayDimmed) return;

  const now = Date.now();
  // Include only visible pixels so a hidden assistant cannot trigger uploads.
  const tiles = quietPixooTiles(now).map(t => t.signature).join('|');
  const currentHash = calculateStateHash() + tiles;
  const stateChanged = currentHash !== lastStateHash;
  const active = isAnimationActive();
  const bakedSignature = devices.some(d => d.animation === 'loop')
    ? (bakedRenderer.signature({ state: lastStateEvent, usage: lastUsageEvent, sessions: lastSessions, nowMs: now, subagents: currentSubagentActivity(now) }) ?? 'invalid-baked-input') + tiles : '';
  const tideSig = devices.some(pixooTideEnabled)
    ? tideSignature(lastStateEvent, lastUsageEvent, lastSessions, lastDot, now) : null;
  if (tideSig) tideSig.scene += tiles;
  const due = devices.flatMap(dev => {
    if (tideSig && pixooTideEnabled(dev)) {
      const decision = tideDecision(
        tideSig, deviceTideUploaded.get(dev.ip),
        deviceLastPushTime.get(dev.ip) ?? 0, deviceTideRetryAt.get(dev.ip) ?? 0, now,
      );
      return decision === 'wait' ? [] : [{ dev, mode: 'tide' as PixooPushMode, decision }];
    }
    const cooldown = deviceLoopCooldownUntil.get(dev.ip);
    const mode = resolvePixooPushMode(active, pixooLoopEnabled(dev, now, cooldown), false);
    const elapsed = now - (deviceLastPushTime.get(dev.ip) ?? 0);
    const changed = dev.animation === 'loop' ? bakedSignature !== deviceLastBakedSignature.get(dev.ip) : stateChanged;
    return elapsed >= pixooPushIntervalMs(changed, mode) ? [{ dev, mode, decision: 'upload' as const }] : [];
  });
  if (due.length === 0) return;

  pushing = true;
  lastStateHash = currentHash;

  try {
    const ts = new Date().toISOString().slice(11, 19);
    debug('Pixoo', `${ts} pushing to ${due.length} dev(s) (changed=${stateChanged}, active=${active})`);

    const promises = due.map(async ({ dev, mode, decision }) => {
      // Rate-limit attempts as well as successes. This prevents a failed
      // endpoint from being retried on every 500 ms scheduler tick.
      deviceLastPushTime.set(dev.ip, Date.now());
      if (dev.animation === 'loop') deviceLastBakedSignature.set(dev.ip, bakedSignature);
      try {
        if (mode === 'tide' && decision === 'verify') {
          // Nothing worth showing changed: do not re-upload (the panel shows a
          // loading hourglass for every upload). Only a device that no longer
          // shows our loop gets it again; `unknown` retains and asks again later.
          const content = await checkDeviceContent(dev.ip);
          debug('Pixoo', `${ts}   → ${dev.ip}: verify ${content} (tide)`);
          if (content !== 'stale') return;
        }
        const frames = mode === 'tide'
          ? renderTideLoop(lastStateEvent, lastUsageEvent, lastSessions, now, lastDot)
          : dev.animation === 'loop'
            ? bakedRenderer.render({ state: lastStateEvent, usage: lastUsageEvent, sessions: lastSessions, nowMs: now, subagents: currentSubagentActivity(now), loop: mode === 'loop' })
            : [renderFrame(
              lastStateEvent,
              lastUsageEvent,
              lastSessions,
              now,
              64,
              'standard',
              currentSubagentActivity(now),
              { dot: lastDot },
            )];
        // The ordinary and Tide renderers own Dot placement. The fixed baked
        // profile intentionally excludes Dot; only that path needs an overlay.
        if (dev.animation === 'loop') for (const frame of frames) paintBakedDot(frame, now);
        const count = frames.length;
        const speed = mode === 'tide' ? TIDE_LOOP.picSpeedMs : count > 1 ? PIXOO_LOOP.picSpeedMs : 1000;
        const epoch = displayEpoch;
        const ok = await pushFrames(dev.ip, frames.map(f => finishPixooFrame(f, now)), speed, () => epoch === displayEpoch && !displayDimmed);
        if (epoch !== displayEpoch || displayDimmed) return;
        if (ok) {
          deviceLastPushTime.set(dev.ip, Date.now());
          lastPushTime = Date.now();
          if (mode === 'tide' && tideSig) deviceTideUploaded.set(dev.ip, { sig: tideSig, at: Date.now() });
        } else if (mode === 'tide') {
          deviceTideRetryAt.set(dev.ip, Date.now() + TIDE_POLICY.retryMs);
        } else if (mode === 'loop') {
          // Never retry a failing loop: run single frames for a cooldown.
          deviceLoopCooldownUntil.set(dev.ip, Date.now() + PIXOO_PUSH_POLICY.loopFailureCooldownMs);
        }
        debug('Pixoo', `${ts}   → ${dev.ip}: ${ok ? 'OK' : 'FAIL'} (${mode}, ${count} frame)`);
      } catch (err: any) {
        if (mode === 'loop' && !displayDimmed) deviceLoopCooldownUntil.set(dev.ip, Date.now() + PIXOO_PUSH_POLICY.loopFailureCooldownMs);
        debug('Pixoo', `${ts}   → ${dev.ip}: ERROR ${err?.message}`);
      }
    });

    Promise.all(promises).finally(() => { pushing = false; });
  } catch (err: any) {
    pushing = false;
    debug('Pixoo', `renderFrame error: ${err?.message}`);
  }
}

function paintBakedDot(frame: Uint8Array, now: number): Uint8Array {
  const bottom = 64 - getUsageProviderCount(lastUsageEvent) * TERRARIUM_RULES.pixooUsageRowHeight;
  // A beacon, as in Tide: at 64 px the habitat shell is one pixel per row and
  // read as a saucer, and an off-duty Dot showed nothing else.
  const size = DOT_APPEARANCE_RULES.pixelMinSize + 3;
  return paintDotPixels(frame, 64, lastDot, now, { x: 64 * DOT_HABITAT_RULES.homeX,
    y: Math.min(64 * DOT_HABITAT_RULES.homeY, bottom - 2 - Math.ceil(size / 2)), size, beacon: true });
}

/**
 * Render a fresh frame using current cached state.
 * Used by the live preview endpoint when no Pixoo device is connected.
 */
export function renderPreviewFrame(size?: 11 | 32 | 64, layout: 'standard' | 'micro' = 'standard'): Uint8Array {
  const now = Date.now();
  if (size === 11 || size === 32) {
    const scene = matrixExpression.scene(now);
    const empty = scene.kind === 'idle' && !scene.roster.length && !matrixGatewayError;
    const frame = renderMatrixScene(size, scene);
    return matrixSky(empty ? paintAssistantTiles(frame, size, matrixTiles, now) : frame, size, skyStamp);
  }
  // With no explicit alternate layout, preview the configured device scene.
  if (layout === 'standard' && devices[0]?.animation === 'tide')
    return finishPixooFrame(renderTideFrame(lastStateEvent, lastUsageEvent, lastSessions, now,
      Math.floor(now / TIDE_LOOP.picSpeedMs), lastDot), now);
  const frame = renderFrame(
    lastStateEvent,
    lastUsageEvent,
    lastSessions,
    now,
    size,
    layout,
    currentSubagentActivity(now),
    { dot: lastDot },
  );
  return finishPixooFrame(frame, now);
}

/**
 * Render the current cached state (not a photograph or last device upload).
 */
export function getLastFrame(size?: 11 | 32 | 64, layout: 'standard' | 'micro' = 'standard'): Uint8Array | null {
  return renderPreviewFrame(size, layout);
}

/** Notify all SSE frame listeners. */
function notifyFrameListeners(frame: Uint8Array): void {
  for (const listener of frameListeners) {
    try { listener(frame); } catch { /* best-effort */ }
  }
}

/** Preview timer: Generates frames at previewFps for the Web UI stream. */
function startPreviewTimer(): void {
  if (previewTimer) return;
  const intervalMs = Math.round(1000 / previewFps);
  previewTimer = setInterval(() => {
    if (frameListeners.length === 0) { stopPreviewTimer(); return; }
    const frame = renderPreviewFrame(64);
    notifyFrameListeners(frame);
  }, intervalMs);
}

function stopPreviewTimer(): void {
  if (previewTimer) { clearInterval(previewTimer); previewTimer = null; }
}
