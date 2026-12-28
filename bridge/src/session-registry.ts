import { DEFAULT_DAEMON_PORT_WINDOW, parseDaemonPortWindow, DAEMON_PORT_WINDOW_LIMITS, DAEMON_CONFIGURATION_POLICY, DAEMON_CHECKPOINT_POLICY } from '@agentdeck/shared';
export { DEFAULT_DAEMON_PORT_WINDOW } from '@agentdeck/shared';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, unlinkSync } from 'fs';
import { execSync } from 'child_process';
import { createServer } from 'net';
import { join } from 'path';
import { homedir } from 'os';
import { randomUUID } from 'crypto';
import http from 'http';
import { localHandshakeTimeout } from '@agentdeck/shared/mac-owner-socket';
import { endAfterOwnerCheck, markOwnerVerifiedHealth, socketOwnerProofSupported, swiftOwnerSocketPath } from './local-peer.js';
import { debug, log, logError } from './logger.js';
import { localPeerOwnership, type LocalPeerOwnership } from './auth.js';
import { warmWindowsPeerOwner } from './windows-peer-owner.js';

/** Allow tests to override the data directory via env var */
export function getDataDir(): string {
  return process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck');
}

/**
 * Ordered list of data directories this process should READ from.
 *
 * The App Store macOS build writes its `daemon.json` / `sessions.json`
 * inside its sandbox container, whereas the Node CLI writes to
 * `~/.agentdeck`. Older App Store candidates used an App Group container,
 * so reads keep that path as a legacy fallback.
 * Without cross-reads, `agentdeck claude` launched from Terminal can't
 * see the Swift daemon that's already listening on 9120, and session
 * bridges end up orphaned.
 *
 * Order:
 *   1. `AGENTDECK_DATA_DIR` env override (tests, explicit pinning)
 *   2. `~/.agentdeck`                   (CLI / Homebrew / Node default)
 *   3. App Store sandbox container      (macOS App Store build)
 *   4. Legacy App Store group container (pre-1.0 App Store candidates)
 *
 * Writes stay in the process's own dir via `getDataDir()`. Only reads
 * iterate this list.
 */
export function getCandidateDataDirs(): string[] {
  if (process.env.AGENTDECK_DATA_DIR) return [process.env.AGENTDECK_DATA_DIR];
  const dirs = [join(homedir(), '.agentdeck')];
  if (process.platform === 'darwin') {
    // Avoid reading the App Store sandbox container directly from non-sandboxed
    // Node CLI/daemon, as macOS TCC will block the process and cause it to hang
    // waiting for a permissions dialog that never shows.
    // Instead, rely on port scan/health checks for cross-talk.
    const groupContainer = join(
      homedir(),
      'Library/Group Containers/group.bound.serendipity.agent.deck',
    );
    if (!dirs.includes(groupContainer)) dirs.push(groupContainer);
  }
  return dirs;
}

/**
 * Absolute paths of `daemon.json` files this process should read, in the
 * order defined by `getCandidateDataDirs`. Exposed so hook installers can
 * generate a shell snippet with the same discovery order.
 */
export function getCandidateDaemonJsonPaths(): string[] {
  return getCandidateDataDirs().map((d) => join(d, 'daemon.json'));
}

function getSessionsFile(): string { return join(getDataDir(), 'sessions.json'); }
/** Where THIS process persists the device timeline. Reads may come from any
 *  candidate dir (see `latestTimelinePath`), but the daemon writes only here. */
export function getOwnTimelineFile(): string { return join(getDataDir(), 'timeline.json'); }
function getDaemonFile(): string { return join(getDataDir(), 'daemon.json'); }
export const DAEMON_DEFAULT_PORT = 9120;
/** Documented daemon port window (docs/daemon.md). */
// The discovery window is canonical in shared/src/daemon-parity.ts.

/**
 * Resolve the port window this process works in.
 *
 * The window is a cross-implementation discovery contract, so the default is
 * fixed and every real client scans it. It is overridable ONLY to make an
 * isolated daemon testable: the singleton guard sweeps this range and concedes
 * to any live daemon it finds, which is correct for the machine's one real
 * daemon and is exactly what made a throwaway daemon impossible to start —
 * neither `AGENTDECK_DATA_DIR` nor an explicit `-p` moved the sweep off 9120,
 * so the only way to exercise a posture was to restart the production daemon
 * into it.
 *
 * A daemon started outside the default window is invisible to clients that
 * scan the documented range. That is the point for a test daemon and a
 * footgun for anything else, so `daemon start` says so out loud when the
 * window is not the default.
 *
 * Format: `AGENTDECK_PORT_WINDOW=9200-9209`. Anything unparseable, inverted,
 * or outside 1024–65535 is ignored in favour of the default — a malformed
 * window must not silently disable the guard that prevents two live daemons.
 */
export function resolveDaemonPortWindow(
  raw: string | undefined = process.env.AGENTDECK_PORT_WINDOW,
): readonly [number, number] {
  return parseDaemonPortWindow(raw);
}

/** True when this process is working in the documented window. */
export function isDefaultDaemonPortWindow(
  window: readonly [number, number] = daemonPortWindow(),
): boolean {
  return window[0] === DEFAULT_DAEMON_PORT_WINDOW[0] && window[1] === DEFAULT_DAEMON_PORT_WINDOW[1];
}

/** Daemon port window for THIS process — the default unless overridden.
 *
 *  Resolved per call, not once at import: `daemon start --port-window` sets the
 *  env inside its action, which runs long after this module is imported, so a
 *  module-level constant would freeze the default and make the flag a no-op.
 *  Reading an env var a few dozen times during startup costs nothing. */
export function daemonPortWindow(): readonly [number, number] {
  return resolveDaemonPortWindow();
}

export interface DaemonInfo {
  port: number;
  pid: number;
  startedAt: string;
  httpPort?: number;  // Swift daemon: HTTP server port (may differ from WS port)
  /**
   * The autostart supervisor that started this daemon, when one did
   * (`launchd` / `systemd` / `schtasks`, taken from `AGENTDECK_SUPERVISOR`).
   *
   * Stamped only past a successful bind, so it means "the unit owns the daemon
   * SERVING this port" rather than "the unit launched something". Windows needs
   * it because its task action is a launcher that exits, which leaves the
   * task's own status unable to answer that question (see
   * `daemon-supervisor.ts`). Absent for a hand-started daemon, for the Swift
   * daemon, and for any build predating the stamp — each of which reads as
   * "not supervised", never as unknown.
   */
  startedBy?: string;
}

export interface SessionEntry {
  id: string;
  port: number;
  pid: number;
  projectName: string;
  agentType?: string;
  tmuxSession?: string;
  tty?: string;
  parentTty?: string;
  startedAt: string;
  /** Explicit deck/tab sort override (default 0); lower sorts first. Set via
   *  `agentdeck <agent> --weight <n>`. See shared sortSessions. */
  weight?: number;
}

function ensureDir(): void {
  const dir = getDataDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

function isRegistryPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= DAEMON_PORT_WINDOW_LIMITS.max;
}

function readSessions(): SessionEntry[] {
  // Read sessions.json from each candidate dir and merge — App Store Swift
  // daemon + CLI Node daemon can coexist, and a session bridge started from
  // one world needs to see entries written by the other (so it can avoid
  // port collisions and recognize existing daemons).
  const merged: SessionEntry[] = [];
  const seen = new Set<string>();
  for (const dir of getCandidateDataDirs()) {
    try {
      const data = readFileSync(join(dir, 'sessions.json'), 'utf-8');
      const parsed = JSON.parse(data) as SessionEntry[];
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)
          || !isRegistryPort(entry.port) || !Number.isSafeInteger(entry.pid) || entry.pid <= 0) continue;
        seen.add(entry.id);
        merged.push(entry);
      }
    } catch {
      // Directory missing or unreadable — normal, skip.
    }
  }
  return merged;
}

/** Atomic write: write to temp file then rename to prevent corruption */
function writeSessions(sessions: SessionEntry[]): void {
  ensureDir();
  const dir = getDataDir();
  const tmpFile = join(dir, `.sessions.${randomUUID()}.tmp`);
  writeFileSync(tmpFile, JSON.stringify(sessions, null, 2), 'utf-8');
  renameSync(tmpFile, getSessionsFile());
}

/** Check if a PID is alive */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether a daemon that just lost the bind race for its requested port
 * should concede (exit) to the process currently answering `/health` there.
 *
 * Concede ONLY when the occupant is a verified, distinct, live daemon:
 *  - `mode !== 'daemon'` → a non-daemon (e.g. a session bridge) holds it; do
 *    not concede (caller falls back to a fresh port, preserving prior behavior).
 *  - `mode === 'daemon'` with a numeric `pid` → concede only if that PID is a
 *    live process other than ourselves. A forged or stale `mode:'daemon'`
 *    response with a dead/own/missing-but-claimed PID must NOT evict us.
 *  - `mode === 'daemon'` with no `pid` → trust the mode (e.g. the Swift App
 *    Store daemon omits `pid`), so cross-implementation coexistence still
 *    hands the port over.
 *
 * `aliveCheck` is injectable for tests; defaults to the real PID liveness probe.
 */
export function shouldConcedePortToOccupant(
  occupant: { mode?: string; pid?: number } | null,
  selfPid: number,
  aliveCheck: (pid: number) => boolean = isProcessAlive,
): boolean {
  if (occupant?.mode !== 'daemon') return false;
  const pid = typeof occupant.pid === 'number' ? occupant.pid : null;
  if (pid === null) return true;
  return pid !== selfPid && aliveCheck(pid);
}

/** Remove dead sessions (PID no longer alive) */
function pruneDeadSessions(sessions: SessionEntry[]): SessionEntry[] {
  return sessions.filter((s) => isProcessAlive(s.pid));
}

export function register(entry: SessionEntry): void {
  const sessions = pruneDeadSessions(readSessions());
  // Remove any stale entry with same id
  const filtered = sessions.filter((s) => s.id !== entry.id);
  filtered.push(entry);
  writeSessions(filtered);
  debug('SessionRegistry', `Registered session ${entry.id} on port ${entry.port}`);
}

export function deregister(id: string): void {
  const sessions = readSessions();
  const filtered = sessions.filter((s) => s.id !== id);
  writeSessions(filtered);
  // Clear cached sibling state so stale data doesn't linger
  import('./session-aggregator.js').then(m => m.clearSiblingStateCache(id)).catch(() => {});
  debug('SessionRegistry', `Deregistered session ${id}`);
}

export function removeDaemonSession(entry: Pick<SessionEntry, 'pid' | 'port'>): void {
  const sessions = readSessions();
  const filtered = sessions.filter((s) =>
    !(s.agentType === 'daemon' && s.pid === entry.pid && s.port === entry.port)
  );
  if (filtered.length !== sessions.length) {
    writeSessions(filtered);
    debug('SessionRegistry', `Removed stale daemon session on port ${entry.port} pid=${entry.pid}`);
  }
}

export function listActive(): SessionEntry[] {
  const sessions = readSessions();
  const alive = pruneDeadSessions(sessions);
  // Write back pruned list if any were removed
  if (alive.length !== sessions.length) {
    writeSessions(alive);
  }
  return alive;
}

/** Find an existing live daemon session, if any */
export function findExistingDaemon(): SessionEntry | null {
  const sessions = listActive(); // prunes dead PIDs
  return sessions.find((s) => s.agentType === 'daemon') ?? null;
}

/**
 * Try to bind a TCP server to a port to verify it's actually free.
 * Binds on 0.0.0.0 (all interfaces) — the same address the WebSocket server uses —
 * so a port held by another process on any interface is correctly detected as busy.
 * The original 127.0.0.1 bind missed ports already occupied on 0.0.0.0 (e.g. zombie
 * session bridges), causing findAvailablePort to hand out ports that immediately
 * caused EADDRINUSE on the real server start.
 */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '0.0.0.0');
  });
}

export async function findAvailablePort(opts?: { reserveDaemon?: boolean }): Promise<number> {
  const sessions = listActive();
  const usedPorts = new Set(sessions.map((s) => s.port));
  // Session bridges start from BASE_PORT+1 to reserve 9120 for the daemon.
  const [basePort, maxPort] = daemonPortWindow();
  const startPort = opts?.reserveDaemon ? basePort + 1 : basePort;
  let mine = 0;
  let foreign = 0;
  for (let port = startPort; port <= maxPort; port++) {
    if (usedPorts.has(port)) { mine++; continue; }
    if (await isPortFree(port)) return port;
    foreign++;
  }
  // All ports exhausted — throw instead of silently colliding.
  throw new Error(portExhaustionMessage(basePort, maxPort, mine, foreign));
}

/**
 * Why the window ran out, in the terms the user can act on.
 *
 * The old message said "Stop an existing session first", which names the wrong
 * cause on a shared box: the ports this install can see in its own registry are
 * only the ones it owns. Another OS user's daemon and sessions are invisible
 * here — they show up as ports that simply refuse to bind — and telling that
 * user to stop *their* sessions is advice that cannot work. Counting the two
 * kinds separately is the cheapest honest distinction available without probing
 * socket ownership, which needs a subprocess and is not portable.
 *
 * @internal Exported for the unit test.
 */
export function portExhaustionMessage(
  basePort: number,
  maxPort: number,
  mine: number,
  foreign: number,
): string {
  const parts = [`All AgentDeck ports (${basePort}–${maxPort}) are in use`];
  const detail: string[] = [];
  if (mine > 0) detail.push(`${mine} held by this install's own sessions`);
  if (foreign > 0) detail.push(`${foreign} by processes outside its registry (another user's AgentDeck, or unrelated software)`);
  if (detail.length) parts.push(`: ${detail.join(', ')}`);
  parts.push('.');
  if (mine > 0) parts.push(" Stop an existing session, or");
  else parts.push(' Nothing here can free those ports —');
  parts.push(` give this install its own window with AGENTDECK_PORT_WINDOW=${maxPort + 1}-${maxPort + 20}.`);
  return parts.join('');
}

/** Detect tmux session name if running inside tmux */
export function detectTmuxSession(): string | undefined {
  if (!process.env.TMUX) return undefined;
  try {
    const result = execSync('tmux display-message -p "#S:#I"', {
      encoding: 'utf-8',
      timeout: 2000,
    }).trim();
    return result || undefined;
  } catch {
    return undefined;
  }
}

// ===== daemon.json — daemon port discovery =====

/** Write daemon.json so clients can discover the daemon port */
export function writeDaemonInfo(info: DaemonInfo): void {
  ensureDir();
  const dir = getDataDir();
  const tmpFile = join(dir, `.daemon.${randomUUID()}.tmp`);
  writeFileSync(tmpFile, JSON.stringify(info, null, 2), 'utf-8');
  renameSync(tmpFile, getDaemonFile());
  debug('SessionRegistry', `Wrote daemon.json: port=${info.port} pid=${info.pid}`);
}

/**
 * Restore this daemon's discovery file when an external process deleted or
 * corrupted it while the daemon itself is still healthy.
 *
 * A second live daemon must win ownership of an existing file: overwriting
 * that record would hide a real split-brain instead of resolving it. The
 * caller therefore repairs only missing/malformed records, stale PIDs, or a
 * record for its own PID whose bound port changed.
 *
 * Returns true when the file was rewritten.
 */
export function ensureDaemonInfo(info: DaemonInfo): boolean {
  try {
    const current = JSON.parse(readFileSync(getDaemonFile(), 'utf-8')) as Partial<DaemonInfo>;
    if (
      current.pid === info.pid
      && current.port === info.port
      && (current.httpPort ?? null) === (info.httpPort ?? null)
    ) {
      return false;
    }
    if (
      typeof current.pid === 'number'
      && current.pid !== info.pid
      && isProcessAlive(current.pid)
    ) {
      return false;
    }
  } catch {
    // Missing or malformed — rewrite below.
  }

  writeDaemonInfo(info);
  return true;
}

/** Remove daemon.json on shutdown — try every candidate dir in case a stale
 *  file lingers in a sibling world (e.g. Swift died before cleanup). */
export function removeDaemonInfo(): void {
  let removed = false;
  for (const dir of getCandidateDataDirs()) {
    try {
      unlinkSync(join(dir, 'daemon.json'));
      removed = true;
    } catch {
      // Not present — normal.
    }
  }
  if (removed) debug('SessionRegistry', 'Removed daemon.json');
}

/**
 * Read daemon.json from the first candidate dir that has a valid, live
 * entry. Iterates `getCandidateDataDirs()` so CLI processes can discover
 * an App Store Swift daemon's info in the group container, and vice
 * versa. Stale entries (dead PID) are pruned from the dir that owned
 * them — never cross-dir — to avoid deleting the other world's live file.
 */
export function readDaemonInfo(): DaemonInfo | null {
  for (const dir of getCandidateDataDirs()) {
    const path = join(dir, 'daemon.json');
    try {
      const data = readFileSync(path, 'utf-8');
      const info = JSON.parse(data) as DaemonInfo;
      if (!info || !isRegistryPort(info.port) || !Number.isSafeInteger(info.pid) || info.pid <= 0) continue;
      if (info.httpPort !== undefined && !isRegistryPort(info.httpPort)) continue;
      if (info.pid && isProcessAlive(info.pid)) {
        return info;
      }
      // Stale entry — only prune if this is our own dir. Cross-dir write
      // is risky (permission boundaries, group container sandbox).
      if (dir === getDataDir()) {
        try { unlinkSync(path); } catch { /* ignore */ }
      }
    } catch {
      // Missing or unparseable — fall through to next candidate.
    }
  }
  return null;
}

type DaemonHealth = {
  mode?: string;
  pid?: number;
  isSwift?: boolean;
  build?: string;
  sameSocketControl?: boolean;
  pairingToken?: string;
  pairingRetirement?: unknown;
  pairingRotation?: boolean;
  posture?: { loopbackOnly?: boolean; noDeviceModules?: boolean };
};

/**
 * Probe a port's /health endpoint to check if a daemon is already running there.
 * Returns the health JSON if it's a daemon, null otherwise.
 * Discovery and exit probes stop after 2 s. An explicit status
 * query over macOS TCP waits for the two sequential account checks.
 *
 * The Swift App Store daemon serves its HTTP endpoints (including `/health`)
 * on a dedicated port that may differ from the WS port. Callers should pass
 * `httpPort` from `DaemonInfo` when available; otherwise the same `port` is
 * used (Node daemon unifies HTTP + WS on one port).
 */
export async function probeDaemonHealth(port: number, purpose: 'discovery' | 'status' = 'discovery'): Promise<DaemonHealth | null> {
  return (await readDaemonHealth(port, purpose)) ?? null;
}

// Discovery may ignore a slow listener. During handover an unfinished
// ownership check or a timed-out HTTP request is no evidence of exit.
// Keep that uncertainty private to the poller and preserve the public API.
async function readDaemonHealth(
  port: number,
  purpose: 'discovery' | 'status',
): Promise<DaemonHealth | null | undefined> {
  if (process.platform === 'win32') await warmWindowsPeerOwner();
  return new Promise((resolve) => {
    const socketPath = swiftOwnerSocketPath(port);
    const req = http.request({ hostname: '127.0.0.1', port, socketPath, path: '/health', agent: false }, res => {
      const parts: Buffer[] = [];
      let bytes = 0;
      if (res.statusCode !== 200) {
        finish(null);
        return;
      }
      res.on('error', () => finish(undefined));
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) finish(null);
        else parts.push(chunk);
      });
      res.on('end', () => {
        try {
          const health = JSON.parse(Buffer.concat(parts).toString('utf8'));
          if (!health || typeof health !== 'object' || Array.isArray(health)) { finish(null); return; }
          if (socketOwnerProofSupported) markOwnerVerifiedHealth(health);
          finish(health);
        } catch {
          finish(null);
        }
      });
    });
    // On a busy Mac the client can spend over 5 s identifying the listener
    // before sending GET. The server then identifies the client independently.
    const timeoutMs = purpose === 'status' ? localHandshakeTimeout(2_000, socketPath, 2) : 2_000;
    const timeout = setTimeout(() => finish(undefined), timeoutMs);
    function finish(result: Parameters<typeof resolve>[0]) {
      clearTimeout(timeout);
      req.destroy();
      resolve(result);
    }
    req.on('error', (error: NodeJS.ErrnoException) => {
      finish(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? null : undefined);
    });
    if (socketPath) req.end();
    else endAfterOwnerCheck(req);
  });
}

/**
 * Sweep the daemon port window for live daemons that file-based discovery
 * cannot see. Two blind spots make this necessary:
 *  - The App Store Swift daemon writes `daemon.json` into its private sandbox
 *    container, which `getCandidateDataDirs()` cannot read.
 *  - Transient 9120 contention can bump a daemon to a fallback port (9121+),
 *    where the default-port probe never looks.
 * Probes all window ports concurrently (localhost refusals resolve instantly)
 * and returns every occupant whose `/health` reports `mode: 'daemon'`.
 */
export async function scanDaemonPortWindow(
  skip: ReadonlySet<number> = new Set(),
  window: readonly [number, number] = daemonPortWindow(),
): Promise<Array<{ port: number; health: { mode?: string; pid?: number; isSwift?: boolean } }>> {
  const ports: number[] = [];
  for (let p = window[0]; p <= window[1]; p++) {
    if (!skip.has(p)) ports.push(p);
  }
  const probes = await Promise.all(
    ports.map(async (port) => ({ port, health: await probeDaemonHealth(port) })),
  );
  return probes.filter((r): r is { port: number; health: NonNullable<typeof r.health> } =>
    r.health?.mode === 'daemon');
}

/**
 * Poll a port's `/health` until the daemon there stops answering, or the
 * timeout expires. Used after `requestDaemonShutdown()` instead of a fixed
 * sleep: the Swift daemon tears down device modules (serial, ADB reverse,
 * BLE) during shutdown, and taking over before it finishes leaves two owners
 * briefly contending for the same tty / adb reverse mapping.
 * Returns true once the daemon is gone.
 */
export async function waitForDaemonExit(port: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  // timeoutMs bounds polling. Let an in-flight probe finish its normal
  // check so a short polling interval cannot hide an actual HTTP response.
  for (;;) {
    const result = await readDaemonHealth(port, 'discovery');
    if (result === null) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** One bind attempt. Resolves true when the port accepted a listener. */
function probePortBindable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    // Match the daemon's own bind (IPv4 loopback-reachable, not ::1) so the
    // probe answers the question the daemon will actually ask.
    probe.listen(port, '0.0.0.0');
  });
}

/**
 * Poll until `port` can actually be bound, or the timeout expires.
 *
 * `waitForDaemonExit` proves something different and weaker: that the daemon
 * stopped ANSWERING. Between "stopped answering" and "port is free" sits the
 * socket close, and on the Swift side that gap is real — its servers release
 * the port with `NWListener.cancel()`, which returns immediately and tears down
 * asynchronously. Binding into that gap is not a hypothetical: on 2026-08-06
 * `agentdeck daemon start` reported "App daemon yielded port 9120", bound
 * ~300ms later, hit EADDRINUSE, and fell back to 9121 — leaving the canonical
 * port owned by nobody and every client that resolves 9120 blind.
 *
 * Returns true once a bind succeeded.
 */
export async function waitForPortBindable(port: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await probePortBindable(port)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/**
 * Request another daemon to shutdown (used to clear Swift daemon when CLI starts)
 */
export function requestDaemonShutdown(port: number): Promise<void> {
  return new Promise((resolve) => {
    const socketPath = swiftOwnerSocketPath(port);
    const req = http.request({
      socketPath,
      hostname: '127.0.0.1',
      agent: false,
      port,
      path: '/shutdown',
      method: 'POST',
      timeout: 2000
    }, (res) => {
      res.on('data', () => {});
      res.on('end', () => { resolve(); });
    });
    req.on('error', () => resolve());
    req.on('timeout', () => { req.destroy(); resolve(); });
    if (socketPath) req.end();
    else endAfterOwnerCheck(req);
  });
}

/**
 * Ask an app-owned Swift in-process daemon to YIELD the canonical port (POST
 * /stand-down) so this CLI daemon can take over with the full feature set.
 * Unlike `/shutdown`, this keeps the macOS app running — it just demotes its
 * daemon to a client of the incoming CLI daemon. Returns true if the daemon
 * acknowledged (HTTP 2xx). The caller should then `waitForDaemonExit()` for the
 * port to clear before binding.
 */
export async function requestDaemonStandDown(port: number): Promise<boolean> {
  const call = (path: string, body?: object): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
    const socketPath = swiftOwnerSocketPath(port);
    const req = http.request({
      socketPath,
      hostname: '127.0.0.1',
      agent: false,
      port,
      path,
      method: 'POST',
      headers: { 'X-AgentDeck-Checkpoint': '1', [DAEMON_CONFIGURATION_POLICY.handoverHeader]: String(DAEMON_CONFIGURATION_POLICY.version), 'Content-Type': 'application/json' },
      timeout: 2000,
    }, (res) => {
      let payload = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        payload += chunk;
        if (Buffer.byteLength(payload) > DAEMON_CHECKPOINT_POLICY.maxBytes * 2) req.destroy(new Error('handover response too large'));
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 500, body: payload }));
      res.on('error', () => reject(new Error('handover response unavailable')));
    });
    req.on('error', () => reject(new Error('handover request unavailable')));
    req.on('timeout', () => req.destroy(new Error('handover request timed out')));
    const payload = body ? JSON.stringify(body) : undefined;
    if (socketPath) req.end(payload);
    else endAfterOwnerCheck(req, payload);
  });
  const response = await call('/stand-down');
  if (response.status === 404 || response.status === 501) return false; // legacy endpoint absence only
  if (response.status >= 300) throw new Error('Daemon refused handover; leaving the current owner running');
  let parsed: { continuity?: unknown; lease?: unknown };
  try { parsed = JSON.parse(response.body || '{}'); } catch { throw new Error('Invalid handover response'); }
  if (typeof parsed.continuity === 'string') {
    const { stagePeerCheckpoint, parseDaemonCheckpoint, checkpointId } = await import('./daemon-checkpoint.js');
    const checkpoint = parseDaemonCheckpoint(parsed.continuity);
    if (typeof parsed.lease === 'string' && !checkpoint?.configuration) throw new Error('Configuration handover unsupported; current owner retained');
    if (!checkpoint || !stagePeerCheckpoint(getDataDir(), parsed.continuity)) throw new Error('Could not preserve daemon checkpoint');
    if (typeof parsed.lease === 'string') {
      const committed = await call('/stand-down/commit', { lease: parsed.lease, checkpointId: checkpointId(checkpoint) });
      if (committed.status >= 300) throw new Error('Handover lease expired; current owner retained');
    }
  } else if (parsed.lease !== undefined) throw new Error('Handover checkpoint missing');
  return true;
}

/**
 * Find the daemon port for client connections.
 * Priority: daemon.json (fast) → sessions.json fallback.
 */
export function findDaemonPort(): number | null {
  // 1. daemon.json — authoritative, includes fallback port
  const info = readDaemonInfo();
  if (info) return info.port;

  // 2. sessions.json — legacy fallback
  const daemon = findExistingDaemon();
  if (daemon) return daemon.port;

  return null;
}

/**
 * Async daemon discovery with /health probe fallback.
 *
 * Used by long-lived clients (session bridge `DaemonWsClient`) that can
 * afford one extra probe round when the registry is empty — typical when
 * the Swift daemon is running but its `daemon.json` lives in a world this
 * process's `getCandidateDataDirs()` couldn't read (e.g. the group
 * container entitlement isn't shared, or the file was written in a
 * different sandbox). Respects `httpPort` so Swift's split WS/HTTP layout
 * is probed correctly.
 *
 * Returns `{ port, httpPort? }` for callers that need both (WS connects
 * on `port`, hook HTTP posts target `httpPort ?? port`).
 *
 * The scan half is the one place a session can attach to a daemon nobody told
 * it about, so it is also the one place it can attach to a **coworker's**
 * daemon: on a shared host the first `mode: 'daemon'` answer in the window may
 * belong to another OS user, and registering there hands them a session their
 * Stream Deck can focus and type into. A port owned by another user is skipped
 * and named, because refuse-and-explain is the right failure — the registry
 * half needs no such check, since `daemon.json` is resolved per user through
 * `$HOME` and already answers with this user's own daemon.
 */
export async function findDaemonPortAsync(
  deps?: {
    probe?: (port: number) => Promise<{ mode?: string; pid?: number; sameSocketControl?: boolean } | null>;
    ownership?: (pid: number | null | undefined) => LocalPeerOwnership;
  },
): Promise<{ port: number; httpPort?: number; sameSocketControl?: boolean } | null> {
  const probe = deps?.probe ?? probeDaemonHealth;
  const ownership = deps?.ownership ?? localPeerOwnership;

  // 1. Registry first — matches the sync path.
  const info = readDaemonInfo();
  if (info) {
    const probePort = info.httpPort ?? info.port;
    const health = await probe(probePort);
    if (health?.mode === 'daemon') {
      return { port: info.port, httpPort: info.httpPort, sameSocketControl: health.sameSocketControl === true };
    }
    // Registry entry was stale (PID alive but server unresponsive).
    // Fall through to port scan.
  }

  // 2. Port scan fallback — covers the "App Store daemon is up but its
  //    daemon.json sits in a dir this process can't read" case. Narrow
  //    range (9120-9139) matches the documented daemon port window.
  const [scanLo, scanHi] = daemonPortWindow();
  const foreignPorts: number[] = [];
  for (let p = scanLo; p <= scanHi; p++) {
    const health = await probe(p);
    if (health?.mode !== 'daemon') continue;
    if (ownership(health.pid) === 'other-user') {
      foreignPorts.push(p);
      continue;
    }
    return { port: p, sameSocketControl: health.sameSocketControl === true };
  }

  if (foreignPorts.length > 0) {
    log(`No daemon of yours found. Port${foreignPorts.length > 1 ? 's' : ''} `
      + `${foreignPorts.join(', ')} ${foreignPorts.length > 1 ? 'are' : 'is'} held by another user's daemon `
      + `and will not be joined — start your own with 'agentdeck daemon start', or attach explicitly with --daemon-host.`);
  }
  return null;
}

// ===== Remote daemon attach (mDNS / explicit host) =====

/** True if a host string refers to this machine's loopback. */
export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

/** Bracket bare IPv6 literals so they're valid in an http(s)/ws URL authority. */
export function formatHostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

/**
 * Probe `/health` at an arbitrary host:port (not just 127.0.0.1). Returns the
 * full health JSON (so callers can read `mode` and `pairingToken`) or null.
 */
export function probeHealthAt(host: string, port: number, timeoutMs = 2000): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const req = http.get(`http://${formatHostForUrl(host)}:${port}/health`, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/** A resolved daemon endpoint, possibly on another machine. */
export interface DaemonTarget {
  host: string;
  port: number;
  /** The operator passes a profile path for WSS. Explicit legacy tokens stay on loopback. */
  profilePath?: string;
  token?: string;
  httpPort?: number;
  /**
   * Whether the daemon's `/health` advertises same-socket reverse control
   * (`sameSocketControl: true`). The worker only sends `remoteAttach` in its
   * push registration when the daemon can actually drive the session back down
   * the socket — a daemon without the capability (e.g. the Swift App Store
   * daemon) gets a plain local-style registration instead.
   */
  sameSocketControl?: boolean;
}

/** Parse a `host` or `host:port` (or `[v6]:port`) hint into host + port. */
export function parseHostHint(hint: string): { host: string; port: number } {
  const trimmed = hint.trim();
  // [v6]:port
  const bracket = /^\[(.+)\]:(\d+)$/.exec(trimmed);
  if (bracket) return { host: bracket[1], port: parseInt(bracket[2], 10) };
  // [v6]  (no port)
  const bracketOnly = /^\[(.+)\]$/.exec(trimmed);
  if (bracketOnly) return { host: bracketOnly[1], port: DAEMON_DEFAULT_PORT };
  // host:port — only treat trailing :digits as a port (leaves bare IPv6 alone)
  const hp = /^(.+):(\d+)$/.exec(trimmed);
  if (hp && !hp[1].includes(':')) return { host: hp[1], port: parseInt(hp[2], 10) };
  return { host: trimmed, port: DAEMON_DEFAULT_PORT };
}

/**
 * Injectable dependencies for {@link resolveDaemonTarget}. Production uses the
 * real module functions; tests substitute fakes to assert the precedence and —
 * critically — the opt-in gate, without touching the network. `warn` defaults
 * to a once-per-key `logError` ({@link warnRemoteOnce}; keys are `host:port`,
 * prefixed `local:` for the loopback branch — the only PTY-visible log
 * primitive; this resolver re-runs on every `DaemonWsClient` reconnect
 * backoff, so an unguarded warning would scribble over the agent TUI every
 * ≤30s forever).
 */
export interface ResolveDaemonDeps {
  findLocal: () => Promise<{ port: number; httpPort?: number; sameSocketControl?: boolean } | null>;
  probeHealth: (host: string, port: number) => Promise<Record<string, unknown> | null>;
  warn: (key: string, message: string) => void;
}

/**
 * Derive the remote-attach inputs from CLI flags + env — the single source that
 * both `cli.ts` (pre-PTY "ignored" warning) and `index.ts` (target resolution)
 * consume, so the two derivations cannot drift. `--remote-daemon` /
 * `AGENTDECK_REMOTE_DAEMON=1` is THE opt-in; a host given without it
 * (`ignoredHostHint`) is inert and the CLI warns before the PTY starts
 * (post-PTY, stdout logging is swallowed).
 */
export function deriveRemoteAttachOpts(
  cliOpts: { remoteDaemon?: boolean; daemonHost?: string; daemonToken?: string },
  env: NodeJS.ProcessEnv = process.env,
): { remote: boolean; hostHint?: string; tokenHint?: string; ignoredHostHint: boolean } {
  const remote = !!cliOpts.remoteDaemon || env.AGENTDECK_REMOTE_DAEMON === '1';
  const hostHint = cliOpts.daemonHost
    || env.AGENTDECK_DAEMON_HOST
    || env.AGENTDECK_REMOTE_DAEMON_HOST
    || undefined;
  // Pairing token for the remote hub. Since issue #145 the daemon no longer
  // hands its token to unauthenticated LAN peers (/health) or discovery
  // broadcasts (mDNS TXT / UDP), so the worker must be provisioned with it
  // explicitly — the value lives at ~/.agentdeck/auth-token on the hub machine.
  const tokenHint = cliOpts.daemonToken || env.AGENTDECK_DAEMON_TOKEN || undefined;
  return { remote, hostHint, tokenHint, ignoredHostHint: !remote && hostHint !== undefined };
}

const remoteWarnedHosts = new Set<string>();

/**
 * Default `warn` dep: log a remote-attach warning at most once per key. The
 * resolver re-runs on every reconnect backoff, and an unguarded warning would
 * scribble over the agent TUI every few seconds forever.
 * @internal Exported for tests only — the module-level Set has no reset, so
 * tests must use keys unique to themselves.
 */
export function warnRemoteOnce(key: string, message: string): void {
  if (remoteWarnedHosts.has(key)) return;
  remoteWarnedHosts.add(key);
  logError(message);
}

/**
 * Resolve which daemon a session bridge should attach to, optionally on another
 * machine. Precedence:
 *   1. Local daemon (unchanged behavior — always preferred, never opt-in gated).
 *   2. An operator-specified endpoint, when remote attach is enabled.
 *
 * Discovery advertisements and public health metadata cannot authenticate
 * a hub. Send a configured remote credential only to an explicit endpoint.
 * Under remote intent every accepted target must support sameSocketControl,
 * including a loopback target reached through an SSH tunnel.
 *
 * An explicit worker profile selects a pinned WSS listener without a
 * plaintext health probe. Legacy host hints can target loopback only.
 */
export async function resolveDaemonTarget(
  opts?: { remote?: boolean; hostHint?: string; tokenHint?: string; profilePath?: string },
  deps?: Partial<ResolveDaemonDeps>,
): Promise<DaemonTarget | null> {
  const findLocal = deps?.findLocal ?? findDaemonPortAsync;
  const probeHealth = deps?.probeHealth ?? probeHealthAt;
  const warn = deps?.warn ?? warnRemoteOnce;

  if (opts?.remote && opts.profilePath) {
    try {
      const { loadWorkerProfile } = await import('./worker-tls.js');
      const { host, port } = loadWorkerProfile(opts.profilePath, 'worker.attach');
      if (opts.hostHint && opts.hostHint !== host && opts.hostHint !== `${host}:${port}`) throw new Error();
      return {host, port, profilePath: opts.profilePath, sameSocketControl: true};
    } catch {
      warn('remote:profile', 'Cannot load a private worker.attach profile matching the requested endpoint.');
      return null;
    }
  }

  // 1. Local first. Without the opt-in switch this is identical to the
  //    pre-remote behavior (returned unconditionally). Under remote intent the
  //    local daemon must ALSO advertise sameSocketControl: an ssh -L forward
  //    of a remote daemon arrives on loopback, and accepting an incapable one
  //    would silently produce a plain registration (acked but never listable
  //    or focusable) instead of the refusal the user can act on.
  const local = await findLocal();
  if (local) {
    if (opts?.remote !== true || local.sameSocketControl === true) {
      return {
        host: '127.0.0.1', port: local.port, httpPort: local.httpPort,
        sameSocketControl: local.sameSocketControl,
      };
    }
    // Remote intent + incapable loopback daemon. If the user named a host,
    // probe that instead of dead-ending here (step 2 applies its own
    // capability refusal — for a tunnel the hint is typically 127.0.0.1 and
    // probes this same daemon). With no hint: warn once and refuse; no mDNS
    // fallthrough — a deliberately-built tunnel must not silently roam.
    if (!opts?.hostHint) {
      warn(`local:127.0.0.1:${local.port}`,
        `Daemon at 127.0.0.1:${local.port} does not support remote attach (no sameSocketControl capability — Node CLI daemon required). Not attaching. Rerun without --remote-daemon for a local-only session, or pass --daemon-host <host> to name a capable hub.`);
      return null;
    }
  }

  // Everything below leaves the machine — hard-gated on the opt-in switch.
  if (opts?.remote !== true) return null;

  // 2. Explicit host. If given but unreachable or incapable, do NOT silently
  //    fall through to mDNS — the user named a specific node and expects to
  //    hear about failure.
  if (opts?.hostHint) {
    const { host, port } = parseHostHint(opts.hostHint);
    if (!isLoopbackHost(host)) {
      warn(`${host}:${port}`, 'LAN attach requires a private AGENTDECK_DAEMON_PROFILE. A plaintext pairing token cannot authorize it.');
      return null;
    }
    const health = await probeHealth('127.0.0.1', port);
    if (health?.mode === 'daemon') {
      if (health.sameSocketControl !== true) {
        warn(`${host}:${port}`,
          `Daemon at ${host}:${port} does not support remote attach (no sameSocketControl capability — Node CLI daemon required); session stays local-only.`);
        return null;
      }
      const token = opts.tokenHint;
      return { host, port, token, sameSocketControl: true };
    }
    return null;
  }

  warn('remote:explicit-host-required',
    'Remote attach requires --daemon-host <host> or AGENTDECK_DAEMON_HOST when no local daemon is available.');
  return null;
}
