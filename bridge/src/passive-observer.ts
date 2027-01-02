import { backgroundProbes } from './mac-probes.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  open as openAsync,
  readdir as readdirAsync,
  readlink as readlinkAsync,
  stat as statAsync,
} from 'node:fs/promises';

const execFileAsync = promisify(execFile);
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { SESSION_PRESENCE_POLICY } from '@agentdeck/shared';
import { homedir } from 'node:os';
import type { EnrichedSession } from './session-aggregator.js';
import { resolveProjectNameFromCwdCached } from './utils/project-name.js';
import {
  isHeadlessCodexOriginator,
  nearestAncestorPeer,
  type CodexExecChildObservation,
  type ExecChildPeer,
} from './codex-exec-children.js';
import { isCodexBackgroundCwd } from './codex-ambient-hooks.js';
import { redactSecrets } from './utils/redact-secrets.js';
import { stripUnsafeText, rawSessionId, codexSessionMetaIsSubagent } from '@agentdeck/shared';
// The interrupt marker rule is shared with the turn watchdog / APME collector —
// see claude-interrupt-marker.ts for why it must not be spelled twice.
import { isClaudeInterruptMessage } from './claude-interrupt-marker.js';
import { scanAntigravityRoot, antigravityProjectNames, antigravityWorkspaceConversations, type AntigravityBackgroundTask } from './antigravity-observation.js';
import { ANTIGRAVITY_POLICY } from './antigravity-policy.generated.js';
import {
  KiroSessionCache,
  readKiroNativeSessionSnapshots,
  type KiroSessionSnapshot,
} from './kiro-session.js';
import { claudeDisplayName } from './session-display-name.js';
import { CmuxDisplayNames } from './cmux-titles.js';
import { locateCodexRollout } from './codex-rollout-response.js';

export type ObservedState = 'idle' | 'processing';

export interface ProcInfo {
  pid: number;
  ppid: number;
  /** Controlling terminal short name ("ttys008") or "??" for none. */
  tty?: string;
  rssKb: number;
  command: string;
}

interface ProcessContinuity {
  processes: ProcInfo[];
  exited: number;
  unknownPids: number[];
}

/** A PID omitted by a readable process table has not necessarily exited. */
export async function confirmMissingProcesses(
  pids: number[],
  isAlive: (pid: number) => boolean | undefined = processLiveness,
  reread: (pids: number[]) => Promise<ProcInfo[]> = collectProcessesByPid,
): Promise<ProcessContinuity> {
  const suspect = pids.filter(pid => isAlive(pid) !== false);
  const recovered = suspect.length > 0 ? await reread(suspect).catch(() => []) : [];
  const processes = recovered.filter(row => suspect.includes(row.pid));
  const unresolved = suspect.filter(pid => !processes.some(row => row.pid === pid));
  const unknownPids = unresolved.filter(pid => isAlive(pid) !== false);
  return { processes, exited: pids.length - processes.length - unknownPids.length, unknownPids };
}

function processLiveness(pid: number): boolean | undefined {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? false : undefined; }
}

export interface TranscriptSummary {
  customTitle?: string;
  modelName?: string;
  state: ObservedState;
  currentTask?: string;
  /** One-line gist of the session's purpose — the first real user prompt. */
  goal?: string;
  totalTokens?: number;
  contextPercent?: number;
}

export interface CodexRolloutSummary extends TranscriptSummary {
  sessionId?: string;
  cwd?: string;
  startedAt?: number;
  effort?: string;
  /** Codex's own words from `turn_context`: `plan` while the collaboration
   *  mode is plan, otherwise `sandbox_policy.type` (read-only /
   *  workspace-write / danger-full-access). */
  permissionMode?: string;
  hasPendingCalls?: boolean;
  /** Explicit end of the latest sampled turn, never inferred from idle/mtime. */
  terminalEvent?: { type: 'task_complete' | 'turn_aborted'; at: number };
  /** Internal companion rollouts never become top-level dashboard sessions. */
  isSubagent: boolean;
  /** `codex-tui` for CLI, `Codex Desktop` for the desktop client. */
  originator?: string;
}

/** Pull display text out of a Claude user message (string or text blocks). */
function claudeUserText(message: Record<string, unknown> | null | undefined): string {
  if (!message) return '';
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => isRecord(b) && stringAt(b, 'type') === 'text')
      .map((b) => stringAt(b as Record<string, unknown>, 'text') ?? '')
      .join(' ');
  }
  return '';
}

/**
 * Condense a first user prompt into a one-line session goal: strip injected
 * tags/markup + slash-command noise, collapse whitespace, cap length. Returns ''
 * for non-substantive openers (bare slash commands, empty after cleaning).
 */
export function cleanGoal(raw: string): string {
  let s = stripUnsafeText(raw)
    .replace(/<[^>]+>/g, ' ') // strip <system-reminder> / <command-*> wrappers, keep inner text
    .replace(/\s+/g, ' ')
    .trim();
  // A leading bare slash-command ("/clear", "/compact") isn't a goal.
  if (/^\/[a-z][\w-]*\s*$/i.test(s)) return '';
  // Drop a leading "Caveat: …" preamble Claude Code injects ahead of the prompt.
  s = s.replace(/^Caveat:.*?(?:\.\s|$)/i, '').trim();
  return s.slice(0, 120);
}

/**
 * `~/.claude/sessions/<pid>.json`. The last four fields are Claude Code's
 * background-job registry (2.1.29x agent view), read only to decide which live
 * process is the conversation — see `selectClaudeConversationFiles`.
 */
export interface ClaudeSessionFile {
  pid: number;
  sessionId: string;
  cwd: string;
  startedAt: number;
  /** `interactive` (a terminal window), `bg` (a background job), `sdk`, … */
  kind?: string;
  /** A background job's short id (`5b55b9d6`). */
  jobId?: string;
  /** Set on a window whose conversation was moved to background job `<id>`;
   *  the window process stays alive as a host shell and stops emitting hooks. */
  parkedJobId?: string;
  /** A pre-warmed, unclaimed background process: it has a session id and a
   *  cwd but no conversation. Claude clears the flag when the spare is claimed. */
  spare?: boolean;
  name?: string;
  nameSource?: string;
}

const antigravityCliRoot = Symbol('antigravityCliRoot');

export interface ObservedSession extends EnrichedSession {
  [antigravityCliRoot]?: string;
  /** Controlling terminal ("ttys008") — the observed-answer injection target. */
  tty?: string;
  /** Owning .app for GUI-hosted sessions ("Claude", "ChatGPT") — the app-hosted
   *  injection target when there is no tty. */
  appName?: string;
  controlMode: 'observed';
  pid: number;
  cwd?: string;
  currentTask?: string;
  goal?: string;
  contextPercent?: number;
  totalTokens?: number;
  /** Epoch ms of the transcript's last write (file mtime), when a transcript
   *  was found. Used by the awaiting overlay to detect that a permission prompt
   *  was resolved without a hook (ESC/cancel): the transcript stays frozen
   *  while genuinely waiting, so any write after the overlay was set means the
   *  prompt is over. Absent when no transcript could be located. */
  lastActivityAt?: number;
  /** Codex only: `session_meta.originator` (`codex-tui`, `Codex Desktop`,
   *  `codex_exec`). Internal to the scan — `foldHeadlessCodexSessions` reads
   *  it to fold headless runs under their launcher and strips it before the
   *  roster is cached, so it never reaches the wire. */
  codexOriginator?: string;
}

const SCAN_INTERVAL_MS = 5_000;
/**
 * Upper bound for the adaptive cooldown below. A host whose process table is
 * pathologically slow waits no longer than this after its scan completes.
 */
const MAX_SCAN_INTERVAL_MS = 60_000;

const MAX_TAIL_BYTES = 512 * 1024;
const MAX_SAMPLE_BYTES = 1024 * 1024;
/**
 * SCAN_INTERVAL_MS is the floor, not the cadence. Where a scan costs more than
 * the interval the daemon starts the next one the instant the last finished and
 * pins the machine at 100% of whatever the process table costs — measured at
 * ~11s per `Get-CimInstance Win32_Process` on a Windows 11 host with a slow WMI
 * provider, against a 5s interval. Backing off to the last scan's own duration
 * keeps that host at a ~50% duty cycle while leaving the common case (a few
 * hundred ms on macOS/Linux) at the 5s floor.
 */
export function nextScanIntervalMs(lastScanMs: number): number {
  if (!Number.isFinite(lastScanMs) || lastScanMs <= 0) return SCAN_INTERVAL_MS;
  return Math.min(Math.max(SCAN_INTERVAL_MS, lastScanMs), MAX_SCAN_INTERVAL_MS);
}

/** Transcript/rollout silence after which an end-event-less turn is presumed dead. */
const STALE_TURN_MS = SESSION_PRESENCE_POLICY.staleTurnMs;
/**
 * A desktop app-server keeps rollout descriptors open for chats retained by
 * the Codex App, including conversations that have not done work for days.
 * An idle descriptor is therefore only a recent observation, not process
 * liveness. The Swift daemon applies the same shared window: after
 * this window the chat remains resumable in Codex, but leaves AgentDeck's
 * active-session roster until its rollout changes again.
 */
export const CODEX_APP_IDLE_ROLLOUT_TTL_MS = SESSION_PRESENCE_POLICY.codexSharedHostIdleMs;

export function observedStateAfterSilence(
  state: ObservedState,
  lastActivityAt: number | undefined,
  now = Date.now(),
): ObservedState {
  return state === 'processing'
    && lastActivityAt !== undefined
    && now - lastActivityAt > STALE_TURN_MS
    ? 'idle'
    : state;
}

interface CodexRolloutFileInfo {
  mtimeMs: number;
  size: number;
}

interface CodexRolloutCacheEntry extends CodexRolloutFileInfo {
  summary: CodexRolloutSummary;
}

export interface CodexRolloutCacheDependencies {
  stat(path: string): Promise<CodexRolloutFileInfo>;
  read(path: string, headBytes: number, tailBytes: number): Promise<string>;
}

const defaultCodexRolloutCacheDependencies: CodexRolloutCacheDependencies = {
  stat: async (path) => {
    const info = await statAsync(path);
    return { mtimeMs: info.mtimeMs, size: info.size };
  },
  read: readFileHeadAndTailAsync,
};

/**
 * Bounded per-rollout summary cache. A scan only stats open rollout paths;
 * unchanged `(path, mtime, size)` entries reuse their parsed summary. Changed
 * files are read asynchronously, and paths no longer held open are invalidated.
 */
export class CodexRolloutCache {
  private entries = new Map<string, CodexRolloutCacheEntry>();

  constructor(private deps: CodexRolloutCacheDependencies = defaultCodexRolloutCacheDependencies) {}

  async get(path: string): Promise<CodexRolloutCacheEntry | undefined> {
    let info: CodexRolloutFileInfo;
    try {
      info = await this.deps.stat(path);
    } catch {
      this.entries.delete(path);
      return undefined;
    }

    const cached = this.entries.get(path);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached;

    const raw = await this.deps.read(path, 256 * 1024, MAX_SAMPLE_BYTES).catch(() => '');
    if (!raw) {
      this.entries.delete(path);
      return undefined;
    }
    const entry = { ...info, summary: parseCodexRollout(raw) };
    this.entries.set(path, entry);
    return entry;
  }

  retain(paths: ReadonlySet<string>): void {
    for (const path of this.entries.keys()) {
      if (!paths.has(path)) this.entries.delete(path);
    }
  }

  get size(): number { return this.entries.size; }
}

export class PassiveSessionObserver {
  private nextScanAt = 0;
  private cached: ObservedSession[] = [];
  private scanInFlight = false;
  private codexRolloutCache = new CodexRolloutCache();
  private kiroSessionCache = new KiroSessionCache();
  private cmuxDisplayNames = new CmuxDisplayNames();

  /** Fired after a background scan changed the cached list. Wire to a
   *  debounced sessions broadcast so fresh observations reach clients
   *  without the enricher ever blocking on the scan. */
  onRefreshed: (() => void) | undefined;

  /** The process table the last scan read. Exposed so a producer that needs
   *  ancestry or argv (the coordination tracker) can reuse the `ps` this
   *  observer already pays for instead of running a second one per tick. */
  private lastProcesses: ProcInfo[] = [];
  private processSnapshotAt = 0;
  private claudeIdentityReads = { candidates: 0, unreadable: 0, retained: 0 };
  private codexRolloutReadFailures = 0;
  private codexRolloutCapturedAt = 0;
  private codexObserved: ObservedSession[] = [];
  private processContinuity = { capturedAt: 0, scannedProcessCount: 0, missing: 0, recovered: 0, exited: 0, unknown: 0 };
  private continuityTotals = { recoveredScans: 0, recoveredPids: 0, inconclusiveScans: 0 };
  diagnostics() {
    return { capturedAt: this.processSnapshotAt, processCount: this.lastProcesses.length,
      rosterCount: this.cached.length, codexRolloutReadFailures: this.codexRolloutReadFailures, codexRolloutCapturedAt: this.codexRolloutCapturedAt, claudeIdentityReads: { ...this.claudeIdentityReads },
      processContinuity: { ...this.processContinuity, ...this.continuityTotals } };
  }
  processSnapshot(): { processes: ProcInfo[]; capturedAt: number } {
    return { processes: this.lastProcesses, capturedAt: this.processSnapshotAt };
  }
  processes(): ProcInfo[] { return this.lastProcesses; }

  /** Headless `codex exec` rollouts the last scan found, each with the
   *  observed session its process descends from (or null). Those with a
   *  parent are NOT in `collect()`'s roster — they are children, and
   *  `CodexExecChildren.reconcile` folds them onto the parent's census. */
  private cachedExecChildren: CodexExecChildObservation[] = [];
  execChildren(): CodexExecChildObservation[] { return this.cachedExecChildren; }

  /** `collectProcesses` is injectable so the scan-failure paths (a rejection,
   *  an empty table) can be exercised without a real process table. */
  constructor(
    private readonly collectProcesses: () => Promise<ProcInfo[]> = collectProcessInfo,
    private readonly confirmMissing: (pids: number[]) => Promise<ProcessContinuity> = confirmMissingProcesses,
    private readonly readCodexRollouts: (pids: number[]) => Promise<Map<number, string[]>> = mapCodexPidsToRollouts,
    private readonly readAntigravity: () => Promise<ObservedSession[]> = collectAntigravitySessions,
    private readonly readAntigravityCwds: typeof cwdForPids = cwdForPids,
  ) {}

  /**
   * Returns the cached observed sessions immediately and, when the cache is
   * stale (≥ SCAN_INTERVAL_MS), kicks off a background rescan. The scan used
   * to run synchronously inside this call — `execFileSync('ps')` over every
   * process plus `lsof` per Codex pid — which stalled the daemon's event
   * loop (and therefore hook HTTP handling) for tens to hundreds of ms on
   * every cache refresh, since the enricher invokes this on each
   * sessions_list broadcast.
   */
  collect(managedSessions: EnrichedSession[]): ObservedSession[] {
    const now = Date.now();
    if (now >= this.nextScanAt && !this.scanInFlight) {
      this.scanInFlight = true;
      const startedAt = now;
      void this.scan(managedSessions)
        // A rejected scan is "I could not look", not "every session ended".
        // Blanking the cache here published an empty roster to every client
        // until a scan happened to succeed — on a host where the scan fails
        // repeatedly, that is a roster that flashes in and vanishes.
        .catch(() => { /* keep the last known roster */ })
        .finally(() => {
          const finishedAt = Date.now();
          const durationMs = finishedAt - startedAt;
          // Fast hosts keep the original start-to-start 5s cadence. Slow
          // scans cool down AFTER completion, including failed attempts.
          this.nextScanAt = durationMs <= SCAN_INTERVAL_MS
            ? startedAt + SCAN_INTERVAL_MS
            : finishedAt + nextScanIntervalMs(durationMs);
          this.scanInFlight = false;
        });
    }
    // Do not renew file-source leases when the process scan is unknown or stalled.
    const visible = this.cached.filter(row => row.agentType !== 'antigravity' ||
      (typeof row.lastActivityAt === 'number' && row.lastActivityAt <= Date.now() + ANTIGRAVITY_POLICY.futureSkewMs &&
       Date.now() - row.lastActivityAt <= (row.state === 'processing' ? ANTIGRAVITY_POLICY.activeWindowMs : ANTIGRAVITY_POLICY.rosterWindowMs)));
    // The scan dedupes against whichever caller happened to start it, and most
    // daemon call sites pass no managed sessions (`collect([])` for lookups).
    // A scan started by one of those caches the managed PTY's own agent as an
    // observed row, so every reader that names its managed sessions must apply
    // them here too — otherwise `agentdeck claude` shows up twice (#802).
    return managedSessions.length ? dedupeObservedSessions(visible, managedSessions, this.lastProcesses) : visible;
  }

  private async scan(managedSessions: EnrichedSession[]): Promise<void> {
    const [scannedProcesses, antigravity] = await Promise.all([this.collectProcesses().catch(() => []), this.readAntigravity()]);
    const processes = [...scannedProcesses];
    // collectProcessInfo() reports a timeout, a spawn failure or unparseable
    // output as [] rather than throwing, so the .catch() above never sees it —
    // and no running machine truly has zero processes. Treat an empty table as
    // the third answer ("could not look") and retain the previous roster; the
    // alternative is concluding that every observed session ended at once.
    if (processes.length === 0) {
      const fileOnly = antigravity.filter(row => !row[antigravityCliRoot]);
      const retained = this.cached.filter(row => row.agentType !== 'antigravity' || row[antigravityCliRoot]);
      const next = [...retained, ...dedupeObservedSessions(fileOnly, managedSessions, [])];
      const changed = JSON.stringify(next) !== JSON.stringify(this.cached);
      this.cached = next;
      if (changed) this.onRefreshed?.();
      return;
    }
    const present = new Set(processes.map(row => row.pid));
    const missing = [...new Set(this.cached.map(row => row.pid))]
      .filter(pid => Number.isInteger(pid) && pid > 0 && !present.has(pid));
    const continuity = await this.confirmMissing(missing);
    const unknownPids = new Set(continuity.unknownPids);
    this.processContinuity = { capturedAt: Date.now(), scannedProcessCount: processes.length,
      missing: missing.length, recovered: continuity.processes.length,
      exited: continuity.exited, unknown: unknownPids.size };
    if (continuity.processes.length > 0) {
      this.continuityTotals.recoveredScans += 1;
      this.continuityTotals.recoveredPids += continuity.processes.length;
    }
    if (unknownPids.size > 0) this.continuityTotals.inconclusiveScans += 1;
    // A nonempty but partial ps result dropped every terminal Claude at once
    // on a live Mac. Re-read missing known PIDs before publishing a removal.
    // Retain only inconclusive identities, without re-reading their metadata as
    // if their owner had been observed. Confirmed changes still take effect.
    processes.push(...continuity.processes);
    const retained = this.cached.filter(row => unknownPids.has(row.pid));
    this.lastProcesses = [...processes, ...this.lastProcesses.filter(row => unknownPids.has(row.pid))];
    // Consumers use this stamp as proof the whole snapshot was observed.
    if (unknownPids.size === 0) this.processSnapshotAt = Date.now();
    const claude = collectClaudeSessions(processes, this.cached);
    this.claudeIdentityReads = claude.identityReads;
    let codex: ObservedSession[];
    try {
      codex = await collectCodexSessions(processes, this.codexRolloutCache, this.readCodexRollouts);
      this.codexObserved = [...codex.map(row => ({ ...row })),
        ...this.codexObserved.filter(row => unknownPids.has(row.pid))];
      if (unknownPids.size === 0) this.codexRolloutCapturedAt = Date.now();
    } catch {
      this.codexRolloutReadFailures += 1;
      // Preserve only established identities with a positively observed owner
      // of the same harness. Other agents and confirmed exits still advance.
      const byPid = new Map(processes.map(row => [row.pid, row]));
      this.codexObserved = this.codexObserved.filter(row => {
        if (unknownPids.has(row.pid)) return true;
        const owner = byPid.get(row.pid);
        return owner && isCodexSessionProcessCommand(owner.command)
          && owner.command.includes('app-server') === (row.agentType === 'codex-app');
      });
      codex = this.codexObserved.filter(row => !unknownPids.has(row.pid)).map(row => ({ ...row }));
    }
    const agyProcesses = processes.filter(row => isAntigravityProcessCommand(row.command));
    const antigravityCwds = antigravity.length
      ? await this.readAntigravityCwds(agyProcesses.map(row => row.pid))
      : new Map<number, string>();
    const cliProcesses = agyProcesses.filter(row => cmdHasBinary(row.command, 'agy'));
    const cliOwners: Array<{ conversationId: string; pid: number }> = [];
    for (const root of new Set(antigravity.flatMap(row => row[antigravityCliRoot] ?? []))) {
      const cache = antigravityWorkspaceConversations(root);
      for (const { pid } of cliProcesses) {
        const cwd = antigravityCwds.get(pid);
        if (cwd && cache[cwd]) cliOwners.push({ conversationId: cache[cwd], pid });
      }
    }
    const cliRows = antigravity.filter(row => row[antigravityCliRoot]);
    bindAntigravityOwners(cliRows, cliOwners);
    const desktopRows = antigravity.filter(row => !row[antigravityCliRoot]);
    if (desktopRows.length && antigravityCwds.size) {
      const cache = antigravityWorkspaceConversations(join(homedir(), '.gemini', 'antigravity'));
      const desktopOwners = agyProcesses.flatMap(({ pid, command }) => {
        const cwd = antigravityCwds.get(pid);
        return !cmdHasBinary(command, 'agy') && cwd && cache[cwd] ? [{ conversationId: cache[cwd], pid }] : [];
      });
      bindAntigravityOwners(desktopRows, desktopOwners);
    }
    // Windows cannot read process cwds, so it can confirm the last CLI exited
    // but cannot distinguish concurrent conversations by workspace.
    const windowsCliRunning = process.platform === 'win32' && cliProcesses.length > 0;
    const liveCliRows = cliRows.filter(row => row.pid > 0 || windowsCliRunning);
    const currentCliIds = new Set(liveCliRows.map(row => row.id));
    // Keep an already identified owner when its process or cwd probe is inconclusive.
    // A readable table with no surviving owner must not re-admit the transcript.
    const previousCliRows = this.cached.filter(row => row[antigravityCliRoot] && !currentCliIds.has(row.id) &&
      (unknownPids.has(row.pid) || cliProcesses.some(process => process.pid === row.pid && !antigravityCwds.has(row.pid))));
    const observed = [
      ...claude.sessions,
      ...codex,
      ...(await collectOpenCodeSessions(processes)),
      ...liveCliRows,
      ...previousCliRows,
      ...desktopRows,
      ...(await collectKiroSessions(processes, this.kiroSessionCache)),
      ...retained.filter(row => row.agentType !== 'antigravity'),
    ];
    const owners = new Map(this.lastProcesses.map(row => [row.pid, row]));
    const cmuxRows = observed.filter(row => {
      if (unknownPids.has(row.pid)) return false;
      let owner = owners.get(row.pid);
      for (let depth = 0; owner && depth < 16; depth++, owner = owners.get(owner.ppid)) {
        if (/\/cmux[^/]*\.app\/Contents\/MacOS\/cmux(?:\s|$)/i.test(owner.command)) return true;
      }
      return false;
    });
    if (cmuxRows.length) await this.cmuxDisplayNames.refresh(cmuxRows);
    const { roster, execChildren } = foldHeadlessCodexSessions(observed, this.lastProcesses);
    const next = dedupeObservedSessions(roster, managedSessions, this.lastProcesses);
    // Only notify on real change — an unconditional callback would emit a
    // sessions broadcast every SCAN_INTERVAL even when nothing moved. A
    // headless child appearing or leaving changes no roster row, so it is
    // part of the comparison in its own right.
    const changed = JSON.stringify(next) !== JSON.stringify(this.cached)
      || JSON.stringify(execChildren) !== JSON.stringify(this.cachedExecChildren);
    this.cached = next;
    this.cachedExecChildren = execChildren;
    if (changed) this.onRefreshed?.();
  }
}

/**
 * Fold headless `codex exec` runs under the session that launched them.
 *
 * A `codex exec` process whose ancestry reaches another observed session's
 * pid is that session's child — a Claude Bash running `xargs -P 4 codex exec`,
 * a Codex spawning Codex. It leaves the roster (one batch put 49 topic-named
 * rows on every deck, 2026-10-01) and is reported as an observation for the
 * child registry instead. A headless run with no such ancestor — the user's
 * own `codex exec` in a terminal — stays a top-level row, reported with
 * `parent: null` so the registry can stop holding its hooks.
 *
 * `codexOriginator` is stripped from every row here: it is scan-internal.
 */
export function foldHeadlessCodexSessions(
  observed: ObservedSession[],
  processes: readonly ProcInfo[],
): { roster: ObservedSession[]; execChildren: CodexExecChildObservation[] } {
  const peers: ExecChildPeer[] = [];
  for (const s of observed) {
    if (!(typeof s.pid === 'number' && s.pid > 0) || !s.agentType) continue;
    // A headless run is never a launcher here: a `codex exec` spawned by a
    // folded child would otherwise attach to a row that is not rendered.
    if (s.agentType === 'codex-cli' && isHeadlessCodexOriginator(s.codexOriginator)) continue;
    peers.push({ sessionId: rawSessionId(s.id), pid: s.pid, agentType: s.agentType, projectName: s.projectName });
  }
  const roster: ObservedSession[] = [];
  const execChildren: CodexExecChildObservation[] = [];
  for (const session of observed) {
    const { codexOriginator, ...row } = session;
    const headless = session.agentType === 'codex-cli' && isHeadlessCodexOriginator(codexOriginator);
    if (!headless || !(session.pid > 0)) {
      roster.push(row);
      continue;
    }
    const sessionId = rawSessionId(session.id);
    const parent = nearestAncestorPeer(
      session.pid,
      processes,
      peers.filter((p) => p.sessionId !== sessionId),
    );
    const startedAt = session.startedAt ? Date.parse(session.startedAt) : NaN;
    execChildren.push({
      sessionId,
      pid: session.pid,
      cwd: session.cwd,
      parent,
      ...(Number.isFinite(startedAt) ? { startedAt } : {}),
      ...(session.goal ? { goal: session.goal } : {}),
    });
    if (!parent) roster.push(row);
  }
  return { roster, execChildren };
}

export function parseProcessTable(output: string): ProcInfo[] {
  const rows: ProcInfo[] = [];
  for (const line of output.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      tty: match[4] === '??' ? undefined : match[4],
      command: match[5] ?? '',
    });
  }
  return rows.filter((p) => p.pid > 0 && p.command.length > 0);
}

export function parseClaudeTranscript(raw: string, sessionId?: string): TranscriptSummary {
  let customTitle: string | undefined;
  let modelName: string | undefined;
  let currentTask: string | undefined;
  let goal: string | undefined;
  let totalTokens = 0;
  let lastContextTokens = 0;
  let contextWindow = 0;
  let realUserOpen = false;
  let latestAssistantHadTool = false;

  for (const parsed of parseJsonl(raw)) {
    if (!isRecord(parsed)) continue;
    const value = parsed;
    const type = stringAt(value, 'type');
    const timestamp = stringAt(value, 'timestamp');
    if (!timestamp) {
      // Timestamp absence is normal for summary records; ignore them.
    }

    if (type === 'custom-title' && sessionId && value.sessionId === sessionId && typeof value.customTitle === 'string') {
      customTitle = value.customTitle;
    }
    if (type === 'assistant') {
      realUserOpen = false;
      latestAssistantHadTool = false;
      const message = objectAt(value, 'message');
      if (!message) continue;
      modelName = stringAt(message, 'model') ?? modelName;

      const usage = objectAt(message, 'usage');
      if (usage) {
        const input = numberAt(usage, 'input_tokens');
        const output = numberAt(usage, 'output_tokens');
        const cacheRead = numberAt(usage, 'cache_read_input_tokens');
        const cacheCreate = numberAt(usage, 'cache_creation_input_tokens');
        totalTokens += input + output + cacheRead + cacheCreate;
        lastContextTokens = input + cacheRead;
      }

      const content = arrayAt(message, 'content');
      if (!content) continue;
      for (const block of content) {
        if (!isRecord(block)) continue;
        if (stringAt(block, 'type') !== 'tool_use') continue;
        latestAssistantHadTool = true;
        const tool = stringAt(block, 'name') ?? 'tool';
        const arg = extractClaudeToolArg(block);
        currentTask = arg ? `${tool} ${arg}` : tool;
      }
    } else if (type === 'user') {
      const message = objectAt(value, 'message');
      if (isClaudeInterruptMessage(message)) {
        // ESC / interrupt aborts the in-flight turn: the pending tool_use will
        // never resolve and no assistant reply follows, so the session is idle
        // (awaiting the user's next prompt), NOT processing. Without this the
        // `[Request interrupted by user…]` marker reads as a fresh user turn
        // (realUserOpen) and the observed session shows a false 'processing'
        // spinner after a cancel — and after the awaiting overlay is dropped,
        // that stale 'processing' is what the ESC'd session would otherwise
        // fall back to.
        realUserOpen = false;
        latestAssistantHadTool = false;
        currentTask = undefined;
      } else if (!isClaudeToolResultUserMessage(message)) {
        realUserOpen = true;
        currentTask = undefined;
        latestAssistantHadTool = false;
        // First substantive user prompt = the session goal.
        if (!goal) {
          const cleaned = cleanGoal(claudeUserText(message));
          if (cleaned) goal = cleaned;
        }
      }
    }
  }

  contextWindow = contextWindowForModel(modelName);
  return {
    customTitle,
    modelName,
    state: realUserOpen || latestAssistantHadTool ? 'processing' : 'idle',
    currentTask,
    goal,
    totalTokens: totalTokens || undefined,
    contextPercent: contextWindow > 0 && lastContextTokens > 0
      ? (lastContextTokens / contextWindow) * 100
      : undefined,
  };
}

/**
 * Codex reports `input_tokens` INCLUSIVE of `cached_input_tokens` — the live
 * rollouts satisfy `total_tokens === input_tokens + output_tokens`. Adding the
 * cached count on top double-counts it, which pushed one observed session to
 * 105% context and roughly doubled its token total. Older producers that report
 * cached separately have no `total_tokens`, so the additive form stays the
 * fallback and their accounting is unchanged.
 */
function codexCachedIsIncluded(usage: Record<string, unknown>): boolean {
  const reported = numberAt(usage, 'total_tokens');
  if (reported <= 0) return false;
  return numberAt(usage, 'input_tokens') + numberAt(usage, 'output_tokens') === reported;
}

function codexCachedInput(usage: Record<string, unknown>): number {
  return numberAt(usage, 'cached_input_tokens') || numberAt(usage, 'cache_read_input_tokens');
}

/** Whole-session token spend (prompt + completion, cached counted once). */
function codexUsageTotal(usage: Record<string, unknown>): number {
  const base = numberAt(usage, 'input_tokens') + numberAt(usage, 'output_tokens');
  return codexCachedIsIncluded(usage) ? base : base + codexCachedInput(usage);
}

/** Context-window occupancy: the prompt side of the most recent request only. */
function codexUsageContext(usage: Record<string, unknown>): number {
  const input = numberAt(usage, 'input_tokens');
  return codexCachedIsIncluded(usage) ? input : input + codexCachedInput(usage);
}

export function parseCodexRollout(raw: string): CodexRolloutSummary {
  let sessionId: string | undefined;
  let cwd: string | undefined;
  let startedAt: number | undefined;
  let modelName: string | undefined;
  let effort: string | undefined;
  let permissionMode: string | undefined;
  let currentTask: string | undefined;
  let goal: string | undefined;
  let totalTokens = 0;
  let lastContextTokens = 0;
  let contextWindow = 0;
  let isSubagent = false;
  let originator: string | undefined;
  // A turn is in flight from task_started/user_message until task_complete/
  // turn_aborted. Mid-turn events (agent_message, function_call) must NOT end
  // it: most of a working turn is the thinking gap between a tool result and
  // the next tool call, and flipping to idle there makes an actively-working
  // Codex render as motionless on the dashboard.
  let turnActive = false;
  let activeTurnId: string | undefined;
  let awaitingUserMessage = false;
  let openedAt: number | undefined;
  let terminalEvent: CodexRolloutSummary['terminalEvent'];
  const pendingCalls = new Map<string, string>();

  for (const parsed of parseJsonl(raw)) {
    if (!isRecord(parsed)) continue;
    const value = parsed;
    const type = stringAt(value, 'type');
    if (type === 'session_meta') {
      const payload = objectAt(value, 'payload');
      if (!payload) continue;
      sessionId = stringAt(payload, 'id') ?? sessionId;
      cwd = stringAt(payload, 'cwd') ?? cwd;
      originator = stringAt(payload, 'originator') ?? originator;
      startedAt = timestampMs(stringAt(payload, 'timestamp')) ?? startedAt;
      isSubagent = isSubagent || codexSessionMetaIsSubagent(payload);
    } else if (type === 'event_msg') {
      const payload = objectAt(value, 'payload');
      if (!payload) continue;
      switch (stringAt(payload, 'type')) {
        case 'task_started':
          turnActive = true;
          activeTurnId = stringAt(payload, 'turn_id');
          awaitingUserMessage = true;
          openedAt = timestampMs(stringAt(value, 'timestamp'));
          terminalEvent = undefined;
          contextWindow = numberAt(payload, 'model_context_window') || contextWindow;
          break;
        case 'user_message':
          turnActive = true;
          // Codex normally emits task_started before its user_message. Keep
          // that turn's id, but never inherit a previous turn's id when the
          // new task_started fell outside the sampled window.
          activeTurnId = stringAt(payload, 'turn_id') ?? (awaitingUserMessage ? activeTurnId : undefined);
          awaitingUserMessage = false;
          openedAt = timestampMs(stringAt(value, 'timestamp')) ?? openedAt;
          terminalEvent = undefined;
          // Turn boundary: calls left dangling by the head/tail sampling gap
          // must not leak into the new turn's state.
          pendingCalls.clear();
          if (!goal) {
            const cleaned = cleanGoal(stringAt(payload, 'message') ?? stringAt(payload, 'text') ?? '');
            if (cleaned) goal = cleaned;
          }
          break;
        case 'agent_message':
          // Mid-turn assistant messages are routine; only task_complete /
          // turn_aborted ends the turn.
          break;
        case 'task_complete':
        case 'turn_aborted': {
          const endTurnId = stringAt(payload, 'turn_id');
          // Delayed completion of an earlier turn cannot close a newer one.
          if (activeTurnId && endTurnId && activeTurnId !== endTurnId) break;
          const at = timestampMs(stringAt(value, 'timestamp'));
          if (at !== undefined && openedAt !== undefined && at < openedAt) break;
          terminalEvent = at !== undefined
            ? { type: stringAt(payload, 'type') as 'task_complete' | 'turn_aborted', at }
            : undefined;
          turnActive = false;
          awaitingUserMessage = false;
          currentTask = undefined;
          // The turn is over — any unmatched function_call is a sampling
          // artifact (its output fell in the gap between the head and tail
          // windows), not an in-flight tool. Without this, a long rollout
          // whose file ends in task_complete reads as 'processing' forever.
          pendingCalls.clear();
          break;
        }
        case 'token_count': {
          const info = objectAt(payload, 'info');
          if (!info) break;
          const total = objectAt(info, 'total_token_usage');
          if (total) totalTokens = codexUsageTotal(total);
          const last = objectAt(info, 'last_token_usage');
          if (last) lastContextTokens = codexUsageContext(last);
          contextWindow = numberAt(info, 'model_context_window') || contextWindow;
          break;
        }
        default:
          if (stringAt(payload, 'type')?.endsWith('_end')) {
            const callId = stringAt(payload, 'call_id');
            if (callId) pendingCalls.delete(callId);
          }
      }
    } else if (type === 'response_item') {
      const payload = objectAt(value, 'payload');
      if (!payload) continue;
      if (stringAt(payload, 'type') === 'function_call') {
        const name = stringAt(payload, 'name') ?? 'tool';
        const arg = extractCodexToolArg(stringAt(payload, 'arguments') ?? '');
        const task = arg ? `${name} ${arg}` : name;
        const callId = stringAt(payload, 'call_id');
        if (callId) pendingCalls.set(callId, task);
        currentTask = task;
      } else if (stringAt(payload, 'type') === 'function_call_output') {
        const callId = stringAt(payload, 'call_id');
        if (callId) pendingCalls.delete(callId);
        currentTask = lastMapValue(pendingCalls);
      }
    } else if (type === 'turn_context') {
      const payload = objectAt(value, 'payload');
      if (!payload) continue;
      modelName = stringAt(payload, 'model') ?? modelName;
      effort = stringAt(payload, 'effort') ?? effort;
      const sandbox = objectAt(payload, 'sandbox_policy');
      const collaboration = objectAt(payload, 'collaboration_mode');
      permissionMode = (collaboration && stringAt(collaboration, 'mode') === 'plan')
        ? 'plan'
        : (sandbox ? stringAt(sandbox, 'type') : undefined) ?? permissionMode;
      contextWindow = numberAt(payload, 'model_context_window') || contextWindow;
    }
  }

  const state = turnActive || pendingCalls.size > 0 ? 'processing' : 'idle';
  return {
    hasPendingCalls: pendingCalls.size > 0,
    terminalEvent,
    isSubagent,
    originator,
    sessionId,
    cwd,
    startedAt,
    // Effort rides its own field; folding it into the model string hid it from
    // every surface that renders `effortLevel`.
    modelName,
    effort,
    permissionMode,
    state,
    currentTask,
    goal,
    totalTokens: totalTokens || undefined,
    contextPercent: contextWindow > 0 && lastContextTokens > 0
      ? (lastContextTokens / contextWindow) * 100
      : undefined,
  };
}

export interface LocatedCodexRolloutSummary {
  path: string;
  mtimeMs: number;
  summary: CodexRolloutSummary;
}

/** Locate and summarize a rollout by the stable id carried by lifecycle hooks.
 * This path is independent of pid/fd enumeration, so it works on Windows and
 * can distinguish desktop from TUI via session_meta.originator. */
export function codexRolloutSummaryForSession(
  sessionId: string,
  sessionsRoot?: string,
): LocatedCodexRolloutSummary | null {
  const path = locateCodexRollout(sessionId, sessionsRoot);
  if (!path) return null;
  try {
    const stat = statSync(path);
    const raw = readFileHeadAndTail(path, 256 * 1024, MAX_SAMPLE_BYTES);
    if (!raw) return null;
    return { path, mtimeMs: stat.mtimeMs, summary: parseCodexRollout(raw) };
  } catch {
    return null;
  }
}

async function scanCommand(file: 'ps' | 'lsof', args: string[],
    options: { encoding: 'utf8'; timeout: number; maxBuffer: number }): Promise<{ stdout: string }> {
  if (!backgroundProbes) return execFileAsync(file, args, options);
  const result = await backgroundProbes.read(file, args, options.timeout, options.maxBuffer);
  if (result?.code !== 0) throw new Error('Process scan unavailable');
  return result;
}

export async function collectProcessInfo(): Promise<ProcInfo[]> {
  if (process.platform === 'win32') return collectProcessInfoWin32();
  try {
    const { stdout } = await scanCommand('ps', ['-ww', '-eo', 'pid=,ppid=,rss=,tty=,command='], {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return parseProcessTable(stdout);
  } catch {
    return [];
  }
}

async function collectProcessesByPid(pids: number[]): Promise<ProcInfo[]> {
  if (process.platform === 'win32') {
    return (await collectProcessInfoWin32()).filter(row => pids.includes(row.pid));
  }
  try {
    const { stdout } = await scanCommand('ps', ['-ww', '-p', pids.join(','), '-o', 'pid=,ppid=,rss=,tty=,command='], {
      encoding: 'utf8', timeout: 2_000, maxBuffer: 2 * 1024 * 1024,
    });
    return parseProcessTable(stdout);
  } catch { return []; }
}

/**
 * Windows scan backend. `ps` there only exists under git-bash and reports MSYS
 * processes, not native Win32 command lines — so the previous "run ps anyway"
 * path saw nothing worth observing. Win32_Process has the real command lines.
 * A PowerShell spawn per poll is real overhead; if it matters on hardware the
 * fix is a persistent coprocess like the plugin's volume path (#143).
 */
async function collectProcessInfoWin32(): Promise<ProcInfo[]> {
  try {
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      // Windows PowerShell pipes default to the OEM codepage, which mangles
      // non-ASCII command lines (C:\Users\罗宾\… is a normal path here) —
      // pin the pipe to UTF-8 before emitting anything. It must be a BOM-LESS
      // UTF8Encoding: `[System.Text.Encoding]::UTF8` carries a preamble, and
      // Console.OutputEncoding writes that preamble into the redirected pipe,
      // so the JSON arrives as "\uFEFF[{…" and JSON.parse throws — the scan
      // then reports zero processes and Windows observation is blind with no
      // error anywhere. (`parseCimProcessTable` also strips a leading BOM, so
      // neither side alone can reintroduce the blackout.)
      '[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false; ' +
        // Project in the WQL query, not just in Select-Object: Win32_Process
        // has ~45 properties and every one of them is marshaled per process
        // per poll otherwise.
        "Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,WorkingSetSize,CommandLine FROM Win32_Process'" +
        ' | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress',
    ], {
      encoding: 'utf8',
      // Measured at ~10.4s on a Windows 11 host whose Win32_Process provider is
      // slow (bare PowerShell startup there is 0.55s, and narrowing the query
      // does not help), so a 10s budget timed out on every single scan and the
      // observer was permanently blind. The cost is bounded by the adaptive
      // cooldown in nextScanIntervalMs(), not by this timeout.
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return parseCimProcessTable(stdout);
  } catch {
    return [];
  }
}

/**
 * Parse `Win32_Process | ConvertTo-Json` output into the shared ProcInfo shape.
 * ConvertTo-Json emits a bare object when a single row matches and an array
 * otherwise; CommandLine is null for protected/system processes (those rows
 * carry nothing observable and are dropped); WorkingSetSize is bytes where ps
 * reports KB. Windows has no controlling tty, so every row is tty-less — which
 * host app owns a tty-less Codex there is still unmeasured (#143).
 */
export function parseCimProcessTable(json: string): ProcInfo[] {
  let parsed: unknown;
  try {
    // A UTF-8 BOM ahead of the payload is a JSON.parse SyntaxError, and the
    // failure mode is total: every process is dropped and the daemon reports
    // "nothing to observe" rather than "the scan broke". PowerShell puts one
    // there whenever the console encoding carries a preamble.
    parsed = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const result: ProcInfo[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const pid = numberAt(row, 'ProcessId');
    const command = stringAt(row, 'CommandLine')?.trim();
    if (pid <= 0 || !command) continue;
    result.push({
      pid,
      ppid: numberAt(row, 'ParentProcessId'),
      rssKb: Math.round(numberAt(row, 'WorkingSetSize') / 1024),
      tty: undefined,
      command,
    });
  }
  return result;
}

/** Extract the enclosing macOS app name from an executable path, e.g.
 *  "/Applications/ChatGPT.app/Contents/Resources/codex …" → "ChatGPT". */
export function appNameFromCommand(command: string): string | undefined {
  const m = command.match(/\/([^/]+)\.app\//);
  return m ? m[1] : undefined;
}

/** Walk up the process tree (bounded) looking for the .app bundle that hosts
 *  this process. GUI-hosted agent sessions (Claude.app, ChatGPT.app) have no
 *  tty, so the owning app is how the injector finds their UI. */
export function resolveHostApp(
  pid: number,
  byPid: Map<number, ProcInfo>,
  maxDepth = 6,
): string | undefined {
  let cur = byPid.get(pid);
  for (let i = 0; i < maxDepth && cur; i++) {
    const name = appNameFromCommand(cur.command);
    if (name) return name;
    if (!cur.ppid || cur.ppid <= 1) break;
    cur = byPid.get(cur.ppid);
  }
  return undefined;
}

function collectClaudeSessions(processes: ProcInfo[], previous: ObservedSession[] = []): {
  sessions: ObservedSession[]; identityReads: { candidates: number; unreadable: number; retained: number };
} {
  const configDirs = claudeConfigDirs();
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const sessions: ObservedSession[] = [];
  const candidates: Array<{ proc: ProcInfo; file: ClaudeSessionFile }> = [];
  const identityReads = { candidates: 0, unreadable: 0, retained: 0 };
  for (const proc of processes) {
    if (!isClaudeSessionProcessCommand(proc.command)) continue;
    identityReads.candidates += 1;
    const file = findClaudeSessionFile(configDirs, proc.pid);
    if (file) candidates.push({ proc, file });
    else {
      identityReads.unreadable += 1;
      // A session file can be absent or half-written during Claude's update.
      // This scan still positively sees the same Claude process. Losing its
      // metadata is not evidence the conversation ended; keep only a previously
      // established identity. A missing PID, non-Claude argv, a valid replacement
      // identity, spare or parked-job record still removes the old row.
      const prior = previous.find(s => s.agentType === 'claude-code' && s.pid === proc.pid);
      if (prior) { sessions.push({ ...prior }); identityReads.retained += 1; }
    }
  }
  for (const { proc, file: sessionFile } of selectClaudeConversationFiles(candidates)) {
    const transcript = findClaudeTranscript(configDirs, sessionFile.cwd, sessionFile.sessionId);
    // Head+tail so the FIRST user prompt (the session goal, at the file start) is
    // parsed alongside recent activity (at the tail).
    const summary = transcript
      ? parseClaudeTranscript(readFileHeadAndTail(transcript, 64 * 1024, MAX_TAIL_BYTES), sessionFile.sessionId)
      : { state: 'idle' as const, customTitle: undefined };
    const lastActivityAt = transcript ? fileMtimeMs(transcript) : undefined;
    const state = observedStateAfterSilence(summary.state, lastActivityAt);
    sessions.push({
      id: `observed:claude:${sessionFile.sessionId}`,
      port: 0,
      pid: proc.pid,
      projectName: projectNameFromCwd(sessionFile.cwd),
      displayName: claudeDisplayName(sessionFile, summary.customTitle),
      agentType: 'claude-code',
      alive: true,
      state,
      modelName: summary.modelName,
      startedAt: new Date(sessionFile.startedAt).toISOString(),
      controlMode: 'observed',
      cwd: sessionFile.cwd,
      tty: proc.tty,
      appName: proc.tty ? undefined : resolveHostApp(proc.pid, byPid),
      currentTask: state === 'processing' ? summary.currentTask : undefined,
      goal: summary.goal,
      contextPercent: summary.contextPercent,
      totalTokens: summary.totalTokens,
      lastActivityAt,
    });
  }
  return { sessions, identityReads };
}

async function collectCodexSessions(
  processes: ProcInfo[],
  rolloutCache: CodexRolloutCache,
  readRollouts: (pids: number[]) => Promise<Map<number, string[]>>,
): Promise<ObservedSession[]> {
  const codex = processes.filter((p) => isCodexSessionProcessCommand(p.command));
  if (codex.length === 0) return [];
  const rolloutsByPid = await readRollouts(codex.map((p) => p.pid));
  return collectCodexSessionsFromRollouts(processes, rolloutsByPid, rolloutCache);
}

/** Testable async projection from open rollout paths to top-level sessions. */
export async function collectCodexSessionsFromRollouts(
  processes: ProcInfo[],
  rolloutsByPid: Map<number, string[]>,
  rolloutCache: CodexRolloutCache,
  now = Date.now(),
): Promise<ObservedSession[]> {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const codex = processes.filter((p) => isCodexSessionProcessCommand(p.command));
  const activeRollouts = new Set<string>();
  for (const paths of rolloutsByPid.values()) {
    for (const path of paths) activeRollouts.add(path);
  }
  rolloutCache.retain(activeRollouts);
  const sessions: ObservedSession[] = [];
  const seen = new Set<string>();
  for (const proc of codex) {
    for (const rollout of rolloutsByPid.get(proc.pid) ?? []) {
      // Sequential awaits deliberately bound memory/read pressure to one rollout
      // sample at a time while still yielding the daemon event loop.
      const snapshot = await rolloutCache.get(rollout);
      if (!snapshot || snapshot.summary.isSubagent) continue;
      const parsed = snapshot.summary;
      let state = parsed.state;
      if (state === 'processing' && !parsed.hasPendingCalls && now - snapshot.mtimeMs > STALE_TURN_MS) {
        state = 'idle';
      }
      const desktop = proc.command.includes('app-server');
      if (desktop && state === 'idle' && now - snapshot.mtimeMs > CODEX_APP_IDLE_ROLLOUT_TTL_MS) {
        continue;
      }
      const sessionId = parsed.sessionId ?? codexRolloutId(rollout);
      if (seen.has(sessionId)) continue;
      seen.add(sessionId);
      const cwd = parsed.cwd;
      // Codex's own memory-consolidation agent is not the user's work.
      if (isCodexBackgroundCwd(cwd)) continue;
      sessions.push({
        id: desktop ? `observed:codex-app:${sessionId}` : `observed:codex:${sessionId}`,
        port: 0,
        pid: proc.pid,
        projectName: cwd ? projectNameFromCwd(cwd) : 'Codex',
        agentType: desktop ? 'codex-app' : 'codex-cli',
        tty: proc.tty,
        appName: proc.tty ? undefined : resolveHostApp(proc.pid, byPid),
        alive: true,
        state,
        modelName: parsed.modelName,
        ...(parsed.effort ? { effortLevel: parsed.effort } : {}),
        ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {}),
        startedAt: parsed.startedAt ? new Date(parsed.startedAt).toISOString() : new Date().toISOString(),
        controlMode: 'observed',
        cwd,
        currentTask: parsed.currentTask,
        goal: parsed.goal,
        contextPercent: parsed.contextPercent,
        totalTokens: parsed.totalTokens,
        lastActivityAt: snapshot.mtimeMs,
        ...(parsed.originator ? { codexOriginator: parsed.originator } : {}),
      });
    }
  }
  return sessions;
}

/**
 * A Codex process that can own a user session.
 *
 * `codex app-server` was excluded here originally because it was only ever an
 * IDE extension's headless backend. The ChatGPT.app Codex desktop app now runs
 * exactly that command for a real, user-facing session
 * (`/Applications/ChatGPT.app/Contents/Resources/codex … app-server`), so the
 * process shape no longer separates the two and the exclusion made every
 * desktop-app session invisible — no session row, no creature — even though its
 * lifecycle hooks were landing in the timeline the whole time.
 *
 * Admission is settled downstream instead, by whether the pid holds an open
 * rollout file: an app-server with no conversation holds none and is dropped in
 * `collectCodexSessions`. The Electron helpers ship a capital-`Codex` basename
 * (`Codex (Renderer)` on macOS, `Codex.exe` on Windows), which the exact-case
 * stem compare in `cmdHasBinary` excludes; the `--type=` guard is the belt to
 * that suspenders, since only the Windows helpers carry the app's own name.
 */
export function isCodexSessionProcessCommand(command: string): boolean {
  return cmdHasBinary(command, 'codex') && !command.includes('grep') &&
    !isElectronChildProcess(command);
}

/** Fallback session id for a rollout with no parsable `session_meta`. */
function codexRolloutId(rolloutPath: string): string {
  return basename(rolloutPath).replace(/^rollout-/, '').replace(/\.jsonl$/, '');
}

/**
 * Surface standalone `opencode` processes (not launched via `agentdeck opencode`).
 * Unlike Claude Code / Codex, OpenCode has no lifecycle hooks, so without this a
 * directly-run `opencode` is invisible to the daemon and its creature never appears.
 * OpenCode keeps no easily-parsed per-PID session state, so we report it as alive/idle
 * with the project derived from the process cwd — enough to surface the creature.
 */
async function collectOpenCodeSessions(processes: ProcInfo[]): Promise<ObservedSession[]> {
  const procs = processes.filter((p) => isOpenCodeSessionProcessCommand(p.command));
  if (procs.length === 0) return [];
  const cwdByPid = await cwdForPids(procs.map((p) => p.pid));
  return procs.map((proc) => {
    const cwd = cwdByPid.get(proc.pid);
    return {
      id: `observed:opencode:${proc.pid}`,
      port: 0,
      pid: proc.pid,
      projectName: cwd ? projectNameFromCwd(cwd) : 'OpenCode',
      agentType: 'opencode' as const,
      alive: true,
      state: 'idle' as const,
      startedAt: new Date().toISOString(),
      controlMode: 'observed' as const,
      cwd,
    };
  });
}

/**
 * OpenCode subcommands that host no session of their own. OpenCode 2.x keeps
 * one background server for every session (`opencode serve --service`, started
 * from the user's home directory); counted as a session it showed an idle
 * creature named after the home folder beside the real one (2026-11-24,
 * OpenCode 2.4.1). The TUI that talks to it is the session; `opencode run` is
 * one too.
 */
const OPENCODE_NON_SESSION_SUBCOMMANDS = new Set([
  'serve', 'web', 'api', 'mcp', 'service', 'auth', 'plugin', 'models', 'stats', 'session',
  'debug', 'upgrade', 'update', 'uninstall', 'export', 'import', 'github', 'completion',
]);

export function isOpenCodeSessionProcessCommand(command: string): boolean {
  if (!cmdHasBinary(command, 'opencode') || command.includes('grep') || command.includes('agentdeck')) return false;
  const tokens = command.trim().split(/\s+/);
  const at = tokens.findIndex((token) => (token.replace(/^"+|"+$/g, '').split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '') === 'opencode');
  const subcommand = tokens.slice(at + 1).find((token) => !token.startsWith('-'));
  return !(subcommand && OPENCODE_NON_SESSION_SUBCOMMANDS.has(subcommand));
}

/**
 * Bind file-observed Antigravity identities to a process only when exact
 * workspace metadata identifies one owner. File evidence still owns freshness.
 */
export function bindAntigravityOwners(rows: ObservedSession[], owners: Array<{ conversationId: string; pid: number }>): void {
  for (const row of rows) {
    const ids = new Set(owners.filter(owner => owner.conversationId === rawSessionId(row.id) && Number.isInteger(owner.pid) && owner.pid > 0).map(owner => owner.pid));
    row.pid = ids.size === 1 ? [...ids][0] : 0;
  }
}

/**
 * Background tasks of the Antigravity conversations the last scan admitted,
 * keyed by conversation id. Kept off the row so the command text never reaches
 * a session broadcast; the daemon's coordination tick reads it.
 */
export const antigravityBackgroundTasks = new Map<string, AntigravityBackgroundTask[]>();

export async function collectAntigravitySessions(
  roots = ['antigravity-cli', 'antigravity'].map(name => join(homedir(), '.gemini', name)), nowMs = Date.now(),
): Promise<ObservedSession[]> {
  // Recent explicit transcript evidence, not process presence, owns identity
  // and state. Missing/unsupported records do not invent idle PID sessions.
  const byId = new Map<string, ObservedSession>();
  const background = new Map<string, AntigravityBackgroundTask[]>();
  for (const root of roots) {
    const snapshot = scanAntigravityRoot(root, nowMs);
    if (snapshot.status !== 'known') continue;
    const projects = antigravityProjectNames(root);
    for (const observation of snapshot.observations) {
      if (observation.status !== 'known' || !observation.state || !observation.startedAtMs) continue;
      const id = `observed:antigravity:${observation.conversationId}`;
      if (byId.has(id)) continue;
      byId.set(id, {
        ...(basename(root) === 'antigravity-cli' ? { [antigravityCliRoot]: root } : {}),
        id, port: 0, pid: 0, projectName: projects[observation.conversationId] ?? 'Antigravity',
        agentType: 'antigravity', alive: true, state: observation.state,
        modelName: observation.model, goal: observation.goal, currentTask: observation.currentTask,
        lastActivityAt: Math.min(observation.updatedAtMs!, observation.modifiedAtMs!),
        startedAt: new Date(observation.startedAtMs).toISOString(), controlMode: 'observed',
      });
      if (observation.backgroundTasks?.length) background.set(observation.conversationId, observation.backgroundTasks);
    }
  }
  antigravityBackgroundTasks.clear();
  for (const [id, tasks] of background) antigravityBackgroundTasks.set(id, tasks);
  return [...byId.values()];
}

/**
 * Surface Kiro sessions without changing how Kiro is launched. Kiro CLI
 * 2.18.1 v2 persists `conversations_v2` in app-data SQLite; v3 persists nested
 * session JSONL under `KIRO_HOME/sessions`. The CLI does not
 * expose a daemon attach API, so active process cwd is correlated with the
 * newest matching record. This is intentionally observation-only: no
 * `agentdeck kiro` PTY and no default-agent rewrite.
 */
async function collectKiroSessions(
  processes: ProcInfo[],
  cache: KiroSessionCache,
): Promise<ObservedSession[]> {
  const cli = activeKiroCliProcesses(processes);
  const ide = processes.filter((proc) => isKiroIdeProcessCommand(proc.command));
  if (cli.length === 0 && ide.length === 0) return [];

  const cwdByPid = await cwdForPids([...cli, ...ide].map((proc) => proc.pid));
  const snapshots = cli.length > 0
    ? (await readKiroNativeSessionSnapshots(undefined, cache)).snapshots
    : [];
  return collectKiroSessionsFromSnapshots(processes, snapshots, cwdByPid);
}

/** Testable projection from Kiro processes + persisted session pairs.
 *
 *  `now` is injectable because the projection is only pure if its clock is:
 *  `observedStateAfterSilence` decays a `processing` snapshot to `idle` after
 *  STALE_TURN_MS, so a fixture pinned to a fixed timestamp silently flips
 *  verdict once the wall clock passes that threshold — a test written today
 *  that fails tomorrow, having proven nothing in between. */
export function collectKiroSessionsFromSnapshots(
  processes: ProcInfo[],
  snapshots: KiroSessionSnapshot[],
  cwdByPid: ReadonlyMap<number, string> = new Map(),
  now: number = Date.now(),
): ObservedSession[] {
  const byPid = new Map(processes.map((proc) => [proc.pid, proc]));
  const cli = activeKiroCliProcesses(processes);
  const ide = processes.filter((proc) => isKiroIdeProcessCommand(proc.command));
  const claimed = new Set<string>();
  const result: ObservedSession[] = [];

  for (const proc of cli) {
    const cwd = cwdByPid.get(proc.pid);
    const hostApp = proc.tty ? undefined : resolveHostApp(proc.pid, byPid);
    const inKiroIde = hostApp?.toLowerCase() === 'kiro';
    const explicitSessionId = kiroResumeSessionId(proc.command);
    const explicit = explicitSessionId
      ? snapshots.find((snapshot) => snapshot.sessionId === explicitSessionId)
      : undefined;
    const sameCwd = snapshots.filter((snapshot) =>
      !claimed.has(snapshot.sessionId) && cwd && snapshot.cwd && samePath(snapshot.cwd, cwd));
    const snapshot = explicit
      ?? (sameCwd.length > 0 ? sameCwd : snapshots.filter((item) => !claimed.has(item.sessionId)))[0];
    if (snapshot) claimed.add(snapshot.sessionId);

    const rawState = snapshot?.state ?? 'idle';
    // Explicit Kiro turn boundaries survive silent tools; recency is not completion.
    const state = rawState;
    const sessionKey = snapshot?.sessionId ?? String(proc.pid);
    const realCwd = snapshot?.cwd ?? cwd;
    const agentType = inKiroIde ? 'kiro-ide' as const : 'kiro-cli' as const;
    result.push({
      id: `observed:${inKiroIde ? 'kiro-ide' : 'kiro'}:${sessionKey}`,
      port: 0,
      pid: proc.pid,
      projectName: realCwd ? projectNameFromCwd(realCwd) : (inKiroIde ? 'Kiro IDE' : 'Kiro'),
      agentType,
      alive: true,
      state,
      modelName: snapshot?.modelName,
      startedAt: new Date(snapshot?.createdAt ?? now).toISOString(),
      controlMode: 'observed',
      cwd: realCwd,
      tty: proc.tty,
      appName: hostApp,
      currentTask: state === 'processing' ? snapshot?.currentTask : undefined,
      goal: snapshot?.goal,
      lastActivityAt: snapshot?.lastActivityAt,
    });
  }

  // A Kiro IDE parent with a kiro-cli/ACP child is already represented by that
  // child above. Keep a process-only row only when the IDE has no observable
  // agent child, which avoids one chat appearing twice.
  for (const proc of ide) {
    if (cli.some((child) => isDescendantOf(child.pid, proc.pid, byPid))) continue;
    const cwd = cwdByPid.get(proc.pid);
    result.push({
      id: `observed:kiro-ide:${proc.pid}`,
      port: 0,
      pid: proc.pid,
      projectName: cwd && cwd !== '/' ? projectNameFromCwd(cwd) : 'Kiro IDE',
      agentType: 'kiro-ide',
      alive: true,
      state: 'idle',
      startedAt: new Date(now).toISOString(),
      controlMode: 'observed',
      cwd: cwd && cwd !== '/' ? cwd : undefined,
      appName: appNameFromCommand(proc.command) ?? 'Kiro',
    });
  }

  return result;
}

export function isKiroCliProcessCommand(command: string): boolean {
  const binary = cmdHasBinary(command, 'kiro-cli-chat')
    ? 'kiro-cli-chat'
    : cmdHasBinary(command, 'kiro-cli')
      ? 'kiro-cli'
      : cmdHasBinary(command, 'kiro')
        ? 'kiro'
        : undefined;
  if (!binary || isElectronChildProcess(command) || command.includes('grep') || command.includes('agentdeck')) {
    return false;
  }
  if (binary === 'kiro-cli-chat') return true;

  // `kiro-cli` is also the management executable. A long-running browser login
  // (and a scanner that happens to catch `doctor`, `settings`, etc.) is not a
  // coding session. Bare invocation and the chat/ACP entry points are sessions;
  // known management subcommands are not. Skip values of global options so an
  // agent literally named "doctor" remains a valid chat invocation.
  const args = argvishTokens(command);
  const binaryIndex = args.findIndex((token) => binaryStem(token) === binary);
  if (args.slice(binaryIndex + 1).some((token) => ['--version', '-V', '--help', '-h', '--help-all'].includes(token))) {
    return false;
  }
  const positionals: string[] = [];
  const optionsWithValues = new Set(['--agent', '--resume-id', '--repo']);
  for (let index = binaryIndex + 1; index < args.length; index += 1) {
    const token = args[index];
    if (optionsWithValues.has(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith('-')) continue;
    positionals.push(token);
    break;
  }
  const subcommand = positionals[0];
  if (!subcommand || ['chat', 'acp'].includes(subcommand)) return true;
  return !KIRO_NON_SESSION_SUBCOMMANDS.has(subcommand);
}

/** Collapse Kiro's launcher -> `kiro-cli-chat` child pair to the child that
 * actually owns the chat. Newer engines that remain in one process are kept. */
export function activeKiroCliProcesses(processes: ProcInfo[]): ProcInfo[] {
  const matches = processes.filter((proc) => isKiroCliProcessCommand(proc.command));
  const byPid = new Map(processes.map((proc) => [proc.pid, proc]));
  const chatChildren = matches.filter((proc) => cmdHasBinary(proc.command, 'kiro-cli-chat'));
  return matches.filter((proc) => {
    if (cmdHasBinary(proc.command, 'kiro-cli-chat')) {
      // ONE chat runs TWO `kiro-cli-chat` processes, not one: the `chat`
      // process, and an `acp` process its bun TUI spawns underneath it —
      //   kiro-cli chat → kiro-cli-chat chat → bun tui.js → kiro-cli-chat acp
      // Keeping both reported a single conversation as two sessions, and the
      // surplus row then claimed an unrelated transcript (34h old, measured
      // 2026-08-17) through the same-cwd fallback, so one live chat rendered
      // as two decks — one of them showing yesterday's prompt as current.
      // Keep the ancestor-most of each chain.
      return !chatChildren.some((other) =>
        other.pid !== proc.pid && isDescendantOf(proc.pid, other.pid, byPid));
    }
    // A launcher (`kiro-cli chat`) is represented by its kiro-cli-chat child.
    return !chatChildren.some((child) => isDescendantOf(child.pid, proc.pid, byPid));
  });
}

const KIRO_NON_SESSION_SUBCOMMANDS = new Set([
  'debug', 'settings', 'setup', 'update', 'diagnostic', 'init', 'theme', 'issue',
  'login', 'logout', 'whoami', 'profile', 'user', 'doctor', 'launch', 'quit',
  'restart', 'integrations', 'translate', 'dashboard', 'crew', 'mcp', 'inline',
  'agent', 'help',
]);

export function isKiroIdeProcessCommand(command: string): boolean {
  // The macOS CLI installer starts a persistent native host at
  // `/Applications/Kiro CLI.app/.../kiro_cli_desktop --no-dashboard`. `ps`
  // does not quote that path, so leadingCommandTokens() sees `/Applications/Kiro`
  // and a bare `cmdHasBinary(..., 'Kiro')` would misclassify the CLI host as
  // Kiro IDE before the user has even opened a chat.
  if (/[/\\]Kiro CLI\.app[/\\].*[/\\]kiro_cli_desktop(?:\s|$)/.test(command)) return false;
  return (
    cmdHasBinary(command, 'Kiro')
    || /\/Kiro\.app\/Contents\/MacOS\/Kiro(?:\s|$)/.test(command)
  )
    && !/\bKiro Helper\b/.test(command)
    && !isElectronChildProcess(command)
    && !command.includes('grep')
    && !command.includes('agentdeck');
}

export function kiroResumeSessionId(command: string): string | undefined {
  const match = command.match(/(?:^|\s)--resume-id(?:=|\s+)["']?([A-Za-z0-9_-]{1,256})/);
  return match?.[1];
}

export function isAntigravityProcessCommand(command: string): boolean {
  return (
    // `agy` is the Antigravity CLI binary (Homebrew cask). This is the one the
    // user actually runs for coding; the GUI app patterns below were the only
    // matches in the original "creature foundation", which left the CLI blind.
    cmdHasBinary(command, 'agy') ||
    // The Windows IDE binary is `Antigravity.exe` — capitalised, with no
    // lowercase CLI twin to confuse it with, so this is the one matcher that
    // may fold case. The macOS patterns below are shaped for `.app` bundles
    // and match nothing on a Win32 command line.
    cmdHasBinary(command, 'antigravity', { ignoreCase: true }) ||
    /\/Antigravity\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/.test(command) ||
    /\bAntigravity(?:\s|$)/.test(command)
  ) &&
    !/\bAntigravity Helper\b/.test(command) &&
    // Windows names its Electron children after the app itself, so without this
    // one running IDE became a renderer/GPU/utility row each — a fleet of
    // phantom sessions with no session file to admit them, since Antigravity is
    // the one observed agent with no downstream identity gate.
    !isElectronChildProcess(command) &&
    !command.includes('grep') &&
    !command.includes('agentdeck');
}

/** cwd path for each pid via `lsof -d cwd` (best-effort; empty map on failure). */
export async function cwdForPids(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  if (pids.length === 0) return map;
  // Windows ships no lsof, and Win32_Process carries no working directory —
  // an explicit gap (#143) rather than a failed spawn on every 5s scan.
  // Consequence: observed OpenCode/Antigravity sessions there fall back to
  // their agent-name project label instead of the real directory.
  if (process.platform === 'win32') return map;
  try {
    const args = ['-a', '-d', 'cwd', '-Fn', ...pids.map((p) => `-p${p}`)];
    const { stdout } = await scanCommand('lsof', args, {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 1024 * 1024,
    });
    let cur: number | null = null;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) cur = Number(line.slice(1));
      else if (line.startsWith('n') && cur != null) map.set(cur, line.slice(1));
    }
  } catch {
    // lsof unavailable / permission — fall back to no cwd (projectName "OpenCode").
  }
  return map;
}

export function dedupeObservedSessions(
  observed: ObservedSession[],
  managedSessions: EnrichedSession[],
  processes: ProcInfo[],
): ObservedSession[] {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const managedIds = new Set(managedSessions.map((s) => s.id));
  const managedRawIds = new Set(managedSessions.map((s) => rawSessionId(s.id)));
  const managedPids = managedSessions
    .map((s) => (s as EnrichedSession & { pid?: number }).pid)
    .filter((pid): pid is number => typeof pid === 'number' && pid > 0);

  return observed.filter((session) => {
    if (managedIds.has(session.id)) return false;
    const rawId = rawSessionId(session.id);
    if (managedIds.has(rawId) || managedRawIds.has(rawId)) return false;
    // One Desktop app-server owns many independent rollouts. A hook-observed
    // conversation sharing that process must suppress only its matching id,
    // not every sibling conversation under the same pid.
    if (session.agentType === 'codex-app') return true;
    return !managedPids.some((pid) => pid === session.pid || isDescendantOf(session.pid, pid, byPid));
  });
}

function claudeConfigDirs(): string[] {
  const dirs = [join(homedir(), '.claude')];
  const envDir = process.env.CLAUDE_CONFIG_DIR;
  if (envDir && !dirs.includes(envDir)) dirs.push(envDir);
  return dirs.filter((dir) => existsSync(dir));
}

function findClaudeSessionFile(configDirs: string[], pid: number): ClaudeSessionFile | null {
  for (const dir of configDirs) {
    const path = join(dir, 'sessions', `${pid}.json`);
    if (!safeRegularFile(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<{
        pid: number;
        sessionId: string;
        cwd: string;
        startedAt: number;
      }>;
      if (parsed.pid !== pid || typeof parsed.sessionId !== 'string' ||
          typeof parsed.cwd !== 'string' || typeof parsed.startedAt !== 'number') {
        continue;
      }
      const raw = parsed as Record<string, unknown>;
      const shortId = (key: string) => {
        const value = raw[key];
        return typeof value === 'string' && value.length > 0 ? value.slice(0, 64) : undefined;
      };
      return {
        pid: parsed.pid,
        sessionId: parsed.sessionId.slice(0, 256),
        cwd: parsed.cwd.slice(0, 4096),
        startedAt: parsed.startedAt,
        kind: shortId('kind'),
        jobId: shortId('jobId'),
        parkedJobId: shortId('parkedJobId'),
        spare: raw.spare === true,
        name: typeof raw.name === 'string' ? raw.name.slice(0, 4096) : undefined,
        nameSource: shortId('nameSource'),
      };
    } catch {
      continue;
    }
  }
  return null;
}

function findClaudeTranscript(configDirs: string[], cwd: string, sessionId: string): string | null {
  const encoded = encodeClaudeCwd(cwd);
  for (const dir of configDirs) {
    const projects = join(dir, 'projects');
    const primary = join(projects, encoded, `${sessionId}.jsonl`);
    if (safeRegularFile(primary)) return primary;
    try {
      for (const entry of readdirSync(projects, { withFileTypes: true }).slice(0, 250)) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const candidate = join(projects, entry.name, `${sessionId}.jsonl`);
        if (safeRegularFile(candidate)) return candidate;
      }
    } catch {
      // Missing projects dir is normal for fresh installs.
    }
  }
  return null;
}

/**
 * Open rollout files per pid. A terminal `codex` owns exactly one, but a desktop
 * app-server pid owns one per open conversation — so this is 1:N and every entry
 * becomes its own session.
 */
async function mapCodexPidsToRollouts(pids: number[]): Promise<Map<number, string[]>> {
  if (pids.length === 0) return new Map();
  // Windows ships no lsof/procfs equivalent, so this is an explicit platform
  // gap (#143) rather than a silent lsof spawn failure: Codex processes found
  // by the scan are dropped here until an identity source is measured — the
  // codex_* hooks are the likely one, as on macOS.
  if (process.platform === 'win32') return new Map();
  if (process.platform === 'linux') {
    const map = new Map<number, string[]>();
    for (const pid of pids) {
      try {
        const paths = new Set<string>();
        for (const fd of await readdirAsync(`/proc/${pid}/fd`)) {
          try {
            const path = await readlinkAsync(`/proc/${pid}/fd/${fd}`);
            if (isCodexRolloutPath(path)) paths.add(path);
          } catch (error) {
            // A descriptor closed after readdir is normal; unreadable process
            // metadata is still unknown, not an empty identity set.
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
        if (paths.size > 0) map.set(pid, [...paths]);
      } catch {
        throw new Error('Codex rollout observation unavailable');
      }
    }
    return map;
  }

  try {
    const args = ['-F', 'pn', ...pids.map((pid) => `-p${pid}`)];
    const { stdout } = await scanCommand('lsof', args, {
      encoding: 'utf8',
      timeout: 2_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return parseLsofRolloutProbe(stdout, pids);
  } catch {
    // A timeout/partial lsof result cannot prove that Desktop conversations
    // closed. Let the scan retain its established roster and freshness stamp.
    throw new Error('Codex rollout observation unavailable');
  }
}

export function parseLsofRolloutProbe(output: string, expectedPids: number[]): Map<number, string[]> {
  const present = new Set(output.split('\n').filter(line => /^p[0-9]+$/.test(line)).map(line => Number(line.slice(1))));
  if (expectedPids.some(pid => !present.has(pid))) throw new Error('Incomplete Codex rollout observation');
  return parseLsofRollouts(output);
}

export function parseLsofRollouts(output: string): Map<number, string[]> {
  const map = new Map<number, string[]>();
  let currentPid: number | null = null;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) {
      currentPid = Number(line.slice(1));
    } else if (line.startsWith('n') && currentPid != null) {
      const path = line.slice(1);
      if (!isCodexRolloutPath(path)) continue;
      const paths = map.get(currentPid) ?? [];
      // The same rollout can appear twice (dup'd fd); one session per file.
      if (!paths.includes(path)) paths.push(path);
      map.set(currentPid, paths);
    }
  }
  return map;
}

/** Epoch-ms of a file's last write, or undefined if it can't be stat'd. */
function fileMtimeMs(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

function readFileHeadAndTail(path: string, headBytes: number, tailBytes: number): string {
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const size = statSync(path).size;
    if (size <= headBytes + tailBytes) {
      const buffer = Buffer.alloc(size);
      readSync(fd, buffer, 0, size, 0);
      return buffer.toString('utf8');
    }

    const head = Buffer.alloc(headBytes);
    readSync(fd, head, 0, headBytes, 0);
    const tail = Buffer.alloc(tailBytes);
    readSync(fd, tail, 0, tailBytes, size - tailBytes);
    const tailText = tail.toString('utf8');
    const firstNewline = tailText.indexOf('\n');
    return `${head.toString('utf8')}\n${firstNewline >= 0 ? tailText.slice(firstNewline + 1) : ''}`;
  } catch {
    return '';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

async function readFileHeadAndTailAsync(path: string, headBytes: number, tailBytes: number): Promise<string> {
  const file = await openAsync(path, 'r');
  try {
    const { size } = await file.stat();
    if (size <= headBytes + tailBytes) {
      const buffer = Buffer.alloc(size);
      await file.read(buffer, 0, size, 0);
      return buffer.toString('utf8');
    }

    const head = Buffer.alloc(headBytes);
    await file.read(head, 0, headBytes, 0);
    const tail = Buffer.alloc(tailBytes);
    await file.read(tail, 0, tailBytes, size - tailBytes);
    const tailText = tail.toString('utf8');
    const firstNewline = tailText.indexOf('\n');
    return `${head.toString('utf8')}\n${firstNewline >= 0 ? tailText.slice(firstNewline + 1) : ''}`;
  } finally {
    await file.close();
  }
}

function parseJsonl(raw: string): unknown[] {
  const values: unknown[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 10 * 1024 * 1024) continue;
    try {
      values.push(JSON.parse(trimmed));
    } catch {
      // Partial tail lines and malformed records are ignored.
    }
  }
  return values;
}

function extractClaudeToolArg(block: Record<string, unknown>): string {
  const input = objectAt(block, 'input');
  if (!input) return '';
  for (const key of ['file_path', 'path', 'command', 'pattern', 'url']) {
    const value = stringAt(input, key);
    if (value) return shortenArg(value);
  }
  return '';
}

function extractCodexToolArg(args: string): string {
  if (!args) return '';
  try {
    const value = JSON.parse(args) as unknown;
    if (!isRecord(value)) return '';
    for (const key of ['file_path', 'path']) {
      const raw = stringAt(value, key);
      if (raw) return shortenArg(basename(raw));
    }
    for (const key of ['cmd', 'command', 'chars', 'target', 'session_id']) {
      const raw = valueToString(value[key]);
      if (raw) return shortenArg(raw);
    }
  } catch {
    return '';
  }
  return '';
}

function valueToString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((v) => typeof v === 'string' ? v : '').filter(Boolean).join(' ') || null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

function shortenArg(value: string): string {
  return redactSecrets(value).replace(/\s+/g, ' ').trim().slice(0, 80);
}

function isClaudeToolResultUserMessage(message: Record<string, unknown> | null): boolean {
  const content = message ? arrayAt(message, 'content') : null;
  return !!content?.length && content.every((block) => isRecord(block) && stringAt(block, 'type') === 'tool_result');
}

function contextWindowForModel(modelName?: string): number {
  if (!modelName) return 0;
  const lower = modelName.toLowerCase();
  if (lower.includes('1m') || lower.includes('1000000')) return 1_000_000;
  if (lower.includes('haiku')) return 200_000;
  if (lower.includes('sonnet')) return 200_000;
  if (lower.includes('opus')) return 200_000;
  return 0;
}

/** Claude Code's project-directory name for a cwd. Backslash and drive-colon
 *  join the POSIX separators so a Windows cwd produces a candidate at all —
 *  `C:\Users\r\proj` → `C--Users-r-proj`. A wrong guess costs nothing: the
 *  caller falls through to scanning the projects directory for the session's
 *  transcript, which is what a Windows daemon does today for every session. */
function encodeClaudeCwd(cwd: string): string {
  return cwd.replace(/[\/\\:_.]/g, '-');
}

// Shared resolver (git root → package.json name → basename) so a session
// observed passively gets the SAME label as one launched via `agentdeck
// <agent>` in the same directory — bare basename made e.g. a Claude app
// session in <repo>/bridge show "bridge" while its PTY twin showed the repo
// name, breaking consistent same-project labels across launch paths.
function projectNameFromCwd(cwd: string): string {
  return resolveProjectNameFromCwdCached(cwd);
}

function safeRegularFile(path: string): boolean {
  try {
    const st = lstatSync(path);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

function isCodexRolloutPath(path: string): boolean {
  const name = basename(path);
  return name.startsWith('rollout-') && name.endsWith('.jsonl');
}

/** First two argv-ish tokens of a command line. Win32 CommandLine quotes an
 *  argv[0] whose path contains spaces — that whole quoted span is one token,
 *  where a plain whitespace split would shear it mid-path. */
function leadingCommandTokens(command: string): string[] {
  const quoted = command.match(/^"([^"]*)"\s*(.*)$/);
  if (!quoted) return command.split(/\s+/).slice(0, 2);
  return [quoted[1], quoted[2].split(/\s+/)[0] ?? ''];
}

function argvishTokens(command: string): string[] {
  const tokens: string[] = [];
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function binaryStem(token: string): string {
  const bare = token.split(/[\\/]/).pop() ?? '';
  return bare.replace(/\.exe$/i, '');
}

/**
 * Chromium/Electron child processes reuse their parent's argv[0], so on Windows
 * every renderer / GPU / utility process of an Electron app carries the app's
 * own executable path — one running IDE shows up as a dozen identical command
 * lines. macOS names its children (`… Helper (Renderer)`) and is excluded by
 * name; Windows has only this flag to go on. Matching the known child types
 * rather than a bare `--type=` keeps a real CLI that happens to take a `--type`
 * option out of the exclusion.
 */
function isElectronChildProcess(command: string): boolean {
  return /--type=(renderer|gpu-process|utility|zygote|broker|crashpad-handler|ppapi|nacl-loader|plugin)\b/.test(command);
}

function cmdHasBinary(command: string, name: string, opts?: { ignoreCase?: boolean }): boolean {
  // Split paths on both separators by hand: path.basename() is
  // platform-flavored at runtime, and a Win32 CommandLine must parse the same
  // way in macOS-run tests as on a Windows daemon.
  //
  // The stem compare is exact-case — it is what excludes the Electron helper
  // basenames (capital "Codex (Renderer)", and on Windows the capital
  // `Codex.exe` / `Claude.exe` those same helpers are named). Only the `.exe`
  // SUFFIX folds case, since the filesystem that names it does. Folding the
  // stem too (the earlier form) silently re-admitted every helper the macOS
  // rule was written to keep out. `ignoreCase` is for GUI binaries that ship a
  // capitalised name on every platform and have no lowercase CLI twin.
  const ignoreCase = opts?.ignoreCase === true;
  return leadingCommandTokens(command).some((token) => {
    const bare = token.replace(/^"+|"+$/g, '').split(/[\\/]/).pop() ?? '';
    const stem = bare.replace(/\.exe$/i, '');
    return ignoreCase
      ? stem.toLowerCase() === name.toLowerCase()
      : stem === name;
  });
}

/**
 * A process that can own a standalone Claude Code session.
 *
 * The native installer's `claude` / `claude.exe` is the direct case. The npm
 * install is not: on Windows `claude` is a `.cmd` shim, so the process the scan
 * sees is `node.exe "…\@anthropic-ai\claude-code\cli.js"` and the binary name
 * never appears in argv[0]. Matching the package path is exact enough that it
 * cannot collide with anything else, and it costs nothing on POSIX, where the
 * same shape appears for npm installs behind a shebang.
 */
export function isClaudeSessionProcessCommand(command: string): boolean {
  if (command.includes('--print') || isElectronChildProcess(command)) return false;
  // The background-job PTY host is a terminal relay for the job under it,
  // never a conversation of its own.
  if (command.includes('--bg-pty-host')) return false;
  if (cmdHasBinary(command, 'claude')) return true;
  // Claude Code's daemon launches a background job straight from the
  // versioned native binary (`~/.local/share/claude/versions/2.1.296 …`), so
  // argv[0] is named after the version, not `claude`. Missing it hid the very
  // conversation the user was working in (2026-10-10).
  const argv0 = leadingCommandTokens(command)[0]?.replace(/^"+|"+$/g, '') ?? '';
  if (/[\\/]claude[\\/]versions[\\/]\d+\.\d+\.\d+[^\\/]*$/.test(argv0)) return true;
  return /[\\/]@anthropic-ai[\\/]claude-code[\\/]cli\.js/.test(command);
}

/**
 * Which live Claude processes are a conversation the user would call a session.
 *
 * Claude Code's background jobs put three kinds of process behind one
 * conversation, and only one of them is it:
 * - an unclaimed **spare** (`spare: true`) is a pre-warmed pool process with a
 *   session id and a cwd but no conversation — it is never a row;
 * - a window whose conversation was **moved to the background** keeps running
 *   as a host shell with `parkedJobId` naming the job, and stops emitting hooks
 *   — the job IS that conversation now, so the window yields to it;
 * - the **job** (`kind: "bg"`) is the live conversation and is the row.
 *
 * A window yields only while its job is visibly alive in the same scan: a
 * stale `parkedJobId` whose job is gone is no evidence the window is empty, so
 * it keeps its row (an unknown never removes a session).
 */
export function selectClaudeConversationFiles<T extends { file: ClaudeSessionFile }>(
  candidates: readonly T[],
): T[] {
  const liveJobs = new Set(
    candidates
      .filter(({ file }) => file.kind === 'bg' && !file.spare && file.jobId)
      .map(({ file }) => file.jobId as string),
  );
  return candidates.filter(({ file }) => {
    if (file.spare) return false;
    if (file.parkedJobId && liveJobs.has(file.parkedJobId)) return false;
    return true;
  });
}

function isDescendantOf(pid: number, ancestorPid: number, byPid: Map<number, ProcInfo>): boolean {
  let current = byPid.get(pid);
  const visited = new Set<number>();
  while (current && !visited.has(current.pid)) {
    if (current.ppid === ancestorPid) return true;
    visited.add(current.pid);
    current = byPid.get(current.ppid);
  }
  return false;
}

function samePath(a: string, b: string): boolean {
  const normalize = (value: string) => value.replace(/[\\/]+$/, '');
  const left = normalize(a);
  const right = normalize(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function lastMapValue<T>(map: Map<string, T>): T | undefined {
  let value: T | undefined;
  for (const item of map.values()) value = item;
  return value;
}

function timestampMs(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stringAt(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function numberAt(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function objectAt(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  const value = record[key];
  return isRecord(value) ? value : null;
}

function arrayAt(record: Record<string, unknown>, key: string): unknown[] | null {
  const value = record[key];
  return Array.isArray(value) ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
