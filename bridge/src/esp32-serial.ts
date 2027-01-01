import { invokePanel, loadPanel, panelSupported } from '@agentdeck/shared/dot-panel-mac';
import { panelActive } from '@agentdeck/shared';
import { ESP32_USB_VENDOR_IDS } from '@agentdeck/shared';
export { ESP32_USB_VENDOR_IDS } from '@agentdeck/shared';
import { backgroundCount } from '@agentdeck/shared';
import { readExternalTasks, readOnlyTask } from '@agentdeck/shared';
import { assistantRows } from './assistant-registry.js';
import { compactDotSnapshot } from '@agentdeck/shared';
import { ciWaitPhaseId, type CiWaitStatus } from '@agentdeck/shared';
import { compactSessionLabels } from './compact-session-labels.js';
import { compactControllerCapabilities } from '@agentdeck/shared';
import { compactProjectName } from './utils/project-name.js';
import { ips10RosterIndices } from './ips10-roster.js';
/**
 * ESP32 Serial Bridge — bidirectional USB serial communication.
 *
 * Detects ESP32 devices (CH340/CP210x) on USB serial ports,
 * opens the port for read+write, and sends newline-delimited JSON
 * matching the same protocol as WebSocket.
 *
 * Read path: parses newline-delimited JSON from ESP32 (device_info,
 * wifi_provision_ack, wifi_status). Non-JSON debug lines are ignored.
 *
 * ESP32 side reads lines starting with '{' and passes to Protocol::parseMessage().
 */

import { exec, execFile } from 'child_process';
import { SerialVendorDiscovery } from './esp32-serial-vendors.js';
export { parseIoregSerialVendors } from './esp32-serial-vendors.js';
import {
  open as openFile,
  close,
  read,
  write,
  readFileSync,
  writeFileSync,
  mkdirSync,
  constants as fsConstants,
  type WriteStream,
  type ReadStream,
} from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import type { BridgeEvent } from './types.js';
import { SERIAL_FORWARDED_EVENTS } from '@agentdeck/shared/protocol';
import type { AuthProvisionMessage, ESP32ToHostMessage, WifiProvisionMessage } from '@agentdeck/shared/protocol';
import {
  formatResetTime,
  truncateUtf8Bytes,
  WIFI_PROVISION_ACK_LEDGER_EMPTY,
  wifiProvisionAckAnswered,
  wifiProvisionAckWritten,
  wifiProvisionDecision,
  type WifiProvisionAckLedger,
  type WifiProvisionDecision,
  type WifiProvisionReason,
} from '@agentdeck/shared';
import { readLease } from './esp32-flash-lease.js';
import { BOARD_TIMELINE_ROWS, isToolEventRow, shrinkTimelineEntryForBoard } from './board-timeline-entry.js';
import { debug, log, logTagged } from './logger.js';

/** @internal Exported for testing only */
export const ESP32_PORT_PATTERNS = [
  /\/dev\/cu\.usbserial-\w+/,    // CP210x / CH340 (cu.usbserial-XXXX)
  /\/dev\/cu\.wchusbserial\w+/,  // CH340 (cu.wchusbserialXXXX — 86 Box)
  /\/dev\/cu\.usbmodem\w+/,      // Native USB JTAG (IPS 3.5", Round AMOLED)
  /\/dev\/ttyUSB\w+/,            // Linux CH340
  /\/dev\/ttyACM\w+/,            // Linux native USB
];

/** @internal Exported for testing only */
export const EXCLUDE_PATTERNS = [
  /Bluetooth/i,
  /WLAN/i,
];

/** Known foreign USB vendors must not be opened; lookup failure remains unknown.
 * Membership is defined in shared/src/esp32-boards.ts and generated into Swift.
 * @internal Exported for testing only */
export function isAllowedSerialVendor(vendorId: number | undefined): boolean {
  return vendorId === undefined || ESP32_USB_VENDOR_IDS.has(vendorId);
}

const skippedForeignPorts = new Set<string>();
// Process lifetime, not module lifetime: stop/start cannot release a live child.
const serialVendorDiscovery = new SerialVendorDiscovery(message => debug('ESP32', message));

/** No-traffic threshold. ESP32 firmware should answer device_info/heartbeat JSON. */
const STALE_THRESHOLD_MS = 60000; // 60 seconds
const INITIAL_READ_TIMEOUT_MS = 20000;
const DEVICE_INFO_RETRY_MS = 5000;
const DEVICE_INFO_READ_RETRY_MS = 5000;
const DEVICE_INFO_MAX_REQUESTS = 10;
// A serial port that opens fine but never speaks the AgentDeck protocol (e.g. a
// TRMNL e-ink panel, or any third-party USB-serial device) would otherwise be
// reopened every poll — and opening a port toggles DTR/RTS, which resets an
// ESP32. After this many failed identification cycles we denylist the port for a
// cooldown so we stop holding/resetting foreign hardware.
const FOREIGN_MAX_PROBE_FAILURES = 3;
const FOREIGN_DENYLIST_COOLDOWN_MS = 10 * 60_000; // 10 minutes, then re-probe once
const FOREIGN_CDC_GRACE_MS = 90_000; // a held-open CDC port gets this long to identify
// An *identified* CDC port (live or cache-restored board) that reads nothing for
// this long since (re)connect is half-open: the board reset/re-enumerated and its
// RX pipe is dead, but heartbeat writes keep succeeding so the write-death reaper
// never fires. Larger than FOREIGN_CDC_GRACE_MS so an unidentified foreign port is
// always caught by the foreign clause first.
const CDC_SILENT_READ_TIMEOUT_MS = 120_000;
// An *identified* UART port whose RX died mid-connection: it HAS read before,
// then went silent. The dual read+write stale clause can never catch this —
// heartbeat writes land in the kernel buffer every 5s, so writeAge stays ~0
// forever (same trap the CDC comment above documents, but for a port that used
// to read). With keepalive acks every 5s, this long a silence is ~36 missed
// acks: the board hung, rebooted into a bad state, or the CH340 RX path
// wedged. Recycle the FD so re-poll reopens it — the reopen's DTR/RTS toggle
// resets the board, which is the self-heal.
const UART_SILENT_READ_TIMEOUT_MS = 180_000;
const SERIAL_OPEN_PROBE_TIMEOUT_MS = 1500;
// The actual driver open may wait for CDC initialization and the filesystem
// worker queue. Its grace period is independent of the quick subprocess probe;
// keeping the probe's 1.5s limit here disconnected healthy native-USB boards.
const SERIAL_DRIVER_OPEN_TIMEOUT_MS = 20_000;
// Serial open-failure backoff. Every open() (including the probe subprocess)
// toggles DTR/RTS and RESETS the attached board, so a port that keeps failing
// to open — a wedged CH340, a stuck bridge — must escalate its retry cadence
// instead of rebooting an otherwise-healthy board every 10s poll. Mirror of
// Swift ESP32Serial.openFailureBackoff. See GitHub #78 / memory
// ips10-wedged-ch340-daemon-reset-poke.
const SERIAL_OPEN_FAIL_ESCALATION_THRESHOLD = 4;
const SERIAL_TRANSIENT_MAX_BACKOFF_MS = 60_000;
const SERIAL_OPEN_PERMANENT_BLOCK_MS = 300_000; // 5 min: EACCES, or an escalated wedge

/**
 * Backoff (ms) before re-attempting to open a port that failed to open.
 * Transient cadence by consecutive failCount: 1→10s, 2→20s, 3→40s, 4→80s,
 * 5→160s, 6+→300s — the exponential cap rises from SERIAL_TRANSIENT_MAX_BACKOFF_MS
 * (60s) to SERIAL_OPEN_PERMANENT_BLOCK_MS (5 min) once failCount reaches
 * SERIAL_OPEN_FAIL_ESCALATION_THRESHOLD, so 300s is reached at the 6th failure
 * (a gradual ramp, not a cliff at the 4th). EACCES (permanent) uses the flat
 * 5-min block. Kept pure + exported so the cadence is unit-tested.
 */
export function serialOpenFailureBackoffMs(failCount: number, isPermanent: boolean): number {
  if (isPermanent) return SERIAL_OPEN_PERMANENT_BLOCK_MS;
  const cap = failCount >= SERIAL_OPEN_FAIL_ESCALATION_THRESHOLD
    ? SERIAL_OPEN_PERMANENT_BLOCK_MS
    : SERIAL_TRANSIENT_MAX_BACKOFF_MS;
  return Math.min(10_000 * Math.pow(2, failCount - 1), cap);
}
const SERIAL_WRITE_INTERVAL_MS = 120;
const SERIAL_MAX_QUEUE = 24;
// Firmware acks ONLY lines containing the quoted substring `"keepalive"`
// (esp32/src/net/serial_client.cpp sendHeartbeatAck) — those acks are the sole
// periodic board→host liveness signal, and every read-age check in this module
// (isResponsive, the half-open reapers) is calibrated to that 5s cadence. The
// former `serial_keepalive` type did NOT match the firmware's substring check,
// so boards never acked and the only reads were 60s device_info refreshes —
// one lost reply looked like a minute-long outage.
/** @internal Exported for testing only */
export const SERIAL_KEEPALIVE_JSON = JSON.stringify({ type: 'keepalive' });
const SERIAL_OPEN_PROBE_SCRIPT = `
const fs = require('fs');
const port = process.argv[1];
let fd = -1;
try {
  fd = fs.openSync(port, fs.constants.O_RDWR | (fs.constants.O_NOCTTY || 0) | (fs.constants.O_NONBLOCK || 0));
  fs.closeSync(fd);
  process.exit(0);
} catch (err) {
  if (fd >= 0) {
    try { fs.closeSync(fd); } catch {}
  }
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
}
`;

/** A board's answer to a `wifi_provision`, as it said it (`wifi_provision_ack`). */
export interface WifiProvisionAckRecord {
  success: boolean;
  /**
   * Whether the board joined the network (true) or only saved the credentials
   * for when it leaves USB (false: the serial-primary boards). null when the
   * firmware predates the field: its `success` may then mean either, and its
   * `ip` may be an address from an earlier join.
   */
  joined: boolean | null;
  /** The address the board reports; "" when it gave none. */
  ip: string;
  /** The board's reason for a failure, e.g. `connection failed`; "" on success. */
  error: string;
  /** When the daemon read the ack (epoch ms). */
  at: number;
}

/** @internal Exported for testing only */
export interface SerialConnection {
  port: string;
  fd: number | null;
  stream: WriteStream;
  reader: ReadStream | null;
  readBuf: string;
  connected: boolean;
  deviceInfo: {
    board?: string;
    version?: string;
    buildHash?: string;
    buildEpoch?: number;
    wifiConfigured?: boolean;
    wifiConnected?: boolean;
    wifiRadioParked?: boolean;
    /** Credential id stored with the board's WiFi credentials ("" = none;
     * absent = firmware that predates it). Decides provisioning; never served
     * on /devices, since with the pairing token it tests WiFi password guesses. */
    wifiCredId?: string;
    /** The board's own WiFi IP as it reports over serial. Lets the daemon match
     * this serial connection to the same board's WiFi WebSocket and prefer the
     * single serial path (getSerialReachableBoards → transport dedup). */
    ip?: string;
    uptimeSec?: number;
    resetReason?: string;
    resetReasonCode?: number;
    /** Internal-heap diagnostics (KB) — hosted-assert investigation trend. */
    freeHeapKb?: number;
    minFreeHeapKb?: number;
    largestFreeBlockKb?: number;
    /** Allocations that actually failed since boot (protocol.ts DeviceInfoMessage). */
    allocFailures?: number;
    allocFailLastBytes?: number;
    allocFailLastCaps?: number;
    /** The internal pool malloc() cannot take: size, free now, low-water mark (protocol.ts DeviceInfoMessage). */
    internalReserveKb?: number;
    internalReserveFreeKb?: number;
    internalReserveMinKb?: number;
    /** Heap census (protocol.ts DeviceInfoMessage). */
    heapIntTotalKb?: number;
    heapIntFreeKb?: number;
    heapIntMinKb?: number;
    heapIntLargestKb?: number;
    heapDmaFreeKb?: number;
    heapDmaMinKb?: number;
    heapDmaLargestKb?: number;
    heapPsramTotalKb?: number;
    heapPsramFreeKb?: number;
    heapPsramMinKb?: number;
    heapPsramLargestKb?: number;
    allocFailInternal?: number;
    allocFailDma?: number;
    allocFailPsram?: number;
    allocFailPlain?: number;
    otaSupported?: boolean;
    otaSlotCount?: number;
    otaSlotSize?: number;
    otaFreeSketchSpace?: number;
    otaReason?: string;
    /** T-Display-S3-Pro running layout and persisted setting. */
    layout?: 'portrait' | 'landscape';
    layoutSetting?: 'auto' | 'portrait' | 'landscape';
    timelineCount?: number;
    sessionCount?: number;
    usageFiveH?: number;
    usageCodex5H?: number;
    usageCodex7D?: number;
    processingCount?: number;
    repaintCount?: number;
    fullRefreshCount?: number;
    rssiDbm?: number;
    /** Peripheral telemetry/diag (capability-advertising boards). */
    capabilities?: string[];
    batteryPercent?: number;
    batteryVoltageMv?: number;
    batteryCharging?: boolean;
    usbPowered?: boolean;
    batteryDiag?: number;
    touchReady?: boolean;
    touchDownSamples?: number;
    touchGestures?: number;
    touchLastX?: number;
    touchLastY?: number;
    touchMaxX?: number;
    touchMaxY?: number;
    alsReady?: boolean;
  } | null;
  /** True once a device_info arrived on THIS connection (vs. cache-seeded).
   * Identify retries key off this — a cache-seeded deviceInfo must not stop
   * re-requests, or a reflashed board keeps its stale buildHash in /devices
   * until the next reboot-while-attached. */
  deviceInfoFresh: boolean;
  provisionSent: boolean;
  /** When this daemon last wrote a `wifi_provision` here (epoch ms). */
  wifiProvisionSentAt?: number;
  /** The board's `wifi_provision_ack` to that provision; cleared by each new one. */
  wifiProvisionAck?: WifiProvisionAckRecord;
  /** The acks this connection is owed, so an earlier provision's is not shown as the latest's. */
  wifiProvisionAckLedger?: WifiProvisionAckLedger;
  /** Pairing token most recently pushed over this connection, so a re-arm costs
   *  one write per board per token rather than one per device_info frame. */
  authTokenSent?: string;
  connectedAt: number;
  lastReadAt: number;  // Timestamp of last successful read from ESP32
  lastWriteAt: number; // Timestamp of last successful write to ESP32
  lastDeviceInfoRequestAt: number;
  deviceInfoRequestsSent: number;
  writeQueue: string[];
  writeTimer: ReturnType<typeof setTimeout> | null;
  /** While set and in the future, non-JSON serial lines from this port are
   * logged verbatim — opened by a panic marker line so crash backtraces
   * (Guru Meditation / register dump / Backtrace) land in the daemon log
   * instead of being silently discarded. */
  panicLogUntil?: number;
  panicLogLines?: number;
}

let connections: SerialConnection[] = [];
let pollTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let pollInProgress = false;
let serialStopped = true;
const openingPorts = new Set<string>();
const lastKnownDeviceInfoByPort = new Map<string, NonNullable<SerialConnection['deviceInfo']>>();
const lastErrorByPort = new Map<string, string>();
// Foreign (non-AgentDeck) serial ports: failure count + denylist-until timestamp.
const foreignProbeFailures = new Map<string, number>();
// Ports that fail to OPEN (wedged bridge): consecutive failure count + whether
// EACCES + last attempt. Drives serialOpenFailureBackoffMs so we don't DTR-reset
// a healthy board every poll. Cleared on a successful open or when the port is
// gone (a re-plug re-tries fresh) — same discipline as foreignProbeFailures.
const openFailures = new Map<string, { count: number; isPermanent: boolean; lastAttempt: number }>();
function recordSerialOpenFailure(port: string, err: any): void {
  const prev = openFailures.get(port);
  openFailures.set(port, {
    count: (prev?.count ?? 0) + 1,
    isPermanent: err?.code === 'EACCES',
    lastAttempt: Date.now(),
  });
}
const foreignDenylistUntil = new Map<string, number>();
let deviceInfoCacheLoaded = false;
let stateProvider: (() => BridgeEvent | null) | null = null;
let usageProvider: (() => BridgeEvent | null) | null = null;
let displayStateProvider: (() => BridgeEvent | null) | null = null;
let sessionsListProvider: (() => BridgeEvent | null) | null = null;
let initialStateProvider: (() => BridgeEvent[]) | null = null;
let messageHandler: ((port: string, msg: ESP32ToHostMessage) => void) | null = null;

// Events to forward — shared constant from @agentdeck/shared
const FORWARDED_EVENTS = SERIAL_FORWARDED_EVENTS;

function deviceInfoCachePath(): string {
  return join(process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck'), 'esp32-device-cache.json');
}

/**
 * A board's report minus its WiFi credential id. The id decides provisioning on
 * the live connection only; it is never served on /devices and never written to
 * the device cache, because together with the pairing token (which any local
 * process can read off loopback /health) it is an offline test for WiFi
 * password guesses.
 */
function withoutCredId(info: SerialConnection['deviceInfo']): Omit<NonNullable<SerialConnection['deviceInfo']>, 'wifiCredId'> {
  if (!info) return {};
  const { wifiCredId: _wifiCredId, ...rest } = info;
  return rest;
}

function loadDeviceInfoCache(): void {
  if (deviceInfoCacheLoaded) return;
  deviceInfoCacheLoaded = true;
  try {
    const parsed = JSON.parse(readFileSync(deviceInfoCachePath(), 'utf-8')) as Record<string, NonNullable<SerialConnection['deviceInfo']>>;
    for (const [port, info] of Object.entries(parsed)) {
      if (info?.board) lastKnownDeviceInfoByPort.set(port, withoutCredId(info));
    }
  } catch {
    // Missing cache is normal.
  }
}

function persistDeviceInfoCache(): void {
  try {
    const path = deviceInfoCachePath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(Object.fromEntries(lastKnownDeviceInfoByPort), null, 2), 'utf-8');
  } catch (err) {
    debug('ESP32', `Failed to persist device cache: ${String(err)}`);
  }
}

// ESP32 without WiFi/NTP can't parse ISO dates — shared formatResetTime
// handles undefined and pre-formatted strings.

/**
 * Prepare a BridgeEvent for serial transmission.
 * - Pre-format ISO reset times (ESP32 has no NTP)
 * - Strip fields the ESP32 firmware doesn't parse (reduce size for small RX buffers)
 */
/** @internal Exported for testing only */
// Firmware (handleSessionsList) only stores the first N sessions; both sides
// must agree on the same cap. Keep in sync with esp32/src/net/protocol.cpp
// (sessions[10] / MOSAIC_MAX / min(...,10)).
export const SERIAL_SESSIONS_CAP = 10;

/**
 * Pick which sessions survive the serial session cap.
 *
 * A naive `slice(0, cap)` lets a single agent type (e.g. several idle Claude Code
 * sessions) fill every slot and starve other agents — a running Codex/OpenClaw
 * session that lands past the cap never reaches the firmware's creature renderer.
 *
 * Instead we round-robin across agent types so each present type claims at least
 * one slot before any type takes a second. Within a type, live + active
 * (non-idle) sessions are preferred so a processing session is never dropped in
 * favour of an idle sibling. Order within a type is otherwise preserved (stable).
 */
/** Total byte budget for a shipped timeline_history frame. The smallest board
 * line buffer is 4096 (TRMNL 7.5" is 8192) — a larger line is discarded whole
 * on-device, so shipping it is pure waste at best and a WS-client killer at
 * worst. Mirrors ESP32Serial.timelineHistoryByteBudget (Swift daemon). */
export const TIMELINE_HISTORY_BYTE_BUDGET = 3500;

/** Keep the NEWEST entries whose summed JSON size fits the byte budget,
 * preserving chronological order for the ones that survive.
 * @internal Exported for testing only */
export function budgetTimelineEntries(entries: any[]): any[] {
  const kept: any[] = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const size = Buffer.byteLength(JSON.stringify(entries[i]), 'utf8') + 1;
    if (total + size > TIMELINE_HISTORY_BYTE_BUDGET) break;
    total += size;
    kept.push(entries[i]);
  }
  return kept.reverse();
}

export function roundRobinByAgentType(sessions: any[], cap: number): any[] {
  if (sessions.length <= cap) return sessions;

  const groups = new Map<string, any[]>();
  const order: string[] = [];
  for (const s of sessions) {
    const key = typeof s?.agentType === 'string' ? s.agentType : '';
    let bucket = groups.get(key);
    if (!bucket) { bucket = []; groups.set(key, bucket); order.push(key); }
    bucket.push(s);
  }

  // Within each type: alive first, then active (non-idle) first. Stable for ties.
  const rank = (s: any): number => {
    const alive = s?.alive ? 1 : 0;
    const state = typeof s?.state === 'string' ? s.state : '';
    const active = state && state !== 'idle' ? 1 : 0;
    return alive * 2 + active;
  };
  for (const key of order) {
    groups.get(key)!.sort((a, b) => rank(b) - rank(a));
  }

  const result: any[] = [];
  let progressed = true;
  while (result.length < cap && progressed) {
    progressed = false;
    for (const key of order) {
      const bucket = groups.get(key)!;
      if (bucket.length === 0) continue;
      result.push(bucket.shift());
      progressed = true;
      if (result.length >= cap) break;
    }
  }
  return result;
}

/** IPS10 keeps a bounded page stable for a minute, pins up to three attention
 * rows and fairly visits every other alive session. The pure selection policy
 * is shared with the generated Swift kernel; result ordering follows identity. */
export function stableCardRoster(sessions: any[], cap: number, nowMs = Date.now()): any[] {
  if (cap <= 0) return [];
  const alive = sessions.filter((s) => s?.alive !== false);
  if (alive.length <= cap) return alive;
  const awaiting = alive.filter((s) => typeof s?.state === 'string' && s.state.startsWith('awaiting'));
  const rest = alive.filter((s) => !awaiting.includes(s))
    .sort((a, b) => (Date.parse(b?.startedAt ?? '') || 0) - (Date.parse(a?.startedAt ?? '') || 0));
  const ordered = [...awaiting.sort((a, b) => String(a.id).localeCompare(String(b.id))), ...rest];
  const picked = ips10RosterIndices(ordered.length, awaiting.length, cap, nowMs).map(i => ordered[i]);
  return picked.sort((a, b) => String(a?.id ?? '').localeCompare(String(b?.id ?? '')));
}

function usbPanelEnabled() {
  if (!panelSupported) return false;
  const config = loadPanel();
  return panelActive(config.mode) && config.usb;
}

export function prepareForSerial(event: BridgeEvent, _conn?: Pick<SerialConnection, 'deviceInfo'>, sessionCap = SERIAL_SESSIONS_CAP): BridgeEvent {
  const e = event as any;

  if (event.type === 'usage_update') {
    // WHITELIST of the fields the firmware actually parses (protocol.cpp
    // handleUsageUpdate). The old blocklist approach silently leaked every
    // NEW usage field onto the wire — modelCatalog alone (3.2KB) pushed the
    // line past the firmware's 4096-byte line buffer, so boards discarded
    // EVERY usage_update and their gauges froze on stale values.
    const cx = e.codexRateLimits
      ? {
          // Every board renders the Luna reserve once an account window is
          // exhausted (UsagePresentation.lunaActive); ~90 bytes of headroom.
          ...(e.codexRateLimits.lunaReserve ? {
            lunaReserve: { usedPercent: e.codexRateLimits.lunaReserve.usedPercent,
              resetsAt: formatResetTime(e.codexRateLimits.lunaReserve.resetsAt),
              stale: e.codexRateLimits.lunaReserve.resetsAt ? Date.parse(e.codexRateLimits.lunaReserve.resetsAt) <= Date.now() : false },
          } : {}),
          // Remaining purchased credits: boards show them only while a plan
          // window is exhausted (UsagePresentation.creditsActive). ~60 bytes.
          ...(e.codexRateLimits.credits ? {
            credits: { hasCredits: e.codexRateLimits.credits.hasCredits, unlimited: e.codexRateLimits.credits.unlimited,
              balance: e.codexRateLimits.credits.balance },
          } : {}),
          primary: e.codexRateLimits.primary
            ? { usedPercent: e.codexRateLimits.primary.usedPercent, windowMinutes: e.codexRateLimits.primary.windowMinutes, resetsAt: formatResetTime(e.codexRateLimits.primary.resetsAt), stale: e.codexRateLimits.primary.stale }
            : undefined,
          secondary: e.codexRateLimits.secondary
            ? { usedPercent: e.codexRateLimits.secondary.usedPercent, windowMinutes: e.codexRateLimits.secondary.windowMinutes, resetsAt: formatResetTime(e.codexRateLimits.secondary.resetsAt), stale: e.codexRateLimits.secondary.stale }
            : undefined,
        }
      : undefined;
    // z.ai GLM Coding Plan (#348) — same compact shape; `quantity` rides the
    // secondary so the firmware can label the MCP window by its quantity, and
    // `windowMinutes` is load-bearing for labels (without it the firmware's
    // windowLabel falls back to "P"/"S" instead of "5H"/"7D" — the Codex block
    // above has always forwarded it).
    const zr = e.zaiRateLimits
      ? {
          primary: e.zaiRateLimits.primary
            ? { usedPercent: e.zaiRateLimits.primary.usedPercent, windowMinutes: e.zaiRateLimits.primary.windowMinutes, resetsAt: formatResetTime(e.zaiRateLimits.primary.resetsAt), stale: e.zaiRateLimits.primary.stale }
            : undefined,
          secondary: e.zaiRateLimits.secondary
            ? { usedPercent: e.zaiRateLimits.secondary.usedPercent, windowMinutes: e.zaiRateLimits.secondary.windowMinutes, resetsAt: formatResetTime(e.zaiRateLimits.secondary.resetsAt), stale: e.zaiRateLimits.secondary.stale, quantity: e.zaiRateLimits.secondary.quantity }
            : undefined,
        }
      : undefined;
    // Subscriptions carry an ISO `until`; a serial device has no reliable
    // clock, so pre-format to a short "~M/D" the panel can render as-is.
    const subs = Array.isArray(e.subscriptions)
      ? e.subscriptions.map((sub: { name?: string; until?: string }) => ({
          name: limitString(sub.name, 27),
          until: formatShortDate(sub.until),
        })).filter((sub: { name?: string }) => sub.name)
      : undefined;
    const ag = e.antigravityStatus
      ? { planName: limitString(e.antigravityStatus.planName, 23), availableCredits: e.antigravityStatus.availableCredits }
      : undefined;
    return {
      type: 'usage_update',
      fiveHourPercent: e.fiveHourPercent,
      sevenDayPercent: e.sevenDayPercent,
      fiveHourResetsAt: formatResetTime(e.fiveHourResetsAt),
      sevenDayResetsAt: formatResetTime(e.sevenDayResetsAt),
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      toolCalls: e.toolCalls,
      sessionDurationSec: e.sessionDurationSec,
      estimatedCostUsd: e.estimatedCostUsd,
      usageStale: e.usageStale,
      ...(cx ? { codexRateLimits: cx } : {}),
      ...(zr ? { zaiRateLimits: zr } : {}),
      ...(subs ? { subscriptions: subs } : {}),
      ...(ag ? { antigravityStatus: ag } : {}),
    } as BridgeEvent;
  }

  if (event.type === 'state_update') {
    return {
      type: 'state_update',
      state: e.state,
      permissionMode: e.permissionMode,
      // Companion surfaces compose through the daemon focus. Cap to the same
      // 31-byte id shape as sessions_list so firmware can compare directly.
      focusedSessionId: limitString(e.focusedSessionId, 31),
      agentType: limitString(e.agentType, 15),
      currentTool: limitString(e.currentTool, 39),
      toolInput: limitString(e.toolInput, 79),
      projectName: limitString(e.projectName, 39),
      modelName: limitString(e.modelName, 31),
      effortLevel: limitString(e.effortLevel, 7),
      promptType: limitString(e.promptType, 19),
      question: limitString(e.question, 199),
      options: sanitizeOptions(e.options),
      gatewayAvailable: Boolean(e.gatewayAvailable),
      gatewayConnected: Boolean(e.gatewayConnected),
      gatewayHasError: Boolean(e.gatewayHasError),
    } as BridgeEvent;
  }

  if (event.type === 'timeline_event' || event.type === 'timeline_history') {
    // Panels have no local timezone — attach host-local "HH:MM" so the
    // TRMNL 7.5" ticker (and future e-ink timelines) shows wall-clock time.
    const stamp = (entry: any) => {
      if (!entry || !Number.isFinite(entry.ts)) return entry;
      const d = new Date(entry.ts);
      return {
        // Bound to the firmware's TimelineEntry buffers so a history seed with
        // long chat bodies can't balloon the line.
        ...shrinkTimelineEntryForBoard(entry),
        localHm: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
      };
    };
    if (event.type === 'timeline_event') return { ...e, entry: stamp(e.entry) };
    // The firmware ring keeps at most 64 rows (TIMELINE_MAX_ENTRIES) — older
    // entries would be shifted straight out again, so ship only the newest.
    // Row cap alone is not enough: a busy afternoon of CJK entries made the
    // 64-row frame ~37KB — far past the boards' 4KB line buffer, so serial
    // firmware discarded it whole and heap-tight WiFi boards dropped the
    // socket on it (chronic reconnect flap). Budget by BYTES, newest first.
    // Tool rows go before both caps, so the rows and bytes buy rows a board
    // may show.
    return {
      ...e,
      entries: Array.isArray(e.entries)
        ? budgetTimelineEntries(e.entries.filter((entry: unknown) => !isToolEventRow(entry))
          .slice(-BOARD_TIMELINE_ROWS).map(stamp))
        : e.entries,
    };
  }

  if (event.type === 'sessions_list') {
    const raw = Array.isArray(e.sessions) ? e.sessions : [];
    const isIps10 = _conn?.deviceInfo?.board === 'ips_10';
    const labels = compactSessionLabels(raw.filter((s: any) => s?.alive !== false).map((s: any) => ({
      id: s.id, name: compactProjectName(s.projectName ?? '', s.cwd),
    })), _conn?.deviceInfo?.board);
    const selected = isIps10 ? stableCardRoster(raw, sessionCap) : roundRobinByAgentType(raw, sessionCap);
    const prepared = {
      type: 'sessions_list',
      ...(isIps10 ? { dotPanel: usbPanelEnabled() } : {}),
      sessions: selected.map((s: any) => ({
        id: limitString(s.id, 31),
        projectName: limitString(s.projectName, 39),
        modelName: limitString(s.modelName, 31),
        agentType: limitString(s.agentType, 15),
        state: limitString(s.state, 19),
        port: Number.isFinite(s.port) ? s.port : 0,
        alive: Boolean(s.alive),
        ...compactControllerCapabilities(s),
        ...(typeof s.requestId === 'string' && s.requestId ? { requestId: limitString(s.requestId, 39) } : {}),
        // Per-session detail for the IPS10 D1 mosaic (cells show tool/elapsed,
        // and awaiting cells render the real option buttons Claude reported).
        currentTool: limitString(s.currentTool, 39),
        promptType: limitString(s.promptType, 19),
        question: limitString(s.question, 159),
        elapsedSec: Number.isFinite(s.elapsedSec) ? Math.round(s.elapsedSec) : undefined,
        // Shared activity one-liner — the glanceable "what is it doing" line
        // (TRMNL 7.5" session cards render it; other boards ignore it).
        activity: limitString(s.activity, 79),
        ciPhase: ciWaitPhaseId(s.waitingOn as CiWaitStatus | null | undefined),
        ...(backgroundCount(s.backgroundTaskCount) !== null ? { backgroundTaskCount: s.backgroundTaskCount } : {}),
        // Daemon-computed latest milestone (TIMELINE parity for the IPS10
        // cards). Omitted when absent to spare the 4KB serial line budget.
        ...(typeof s.lastEventText === 'string' && s.lastEventText
          ? {
              lastEventText: limitString(s.lastEventText, 99),
              ...(typeof s.lastEventTask === 'string' && s.lastEventTask
                ? { lastEventTask: limitString(s.lastEventTask, 39) } : {}),
              ...(typeof s.lastEventHm === 'string' && s.lastEventHm
                ? { lastEventHm: limitString(s.lastEventHm, 5) } : {}),
            }
          : {}),
        // Managed-session permission mode — the knob's INTENT dial label.
        ...(typeof s.permissionMode === 'string' && s.permissionMode
          ? { permissionMode: limitString(s.permissionMode, 19) } : {}),
        options: sanitizeOptions(s.options),
      })),
    } as BridgeEvent;
    if (!isIps10 && raw.filter((s: any) => s?.alive !== false).length > selected.length) {
      (prepared as any).total = raw.filter((s: any) => s?.alive !== false).length;
      (prepared as any).rosterRotating = false;
    }
    // Optional read-only census on IPS10 only. Every older/smaller board gets
    // exactly the baseline projection. Preserve the conservative frame budget;
    // omission is explicitly "unknown" on the new firmware, never zero.
    if (isIps10) {
      const rows = (prepared as any).sessions;
      for (let i = 0; i < rows.length; i++) {
        const c = selected[i].subagents;
        if (c && [c.active, c.peak, c.completed].every(v => Number.isInteger(v) && v >= 0 && v <= 65535)) {
          rows[i].subagents = { active: c.active, peak: c.peak, completed: c.completed };
        }
        // Coordination census: the two counts a card can act on — workers this
        // session spawned that are still running, and background jobs it is
        // waiting on. Messages stay on the macOS lens.
        const k = selected[i].coordination;
        if (k && [k.backgroundJobs, k.spawnedActive].every(v => Number.isInteger(v) && v >= 0 && v <= 65535)) {
          rows[i].coordination = { backgroundJobs: k.backgroundJobs, spawnedActive: k.spawnedActive };
        }
      }
      // How many sessions the roster holds beyond the cards: the firmware
      // renders "+N" so a capped roster never reads as the whole machine.
      // Counted over ALIVE rows only — `stableCardRoster` drops dead sessions,
      // so counting `raw` would advertise a `+N` for rows nothing can show.
      const aliveCount = raw.filter((s: any) => s?.alive !== false).length;
      if (aliveCount > rows.length) (prepared as any).total = aliveCount;
      (prepared as any).rosterRotating = aliveCount > rows.length;
      if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET) {
        for (const row of rows) { delete row.subagents; delete row.coordination; }
      }
    }
    // Additive, optional presentation: preserve raw projectName for details and
    // old firmware. Never expand a frame past the serial budget for cosmetics.
    for (const [index, row] of (prepared as any).sessions.entries()) {
      const label = labels.get(selected[index].id);
      if (!label || label === row.projectName) continue;
      row.displayName = limitString(label, 39);
      if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET) delete row.displayName;
    }
    const dot = compactDotSnapshot(e.dot);
    if (dot) (prepared as any).dot = dot;
    if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET && (prepared as any).dot) {
      delete (prepared as any).dot.appearance;
      if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET) delete (prepared as any).dot.relation;
    }
    if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET && (prepared as any).dot) {
      const d = (prepared as any).dot;
      (prepared as any).dot = { configured: true, hosting: d.hosting, code: d.code, validForMs: d.validForMs };
      if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET) delete (prepared as any).dot;
    }
    if (Buffer.byteLength(JSON.stringify(prepared), 'utf8') > TIMELINE_HISTORY_BYTE_BUDGET) {
      if (selected.length > 1) return prepareForSerial(event, _conn, selected.length - 1);
      const row = (prepared as any).sessions[0];
      if (row) { row.options = []; row.question = ''; row.requestId = ''; row.controllerAnswerable = false; }
    }
    // Only spend the remaining budget once existing roster and Dot data fit.
    const assistants = assistantRows(e.assistants).map(({id, phase, tile}) => ({id, phase, ...(tile && { tile })}));
    let display = prepared;
    if (assistants.length) {
      for (const rows of [assistants, assistants.map(({id, phase}) => ({id, phase}))]) {
        const frame = { ...prepared, assistants: rows };
        if (Buffer.byteLength(JSON.stringify(frame), 'utf8') <= TIMELINE_HISTORY_BYTE_BUDGET) {
          display = frame;
          break;
        }
      }
    }
    // Optional read-only observations use only the remaining serial budget.
    const items = readExternalTasks(e.externalTasks).map(readOnlyTask);
    while (items.length) {
      const frame = { ...display, externalTasks: { version: 1 as const, items } };
      if (Buffer.byteLength(JSON.stringify(frame), 'utf8') <= TIMELINE_HISTORY_BYTE_BUDGET) return frame;
      items.pop();
    }
    return display;
  }

  return event;
}

/**
 * Truncate to a UTF-8 BYTE budget on a code-point boundary. Firmware buffers are
 * byte-sized (`char raw[120]`, `question[160]`, …); the old UTF-16 `slice(0, max)`
 * let a 119-"char" 한글 string weigh ~357 bytes, so the board's strncpy did the
 * real cut — mid-sequence — and the panel rendered a broken trailing glyph.
 * Mirrored by the Swift daemon (ESP32Serial.limitUtf8Bytes).
 */
function limitString(value: unknown, maxBytes: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return truncateUtf8Bytes(value, maxBytes);
}

/** ISO date → short "~M/D" for clock-less serial panels ('' when absent/invalid). */
function formatShortDate(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `~${d.getMonth() + 1}/${d.getDate()}`;
}

function sanitizeOptions(options: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(options)) return undefined;
  return options.slice(0, 8).map((o: any, index) => ({
    label: limitString(o?.label, 79) ?? '',
    shortcut: limitString(o?.shortcut, 39),
    index: Number.isFinite(o?.index) ? o.index : index,
    recommended: Boolean(o?.recommended),
    selected: Boolean(o?.selected),
  }));
}

/** Run a shell command with timeout, escalating to SIGKILL if SIGTERM fails. */
function execWithKill(cmd: string, timeoutMs = 3000, maxBuffer = 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = exec(cmd, { encoding: 'utf-8', timeout: timeoutMs, maxBuffer, windowsHide: true }, (err, stdout) => {
      if (settled) return;
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(stdout);
      }
    });
    // Serial ioctl can enter uninterruptible kernel I/O on broken CDC ports.
    // On timeout, unblock our promise immediately instead of waiting for exit.
    const killTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
      reject(new Error(`command timed out: ${cmd}`));
    }, timeoutMs + 1000);
    child.on('exit', () => clearTimeout(killTimer));
  });
}

function execFileWithKill(file: string, args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const child = execFile(file, args, { encoding: 'utf-8', maxBuffer: 64 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      if (err) {
        const message = String(stderr || '').trim() || err.message;
        reject(new Error(message));
      } else {
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });

    killTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.on('exit', () => {
      if (killTimer) clearTimeout(killTimer);
    });
  });
}

async function probePortOpenable(port: string): Promise<void> {
  try {
    await execFileWithKill(process.execPath, ['-e', SERIAL_OPEN_PROBE_SCRIPT, port], SERIAL_OPEN_PROBE_TIMEOUT_MS);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`open probe failed: ${message}`);
  }
}

async function openFdWithProbe(port: string): Promise<number> {
  // The probe protects against an already-wedged device; it cannot promise
  // the following driver open will be fast. Keep that open off the event loop.
  if (pendingSerialOpens.has(port)) throw new Error('serial open still pending');
  await probePortOpenable(port);
  return openSerialFd(port);
}

type SerialFdOpener = (port: string, flags: number,
  callback: (error: NodeJS.ErrnoException | null, fd: number) => void) => void;
const pendingSerialOpens = new Set<string>();

/** @internal Exported for driver-stall and late-descriptor regression tests. */
export function openSerialFd(
  port: string,
  timeoutMs = SERIAL_DRIVER_OPEN_TIMEOUT_MS,
  opener: SerialFdOpener = openFile,
  closer: (fd: number) => void = closeFd,
): Promise<number> {
  // A timed-out native call may still occupy a worker. Do not queue another
  // call for that port until its callback arrives and releases any late fd.
  if (pendingSerialOpens.has(port)) return Promise.reject(new Error('serial open still pending'));
  pendingSerialOpens.add(port);
  return new Promise((resolve, reject) => {
    let settled = false;
    const deadline = Date.now() + timeoutMs;
    const timeoutError = () => new Error(`serial open timed out after ${timeoutMs}ms`);
    const timer = setTimeout(() => { settled = true; reject(timeoutError()); }, timeoutMs);
    try {
      opener(port, fsConstants.O_RDWR | fsConstants.O_NOCTTY | fsConstants.O_NONBLOCK, (error, fd) => {
        pendingSerialOpens.delete(port);
        clearTimeout(timer);
        if (settled || Date.now() >= deadline) {
          // Promise.race alone leaks a descriptor returned after the timeout.
          if (typeof fd === 'number' && fd >= 0) closer(fd);
          if (!settled) { settled = true; reject(timeoutError()); }
          return;
        }
        settled = true;
        if (error) reject(error);
        else resolve(fd);
      });
    } catch (error) {
      pendingSerialOpens.delete(port);
      clearTimeout(timer);
      settled = true;
      reject(error);
    }
  });
}

function readFromFd(fd: number, buf: Buffer): Promise<{ bytesRead: number }> {
  return new Promise((resolve, reject) => {
    read(fd, buf, 0, buf.length, null, (err, bytesRead) => {
      if (err) reject(err);
      else resolve({ bytesRead });
    });
  });
}

function writeToFd(fd: number, data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    write(fd, data, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function closeFd(fd: number): void {
  close(fd, () => {});
}

async function detectESP32Ports(): Promise<string[]> {
  try {
    const platform = process.platform;
    let output: string;

    if (platform === 'darwin') {
      output = await execWithKill('ls /dev/cu.usb* /dev/cu.wchusbserial* 2>/dev/null || true');
    } else if (platform === 'linux') {
      output = await execWithKill('ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true');
    } else {
      return [];
    }

    const ports = output.trim().split('\n').filter(Boolean);

    // Filter to ESP32 patterns, exclude known non-ESP32
    const candidates = ports.filter(port => {
      if (EXCLUDE_PATTERNS.some(p => p.test(port))) return false;
      return ESP32_PORT_PATTERNS.some(p => p.test(port));
    });
    if (candidates.length === 0) {
      await serialVendorDiscovery.lookup([]);
      return [];
    }

    // Never open a port whose USB vendor is known to be something else.
    const vendors = await serialVendorDiscovery.lookup(candidates);
    return candidates.filter(port => {
      const vendorId = vendors.get(port);
      if (isAllowedSerialVendor(vendorId)) {
        skippedForeignPorts.delete(port);
        return true;
      }
      if (!skippedForeignPorts.has(port)) {
        skippedForeignPorts.add(port);
        log(`ESP32 serial ${port} skipped: USB vendor 0x${vendorId!.toString(16).padStart(4, '0')} is not an ESP32 serial bridge`);
      }
      return false;
    }).sort(compareSerialPorts);
  } catch (err) {
    lastErrorByPort.set('detect', `port detection failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

function compareSerialPorts(a: string, b: string): number {
  const aNative = /usbmodem|ttyACM/.test(a);
  const bNative = /usbmodem|ttyACM/.test(b);
  if (aNative !== bNative) return aNative ? 1 : -1;
  return a.localeCompare(b);
}

function serialError(port: string, message: string): void {
  lastErrorByPort.set(port, message);
  debug('ESP32', message);
}

function isResponsive(conn: Pick<SerialConnection, 'connected' | 'lastReadAt' | 'lastWriteAt' | 'port' | 'connectedAt'>, now = Date.now()): boolean {
  if (!conn.connected) return false;

  const hasRead = conn.lastReadAt > 0;
  if (hasRead && (now - conn.lastReadAt) <= STALE_THRESHOLD_MS) {
    return true;
  }

  // Fallback for native USB CDC ports: if we have written to it successfully recently,
  // and it is open, consider it responsive. This prevents native CDC displays (which may
  // not send read data due to DTR/RTS line states in raw fs mode) from being marked disconnected.
  const isCDC = /usbmodem|ttyACM/.test(conn.port);
  if (isCDC && conn.lastWriteAt > 0 && (now - conn.lastWriteAt) <= STALE_THRESHOLD_MS) {
    return true;
  }

  // If no read has occurred yet, allow an initial grace period
  if (conn.lastReadAt <= 0) {
    return (now - conn.connectedAt) <= INITIAL_READ_TIMEOUT_MS;
  }

  return false;
}

/** @internal Exported for testing only */
export function isRetryableSerialIoError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'EAGAIN' || code === 'EWOULDBLOCK';
}

function hasLiveDeviceInfo(conn: Pick<SerialConnection, 'deviceInfo' | 'lastReadAt' | 'port'>): boolean {
  const isCDC = /usbmodem|ttyACM/.test(conn.port);
  if (isCDC) {
    // CDC ports may have no read traffic but can still run dashboard/sessions if cached board type exists
    return Boolean(conn.deviceInfo?.board);
  }
  return Boolean(conn.deviceInfo?.board) && conn.lastReadAt > 0;
}

// ESP32 crash output is plain text on the same UART/CDC stream as the JSON
// protocol. These markers open a capture window so the whole dump (register
// dump lines don't individually match) is logged before the board reboots.
const PANIC_MARKER_RE = /Guru Meditation|Backtrace:|Core\s+\d+ register dump:|abort\(\) was called|assert failed|Stack smashing|Stack canary|Debug exception reason|ELF file SHA256|Rebooting\.\.\./i;
const PANIC_CAPTURE_WINDOW_MS = 10_000;
const PANIC_CAPTURE_MAX_LINES = 200;

/** @internal Exported for testing only */
export function capturePanicLine(conn: SerialConnection, line: string): boolean {
  const now = Date.now();
  const inWindow = conn.panicLogUntil != null && now < conn.panicLogUntil;
  const isMarker = PANIC_MARKER_RE.test(line);
  if (!inWindow && !isMarker) return false;
  if (isMarker) {
    // (Re)open the window on every marker — "Rebooting..." after the dump
    // keeps the bootloader reset-cause lines in scope too.
    conn.panicLogUntil = now + PANIC_CAPTURE_WINDOW_MS;
    if (!inWindow) conn.panicLogLines = 0;
  }
  const count = conn.panicLogLines ?? 0;
  if (count >= PANIC_CAPTURE_MAX_LINES) return false;
  conn.panicLogLines = count + 1;
  logTagged('esp32-panic', `${conn.port}: ${line}`);
  return true;
}

// ESP-Hosted may call esp_restart() on a transport error without a panic.
// Retain only these fixed/numeric messages; never open the broad panic window.
function hostedDiagnosticLine(line: string): string | undefined {
  const clean = line.replace(/\x1b\[[0-9;]*m/g, '');
  if (/^[EWI] \(\d{1,10}\) H_SDIO_DRV: (?:sdio_write_task: \d+: Failed to send data: -?\d+ \d+ \d+|Unrecoverable host sdio state|sdio_is_write_buffer_available: SDIO slave unresponsive|failed to read registers|failed to read interrupt register|Host is resetting itself, to avoid any sdio race condition)$/.test(clean) ||
      /^\[SdioTx\] staged=\d+ bytes=\d+ result=-?\d+$/.test(clean)) return clean;
  return undefined;
}

// Keep only numeric voice milestones, never transcripts, targets, URLs or tokens.
// These survive under normal serial ownership, unlike a separate UART reader
// which changes the transport being diagnosed.
const VOICE_DIAGNOSTIC_PATTERNS = [
  /^\[WakeLearn\] observer=[01]$/,
  /^\[WakeLearn\] seen=\d{1,10} retry=\d{1,10} fit=\d{1,10} rejected=\d{1,10} promoted=\d{1,10} calls=\d{1,10} rollback=\d{1,10} active=[01]$/,
  /^\[WakeGate\] confirmed=\d{1,10} quiet=\d{1,10} retry=\d{1,10} faint=\d{1,10} unknown=\d{1,10} held=\d{1,10} rescued=\d{1,10} rollback=\d{1,10} guard=[01] rescue=[01]$/,
  /^\[WakeVoice\] detected score=\d+$/,
  /^\[WakeVoice\] capture end samples=\d+ queued=[01]$/,
  /^\[VoiceEndpoint\] complete elapsedMs=\d+ quietMs=\d+ rms=\d+ threshold=\d+$/,
  /^\[Voice\] HTTP upload attempt \d+: \d+ bytes, internal heap \d+ KB$/,
  /^\[Voice\] HTTP upload \d+ bytes -> -?\d+ \(attempt \d+\)$/,
  /^\[VoicePerf\] uploadMs=\d+ minInternalKB=\d+ pressureWaits=\d+$/,
  /^\[Speaker\] played \d+\/\d+ bytes \(\d+(?:\.\d+)?s\), \d+ frames dropped$/,
  /^\[VoiceFeedback\] state=(?:wake|listening|sending|transcribing|waiting|speaking|error) captureElapsedMs=\d+$/,
];

/** @internal Exported for testing only */
export function isVoiceDiagnosticLine(line: string): boolean {
  return line.length <= 200 && VOICE_DIAGNOSTIC_PATTERNS.some(pattern => pattern.test(line));
}

// Daemon-installed sink for device-originated commands arriving over serial.
let serialCommandSink: ((cmd: Record<string, unknown>) => void) | null = null;
let serialVoiceSink: ((port: string, msg: Record<string, unknown>) => void) | null = null;
let serialQuiesceCheck: ((port: string) => boolean) | null = null;
let serialTimelineQueryHandler: ((query: { sessionId?: unknown; since?: unknown }) => BridgeEvent | null) | null = null;

/** While true for a port, the daemon holds its outbound serial writes —
 *  used to keep the line half-duplex during a board→daemon photo upload. */
export function setSerialQuiesceCheck(check: (port: string) => boolean): void {
  serialQuiesceCheck = check;
}
export function setSerialCommandSink(sink: ((cmd: Record<string, unknown>) => void) | null): void {
  serialCommandSink = sink;
}

/**
 * Answers a board's `query_session_timeline` over its own serial line. It is a
 * request with a reply, which the command sink cannot carry: that sink has no
 * port to answer on, and nothing behind it handles the query at all.
 */
export function setSerialTimelineQueryHandler(
  handler: ((query: { sessionId?: unknown; since?: unknown }) => BridgeEvent | null) | null,
): void {
  serialTimelineQueryHandler = handler;
}

/**
 * Voice frames (voice_begin / audio_chunk / voice_end) from a serial-attached
 * board. Separate from the command sink because they carry a port identity: an
 * utterance has to be assembled per board, and the reply has to go back to the
 * same one.
 */
export function setSerialVoiceSink(
  sink: (port: string, msg: Record<string, unknown>) => void,
): void {
  serialVoiceSink = sink;
}

/** Write one JSON line to a specific board. Bypasses FORWARDED_EVENTS: audio is
 *  addressed to one device, not broadcast state. */
export function sendSerialJson(port: string, msg: Record<string, unknown> | string): boolean {
  const conn = connections.find((c) => c.port === port && c.connected);
  if (!conn) return false;
  sendToConnection(conn, typeof msg === 'string' ? msg : JSON.stringify(msg));
  return true;
}

/** True while this port has an open serial connection — the reply sink uses it
 *  as its liveness signal, the way the WS sink uses readyState. */
export function serialPortConnected(port: string): boolean {
  return connections.some((c) => c.port === port && c.connected);
}

/** Board wire string identified on this port, if any. */
export function serialPortBoard(port: string): string | undefined {
  const conn = connections.find((c) => c.port === port);
  const board = conn?.deviceInfo?.board;
  return typeof board === 'string' && board ? board : undefined;
}

/** Port of a live serial connection for this board string, if one is attached. */
export function liveSerialPortForBoard(board: string): string | undefined {
  const conn = connections.find((c) => c.connected && c.deviceInfo?.board === board);
  return conn?.port;
}

/** Board strings of every live serial connection — diagnostics for reply routing. */
export function serialBoardsAttached(): string[] {
  return connections
    .filter((c) => c.connected)
    .map((c) => `${String(c.deviceInfo?.board ?? '?')}@${c.port.replace('/dev/cu.', '')}`);
}

/** Capabilities the board on this port advertised (empty when unidentified). */
export function serialPortCapabilities(port: string): string[] {
  const conn = connections.find((c) => c.port === port);
  const caps = conn?.deviceInfo?.capabilities;
  return Array.isArray(caps) ? caps as string[] : [];
}

/** @internal Exported for testing only */
export function handleSerialLine(conn: SerialConnection, line: string): void {
  if (!line.startsWith('{')) {
    // Not protocol JSON — usually boot/debug chatter, but crash dumps arrive
    // here too. Capture those instead of dropping them.
    const hosted = hostedDiagnosticLine(line);
    if (hosted) {
      logTagged('esp32-transport', `${conn.port}: ${hosted}`);
      return;
    }
    if (capturePanicLine(conn, line)) return;
    if (isVoiceDiagnosticLine(line)) {
      logTagged('esp32-voice', `${conn.port}: ${line}`);
    } else if (/^\[EinkRefresh\] count=\d{1,10} full=[01] startedMs=\d{1,10} durationMs=\d{1,10}$/.test(line)) {
      logTagged('esp32-eink', `${conn.port}: ${line}`);
    } else if (/^\[HeapFail\] count=\d{1,10} lastBytes=\d{1,10} lastCaps=0x[0-9a-f]{1,8} internalFree=\d{1,10} internalMin=\d{1,10} internalLargest=\d{1,10}$/.test(line)) {
      // An allocation came back NULL (firmware util/heap_telemetry.h). The
      // device_info counter on a serial board is only as fresh as the last
      // once-a-minute re-request (sendHeartbeat), so this line is where a
      // failure shows up as it happens.
      logTagged('esp32-heap', `${conn.port}: ${line}`);
    } else if (/^\[Reserve\] at=[a-z-]{1,16}( [A-Za-z]{1,16}=\d{1,10}){1,6}$/.test(line)) {
      // The internal RAM pool at boot, and its low-water mark just before an
      // OTA reboot takes it away (firmware util/internal_reserve.h).
      logTagged('esp32-heap', `${conn.port}: ${line}`);
    }
    return;
  }

  try {
    const msg = JSON.parse(line) as ESP32ToHostMessage;
    if (msg.type) {
      conn.lastReadAt = Date.now();  // Update last read timestamp
      debug('ESP32', `← ${conn.port}: ${msg.type}`);

      if (msg.type === 'device_info') {
        conn.deviceInfo = {
          board: msg.board,
          version: msg.version,
          buildHash: msg.buildHash,
          buildEpoch: msg.buildEpoch,
          wifiConfigured: msg.wifiConfigured,
          wifiConnected: msg.wifiConnected,
          wifiRadioParked: msg.wifiRadioParked,
          wifiCredId: typeof msg.wifiCredId === 'string' ? msg.wifiCredId : undefined,
          ip: (msg as any).ip,
          uptimeSec: msg.uptimeSec,
          resetReason: msg.resetReason,
          resetReasonCode: msg.resetReasonCode,
          freeHeapKb: (msg as any).freeHeapKb,
          minFreeHeapKb: (msg as any).minFreeHeapKb,
          largestFreeBlockKb: (msg as any).largestFreeBlockKb,
          allocFailures: msg.allocFailures,
          allocFailLastBytes: msg.allocFailLastBytes,
          allocFailLastCaps: msg.allocFailLastCaps,
          internalReserveKb: msg.internalReserveKb,
          internalReserveFreeKb: msg.internalReserveFreeKb,
          internalReserveMinKb: msg.internalReserveMinKb,
          heapIntTotalKb: msg.heapIntTotalKb,
          heapIntFreeKb: msg.heapIntFreeKb,
          heapIntMinKb: msg.heapIntMinKb,
          heapIntLargestKb: msg.heapIntLargestKb,
          heapDmaFreeKb: msg.heapDmaFreeKb,
          heapDmaMinKb: msg.heapDmaMinKb,
          heapDmaLargestKb: msg.heapDmaLargestKb,
          heapPsramTotalKb: msg.heapPsramTotalKb,
          heapPsramFreeKb: msg.heapPsramFreeKb,
          heapPsramMinKb: msg.heapPsramMinKb,
          heapPsramLargestKb: msg.heapPsramLargestKb,
          allocFailInternal: msg.allocFailInternal,
          allocFailDma: msg.allocFailDma,
          allocFailPsram: msg.allocFailPsram,
          allocFailPlain: msg.allocFailPlain,
          otaSupported: msg.otaSupported,
          otaSlotCount: msg.otaSlotCount,
          otaSlotSize: msg.otaSlotSize,
          otaFreeSketchSpace: msg.otaFreeSketchSpace,
          otaReason: msg.otaReason,
          layout: msg.layout,
          layoutSetting: msg.layoutSetting,
          // Board-side reality counters (debug aid — surfaced on /devices so
          // "device shows nothing" can be diagnosed without stealing the port)
          timelineCount: (msg as any).timelineCount,
          sessionCount: (msg as any).sessionCount,
          usageFiveH: (msg as any).usageFiveH,
          usageCodex5H: (msg as any).usageCodex5H,
          usageCodex7D: (msg as any).usageCodex7D,
          processingCount: (msg as any).processingCount,
          repaintCount: (msg as any).repaintCount,
          fullRefreshCount: (msg as any).fullRefreshCount,
          rssiDbm: sanitizeRssiDbm(msg.rssiDbm),
          capabilities: (msg as any).capabilities,
          batteryPercent: (msg as any).batteryPercent,
          batteryVoltageMv: (msg as any).batteryVoltageMv,
          batteryCharging: (msg as any).batteryCharging,
          usbPowered: (msg as any).usbPowered,
          batteryDiag: (msg as any).batteryDiag,
          touchReady: (msg as any).touchReady,
          touchDownSamples: (msg as any).touchDownSamples,
          touchGestures: (msg as any).touchGestures,
          touchLastX: (msg as any).touchLastX,
          touchLastY: (msg as any).touchLastY,
          touchMaxX: (msg as any).touchMaxX,
          touchMaxY: (msg as any).touchMaxY,
          alsReady: (msg as any).alsReady,
        };
        conn.deviceInfoFresh = true;
        if (conn.deviceInfo.board) {
          lastKnownDeviceInfoByPort.set(conn.port, withoutCredId(conn.deviceInfo));
          persistDeviceInfoCache();
        }
      } else if ((msg.type as string) === 'open_dot_panel') {
        // Deliberately outside the WS/relay command router. No caller-supplied keys or context.
        if (conn.deviceInfoFresh && conn.deviceInfo?.board === 'ips_10' && usbPanelEnabled()) {
          void invokePanel('usb').then(ok => { if (!ok) debug('ESP32', 'Dot panel unavailable'); });
        }
      } else if (msg.type === 'voice_begin' || msg.type === 'voice_end' ||
                 msg.type === 'audio_chunk' || msg.type === 'voice_abort' ||
                 msg.type === 'photo_begin' || msg.type === 'photo_end' ||
                 msg.type === 'photo_chunk') {
        // Voice/photo over USB. The serial transport is line-delimited JSON, so
        // PCM and JPEG bytes travel base64-encoded inside `audio_chunk` /
        // `photo_chunk` rather than raw: raw bytes contain newlines and would
        // tear the framing for every other reader of this port. Costs 33% —
        // irrelevant on native-USB CDC, where the 115200 in the port settings
        // is nominal.
        serialVoiceSink?.(conn.port, msg as unknown as Record<string, unknown>);
      } else if ((msg.type as string) === 'query_session_timeline') {
        // A board that falls back to serial when its WiFi is down (the knob's
        // History view) asks here; the reply goes back down this same line,
        // through the shaping every other serial frame gets.
        const reply = serialTimelineQueryHandler?.(msg as { sessionId?: unknown; since?: unknown });
        if (reply) sendEventToBoard(conn, reply);
      } else if (['select_option', 'session_command', 'permission_decision',
                  'peripheral_event', 'focus_session',
                  'review_run'].includes(msg.type as string)) {
        // Device→daemon command channel over serial (the gap that dropped a
        // serial-attached board's steering taps). Forward into the same
        // command pipeline the WS path uses.
        serialCommandSink?.(msg as unknown as Record<string, unknown>);
      } else if (!conn.deviceInfoFresh &&
                 conn.deviceInfoRequestsSent < DEVICE_INFO_MAX_REQUESTS &&
                 Date.now() - conn.lastDeviceInfoRequestAt >= DEVICE_INFO_READ_RETRY_MS) {
        // Retry until a device_info arrives on THIS connection — the cache
        // seed keeps /devices populated meanwhile but must not silence the
        // re-identify (a lost reply or reflashed board would stay stale).
        sendDeviceInfoRequest(conn);
      }
      // Outside the chain above, so an ack still counts toward re-identifying
      // a connection whose device_info never arrived.
      if (msg.type === 'wifi_provision_ack') recordWifiProvisionAck(conn, msg);

      if (messageHandler) {
        messageHandler(conn.port, msg);
      }
    }
  } catch {
    // Not valid JSON — ignore (ESP32 debug output)
  }
}

async function startReadLoop(conn: SerialConnection): Promise<void> {
  const buf = Buffer.alloc(1024);
  while (conn.connected && conn.fd != null) {
    try {
      const fd = conn.fd;
      if (fd == null) break;
      const { bytesRead } = await readFromFd(fd, buf);
      if (bytesRead > 0) {
        const str = buf.toString('utf-8', 0, bytesRead);
        conn.readBuf += str;
        let newlineIdx: number;
        while ((newlineIdx = conn.readBuf.indexOf('\n')) !== -1) {
          const line = conn.readBuf.slice(0, newlineIdx).trim();
          conn.readBuf = conn.readBuf.slice(newlineIdx + 1);
          if (line.length > 0) {
            handleSerialLine(conn, line);
          }
        }
        if (conn.readBuf.length > 8192) {
          conn.readBuf = '';
        }
      } else {
        // EOF
        await new Promise(r => setTimeout(r, 20));
      }
    } catch (err: any) {
      if (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK') {
        // No data right now, wait 20ms and try again
        await new Promise(r => setTimeout(r, 20));
      } else {
        debug('ESP32', `Serial read error on ${conn.port}: ${err.message}`);
        closeConnection(conn);
        break;
      }
    }
  }
}

async function openPort(port: string): Promise<SerialConnection | null> {
  let fd: number | null = null;
  try {
    // Use one read/write fd. Opening /dev/cu.* separately for read and write
    // can make macOS serial look writable while ESP32 never receives host JSON.
    fd = await openFdWithProbe(port);

    const platform = process.platform;
    const isCDC = /usbmodem|ttyACM/.test(port);
    if (!isCDC && platform === 'darwin') {
      await execWithKill(`stty -f ${port} 115200 cs8 -cstopb -parenb -hupcl raw -echo`);
    } else if (!isCDC && platform === 'linux') {
      await execWithKill(`stty -F ${port} 115200 cs8 -cstopb -parenb -hupcl raw -echo`);
    }

    const stream = {
      destroyed: false,
      writable: true,
      write: () => true,
      destroy: () => {},
      on: () => {},
    } as any;

    const conn: SerialConnection = {
      port, fd, stream, reader: null, readBuf: '',
      connected: true, deviceInfo: lastKnownDeviceInfoByPort.get(port) ?? null,
      deviceInfoFresh: false, provisionSent: false,
      connectedAt: Date.now(),
      lastReadAt: 0,
      lastWriteAt: Date.now(),
      lastDeviceInfoRequestAt: 0,
      deviceInfoRequestsSent: 0,
      writeQueue: [],
      writeTimer: null,
    };

    openFailures.delete(port); // opened cleanly — reset the backoff
    return conn;
  } catch (err: any) {
    if (fd != null) {
      closeFd(fd);
    }
    recordSerialOpenFailure(port, err);
    serialError(port, `Failed to open ${port}: ${err.message}`);
    return null;
  }
}

function activateConnection(conn: SerialConnection): void {
  const port = conn.port;
  const isCDC = /usbmodem|ttyACM/.test(port);
  const portType = isCDC ? 'CDC' : 'UART';
  debug('ESP32', `Opened serial port (r/w): ${port} [${portType}]`);

  // Start async read loop
  void startReadLoop(conn);

  // Request device info on connect
  sendDeviceInfoRequest(conn);

  // Send full initial state (state + usage + sessions) so ESP32 doesn't
  // have to wait for next state change or heartbeat cycle
  if (initialStateProvider) {
    const events = initialStateProvider();
    for (const event of events) {
      if (!FORWARDED_EVENTS.has(event.type)) continue;
      if ((event.type === 'usage_update' || event.type === 'sessions_list') && !hasLiveDeviceInfo(conn)) continue;
      sendEventToBoard(conn, event);
    }
  } else if (stateProvider) {
    const event = stateProvider();
    if (event) sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
  }
}

type SerialDiscoveryIO = {
  detect: typeof detectESP32Ports;
  open: typeof openPort;
  activate: typeof activateConnection;
};
let serialDiscoveryIO: SerialDiscoveryIO = { detect: detectESP32Ports, open: openPort, activate: activateConnection };

/** @internal Supply fake port I/O without touching hardware in lifecycle tests. */
export function __setSerialDiscoveryForTest(next: Partial<SerialDiscoveryIO>): () => void {
  const previous = serialDiscoveryIO;
  serialDiscoveryIO = { ...previous, ...next };
  return () => { serialDiscoveryIO = previous; };
}

/** @internal Run the actual discovery loop with the configured test I/O. */
export function __pollSerialDevicesForTest(): Promise<void> { return pollForDevices(); }

function closeConnection(conn: SerialConnection): void {
  conn.connected = false;
  if (conn.writeTimer) {
    clearTimeout(conn.writeTimer);
    conn.writeTimer = null;
  }
  conn.writeQueue = [];
  if (conn.fd != null) closeFd(conn.fd);
  conn.fd = null;
}

function sendToConnection(conn: SerialConnection, json: string, priority = false): void {
  if (!conn.connected) return;
  if (priority) {
    conn.writeQueue.unshift(json);
  } else {
    conn.writeQueue.push(json);
  }
  while (conn.writeQueue.length > SERIAL_MAX_QUEUE) {
    const dropIdx = conn.writeQueue.findIndex((queued) =>
      queued.startsWith('{"type":"state_update"') || queued.startsWith('{"type":"sessions_list"')
    );
    conn.writeQueue.splice(dropIdx >= 0 ? dropIdx : 0, 1);
  }
  scheduleWriteFlush(conn, 0);
}

function scheduleWriteFlush(conn: SerialConnection, delayMs: number): void {
  if (conn.writeTimer || !conn.connected) return;
  conn.writeTimer = setTimeout(() => flushNextWrite(conn), delayMs);
}

function flushNextWrite(conn: SerialConnection): void {
  conn.writeTimer = null;
  if (!conn.connected) return;
  // Half-duplex quiesce: while a board is streaming a photo up this port,
  // hold our own writes. HWCDC drops blocks under full-duplex traffic (the
  // ack-only-keepalive lesson, in the other direction) — daemon broadcasts
  // landing mid-upload cost ~2 chunk lines per photo regardless of the
  // board's TX pacing. Captures run seconds; the queue just waits.
  if (serialQuiesceCheck?.(conn.port)) {
    scheduleWriteFlush(conn, 100);
    return;
  }
  const json = conn.writeQueue.shift();
  if (!json) return;
  if (conn.fd == null) {
    closeConnection(conn);
    return;
  }

  writeToFd(conn.fd, json + '\n')
    .then(() => {
      conn.lastWriteAt = Date.now();
      if (conn.writeQueue.length > 0) {
        scheduleWriteFlush(conn, SERIAL_WRITE_INTERVAL_MS);
      }
    })
    .catch((err) => {
      if (isRetryableSerialIoError(err)) {
        conn.writeQueue.unshift(json);
        scheduleWriteFlush(conn, SERIAL_WRITE_INTERVAL_MS);
        return;
      }
      debug('ESP32', `Serial write error on ${conn.port}: ${err.message}`);
      closeConnection(conn);
    });
}

function sendDeviceInfoRequest(conn: SerialConnection): void {
  conn.lastDeviceInfoRequestAt = Date.now();
  conn.deviceInfoRequestsSent++;
  sendToConnection(conn, JSON.stringify({ type: 'device_info_request' }), true);
}

function sendSerialKeepalive(conn: SerialConnection): void {
  // ESP32 marks USB as connected only after successfully parsing recent JSON.
  // Keep this independent from larger state/session payloads so display
  // reconnect overlays do not flap when a board is slow to parse UI updates.
  conn.writeQueue = conn.writeQueue.filter((queued) => queued !== SERIAL_KEEPALIVE_JSON);
  sendToConnection(conn, SERIAL_KEEPALIVE_JSON, true);
}

/**
 * Register a callback that returns the current state_update event.
 * Used to send periodic heartbeats so ESP32 gets data even without
 * state changes (e.g., after reboot while bridge is idle).
 */
export function setESP32StateProvider(provider: () => BridgeEvent | null): void {
  stateProvider = provider;
}

/**
 * Register a callback that returns the current usage_update event.
 * Heartbeat sends both state + usage every cycle so ESP32 stays in sync.
 */
export function setESP32UsageProvider(provider: () => BridgeEvent | null): void {
  usageProvider = provider;
}

/**
 * Register a callback that returns the current display_state event.
 * display_state is otherwise edge-triggered (on change + on connect); a board
 * that misses the wake edge (half-open serial, daemon handoff) would stay
 * dark until power-cycled. The heartbeat re-sync makes it self-heal.
 */
export function setESP32DisplayStateProvider(provider: () => BridgeEvent | null): void {
  displayStateProvider = provider;
}

/**
 * Register a callback that returns the current sessions_list event.
 * Like display_state it is otherwise edge-triggered (on change + on connect);
 * a board that (re)connects during a quiet window — daemon handoff, half-open
 * serial — would sit on an empty roster ("no active sessions") until the next
 * unrelated session change. The heartbeat re-sync makes it self-heal.
 */
export function setESP32SessionsListProvider(provider: () => BridgeEvent | null): void {
  sessionsListProvider = provider;
}

/**
 * Register a provider that returns all initial state events (state + usage + sessions).
 * Called when a new ESP32 device connects to send full state immediately.
 */
export function setESP32InitialStateProvider(provider: () => BridgeEvent[]): void {
  initialStateProvider = provider;
}

/**
 * Register a handler for messages received from ESP32 devices.
 * Called with (portPath, parsedMessage) for each JSON message.
 */
export function onESP32Message(handler: (port: string, msg: ESP32ToHostMessage) => void): void {
  messageHandler = handler;
}

let heartbeatCount = 0;
function sendHeartbeat(): void {
  if (connections.length === 0) return;
  heartbeatCount++;

  for (const conn of connections) {
    if (conn.connected) sendSerialKeepalive(conn);
    // Refresh the identity snapshot about once a minute even after a fresh
    // device_info landed — its debug counters (sessionCount/timelineCount)
    // are point-in-time, and a connect-moment snapshot reading "0" on
    // /devices masquerades as "board parses nothing".
    if (conn.deviceInfoFresh && Date.now() - conn.lastDeviceInfoRequestAt > 60_000) {
      sendDeviceInfoRequest(conn);
    }
  }

  // Send state_update (stripped for serial — smaller payload)
  if (stateProvider) {
    const event = stateProvider();
    if (event) {
      for (const conn of connections) {
        sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
      }
    }
  }

  // Re-sync display_state every cycle. It is edge-triggered elsewhere, and a
  // board that misses a wake edge would otherwise stay blacked out until the
  // next reconnect or a power cycle (payload is ~70 bytes; the firmware
  // handler is idempotent).
  if (displayStateProvider) {
    const event = displayStateProvider();
    if (event) {
      for (const conn of connections) {
        sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
      }
    }
  }

  // Re-sync sessions_list every cycle for the same reason: it is edge-triggered
  // elsewhere, so a board that reconnects during a quiet window shows "no active
  // sessions" until the next session change. Only send once a device has
  // identified (matches the sessions_list gating in the broadcast path).
  if (sessionsListProvider) {
    const event = sessionsListProvider();
    if (event) {
      for (const conn of connections) {
        if (!hasLiveDeviceInfo(conn)) continue;
        sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
      }
    }
  }

  // Usage snapshots are authoritative, including an empty snapshot that
  // retracts retired limits. Presence of Claude 5H is not a delivery gate.
  if (usageProvider) {
    const event = usageProvider();
    if (event) {
      for (const conn of connections) {
        if (!hasLiveDeviceInfo(conn)) continue;
        sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
      }
    }
  }

  // Retry device identification. Some boards answer heartbeats/provisioning
  // but miss the first request after USB reset; without a retry they stay
  // anonymous and surfaces render them as reconnecting.
  //
  // Gate on deviceInfoFresh, NOT conn.deviceInfo: a cache-seeded connection has
  // a non-null (stale) deviceInfo but deviceInfoFresh=false. Keying off
  // conn.deviceInfo froze such a connection at the cache seed forever — a board
  // reflashed/OTA-updated on the same port (e.g. trmnl_75 round8→round9) would
  // keep reporting its old buildHash/no-OTA because no path ever re-requested.
  // deviceInfoFresh only flips true once a LIVE device_info lands on THIS
  // connection, so a fresh board stops the retries (capped at MAX) as before.
  const now = Date.now();
  for (const conn of connections) {
    if (!shouldRetryDeviceInfoIdentify(conn, now)) continue;
    const seeded = conn.deviceInfo ? ' (cache-seeded — refreshing identity)' : '';
    debug('ESP32', `${conn.port}: no live device_info yet${seeded} — retrying request`);
    sendDeviceInfoRequest(conn);
  }

  // Check for stale connections and trigger recovery
  checkStaleConnections();
}

/**
 * A connection that opened cleanly but has never spoken the AgentDeck protocol:
 * no device_info, no cached board for this port, and not a single valid JSON
 * line read. Strong evidence it's a foreign device (e.g. a TRMNL panel) we
 * should stop holding/resetting rather than an AgentDeck board that's just slow.
 */
/** @internal Exported for testing only */
export function isUnidentifiedForeign(conn: SerialConnection): boolean {
  return !conn.deviceInfo?.board && !lastKnownDeviceInfoByPort.has(conn.port) && conn.lastReadAt === 0;
}

/**
 * A CDC port that IS an AgentDeck board (live device_info, or a cached board for
 * this port) yet has produced no read since this (re)connection. A healthy board
 * answers device_info/keepalive within seconds, so lastReadAt===0 well past a
 * generous grace means a half-open USB-CDC pipe (board reset / re-enumerated)
 * that heartbeat writes will never revive — the FD must be recycled so re-poll
 * re-probes. Mutually exclusive with isUnidentifiedForeign (this REQUIRES an
 * identified board; that one requires none).
 */
/** @internal Exported for testing only */
export function isHalfOpenIdentifiedCdc(
  conn: Pick<SerialConnection, 'port' | 'deviceInfo' | 'lastReadAt' | 'connectedAt'>,
  now = Date.now(),
): boolean {
  const isCDC = /usbmodem|ttyACM/.test(conn.port);
  if (!isCDC) return false;
  const isIdentified = Boolean(conn.deviceInfo?.board) || lastKnownDeviceInfoByPort.has(conn.port);
  return isIdentified && conn.lastReadAt === 0 && (now - conn.connectedAt) > CDC_SILENT_READ_TIMEOUT_MS;
}

/**
 * A UART port that IS an AgentDeck board and used to read, but has been
 * RX-silent past UART_SILENT_READ_TIMEOUT_MS. Half-open mirror of
 * isHalfOpenIdentifiedCdc for mid-life RX death: successful heartbeat writes
 * keep the write-death clause from ever firing, so without this check the
 * zombie FD is held forever and the board can never be DTR/RTS-recycled.
 * (2026-07-17 live case: ips_10 + ulanzi_tc001 + ttgo silent 4–20+ min with
 * transportOpen=true, lastWriteSecondsAgo=0.)
 */
/** @internal Exported for testing only */
export function isSilentIdentifiedUart(
  conn: Pick<SerialConnection, 'port' | 'deviceInfo' | 'lastReadAt'>,
  now = Date.now(),
): boolean {
  const isCDC = /usbmodem|ttyACM/.test(conn.port);
  if (isCDC) return false;
  const isIdentified = Boolean(conn.deviceInfo?.board) || lastKnownDeviceInfoByPort.has(conn.port);
  return isIdentified && conn.lastReadAt > 0 && (now - conn.lastReadAt) > UART_SILENT_READ_TIMEOUT_MS;
}

/**
 * Whether the periodic heartbeat should (re)send a device_info_request to
 * re-identify this connection. Keys off deviceInfoFresh (a LIVE reply on THIS
 * connection), NOT conn.deviceInfo — a cache-seeded connection carries a stale
 * deviceInfo but deviceInfoFresh=false and must keep re-requesting until the
 * board answers, so a reflashed/OTA-updated board on the same port refreshes
 * its buildHash/OTA fields instead of freezing at the cache seed. Capped by
 * DEVICE_INFO_MAX_REQUESTS and paced by DEVICE_INFO_RETRY_MS.
 */
/** @internal Exported for testing only */
export function shouldRetryDeviceInfoIdentify(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfoFresh' | 'deviceInfoRequestsSent' | 'lastDeviceInfoRequestAt'>,
  now = Date.now(),
): boolean {
  if (!conn.connected || conn.deviceInfoFresh) return false;
  if (conn.deviceInfoRequestsSent >= DEVICE_INFO_MAX_REQUESTS) return false;
  if (now - conn.lastDeviceInfoRequestAt < DEVICE_INFO_RETRY_MS) return false;
  return true;
}

/** A board-reported RSSI in dBm, or undefined when absent or implausible. */
export function sanitizeRssiDbm(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -120 || value >= 0) return undefined;
  const rounded = Math.round(value);
  return rounded < 0 ? rounded : undefined;
}

function denylistForeignPort(port: string, reason: string): void {
  foreignDenylistUntil.set(port, Date.now() + FOREIGN_DENYLIST_COOLDOWN_MS);
  foreignProbeFailures.delete(port);
  const minutes = Math.round(FOREIGN_DENYLIST_COOLDOWN_MS / 60000);
  // An identified AgentDeck board reaching the denylist means its USB link is
  // dead in one direction; that is a user-visible outage, not probe noise
  // (2026-09-26: a round AMOLED sat here silently for hours on debug-only logs).
  const board = lastKnownDeviceInfoByPort.get(port)?.board;
  if (board) log(`ESP32 serial ${port} (${board}) sends nothing back — skipping it for ${minutes}min (${reason})`);
  else debug('ESP32', `Denylisting non-AgentDeck port ${port} for ${minutes}min (${reason})`);
}

/** @internal Exported for testing only. True if the port is in active cooldown. */
export function isForeignPortDenylisted(port: string, now = Date.now()): boolean {
  const until = foreignDenylistUntil.get(port);
  return until != null && until > now;
}

/**
 * @internal Exported for testing only. Put fake connections in front of the
 * fan-outs; returns a function that restores the real list.
 */
export function __setConnectionsForTest(next: SerialConnection[]): () => void {
  const previous = connections;
  connections = next;
  return () => { connections = previous; };
}

/** @internal Exported for testing only. Clear all foreign-port tracking state. */
export function __resetForeignPortState(): void {
  foreignProbeFailures.clear();
  foreignDenylistUntil.clear();
}

/** @internal Exported for testing only.
 *  Count a failed identification cycle; denylist once it crosses the threshold. */
export function recordForeignProbeFailure(port: string): void {
  const next = (foreignProbeFailures.get(port) ?? 0) + 1;
  foreignProbeFailures.set(port, next);
  if (next >= FOREIGN_MAX_PROBE_FAILURES) {
    denylistForeignPort(port, `${next} failed probes`);
  }
}

/**
 * Check for stale connections (no read for >60s) and close them.
 * This allows re-poll to automatically reconnect devices that stopped responding.
 */
function checkStaleConnections(): void {
  const now = Date.now();
  let staleCount = 0;

  for (const conn of connections) {
    if (!conn.connected) continue;

    const isCDC = /usbmodem|ttyACM/.test(conn.port);
    const hasRead = conn.lastReadAt > 0;
    const readAge = hasRead ? now - conn.lastReadAt : now - conn.connectedAt;
    const writeAge = now - conn.lastWriteAt;

    // For CDC ports, do not close due to lack of read traffic if write is active and healthy.
    if (isCDC) {
      // A held-open CDC port that never identifies is a foreign device; denylist
      // it so we stop occupying it (CDC ports aren't otherwise reaped on silence).
      if (isUnidentifiedForeign(conn) && (now - conn.connectedAt) > FOREIGN_CDC_GRACE_MS) {
        denylistForeignPort(conn.port, 'CDC never identified');
        closeConnection(conn);
        staleCount++;
        continue;
      }
      // A CDC port whose board is identified but has read nothing since connect is
      // half-open (board reset, RX pipe dead). Recycle the FD so re-poll re-probes;
      // the reopen's DTR/RTS toggle may itself revive the board. Feed the foreign
      // probe-failure counter so a permanently-dead board denylists after a few
      // strikes instead of getting DTR/RTS-reset every grace window.
      if (isHalfOpenIdentifiedCdc(conn, now)) {
        log(`ESP32 serial ${conn.port} (${conn.deviceInfo?.board ?? lastKnownDeviceInfoByPort.get(conn.port)?.board ?? 'unknown'}) read nothing for ${Math.round(CDC_SILENT_READ_TIMEOUT_MS / 1000)}s after connect — recycling`);
        recordForeignProbeFailure(conn.port);
        closeConnection(conn);
        staleCount++;
        continue;
      }
      if (writeAge > STALE_THRESHOLD_MS) {
        debug('ESP32', `Stale CDC connection (no write for >60s): ${conn.port}`);
        closeConnection(conn);
        staleCount++;
      }
      continue;
    }

    // Identified UART that read before but went RX-silent: the dual clause
    // below requires writeAge > 60s too, which 5s heartbeat writes prevent
    // forever. Recycle regardless of write health; re-poll's reopen (DTR/RTS
    // toggle) resets the board.
    if (isSilentIdentifiedUart(conn, now)) {
      debug('ESP32', `Half-open UART (identified, RX silent ${Math.floor(readAge / 1000)}s, writes healthy): ${conn.port} — recycling`);
      closeConnection(conn);
      staleCount++;
      continue;
    }

    if ((!hasRead && readAge > INITIAL_READ_TIMEOUT_MS) ||
        (hasRead && readAge > STALE_THRESHOLD_MS && writeAge > STALE_THRESHOLD_MS)) {
      debug('ESP32', `Stale connection detected: ${conn.port} (${Math.floor(readAge / 1000)}s ${hasRead ? 'since last read' : 'without initial read'}, ${Math.floor(writeAge / 1000)}s since write)`);
      // A UART port closed before ever identifying counts as a foreign probe
      // failure; enough failures denylist it so we stop reopening (and resetting) it.
      if (isUnidentifiedForeign(conn)) recordForeignProbeFailure(conn.port);
      closeConnection(conn);
      staleCount++;
    }
  }

  if (staleCount > 0) {
    // Remove stale connections immediately, then trigger re-poll
    connections = connections.filter(c => c.connected);
    debug('ESP32', `Closed ${staleCount} stale connection(s), re-polling...`);
    pollForDevices().catch(err => {
      debug('ESP32', `Re-poll after stale cleanup failed: ${err.message}`);
    });
  }
}

/**
 * Start ESP32 serial bridge.
 * Detects USB serial ports and opens connections.
 * Call broadcast() to send events to all connected ESP32 devices.
 *
 * Non-blocking: initial device detection runs in background so a hung
 * USB port (stty stuck in kernel I/O) cannot block bridge startup.
 */
export function startESP32Serial(): void {
  if (!serialStopped) return;
  serialStopped = false;
  serialOpenGeneration++;
  loadDeviceInfoCache();

  // A flash may be in flight from BEFORE this process existed. The recorded
  // failure was never the daemon that was asked to stand down — it was the one
  // that respawned underneath the write and reopened every port. An in-process
  // pause cannot span a respawn; the lease file can, so it is read here.
  const lease = readLease();
  if (lease) {
    debug(
      'ESP32',
      `serial suspended by flash lease until ${new Date(lease.until).toISOString()}` +
        `${lease.board ? ` (${lease.board})` : ''} — not opening any port`,
    );
  }

  // Fire-and-forget initial detection (non-blocking)
  pollForDevices().catch(err => {
    debug('ESP32', `Initial poll failed: ${err.message}`);
  });

  // Poll for new/disconnected devices every 10 seconds
  pollTimer = setInterval(() => {
    pollForDevices().catch(err => {
      debug('ESP32', `Poll failed: ${err.message}`);
    });
  }, 10000);

  // Heartbeat: send current state every 5 seconds so ESP32 stays in sync
  heartbeatTimer = setInterval(sendHeartbeat, 5000);

  debug('ESP32', 'Serial bridge started');
}

async function pollForDevices(): Promise<void> {
  if (serialStopped || pollInProgress) return;
  // Checked at the top of the poll, not on a timer: a timer that fires late on
  // a sleeping laptop would extend the suspension past what was promised, and a
  // read-time check self-heals if the flasher dies mid-write. Nothing has to run
  // to end the lease — it simply stops being true.
  const lease = readLease();
  if (lease) {
    debug('ESP32', `poll skipped — flash lease active for ${Math.ceil((lease.until - Date.now()) / 1000)}s`);
    return;
  }
  const generation = serialOpenGeneration;
  const current = () => !serialStopped && generation === serialOpenGeneration && !readLease();
  pollInProgress = true;

  try {
    const ports = [...new Set(await serialDiscoveryIO.detect())];
    if (!current()) return;

    const portSet = new Set(ports);

    // Forget foreign-port state for ports that are gone (a replug re-probes
    // fresh) or whose cooldown has elapsed. Then skip ports still in cooldown so
    // we don't reopen — and reset — a non-AgentDeck device every poll.
    const nowTs = Date.now();
    for (const [p, until] of [...foreignDenylistUntil]) {
      if (until <= nowTs || !portSet.has(p)) foreignDenylistUntil.delete(p);
    }
    for (const p of [...foreignProbeFailures.keys()]) {
      if (!portSet.has(p)) foreignProbeFailures.delete(p);
    }
    // A wedged bridge stays enumerated, so a vanished port was unplugged /
    // power-cycled / re-enumerated — the wedge may be gone. Forget its
    // open-failure backoff so a re-plug retries immediately.
    for (const p of [...openFailures.keys()]) {
      if (!portSet.has(p)) openFailures.delete(p);
    }
    for (const [p, until] of [...boardHoldUntil]) {
      if (until <= nowTs) boardHoldUntil.delete(p);
    }
    const allowedPorts = ports.filter((p) => {
      if (boardHoldUntil.has(p)) return false;
      const until = foreignDenylistUntil.get(p);
      if (until && until > nowTs) {
        debug('ESP32', `Skipping denylisted non-AgentDeck port ${p} (${Math.ceil((until - nowTs) / 1000)}s left)`);
        return false;
      }
      return true;
    });

    // Remove disconnected or unplugged ports. Read silence alone is handled
    // separately so half-duplex-but-rendering boards are not reset every minute.
    connections = connections.filter(c => {
      if (!c.connected) {
        closeConnection(c);
        return false;
      }
      if (!portSet.has(c.port)) {
        debug('ESP32', `Serial port disappeared: ${c.port}`);
        closeConnection(c);
        return false;
      }
      return true;
    });

    // Add new ports (denylisted foreign ports are excluded via allowedPorts)
    for (const port of allowedPorts) {
      if (!current()) return;
      if (connections.some(c => c.port === port) || openingPorts.has(port)) continue;

      // Open-failure backoff: don't re-open (and DTR-reset) a wedged port every
      // poll. openPort() itself records/clears the failure; here we just skip
      // while the escalating backoff window has not elapsed.
      const of = openFailures.get(port);
      if (of && (nowTs - of.lastAttempt) < serialOpenFailureBackoffMs(of.count, of.isPermanent)) {
        continue;
      }

      openingPorts.add(port);
      try {
        const conn = await serialDiscoveryIO.open(port);
        // Re-checked AFTER the await: a flash lease may have been taken while
        // this open was in flight, and adopting the connection now would hand
        // the flasher's TTY back to the heartbeat writer.
        const stale = !current();
        if (conn && !stale && !connections.some(c => c.port === port)) {
          connections.push(conn);
          serialDiscoveryIO.activate(conn);
        } else if (conn) {
          if (stale) debug('ESP32', `Discarding open of ${port} — ports were released mid-open`);
          conn.connected = false;
          closeConnection(conn);
        }
        if (stale) return;
      } finally {
        openingPorts.delete(port);
      }
    }
  } finally {
    pollInProgress = false;
  }
}

/**
 * Broadcast a BridgeEvent to all connected ESP32 devices via serial.
 */
export function broadcastESP32(event: BridgeEvent): void {
  if (connections.length === 0) return;
  if (!FORWARDED_EVENTS.has(event.type)) return;

  // Debug: log sessions_list and state_update details for ESP32 troubleshooting
  if (event.type === 'sessions_list') {
    const e = event as any;
    const summary = (e.sessions || []).map((s: any) =>
      `${s.agentType}:${s.state ?? '?'}(${s.alive ? 'alive' : 'dead'})`
    ).join(', ');
    debug('ESP32', `→ sessions_list: [${summary}]`);
  } else if (event.type === 'state_update') {
    const e = event as any;
    debug('ESP32', `→ state_update: agent=${e.agentType} state=${e.state}`);
  }

  for (const conn of connections) {
    if (event.type === 'sessions_list' && !hasLiveDeviceInfo(conn)) continue;
    sendEventToBoard(conn, event);
  }
}

/**
 * Queue one forwarded event for one board, shaped by prepareForSerial. A live
 * Claude tool row is dropped here (a history frame loses its tool rows inside
 * prepareForSerial): boards never opt in to them, and over WiFi the daemon's
 * event transformer drops them, so without this the same board showed a
 * different timeline on USB.
 * @internal Exported for testing only
 */
export function sendEventToBoard(conn: SerialConnection, event: BridgeEvent): void {
  if (event.type === 'timeline_event' && isToolEventRow((event as { entry?: unknown }).entry)) return;
  sendToConnection(conn, JSON.stringify(prepareForSerial(event, conn)));
}

/**
 * Send a WiFi provision message to a specific ESP32 device by port path.
 */
export function sendWifiProvision(port: string, msg: WifiProvisionMessage): boolean {
  const conn = connections.find(c => c.port === port && c.connected);
  if (!conn) return false;
  writeWifiProvision(conn, msg);
  debug('ESP32', `→ ${port}: wifi_provision (SSID: ${msg.ssid})`);
  return true;
}

/**
 * Send WiFi provision to every connected ESP32 that does not already hold it.
 * Each board is compared against the credential id this very message carries.
 */
export function sendWifiProvisionToAll(msg: WifiProvisionMessage): number {
  return provisionSerialBoards(msg).filter((outcome) => outcome.sent).length;
}

/** What a provision fan-out did with one live serial connection. */
export interface WifiProvisionOutcome {
  port: string;
  /** "" until a board identified over this connection. */
  board: string;
  sent: boolean;
  reason: WifiProvisionReason;
}

/**
 * The provision fan-out, reporting every live connection: the automatic path
 * (a board's device_info) and an operator's request (`POST /esp32/wifi`,
 * `manual`), which the shared decision lets through a provision already sent
 * on the connection and through old firmware's legacy rule.
 */
export function provisionSerialBoards(
  msg: WifiProvisionMessage,
  opts: { manual?: boolean } = {},
): WifiProvisionOutcome[] {
  const outcomes: WifiProvisionOutcome[] = [];
  for (const conn of connections) {
    if (!conn.connected) continue;
    const decision = wifiProvisionDecisionFor(conn, msg.credId ?? null, opts.manual === true);
    const board = conn.deviceInfoFresh ? conn.deviceInfo?.board ?? '' : '';
    if (decision.send) {
      writeWifiProvision(conn, msg);
      debug('ESP32', `→ ${conn.port}: wifi_provision (SSID: ${msg.ssid}; ${decision.reason})`);
    }
    outcomes.push({ port: conn.port, board, sent: decision.send, reason: decision.reason });
  }
  return outcomes;
}

/** @internal Exported for testing only */
export function writeWifiProvision(conn: SerialConnection, msg: WifiProvisionMessage, now = Date.now()): void {
  sendToConnection(conn, JSON.stringify(msg), true);
  conn.provisionSent = true;
  conn.wifiProvisionSentAt = now;
  conn.wifiProvisionAckLedger = wifiProvisionAckWritten(
    conn.wifiProvisionAckLedger ?? WIFI_PROVISION_ACK_LEDGER_EMPTY, now, msg.credId ?? '');
  // The previous answer described the previous credentials.
  conn.wifiProvisionAck = undefined;
}

/**
 * Keep a board's `wifi_provision_ack` as the answer to the latest provision,
 * unless it names an earlier provision's `credId`, or (firmware that names
 * none) a later provision is still owed one: the board answers in order, so
 * that ack is an earlier provision's.
 * @internal Exported for testing only
 */
export function recordWifiProvisionAck(
  conn: SerialConnection,
  msg: { success?: unknown; joined?: unknown; ip?: unknown; error?: unknown; credId?: unknown },
  now = Date.now(),
): void {
  const answer = wifiProvisionAckAnswered(
    conn.wifiProvisionAckLedger ?? WIFI_PROVISION_ACK_LEDGER_EMPTY,
    typeof msg.credId === 'string' ? msg.credId : '',
  );
  conn.wifiProvisionAckLedger = answer.ledger;
  if (!answer.latest) return;
  conn.wifiProvisionAck = parseWifiProvisionAck(msg, now);
}

/** A `wifi_provision_ack` as the daemons record it (shared/esp32-wifi-setup-vectors.json pins it). */
export function parseWifiProvisionAck(
  msg: { success?: unknown; joined?: unknown; ip?: unknown; error?: unknown },
  at: number,
): WifiProvisionAckRecord {
  return {
    success: msg.success === true,
    joined: typeof msg.joined === 'boolean' ? msg.joined : null,
    ip: boardText(msg.ip, 45),
    error: boardText(msg.error, 80),
    at,
  };
}

/**
 * The log line for a board's `wifi_provision_ack`. It says connected only for
 * a board that says it joined: an older board's `success` may mean it only saved
 * the credentials, and its `ip` may be an address from an earlier join.
 */
export function describeWifiProvisionAck(ack: WifiProvisionAckRecord): string {
  if (!ack.success) return `WiFi failed: ${ack.error || 'unknown'}`;
  if (ack.joined === true) return ack.ip ? `WiFi connected: ${ack.ip} \u2713` : 'WiFi connected \u2713';
  if (ack.joined === false) return 'WiFi credentials saved; the board joins when it leaves USB';
  return 'WiFi credentials accepted';
}

/**
 * A string a board reported, stripped of C0 controls and DEL and clipped to
 * `max` UTF-16 units without splitting a surrogate pair; "" for anything but a
 * string. The Swift daemon's `ESP32Serial.boardText` keeps the same units.
 */
function boardText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]/g, '');
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** One live serial board as `GET /esp32/wifi` shows it. */
export interface WifiSetupBoardRow {
  port: string;
  /** "" until a board identified over this connection. */
  board: string;
  wifiConnected: boolean | null;
  wifiRadioParked: boolean | null;
  /**
   * Whether the board's stored credential id is the id of the configured
   * credentials. null when that cannot be told: firmware that predates the id,
   * no configured credentials, no token, or no device_info on this connection.
   * The id itself is never served (with the token it tests password guesses).
   */
  holdsCredentials: boolean | null;
  /** When this daemon last wrote a `wifi_provision` here; 0 = not on this connection. */
  provisionedAt: number;
  ack: WifiProvisionAckRecord | null;
}

/** Every live serial board, judged against the credential id of the configured credentials. */
export function wifiSetupBoards(expectedCredId: string | null): WifiSetupBoardRow[] {
  return connections.filter((conn) => conn.connected).map((conn) => wifiSetupBoardRow(conn, expectedCredId));
}

/** @internal Exported for testing only */
export function wifiSetupBoardRow(
  conn: Pick<SerialConnection, 'port' | 'deviceInfo' | 'deviceInfoFresh' | 'wifiProvisionSentAt' | 'wifiProvisionAck'>,
  expectedCredId: string | null,
): WifiSetupBoardRow {
  const info = conn.deviceInfoFresh ? conn.deviceInfo : null;
  const reported = info?.wifiCredId;
  return {
    port: conn.port,
    board: info?.board ?? '',
    wifiConnected: typeof info?.wifiConnected === 'boolean' ? info.wifiConnected : null,
    wifiRadioParked: typeof info?.wifiRadioParked === 'boolean' ? info.wifiRadioParked : null,
    holdsCredentials: typeof reported === 'string' && expectedCredId ? reported === expectedCredId : null,
    provisionedAt: conn.wifiProvisionSentAt ?? 0,
    ack: conn.wifiProvisionAck ? { ...conn.wifiProvisionAck } : null,
  };
}

/** Whether this process runs the serial channel (a `--local` daemon does not). */
export function esp32SerialRunning(): boolean {
  return pollTimer !== null;
}

/**
 * Push the current pairing token to every serial-attached board that is not
 * already holding it.
 *
 * Deliberately separate from `sendWifiProvisionToAll`, on both axes:
 *  - It is NOT gated on the WiFi auto-provision setting. A board needs a valid
 *    credential whether or not this machine hands out WiFi credentials.
 *  - It does not care whether the board's radio is up. `shouldSendWifiProvision`
 *    skips every `wifiConnected` board on purpose (re-injecting credentials
 *    fights the firmware's radio policy), and that exemption is what left a
 *    fleet of online boards holding a token the daemon had stopped accepting,
 *    with no way to hand them a new one.
 *
 * USB serial is the authoritative credential channel precisely because it is
 * the one that still works when authentication is what is broken.
 */
export function sendAuthProvisionToAll(msg: AuthProvisionMessage): string[] {
  const armed: string[] = [];
  for (const conn of connections) {
    if (!shouldSendAuthProvision(conn, msg.authToken)) continue;
    sendToConnection(conn, JSON.stringify(msg), true);
    conn.authTokenSent = msg.authToken;
    armed.push(conn.port);
    debug('ESP32', `→ ${conn.port}: auth_provision`);
  }
  return armed;
}

/** @internal Exported for testing only */
export function shouldSendAuthProvision(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfo' | 'deviceInfoFresh' | 'authTokenSent'>,
  token: string,
): boolean {
  if (!conn.connected) return false;
  // Only a board that identified on THIS connection. No device_info means no
  // AgentDeck board is confirmed on this tty, and a cache-seeded record
  // describes an earlier connection: the path may now belong to another
  // device, or to a board still booting after the open reset it, which loses
  // the frame while `authTokenSent` stops the retry. The board's own
  // device_info runs this fan-out again.
  if (!conn.deviceInfoFresh || !conn.deviceInfo?.board) return false;
  if (!token) return false;
  return conn.authTokenSent !== token;
}

/**
 * The legacy re-arm (daemon-server.ts): a full `wifi_provision` to a board that
 * stayed silent after `auth_provision`. Unlike the fan-out it skips the
 * credential-id decision, because old firmware can take a token no other way.
 * So it goes only to a board that identified on this connection and reports no
 * credential id. Firmware that knows `wifiCredId` also knows `auth_provision`:
 * its silence is a lost frame, not old firmware, and a full provision would
 * wake a parked radio for credentials it already holds.
 */
export function sendLegacyRearmProvision(port: string, msg: WifiProvisionMessage): boolean {
  const conn = connections.find(c => c.port === port && c.connected);
  if (!conn || !shouldSendLegacyRearm(conn)) return false;
  writeWifiProvision(conn, msg);
  debug('ESP32', `→ ${port}: wifi_provision (legacy re-arm, SSID: ${msg.ssid})`);
  return true;
}

/** @internal Exported for testing only */
export function shouldSendLegacyRearm(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfo' | 'deviceInfoFresh'>,
): boolean {
  if (!conn.connected || !conn.deviceInfoFresh || !conn.deviceInfo?.board) return false;
  return typeof conn.deviceInfo.wifiCredId !== 'string';
}

/**
 * The shared provisioning decision (shared/src/esp32-wifi-provision.ts) for one
 * connection. `expectedCredId` is the id of the provision about to be sent;
 * null falls back to the rule that predates the id: a board reporting saved
 * credentials is left alone (it may have WiFi off on purpose, or be away from
 * its AP, and repeatedly injecting credentials would fight firmware policy).
 */
function wifiProvisionDecisionFor(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfo' | 'deviceInfoFresh' | 'provisionSent'>,
  expectedCredId: string | null,
  manual = false,
): WifiProvisionDecision {
  // Decide on what the board said over THIS connection. A cache-seeded record
  // describes an earlier one (the board may have been wiped, reflashed or
  // swapped since) and never carries the credential id, so it reads as
  // unidentified until the board's own device_info lands, which runs this
  // fan-out again.
  const info = conn.deviceInfoFresh ? conn.deviceInfo : null;
  return wifiProvisionDecision({
    connected: conn.connected,
    provisionSent: conn.provisionSent,
    board: info?.board,
    wifiConfigured: info?.wifiConfigured,
    wifiConnected: info?.wifiConnected,
    wifiRadioParked: info?.wifiRadioParked,
    wifiCredId: info?.wifiCredId,
    expectedCredId,
    // IPS10 carries a daemon endpoint in NVS in addition to WiFi credentials.
    // Refresh it once while USB serial is active and the radio is online, even
    // if the board is already configured/connected; otherwise a stale endpoint
    // can survive and WiFi-only operation keeps dialing the old daemon host.
    refreshIps10Endpoint: true,
    manual,
  });
}

/** @internal Exported for testing only */
export function shouldSendWifiProvision(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfo' | 'deviceInfoFresh' | 'provisionSent'>,
  expectedCredId: string | null = null,
): boolean {
  return wifiProvisionDecisionFor(conn, expectedCredId).send;
}

/** One serial board as /devices shows it. */
export type ESP32DeviceInfoRow = {
  port: string;
  /** True only after device_info arrived on this live serial connection. */
  deviceInfoFresh: boolean;
  lastReadSecondsAgo: number | null;
  board?: string;
  version?: string;
  buildHash?: string;
  buildEpoch?: number;
  wifiConfigured?: boolean;
  wifiConnected?: boolean;
  wifiRadioParked?: boolean;
  uptimeSec?: number;
  otaSupported?: boolean;
  otaSlotCount?: number;
  otaSlotSize?: number;
  otaFreeSketchSpace?: number;
  otaReason?: string;
  rssiDbm?: number;
};

/**
 * Get device info for all connected ESP32 devices.
 */
export function getESP32DeviceInfo(): ESP32DeviceInfoRow[] {
  const now = Date.now();
  return connections
    .filter(c => isResponsive(c, now))
    .map(c => esp32DeviceInfoRow(c, now));
}

/** @internal Exported for testing only */
export function esp32DeviceInfoRow(
  c: Pick<SerialConnection, 'port' | 'deviceInfo' | 'deviceInfoFresh' | 'lastReadAt'>,
  now: number,
): ESP32DeviceInfoRow {
  return {
    port: c.port,
    ...withoutCredId(c.deviceInfo),
    deviceInfoFresh: c.deviceInfoFresh,
    lastReadSecondsAgo: c.lastReadAt > 0 ? Math.floor((now - c.lastReadAt) / 1000) : null,
  };
}

/**
 * A serial path may suppress the same board's WiFi display stream only when
 * it has proved two-way liveness in this daemon lifetime. A cache-seeded CDC
 * descriptor with successful writes but zero reads is not proof that the
 * board received or applied the roster; treating it as live stranded boards
 * on stale session counts while their healthy WiFi socket was muted.
 *
 * @internal Exported for regression tests.
 */
export function isSerialReachableForDedup(
  conn: Pick<SerialConnection, 'connected' | 'deviceInfo' | 'deviceInfoFresh' | 'lastReadAt' | 'lastWriteAt' | 'port' | 'connectedAt'>,
  now = Date.now(),
): boolean {
  return conn.deviceInfoFresh
    && conn.lastReadAt > 0
    && now - conn.lastReadAt <= STALE_THRESHOLD_MS
    && isResponsive(conn, now);
}

/**
 * Board identities currently reachable over a LIVE, responsive USB serial
 * connection (has announced device_info and is actively read/written). The
 * daemon uses this to enforce single-path communication: when a physical board
 * is driven over serial, its WiFi WebSocket copy is redundant and is suppressed
 * (see daemon-server transport dedup). A power-only USB (no enumerated port) or
 * a silent/booting port is NOT responsive, so it never appears here and the
 * board keeps using WiFi — exactly the desired fallback.
 *
 * `ip` is the board's own WiFi IP (when connected), used to confirm the serial
 * connection and the WiFi socket are the same physical unit before deduping.
 */
export function getSerialReachableBoards(): Array<{ board: string; ip?: string }> {
  const now = Date.now();
  const out: Array<{ board: string; ip?: string }> = [];
  for (const c of connections) {
    if (!isSerialReachableForDedup(c, now)) continue;
    const board = c.deviceInfo?.board;
    if (!board) continue;
    out.push({ board, ip: c.deviceInfo?.wifiConnected ? c.deviceInfo?.ip : undefined });
  }
  return out;
}

/**
 * Wake recovery — close stale file descriptors, force immediate re-poll.
 */
export function handleESP32Wake(): void {
  debug('ESP32', `Wake recovery — closing ${connections.length} stale connection(s)`);
  for (const conn of connections) {
    conn.connected = false;
    closeConnection(conn);
  }
  connections = [];
  // Delay re-poll 2s to let USB bus stabilize after wake
  setTimeout(() => {
    pollForDevices().catch(err => {
      debug('ESP32', `Wake poll failed: ${err.message}`);
    });
  }, 2000);
}

/**
 * Stop ESP32 serial bridge and close all connections.
 */
/**
 * Bumped every time the ports are released. An `openPort()` already in flight
 * when that happens carries the OLD generation and must throw its result away.
 *
 * Without it, suspend has a hole exactly where it matters: `pollForDevices`
 * holds a port in `openingPorts` across `await openPort()` — an fd open plus an
 * `stty` exec, hundreds of ms to seconds — and `releaseESP32SerialPorts` only
 * sees `connections`, which that port is not in yet. So a suspend arriving
 * mid-open reports `released: 0`, the CLI logs "Daemon serial suspended", and a
 * second later the open resolves and pushes a live connection holding the fd.
 * The lease then makes `pollForDevices` early-return for the whole flash, so
 * nothing reaps it, while `sendHeartbeat` keeps writing JSON into the same TTY
 * that esptool is writing firmware to. Two writers on one macOS TTY corrupt
 * each other rather than failing cleanly.
 *
 * Same rule as `OpenAttemptToken` in the Swift `ESP32Serial`: teardown must
 * invalidate async work it cannot await.
 */
let serialOpenGeneration = 0;

/**
 * Drop every open serial FD without tearing the bridge down.
 *
 * This is what a flash lease needs and `stopESP32Serial()` is not: the timers
 * stay armed, so once the lease expires the very next poll re-opens whatever is
 * still plugged in — nobody has to remember to resume. Refusing to open (in
 * `pollForDevices`) is only half the job; a port this daemon is ALREADY holding
 * would still block the flasher's own open, and on macOS two readers on one TTY
 * steal each other's bytes rather than failing cleanly.
 */
export function releaseESP32SerialPorts(reason: string): number {
  // Invalidate in-flight opens FIRST, so an open that resolves during this
  // function is discarded rather than pushed onto the list we are clearing.
  serialOpenGeneration++;
  const inFlight = openingPorts.size;
  const released = connections.length;
  for (const conn of connections) {
    conn.connected = false;
    closeConnection(conn);
  }
  connections = [];
  if (released > 0 || inFlight > 0) {
    debug(
      'ESP32',
      `Released ${released} serial port(s)` +
        (inFlight > 0 ? ` and invalidated ${inFlight} in-flight open(s)` : '') +
        `: ${reason}`,
    );
  }
  return released;
}

/**
 * Ports deliberately left closed for one board, by port → hold expiry (epoch ms).
 *
 * A board driven over USB parks its WiFi radio (esp32/src/main.cpp,
 * "serial-primary WiFi radio parking") and only restores it once the host has
 * sent no serial JSON for SERIAL_TIMEOUT_MS. A WiFi OTA to that board therefore
 * needs THIS board's port closed — not every port, which is what the flash
 * lease does — for long enough that the board times serial out and rejoins
 * WiFi. In memory on purpose: a daemon restart drops the hold and reopens.
 */
const boardHoldUntil = new Map<string, number>();

/**
 * Close the serial port of the board `matches` selects and keep it closed for
 * `ms`. Returns the held port, or null when no open serial connection matches.
 */
export function holdESP32SerialBoard(matches: (board: string) => boolean, ms: number, reason: string): string | null {
  const conn = connections.find((c) => c.deviceInfo?.board && matches(c.deviceInfo.board));
  if (!conn) return null;
  boardHoldUntil.set(conn.port, Date.now() + ms);
  connections = connections.filter((c) => c !== conn);
  conn.connected = false;
  closeConnection(conn);
  debug('ESP32', `Holding serial port ${conn.port} (${conn.deviceInfo?.board}) closed for ${Math.ceil(ms / 1000)}s: ${reason}`);
  return conn.port;
}

/** End a hold early; the next poll reopens the port if it is still present. */
export function releaseESP32SerialHold(port: string): void {
  boardHoldUntil.delete(port);
}

export function stopESP32Serial(): void {
  serialStopped = true;
  releaseESP32SerialPorts('serial bridge stopped');
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  messageHandler = null;
  debug('ESP32', 'Serial bridge stopped');
}

/**
 * Get number of connected ESP32 devices.
 */
export function esp32ConnectionCount(): number {
  const now = Date.now();
  return connections.filter(c => isResponsive(c, now)).length;
}

/**
 * Get list of connected ESP32 serial port paths.
 */
export function getESP32Ports(): string[] {
  const now = Date.now();
  return connections.filter(c => isResponsive(c, now)).map(c => c.port);
}

/**
 * Get detailed connection status for all ESP32 devices.
 * Used by /api/status endpoint to show connection health.
 */
export function getSerialConnectionStatus(): Array<{
  port: string;
  connected: boolean;
  board?: string;
  version?: string;
  buildHash?: string;
  buildEpoch?: number;
  wifiConfigured?: boolean;
  wifiConnected?: boolean;
  wifiRadioParked?: boolean;
  uptimeSec?: number;
  otaSupported?: boolean;
  otaSlotCount?: number;
  otaSlotSize?: number;
  otaFreeSketchSpace?: number;
  otaReason?: string;
  timelineCount?: number;
  sessionCount?: number;
  usageFiveH?: number;
  usageCodex5H?: number;
  usageCodex7D?: number;
  processingCount?: number;
  repaintCount?: number;
  fullRefreshCount?: number;
  rssiDbm?: number;
  deviceInfoFresh: boolean;
  transportOpen: boolean;
  lastReadAt: number;
  lastWriteAt: number;
  lastReadSecondsAgo: number | null;
  lastWriteSecondsAgo: number;
  stale: boolean;
}> {
  const now = Date.now();
  return connections.map(c => ({
    port: c.port,
    connected: isResponsive(c, now),
    transportOpen: c.connected,
    board: c.deviceInfo?.board,
    version: c.deviceInfo?.version,
    buildHash: c.deviceInfo?.buildHash,
    buildEpoch: c.deviceInfo?.buildEpoch,
    wifiConfigured: c.deviceInfo?.wifiConfigured,
    wifiConnected: c.deviceInfo?.wifiConnected,
    wifiRadioParked: c.deviceInfo?.wifiRadioParked,
    uptimeSec: c.deviceInfo?.uptimeSec,
    resetReason: c.deviceInfo?.resetReason,
    resetReasonCode: c.deviceInfo?.resetReasonCode,
    otaSupported: c.deviceInfo?.otaSupported,
    otaSlotCount: c.deviceInfo?.otaSlotCount,
    otaSlotSize: c.deviceInfo?.otaSlotSize,
    otaFreeSketchSpace: c.deviceInfo?.otaFreeSketchSpace,
    otaReason: c.deviceInfo?.otaReason,
    timelineCount: c.deviceInfo?.timelineCount,
    sessionCount: c.deviceInfo?.sessionCount,
    usageFiveH: c.deviceInfo?.usageFiveH,
    usageCodex5H: c.deviceInfo?.usageCodex5H,
    usageCodex7D: c.deviceInfo?.usageCodex7D,
    processingCount: c.deviceInfo?.processingCount,
    repaintCount: c.deviceInfo?.repaintCount,
    fullRefreshCount: c.deviceInfo?.fullRefreshCount,
    rssiDbm: c.deviceInfo?.rssiDbm,
    deviceInfoFresh: c.deviceInfoFresh,
    lastReadAt: c.lastReadAt,
    lastWriteAt: c.lastWriteAt,
    lastReadSecondsAgo: c.lastReadAt > 0 ? Math.floor((now - c.lastReadAt) / 1000) : null,
    lastWriteSecondsAgo: Math.floor((now - c.lastWriteAt) / 1000),
    stale: c.connected && !isResponsive(c, now),
  }));
}

export function getSerialLastError(): string | null {
  if (lastErrorByPort.size === 0) return null;
  return Array.from(lastErrorByPort.entries())
    .map(([port, error]) => `${port}: ${error}`)
    .join('; ');
}
