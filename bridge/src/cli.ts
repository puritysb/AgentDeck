#!/usr/bin/env node
import { notifyUpdate, updateCli, updateTarget } from './cli-update.js';
import { fetchLocalOperator, publishNodeHealthSocket } from './local-peer.js';
import { registerDeviceSecurityCommands } from './device-security-cli.js';
import { registerTaskCommands } from './external-tasks-cli.js';
import { registerLive } from './live/cli.js';
import { registerDotCommands } from './dot-cli.js';
import { APME_RETENTION } from './apme/retention-policy.generated.js';
import { acceptsDaemonRuntime } from '@agentdeck/shared';

import { Command, InvalidArgumentError } from 'commander';
import { closeSync, writeFileSync, unlinkSync, existsSync, realpathSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { execFileSync, execSync, spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { openDaemonLogs } from './daemon-private-data.js';
import { waitForDaemonSpawn } from './daemon-launcher.js';
import { BRIDGE_WS_PORT, State } from './types.js';
import { SESSION_WEIGHT_MIN, SESSION_WEIGHT_MAX, stopDeliveryLoss, judgeCoverage, ESP32_BOARDS, esp32HostedWarning,
  type ApmeJudgeHealthRow } from '@agentdeck/shared';
import { ensureBleRuntime, getBleRuntimeStatus } from './python-ble-runtime.js';
import {
  TASK_NAME,
  installWindowsTask,
  taskExists,
  runWindowsTask,
  endWindowsTask,
  deleteWindowsTask,
  getDaemonNodeTarget,
  xmlEscape,
} from './windows-service.js';
import {
  deriveRemoteAttachOpts,
  daemonPortWindow,
  isDefaultDaemonPortWindow,
  DEFAULT_DAEMON_PORT_WINDOW,
} from './session-registry.js';
// From modules/types.js, not modules/index.js: the latter pulls the whole
// device stack (serial, Pixoo, BLE) into `agentdeck --help`.
import { allModulesOff } from './modules/types.js';
import {
  PLIST_LABEL,
  launchAgentPlistPath,
  detectSupervisor,
  describeSupervisor,
  supervisorStopPlan,
  supervisorStartPlan,
  supervisorPosture,
  runSupervisorPlan,
  waitForSupervisorUnload,
  supervisorLivenessProbe,
  oneOffFlagsBlockingSupervisor,
  routeDaemonLifecycle,
  supervisorJobRunning,
  schtasksStatus,
  SUPERVISOR_ENV,
  classifySupervision,
  type SupervisorFacts,
} from './daemon-supervisor.js';
import {
  SERVICE_NAME,
  hasSystemctl,
  unitExists,
  installUnit,
  startUnit,
  disableUnit,
  getUnitPath,
  getDataDir,
  escapeUnitEnvAssignment,
} from './linux-service.js';

const require = createRequire(import.meta.url);
const packageJson = require('../package.json') as { version: string };

/**
 * Pre-PTY warning for a host hint given without the opt-in switch. Must run in
 * the CLI action handler BEFORE the bridge starts: once the PTY takes the
 * terminal, `log()` output is swallowed and the user would never see it.
 */
function warnIfDaemonHostIgnored(opts: { remoteDaemon?: boolean; daemonHost?: string }): void {
  if (deriveRemoteAttachOpts(opts).ignoredHostHint) {
    console.error('[agentdeck] --daemon-host / AGENTDECK_DAEMON_HOST is set but ignored: remote attach requires --remote-daemon (or AGENTDECK_REMOTE_DAEMON=1). Session stays local-only.');
  }
}

export type LegacySessionCommand = 'claude' | 'codex' | 'opencode' | 'monitor';

/**
 * User-visible compatibility notice for the legacy per-session bridge. Keep
 * this pure so CLI tests can pin the public migration contract without starting
 * a PTY or importing its native dependencies.
 */
export function managedPtyCompatibilityNotice(command: LegacySessionCommand): string[] {
  const directLaunch = command === 'monitor'
    ? 'run `claude`, `codex`, or `opencode` normally'
    : `run \`${command}\` directly`;
  return [
    `[agentdeck] COMPATIBILITY MODE: \`agentdeck ${command}\` uses the managed per-session bridge; daemon-first launch is the recommended default.`,
    `[agentdeck] For ordinary local sessions, run \`agentdeck daemon install\`, then ${directLaunch}.`,
    '[agentdeck] Daemon-first equivalents: `agentdeck run` (AGENTDECK_<AGENT>_ARGS and -c), `agentdeck order` (ordering), `agentdeck relay` (another machine, experimental). Immediate terminal controls stay on this path. No removal is planned: https://github.com/puritysb/AgentDeck/issues/273',
  ];
}

function warnManagedPtyCompatibility(command: LegacySessionCommand): void {
  for (const line of managedPtyCompatibilityNotice(command)) console.error(line);
}

function log(msg: string): void {
  process.stderr.write(msg + '\n');
}

/** `daemon install` is the canonical observation setup entry point. Keep
 * Claude alongside the Codex/OpenCode installers below so normal `claude`
 * sessions never depend on having launched `agentdeck claude` first. */
/** `--statusline` → install the relay even with no status line; `--no-statusline`
 *  → remove it (restoring the user's own); neither → the env/auto default. */
function statuslinePolicyFromFlag(flag: unknown): 'on' | 'off' | undefined {
  return flag === true ? 'on' : flag === false ? 'off' : undefined;
}

/** `--codex-approvals` → add the Codex device-approval hold; `--no-codex-approvals`
 *  → remove it; neither → keep what config.toml carries (`AGENTDECK_CODEX_APPROVALS`). */
const codexApprovalsPolicyFromFlag = statuslinePolicyFromFlag;

async function refreshCodexHooks(opts: { codexApprovals?: 'on' | 'off' } = {}): Promise<void> {
  try {
    const { installCodexHooksIfNeeded } = await import('@agentdeck/hooks');
    const result = installCodexHooksIfNeeded(opts.codexApprovals ? { codexApprovals: opts.codexApprovals } : {});
    if (result.installed) {
      log('Codex lifecycle hooks installed in ~/.codex/config.toml');
      if (result.warning) log(`Codex hooks degraded: ${result.warning}`);
      if (result.approvals && opts.codexApprovals === 'on') {
        log('Codex device approvals: on. Codex asks you to review the new hook the next time it starts; trust it there.');
        log('  While a device is connected, a Codex approval waits up to 25 s (AGENTDECK_APPROVAL_HOLD_MS) for its Allow/Deny before Codex shows its own prompt.');
      } else if (result.approvals) {
        log('Codex device approvals: on (kept). --no-codex-approvals removes them.');
      } else if (opts.codexApprovals === 'off') {
        log('Codex device approvals: off. Approvals appear only in the terminal; devices show them without buttons.');
      }
    } else if (result.reason) {
      log(`Codex hooks skipped: ${result.reason}`);
      if (opts.codexApprovals) log('Codex device approvals unchanged.');
    }
  } catch { /* hooks package not built yet — install still succeeds */ }
}

async function refreshClaudeHooks(opts: { statusline?: 'auto' | 'on' | 'off' } = {}): Promise<void> {
  try {
    const { installHooks } = await import('@agentdeck/hooks');
    installHooks(undefined, opts);
    log('Claude lifecycle hooks installed/refreshed in ~/.claude/settings.json');
  } catch (err) {
    log(`Claude hooks unavailable: ${String(err)}`);
  }
}

/** Kiro v3 global hooks preserve native `kiro-cli --v3` launch behavior. */
async function refreshKiroHooks(): Promise<void> {
  try {
    const { installKiroHooksIfNeeded } = await import('@agentdeck/hooks');
    const result = installKiroHooksIfNeeded();
    if (result.installed) {
      log(`Kiro v3 lifecycle hooks installed/refreshed in ${result.path}`);
    } else if (result.reason) {
      log(`Kiro hooks skipped: ${result.reason}`);
    }
  } catch (err) {
    log(`Kiro hooks unavailable: ${String(err)}`);
  }
}

/**
 * Parse a `--weight <n>` value into an integer sort override. Rejects
 * non-integers so a typo (`--weight foo`) fails loudly instead of silently
 * collapsing to 0, and rejects values outside the documented cross-platform
 * range (shared SESSION_WEIGHT_MIN/MAX) — the wire value must fit every
 * consumer's integer type (Kotlin `Int` in particular), and comparators on
 * fixed-width platforms must never see values that could overflow. Lower
 * sorts first (see shared sortSessions).
 */
function parseWeight(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < SESSION_WEIGHT_MIN || n > SESSION_WEIGHT_MAX) {
    throw new InvalidArgumentError(
      `weight must be an integer between ${SESSION_WEIGHT_MIN} and ${SESSION_WEIGHT_MAX} (e.g. --weight 1, --weight -5)`,
    );
  }
  return n;
}

function formatBytes(value: unknown): string {
  const bytes = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

/** Parse a `--since`-style lookback (`90m`, `6h`, `3d`, `2w`) into milliseconds.
 *  Returns null for anything unrecognized so the caller can reject it loudly —
 *  silently defaulting a typo'd window would report a rate over the wrong span. */
function parseLookbackWindow(value: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(m|h|d|w)$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2].toLowerCase() as 'm' | 'h' | 'd' | 'w'];
  return n * unit;
}

async function postLocalOperatorJSON<T>(
  port: number, path: string, body: unknown, timeoutMs: number,
): Promise<{ statusCode: number; body: T }> {
  const response = await fetchLocalOperator(port, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  try {
    return { statusCode: response.status, body: await response.json() as T };
  } catch (error) {
    throw new Error(`Invalid JSON response: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ===== LaunchAgent plist =====

// The label and its plist path are the supervisor module's — `daemon
// stop`/`start`/`restart` drive that same unit, and a second spelling of its
// name here is a second thing to keep in step.
const PLIST_PATH = launchAgentPlistPath();

function getAgentdeckBin(): string {
  // Windows has no `which`; `where` is its counterpart and may list several
  // shims (`agentdeck`, `agentdeck.cmd`, …), so take the first. stderr is
  // piped, not inherited: a miss falls back below and is not an error.
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['agentdeck'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const first = out.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (first) return first;
  } catch {
    // not on PATH — fall through
  }
  // fileURLToPath, not URL.pathname: the latter yields `/C:/…` on Windows.
  return join(dirname(fileURLToPath(import.meta.url)), 'cli.js');
}

/**
 * A worktree checkout (`__worktrees/<name>`, the workmux collaboration
 * surfaces) is temporary: merging one removes its directory while everything
 * installed from it — the Stream Deck plugin symlink, the global CLI link, an
 * autostart unit — keeps pointing at the removed files. Observed 2026-09-19:
 * the luna-reserve worktree was pruned after merge and every Stream Deck
 * status key went dark because the plugin symlink still pointed into it.
 *
 * Splits on both separators so a Windows path is classified on any platform.
 */
export function isWorktreeCheckoutPath(path: string): boolean {
  return path.split(/[\\/]/).includes('__worktrees');
}

/** realpath of `p`, or the literal path when resolution fails. */
function realPathOrLiteral(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Extra `daemon start` argv the autostart unit must carry.
 *
 * A posture that only applies when typed by hand is not a posture: an
 * enterprise install IS an autostart install, so the flags have to live in the
 * LaunchAgent / Scheduled Task / systemd unit. Baking them into argv (rather
 * than an environment variable) is the one mechanism all three writers already
 * have — Task Scheduler has no environment element at all.
 */
/**
 * Warn before handing out a LAN credential that cannot be used.
 *
 * `agentdeck qr` and `agentdeck pair` both hand a phone or a board a
 * `ws://<lan-ip>:<port>` endpoint. Against a loopback-only daemon that endpoint
 * refuses every connection, and nothing on either side says why — the user sees
 * a QR that "doesn't work". Ask the daemon what posture it is in (that is what
 * `posture` on `/health` is for) and say so, rather than printing a dead URL.
 * Silent on any probe failure: this is an explanation, never a gate.
 */
async function warnIfLoopbackPosture(port: number): Promise<void> {
  try {
    const { probeDaemonHealth } = await import('./session-registry.js');
    const health = await probeDaemonHealth(port);
    if (health?.posture?.loopbackOnly !== true) return;
    log('Note: this daemon is running loopback-only — it is bound to 127.0.0.1 and refuses LAN connections.');
    log('      A phone, tablet or WiFi board cannot reach the address below, whatever credential it holds.');
    log('      Restart without --loopback (and unset AGENTDECK_LOOPBACK_ONLY) to pair a LAN device.');
  } catch {
    /* daemon not answering — nothing to say about its posture */
  }
}

export function daemonPostureArgs(opts: { local?: boolean; loopback?: boolean; enterprise?: boolean }): string[] {
  const args: string[] = [];
  // --enterprise is the admin-facing spelling of the loopback posture: bind
  // 127.0.0.1 and put nothing on the wire. It deliberately does NOT imply
  // --local — some sites want hardware on a lab subnet with discovery off.
  if (opts.local) args.push('--local');
  if (opts.loopback || opts.enterprise) args.push('--loopback');
  return args;
}

export function buildPlist(extraArgs: string[] = [], opts: {
  node?: string; cliJs?: string; home?: string; pathEnv?: string;
} = {}): string {
  // Match the runtime and package running this install. A compiled checkout's
  // cli.js need not be executable, and a PATH shim can target a different copy.
  const target = getDaemonNodeTarget();
  const args = [opts.node ?? target.node, opts.cliJs ?? target.cliJs,
    'daemon', 'start', '--foreground', ...extraArgs];
  const logDir = join(opts.home ?? homedir(), '.agentdeck');
  const argv = args.map((arg) => `    <string>${xmlEscape(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${xmlEscape(join(logDir, 'daemon-stdout.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(join(logDir, 'daemon-stderr.log'))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(opts.pathEnv ?? process.env.PATH ?? '')}</string>
  </dict>
</dict>
</plist>`;
}

// ===== Helpers =====

/**
 * Stop this user's daemon — and, when a supervisor owns it, stop it in a way
 * that keeps it stopped.
 *
 * `/shutdown` alone cannot do that. The daemon ends it by SIGKILLing itself,
 * launchd's `KeepAlive{SuccessfulExit:false}`, systemd's `Restart=on-failure`
 * and the Scheduled Task's RestartOnFailure all read a signalled death as a
 * crash, and the unit brings the daemon back within seconds — so `agentdeck
 * daemon stop` on any machine that ran `daemon install` did not stay stopped.
 * The exit status has no room for "the user asked for this" (see
 * daemon-supervisor.ts), so the request goes to the supervisor instead.
 *
 * This is a stop, not an uninstall: the unit stays installed and starts again
 * at the next login, or at the next `agentdeck daemon start`.
 */
/** Match the installed unit's data scope before controlling it. A unit on the
 * machine is not proof that it owns an explicitly isolated daemon. Ports are
 * deliberately absent from this decision: the real service can fall back. */
export function selectLifecycleSupervisor(
  supervisor: SupervisorFacts | null,
  opts: {
    env?: NodeJS.ProcessEnv; home?: string; unitContent?: string | null;
    info?: { pid?: number; startedBy?: string } | null;
    health?: { pid?: number; isSwift?: boolean } | null;
  } = {},
): SupervisorFacts | null {
  if (!supervisor || opts.health?.isSwift) return null;
  if (opts.info?.startedBy && opts.info.startedBy !== supervisor.kind) return null;
  if (opts.info?.pid && opts.health?.pid && opts.info.pid !== opts.health.pid) return null;
  const defaultDir = join(opts.home ?? homedir(), '.agentdeck');
  const requested = (opts.env ?? process.env).AGENTDECK_DATA_DIR || defaultDir;
  const canonical = (path: string): string => {
    try { return realpathSync(path); } catch { return resolve(path); }
  };
  // The scheduled task does not inherit a shell's custom data-dir environment.
  if (supervisor.kind === 'schtasks') {
    return canonical(requested) === canonical(defaultDir) ? supervisor : null;
  }
  let content = opts.unitContent;
  if (content === undefined) {
    try { content = readFileSync(supervisor.unitPath ?? '', 'utf8'); } catch { return null; }
  }
  if (content === null) return null; // Unknown configuration is not this unit's scope.
  if (supervisor.kind === 'systemd') {
    const lines = content.split(/\r?\n/).map(line => line.trim())
      .filter(line => line && !/^[#;]/.test(line));
    // Only the active Service section supplies the daemon environment. Avoid
    // interpreting continuation, reset and override semantics as ownership.
    if (lines.some(line => line.endsWith('\\'))
        || lines.filter(line => line === '[Service]').length !== 1) return null;
    const serviceStart = lines.indexOf('[Service]') + 1;
    const serviceEnd = lines.findIndex((line, index) => index >= serviceStart && line.startsWith('['));
    const service = lines.slice(serviceStart, serviceEnd < 0 ? undefined : serviceEnd);
    const execStarts = service.filter(line => /^ExecStart\s*=/.test(line));
    const environments = service.filter(line => /^Environment\s*=/.test(line));
    const execStart = execStarts[0]?.split('=').slice(1).join('=') ?? '';
    if (execStarts.length !== 1 || !/\bdaemon[\s"]+start\b/.test(execStart)
        || !execStart.includes('--foreground') || environments.length > 1
        || service.some(line => /^(EnvironmentFile|PassEnvironment|UnsetEnvironment)\s*=/.test(line))) return null;
    if (service.some(line => line.includes('AGENTDECK_DATA_DIR'))) {
      // Accept only the writer's one exact assignment, never a commented,
      // overridden or partially understood environment expression.
      try {
        return environments[0] === 'Environment=' + escapeUnitEnvAssignment('AGENTDECK_DATA_DIR', requested) ? supervisor : null;
      } catch { return null; }
    }
    return canonical(requested) === canonical(defaultDir) ? supervisor : null;
  }
  // Read active XML only. A commented override has no ownership meaning;
  // preserve normal default-unit routing when harmless comments are present.
  content = content.replace(/<!--[\s\S]*?-->/g, '');
  if (content.includes('<!--') || content.includes('-->')) return null;
  const keyCount = (key: string): number => [...content.matchAll(new RegExp(`<key>${key}</key>`, 'g'))].length;
  if (keyCount('Label') !== 1 || keyCount('ProgramArguments') !== 1
      || keyCount('EnvironmentVariables') > 1 || keyCount('AGENTDECK_DATA_DIR') > 1) return null;
  const rootXml = content.replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '').trim();
  if (!/^<plist\b[^>]*>\s*<dict>[\s\S]*<\/dict>\s*<\/plist>$/.test(rootXml)) return null;
  for (const key of ['Label', 'ProgramArguments', 'EnvironmentVariables']) {
    const position = content.indexOf(`<key>${key}</key>`);
    if (position < 0) continue;
    const containers = [...content.slice(0, position).matchAll(/<(\/)?(?:dict|array)>/g)];
    const depth = containers.reduce((value, match) => value + (match[1] ? -1 : 1), 0);
    if (depth !== 1) return null; // Only root dictionary keys configure launchd.
  }
  const xmlText = (value: string): string => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const label = content.match(/<key>Label<\/key>\s*<string>([^<]*)<\/string>/)?.[1];
  const argumentsXml = content.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1];
  const words = argumentsXml ? [...argumentsXml.matchAll(/<string>([^<]*)<\/string>/g)].map(match => xmlText(match[1])) : [];
  const daemonIndex = words.indexOf('daemon');
  if (!content.includes('<plist') || !label || xmlText(label) !== supervisor.label
      || daemonIndex < 0 || words[daemonIndex + 1] !== 'start' || !words.includes('--foreground')) return null;
  let unitDir = defaultDir;
  if (content.includes('AGENTDECK_DATA_DIR')) {
    const environment = content.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/)?.[1];
    // Nested/non-string environment values are unsupported, so cannot prove
    // that this unit owns the requested scope.
    if (!environment || environment.replace(/<key>[^<]*<\/key>\s*<string>[^<]*<\/string>/g, '').trim()) return null;
    const match = environment.match(/<key>AGENTDECK_DATA_DIR<\/key>\s*<string>([^<]*)<\/string>/);
    if (!match || (content.match(/AGENTDECK_DATA_DIR/g)?.length ?? 0) !== 1) return null;
    unitDir = xmlText(match[1]);
    if (!unitDir) return null;
  }
  return canonical(requested) === canonical(unitDir) ? supervisor : null;
}

export async function stopDaemon(
  port: number,
  opts: { supervisor?: SupervisorFacts | null; handover?: boolean; updateTarget?: string } = {},
): Promise<void> {
  const {
    readDaemonInfo, findDaemonPort, probeDaemonHealth, requestDaemonStandDown,
  } = await import('./session-registry.js');
  const { isForeignDaemon } = await import('./daemon-takeover.js');

  const info = readDaemonInfo();
  const expected = opts.updateTarget;
  const targetPort = expected ? port : info?.httpPort ?? info?.port ?? findDaemonPort() ?? port;
  const incumbent = expected ? await probeDaemonHealth(port, 'status') : await probeDaemonHealth(targetPort);
  const changed = 'Original daemon changed or could not be verified. Check agentdeck daemon status.';
  if (expected && (expected !== updateTarget(info, incumbent) || expected !== updateTarget(readDaemonInfo(), incumbent))) {
    throw new Error(changed);
  }
  if (isForeignDaemon(incumbent)) {
    if (expected) throw new Error(changed);
    log(`Port ${targetPort} is held by another user's daemon — refusing to stop it.`);
    log(`You have no daemon of your own running.`);
    return;
  }
  // Disarm only the unit proven to share this target's data scope, before
  // /shutdown so its KeepAlive cannot race the requested stop/restart.
  const supervisor = selectLifecycleSupervisor(
    opts.supervisor !== undefined ? opts.supervisor : detectSupervisor(),
    { info, health: incumbent },
  );
  if (supervisor) {
    const result = runSupervisorPlan(supervisorStopPlan(supervisor));
    if (!await waitForSupervisorUnload(supervisor)) {
      throw new Error(`The ${describeSupervisor(supervisor)} has not finished unloading; refusing to race its replacement. Retry after it stops.`);
    }
    const stopped = result.ran.some((r) => r.ok);
    if (stopped) {
      log(`Stopped the ${describeSupervisor(supervisor)} (it will start again at the next login, `
        + `or on 'agentdeck daemon start').`);
    } else if (!result.ok) {
      const detail = result.ran.find((r) => !r.ok)?.detail;
      log(`Warning: could not stop the ${describeSupervisor(supervisor)}`
        + `${detail ? ` — ${detail.split('\n')[0]}` : ''}.`);
      log(`It may restart the daemon a few seconds after this stop.`);
    }
  }

  if (expected) {
    // A supervisor can stop the process itself. Never redirect the fallback
    // request to another daemon that registered during unload.
    if (supervisor) {
      const { waitForDaemonExit } = await import('./session-registry.js');
      if (await waitForDaemonExit(port, 500)) return;
      const remaining = await probeDaemonHealth(port, 'status');
      if (expected !== updateTarget(readDaemonInfo(), remaining)) throw new Error(changed);
    }
    const response = await fetchLocalOperator(port, '/shutdown', {
      method: 'POST', headers: { 'X-AgentDeck-Update-Target': expected },
      signal: AbortSignal.timeout(10000), redirect: 'error',
    });
    if (!response.ok) throw new Error(changed);
    return;
  }

  // `handover` says a daemon is coming BACK on this port, which changes what an
  // app-owned Swift incumbent should be told. `/stand-down` names the port it
  // must become a client of; `/shutdown` leaves it resolving that from a
  // registry that is empty at exactly this moment, which is what left the app
  // daemonless and clientless for 23 hours (#305). Plain `daemon stop` keeps
  // `/shutdown` on purpose: there, "become a client" is a lie — nothing is
  // coming, and the app would re-promote after its yield window, so the stop
  // would have stopped nothing.
  if (opts.handover && incumbent?.isSwift) {
    if (await requestDaemonStandDown(targetPort)) {
      log(`Asked the AgentDeck app to stand down from port ${targetPort} (it stays running as a client).`);
      return;
    }
    log(`Stand-down was not acknowledged — falling back to /shutdown.`);
  }
  try {
    await fetch(`http://127.0.0.1:${targetPort}/shutdown`, {
      method: 'POST',
      signal: AbortSignal.timeout(2000),
    });
    log('Shutdown signal sent');
  } catch {
    log('Daemon is not running');
  }
}

/**
 * Leave `daemon install` with the machine in the state it just promised.
 *
 * Registering the unit is not the same as the unit owning the daemon. The
 * job ends in `daemon start --foreground` (directly on macOS and Linux, through
 * the `daemon autostart` launcher on Windows), so when an unsupervised daemon
 * already holds the port the job exits 0 against the incumbent guard and the
 * install reports success over `state = not running` — the daemon on this
 * machine has no parent, and nothing brings it back until the next login.
 * That is the same hole `daemon stop` and `daemon restart` already had, from a
 * third side, and it gets the same answer: hand the daemon to the unit.
 *
 * Only one of the five states is acted on. `foreign` and `unknown` act on
 * nothing by rule; `supervised` and `no-daemon` are reported, because an
 * install that changed nothing and an install that could not start a daemon
 * are different outcomes and the user cannot tell them apart from silence.
 *
 * The settle window exists because the job was started milliseconds ago: right
 * after a load its state is `running` whether it is about to serve the port or
 * about to exit 0 against an incumbent, so a single reading taken now answers
 * the wrong question. `unsupervised` is the one verdict that cannot un-happen
 * on its own, so it short-circuits; everything else is read at the end.
 */
async function convergeInstalledSupervision(
  supervisor: SupervisorFacts | null,
  unitPosture: string[],
): Promise<void> {
  if (!supervisor) return;
  const {
    probeDaemonHealth, readDaemonInfo, findDaemonPort, waitForDaemonExit,
  } = await import('./session-registry.js');
  const { isForeignDaemon } = await import('./daemon-takeover.js');
  const { resolveDaemonPort } = await import('./daemon-port.js');
  const { distBuildId } = await import('./daemon-build-identity.js');
  const preferred = resolveDaemonPort({});

  const settleUntil = Date.now() + 8_000;
  let health: Awaited<ReturnType<typeof probeDaemonHealth>> = null;
  let port = preferred.port;
  let state = classifySupervision({ daemonAnswering: false, daemonIsForeign: false, jobRunning: undefined });
  for (;;) {
    const info = readDaemonInfo();
    port = info?.httpPort ?? info?.port ?? findDaemonPort() ?? preferred.port;
    health = await probeDaemonHealth(port);
    state = classifySupervision({
      daemonAnswering: health?.mode === 'daemon',
      daemonIsForeign: isForeignDaemon(health),
      jobRunning: supervisorJobRunning(supervisor),
    });
    if (state === 'unsupervised' || state === 'foreign' || Date.now() >= settleUntil) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const who = describeSupervisor(supervisor);
  if (state === 'foreign') {
    log(`Port ${port} is held by another user's daemon — leaving it alone. The ${who} is registered and `
      + `will start your own daemon on a free port.`);
    return;
  }
  if (state === 'unknown') {
    log(`Could not read the ${who}'s state, so this install did not check whether it owns the daemon. `
      + `'agentdeck daemon status' shows what is serving.`);
    return;
  }
  if (state === 'no-daemon') {
    log(`The ${who} is registered, but no daemon answered within 8s. Run 'agentdeck daemon start' — `
      + `and 'agentdeck daemon status' if it still does not come up.`);
    return;
  }
  if (state === 'supervised') {
    if (health?.mode === 'daemon') {
      log(`Daemon running under the ${who} (PID ${health.pid ?? 'unknown'}, port ${port}).`);
    } else {
      log(`The ${who}'s job is running — the daemon will bind shortly.`);
    }
    return;
  }

  // state === 'unsupervised'
  const stoppedPid = typeof health?.pid === 'number' ? health.pid : undefined;
  log(`A daemon is already running outside the ${who} (PID ${stoppedPid ?? 'unknown'}, port ${port}). `
    + `The unit's job exits immediately against it, so the machine would stay unsupervised — handing it over.`);
  const runningPosture = daemonPostureArgs({
    local: health?.posture?.noDeviceModules === true,
    loopback: health?.posture?.loopbackOnly === true,
  });
  if (runningPosture.join(' ') !== unitPosture.join(' ')) {
    log(`Note: the running daemon's posture (${runningPosture.join(' ') || 'default'}) is replaced by the `
      + `one you just installed (${unitPosture.join(' ') || 'default'}).`);
  }
  await stopDaemon(port, { supervisor, handover: true });
  if (!(await waitForDaemonExit(port, 8000))) {
    log(`Warning: the daemon on port ${port} was still answering when the stop budget ran out.`);
  }
  const started = runSupervisorPlan(supervisorStartPlan(supervisor));
  if (!started.ok) {
    const detail = started.ran.find((r) => !r.ok)?.detail;
    log(`Could not start the ${who}${detail ? ` — ${detail.split('\n')[0]}` : ''}.`);
    log(`Run 'agentdeck daemon start' to bring a daemon back.`);
    return;
  }
  const verdict = await waitForRestartedDaemon({
    stoppedPid,
    preferredPort: preferred.port,
    probeHealth: probeDaemonHealth,
    readDaemonInfo, findDaemonPort,
    expectedBuild: distBuildId(),
    isChildAlive: supervisorLivenessProbe(supervisor),
    onStillWaiting: () => log(`Still starting — waiting for the supervised daemon to bind.`),
  });
  if (verdict.ok) {
    log(`Daemon now running under the ${who} (PID ${verdict.daemon.pid}, port ${verdict.daemon.port}).`);
    return;
  }
  reportDaemonWaitFailure(verdict, 'start');
}

async function isDaemonPort(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) return false;
    const data = await res.json() as Record<string, unknown>;
    return data.mode === 'daemon' || data.agentType === 'daemon';
  } catch {
    return false;
  }
}

function projectRootPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

async function runBlePython(
  python: string,
  args: string[],
  captureStdout = false,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      python,
      args,
      captureStdout ? { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true } : { stdio: 'inherit', windowsHide: true },
    );
    let stdout = '';
    child.stdout?.on('data', (data: Buffer | string) => {
      stdout += data.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout }));
  });
}

function prepareBleRuntime() {
  try {
    return ensureBleRuntime({ log });
  } catch (err) {
    log(`BLE support unavailable: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return null;
  }
}

// The esp32-ota `target` is dual-purpose: it picks the local PlatformIO `env`
// (for `--build` and firmware-path lookup) AND is matched by the daemon against
// the firmware's self-reported `device_info.board` string (findWifiOtaTarget in
// daemon-server.ts). These are two different namespaces — the pio env `ttgo`
// vs. the board string `ttgo_t_display` — so a short alias used to build fine
// locally but fail the upload with "No online WiFi ESP32 target matches …".
// The CLI resolves the alias to `board` BEFORE the upload POST so every alias
// works end-to-end.
//
// The board list itself lives in `shared/src/esp32-boards.ts` — it was written
// out by hand here, in the release-workflow matrix, in the spec sheet and in
// docs/esp32.md, with a gate on only one of those edges. `esp32_c6_147` is
// absent from the OTA map because it STATES `ota: false` (single-app 4MB, no
// OTA slot), rather than by being a line nobody wrote.
const ESP32_OTA_BOARDS = ESP32_BOARDS.filter((b) => b.ota).map((b) => ({
  board: b.id,
  env: b.env,
  aliases: b.aliases,
}));

// alias/board/env-key → { env, board }. Built from the SSOT above.
export const ESP32_OTA_BY_TARGET: Record<string, { env: string; board: string }> = {};
for (const b of ESP32_OTA_BOARDS) {
  for (const key of [b.board, ...b.aliases]) {
    ESP32_OTA_BY_TARGET[key] = { env: b.env, board: b.board };
  }
}

/**
 * Resolve an esp32-ota `target` (alias, canonical board string, or an IP) to the
 * canonical `device_info.board` string the daemon matches against. Unknown
 * targets (e.g. a raw IP or one-off board) pass through unchanged so IP-based
 * and future targeting still works. Exported for testing.
 */
export function resolveEsp32OtaDaemonTarget(target: string): string {
  return ESP32_OTA_BY_TARGET[target]?.board ?? target;
}

export interface CliOtaIdentity {
  productId: string;
  board: string;
  updateChannel: string;
}

export function inlineOtaPayload(
  target: string,
  firmwareB64: string,
  opts: { stage?: boolean; identity?: CliOtaIdentity } = {},
): Record<string, unknown> {
  return {
    target,
    firmwareB64,
    ...(opts.stage ? { stage: true } : {}),
    ...(opts.identity ?? {}),
  };
}

/** Resolve one exact OTA namespace from an integration manifest. Ambiguity is
 * an error: a release command must never guess which product or channel owns
 * an image. */
export function resolveOtaIdentityFromManifest(
  manifestPath: string,
  board: string,
  productId?: string,
  updateChannel?: string,
): CliOtaIdentity {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    products?: Array<{ productId?: unknown; otaIdentities?: Array<{ board?: unknown; updateChannel?: unknown }> }>;
  };
  const matches: CliOtaIdentity[] = [];
  for (const product of manifest.products ?? []) {
    if (typeof product.productId !== 'string' || (productId && product.productId !== productId)) continue;
    for (const ota of product.otaIdentities ?? []) {
      if (ota.board !== board || typeof ota.updateChannel !== 'string') continue;
      if (updateChannel && ota.updateChannel !== updateChannel) continue;
      matches.push({ productId: product.productId, board, updateChannel: ota.updateChannel });
    }
  }
  if (matches.length !== 1) {
    throw new Error(matches.length === 0
      ? `Manifest has no OTA identity for board=${board}${productId ? ` productId=${productId}` : ''}${updateChannel ? ` updateChannel=${updateChannel}` : ''}`
      : `Manifest OTA identity is ambiguous for board=${board}; add --product-id and/or --update-channel`);
  }
  return matches[0]!;
}

function resolveEsp32FirmwarePath(target: string, envOpt?: string, firmwareOpt?: string): string {
  if (firmwareOpt) return realpathSync(firmwareOpt);
  const env = envOpt || ESP32_OTA_BY_TARGET[target]?.env || target;
  const path = join(projectRootPath(), 'esp32', '.pio', 'build', env, 'firmware.bin');
  if (!existsSync(path)) {
    throw new Error(`Firmware not found: ${path}. Build it first with: /opt/homebrew/bin/pio run -e ${env}`);
  }
  return path;
}

function platformioBin(): string {
  if (process.env.PLATFORMIO) return process.env.PLATFORMIO;
  if (existsSync('/opt/homebrew/bin/pio')) return '/opt/homebrew/bin/pio';
  return 'pio';
}

// ===== Env-var default CLI args =====
//
// Two layers of environment-variable defaults, so a shell profile can set
// repeated flags once:
//   AGENTDECK_COMMANDER_ARGS   → args for the `agentdeck` (commander) layer,
//                                spliced into argv after the session subcommand.
//   AGENTDECK_<AGENT>_ARGS     → args appended to the spawned agent command,
//                                weaving into an explicit `-c` when present.
// See docs and cli.test.ts for behavior.

/** Session subcommands the global env-args var applies to. */
const SESSION_COMMANDS = ['claude', 'codex', 'opencode', 'monitor'] as const;

/** Env var holding extra args for the spawned agent command, per agent type. */
const AGENT_ARGS_ENV: Record<'claude-code' | 'codex-cli' | 'opencode', string> = {
  'claude-code': 'AGENTDECK_CLAUDE_ARGS',
  'codex-cli': 'AGENTDECK_CODEX_ARGS',
  opencode: 'AGENTDECK_OPENCODE_ARGS',
};

/**
 * Split an env-provided arg string into tokens, honoring single/double quotes
 * so values like `--flag "a b"` survive. No shell expansion (no $VAR,
 * globbing, or escapes beyond quote grouping) — this only groups whitespace.
 * Cross-platform: pure JS, never invokes a shell.
 */
export function tokenizeArgString(s: string | undefined): string[] {
  if (!s) return [];
  const tokens: string[] = [];
  // Match: double-quoted run | single-quoted run | bare non-space run.
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let cur = '';
  let curActive = false;
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    // A gap of whitespace between matches ends the current token.
    if (curActive && m.index > lastIndex) {
      tokens.push(cur);
      cur = '';
      curActive = false;
    }
    cur += m[1] ?? m[2] ?? m[3] ?? '';
    curActive = true;
    lastIndex = re.lastIndex;
  }
  if (curActive) tokens.push(cur);
  return tokens;
}

/** Per-invocation escape hatch: disables BOTH env-default layers when typed. */
const NO_ENV_ARGS_FLAG = '--no-env-args';

/**
 * If argv's subcommand is a session command and AGENTDECK_COMMANDER_ARGS is set,
 * splice its tokens in immediately after the subcommand name. Env tokens land
 * before any user-typed tokens, giving last-write override for SCALAR options
 * (retype `--weight`/`--daemon-host` to win); boolean flags have no inverse
 * spelling, so the per-invocation override is the typed `--no-env-args` hatch,
 * which skips the splice entirely (and, parsed by commander, turns the
 * per-agent append off in the session actions too).
 * Returns a new argv; no-op (returns input) when unset or not a session command.
 */
export function applyGlobalEnvArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  // The hatch itself is stripped from the env tokens: an env-smuggled
  // --no-env-args would otherwise splice normally and then parse to
  // envArgs=false, silently disabling only the per-agent layer — an
  // undocumented half-state. The env var cannot turn the hatch on or off;
  // only a typed flag can.
  const extra = tokenizeArgString(env.AGENTDECK_COMMANDER_ARGS)
    .filter((tok) => tok !== NO_ENV_ARGS_FLAG);
  if (extra.length === 0) return argv;
  // The CLI has a fixed top-level command position: argv[0]=node,
  // argv[1]=script, argv[2]=subcommand. Keying the decision to argv[2] (not a
  // token scan) keeps non-session commands a true no-op even when a
  // positional VALUE equals a session command name (`agentdeck speak b claude`).
  const sub = argv[2];
  const launch = sub === 'run';
  if (!launch && (sub === undefined || !(SESSION_COMMANDS as readonly string[]).includes(sub))) return argv;
  // Typed escape hatch — checked on the RAW argv before splicing, because
  // post-parse is too late (env tokens would already have parsed into opts).
  // Exact-token match: a flag VALUE lexically equal to --no-env-args would
  // false-positive, but producing that requires a deliberately pathological
  // invocation (`-c --no-env-args`), and the argv[2] gate above bounds the
  // scan to session commands.
  if (argv.slice(3).includes(NO_ENV_ARGS_FLAG)) return argv;
  const next = argv.slice();
  next.splice(3, 0, ...extra);
  return next;
}

/**
 * Append the per-agent env var to the resolved `-c` command string. Raw append
 * (single space + trim) — the PTY shell re-parses the whole string at spawn, so
 * this rides the same platform shell path (cmd.exe / POSIX) that already handles
 * a user's `-c`. No-op (returns `command`) when the var is unset/empty.
 */
export function weaveAgentCommand(
  agentType: keyof typeof AGENT_ARGS_ENV,
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const extra = (env[AGENT_ARGS_ENV[agentType]] ?? '').trim();
  if (!extra) return command;
  return `${command} ${extra}`.trim();
}

/**
 * The session actions' one-call selection for the spawned agent command:
 * weave the per-agent env args unless the user typed `--no-env-args`
 * (commander parses it as `opts.envArgs === false`; the hatch covers BOTH
 * env layers, and the commander-layer half is handled pre-parse in
 * `applyGlobalEnvArgs`).
 */
export function resolveAgentCommand(
  agentType: keyof typeof AGENT_ARGS_ENV,
  command: string,
  envArgsEnabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return envArgsEnabled ? weaveAgentCommand(agentType, command, env) : command;
}

// ===== Program =====

const program = new Command();
registerDeviceSecurityCommands(program);

program
  .name('agentdeck')
  .description('AgentDeck — Physical Controller for AI Coding Agents')
  .version(packageJson.version);

registerDotCommands(program);
registerLive(program);
registerTaskCommands(program.command('tasks').description('Opt into external task observations'),
  join(dirname(fileURLToPath(import.meta.url)), 'agentdeck-tasks.mjs'));

// ===== Weather context =====

const weatherCommand = program
  .command('weather')
  .description('Configure weather for Dashboard and offline Surface readers');

weatherCommand
  .command('set')
  .description('Set a coarse forecast location (no account, API key, or IP lookup)')
  .requiredOption('--lat <latitude>', 'Latitude, -90 to 90')
  .requiredOption('--lon <longitude>', 'Longitude, -180 to 180')
  .option('--place <label>', 'Short display label, for example Seoul')
  .option('--timezone <iana>', 'IANA time zone; defaults to this host, for example Asia/Seoul')
  .action(async (opts: { lat: string; lon: string; place?: string; timezone?: string }) => {
    const { loadDaemonSettings, updateDaemonSetting, ownSettingsPath } = await import('./daemon-settings.js');
    const { buildWeatherSetting, WeatherConfigError } = await import('./weather-config.js');
    const settings = loadDaemonSettings();
    const existing =
      settings.weather && typeof settings.weather === 'object' ? (settings.weather as Record<string, unknown>) : {};
    try {
      const weather = buildWeatherSetting(
        {
          latitude: opts.lat,
          longitude: opts.lon,
          place: opts.place,
          timeZone: opts.timezone,
        },
        existing,
      );
      updateDaemonSetting('weather', weather);
      log(`Weather location saved in ${ownSettingsPath()}.`);
      log(
        `Coarse location: ${weather.lat.toFixed(2)}, ${weather.lon.toFixed(2)}${weather.place ? ` (${weather.place})` : ''}`,
      );
      log(
        `Time zone: ${weather.timeZone}; portable provider: MET Norway unless an explicit custom provider is retained.`,
      );
      log('The running daemon reads this setting on the next feed pull; no restart is required.');
    } catch (error) {
      if (error instanceof WeatherConfigError) {
        log(`Weather location was not changed: ${error.message}.`);
        process.exitCode = 1;
        return;
      }
      throw error;
    }
  });

weatherCommand
  .command('show')
  .description('Show the configured forecast location and portable provider')
  .action(async () => {
    const { loadDaemonSettings, ownSettingsPath } = await import('./daemon-settings.js');
    const { describeWeatherSetting } = await import('./weather-config.js');
    for (const line of describeWeatherSetting(loadDaemonSettings().weather)) log(line);
    log(`Settings: ${ownSettingsPath()}`);
  });

weatherCommand
  .command('clear')
  .description('Remove the saved forecast location and persisted forecast cache')
  .action(async () => {
    const { updateDaemonSetting, ownSettingsPath } = await import('./daemon-settings.js');
    updateDaemonSetting('weather', undefined);
    const cachePath = join(getDataDir(), 'weather-cache-v1.json');
    try {
      if (existsSync(cachePath)) unlinkSync(cachePath);
    } catch (error) {
      log(`Weather location was cleared, but the old cache could not be removed: ${String(error)}`);
      process.exitCode = 1;
      return;
    }
    log(`Weather location cleared from ${ownSettingsPath()}.`);
    log(`Persisted forecast cache removed from ${cachePath}.`);
    log('The running daemon stops adding weather on the next feed pull; no restart is required.');
  });

// ===== Observed launch (no managed PTY) =====

program
  .command('run <agent>')
  .description('Launch claude, codex or opencode in this terminal without a managed PTY; uses installed daemon hooks')
  .option('-c, --command <cmd>', 'Shell command; defaults to the selected agent')
  .option('--no-env-args', 'Ignore both AGENTDECK_COMMANDER_ARGS and agent-specific defaults')
  .action(async (agent: string, opts: { command?: string; envArgs?: boolean }) => {
    const agentTypes = { claude: 'claude-code', codex: 'codex-cli', opencode: 'opencode' } as const;
    if (!Object.hasOwn(agentTypes, agent)) {
      program.error('run supports claude, codex or opencode');
    }
    const agentType = agentTypes[agent as keyof typeof agentTypes];
    try {
      const { launchObservedCommand } = await import('./observed-launch.js');
      process.exitCode = launchObservedCommand(
        resolveAgentCommand(agentType, opts.command ?? agent, opts.envArgs !== false),
      );
    } catch (error) {
      program.error(`Could not launch agent: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

// ===== Agent session commands =====

program
  .command('claude')
  .description('[legacy compatibility] Start Claude Code in the managed PTY session bridge')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-c, --command <cmd>', 'Command to spawn', 'claude')
  .option('-d, --debug', 'Enable debug logging')
  .option('--no-update-check', 'Skip version check and auto-update')
  .option('--local', 'Disable all device modules (WS only)')
  // --no-mdns removed: session bridges never advertise mDNS (daemon only)
  .option('--no-adb', 'Accepted for compatibility; ADB reverse is daemon-owned')
  .option('--no-postit', 'Disable terminal tab title updates')
  .option('--wake-word', 'Enable wake word voice assistant ("오픈클로")')
  .option('--remote-daemon', 'Opt in to attaching this session to the hub named by --daemon-host')
  .option('--daemon-host <host>', 'Explicit remote daemon endpoint (host or host:port); requires --remote-daemon')
  .option('--daemon-token <token>', 'Pairing token of the remote hub (~/.agentdeck/auth-token there); or set AGENTDECK_DAEMON_TOKEN')
  .option('--no-env-args', 'Ignore AGENTDECK_COMMANDER_ARGS and AGENTDECK_<AGENT>_ARGS for this invocation')
  .option('--weight <n>', 'Deck/tab sort order override (integer, lower first; default 0)', parseWeight)
  .action(async (opts) => {
    warnManagedPtyCompatibility('claude');
    warnIfDaemonHostIgnored(opts);
    const { startSession } = await import('./index.js');
    await startSession({
      agentType: 'claude-code',
      port: parseInt(opts.port, 10),
      command: resolveAgentCommand('claude-code', opts.command, opts.envArgs !== false),
      debug: opts.debug,
      noUpdateCheck: opts.updateCheck === false,
      postit: opts.postit !== false,
      wakeWord: !!opts.wakeWord,
      remoteDaemon: !!opts.remoteDaemon,
      daemonHost: opts.daemonHost,
      daemonToken: opts.daemonToken,
      weight: opts.weight,
      modules: allModulesOff(),
    });
  });

program
  .command('codex')
  .description('[legacy compatibility] Start Codex in the managed PTY session bridge')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-c, --command <cmd>', 'Command to spawn', 'codex')
  .option('-d, --debug', 'Enable debug logging')
  .option('--local', 'Disable all device modules (WS only)')
  .option('--no-adb', 'Accepted for compatibility; ADB reverse is daemon-owned')
  .option('--no-postit', 'Disable terminal tab title updates')
  .option('--no-codex-hooks', 'Skip ~/.codex/config.toml hook install (terminal UI only; lifecycle monitoring is unavailable)')
  .option('--remote-daemon', 'Opt in to attaching this session to the hub named by --daemon-host')
  .option('--daemon-host <host>', 'Explicit remote daemon endpoint (host or host:port); requires --remote-daemon')
  .option('--daemon-token <token>', 'Pairing token of the remote hub (~/.agentdeck/auth-token there); or set AGENTDECK_DAEMON_TOKEN')
  .option('--no-env-args', 'Ignore AGENTDECK_COMMANDER_ARGS and AGENTDECK_<AGENT>_ARGS for this invocation')
  .option('--weight <n>', 'Deck/tab sort order override (integer, lower first; default 0)', parseWeight)
  .action(async (opts) => {
    warnManagedPtyCompatibility('codex');
    warnIfDaemonHostIgnored(opts);
    // Install Codex lifecycle hooks before starting the session so the
    // first prompt's UserPromptSubmit / Stop events reach the daemon.
    // Idempotent: re-running with the same daemon port is a no-op.
    if (opts.codexHooks !== false) {
      try {
        const { installCodexHooksIfNeeded } = await import('@agentdeck/hooks');
        const result = installCodexHooksIfNeeded();
        if (result.installed) {
          log('Codex lifecycle hooks ready in ~/.codex/config.toml');
          if (result.warning) log(`Codex hooks degraded: ${result.warning}`);
        } else if (result.reason) {
          log(`Codex hooks skipped: ${result.reason}`);
        }
      } catch (err) {
        log(`Codex hooks unavailable: ${String(err)}`);
        log('Codex lifecycle monitoring is unavailable; the managed terminal still works.');
      }
    } else {
      log('Codex hooks skipped: --no-codex-hooks (terminal UI only; no lifecycle timeline)');
    }
    const { startSession } = await import('./index.js');
    await startSession({
      agentType: 'codex-cli',
      port: parseInt(opts.port, 10),
      command: resolveAgentCommand('codex-cli', opts.command, opts.envArgs !== false),
      debug: opts.debug,
      postit: opts.postit !== false,
      remoteDaemon: !!opts.remoteDaemon,
      daemonHost: opts.daemonHost,
      daemonToken: opts.daemonToken,
      weight: opts.weight,
      codexHooksExpected: opts.codexHooks !== false,
      modules: allModulesOff(),
    });
  });

program
  .command('opencode')
  .description('[legacy compatibility] Start OpenCode in the managed PTY/SSE session bridge')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-c, --command <cmd>', 'Command to spawn', 'opencode')
  .option('-d, --debug', 'Enable debug logging')
  .option('--local', 'Disable all device modules (WS only)')
  .option('--no-adb', 'Accepted for compatibility; ADB reverse is daemon-owned')
  .option('--no-postit', 'Disable terminal tab title updates')
  .option('--no-opencode-hooks', 'Skip OpenCode observer plugin install')
  .option('--remote-daemon', 'Opt in to attaching this session to the hub named by --daemon-host')
  .option('--daemon-host <host>', 'Explicit remote daemon endpoint (host or host:port); requires --remote-daemon')
  .option('--daemon-token <token>', 'Pairing token of the remote hub (~/.agentdeck/auth-token there); or set AGENTDECK_DAEMON_TOKEN')
  .option('--no-env-args', 'Ignore AGENTDECK_COMMANDER_ARGS and AGENTDECK_<AGENT>_ARGS for this invocation')
  .option('--weight <n>', 'Deck/tab sort order override (integer, lower first; default 0)', parseWeight)
  .action(async (opts) => {
    warnManagedPtyCompatibility('opencode');
    warnIfDaemonHostIgnored(opts);
    // Install the OpenCode observer plugin so standalone `opencode` runs
    // (outside this managed session) also reach the daemon timeline. The
    // plugin self-disables inside managed PTYs via AGENTDECK_PORT, so this
    // session is unaffected. Idempotent content-compare write.
    if (opts.opencodeHooks !== false) {
      try {
        const { installOpenCodeHooksIfNeeded, opencodePluginPath } = await import('@agentdeck/hooks');
        const result = installOpenCodeHooksIfNeeded();
        if (result.installed) {
          log(`OpenCode observer plugin ready at ${opencodePluginPath()}`);
        } else if (result.reason) {
          log(`OpenCode observer plugin skipped: ${result.reason}`);
        }
      } catch (err) {
        log(`OpenCode observer plugin unavailable: ${String(err)}`);
        // Managed SSE bridge works without the plugin.
      }
    } else {
      log('OpenCode observer plugin skipped: --no-opencode-hooks');
    }
    const { startSession } = await import('./index.js');
    await startSession({
      agentType: 'opencode',
      port: parseInt(opts.port, 10),
      command: resolveAgentCommand('opencode', opts.command, opts.envArgs !== false),
      debug: opts.debug,
      postit: opts.postit !== false,
      remoteDaemon: !!opts.remoteDaemon,
      daemonHost: opts.daemonHost,
      daemonToken: opts.daemonToken,
      weight: opts.weight,
      modules: allModulesOff(),
    });
  });

program
  .command('monitor')
  .description('[legacy compatibility] Start the managed hook-only per-session bridge')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-d, --debug', 'Enable debug logging')
  .option('--local', 'Disable all device modules')
  .option('--remote-daemon', 'Opt in to attaching this session to the hub named by --daemon-host')
  .option('--daemon-host <host>', 'Explicit remote daemon endpoint (host or host:port); requires --remote-daemon')
  .option('--daemon-token <token>', 'Pairing token of the remote hub (~/.agentdeck/auth-token there); or set AGENTDECK_DAEMON_TOKEN')
  // Commander-layer half only: monitor spawns no agent command to weave into.
  .option('--no-env-args', 'Ignore AGENTDECK_COMMANDER_ARGS for this invocation')
  .option('--weight <n>', 'Deck/tab sort order override (integer, lower first; default 0)', parseWeight)
  .action(async (opts) => {
    warnManagedPtyCompatibility('monitor');
    warnIfDaemonHostIgnored(opts);
    const { startSession } = await import('./index.js');
    const port = parseInt(opts.port, 10);
    log(`\nMonitor mode: hook server on port ${port}`);
    log(`Run in another terminal: AGENTDECK_PORT=${port} claude\n`);
    await startSession({
      agentType: 'monitor',
      port,
      debug: opts.debug,
      remoteDaemon: !!opts.remoteDaemon,
      daemonHost: opts.daemonHost,
      daemonToken: opts.daemonToken,
      weight: opts.weight,
      modules: allModulesOff(),
    });
  });

// The worktree-compare feature ("cockpit") was extracted into its own
// standalone tool, Worktree Cockpit (`wtcp`):
// https://github.com/puritysb/worktree-cockpit . It no longer ships with
// AgentDeck. AgentDeck still exposes
// the on-device Apple Intelligence helper via the daemon `/generate` endpoint,
// which wtcp can optionally use for branch naming.

// ===== Daemon commands =====

const daemon = program.command('daemon').description('Manage monitoring daemon');

for (const parent of [program, daemon]) {
  parent.command('update')
    .description('Update the npm CLI and restart its running Node daemon')
    .option('--check', 'Compare installed and latest versions without installing')
    .option('--no-restart', 'Install without restarting the daemon')
    .action(async (opts) => {
      try {
        await updateCli(packageJson.version, opts);
      } catch (error) {
        console.error('AgentDeck update failed:', (error as Error).message);
        process.exitCode = 1;
      }
    });
}


/**
 * Whether this command may rebuild stale workspace packages before it runs.
 *
 * `auto` is the default and means "yes, if a human is watching": the rebuild
 * prints a compiler's worth of output and can fail, and the one caller with no
 * human attached is the autostart unit (LaunchAgent / Scheduled Task / systemd),
 * which runs `daemon start --foreground` at login with its stdio pointed at a
 * log file. Building there would block the daemon behind a 30-second `tsc` and,
 * on a broken tree, turn a failed build into a KeepAlive respawn loop. So a
 * non-interactive start says what it found and starts the build it has.
 */
type BuildMode = 'auto' | 'force' | 'never';

/** Read `--build` / `--no-build` as three states, not two. */
function buildModeFrom(cmd: { getOptionValueSource?: (key: string) => string | undefined },
                       opts: { build?: boolean }): BuildMode {
  const source = cmd.getOptionValueSource?.('build');
  if (source !== 'cli') return 'auto';
  return opts.build === false ? 'never' : 'force';
}

/**
 * Make this process the newest build on disk before it starts (or restarts) a
 * daemon.
 *
 * On a dev checkout `agentdeck` is a shim onto `bridge/dist/cli.js`, so
 * "latest version" means "whatever tsc last wrote" — and an edit that has not
 * been built is invisible: the daemon comes up, reports success, and serves the
 * previous build with nothing anywhere naming the gap.
 *
 * When a rebuild happens this function does NOT return: it re-executes the
 * command from the top with `--no-build`. Continuing in place would leave a
 * process that had already loaded the OLD `cli.js` dynamically importing the
 * NEW `daemon-server.js` a moment later — a mixture of two builds that nobody
 * chose and no version string describes.
 *
 * An installed (non-checkout) copy has no sources to compare and returns
 * immediately.
 */
async function ensureLatestBuild(mode: BuildMode): Promise<void> {
  const {
    findSourceCheckout, findStaleSources, buildPackages, computeDistBuildIdentity,
  } = await import('./daemon-build-identity.js');
  const root = findSourceCheckout();
  if (!root) return;
  const stale = findStaleSources(root);
  if (stale.length === 0) return;

  const names = stale.map((s) => s.pkg).join(', ');
  const newest = stale.reduce((a, b) => (a.sourceMtimeMs > b.sourceMtimeMs ? a : b));
  const rel = newest.newestSource.startsWith(root) ? newest.newestSource.slice(root.length + 1) : newest.newestSource;
  log(`Source is newer than the build in ${names} (newest: ${rel}).`);

  if (mode === 'never') {
    log(`Not rebuilding (--no-build) — running the build already on disk.`);
    return;
  }
  if (mode === 'auto' && !process.stdout.isTTY) {
    // Non-interactive: almost always the autostart unit, whose stdio is a log
    // file. Say what was found; do not spend a compiler run on it. Building
    // here would block the daemon behind `tsc` at login and, on a tree that
    // does not compile, turn a failed build into a KeepAlive respawn loop.
    log(`Not rebuilding (no terminal attached — this is the autostart path). `
      + `Run 'pnpm build' and 'agentdeck daemon restart' to pick it up.`);
    return;
  }

  log(`Rebuilding ${names} first (pass --no-build to skip)…`);
  const before = computeDistBuildIdentity().id;
  const result = buildPackages(root, stale.map((s) => s.pkg));
  if (!result.ok) {
    log(result.reason
      ? `Could not run the build: ${result.reason}.`
      : `Build FAILED — the compiler's errors are above.`);
    // Refusing is the point. Starting here would run the previous build, which
    // is exactly the silent substitution this check exists to prevent — and it
    // would do it right after telling the user a build was needed.
    log(`Not starting. Fix the build, or pass --no-build to start the previous build deliberately.`);
    process.exit(1);
  }

  // Did the build actually produce different code? Very often it did not: an
  // mtime moves for a rebase, a worktree switch or a plain `touch`, and a
  // composite project then compiles nothing at all. Re-executing on that would
  // charge a second process — and a second round of this same message — for a
  // build that changed no byte, so the delta decides, not the fact that tsc ran.
  const after = computeDistBuildIdentity().id;
  if (after === before) {
    log(`Build was already current (${after ?? 'unknown'}) — the timestamps had moved, the code had not.`);
    return;
  }

  // From here the process itself is stale: it loaded the OLD `cli.js` and would
  // dynamically import the NEW `daemon-server.js` a moment later. Start over.
  const scriptPath = fileURLToPath(import.meta.url);
  log(`Rebuilt (${before ?? 'unknown'} → ${after ?? 'unknown'}). Re-running with the new build…`);
  // windows-hide-exempt: only a build-eligible run reaches this (a human at a
  // terminal — the autostart launcher passes `--no-build`), so there is already
  // a console to inherit, and stdio must stay attached to it.
  const rerun = spawnSync(process.execPath, [scriptPath, ...process.argv.slice(2), '--no-build'], {
    stdio: 'inherit',
  });
  process.exit(rerun.status ?? 1);
}

/**
 * The Windows Scheduled Task's action: start the daemon with no console, ever.
 *
 * Task Scheduler attaches a console to an interactive-token action and offers
 * no way to suppress it, so a task whose action IS the daemon left a terminal
 * window and a taskbar button on the desktop for the daemon's whole life. This
 * command exists to be that action instead: it spawns the daemon DETACHED with
 * `windowsHide` (DETACHED_PROCESS | CREATE_NO_WINDOW — no console at all, not a
 * hidden one) and exits within a few hundred ms, before the terminal handoff
 * paints anything. The measurements and the two rejected alternatives (`Hidden`
 * in the task XML, an `S4U` principal) are in windows-service.ts.
 *
 * It is not `daemon start`'s background fork: that path routes through the
 * supervisor, and the supervisor's job is this command — it would ask the task
 * to start the task. This one only ever forks, which is also why it carries no
 * `-p`/`--debug`: the unit has one fixed argv, and the posture flags baked into
 * it are the only thing there is to forward.
 *
 * Hidden from `--help` because nobody should type it: a human wants `daemon
 * start`, which already backgrounds itself.
 */
daemon
  .command('autostart', { hidden: true })
  .description('Internal: launch the daemon detached with no console (Windows scheduled task action)')
  .option('--local', 'Disable all device modules (forwarded to the daemon)')
  .option('--loopback', 'Bind 127.0.0.1 only (forwarded to the daemon)')
  .option('--enterprise', 'Alias for --loopback')
  .action(async (opts) => {
    const logDir = join(homedir(), '.agentdeck');
    const scriptPath = fileURLToPath(import.meta.url);
    // `--no-build`: no human is attached to a logon start, so a stale checkout
    // must not put a 30s tsc — or a broken build — in front of the daemon.
    const args = [
      scriptPath, 'daemon', 'start', '--foreground',
      ...daemonPostureArgs(opts),
      '--no-build',
    ];
    const [out, err] = openDaemonLogs(logDir);
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: ['ignore', out, err],
      windowsHide: true,
      // The task's own Status describes this launcher, which is about to exit,
      // so it can no longer answer "does the unit own the daemon?". The daemon
      // answers it instead: it stamps this into `daemon.json` once it has won
      // the port (`startedBySupervisor`, daemon-supervisor.ts). Passing the
      // claim rather than making it here is deliberate — a daemon that loses
      // the bind race must not be able to claim ownership while it concedes.
      env: { ...process.env, [SUPERVISOR_ENV]: 'schtasks' },
    });
    try {
      await waitForDaemonSpawn(child);
    } catch (error) {
      console.error('Daemon launch failed:', error);
      process.exit(1);
    }
    log(`Daemon launched detached (PID ${child.pid ?? 'unknown'}); logs in ${logDir}.`);
    process.exit(0);
  });

daemon
  .command('start')
  .description('Start monitoring daemon (WS + mDNS + Gateway proxy)')
  // No default value on purpose: an absent `-p` must be distinguishable from a
  // typed one. The port then resolves through AGENTDECK_DAEMON_PORT and the
  // persisted `daemonPort` (see `agentdeck daemon port`), and the "was this
  // port asked for?" test below has something real to test. With commander's
  // old default of "9120" that test was always true, so the branch meant to
  // start on a fallback port could never be reached.
  .option('-p, --port <port>', `Server port (default: the persisted daemonPort, else ${BRIDGE_WS_PORT})`)
  .option('-d, --debug', 'Enable debug logging')
  .option('-f, --foreground', 'Run in foreground (default: background fork)')
  .option('--wake-word', 'Enable wake word voice assistant ("오픈클로")')
  .option('--local', 'Disable all device modules (no mDNS, UDP beacon, LAN sweep, BLE, ADB or serial); still binds all interfaces for paired companion apps')
  .option('--loopback', 'Bind 127.0.0.1 only and emit nothing onto the LAN (no mDNS, UDP beacon, LAN sweep or BLE; USB serial and ADB reverse stay on). Same as AGENTDECK_LOOPBACK_ONLY=1')
  .option('--port-window <range>', 'Work in a non-default daemon port window, e.g. 9200-9209. Only for running a throwaway daemon beside the real one: the singleton guard sweeps this range, and a daemon outside the documented 9120-9139 window is invisible to clients that scan it. Same as AGENTDECK_PORT_WINDOW')
  .option('--build', 'Rebuild stale workspace packages first even with no terminal attached (dev checkout only)')
  .option('--no-build', 'Never rebuild — start whatever build is already on disk')
  .option('--no-upgrade', 'Leave a running daemon of yours alone even when it is serving an older build')
  .action(async (opts, cmd) => {
    // start exits explicitly, so finish any pending terminal notice first.
    const notice = opts.foreground ? undefined : notifyUpdate(packageJson.version);
    // Before anything else: be the newest build on disk. Everything below —
    // the incumbent comparison especially — is a claim about which code is
    // serving the port, and it is worthless if this process is itself stale.
    // Re-executes and never returns when it rebuilds.
    await ensureLatestBuild(buildModeFrom(cmd, opts));

    const { findExistingDaemon, probeDaemonHealth, readDaemonInfo, findDaemonPort, removeDaemonInfo, removeDaemonSession, requestDaemonStandDown, requestDaemonShutdown, waitForDaemonExit, waitForPortBindable } = await import('./session-registry.js');
    const { adoptPeerToken } = await import('./auth.js');
    const { distBuildId } = await import('./daemon-build-identity.js');
    const localBuild = distBuildId();

    // Reverse two-tier upgrade path: the macOS app may already own the canonical
    // port with its in-process Swift daemon (Tier 1 — limited: no ADB devices,
    // no subscription usage, …). A plain "already running → exit" would strand
    // the user on Tier 1. Instead, if the incumbent identifies as a Swift
    // daemon, ask it to STAND DOWN (demote to client, app keeps running) so this
    // CLI daemon can take over with the full feature set, then wait for the port
    // to clear before binding. A real Node daemon on the port still means
    // "already running".
    // Set before anything reads the window: the singleton sweep, the port
    // allocator and the daemon itself all resolve it per call, and this action
    // is the first place the flag is known.
    if (opts.portWindow) process.env.AGENTDECK_PORT_WINDOW = String(opts.portWindow);
    const portWindow = daemonPortWindow();
    if (!isDefaultDaemonPortWindow(portWindow)) {
      const [lo, hi] = portWindow;
      const [dlo, dhi] = DEFAULT_DAEMON_PORT_WINDOW;
      log(`Port window ${lo}-${hi} (default ${dlo}-${dhi}).`);
      log(`Note: clients discover daemons by scanning ${dlo}-${dhi}, so a daemon outside that range `
        + `is reachable only by explicit host/port. Use this for a throwaway daemon, not the real one.`);
      if (opts.portWindow && String(opts.portWindow).trim() && lo === dlo && hi === dhi) {
        log(`(--port-window ${opts.portWindow} was not parseable — falling back to the default window.)`);
      }
    } else if (opts.portWindow) {
      log(`--port-window ${opts.portWindow} was not parseable — using the default window.`);
    }

    // The preferred port — what this daemon intends to serve. Everything below
    // (the stand-down negotiation, the singleton guard, the bind) aims at it.
    const { resolveDaemonPort, describeDaemonPortSource, DAEMON_PORT_MIN, DAEMON_PORT_MAX } = await import('./daemon-port.js');
    const preferredPort = resolveDaemonPort({ flag: opts.port });
    if (opts.port && preferredPort.source !== 'flag') {
      log(`--port ${opts.port} is not a valid port (${DAEMON_PORT_MIN}-${DAEMON_PORT_MAX}) — using ${preferredPort.port} instead.`);
    }
    if (preferredPort.source === 'settings' || preferredPort.source === 'env') {
      log(`Preferred port ${preferredPort.port} (${describeDaemonPortSource(preferredPort.source)}).`);
    }
    const targetPort = preferredPort.port;
    // Adopting a credential from the incumbent and asking it to stand down are
    // both same-user-only operations, and the whole decision — including who
    // owns that process — lives in `negotiateIncumbentDaemon` so it can be
    // driven in tests against a foreign-owned incumbent.
    const { negotiateIncumbentDaemon, isForeignDaemon } = await import('./daemon-takeover.js');
    const { capturePeerActivity } = await import('./apme/activity-history.js');
    const { capturePeerTimeline } = await import('./daemon-timeline-handover.js');
    const { captureDeviceSecurity } = await import('./device-security-handover.js');
    const incumbent = await probeDaemonHealth(targetPort);
    const outcome = await negotiateIncumbentDaemon(
      {
        port: targetPort,
        incumbent,
        portWasExplicit: !!opts.port,
        localBuild,
        replaceStaleBuild: opts.upgrade !== false,
        deferSwiftHandover: !opts.foreground,
      },
      {
        adoptToken: adoptPeerToken,
        captureDeviceSecurity,
        standDown: requestDaemonStandDown,
        shutdown: requestDaemonShutdown,
        waitForExit: waitForDaemonExit,
        waitForBindable: waitForPortBindable,
        captureActivity: capturePeerActivity,
        captureTimeline: capturePeerTimeline,
      },
    );
    if (outcome === 'already-running') { await notice; process.exit(0); }
    if (outcome === 'refuse') process.exit(1);

    // The same decision again, for a daemon that is NOT on the port we aimed at
    // — one that fell back to 9121+ once and has been there since. It answers
    // `daemon start` the same way (exit 0, "already running"), so without this
    // it is the one daemon on the machine that could serve an old build
    // forever. Routed through the same negotiation rather than a second copy of
    // the rule: the ownership gate, the token adoption and the build comparison
    // must not differ by which file found the daemon.
    const settleIncumbentOn = async (
      probePort: number,
      reportedPort: number,
      pid: number | undefined,
      forget: () => void,
      what: string,
    ): Promise<void> => {
      // The canonical peer was already considered above. Its listener can
      // still answer while standing down; capturing it again would reject the
      // handover after the first successful capture. This pass is for peers
      // found on a different registry/fallback port.
      if (probePort === targetPort) return;
      const health = await probeDaemonHealth(probePort);
      if (health?.mode === 'daemon') {
        const decision = await negotiateIncumbentDaemon(
          { port: probePort, incumbent: health, portWasExplicit: false, localBuild, replaceStaleBuild: opts.upgrade !== false, deferSwiftHandover: !opts.foreground },
          {
            adoptToken: adoptPeerToken,
            captureDeviceSecurity,
            standDown: requestDaemonStandDown,
            shutdown: requestDaemonShutdown,
            waitForExit: waitForDaemonExit,
            waitForBindable: waitForPortBindable,
            captureActivity: capturePeerActivity,
            captureTimeline: capturePeerTimeline,
          },
        );
        if (decision === 'already-running') { await notice; process.exit(0); }
        if (decision === 'refuse') process.exit(1);
        // Preserve the live peer's registry for the foreground worker. Only
        // that worker may capture its timeline and ask it to stand down.
        if (decision === 'deferred-to-foreground') return;
        // 'proceed' — it stood down or was replaced; its registry row is dead.
        forget();
        return;
      }
      log(`Ignoring stale ${what} on port ${reportedPort} (PID ${pid}; /health did not respond).`);
      forget();
    };

    const daemonInfo = readDaemonInfo();
    if (daemonInfo) {
      await settleIncumbentOn(
        daemonInfo.httpPort ?? daemonInfo.port, daemonInfo.port, daemonInfo.pid,
        removeDaemonInfo, 'daemon entry',
      );
    }
    const existing = findExistingDaemon();
    if (existing) {
      await settleIncumbentOn(
        existing.port, existing.port, existing.pid,
        () => removeDaemonSession(existing), 'daemon session',
      );
    }

    // Background start unless --foreground.
    if (!opts.foreground) {
      // On a machine that ran `agentdeck daemon install`, the daemon has a
      // parent — and a child forked here is a daemon that parent does not
      // supervise. It also wins the port, so the unit's own job exits 0
      // ("already running") and stays down until the next login: the machine
      // silently loses its autostart for the rest of the session. This is the
      // same hole `daemon stop` had, from the other side, so it has the same
      // answer — ask the supervisor to start it.
      //
      // `--foreground` is deliberately NOT routed: that spelling IS the unit's
      // own ExecStart, and routing it would make the unit ask itself to start.
      const supervisor = selectLifecycleSupervisor(detectSupervisor());
      // No posture pair here on purpose: `daemon start` has no running daemon
      // to inherit from, so the unit's own posture is the right answer.
      const route = routeDaemonLifecycle({
        supervisor, oneOffFlags: oneOffFlagsBlockingSupervisor(opts),
      });
      if (supervisor && route.via === 'supervisor') {
        const result = runSupervisorPlan(supervisorStartPlan(supervisor));
        if (result.ok) {
          const verdict = await waitForRestartedDaemon({
            preferredPort: preferredPort.port,
            probeHealth: probeDaemonHealth,
            readDaemonInfo, findDaemonPort,
            expectedBuild: localBuild,
            // The supervised analog of "is my child still alive?" — without it
            // the floor below becomes a hard deadline, and a start that is
            // still negotiating a stand-down reports as a failure.
            isChildAlive: supervisorLivenessProbe(supervisor),
            onStillWaiting: () => log(`Still starting — waiting for a daemon to bind.`),
          });
          if (verdict.ok) {
            publishNodeHealthSocket(verdict.daemon.port, verdict.daemon.pid);
            log(`Daemon started (PID ${verdict.daemon.pid}, build ${verdict.daemon.build ?? 'unknown'}) `
              + `under the ${describeSupervisor(supervisor)}`
              + `${verdict.daemon.port === preferredPort.port ? '' : ` on port ${verdict.daemon.port}`}.`);
            await notice;
            process.exit(0);
          }
          reportDaemonWaitFailure(verdict, 'start');
          process.exit(1);
        }
        const detail = result.ran.find((r) => !r.ok)?.detail;
        log(`Could not start the ${describeSupervisor(supervisor)}`
          + `${detail ? ` — ${detail.split('\n')[0]}` : ''}.`);
        log(`Starting an unsupervised daemon instead; 'agentdeck daemon install' re-registers the unit.`);
      } else if (supervisor && route.via === 'self' && route.reason === 'one-off-flags') {
        // A one-off posture/port/debug daemon is not the one the unit can
        // produce, so it is started here — and it is NOT the supervised one.
        // Saying so is the point: this is exactly how a machine ends up
        // running a daemon nothing will bring back.
        log(`${route.flags.join(' ')} cannot be carried by the ${describeSupervisor(supervisor)} — `
          + `starting a daemon outside it. It will not be restarted automatically.`);
      }

      const logDir = join(homedir(), '.agentdeck');
      const scriptPath = fileURLToPath(import.meta.url);
      const args = [scriptPath, 'daemon', 'start', '--foreground'];
      // Forward `-p` only when the user typed it. For every other source the
      // child re-resolves from the same inherited environment and the same
      // settings.json, so it lands on the same port — and it keeps its own
      // provenance, which a forwarded `-p` would flatten into "asked for".
      if (preferredPort.source === 'flag') args.push('-p', String(preferredPort.port));
      if (opts.debug) args.push('-d');
      if (opts.wakeWord) args.push('--wake-word');
      // The posture flags must survive the fork — the forked process IS the
      // daemon, and a posture that only applies to the parent is no posture.
      if (opts.local) args.push('--local');
      if (opts.loopback) args.push('--loopback');
      // Same reason as the posture flags: the forked process IS the daemon, and
      // a window that only applies to the parent moves nothing.
      if (opts.portWindow) args.push('--port-window', String(opts.portWindow));
      // Freshness was settled by this process, above. The child inherits log
      // files rather than a terminal, so it would decline to build anyway —
      // saying so explicitly keeps the child's log free of a warning about a
      // staleness the parent has already resolved.
      args.push('--no-build');

      const [out, err] = openDaemonLogs(logDir);

      const child = spawn(process.execPath, args, {
        detached: true,
        stdio: ['ignore', out, err],
        windowsHide: true,
      });
      let childAlive = true;
      child.once('exit', () => { childAlive = false; });
      child.unref();
      const verdict = await waitForRestartedDaemon({
        spawnedPid: child.pid,
        preferredPort: preferredPort.port,
        probeHealth: async port => {
          const health = await probeDaemonHealth(port);
          return health && isForeignDaemon(health) ? null : health;
        },
        readDaemonInfo, findDaemonPort,
        expectedBuild: localBuild,
        isChildAlive: () => childAlive,
        onStillWaiting: () => log('Still starting — waiting for a daemon to bind.'),
      });
      if (!verdict.ok) {
        reportDaemonWaitFailure(verdict, 'start');
        process.exit(1);
      }
      log(`Daemon started (PID ${verdict.daemon.pid}, build ${verdict.daemon.build ?? 'unknown'})`
        + `${verdict.daemon.port === preferredPort.port ? '' : ` on port ${verdict.daemon.port}`}.`);
      await notice;
      process.exit(0);
    }

    const { startDaemon } = await import('./daemon-server.js');
    await startDaemon({
      port: preferredPort.port,
      portSource: preferredPort.source,
      debug: opts.debug,
      wakeWord: !!opts.wakeWord,
      local: !!opts.local,
      loopback: !!opts.loopback,
    });
  });

daemon
  .command('stop')
  .description('Stop the daemon')
  .option('-p, --port <port>', 'Server port (default: the persisted daemonPort)')
  .action(async (opts) => {
    const { resolveDaemonPort } = await import('./daemon-port.js');
    await stopDaemon(resolveDaemonPort({ flag: opts.port }).port);
  });

daemon
  .command('restart')
  .description('Stop and restart the daemon')
  .option('-p, --port <port>', 'Server port to restart on (default: the persisted daemonPort)')
  .option('-d, --debug', 'Enable debug logging')
  .option('--local', 'Disable all device modules on the restarted daemon')
  .option('--loopback', 'Restart with a loopback-only posture (see `daemon start --loopback`)')
  .option('--build', 'Rebuild stale workspace packages first even with no terminal attached (dev checkout only)')
  .option('--no-build', 'Never rebuild — restart onto whatever build is already on disk')
  .action(async (opts, cmd) => {
    // `daemon restart` is the command a developer runs to put an edit live, so
    // it answers to the same freshness rule as `start`. Re-executes and never
    // returns when it rebuilds — before anything has been stopped, so a failed
    // build costs the machine nothing.
    await ensureLatestBuild(buildModeFrom(cmd, opts));

    // Two different ports, and conflating them is what made this command lose
    // the posture. The daemon must be PROBED and STOPPED where it actually is
    // (daemon.json — which is 9121+ whenever it once fell back), but RESTARTED
    // on the port it prefers. Probing 9120 blindly found nothing whenever the
    // daemon had fallen back, and "no posture found" reads exactly like "open
    // posture" — a silent enterprise downgrade, which is the one thing this
    // inheritance exists to prevent.
    const {
      probeDaemonHealth: probeHealth, readDaemonInfo, findDaemonPort,
      waitForDaemonExit, waitForPortBindable,
    } = await import('./session-registry.js');
    const { resolveDaemonPort, PREFERRED_PORT_RECLAIM_MS } = await import('./daemon-port.js');
    const preferredPort = resolveDaemonPort({ flag: opts.port });
    const info = readDaemonInfo();
    const runningPort = info?.httpPort ?? info?.port ?? findDaemonPort() ?? preferredPort.port;

    // Read the running daemon's posture BEFORE stopping it. A restart that
    // defaults to "advertise everything" would silently undo an enterprise
    // install — the LaunchAgent / Scheduled Task / systemd unit carries the
    // posture in its argv, and this command does not read those three files.
    // Explicit flags still win; inheritance only fills in what wasn't asked for.
    const target = process.env.AGENTDECK_UPDATE_TARGET;
    const running = await probeHealth(runningPort, target ? 'status' : 'discovery');
    if (target) {
      delete process.env.AGENTDECK_UPDATE_TARGET;
      if (target !== updateTarget(info, running)) {
        log('Update installed, but the original daemon could not be verified. Restart skipped. Check agentdeck daemon status.');
        process.exitCode = 1;
        return;
      }
    }
    const { isForeignDaemon } = await import('./daemon-takeover.js');
    if (isForeignDaemon(running)) {
      if (target) process.exitCode = 1;
      log(`Port ${runningPort} is held by another user's daemon — refusing to restart it.`);
      return;
    }
    const inheritedLocal = running?.posture?.noDeviceModules === true;
    const inheritedLoopback = running?.posture?.loopbackOnly === true;
    const useLocal = !!opts.local || inheritedLocal;
    const useLoopback = !!opts.loopback || inheritedLoopback;

    if (running && runningPort !== preferredPort.port) {
      log(`Daemon is on port ${runningPort} but prefers ${preferredPort.port} — restarting there.`);
    }

    // Who restarts it: the supervisor that owns it, or this command.
    //
    // Forking here on a supervised machine is a race with the daemon's own
    // parent, and both outcomes are wrong. If the unit's respawn wins, this
    // command's child exits 0 against the incumbent guard and the verdict below
    // has to untangle whose daemon is serving; if the child wins, the unit's job
    // has already exited cleanly and nothing will restart the daemon until the
    // next login — measured on this machine 2026-09-09, `runs = 7,
    // last exit code = 0, state = not running` while an unsupervised daemon
    // served 9120. So when a unit can carry this restart, it performs it.
    //
    // Two things take it back: flags the unit's fixed argv cannot express, and
    // a posture the unit does not carry. The second is the enterprise downgrade
    // the inheritance above exists to prevent — handing the restart to a
    // default-posture unit would rewrite a loopback-only daemon into an
    // advertising one, silently.
    const supervisor = selectLifecycleSupervisor(detectSupervisor(), { info, health: running });
    const route = routeDaemonLifecycle({
      supervisor,
      oneOffFlags: oneOffFlagsBlockingSupervisor(opts),
      unitPosture: supervisor ? supervisorPosture(supervisor) : undefined,
      wantedPosture: daemonPostureArgs({ local: useLocal, loopback: useLoopback }),
    });
    const useSupervisor = route.via === 'supervisor';
    if (supervisor && route.via === 'self' && route.reason === 'posture-mismatch') {
      log(`The daemon's posture (${route.wantedPosture.join(' ') || 'default'}) is not the one baked into the `
        + `${describeSupervisor(supervisor)} (${route.unitPosture.join(' ') || 'default'}) — restarting outside `
        + `the unit so the posture is not silently rewritten.`);
    } else if (supervisor && route.via === 'self' && route.reason === 'one-off-flags') {
      log(`${route.flags.join(' ')} cannot be carried by the ${describeSupervisor(supervisor)} — `
        + `restarting outside it.`);
    }

    // Stops the unit too (see stopDaemon): whether or not the supervisor
    // performs the restart, it must not respawn the old daemon into the middle
    // of this one.
    try {
      await stopDaemon(runningPort, { supervisor, handover: true, updateTarget: target });
    } catch (error) {
      if (!target) throw error;
      log(`Update installed, restart aborted. ${(error as Error).message}`);
      process.exitCode = 1;
      return;
    }
    // Wait for the old daemon to stop ANSWERING — a real condition, not the
    // 1500ms guess that used to sit here and merely outlasted the common case.
    //
    // The parent deliberately does NOT also wait for the port to become
    // bindable. Its probe opens a listener and closes it again, so it proves
    // nothing the child does not re-prove seconds later — and the child does it
    // better, because it KEEPS the port on success. Waiting here serialized two
    // port-reclaim waits back to back (macOS holds a NECP reservation for ~14s
    // after a listener is cancelled) and made a contended restart twice as slow
    // for no extra information. Whether the child got the port is answered
    // below, by asking the daemon that came up who it is.
    const exited = await waitForDaemonExit(runningPort, 8000);
    if (!exited && target) {
      log('Could not confirm the original daemon exited. Restart aborted. Check agentdeck daemon status.');
      process.exitCode = 1;
      return;
    }
    if (!exited) {
      log(`Warning: the daemon on port ${runningPort} was still answering when the stop budget ran out.`);
    }

    if ((inheritedLocal && !opts.local) || (inheritedLoopback && !opts.loopback)) {
      log(`Carrying over the running daemon's posture (${[
        inheritedLoopback ? 'loopback-only' : null,
        inheritedLocal ? 'no device modules' : null,
      ].filter(Boolean).join(', ')}).`);
    }

    let child: ReturnType<typeof spawn> | null = null;
    let childAlive = false;
    /** Which of the two started it — the message at the end differs. */
    let startedBySupervisor = false;

    if (useSupervisor && supervisor) {
      const result = runSupervisorPlan(supervisorStartPlan(supervisor));
      if (result.ok) {
        startedBySupervisor = true;
        log(`Restarting through the ${describeSupervisor(supervisor)}.`);
      } else {
        const detail = result.ran.find((r) => !r.ok)?.detail;
        log(`Could not start the ${describeSupervisor(supervisor)}`
          + `${detail ? ` — ${detail.split('\n')[0]}` : ''}.`);
        log(`Restarting an unsupervised daemon instead.`);
      }
    }

    if (!startedBySupervisor) {
      const scriptPath = fileURLToPath(import.meta.url);
      const args = [scriptPath, 'daemon', 'start', '--foreground'];
      // Same rule as `daemon start`: forward `-p` only when it was typed, so the
      // child keeps the real provenance of its port.
      if (preferredPort.source === 'flag') args.push('-p', String(preferredPort.port));
      if (opts.debug) args.push('-d');
      if (useLocal) args.push('--local');
      if (useLoopback) args.push('--loopback');
      // Same as the `start` fork: freshness is this process's job, and the child
      // has log files rather than a terminal.
      args.push('--no-build');

      const [rOut, rErr] = openDaemonLogs(join(homedir(), '.agentdeck'));
      child = spawn(process.execPath, args, {
        detached: true,
        stdio: ['ignore', rOut, rErr],
        windowsHide: true,
      });
      // Liveness is what the wait below actually keys on. `detached` + `unref`
      // still delivers 'exit' to this process for as long as it is running.
      childAlive = true;
      child.once('exit', () => { childAlive = false; });
      child.unref();
    }

    // `spawn` resolving a pid means the OS forked a process — it is not
    // evidence that a daemon is running. A child that dies on EADDRINUSE (the
    // old port still held) exits within a second, and this command used to
    // announce `Daemon restarted (PID …)` regardless, so a failed restart was
    // indistinguishable from a good one and the real reason sat unread in the
    // daemon log. Verify by asking the daemon that came up who it is — but ask
    // it for its IDENTITY, not for this command's own child pid: on a
    // supervised machine the winner is routinely a process this command never
    // forked (see `waitForRestartedDaemon`).
    const spawnedPid = child?.pid;
    const { distBuildId } = await import('./daemon-build-identity.js');
    const onDiskBuild = distBuildId();
    const verdict = await waitForRestartedDaemon({
      spawnedPid,
      // The one answer that is NOT a restart. Read before the stop, so it is
      // the pid of the daemon this command actually asked to go away.
      stoppedPid: running?.pid,
      preferredPort: preferredPort.port,
      probeHealth,
      readDaemonInfo,
      findDaemonPort,
      expectedBuild: onDiskBuild,
      timeoutMs: PREFERRED_PORT_RECLAIM_MS,
      // Whichever of the two started it: our own child, or the supervisor's job.
      isChildAlive: child ? () => childAlive
        : (startedBySupervisor && supervisor ? supervisorLivenessProbe(supervisor) : undefined),
      onStillWaiting: () => log(`Still starting — waiting for a daemon to bind.`),
    });

    if (!verdict.ok) {
      reportDaemonWaitFailure(verdict, 'restart');
      process.exit(1);
    }

    const started = verdict.daemon;
    if (startedBySupervisor) publishNodeHealthSocket(started.port, started.pid);
    if (started.port !== preferredPort.port) {
      log(`Daemon restarted (PID ${started.pid}) on port ${started.port} — it could not take ${preferredPort.port}.`);
    } else {
      log(`Daemon restarted (PID ${started.pid}) on port ${started.port}`);
    }
    if (startedBySupervisor) {
      // On Windows the unit's action is a launcher that exits, so the daemon is
      // its detached child rather than the task's own process — claiming
      // otherwise would send the next reader looking for a pid the Task
      // Scheduler does not have.
      const who = describeSupervisor(supervisor as SupervisorFacts);
      log(supervisor?.kind === 'schtasks'
        ? `(PID ${started.pid} was launched by the ${who} and stays supervised — the task's action is a `
          + `launcher, so this pid is its detached child and not the task's own process.)`
        : `(PID ${started.pid} is the ${who}'s own process — it stays supervised.)`);
    } else if (!started.ours) {
      // Not a warning — a fact the user would otherwise have to reconstruct
      // from `ps`. The daemon SIGKILLs itself on /shutdown, every supervisor
      // reads that as a failure, and a respawn that beat the stop can still win
      // the port. Naming it here is what stops the next reader from diagnosing
      // a restart that worked.
      log(`(PID ${started.pid} is not the process this command forked (PID ${spawnedPid ?? '?'}) — `
        + `an autostart supervisor respawned the daemon first and won the port. It is serving `
        + `build ${started.build ?? 'unknown'}.)`);
    } else if (supervisor) {
      // The daemon that came up is this command's child, so the unit is not
      // supervising it — that is a fact about the machine's next hour, not a
      // detail of this command.
      log(`(PID ${started.pid} is this command's own process, outside the ${describeSupervisor(supervisor)} — `
        + `run 'agentdeck daemon restart' with no flags to hand it back.)`);
    }
    process.exit(0);
  });

/**
 * Why no daemon (or the wrong one) came up. Shared by `daemon start` and
 * `daemon restart`, which ask the same question of the same function and must
 * not answer it in two different vocabularies.
 */
function reportDaemonWaitFailure(verdict: RestartVerdict, action: 'start' | 'restart'): void {
  const what = action === 'start' ? 'Daemon start' : 'Daemon restart';
  if (verdict.ok) return;
  if (verdict.reason === 'swift-daemon') {
    log(`${what} FAILED — Swift daemon PID ${verdict.pid} still serves port ${verdict.port}; Node takeover did not complete.`);
  } else if (verdict.reason === 'stop-failed') {
    log(`${what} FAILED — the daemon you asked to restart (PID ${verdict.pid}) `
      + `is still answering on port ${verdict.port}. The stop did not take.`);
  } else if (verdict.reason === 'stale-build') {
    // A daemon IS serving, so say that first — the remedy for this is not
    // "try again", it is "the process that won the port is a different
    // install of AgentDeck". Reporting it as "no daemon" would send the
    // user looking for a crash that never happened.
    log(`${what} FAILED to put this build live — PID ${verdict.pid} is serving port `
      + `${verdict.port} on build ${verdict.build}, but the build on disk is ${verdict.expected}.`);
    log(`Something other than this command owns that port — most likely an autostart unit `
      + `pointed at a different install (macOS: ~/Library/LaunchAgents/${PLIST_LABEL}.plist). `
      + `Check the 'agentdeck' it launches, then 'agentdeck daemon restart' again.`);
  } else {
    log(`${what} FAILED — no daemon is answering.`);
  }
  // Both streams, not just stderr: the likeliest failure is the child
  // hitting `daemon start`'s incumbent guard, which reports through `log()`
  // — i.e. stdout. Naming only stderr pointed at the empty file.
  log(`The reason is in ${join(homedir(), '.agentdeck', 'daemon-stdout.log')}`
    + ` or ${join(homedir(), '.agentdeck', 'daemon-stderr.log')}.`);
}

/**
 * The identity of the daemon this restart produced — or why there isn't one.
 *
 * `ours` says whether it is the process `daemon restart` forked. On a
 * supervised machine it very often is not, and that is a successful restart.
 */
export interface RestartedDaemon {
  pid: number;
  port: number;
  build: string | null;
  ours: boolean;
}

export type RestartVerdict =
  | { ok: true; daemon: RestartedDaemon }
  /** The Swift app answered, but the requested Node daemon did not. */
  | { ok: false; reason: 'swift-daemon'; pid: number; port: number }
  /** The daemon we asked to go away is still on the port — the stop failed. */
  | { ok: false; reason: 'stop-failed'; pid: number; port: number }
  /** A daemon came up, on code other than the build on this disk. */
  | { ok: false; reason: 'stale-build'; pid: number; port: number; build: string; expected: string }
  /** Nothing answered within the budget. */
  | { ok: false; reason: 'no-daemon' };

export interface RestartedDaemonQuery {
  /** The process this command forked, when `spawn` gave it a pid. */
  spawnedPid?: number;
  /** The daemon that was stopped. The one `/health` answer that proves nothing. */
  stoppedPid?: number;
  preferredPort: number;
  probeHealth: (port: number) => Promise<{ pid?: number; mode?: string; build?: string; isSwift?: boolean } | null>;
  readDaemonInfo: () => { httpPort?: number; port?: number } | null;
  findDaemonPort: () => number | null;
  /** The build id on this disk, when it can be computed. */
  expectedBuild?: string | null;
  timeoutMs?: number;
  isChildAlive?: () => boolean;
  ceilingMs?: number;
  onStillWaiting?: () => void;
}

/**
 * Poll until a RESTARTED daemon answers `/health`, or give up.
 *
 * This used to wait for the pid of the child it forked, and that is the wrong
 * question on any machine with an autostart unit — which is every machine that
 * ran `agentdeck daemon install`. The daemon ends `/shutdown` by SIGKILLing
 * itself (`exitProcessNow`), and a self-signalled death is not a successful
 * exit: launchd's `KeepAlive{SuccessfulExit:false}`, systemd's
 * `Restart=on-failure` and the Scheduled Task's RestartOnFailure all respawn it
 * within a few seconds. That respawn wins the port, this command's own child
 * then hits `daemon start`'s incumbent guard and exits 0 ("already running"),
 * and a wait keyed on the child's pid can only ever time out. Measured twice on
 * 2026-09-08: `restart FAILED — no daemon with PID <n> is answering` printed
 * while PID 13155 served the new build on 9120 the whole time, 3.8s after the
 * stop. The user's natural response to that message is to retry, which stops a
 * healthy daemon again.
 *
 * So the question is identity, not parentage: a daemon on one of the candidate
 * ports whose pid is NOT the pid we stopped. Three things follow.
 *
 * - Rejecting the stopped pid is what the old pid comparison was really for,
 *   and it is kept exactly: a port probe alone is satisfied by the daemon we
 *   were trying to replace, which would report a restart that never happened.
 * - The build is checked because "a daemon restarted" and "your code is live"
 *   are different claims, and only on a supervised machine can they come apart:
 *   the unit launches whatever `agentdeck` resolves to at ITS path, which may
 *   be another install entirely. A mismatch is reported as a failure, loudly,
 *   because "Daemon restarted" over stale code is the silent substitution this
 *   whole verification exists to prevent. An unknown build on either side is
 *   NOT a mismatch — absence is not information, and refusing there would
 *   reintroduce the false failure this function was written to remove.
 * - The fallback-port sweep stays: landing elsewhere is a different outcome
 *   from not starting, and the caller says which one happened.
 *
 * `timeoutMs` is a floor, not a budget. A derived timeout was wrong twice: the
 * child can spend `EXIT_WAIT_MS + BINDABLE_WAIT_MS` negotiating a Swift
 * incumbent's stand-down before it even reaches its own port-reclaim wait, so
 * the worst case runs past a minute. While the child is alive we keep waiting;
 * only a child that EXITED without a daemon appearing is a failure, and
 * `ceilingMs` bounds a child that hangs forever. Note the child exiting is no
 * longer evidence of anything on its own — in the supervised case it exits
 * deliberately — so the floor must be long enough for a supervisor respawn.
 */
export async function waitForRestartedDaemon(q: RestartedDaemonQuery): Promise<RestartVerdict> {
  const {
    spawnedPid, stoppedPid, preferredPort, probeHealth, readDaemonInfo, findDaemonPort,
    expectedBuild, timeoutMs = 20_000, isChildAlive, ceilingMs = 180_000, onStillWaiting,
  } = q;

  let announcedWait = false;
  /** Remembered so a timeout can say WHICH failure it was. */
  let sawSwift: { pid: number; port: number } | null = null;
  let sawStopped: { pid: number; port: number } | null = null;
  let sawStale: { pid: number; port: number; build: string } | null = null;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;

  for (;;) {
    const candidates = new Set<number>([preferredPort]);
    const info = readDaemonInfo();
    if (info?.httpPort) candidates.add(info.httpPort);
    if (info?.port) candidates.add(info.port);
    const found = findDaemonPort();
    if (found) candidates.add(found);

    for (const port of candidates) {
      const health = await probeHealth(port);
      const pid = health?.pid;
      if (typeof pid !== 'number') continue;
      // An explicit non-daemon mode (a session bridge's hook server) is not a
      // restarted daemon. An ABSENT mode says nothing and is not held against it.
      if (health?.mode !== undefined && health.mode !== 'daemon') continue;
      // This command starts Node. A live Swift app is not proof of Node readiness.
      // Missing legacy identity remains unknown rather than an explicit mismatch.
      if (!acceptsDaemonRuntime(health?.isSwift, true)) {
        sawSwift = { pid, port };
        continue;
      }
      if (stoppedPid !== undefined && pid === stoppedPid) {
        sawStopped = { pid, port };
        continue;
      }
      const build = typeof health?.build === 'string' ? health.build : null;
      if (expectedBuild && build && build !== expectedBuild) {
        sawStale = { pid, port, build };
        continue;
      }
      return { ok: true, daemon: { pid, port, build, ours: pid === spawnedPid } };
    }

    const now = Date.now();
    const expired = now >= startedAt + ceilingMs
      || (now >= deadline && !(isChildAlive?.() ?? false));
    if (expired) {
      // Ranked by how much each one explains. A daemon serving the wrong build
      // is a live, specific fault; the stopped daemon still answering is the
      // next; "nothing answered" is what is left when we learned nothing.
      if (sawStale) {
        return {
          ok: false, reason: 'stale-build', pid: sawStale.pid, port: sawStale.port,
          build: sawStale.build, expected: expectedBuild as string,
        };
      }
      if (sawSwift) return { ok: false, reason: 'swift-daemon', ...sawSwift };
      if (sawStopped) return { ok: false, reason: 'stop-failed', ...sawStopped };
      return { ok: false, reason: 'no-daemon' };
    }
    // Past the floor with the child still alive, this can legitimately run for
    // another couple of minutes (a Swift incumbent standing down, then a port
    // reclaim). Say so once, or a correct wait is indistinguishable from a hung
    // terminal.
    if (now >= deadline && !announcedWait) {
      announcedWait = true;
      onStillWaiting?.();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

// Owner health is also an internal credential handover. Project only typed
// diagnostics, including for the notes printed after the JSON. Free-form
// errors, URLs and future health fields must never reach either CLI stream.
function daemonStatusSummary(health: Record<string, unknown>) {
  const flag = (value: unknown) => typeof value === 'boolean' ? value : undefined;
  const metric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const posture = health.posture as Record<string, unknown> | undefined;
  const delay = health.eventLoopDelayMs as Record<string, unknown> | undefined;
  const apme = health.apme as Record<string, unknown> | undefined;
  return {
    status: health.status === 'ok' ? 'ok' : 'unknown',
    mode: 'daemon',
    state: Object.values(State).find(state => state === health.state),
    isSwift: flag(health.isSwift),
    pid: metric(health.pid),
    port: metric(health.port),
    uptime: metric(health.uptime),
    packageVersion: typeof health.packageVersion === 'string' && /^\d+\.\d+\.\d+$/.test(health.packageVersion)
      ? health.packageVersion : undefined,
    build: typeof health.build === 'string' && /^[a-f0-9]{12}$/.test(health.build) ? health.build : undefined,
    gateway: health.gateway === 'connected' || health.gateway === 'disconnected' ? health.gateway : undefined,
    eventLoopDelayMs: delay && {
      p50Ms: metric(delay.p50Ms), p99Ms: metric(delay.p99Ms), maxMs: metric(delay.maxMs),
    },
    posture: posture && {
      loopbackOnly: flag(posture.loopbackOnly), noDeviceModules: flag(posture.noDeviceModules),
    },
    apme: apme && { enabled: flag(apme.enabled) },
  };
}

daemon
  .command('status')
  .description('Show daemon status without credentials or device details')
  .option('-p, --port <port>', 'Server port', String(BRIDGE_WS_PORT))
  .action(async (opts) => {
    void notifyUpdate(packageJson.version);
    const { listActive, readDaemonInfo, probeDaemonHealth } = await import('./session-registry.js');
    const { parseDaemonPort, resolveDaemonPort, describeDaemonPortSource } = await import('./daemon-port.js');
    const info = readDaemonInfo();
    const sessions = listActive();
    const d = sessions.find(s => s.agentType === 'daemon');
    // Two ways to arrive at a port, and only one of them identifies OUR daemon.
    // `registryPort` comes from this install's own daemon.json / sessions.json;
    // the `?? opts.port` tail is a blind probe of the default, which on a machine
    // running a second AgentDeck answers with *its* daemon. Anything that
    // claims something about "this daemon" may only use the registry-resolved
    // port — a note attached to a stranger's daemon is worse than no note.
    const registryPort = info?.httpPort ?? info?.port ?? d?.port ?? null;
    const targetPort = parseDaemonPort(String(registryPort ?? opts.port));
    const health = targetPort === null ? null : await probeDaemonHealth(targetPort, 'status');
    if (health?.mode !== 'daemon') {
      // A timeout or an unverified owner does not mean the registry is stale.
      log('Could not confirm daemon status.');
      process.exitCode = 1;
      return;
    }
    const data = daemonStatusSummary(health);
    log(`Daemon status (port ${targetPort}): ${JSON.stringify(data, null, 2)}`);
    if (data.apme?.enabled === false) {
      log('WARNING: APME evaluation is disabled.');
      log(
        'Run `agentdeck diag native` for the exact Node executable, ABI, and recovery command.',
      );
    }
    // A daemon on a fallback port keeps working — clients resolve it from
    // daemon.json — so nothing else ever says it happened. Without this line
    // the only symptom is that the canonical port is owned by nobody.
    const preferred = resolveDaemonPort();
    if (registryPort !== null && preferred.port !== targetPort) {
      log(`Note: this daemon prefers port ${preferred.port} (${describeDaemonPortSource(preferred.source)}) `
        + `but is serving ${targetPort} — it fell back at startup. `
        + `Run 'agentdeck daemon restart' to aim at ${preferred.port} again.`);
    }
    // Is the daemon that answered running the code on this disk? `build` in
    // the payload above is what it STARTED with; `dist/cli.js` is overwritten
    // in place, so nothing else here would show a divergence.
    const { distBuildId, findSourceCheckout, findStaleSources } = await import('./daemon-build-identity.js');
    const onDisk = distBuildId();
    const running = data.build;
    if (onDisk && running && onDisk !== running) {
      log(`Note: it is serving build ${running}; the build on disk is ${onDisk}. `
        + `Check 'agentdeck diag native' before running 'agentdeck daemon restart' to serve the current build.`);
    }
    const checkout = findSourceCheckout();
    const stale = checkout ? findStaleSources(checkout) : [];
    if (stale.length > 0) {
      log(`Note: ${stale.map((x) => x.pkg).join(', ')} ${stale.length === 1 ? 'has' : 'have'} `
        + `source files newer than the build. Run 'pnpm build' if you expect that edit to be live `
        + `(a bare timestamp move — rebase, worktree switch — compiles to nothing).`);
    }
  });

daemon
  .command('port')
  .argument('[port]', 'Port to persist as this machine\'s preferred daemon port')
  .description('Show or set the persisted daemon port (settings.json daemonPort)')
  .option('--clear', 'Forget the persisted port and go back to the built-in default')
  .action(async (portArg: string | undefined, opts: { clear?: boolean }) => {
    const {
      resolveDaemonPort, describeDaemonPortSource, parseDaemonPort,
      preferredDaemonPortFrom, DAEMON_PORT_SETTING_KEY, DAEMON_PORT_MIN, DAEMON_PORT_MAX,
    } = await import('./daemon-port.js');
    const { loadDaemonSettings, updateDaemonSetting, ownSettingsPath } = await import('./daemon-settings.js');
    const { readDaemonInfo } = await import('./session-registry.js');

    if (opts.clear) {
      updateDaemonSetting(DAEMON_PORT_SETTING_KEY, undefined);
      log(`Cleared the persisted daemon port in ${ownSettingsPath()}.`);
    } else if (portArg !== undefined) {
      const parsed = parseDaemonPort(portArg);
      if (parsed === null) {
        // Strict here, lenient in the reader: a typo must fail where the user
        // can see it, not silently revert to 9120 six weeks later.
        log(`"${portArg}" is not a valid port. Give an integer between ${DAEMON_PORT_MIN} and ${DAEMON_PORT_MAX}.`);
        process.exit(1);
      }
      updateDaemonSetting(DAEMON_PORT_SETTING_KEY, parsed);
      log(`Persisted daemon port ${parsed} in ${ownSettingsPath()}.`);
      log(`It takes effect on the next 'agentdeck daemon restart'.`);
      // A preferred port outside the sweep window is a quiet split-brain: the
      // singleton guard scans the window, so a second daemon started later
      // never sees this one and both run. Same warning `--port-window` prints,
      // for the same reason — the window is a discovery contract, not a range
      // of convenience.
      const [lo, hi] = daemonPortWindow();
      if (parsed < lo || parsed > hi) {
        log(`Warning: ${parsed} is outside the daemon port window ${lo}-${hi}. Clients that discover `
          + `by scanning that window will not find this daemon, and the singleton guard will not see `
          + `it either — a second daemon could start alongside it. Move the window too `
          + `(AGENTDECK_PORT_WINDOW), or pick a port inside it.`);
      }
    }

    const resolved = resolveDaemonPort();
    const stored = preferredDaemonPortFrom(loadDaemonSettings());
    log(`Preferred port: ${resolved.port} (${describeDaemonPortSource(resolved.source)})`);
    log(`Persisted value: ${stored ?? '(none)'}`);
    const info = readDaemonInfo();
    if (info) {
      log(`Running daemon: port ${info.port} (PID ${info.pid})`
        + (info.port === resolved.port ? '' : ' — on a fallback port, not its preferred one'));
    } else {
      log('Running daemon: none found');
    }
  });

program
  .command('hermes-observer')
  .description('Install or check the opt-in Hermes observer connection')
  .option('--home <path>', 'Hermes profile home; defaults to HERMES_HOME or ~/.hermes')
  .option('--check', 'Read-only setup and receiver checks; does not install or send events')
  .option('--json', 'Print check results as machine-readable JSON (requires --check)')
  .option('--port <port>', 'Persist an explicit loopback receiver port (including sandboxed Mac app)')
  .option('--registry', 'Remove an explicit port and return to registry discovery')
  .action(async (opts: { home?: string; check?: boolean; json?: boolean; port?: string; registry?: boolean }) => {
    const { installHermesObserver, parseHermesPortFlag, collectHermesDiagnostic, formatHermesDiagnostic } = await import('@agentdeck/hooks');
    try {
      if ((opts.check && (opts.port !== undefined || opts.registry)) || (opts.json && !opts.check) || (opts.port !== undefined && opts.registry)) {
        throw new Error('Use --check [--json] without --port/--registry; choose only one receiver selection when installing.');
      }
      if (!opts.check) {
        const target = installHermesObserver(opts.home, { port: opts.registry ? null : opts.port === undefined ? undefined : parseHermesPortFlag(opts.port) });
        log(`Hermes observer files installed: ${target}`);
        log('In the same Hermes profile, run: hermes plugins enable agentdeck-observer');
        log('Restart Hermes (desktop/server or gateway) after enabling or changing the connection.');
      }
      const report = await collectHermesDiagnostic({ home: opts.home });
      process.stdout.write(`${opts.json ? JSON.stringify(report, null, 2) : formatHermesDiagnostic(report)}\n`);
      if (opts.check && !report.ok) process.exitCode = 1;
    } catch (error) {
      log(`Hermes observer setup failed: ${String(error)}`);
      process.exitCode = 1;
    }
  });

daemon
  .command('install')
  .description('Install daemon auto-start (LaunchAgent on macOS, Scheduled Task on Windows, systemd --user unit on Linux)')
  .option('--enterprise', 'Install with a loopback-only posture: bind 127.0.0.1, no mDNS, no UDP beacon, no LAN sweep, no BLE, no ADB')
  .option('--local', 'Install with all device modules disabled')
  .option('--loopback', 'Alias for --enterprise')
  .option('--statusline', 'Also install the Claude status-line relay when no status line is configured (one you already have is wrapped by default; a configured status line hides Claude Code\'s footer hints)')
  .option('--no-statusline', 'Remove the Claude status-line relay again, restoring your own status line')
  .option('--codex-approvals', 'Let a connected device answer Codex approval prompts (Codex waits for the device before drawing its own prompt; it asks you to trust the new hook once)')
  .option('--no-codex-approvals', 'Remove the Codex device-approval hook again; approvals appear only in the terminal')
  .action(async (opts) => {
    const postureArgs = daemonPostureArgs(opts);
    const codexApprovals = codexApprovalsPolicyFromFlag(opts.codexApprovals);
    const {
      collectNativeDependencyDiagnostic,
      formatNativeDependencyDiagnosticReport,
    } = await import('./native-dependency-diagnostics.js');
    const nativeReport = collectNativeDependencyDiagnostic();
    if (!nativeReport.ok) {
      log(
        'WARNING: daemon autostart will be registered, but APME evaluation cannot start under this runtime.',
      );
      log(formatNativeDependencyDiagnosticReport(nativeReport));
    }
    if (postureArgs.length > 0) {
      log(`Autostart posture: ${postureArgs.join(' ')} (baked into the autostart unit's arguments).`);
    }
    // The autostart unit outlives the checkout it was installed from, so it
    // must not be baked with a worktree path: `daemon install` from inside
    // `__worktrees/<name>` writes a unit that launches deleted files the
    // moment the worktree is merged and removed (see
    // isWorktreeCheckoutPath). Both spellings matter — the plist/task
    // ExecStart bakes `which agentdeck`, while the systemd unit resolves
    // cli.js next to this module.
    const unitTargets = [getAgentdeckBin(), fileURLToPath(import.meta.url)];
    const worktreeTarget = unitTargets.find((t) => isWorktreeCheckoutPath(realPathOrLiteral(t)));
    if (worktreeTarget) {
      log('Refusing to install the daemon autostart unit from a worktree checkout:');
      log(`  ${realPathOrLiteral(worktreeTarget)}`);
      log('Worktrees are removed after merge, and the unit would then launch deleted files.');
      log('Run this from the main checkout, or install via: npx @agentdeck/setup');
      process.exit(1);
    }
    if (process.platform === 'win32') {
      try {
        installWindowsTask(postureArgs);
        log(`Scheduled task '${TASK_NAME}' registered. Daemon will auto-start on logon.`);
      } catch (e) {
        const detail = (e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message;
        log('Failed to register the AgentDeck scheduled task.');
        if (detail) log(detail);
        log('You can still run the daemon manually with: agentdeck daemon start');
        log('(or add a shortcut to shell:startup to autostart it yourself).');
        process.exit(1);
      }
      // An instance of the PREVIOUS action may still be running, and
      // `MultipleInstancesPolicy=IgnoreNew` means `/Run` against it is ignored
      // — silently, with rc 0 — so the action just registered would never
      // execute. Measured 2026-09-14 installing over a task from a build whose
      // action was the daemon itself: `Status: Running` (that daemon, from the
      // previous logon), no launch record written, and the console-window
      // daemon still serving after an install that reported success.
      //
      // Under the launcher action there is nothing to end — it exits in
      // milliseconds — so this is a no-op in the steady state and a migration
      // step exactly once. The daemon's own files are tmp+rename, so losing
      // the instance without a graceful `/shutdown` is safe; `daemon stop`
      // already ends the task the same way before it asks nicely.
      // The RAW task status, not `supervisorJobRunning`: the composed answer is
      // about the daemon (a `Ready` task with a stamped daemon reads `true`),
      // and what has to be ended here is a task INSTANCE.
      const hadRunningInstance = schtasksStatus({ kind: 'schtasks', label: TASK_NAME }) === true;
      if (hadRunningInstance) {
        try {
          endWindowsTask();
          log(`Ended the previous '${TASK_NAME}' instance so the newly registered action can start.`);
        } catch {
          log(`Warning: could not end the running '${TASK_NAME}' instance — the start below may be ignored.`);
        }
      }
      // Start it now so the user does not have to log out/in (the singleton
      // guard makes a double-start a safe no-op).
      try {
        runWindowsTask();
        log('Daemon started.');
      } catch {
        log('Task registered; immediate start failed — it will start on next logon.');
      }
      await convergeInstalledSupervision(detectSupervisor(), postureArgs);
      await refreshClaudeHooks({ statusline: statuslinePolicyFromFlag(opts.statusline) });
      await refreshKiroHooks();
      // Install Codex lifecycle hooks for parity with the macOS install path.
      await refreshCodexHooks({ codexApprovals });
      // OpenCode observer plugin — standalone `opencode` runs report to the
      // daemon timeline the same way direct `codex` runs do.
      try {
        const { installOpenCodeHooksIfNeeded } = await import('@agentdeck/hooks');
        const result = installOpenCodeHooksIfNeeded();
        if (result.installed) {
          log('OpenCode observer plugin installed.');
        } else if (result.reason) {
          log(`OpenCode observer plugin skipped: ${result.reason}`);
        }
      } catch { /* hooks package not built yet — task install still succeeds */ }
      process.exit(0);
    }
    if (process.platform === 'linux') {
      if (!hasSystemctl()) {
        log('systemd --user is not available on this host.');
        log('Run the daemon manually with: agentdeck daemon start');
        log('(or add your own autostart entry).');
      } else {
        try {
          installUnit(postureArgs);
          startUnit();
          log(`systemd user unit '${SERVICE_NAME}' installed and started.`);
          await convergeInstalledSupervision(detectSupervisor(), postureArgs);
          log(`Unit file: ${getUnitPath()}`);
          if (process.env.AGENTDECK_DATA_DIR) {
            log(`Data dir: ${getDataDir()} (AGENTDECK_DATA_DIR persisted into the unit — re-run 'agentdeck daemon install' to change it)`);
          } else {
            log(`Data dir: ${getDataDir()}`);
          }
          log('For boot-without-login on a headless host, run once: loginctl enable-linger $USER');
        } catch (e) {
          const detail = (e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message;
          log('Failed to install the systemd user unit.');
          if (detail) log(detail);
          log('You can still run the daemon manually with: agentdeck daemon start');
          process.exit(1);
        }
      }
      await refreshClaudeHooks({ statusline: statuslinePolicyFromFlag(opts.statusline) });
      await refreshKiroHooks();
      // Install Codex + OpenCode hooks for parity with the macOS/Windows paths.
      await refreshCodexHooks({ codexApprovals });
      try {
        const { installOpenCodeHooksIfNeeded, opencodePluginPath } = await import('@agentdeck/hooks');
        const result = installOpenCodeHooksIfNeeded();
        if (result.installed) {
          log(`OpenCode observer plugin installed at ${opencodePluginPath()}`);
        } else if (result.reason) {
          log(`OpenCode observer plugin skipped: ${result.reason}`);
        }
      } catch { /* hooks package not built yet — install still succeeds */ }
      process.exit(0);
    }
    if (process.platform !== 'darwin') {
      log('LaunchAgent is macOS-only');
      process.exit(1);
    }
    for (const fd of openDaemonLogs(join(homedir(), '.agentdeck'), false)) closeSync(fd);
    const plist = buildPlist(postureArgs);
    writeFileSync(PLIST_PATH, plist, 'utf-8');
    log(`Wrote ${PLIST_PATH}`);
    try { execSync(`launchctl unload "${PLIST_PATH}" 2>/dev/null`); } catch {}
    execSync(`launchctl load "${PLIST_PATH}"`);
    log('LaunchAgent loaded. Daemon will auto-start on login.');
    await convergeInstalledSupervision(detectSupervisor(), postureArgs);
    await refreshClaudeHooks({ statusline: statuslinePolicyFromFlag(opts.statusline) });
    await refreshKiroHooks();
    // Install Codex lifecycle hooks parallel to the LaunchAgent install
    // so the daemon hub gets codex_* events as soon as Codex CLI runs.
    await refreshCodexHooks({ codexApprovals });
    // OpenCode observer plugin — standalone `opencode` runs report to the
    // daemon hub as opencode_* events, same pipeline as codex_*.
    try {
      const { installOpenCodeHooksIfNeeded, opencodePluginPath } = await import('@agentdeck/hooks');
      const result = installOpenCodeHooksIfNeeded();
      if (result.installed) {
        log(`OpenCode observer plugin installed at ${opencodePluginPath()}`);
      } else if (result.reason) {
        log(`OpenCode observer plugin skipped: ${result.reason}`);
      }
    } catch { /* hooks package not built yet — daemon install still succeeds */ }
  });

daemon
  .command('uninstall')
  .description('Remove daemon auto-start (LaunchAgent on macOS, Scheduled Task on Windows, systemd --user unit on Linux)')
  .action(async () => {
    if (process.platform === 'win32') {
      if (!taskExists()) {
        log(`Scheduled task '${TASK_NAME}' is not installed.`);
        process.exit(0);
      }
      // Graceful daemon shutdown first, then stop + delete the task.
      await stopDaemon(BRIDGE_WS_PORT);
      try { endWindowsTask(); } catch { /* not running */ }
      try {
        deleteWindowsTask();
        log(`Scheduled task '${TASK_NAME}' removed.`);
      } catch (e) {
        const detail = (e as { stderr?: Buffer }).stderr?.toString().trim() || (e as Error).message;
        log('Failed to remove the scheduled task.');
        if (detail) log(detail);
        process.exit(1);
      }
      process.exit(0);
    }
    if (process.platform === 'linux') {
      if (!unitExists()) {
        log(`systemd user unit '${SERVICE_NAME}' is not installed.`);
        process.exit(0);
      }
      // Graceful daemon shutdown first, then disable + remove the unit.
      await stopDaemon(BRIDGE_WS_PORT);
      disableUnit();
      log(`systemd user unit '${SERVICE_NAME}' removed.`);
      process.exit(0);
    }
    if (!existsSync(PLIST_PATH)) {
      log('LaunchAgent not installed');
      return;
    }
    try { execSync(`launchctl unload "${PLIST_PATH}" 2>/dev/null`); } catch {}
    unlinkSync(PLIST_PATH);
    log('LaunchAgent removed.');
  });

// ===== Session management =====

program
  .command('status')
  .description('Show all sessions and daemon status')
  .action(async () => {
    const { listActive } = await import('./session-registry.js');
    const sessions = listActive();
    if (sessions.length === 0) {
      log('No active sessions.');
      return;
    }
    log(`${sessions.length} active session(s):\n`);
    for (const s of sessions) {
      const type = s.agentType ?? 'unknown';
      const age = Math.round((Date.now() - new Date(s.startedAt).getTime()) / 1000);
      log(`  [${type}] :${s.port} — ${s.projectName} (PID ${s.pid}, ${age}s)`);
    }
  });

program
  .command('stop')
  .description('Stop a session or all sessions')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-a, --all', 'Stop all sessions')
  .action(async (opts) => {
    const port = parseInt(opts.port, 10);
    if (opts.all) {
      const { listActive } = await import('./session-registry.js');
      const sessions = listActive();
      for (const s of sessions) {
        try {
          const url = s.agentType === 'daemon'
            ? `http://127.0.0.1:${s.port}/shutdown`
            : `http://127.0.0.1:${s.port}/hooks/shutdown`;
          await fetch(url, { method: 'POST' });
          log(`Sent stop to :${s.port} (${s.projectName})`);
        } catch {
          log(`Failed to reach :${s.port}`);
        }
      }
    } else {
      try {
        const daemonPort = await isDaemonPort(port);
        const url = daemonPort
          ? `http://127.0.0.1:${port}/shutdown`
          : `http://127.0.0.1:${port}/hooks/shutdown`;
        await fetch(url, {
          method: 'POST',
          signal: AbortSignal.timeout(2000),
        });
        log(daemonPort ? 'Daemon shutdown signal sent' : 'Shutdown signal sent');
      } catch {
        log('Session is not running');
      }
    }
  });

// ===== Device commands =====

// Bench test for the playback half of the voice loop. The production path only
// speaks after a dictation arms a board and its session finishes a turn, which
// is no way to check whether a freshly flashed amplifier works.
program
  .command('speak <board> <text>')
  .description('Speak text on a board\'s speaker (voice playback bench test)')
  .option('-p, --port <port>', 'Bridge server port')
  .option('-l, --locale <bcp47>', 'TTS locale, e.g. ko-KR (default: settings voice.locale)')
  .option('-f, --force', 'Stream even if the board does not advertise audio_out')
  .action(async (board: string, text: string, opts) => {
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/voice/speak`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board, text, force: opts.force === true, locale: opts.locale }),
        // Synthesis plus paced playback: a 700-char reply runs well past a
        // minute at speech rate, and the daemon answers only once it is done.
        signal: AbortSignal.timeout(180_000),
      });
      const data = await res.json() as { spoke?: boolean; detail?: string; error?: string };
      if (data.error) {
        log(`✗ ${data.error}`);
        process.exitCode = 1;
        return;
      }
      log(data.spoke ? `✓ spoke on ${board} — ${data.detail}` : `✗ ${data.detail}`);
      if (!data.spoke) process.exitCode = 1;
    } catch (err) {
      log(`✗ daemon not reachable on port ${port}: ${String(err)}`);
      process.exitCode = 1;
    }
  });

program
  .command('devices')
  .description('Show connected devices (WebSocket, ESP32, Pixoo, Timebox, ADB)')
  .option('-p, --port <port>', 'Bridge server port')
  .action(async (opts) => {
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/devices`, {
        signal: AbortSignal.timeout(2000),
      });
      const data = await res.json() as { devices: Array<Record<string, any>> };
      const lines: string[] = ['Connected devices:'];
      let total = 0;

      for (const d of data.devices) {
        if (d.type === 'websocket' && d.count) {
          lines.push(`  WebSocket    ${d.count} client${d.count !== 1 ? 's' : ''}`);
          total += d.count;
        } else if ((d.type === 'esp32' || d.type === 'esp32_serial') && (d.count || d.connections)) {
          // Node daemon: { count, ports, devices }, Swift daemon: { connections: [{ port, connected, deviceInfo }] }
          const count = d.count ?? (d.connections as any[])?.filter((c: any) => c.connected).length ?? 0;
          const ports = d.ports ?? (d.connections as any[])?.map((c: any) => c.port) ?? [];
          // Per-device build identity, so a stale flash is distinguishable from the latest.
          const devices: any[] = d.devices ?? (d.connections as any[])?.filter((c: any) => c.connected).map((c: any) => ({ port: c.port, ...c.deviceInfo })) ?? [];
          if (count > 0) {
            if (devices.length) {
              lines.push(`  ESP32        ${count} serial`);
              for (const dev of devices) {
                const ver = dev.version ? ` v${dev.version}` : '';
                const hash = dev.buildHash ? ` (${dev.buildHash})` : '';
                const board = dev.board ?? 'esp32';
                const ota = dev.otaSupported === true
                  ? ` OTA ${formatBytes(dev.otaSlotSize)}`
                  : dev.otaReason ? ` OTA no:${dev.otaReason}` : '';
                const rssi = typeof dev.rssiDbm === 'number' ? ` rssi ${dev.rssiDbm}dBm` : '';
                lines.push(`                 ${board}${ver}${hash}${ota}${rssi} @ ${dev.port}`);
              }
            } else {
              const portInfo = ports.length ? ` (${ports.join(', ')})` : '';
              lines.push(`  ESP32        ${count} serial${portInfo}`);
            }
            total += count;
          }
        } else if (d.type === 'esp32-wifi') {
          const devices: any[] = (d.devices ?? []) as any[];
          if (devices.length) {
            lines.push(`  ESP32 WiFi   ${devices.length} client${devices.length !== 1 ? 's' : ''}`);
            for (const dev of devices) {
              const ver = dev.version ? ` v${dev.version}` : '';
              const hash = dev.buildHash ? ` (${dev.buildHash})` : '';
              const board = dev.board ?? 'esp32';
              const product = dev.productId ? ` ${dev.productId}/${dev.updateChannel ?? '?'}` : '';
              const ota = dev.otaSupported === true
                ? ` OTA ${formatBytes(dev.otaSlotSize)}`
                : dev.otaReason ? ` OTA no:${dev.otaReason}` : '';
              const stale = dev.stale ? ' stale' : '';
              // Single-path: a board also live on USB serial is driven over
              // serial; its WiFi link is a hot standby (no duplicate traffic).
              const transport = dev.serialActive ? ' [serial-active · wifi standby]' : '';
              const rssi = typeof dev.rssiDbm === 'number' ? ` rssi ${dev.rssiDbm}dBm` : '';
              lines.push(`                 ${board}${ver}${hash}${product}${ota}${rssi}${stale}${transport} @ ${dev.ip ?? 'wifi'}`);
            }
            total += devices.length;
          }
        } else if (d.type === 'card-feed') {
          // Pull-sync (M6) clients. A battery board is asleep almost always, so
          // "last pull + observed interval" is its liveness — not a socket. The
          // interval vs. the advertised cadence is the timer-wake evidence.
          const clients: any[] = (d.clients ?? []) as any[];
          if (clients.length) {
            lines.push(`  Card feed    ${clients.length} pull client${clients.length !== 1 ? 's' : ''}`);
            for (const c of clients) {
              const who = c.board ? `${c.board} @ ${c.client}` : c.client;
              const product = c.productId
                ? ` ${c.productId}${c.clientVersion ? ` v${c.clientVersion}` : ''}`
                : '';
              const ago = `${Math.round((Date.now() - c.lastPullAt) / 1000)}s ago`;
              const cadence = c.lastIntervalSec !== undefined
                ? `, last gap ${c.lastIntervalSec}s vs ${c.lastNextPullSec}s asked`
                : '';
              const honoured = c.pulls > 1
                ? ` [${c.cadenceHonouredCount}/${c.pulls - 1} on cadence]`
                : '';
              lines.push(`                 ${who}${product} — ${c.pulls} pull${c.pulls !== 1 ? 's' : ''}, last ${ago}${cadence}${honoured}`);
            }
          }
        } else if (d.type === 'pixoo') {
          // Node daemon: { details: [...] }, Swift daemon: { deviceIps: [...] }
          if (d.details) {
            for (const px of d.details as any[]) {
              if (px.backedOff) {
                const mins = Math.ceil(px.nextProbeMs / 60_000);
                lines.push(`  Pixoo64      ${px.ip} (${px.name}) \u26A0 backed off (next probe ${mins}m)`);
              } else {
                const ago = px.lastPushAgo >= 0 ? `${Math.round(px.lastPushAgo / 1000)}s ago` : 'no push yet';
                lines.push(`  Pixoo64      ${px.ip} (${px.name}) \u2713 ${ago}`);
              }
              total++;
            }
          } else if (d.deviceIps) {
            for (const ip of d.deviceIps as string[]) {
              const err = d.lastPushError ? ` \u26A0 ${d.lastPushError}` : ' \u2713';
              lines.push(`  Pixoo64      ${ip}${err}`);
              total++;
            }
          }
        } else if (d.type === 'timebox') {
          // Node daemon: { devices: [{address, name, brightness}] }, Swift
          // daemon: { configuredDeviceCount, connected, deviceName, statusReason }.
          if (Array.isArray(d.devices)) {
            for (const tb of d.devices as any[]) {
              const brightnessInfo = tb.brightness !== undefined ? ` brightness=${tb.brightness}%` : '';
              lines.push(`  Timebox     ${tb.address} (${tb.name || 'Timebox Mini Light'})${brightnessInfo}`);
              total++;
            }
          } else if ((d.configuredDeviceCount ?? 0) > 0) {
            const status = d.connected ? '✓' : `⚠ ${d.statusReason ?? 'not connected'}`;
            lines.push(`  Timebox      ${d.deviceName ?? 'Timebox Mini'} ${status}`);
            total++;
          }
        } else if (d.type === 'idotmatrix') {
          // Node daemon: { devices: [{address, name}] }, Swift daemon:
          // { configuredDeviceCount, connected, deviceName, statusReason }.
          if (Array.isArray(d.devices)) {
            for (const dm of d.devices as any[]) {
              lines.push(`  iDotMatrix   ${dm.address} (${dm.name || 'iDotMatrix'})`);
              total++;
            }
          } else if ((d.configuredDeviceCount ?? 0) > 0) {
            const status = d.connected ? '✓' : `⚠ ${d.statusReason ?? 'not connected'}`;
            lines.push(`  iDotMatrix   ${d.deviceName ?? 'iDotMatrix'} ${status}`);
            total++;
          }
        } else if (d.type === 'tui') {
          for (const t of (d.devices ?? []) as any[]) {
            lines.push(`  TUI          ${t.name ?? 'terminal'} (agentdeck dashboard)`);
            total++;
          }
        } else if (d.type === 'adb') {
          const count = d.count ?? (d.devices as any[])?.length ?? 0;
          if (count > 0) {
            lines.push(`  ADB          ${count} USB device${count !== 1 ? 's' : ''}`);
            total += count;
          }
        } else if (d.type === 'd200h' && d.connected) {
          lines.push(`  D200H        Ulanzi Studio connected (via WebSocket)`);
          total++;
        }
      }

      if (total === 0) {
        log('No devices connected.');
      } else {
        lines.push('');
        lines.push(`Total: ${total} device connection${total !== 1 ? 's' : ''}`);
        log(lines.join('\n'));
      }
    } catch {
      const { loadPixooDevices } = await import('./pixoo/pixoo-settings.js');
      const { loadTimeboxDevices } = await import('./timebox/timebox-settings.js');
      const pixoo = loadPixooDevices();
      const timebox = loadTimeboxDevices();
      if (pixoo.length > 0 || timebox.length > 0) {
        log('Bridge is not running.\nConfigured devices:');
        for (const d of pixoo) {
          log(`  Pixoo64     ${d.ip} (${d.name || 'Pixoo64'})`);
        }
        for (const d of timebox) {
          const brightnessInfo = d.brightness !== undefined ? ` brightness=${d.brightness}%` : '';
          log(`  Timebox     ${d.address} (${d.name || 'Timebox Mini Light'})${brightnessInfo}`);
        }
      } else {
        log('Bridge is not running.');
      }
    }
  });

program
  .command('esp32-ota <target>')
  .description('Upload built ESP32 firmware to a WiFi-connected AgentDeck ESP32')
  .option('-p, --port <port>', 'Daemon port')
  .option('-e, --env <env>', 'PlatformIO environment for default firmware path')
  .option('-f, --firmware <path>', 'Firmware .bin path')
  .option('--build', 'Build the PlatformIO environment before upload')
  .option('--stage', 'Stage for pull OTA: the board installs it on its next feed pull (no live WS needed)')
  .option('--manifest <path>', 'Integration manifest used to resolve the exact pull-OTA identity')
  .option('--product-id <id>', 'Surface productId for pull-OTA isolation')
  .option('--update-channel <channel>', 'Surface update channel for pull-OTA isolation')
  .action(async (target, opts) => {
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);

    const env = opts.env || ESP32_OTA_BY_TARGET[target]?.env || target;
    const warning = esp32HostedWarning(target) ?? esp32HostedWarning(env);
    if (warning) log(`Warning: ${warning}`);
    if (opts.build) {
      const pio = platformioBin();
      log(`Building ${env} with ${pio}...`);
      execFileSync(pio, ['run', '-e', env], {
        cwd: join(projectRootPath(), 'esp32'),
        stdio: 'inherit',
        windowsHide: true,
      });
    }

    // Send the canonical board string, not the raw alias — the daemon matches
    // `target` against device_info.board, so `ttgo` must become `ttgo_t_display`.
    const daemonTarget = resolveEsp32OtaDaemonTarget(target);
    const firmwarePath = resolveEsp32FirmwarePath(target, opts.env, opts.firmware);
    if (opts.stage) {
      let otaIdentity: CliOtaIdentity | undefined;
      if (opts.manifest) {
        otaIdentity = resolveOtaIdentityFromManifest(
          realpathSync(opts.manifest), daemonTarget, opts.productId, opts.updateChannel,
        );
      } else if (opts.productId || opts.updateChannel) {
        if (!opts.productId || !opts.updateChannel) {
          throw new Error('--product-id and --update-channel are required together (or use --manifest)');
        }
        otaIdentity = { productId: opts.productId, board: daemonTarget, updateChannel: opts.updateChannel };
      }
      if (!otaIdentity && (daemonTarget === 'xteink_x3' || daemonTarget === 'xteink_x4')) {
        throw new Error('XTeink pull OTA requires --manifest, or both --product-id and --update-channel');
      }
      // Pull-OTA staging: for wake-sync-sleep boards (XTeink X3/X4) that never
      // hold a live WS. The daemon adverts the build on the board's feed pulls;
      // the board downloads + flashes itself on its next wake.
      let { statusCode, body } = await postLocalOperatorJSON<Record<string, any>>(
        port, '/esp32/ota',
        { target: daemonTarget, firmwarePath, stage: true, ...(otaIdentity ?? {}) },
        30_000,
      );
      if (body.ok === false && String(body.error ?? '').startsWith('firmware_unreadable')) {
        // The App Store daemon cannot reopen an arbitrary CLI path. Preserve
        // the stage bit and exact product namespace when retrying inline — the
        // live-OTA retry below is a different operation and must not consume a
        // pull-stage request by accident.
        log('Daemon cannot read the firmware path (sandbox) — resending stage inline...');
        const { readFileSync } = await import('fs');
        const firmwareB64 = readFileSync(firmwarePath).toString('base64');
        ({ statusCode, body } = await postLocalOperatorJSON<Record<string, any>>(
          port, '/esp32/ota',
          inlineOtaPayload(daemonTarget, firmwareB64, { stage: true, identity: otaIdentity }),
          30_000,
        ));
      }
      if (statusCode < 200 || statusCode >= 300 || body.ok === false) {
        throw new Error(String(body.error ?? `HTTP ${statusCode}`));
      }
      log(`Staged for ${body.board}: ${formatBytes(body.bytes)} md5=${body.md5}`);
      if (body.pullSeen === false) {
        // "Staged" is a promise the board has to keep, and only a board that
        // pulls the feed can keep it. Boards in this repo's esp32/ tree hold a
        // live WebSocket and never pull, so a stage for one is a reservation
        // nothing will ever collect — reported as success, which is how a board
        // sat a full release behind while its OTA looked handled.
        log(`WARNING: this daemon has seen no feed pull from ${body.board} since it started.`);
        log('  Only pull-sync boards (XTeink X3/X4/M6) fetch staged firmware. A board that');
        log('  holds a live WS never asks for it, so this stage may never install.');
        log('  Check `agentdeck devices` (card-feed clients); otherwise flash over USB serial.');
        log('  Verify with the board\'s reported buildHash, never with this message.');
        return;
      }
      log('The board installs it on its next feed pull (battery cadence: typically within 15-60 min).');
      return;
    }
    log(`Uploading ${firmwarePath} to ${daemonTarget} via daemon :${port}...`);
    let { statusCode, body } = await postLocalOperatorJSON<Record<string, any>>(
      port, '/esp32/ota',
      { target: daemonTarget, firmwarePath },
      15 * 60_000,
    );
    if (body.ok === false && String(body.error ?? '').startsWith('firmware_unreadable')) {
      // Sandboxed Swift daemon can't read files outside its container —
      // resend with the image inlined instead of failing over to a manual
      // daemon swap.
      log('Daemon cannot read the firmware path (sandbox) — resending inline...');
      const { readFileSync } = await import('fs');
      const firmwareB64 = readFileSync(firmwarePath).toString('base64');
      ({ statusCode, body } = await postLocalOperatorJSON<Record<string, any>>(
        port, '/esp32/ota',
        inlineOtaPayload(daemonTarget, firmwareB64),
        15 * 60_000,
      ));
    }
    if (statusCode < 200 || statusCode >= 300 || body.ok === false) {
      throw new Error(String(body.error ?? `HTTP ${statusCode}`));
    }
    log(`OTA complete: ${body.board ?? target} ${formatBytes(body.bytes)} in ${body.chunks} chunks`);
  });

// ===== `agentdeck esp32 …` =====
//
// A SUBCOMMAND GROUP on purpose. `esp32 flash` is the first member; making it a
// group now means `esp32 ota` can later become the canonical spelling of the
// existing top-level `esp32-ota` without a second rename. `esp32-ota` is
// untouched in this change.
const esp32Cmd = program.command('esp32').description('ESP32 firmware and device commands');

esp32Cmd
  .command('orientation <target> <layout>')
  .description('Switch a T-Display-S3-Pro between portrait Pocket and the landscape strip (auto|portrait|landscape; persisted, board restarts)')
  .option('-p, --port <port>', 'Daemon port')
  .action(async (target: string, layout: string, opts: { port?: string }) => {
    const { parseEsp32Layout } = await import('./esp32-orientation.js');
    const parsed = parseEsp32Layout(layout);
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);
    const { statusCode, body } = await postLocalOperatorJSON<Record<string, unknown>>(
      port, '/esp32/orientation', { target, layout: parsed }, 10_000,
    );
    if (statusCode !== 200 || body.ok !== true) {
      console.error(`Orientation request failed (${statusCode}): ${String(body.error ?? 'unknown error')}`);
      process.exit(1);
    }
    log(`Sent layout "${parsed}" to ${target} via ${String(body.transport)} (${String(body.via)}). `
      + 'The board restarts when its layout changes; device_info reports layout/layoutSetting afterwards.');
  });

esp32Cmd
  .command('flash <board>')
  .description('Install AgentDeck firmware on an ESP32 over USB serial')
  .option('-p, --port <path>', 'Serial port (auto-detected when only one candidate is present)')
  .option('-f, --firmware <path>', 'Write this .bin instead of downloading a release image')
  .option('--tag <tag>', 'Release tag to take firmware from (default: this checkout, else newest)')
  .option('--baud <n>', 'Override the board\'s upload baud')
  .option('--erase', 'Erase the whole flash first (clears saved WiFi and pairing token)')
  .option('--offline', 'Fail rather than reach the network')
  .option('--no-suspend', 'Do not ask the daemon to release its serial ports')
  .option('--daemon-port <port>', 'Daemon port for the suspend/resume calls')
  .action(async (target, opts) => {
    // Errors are reported, not thrown: every failure here is a thing the user
    // can act on (wrong board, port held, no firmware for this tag) and a raw
    // Node stack trace buries the sentence that says which.
    try {
      await runEsp32Flash(target, opts);
    } catch (err) {
      log(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
  });

async function runEsp32Flash(target: string, opts: Record<string, any>): Promise<void> {
    const {
      resolveFlashBoard, resolveFirmware, flashBoard, scanPortHolders, classifyHolders, scanTcpListener,
      sweepAndSuspendDaemons,
      readDeviceIdentity, SERIAL_PROBE_UNAVAILABLE,
    } = await import('./esp32-flash.js');
    const { listCandidatePorts, loadSerialPort } = await import('./esp32-flash-transport.js');

    const board = resolveFlashBoard(target);
    const warning = esp32HostedWarning(board.id);
    if (warning) log(`Warning: ${warning}`);
    log(`Board: ${board.name} (${board.id}) — ${board.chipFamily}, ${board.flashSize}`);

    // Validate the numeric options BEFORE anything else. `parseInt('abc')` is
    // NaN, and `NaN ?? board.uploadBaud` keeps the NaN (?? only falls through on
    // null/undefined) — which reaches `changeBaud()` and puts the chip at an
    // undefined rate. A wrong --daemon-port is milder but silent: the URL throws,
    // callDaemon swallows it, and the flash proceeds UNSUSPENDED while printing
    // "No daemon answered".
    const positiveInt = (raw: unknown, flag: string): number | undefined => {
      if (raw == null) return undefined;
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`${flag} must be a positive integer, got "${raw}"`);
      return n;
    };
    const flashBaud = positiveInt(opts.baud, '--baud');
    const daemonPortOpt = positiveInt(opts.daemonPort, '--daemon-port');

    // --- resolve the image BEFORE touching hardware. A download that fails
    // after the daemon has been stood down leaves the machine in a worse state
    // than it started, for no gain.
    const checkoutConfig = (() => {
      try {
        return readFileSync(join(projectRootPath(), 'esp32', 'src', 'config.h'), 'utf8');
      } catch {
        return undefined; // installed from npm, not a checkout
      }
    })();
    const fw = await resolveFirmware(board, {
      tag: opts.tag,
      firmwarePath: opts.firmware,
      offline: opts.offline,
      checkoutConfigH: checkoutConfig,
      log,
    });
    log(`Firmware: ${fw.tag} · ${formatBytes(fw.image.length)} (${fw.source})`);

    // --- pick a port
    const SerialPort = await loadSerialPort();
    if (!SerialPort) {
      throw new Error(
        'serialport is not installed (optional native dependency).\n'
        + '  Reinstall with:  npx @agentdeck/setup\n'
        + '  or flash from a browser: https://puritysb.github.io/AgentDeck/flash/',
      );
    }
    const candidates = await listCandidatePorts();
    let portPath: string;
    if (opts.port) {
      portPath = opts.port;
    } else if (candidates.length === 1) {
      portPath = candidates[0].path;
      log(`Port: ${portPath} (only candidate)`);
    } else {
      // Never guess. There is no VID/PID → board mapping in this repo (identity
      // comes from the firmware's own device_info), and picking one of several
      // usbmodem nodes is exactly the mistake flash.sh refuses to make.
      throw new Error(
        candidates.length === 0
          ? 'No candidate serial ports found. Plug the board in'
            + (board.nativeUsb
              ? ', and enter download mode (hold BOOT, tap RST, release BOOT) — the download-mode port has a DIFFERENT name.'
              : '.')
          : `Several candidate ports — pass -p:\n${candidates.map((c) => `  ${c.path}${c.manufacturer ? `  (${c.manufacturer})` : ''}`).join('\n')}`,
      );
    }

    // --- who holds it? The lease below covers the Node daemon, including a
    // respawn. It cannot cover the sandboxed Swift daemon (which cannot read
    // ~/.agentdeck) or anything else, so look before asking.
    const scan = await scanPortHolders(portPath);
    if (!scan.known) {
      // "Could not look" is not "nothing is holding it". The lease covers the
      // Node daemon including a respawn, but NOT the sandboxed macOS app, and
      // this check is the only thing that would have caught it — so say the
      // check did not run rather than implying it passed.
      log(`WARNING: could not check who holds ${portPath} — ${scan.reason}.`);
      log('  Quit the AgentDeck app and stop any serial monitor before continuing.');
    }
    const { ours, foreign } = classifyHolders(scan.known ? scan.holders : []);
    if (foreign.length > 0) {
      throw new Error(
        `${portPath} is held by ${foreign.map((h) => `${h.command}(${h.pid})`).join(', ')}.\n`
        + '  AgentDeck will not take a port from a process it does not own. Close it and retry.',
      );
    }

    const resolvedDaemonPort = await (async () => {
      if (daemonPortOpt != null) return daemonPortOpt;
      const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
      const info = readDaemonInfo();
      return info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT;
    })();

    // A generous lease: a 16MB erase plus a 2MB write at 115200 is minutes, and
    // the lease expiring mid-write would hand the port back to the daemon.
    const leaseSeconds = opts.erase ? 900 : 420;

    // Suspend EVERY AgentDeck daemon in the port window via the shared sweep —
    // policy and the #327 truth table live in esp32-flash.ts (unit-pinned
    // there): silence from an AgentDeck listener refuses the flash, a session
    // bridge's 404 does not.
    const callDaemonOn = async (
      port: number, path: string, body: unknown,
    ): Promise<{ ok: boolean; statusCode: number | null; errCode: string | null }> => {
      try {
        const { statusCode } = await postLocalOperatorJSON<Record<string, unknown>>(
          port, path, body, 10_000,
        );
        return { ok: statusCode >= 200 && statusCode < 300, statusCode, errCode: null };
      } catch (err) {
        return { ok: false, statusCode: null, errCode: (err as { code?: string }).code ?? null };
      }
    };

    const sweepPorts = [...new Set<number>([
      resolvedDaemonPort,
      ...Array.from({ length: 20 }, (_, i) => 9120 + i),
    ])];

    let suspendedPorts: number[] = [];
    if (opts.suspend !== false) {
      const { probeDaemonHealth } = await import('./session-registry.js');
      const sweep = await sweepAndSuspendDaemons(sweepPorts, leaseSeconds, {
        postSuspend: (port) => callDaemonOn(port, '/esp32/serial/suspend', {
          seconds: leaseSeconds, reason: 'agentdeck esp32 flash', pid: process.pid, board: board.id,
        }),
        probeDaemonHealth,
        scanTcpListener,
      });
      suspendedPorts = sweep.suspendedPorts;
      for (const notice of sweep.notices) log(notice);
      if (sweep.refuse) throw new Error(sweep.refuse);
      if (ours.length > 0 && suspendedPorts.length === 0) {
        log(`WARNING: ${portPath} is held by ${ours.map((h) => `${h.command}(${h.pid})`).join(', ')}`
          + ' and no daemon answered the suspend call. If this is the macOS app, quit it.');
      }
    }

    try {
      let lastPct = -1;
      const outcome = await flashBoard(
        board,
        portPath,
        fw.image,
        fw.entry ?? { flashMode: board.flashMode, flashFreq: board.flashFreq, flashSize: board.flashSize },
        {
          eraseAll: Boolean(opts.erase),
          baud: flashBaud,
          // Only a manifest-sourced image has a geometry that can DISAGREE with
          // the board spec; a hand-supplied --firmware has none.
          imageIsFromManifest: fw.entry !== undefined,
        },
        {
          onPhase: (ph) => log(`  ${ph}…`),
          onProgress: (w, total) => {
            const pct = total ? Math.floor((w / total) * 100) : 0;
            if (pct >= lastPct + 10) { lastPct = pct; log(`  writing ${pct}%`); }
          },
        },
      );
      log(`Wrote ${formatBytes(outcome.bytes)} in ${(outcome.elapsedMs / 1000).toFixed(1)}s`
        + ` — ${outcome.chip}, MAC ${outcome.mac}. MD5 verified.`);

      // --- prove it BOOTS, not just that the bytes landed. MD5 passes on an
      // image with a wrong flash-size header that then bootloops.
      if (SERIAL_PROBE_UNAVAILABLE.has(board.id)) {
        log(`${board.id} cannot answer a serial probe (its CH340 TX is broken in hardware).`);
        log('  Verify by what the matrix shows and by the board joining WiFi: `agentdeck devices`.');
      } else {
        log('Waiting for the board to introduce itself…');
        const id = await readDeviceIdentity(portPath);
        if (!id) {
          // NOT a failure signal, and it must not read like one. esptool-js's
          // hard reset is a RELEASE with no ASSERT (reset.js HardReset: it only
          // does `sleep(100); setRTS(false)`), so on boards whose adapter does
          // not leave EN asserted after the write it is a no-op and the chip is
          // left parked in the flasher stub rather than booted. Measured on
          // 86box 2026-08-22: silent for 200s with exclusive port access after
          // every one of four writes, then up in 2.0s once `esptool --after
          // hard-reset` pulsed EN for real. The bytes are correct either way —
          // MD5 already proved that against the chip.
          log('Flash complete. The board has not restarted itself — power-cycle it.');
          log('  Some adapters are not reset by the flasher; this is expected, not a failed write.');
          log('  After replugging, confirm with `agentdeck devices`.');
        } else if (id.board && id.board !== board.id) {
          log(`WARNING: the board reports itself as "${id.board}", not "${board.id}".`);
        } else {
          log(`Running: ${id.board ?? board.id} ${id.version ?? '?'}${id.buildHash ? ` (${id.buildHash})` : ''}`);
        }
      }
    } finally {
      // ALWAYS, including on a thrown preflight refusal or a killed write. The
      // lease also expires on its own, so this is the fast path, not the only
      // one — and every daemon the sweep suspended gets its resume, not just
      // the registry's.
      if (suspendedPorts.length > 0) {
        const resumed: number[] = [];
        const failed: number[] = [];
        for (const port of suspendedPorts) {
          const r = await callDaemonOn(port, '/esp32/serial/resume', {});
          (r.ok ? resumed : failed).push(port);
        }
        if (resumed.length > 0) log(`Daemon serial resumed on :${resumed.join(', :')}.`);
        if (failed.length > 0) {
          log(`Daemon on :${failed.join(', :')} did not resume; the lease expires on its own in ≤${leaseSeconds}s.`);
        }
      }
    }
}

program
  .command('qr')
  .description('Show pairing URL and QR code')
  .option('-p, --port <port>', 'Bridge server port (auto-detects from running sessions)')
  .action(async (opts) => {
    const { getOrCreateToken, getWsUrl } = await import('./auth.js');
    const { listActive } = await import('./session-registry.js');

    let port: number;
    if (opts.port) {
      port = parseInt(opts.port, 10);
    } else {
      const sessions = listActive();
      if (sessions.length > 0) {
        port = sessions[0].port;
        if (sessions.length > 1) {
          log(`Multiple sessions running. Using port ${port} (${sessions[0].projectName}).`);
        }
      } else {
        port = BRIDGE_WS_PORT;
      }
    }

    getOrCreateToken();
    await warnIfLoopbackPosture(port);
    const url = getWsUrl(port);
    log(`\nPairing URL:\n  ${url}\n`);

    try {
      const { default: QRCode } = await import('qrcode');
      const text = await (QRCode as any).toString(url, { type: 'terminal', small: true });
      log(text);
    } catch {
      // qrcode not available
    }
  });


program
  .command('pair')
  .description('Pair a device with a one-time code (no camera or USB needed)')
  .option('-p, --port <port>', 'Daemon port (auto-detected)')
  .option('-t, --ttl <seconds>', 'How long the window stays open')
  .option('-n, --devices <count>', 'How many devices this window may pair', '1')
  .option(
    '--adopt <ip...>',
    'Re-arm ESP32 board(s) at these IPs over WiFi — no cable. Read the address off the daemon\'s "Rejected <ip> (esp32)" line',
  )
  .action(async (opts) => {
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const { formatPairingCode, getLanIp, PAIRING_WINDOW_MS, PAIRING_MAX_FAILED_ATTEMPTS } =
      await import('@agentdeck/shared');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);

    const ttlMs = opts.ttl != null ? Math.round(parseFloat(opts.ttl) * 1000) : PAIRING_WINDOW_MS;
    const redemptions = parseInt(opts.devices, 10) || 1;

    const adoptEsp32Ips: string[] = Array.isArray(opts.adopt)
      ? opts.adopt
      : (typeof opts.adopt === 'string' ? [opts.adopt] : []);

    // A pairing window against a loopback-only daemon can never be redeemed:
    // the peer it is meant for cannot open a socket to this host at all.
    await warnIfLoopbackPosture(port);
    type Redemption = { at: number; ip: string; name: string; kind: string };
    type Status = {
      open: boolean; secondsRemaining: number; attemptsRemaining: number;
      redemptionsRemaining: number; redemptions: Redemption[]; failures: Array<{ at: number; ip: string }>;
      adoptEsp32Pending?: string[];
    };

    let opened: { code: string; expiresAt: number; redemptions: number; adoptEsp32Ips?: string[] };
    try {
      const res = await fetchLocalOperator(port, '/pair/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttlMs, redemptions, adoptEsp32Ips }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`daemon answered ${res.status}`);
      opened = await res.json() as typeof opened;
    } catch (err) {
      console.error(`Could not reach the daemon on port ${port}: ${err instanceof Error ? err.message : String(err)}`);
      console.error('Start it with "agentdeck daemon start", then try again.');
      process.exitCode = 1;
      return;
    }

    const lanIp = getLanIp();
    log('');
    log(`  Pairing code:  ${formatPairingCode(opened.code)}`);
    log('');
    log(`  On the device: Settings → Connection → "Pair with code", enter it there.`);
    log(`  The device finds this Mac itself (${lanIp}:${port}) — no cable, no QR scan.`);
    log('');
    log(`  Valid for ${Math.round((opened.expiresAt - Date.now()) / 1000)}s, `
      + `${opened.redemptions} device(s), ${PAIRING_MAX_FAILED_ATTEMPTS} wrong tries.`);
    if (opened.adoptEsp32Ips?.length) {
      log('');
      log(`  Also re-arming ESP32 board(s) at ${opened.adoptEsp32Ips.join(', ')} —`);
      log('  they need no code; the credential is pushed on their next connect.');
    }
    log('');

    // Watch the window until it closes, so the operator sees who paired — and
    // sees a wrong code as it happens, which is the point of a short window
    // somebody is standing in front of.
    const seenRedemptions = new Set<string>();
    let seenFailures = 0;
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      let status: Status;
      try {
        const res = await fetchLocalOperator(port, '/pair/status', { signal: AbortSignal.timeout(2000) });
        status = await res.json() as Status;
      } catch {
        console.error('Lost contact with the daemon — the pairing window is no longer being watched.');
        process.exitCode = 1;
        return;
      }
      for (const r of status.redemptions) {
        const key = `${r.at}:${r.ip}`;
        if (seenRedemptions.has(key)) continue;
        seenRedemptions.add(key);
        log(`  ✓ Paired  ${r.name} (${r.kind}) at ${r.ip}`);
      }
      for (const f of status.failures.slice(seenFailures)) {
        log(`  ✗ Wrong code from ${f.ip} — ${status.attemptsRemaining} attempt(s) left`);
      }
      seenFailures = status.failures.length;

      if (!status.open) {
        log('');
        log(seenRedemptions.size > 0
          ? `Pairing window closed. ${seenRedemptions.size} device(s) paired.`
          : 'Pairing window closed with nothing paired. Run "agentdeck pair" again to retry.');
        return;
      }
    }
  });

program
  .command('token')
  .description('Show the local pairing token or rotate the active daemon token')
  .argument('[action]', "'show' (default) prints the token; 'rotate' replaces it", 'show')
  .action(async (action: string) => {
    const { getOrCreateToken } = await import('./auth.js');
    if (action === 'rotate') {
      try {
        const { rotateActivePairingToken } = await import('./pairing-rotation.js');
        await rotateActivePairingToken();
      } catch (error) {
        console.error(error instanceof Error ? error.message : 'Pairing rotation was not confirmed');
        process.exitCode = 1;
        return;
      }
      log('Active daemon pairing token rotated; its previous tokens are retired.');
      log('All paired clients must re-pair: rescan the QR on companion apps (agentdeck qr),');
      log('re-provision WiFi ESP32 boards (they re-provision automatically over USB serial),');
      log('and update AGENTDECK_DAEMON_TOKEN on any remote workers.');
      log('Global revocation is incomplete: offline, unreachable or older daemons may still accept previous tokens.');
      log('Updated local peers adopt this retirement on their next health check. Confirm each host separately.');
    } else if (action === 'show') {
      log(getOrCreateToken());
      log('(Anyone with this token can control your sessions over the LAN — treat it like a password.)');
    } else {
      console.error(`Unknown action '${action}' — use 'show' or 'rotate'.`);
      process.exitCode = 1;
    }
  });

program
  .command('inject-test')
  .description('Test observed-answer injection into a terminal or app (tuning aid)')
  .option('--tty <tty>', 'Controlling terminal, e.g. ttys007 (use with --pid outside tmux)')
  .option('--app <name>', 'Hosting app for GUI sessions, e.g. Claude / ChatGPT')
  .option('--pid <pid>', 'Agent process id — identifies the cmux surface or iTerm2/Terminal.app host')
  .option('--label <label>', 'Option label — app hosts press the matching button first')
  .option('-i, --index <n>', 'Zero-based option index (Down presses)', '0')
  .option('--text <text>', 'Type this text and submit it, instead of picking an option')
  .action(async (opts) => {
    if (!opts.tty && !opts.app) {
      console.error('Give --tty <ttysNNN> --pid <agent-pid> or --app <Name>. Find the tty and PID with:');
      console.error("  ps -eo pid=,tty=,command= | grep -E ' claude| codex'");
      console.error('The PID identifies cmux or the iTerm2/Terminal.app host; tmux can match by tty alone.');
      process.exit(1);
    }
    const { injectObservedSelection, injectObservedText } =
      await import('./observed-inject.js');
    const index = parseInt(opts.index, 10) || 0;
    const pid = opts.pid ? parseInt(opts.pid, 10) || undefined : undefined;
    // --text exercises the dictation path (voice → prompt), which submits a
    // whole line; without it only the option-picking path was testable, and
    // "the text arrived but nothing was submitted" had no repro.
    const result = opts.text
      ? await injectObservedText({ tty: opts.tty, appName: opts.app, pid }, opts.text)
      : await injectObservedSelection(
        { tty: opts.tty, appName: opts.app, pid, label: opts.label }, index,
      );
    if (result.ok) {
      console.log(opts.text
        ? `Delivered via ${result.via} (text).`
        : `Delivered via ${result.via} (index ${index}).`);
    } else {
      console.error(`Not delivered: ${result.reason}`);
      process.exit(2);
    }
  });

program
  .command('diag [target]')
  .description('Generate a diagnostic dump, or focused agent/native/connection diagnostics')
  .option('-p, --port <port>', 'Bridge server port', String(BRIDGE_WS_PORT))
  .option('-a, --analyze', 'Run AI analysis on the dump')
  .option('-t, --tail <lines>', 'Number of journal entries', '200')
  .option('--json', 'Print target diagnostics as machine-readable JSON')
  .action(async (target, opts, command) => {
    if (target) {
      if (target !== 'kiro' && target !== 'agents' && target !== 'native' && target !== 'connection') {
        log(`Unknown diagnostic target: ${target}. Supported targets: agents, kiro, native, connection`);
        process.exitCode = 1;
        return;
      }
      if (opts.analyze) {
        log('`--analyze` is only available for the general daemon diagnostic dump.');
        process.exitCode = 1;
        return;
      }
      if (target === 'connection') {
        const { collectConnectionDiagnostic, formatConnectionDiagnostic } = await import('./connection-diagnostics.js');
        const port = command.getOptionValueSource('port') === 'cli' ? Number(opts.port) : undefined;
        if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
          log('Port must be an integer from 1 to 65535');
          process.exitCode = 1;
          return;
        }
        const report = await collectConnectionDiagnostic({ port });
        process.stdout.write(`${opts.json ? JSON.stringify(report, null, 2) : formatConnectionDiagnostic(report)}\n`);
        if (!report.ok) process.exitCode = 1;
        return;
      }
      if (target === 'agents') {
        const { collectAgentCliDiagnosticReport, formatAgentCliDiagnosticReport } =
          await import('./agent-cli-diagnostics.js');
        const report = collectAgentCliDiagnosticReport();
        process.stdout.write(`${opts.json ? JSON.stringify(report, null, 2) : formatAgentCliDiagnosticReport(report)}\n`);
        return;
      }
      if (target === 'native') {
        const {
          collectNativeDependencyDiagnostic,
          formatNativeDependencyDiagnosticReport,
        } = await import('./native-dependency-diagnostics.js');
        const report = collectNativeDependencyDiagnostic();
        process.stdout.write(
          `${opts.json ? JSON.stringify(report, null, 2) : formatNativeDependencyDiagnosticReport(report)}\n`,
        );
        if (!report.ok) process.exitCode = 1;
        return;
      }
      const { collectKiroDiagnosticReport, formatKiroDiagnosticReport } = await import('./kiro-diagnostics.js');
      const report = await collectKiroDiagnosticReport();
      process.stdout.write(`${opts.json ? JSON.stringify(report, null, 2) : formatKiroDiagnosticReport(report)}\n`);
      return;
    }

    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = info?.httpPort ?? info?.port ?? findDaemonPort() ?? parseInt(opts.port, 10);
    const tail = parseInt(opts.tail, 10);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/diag?tail=${tail}`);
      if (!res.ok) {
        log(`Diag endpoint error: ${res.status} ${res.statusText}`);
        process.exit(1);
      }
      const dump = await res.json() as import('./diag-analyzer.js').DiagDump;
      const { saveDiagDump, analyzeDump } = await import('./diag-analyzer.js');
      const dumpPath = saveDiagDump(dump);
      log(`Diagnostic dump saved: ${dumpPath}`);

      if (opts.analyze) {
        log('Running AI analysis...');
        const analysis = await analyzeDump(dumpPath);
        if (analysis) {
          log('\n--- AI Analysis ---\n');
          log(analysis);
        } else {
          log('AI analysis failed (is `claude` CLI available?)');
        }
      }
    } catch {
      log('Bridge is not running. Cannot generate live diagnostic dump.');
      process.exit(1);
    }
  });

// ===== Task control =====
//
// User-driven APME task boundary signal. Closes the currently-active task on
// the daemon's APME collector via POST /task/close — same path the macOS
// detail-pane "Mark task complete" button uses. Without this command, the
// only ways to declare task completion are TodoWrite all-completed (Claude /
// Codex / OpenCode) or /clear (also splits the run); OpenClaw users had no
// manual gesture at all before idle_gap landed.

const task = program.command('task').description('Manage APME tasks and check completion evidence');

async function taskCiRequest(action: 'expect' | 'check', options: Record<string, string>): Promise<void> {
  const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
  const info = readDaemonInfo();
  const port = info?.httpPort ?? info?.port ?? findDaemonPort();
  try {
    if (!port) throw new Error();
    const response = await fetch(`http://127.0.0.1:${port}/task/ci`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...options, action }), redirect: 'error', signal: AbortSignal.timeout(25_000),
    });
    const result = await response.json() as { error?: string; evidence?: { state: string } };
    if (!response.ok && !result.error) throw new Error();
    process.stdout.write(JSON.stringify(result) + '\n');
    const state = result.evidence?.state;
    process.exitCode = response.ok && (action === 'expect' || state === 'verified') ? 0 : state === 'not_met' ? 1 : 2;
  } catch {
    process.stderr.write('Task CI unavailable. Check the local Node daemon and retry.\n');
    process.exitCode = 2;
  }
}

task.command('expect-ci')
  .description('Bind the active task to an exact GitHub Actions step')
  .requiredOption('--session-id <id>', 'Session with an active task')
  .option('--task-id <id>', 'Require this active task')
  .option('--pr <number>', 'Also require this pull request and current head')
  .requiredOption('--repo <owner/repo>', 'GitHub repository')
  .requiredOption('--sha <commit>', 'Expected full head commit SHA')
  .requiredOption('--run <id>', 'Workflow run ID')
  .requiredOption('--attempt <number>', 'Workflow run attempt')
  .requiredOption('--job <name>', 'Exact GitHub job name')
  .requiredOption('--step <name>', 'Exact GitHub step name')
  .action((opts: Record<string, string>) => taskCiRequest('expect', opts));

task.command('check-ci')
  .description('Check a declared target and record the result without closing the task')
  .requiredOption('--session-id <id>', 'Original session')
  .requiredOption('--task-id <id>', 'Task ID returned by expect-ci')
  .action((opts: Record<string, string>) => taskCiRequest('check', opts));

task
  .command('verify-ci')
  .description('Read GitHub evidence for a specific run attempt and named test step (does not close a task)')
  .requiredOption('--repo <owner/repo>', 'GitHub repository')
  .requiredOption('--sha <commit>', 'Expected full head commit SHA')
  .requiredOption('--run <id>', 'Workflow run ID')
  .requiredOption('--attempt <number>', 'Workflow run attempt')
  .requiredOption('--job <name>', 'Exact GitHub job name')
  .requiredOption('--step <name>', 'Exact GitHub step name')
  .action(async (target: import('./ci-result-evidence.js').CiResultTarget) => {
    const { verifyCiResult } = await import('./ci-result-evidence.js');
    const result = await verifyCiResult(target);
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = result.state === 'verified' ? 0 : result.state === 'not_met' ? 1 : 2;
  });

async function postTaskClose(opts: { signal: string; outcome?: string; sessionId?: string }): Promise<void> {
  const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
  const info = readDaemonInfo();
  const port = info?.httpPort ?? info?.port ?? findDaemonPort();
  if (!port) {
    log('Daemon not running. Start it with `agentdeck daemon start`.');
    process.exit(1);
  }
  const body = JSON.stringify({
    signal: opts.signal,
    ...(opts.outcome ? { outcome: opts.outcome } : {}),
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/task/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      log(`Failed (${res.status}): ${JSON.stringify(json)}`);
      process.exit(1);
    }
    if ((json as { closed?: boolean }).closed) {
      log(`Task closed (signal=${opts.signal}${opts.outcome ? `, outcome=${opts.outcome}` : ''})`);
    } else {
      log('No active task to close.');
    }
  } catch (err) {
    log(`Request failed: ${String(err)}`);
    process.exit(1);
  }
}

task
  .command('done')
  .description('Mark the active task as complete (manual boundary signal)')
  .option('-o, --outcome <v>', 'Outcome class: success | fail | partial | abandoned', 'success')
  .option('-s, --session <id>', 'Target session id (defaults to active OpenClaw session)')
  .action(async (opts: { outcome?: string; session?: string }) => {
    await postTaskClose({ signal: 'manual', outcome: opts.outcome, sessionId: opts.session });
  });

task
  .command('cancel')
  .description('Mark the active task as abandoned (shorthand for `task done --outcome abandoned`)')
  .option('-s, --session <id>', 'Target session id (defaults to active OpenClaw session)')
  .action(async (opts: { session?: string }) => {
    await postTaskClose({ signal: 'manual', outcome: 'abandoned', sessionId: opts.session });
  });

// ===== Daemon-persisted observed session order (#273 session-ordering gate) =====

const order = program.command('order')
  .description('Pin observed session order on the daemon (deck/tab sort; the daemon-first successor of managed `--weight`)');

async function postSessionOrder(body: Record<string, unknown>, portOpt?: string): Promise<Record<string, any> | null> {
  const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
  const info = readDaemonInfo();
  const port = portOpt != null
    ? parseInt(portOpt, 10)
    : (info?.httpPort ?? info?.port ?? findDaemonPort());
  if (!port) {
    log('Daemon not running. Start it with `agentdeck daemon start`.');
    process.exit(1);
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/sessions/order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) {
      log(`The daemon on port ${port} does not support session-order pins (its build predates them). Update AgentDeck and restart the daemon.`);
      process.exit(1);
    }
    const json = await res.json().catch(() => ({})) as Record<string, any>;
    if (!res.ok) {
      const matches = Array.isArray(json.matches) ? `\n  matches: ${json.matches.join('\n          ')}` : '';
      log(`Failed (${res.status}): ${json.error ?? JSON.stringify(json)}${matches}`);
      process.exit(1);
    }
    return json;
  } catch (err) {
    log(`Request failed: ${String(err)}`);
    process.exit(1);
  }
}

order
  .command('set')
  .description('Pin an observed session to a deck/tab sort slot (weight 0 clears the pin)')
  .argument('<sessionId>', 'Observed session id — exact sessions_list id, unique prefix, or bare uuid')
  .argument('<weight>', 'Integer -9999..9999; lower sorts first', parseWeight)
  .option('-p, --port <port>', 'Daemon port')
  .action(async (sessionId: string, weight: number, opts: { port?: string }) => {
    const json = await postSessionOrder({ sessionId, weight }, opts.port);
    if (!json) return;
    if (json.weight === undefined) {
      log(`Cleared order pin for ${json.sessionId}.`);
    } else {
      log(`Pinned ${json.sessionId} to weight ${json.weight} — every surface re-sorts on the next sessions_list.`);
    }
  });

order
  .command('clear')
  .description('Remove an observed session order pin')
  .argument('<sessionId>', 'Observed session id — exact sessions_list id, unique prefix, or bare uuid')
  .option('-p, --port <port>', 'Daemon port')
  .action(async (sessionId: string, opts: { port?: string }) => {
    const json = await postSessionOrder({ sessionId, clear: true }, opts.port);
    if (!json) return;
    log(json.hadPin ? `Cleared order pin for ${json.sessionId}.` : `No pin was set for ${json.sessionId}.`);
  });

order
  .command('list')
  .description('List stored observed-session order pins')
  .option('-p, --port <port>', 'Daemon port')
  .action(async (opts: { port?: string }) => {
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort());
    if (!port) {
      log('Daemon not running. Start it with `agentdeck daemon start`.');
      process.exit(1);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/sessions/order`, { signal: AbortSignal.timeout(5000) });
      if (res.status === 404) {
        log(`The daemon on port ${port} does not support session-order pins (its build predates them). Update AgentDeck and restart the daemon.`);
        process.exit(1);
      }
      const json = await res.json().catch(() => ({})) as { pins?: Array<{ id: string; weight: number; lastSeenAt: number }> };
      const pins = json.pins ?? [];
      if (pins.length === 0) {
        log('No session order pins stored.');
        return;
      }
      log('Stored order pins (lower weight sorts first):');
      for (const pin of pins) {
        const seenMin = Math.max(1, Math.round((Date.now() - pin.lastSeenAt) / 60_000));
        log(`  ${String(pin.weight).padStart(5)}  ${pin.id}  (seen ${seenMin}m ago)`);
      }
    } catch (err) {
      log(`Request failed: ${String(err)}`);
      process.exit(1);
    }
  });

// ===== Daemon relay (#273) =====

const relay = program.command('relay')
  .description('Publish this machine\'s observed sessions to a hub daemon on another machine (daemon-first remote attach)');

relay
  .command('set')
  .description('Relay observed sessions to a hub daemon; takes effect on the next `agentdeck daemon restart`')
  .argument('<host>', 'Hub host or host:port (default port 9120); use 127.0.0.1:<port> for an ssh -L forward')
  .option('--token <token>', 'The hub\'s pairing token (~/.agentdeck/auth-token on the hub); or set AGENTDECK_DAEMON_TOKEN')
  .action(async (hostArg: string, opts: { token?: string }) => {
    const { parseHostHint, isLoopbackHost } = await import('./session-registry.js');
    const { saveRelayConfig, relayConfigPath } = await import('./relay-config.js');
    const { host, port } = parseHostHint(hostArg);
    if (!host || !(port > 0 && port < 65536)) {
      log(`Not a host or host:port: ${hostArg}`);
      process.exit(1);
    }
    const token = opts.token || process.env.AGENTDECK_DAEMON_TOKEN || undefined;
    if (!token && !isLoopbackHost(host)) {
      log('A hub on another machine requires its pairing token: pass --token <token> (the value is in ~/.agentdeck/auth-token on the hub).');
      process.exit(1);
    }
    saveRelayConfig({ host, port, ...(token ? { token } : {}) });
    log(`Relay hub set to ${host}:${port} (token: ${token ? 'stored' : 'none — loopback'}) in ${relayConfigPath()}.`);
    log('Run `agentdeck daemon restart` to start publishing. The hub must run a current Node CLI daemon.');
  });

relay
  .command('clear')
  .description('Stop relaying; takes effect on the next `agentdeck daemon restart`')
  .action(async () => {
    const { clearRelayConfig } = await import('./relay-config.js');
    clearRelayConfig();
    log('Relay hub cleared. Run `agentdeck daemon restart` to stop publishing.');
  });

relay
  .command('status')
  .description('Show the configured hub and what the running daemon reports for the relay')
  .option('-p, --port <port>', 'Daemon port')
  .action(async (opts: { port?: string }) => {
    const { loadRelayConfig } = await import('./relay-config.js');
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');
    const config = loadRelayConfig();
    log(config
      ? `Configured hub: ${config.host}:${config.port} (token: ${config.token ? 'stored' : 'none'})`
      : 'Configured hub: none (this daemon does not publish its sessions)');
    const info = readDaemonInfo();
    const port = opts.port != null ? parseInt(opts.port, 10) : (info?.httpPort ?? info?.port ?? findDaemonPort());
    if (!port) {
      log('Daemon: not running');
      return;
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
      const health = await res.json() as { relay?: { uplink?: Record<string, unknown>; workers?: Array<Record<string, unknown>> } };
      const up = health.relay?.uplink;
      if (up) {
        const refused = typeof up.refused === 'string' ? ` — ${up.refused}` : '';
        log(`Publishing: ${up.connected ? 'connected' : 'not connected'} to ${String(up.target)}, ${String(up.sessions ?? 0)} session(s)${refused}`);
      } else if (config) {
        log('Publishing: the running daemon has not loaded relay.json — run `agentdeck daemon restart`.');
      }
      const workers = health.relay?.workers;
      if (Array.isArray(workers)) {
        log(workers.length === 0
          ? 'Receiving: no worker daemons attached'
          : `Receiving: ${workers.map((w) => `${String(w.host)} (${String(w.sessions)} session(s))`).join(', ')}`);
      } else {
        log(`The daemon on port ${port} does not report relay state (its build predates the relay).`);
      }
    } catch (err) {
      log(`Daemon on port ${port} did not answer /health: ${String(err)}`);
    }
  });

// ===== Optional Python BLE runtime =====

const ble = program.command('ble').description('Prepare optional Python support for BLE display devices');

ble
  .command('setup')
  .description('Create the private BLE environment and install its Python dependencies')
  .action(() => {
    const runtime = prepareBleRuntime();
    if (runtime) log(`BLE support ready (${runtime.python}).`);
  });

ble
  .command('status')
  .description('Show whether optional BLE support is ready')
  .action(() => {
    const status = getBleRuntimeStatus();
    if (status.ready) {
      log(`BLE support ready (${status.python}).`);
      return;
    }
    log(`BLE support is not ready: ${status.reason}. Run \`agentdeck ble setup\`.`);
    process.exitCode = 1;
  });

// ===== iDotMatrix commands =====

const idotmatrix = program.command('idotmatrix').description('Manage iDotMatrix BLE pixel display devices');

idotmatrix
  .command('scan')
  .description('Discover iDotMatrix devices via BLE')
  .action(async () => {
    const runtime = prepareBleRuntime();
    if (!runtime) return;
    log('Scanning for BLE devices (5 seconds)...');
    try {
      // Panels are identified by advertised service UUID first and known name
      // families second; settings.json `idotmatrixNamePrefixes` widens the
      // latter for a rebranded panel that hides its service.
      const { loadIDotMatrixNamePrefixes } = await import('./idotmatrix/idotmatrix-settings.js');
      const { code, stdout } = await runBlePython(
        runtime.python,
        [runtime.paths.scripts.idotmatrixScan, ...loadIDotMatrixNamePrefixes()],
        true,
      );
      if (code !== 0) {
        log('Failed to run scan script.');
        process.exitCode = 1;
        return;
      }
      try {
        const devices = JSON.parse(stdout.trim());
        if (devices.error) {
          log(`Scan error: ${devices.error}`);
          process.exitCode = 1;
          return;
        }
        if (!Array.isArray(devices) || devices.length === 0) {
          log('No BLE devices found.');
          return;
        }
        log('\nFound devices:');
        for (const d of devices) {
          const prefix = d.is_idotmatrix ? '★ [iDotMatrix] ' : '  ';
          log(`${prefix}${d.name} (${d.address})`);
        }
      } catch {
        log(`Failed to parse scan output: ${stdout}`);
        process.exitCode = 1;
      }
    } catch (err) {
      log(`Failed to start BLE scan: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

idotmatrix
  .command('add <address>')
  .description('Add an iDotMatrix device address')
  .option('-n, --name <name>', 'Device name', 'iDotMatrix')
  .option('-b, --brightness <value>', 'Brightness 5-100', '100')
  .action(async (address, opts) => {
    const { addIDotMatrixDevice } = await import('./idotmatrix/idotmatrix-settings.js');
    const brightness = parseInt(opts.brightness, 10);
    if (addIDotMatrixDevice({ address, name: opts.name, brightness: isNaN(brightness) ? 100 : brightness })) {
      log(`Added ${opts.name} (${address}) with brightness ${brightness}% to settings.`);
    } else {
      log(`Device ${address} already exists.`);
    }
  });

idotmatrix
  .command('list')
  .description('List configured iDotMatrix devices')
  .action(async () => {
    const { loadIDotMatrixDevices } = await import('./idotmatrix/idotmatrix-settings.js');
    const devices = loadIDotMatrixDevices();
    if (devices.length === 0) {
      log('No iDotMatrix devices configured. Run `agentdeck idotmatrix scan` or `add`.');
      return;
    }
    log(`${devices.length} device(s) configured:`);
    for (const d of devices) {
      const brightnessInfo = d.brightness !== undefined ? ` (brightness=${d.brightness}%)` : '';
      log(`  ${d.name || 'iDotMatrix'} (${d.address})${brightnessInfo}`);
    }
  });

idotmatrix
  .command('remove <address>')
  .description('Remove an iDotMatrix device')
  .action(async (address) => {
    const { removeIDotMatrixDevice } = await import('./idotmatrix/idotmatrix-settings.js');
    if (removeIDotMatrixDevice(address)) {
      log(`Removed device ${address}.`);
    } else {
      log(`Device ${address} not found.`);
    }
  });

idotmatrix
  .command('brightness <value>')
  .description('Set brightness of the iDotMatrix device (5-100)')
  .option('-a, --address <address>', 'BLE Address (defaults to first configured device)')
  .action(async (valueStr, opts) => {
    const { loadIDotMatrixDevices } = await import('./idotmatrix/idotmatrix-settings.js');

    const value = parseInt(valueStr, 10);
    if (isNaN(value) || value < 5 || value > 100) {
      log('Brightness value must be between 5 and 100.');
      process.exit(1);
    }
    
    let targetAddress = opts.address;
    if (!targetAddress) {
      const devices = loadIDotMatrixDevices();
      if (devices.length === 0) {
        log('No device specified and none configured. Use `agentdeck idotmatrix add <address>`.');
        process.exit(1);
      }
      targetAddress = devices[0].address;
    }

    const runtime = prepareBleRuntime();
    if (!runtime) return;
    log(`Setting brightness of ${targetAddress} to ${value}%...`);
    try {
      const { code } = await runBlePython(runtime.python, [
        runtime.paths.scripts.idotmatrixBrightness,
        '-a',
        targetAddress,
        '-b',
        String(value),
      ]);
      if (code === 0) {
        log('Brightness updated successfully.');
      } else {
        log(`Failed to update brightness, process exited with code ${code}`);
        process.exitCode = code ?? 1;
      }
    } catch (err) {
      log(`Failed to start brightness command: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

idotmatrix
  .command('sync [address]')
  .description('Sync AgentDeck dashboard frames to iDotMatrix BLE device')
  .option('-p, --port <port>', 'Bridge server port')
  .option('-b, --brightness <value>', 'Override brightness (5-100)')
  .option('--boost <value>', 'Software brightness boost factor (default: 1.6)')
  .action(async (addressOpt, opts) => {
    const { loadIDotMatrixDevices } = await import('./idotmatrix/idotmatrix-settings.js');
    const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');

    let targetAddress = addressOpt;
    let defaultBrightness = 100;
    const devices = loadIDotMatrixDevices();
    
    if (!targetAddress) {
      if (devices.length === 0) {
        log('No device specified and none configured. Use `agentdeck idotmatrix add <address>`.');
        process.exit(1);
      }
      targetAddress = devices[0].address;
      defaultBrightness = devices[0].brightness ?? 100;
      log(`Using first configured device: ${targetAddress}`);
    } else {
      const matched = devices.find(d => d.address.toLowerCase() === targetAddress.toLowerCase());
      if (matched) {
        defaultBrightness = matched.brightness ?? 100;
      }
    }

    const brightness = opts.brightness ? parseInt(opts.brightness, 10) : defaultBrightness;
    const boost = opts.boost || '1.6';

    const info = readDaemonInfo();
    const port = opts.port != null
      ? parseInt(opts.port, 10)
      : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);
      
    const url = `http://127.0.0.1:${port}`;

    const runtime = prepareBleRuntime();
    if (!runtime) return;
    log(`Starting BLE sync client linking to bridge at ${url} (brightness ${brightness}%, boost ${boost}x)...`);

    try {
      const { code } = await runBlePython(runtime.python, [
        runtime.paths.scripts.idotmatrixSync,
        '-a',
        targetAddress,
        '-u',
        url,
        '-b',
        String(brightness),
        '--boost',
        String(boost),
      ]);
      log(`Sync process exited with code ${code}`);
      if (code !== 0) process.exitCode = code ?? 1;
    } catch (err) {
      log(`Failed to start BLE sync: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

// ===== Divoom Timebox Mini Light commands =====

const timebox = program.command('timebox').description('Manage Divoom Timebox Mini devices (Bluetooth LE)');

timebox
  .command('scan')
  .description('Discover BLE TimeBox-mini-light peripherals')
  .action(async () => {
    const runtime = prepareBleRuntime();
    if (!runtime) return;
    log('Scanning for BLE devices (5 seconds)...');
    try {
      const { code, stdout } = await runBlePython(
        runtime.python,
        [runtime.paths.scripts.timeboxScan],
        true,
      );
      if (code !== 0) {
        log('BLE scan failed.');
        process.exitCode = 1;
        return;
      }
      try {
        const devices = JSON.parse(stdout.trim());
        if (devices.error) {
          log(`BLE scan error: ${devices.error}`);
          process.exitCode = 1;
          return;
        }
        if (!Array.isArray(devices) || devices.length === 0) {
          log('No BLE devices found.');
          return;
        }
        log('\nFound BLE devices:');
        for (const d of devices) {
          const prefix = d.is_timebox ? '★ [TimeBox-mini-light] ' : '  ';
          const rssi = typeof d.rssi === 'number' ? ` ${d.rssi}dBm` : '';
          log(`${prefix}${d.name} (${d.address})${rssi}`);
        }
        log('\nAdd the starred BLE device with: agentdeck timebox add <address>');
      } catch {
        log(`Failed to parse BLE scan output: ${stdout}`);
        process.exitCode = 1;
      }
    } catch (err) {
      log(`Failed to start BLE scan: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

timebox
  .command('add <address>')
  .description('Add a Timebox device by its BLE address')
  .option('-n, --name <name>', 'Device name', 'Timebox Mini')
  .option('-b, --brightness <value>', 'Brightness 0-100', '80')
  .action(async (address: string, opts) => {
    const { addTimeboxDevice } = await import('./timebox/timebox-settings.js');
    const parsed = parseInt(opts.brightness, 10);
    const brightness = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 80;
    if (addTimeboxDevice({ address, name: opts.name, brightness })) {
      log(`Added ${opts.name} (BLE ${address}) with brightness ${brightness}% to settings.`);
      log('Restart the daemon to start automatic Timebox sync.');
    } else {
      log(`Device ${address} already exists (or has no valid address).`);
    }
  });

timebox
  .command('list')
  .description('List configured Timebox devices')
  .action(async () => {
    const { loadTimeboxDevices, deviceId } = await import('./timebox/timebox-settings.js');
    const devices = loadTimeboxDevices();
    if (devices.length === 0) {
      log('No Timebox devices configured. Run `agentdeck timebox scan`, then `agentdeck timebox add <address>`.');
      return;
    }
    log(`${devices.length} device(s):`);
    for (const d of devices) {
      const brightnessInfo = d.brightness !== undefined ? ` brightness=${d.brightness}%` : '';
      log(`  [BLE] ${d.name || 'Timebox Mini'} (${deviceId(d)})${brightnessInfo}`);
    }
  });

timebox
  .command('remove <address>')
  .description('Remove a Timebox device by BLE address')
  .action(async (target: string) => {
    const { removeTimeboxDevice } = await import('./timebox/timebox-settings.js');
    if (removeTimeboxDevice(target)) {
      log(`Removed ${target}.`);
    } else {
      log(`Device ${target} not found.`);
    }
  });

/**
 * Spawn the BLE sync writer for a one-shot test or a continuous sync,
 * resolving the target device from CLI args / configured devices.
 */
async function runTimeboxSync(targetOpt: string | undefined, opts: { bridgePort?: string; brightness?: string }, once: boolean): Promise<void> {
  const { loadTimeboxDevices, deviceId } = await import('./timebox/timebox-settings.js');
  const { readDaemonInfo, findDaemonPort } = await import('./session-registry.js');

  const devices = loadTimeboxDevices();
  let device = targetOpt
    ? devices.find((d) => deviceId(d).toLowerCase() === targetOpt.toLowerCase())
    : devices[0];

  // Allow an ad-hoc BLE address that isn't in settings.
  if (!device && targetOpt) {
    device = { address: targetOpt };
  }
  if (!device) {
    log('No device specified and none configured. Use `agentdeck timebox scan` and `agentdeck timebox add <address>`.');
    process.exit(1);
  }

  const id = deviceId(device);
  if (!targetOpt) log(`Using first configured device: ${id} (BLE)`);

  const defaultBrightness = device.brightness ?? 80;
  const parsedBrightness = opts.brightness ? parseInt(opts.brightness, 10) : defaultBrightness;
  const brightness = Number.isFinite(parsedBrightness) ? Math.max(0, Math.min(100, parsedBrightness)) : defaultBrightness;

  const info = readDaemonInfo();
  const bridgePort = opts.bridgePort != null
    ? parseInt(opts.bridgePort, 10)
    : (info?.httpPort ?? info?.port ?? findDaemonPort() ?? BRIDGE_WS_PORT);
  const url = `http://127.0.0.1:${bridgePort}`;
  const runtime = prepareBleRuntime();
  if (!runtime) return;

  const args = [
    runtime.paths.scripts.timeboxSync,
    '--address',
    id,
    '--url',
    url,
    '--brightness',
    String(brightness),
    ...(once ? ['--once'] : []),
  ];

  log(`${once ? 'Sending one Timebox frame' : 'Starting Timebox sync'} via BLE ${id} from ${url} (brightness ${brightness}%)...`);
  try {
    const { code } = await runBlePython(runtime.python, args);
    if (once) {
      if (code === 0) {
        log('Timebox test frame sent.');
      } else {
        log(`Timebox test exited with code ${code}`);
        process.exit(code ?? 1);
      }
    } else {
      log(`Timebox sync process exited with code ${code}`);
      if (code !== 0) process.exitCode = code ?? 1;
    }
  } catch (err) {
    log(`Failed to start Timebox BLE command: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

timebox
  .command('test [target]')
  .description('Send one AgentDeck frame to a Timebox Mini (BLE)')
  .option('-p, --bridge-port <port>', 'Bridge server port')
  .option('-b, --brightness <value>', 'Override brightness 0-100')
  .action((targetOpt: string | undefined, opts) => runTimeboxSync(targetOpt, opts, true));

timebox
  .command('sync [target]')
  .description('Sync AgentDeck dashboard frames to a Timebox Mini (BLE)')
  .option('-p, --bridge-port <port>', 'Bridge server port')
  .option('-b, --brightness <value>', 'Override brightness 0-100')
  .action((targetOpt: string | undefined, opts) => runTimeboxSync(targetOpt, opts, false));

// ===== Pixoo commands =====

const pixoo = program.command('pixoo').description('Manage Pixoo64 LED matrix devices')
  .option('-p, --port <port>', 'Active daemon port for display settings');

pixoo
  .command('scan')
  .description('Discover Pixoo devices on LAN (Divoom cloud lookup, then a local /24 sweep)')
  .option('--no-cloud', 'Skip the Divoom cloud lookup (app.divoom-gz.com) and sweep the local subnet only')
  .action(async (opts) => {
    const { getDeviceConfig } = await import('./pixoo/pixoo-client.js');
    const { discoverPixoo } = await import('./pixoo/pixoo-discover.js');
    const { loadPixooEditTarget, savePixooEditTarget } = await import('./pixoo/pixoo-configuration-client.js');

    // Say what this actually does before it does it. Auto-discovery is off by
    // default precisely because these two steps are not free on a shared
    // network; running them from an explicit command is fine, running them
    // unannounced is not.
    if (opts.cloud === false) {
      log('Scanning the local subnet for Pixoo devices (cloud lookup skipped)...');
    } else {
      log('Scanning for Pixoo devices — querying the Divoom cloud (app.divoom-gz.com), then sweeping the local /24 if needed.');
      log('Use --no-cloud to keep the scan on your own network.');
    }
    const found = await discoverPixoo({ cloud: opts.cloud !== false });
    if (found.length === 0) {
      log('No devices found.');
      return;
    }

    const verified: Array<{ name: string; ip: string; ok: boolean }> = [];
    for (const d of found) {
      const config = await getDeviceConfig(d.ip);
      verified.push({ ...d, ok: config !== null });
    }

    log(`\nFound ${verified.length} device(s):`);
    for (const d of verified) {
      log(`  ${d.name} (${d.ip}) ${d.ok ? '\u2713 reachable' : '\u2717 unreachable'}`);
    }

    const reachable = verified.filter(d => d.ok);
    if (reachable.length === 0) {
      log('\nNo reachable devices to save.');
      return;
    }

    const readline = await import('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
    const answer = await new Promise<string>(resolve => {
      rl.question(`\nSave ${reachable.length} device(s)? (Y/n) `, resolve);
    });
    rl.close();

    if (answer.toLowerCase() === 'n') {
      log('Cancelled.');
      return;
    }

    const target = await loadPixooEditTarget(pixoo.opts().port);
    const existing = target.configuration.devices;
    const existingIps = new Set(existing.map(d => d.ip));
    const newDevices = reachable
      .filter(d => !existingIps.has(d.ip))
      .map(d => ({ ip: d.ip, name: d.name }));

    if (newDevices.length === 0) {
      log('All discovered devices already in settings.');
      return;
    }

    await savePixooEditTarget(target, {...target.configuration, devices:[...existing,...newDevices.map(d=>({...d,brightness:100,animation:'single-frame' as const}))]});
    log(`Added ${newDevices.length} device(s).`);
  });

pixoo
  .command('add <ip>')
  .description('Manually add a Pixoo device')
  .option('--no-test', 'Skip the device connectivity check')
  .option('-n, --name <name>', 'Device name', 'Pixoo64')
  .option('-b, --brightness <value>', 'Brightness 0-100')
  .action(async (ip: string, opts) => {
    const { getDeviceConfig } = await import('./pixoo/pixoo-client.js');
    const { loadPixooEditTarget, savePixooEditTarget } = await import('./pixoo/pixoo-configuration-client.js');
    const target = await loadPixooEditTarget(pixoo.opts().port);

    if (opts.test !== false) {
      log(`Testing connection to ${ip}...`);
      const config = await getDeviceConfig(ip);
      log(config ? 'Device reachable \u2713' : `Cannot reach ${ip}. Adding anyway.`);
    }

    const device: { ip: string; name?: string; brightness?: number } = { ip, name: opts.name };
    if (opts.brightness) device.brightness = Math.max(0, Math.min(100, parseInt(opts.brightness, 10)));

    if (!target.configuration.devices.some(d=>d.ip===ip)) {
      await savePixooEditTarget(target,{...target.configuration, devices:[...target.configuration.devices,{...device,brightness:device.brightness??100,animation:'single-frame'}]});
      log(`Added ${device.name} (${ip}) to settings.`);
    } else {
      log(`Device ${ip} already exists.`);
    }
  });

pixoo
  .command('list')
  .description('List configured Pixoo devices')
  .action(async () => {
    const { loadPixooEditTarget } = await import('./pixoo/pixoo-configuration-client.js');
    const devices = (await loadPixooEditTarget(pixoo.opts().port)).configuration.devices;
    if (devices.length === 0) {
      // Says why nothing appeared on its own. The daemon no longer sweeps the
      // LAN unprompted, so "I plugged it in and nothing happened" needs an
      // answer here — this is where a user looks when the panel is missing.
      log('No Pixoo devices configured. Run `agentdeck pixoo scan` (add --no-cloud to keep the lookup on your own network).');
      log('Auto-discovery is off by default: the daemon does not sweep the LAN or call the Divoom cloud on its own.');
      return;
    }
    log(`${devices.length} device(s):`);
    for (const d of devices) {
      const parts = [d.name || 'Pixoo', `(${d.ip})`];
      if (d.brightness !== undefined) parts.push(`brightness=${d.brightness}`);
      log(`  ${parts.join(' ')}`);
    }
  });

pixoo
  .command('remove <ip>')
  .description('Remove a Pixoo device')
  .action(async (ip: string) => {
    const { loadPixooEditTarget, savePixooEditTarget } = await import('./pixoo/pixoo-configuration-client.js');
    const target = await loadPixooEditTarget(pixoo.opts().port);
    if (target.configuration.devices.some(d=>d.ip===ip)) {
      await savePixooEditTarget(target,{...target.configuration,devices:target.configuration.devices.filter(d=>d.ip!==ip)});
      log(`Removed ${ip}.`);
    } else {
      log(`Device ${ip} not found.`);
    }
  });

pixoo
  .command('test [ip]')
  .description('Send a test frame to a Pixoo device')
  .action(async (ip?: string) => {
    const { loadPixooEditTarget } = await import('./pixoo/pixoo-configuration-client.js');
    const { pushFrame, setBrightness } = await import('./pixoo/pixoo-client.js');

    let targetIp = ip;
    if (!targetIp) {
      const devices = (await loadPixooEditTarget(pixoo.opts().port)).configuration.devices;
      if (devices.length === 0) {
        log('No device specified and none configured.');
        return;
      }
      targetIp = devices[0].ip;
      log(`Using first configured device: ${targetIp}`);
    }

    const buf = new Uint8Array(64 * 64 * 3);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 3;
        const hue = ((x + y) * 4) % 256;
        const region = Math.floor(hue / 43);
        const remainder = (hue - region * 43) * 6;
        const q = 255 - remainder;
        const t = remainder;
        if (region === 0) { buf[i] = 255; buf[i+1] = t; buf[i+2] = 0; }
        else if (region === 1) { buf[i] = q; buf[i+1] = 255; buf[i+2] = 0; }
        else if (region === 2) { buf[i] = 0; buf[i+1] = 255; buf[i+2] = t; }
        else if (region === 3) { buf[i] = 0; buf[i+1] = q; buf[i+2] = 255; }
        else if (region === 4) { buf[i] = t; buf[i+1] = 0; buf[i+2] = 255; }
        else { buf[i] = 255; buf[i+1] = 0; buf[i+2] = q; }
      }
    }

    await setBrightness(targetIp, 60);
    const ok = await pushFrame(targetIp, buf);
    log(ok ? `Test frame sent to ${targetIp} \u2713` : `Failed to send to ${targetIp}`);
  });

// ===== WiFi Setup =====

program
  .command('wifi-setup')
  .description('Configure WiFi for ESP32 independent operation (USB-free)')
  .option('--ssid <ssid>', 'WiFi network name (auto-detected from macOS if omitted)')
  .option('--password <password>', 'WiFi password (auto-fetched from Keychain if omitted)')
  .option('-p, --port <port>', "Daemon port (default: the daemon this user's registry names)")
  .action(async (opts) => {
    const { detectCurrentSSID, getKeychainPassword, saveWifiConfig, wifiConfigPath } = await import('./wifi-config.js');

    let ssid = opts.ssid as string | undefined;
    let password = opts.password as string | undefined;

    if (!ssid) {
      const detected = detectCurrentSSID();
      if (detected) {
        log(`Detected WiFi: ${detected}`);
        ssid = detected;
      } else {
        log('Could not detect WiFi network. Use --ssid <name>');
        process.exit(1);
      }
    }

    if (!password) {
      log(`Looking up Keychain password for "${ssid}"...`);
      const keychainPw = getKeychainPassword(ssid);
      if (keychainPw) {
        log('Found password in Keychain \u2713');
        password = keychainPw;
      } else {
        log('Password not found in Keychain. Use --password <pw>');
        process.exit(1);
      }
    }

    const { wifiCredentialsProblem } = await import('@agentdeck/shared');
    const problem = wifiCredentialsProblem(ssid, password);
    if (problem) {
      log(`Not saved: ${describeWifiCredentialsProblem(problem)}`);
      process.exit(1);
    }

    // The daemon serving the port provisions the boards, so it is the one to
    // tell: it saves the credentials where it reads them (the macOS app keeps
    // its own copy in its container) and sends them to boards on USB now.
    // Only this user's registry or an explicit --port names the daemon — never
    // a probed default port, which could be another account's daemon, and
    // this request carries the WiFi password. A registered port must still be
    // answered by the registered process: a registry entry outlives a daemon
    // whose pid was reused, and the port may then be anyone's.
    const { readDaemonInfo, findExistingDaemon } = await import('./session-registry.js');
    const info = readDaemonInfo();
    const legacy = info ? null : findExistingDaemon();
    const registered = info
      ? { port: info.httpPort ?? info.port, pid: info.pid }
      : legacy ? { port: legacy.port, pid: legacy.pid } : null;
    const explicitPort = opts.port != null ? parseInt(opts.port, 10) : null;
    if (explicitPort !== null && !(explicitPort >= 1 && explicitPort <= 65535)) {
      log(`Not saved: --port ${opts.port} is not a port.`);
      process.exit(1);
    }
    const port = explicitPort ?? registered?.port ?? null;
    const post = port
      ? await postWifiSetup(port, ssid, password, explicitPort === null ? registered?.pid : undefined)
      : { outcome: 'no-daemon' as const };
    if (post.outcome === 'applied') return;
    if (post.outcome === 'refused') process.exit(1);

    saveWifiConfig({ ssid, password, autoProvision: true });
    log(`WiFi config saved: SSID="${ssid}" \u2192 ${wifiConfigPath()}`);
    if (post.outcome === 'no-route') {
      log(post.isSwift
        ? `The AgentDeck app serving port ${port} predates live WiFi setup: update the app, then set the credentials in its ESP32 Wi-Fi setup.`
        : `The daemon on port ${port} predates live WiFi setup: restart it (\`agentdeck daemon restart\`) to provision boards.`);
    } else if (post.outcome === 'not-registered') {
      log(`Not sent: port ${port} is served by another process (pid ${post.pid}), not the daemon this user's registry names (pid ${registered?.pid}).`);
      log(`If that is your daemon, pass --port ${port}.`);
    } else if (post.outcome === 'unreachable') {
      log(`The daemon on port ${port} did not answer. A Node daemon reads this file when a board next connects.`);
    } else {
      log('No daemon is registered for this user. A Node daemon reads this file when a board connects;');
      log('a daemon in the macOS app keeps its own copy: use its ESP32 Wi-Fi setup, or pass --port.');
    }
  });

/** Plain words for the shared credential check (shared/src/esp32-wifi-provision.ts). */
function describeWifiCredentialsProblem(problem: string): string {
  switch (problem) {
    case 'ssid-missing': return 'the network name is empty.';
    case 'ssid-too-long': return 'a network name is at most 32 bytes.';
    case 'password-too-short': return 'a WPA password is at least 8 characters (open networks are not supported).';
    case 'password-too-long': return 'a WPA password is at most 63 bytes (UTF-8), or exactly 64 hex digits.';
    case 'control-character': return 'the name or password contains a control character.';
    default: return problem;
  }
}

/** What a board did with a provision, in a few words (`reason` from the shared decision). */
function describeWifiProvisionOutcome(board: { sent?: boolean; reason?: string }): string {
  if (board.sent) return 'sent';
  switch (board.reason) {
    case 'credentials-match': return 'already holds these credentials';
    case 'wifi-connected': return 'online — left alone';
    case 'unidentified': return 'not identified yet — sent when it reports in';
    default: return `not sent (${board.reason ?? 'unknown'})`;
  }
}

/**
 * POST the credentials to the running daemon. `applied` = saved and sent;
 * `refused` = the daemon said no (reported); `no-route` = a daemon that
 * predates the route; `not-registered` = the port is not served by
 * `expectedPid`, so nothing was sent; `unreachable` = no answer. The caller
 * writes the file for the last three.
 */
async function postWifiSetup(
  port: number, ssid: string, password: string, expectedPid?: number,
): Promise<
  | { outcome: 'applied' | 'refused' | 'unreachable' }
  | { outcome: 'no-route'; isSwift: boolean }
  | { outcome: 'not-registered'; pid: string }
> {
  let res: Response;
  let isSwift = false;
  try {
    // The route wants the token as a bearer. The daemon serving the port hands
    // its own to a loopback caller on /health, which is also the token a Swift
    // daemon holds (this user's ~/.agentdeck/auth-token may not be).
    const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    const answer = (await health.json().catch(() => ({}))) as { pairingToken?: unknown; pid?: unknown; isSwift?: unknown };
    if (expectedPid !== undefined && answer.pid !== expectedPid) {
      return { outcome: 'not-registered', pid: typeof answer.pid === 'number' ? String(answer.pid) : 'unknown' };
    }
    isSwift = answer.isSwift === true;
    const token = answer.pairingToken;
    if (typeof token !== 'string' || token === '') return { outcome: 'unreachable' };
    res = await fetch(`http://127.0.0.1:${port}/esp32/wifi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ssid, password, autoProvision: true }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return { outcome: 'unreachable' };
  }
  if (res.status === 404) return { outcome: 'no-route', isSwift };
  const json = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; boards?: Array<{ port?: string; board?: string; sent?: boolean; reason?: string }> };
  if (!res.ok || json.ok !== true) {
    log(`Not saved: the daemon on port ${port} answered ${res.status}${json.error ? ` (${describeWifiCredentialsProblem(json.error)})` : ''}`);
    return { outcome: 'refused' };
  }
  log(`WiFi config saved by the daemon on port ${port}: SSID="${ssid}"`);
  const boards = json.boards ?? [];
  if (boards.length === 0) {
    log('No ESP32 is connected over USB; each one gets these credentials when it connects.');
  }
  for (const board of boards) {
    log(`  ${board.port ?? '?'}${board.board ? ` (${board.board})` : ''}: ${describeWifiProvisionOutcome(board)}`);
  }
  return { outcome: 'applied' };
}

// ===== TUI Dashboard =====

program
  .command('dashboard')
  .alias('dash')
  .description('TUI monitoring dashboard with terrarium animation')
  .option('-p, --port <port>', 'Bridge port (auto-discover if omitted)')
  .option('-s, --session <id>', 'Specific session ID')
  .action(async (opts) => {
    const { startDashboard } = await import('./tui/dashboard.js');
    await startDashboard(opts);
  });

// Note: there is no top-level `agentdeck start`. The daemon is started via
// `agentdeck daemon start` (what the LaunchAgent/install paths already use —
// see cli.ts ~368/413).

// ===== Default command (no args) =====

async function showDefaultStatusOrHelp(): Promise<void> {
  const { listActive } = await import('./session-registry.js');
  const sessions = listActive();

  if (sessions.length === 0) {
    program.outputHelp();
    return;
  }

  log('AgentDeck — Active sessions:\n');
  for (const s of sessions) {
    const type = s.agentType ?? 'unknown';
    const age = Math.round((Date.now() - new Date(s.startedAt).getTime()) / 1000);
    log(`  [${type}] :${s.port} — ${s.projectName} (PID ${s.pid}, ${age}s)`);
  }
  log('\nRun `agentdeck --help` for all commands.');
}

// ===== APME commands =====

const apme = program.command('apme').description('Agent Performance Monitoring & Evaluation');

apme
  .command('runs')
  .description('List recent evaluated runs')
  .option('-n, --limit <n>', 'Number of runs', '20')
  .option('-a, --agent <type>', 'Filter by agent type (claude-code, openclaw, ...)')
  .option('-m, --model <id>', 'Filter by model id')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available (better-sqlite3 missing)'); process.exit(1); }

    const runs = apme.store.listRuns({
      limit: parseInt(opts.limit, 10) || 20,
      agentType: opts.agent,
      modelId: opts.model,
    });
    if (runs.length === 0) { log('No runs found.'); return; }

    log(`\n  ${'ID'.padEnd(10)} ${'Category'.padEnd(14)} ${'Agent'.padEnd(14)} ${'Model'.padEnd(20)} ${'Project'.padEnd(14)} ${'Cost'.padEnd(8)} ${'Score'.padEnd(7)} Dur`);
    log(`  ${'─'.repeat(10)} ${'─'.repeat(14)} ${'─'.repeat(14)} ${'─'.repeat(20)} ${'─'.repeat(14)} ${'─'.repeat(8)} ${'─'.repeat(7)} ${'─'.repeat(5)}`);
    for (const r of runs) {
      const evals = apme.store.listEvalsForRun(r.id);
      const overall = evals.find(e => e.layer === 'llm_judge' && e.metric === 'overall');
      const det = evals.filter(e => e.layer === 'deterministic');
      const score = overall
        ? `${(overall.score * 100).toFixed(0)}%`
        : det.length > 0
          ? `${det.filter(e => e.score === 1).length}/${det.length}`
          : '—';
      const dur = r.endedAt && r.startedAt
        ? `${Math.round((r.endedAt - r.startedAt) / 1000)}s`
        : '—';
      const cost = r.costUsd != null ? `$${r.costUsd.toFixed(3)}` : '—';
      const cat = r.taskCategory ?? '—';
      log(`  ${r.id.slice(0, 10)} ${cat.padEnd(14)} ${(r.agentType ?? '—').padEnd(14)} ${(r.modelId ?? '—').slice(0, 20).padEnd(20)} ${(r.projectName ?? '—').slice(0, 14).padEnd(14)} ${cost.padEnd(8)} ${score.padEnd(7)} ${dur}`);
    }
    log(`\n  ${runs.length} run(s) shown.`);
  });

apme
  .command('run <id>')
  .description('Show details for a specific run')
  .action(async (id: string) => {
    const { initApme, evaluateOutcome } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    // Support partial id match
    let run = apme.store.getRun(id);
    if (!run) {
      const all = apme.store.listRuns({ limit: 500 });
      const match = all.find(r => r.id.startsWith(id));
      if (match) run = match;
    }
    if (!run) { log(`Run ${id} not found.`); process.exit(1); }

    const durSec = run.endedAt && run.startedAt ? Math.round((run.endedAt - run.startedAt) / 1000) : 0;
    const durStr = durSec >= 60 ? `${Math.floor(durSec / 60)}m ${durSec % 60}s` : `${durSec}s`;
    const tokIn = run.inputTokens ?? 0;
    const tokOut = run.outputTokens ?? 0;
    const costStr = run.costUsd != null ? `$${run.costUsd.toFixed(3)}` : '—';
    const catStr = run.taskCategory ?? 'unknown';

    log(`\n  Run: ${run.id.slice(0, 10)} (${run.agentType} / ${run.modelId ?? '—'} / ${run.projectName ?? '—'})`);
    if (run.taskPrompt) log(`  Task: "${run.taskPrompt.slice(0, 300)}"`);
    log(`  Duration: ${durStr} │ Tokens: ${tokIn.toLocaleString()} in / ${tokOut.toLocaleString()} out │ Cost: ${costStr}`);
    log(`  Category: ${catStr}`);

    // ── Outcome ──
    let outcomeData = run.outcome ? { outcome: run.outcome, confidence: run.outcomeConfidence ?? '—' } : null;
    if (!outcomeData && run.endedAt) {
      // Compute now if not yet evaluated
      const result = await evaluateOutcome(apme.store, run.id);
      if (result) {
        outcomeData = { outcome: result.outcome.outcome, confidence: result.outcome.confidence };
        run = apme.store.getRun(run.id) ?? run; // refresh
      }
    }
    if (outcomeData) {
      log(`\n  ── Outcome ${'─'.repeat(40)} confidence: ${String(outcomeData.confidence).toUpperCase()}`);
      log(`    ${outcomeData.outcome}`);
    }

    // ── LLM Judge ──
    const evals = apme.store.listEvalsForRun(run.id);
    const judgeEvals = evals.filter(e => e.layer === 'llm_judge');
    if (judgeEvals.length > 0) {
      const overall = judgeEvals.find(e => e.metric === 'overall');
      log(`\n  ── Task Completion (LLM Judge) ${'─'.repeat(24)} score: ${overall ? (overall.score * 100).toFixed(0) + '%' : '—'}`);
      for (const e of judgeEvals.filter(e => e.metric !== 'overall')) {
        log(`    ${e.metric.padEnd(20)} ${(e.score * 100).toFixed(0)}%`);
      }
      if (overall?.raw) {
        try {
          const raw = JSON.parse(overall.raw) as { reasoning?: string; done?: string[]; missed?: string[] };
          if (raw.done?.length) {
            for (const item of raw.done) log(`    ✓ ${item}`);
          }
          if (raw.missed?.length) {
            for (const item of raw.missed) log(`    ✗ ${item}`);
          }
          if (raw.reasoning) log(`    Reasoning: "${raw.reasoning.slice(0, 300)}"`);
        } catch { /* ignore */ }
      }
    }

    // ── Deterministic ──
    const detEvals = evals.filter(e => e.layer === 'deterministic');
    if (detEvals.length > 0) {
      log(`\n  ── Deterministic ${'─'.repeat(36)}`);
      for (const e of detEvals) {
        const icon = e.score === 1 ? '✓' : '✗';
        let cmdInfo = '';
        if (e.raw) {
          try {
            const r = JSON.parse(e.raw) as { command?: string; exitCode?: number; durationMs?: number };
            cmdInfo = ` (${r.command ?? '—'}, exit=${r.exitCode ?? '—'}, ${r.durationMs ? Math.round(r.durationMs / 1000) + 's' : '—'})`;
          } catch { /* ignore */ }
        }
        log(`    ${icon} ${e.metric}${cmdInfo}`);
      }
    }

    // ── Efficiency ──
    if (run.efficiencyJson) {
      try {
        const eff = JSON.parse(run.efficiencyJson) as Record<string, number | null>;
        log(`\n  ── Efficiency ${'─'.repeat(40)}`);
        if (eff.diffLines != null) log(`    ${eff.diffLines} lines changed`);
        if (eff.tokensPerChange != null) log(`    ${eff.tokensPerChange} tokens/changed line`);
        if (eff.costPerChange != null) log(`    $${eff.costPerChange.toFixed(4)}/changed line`);
        if (eff.toolEfficiency != null) log(`    ${eff.toolEfficiency} lines/tool call`);
        if (eff.timeToCompleteSec != null) log(`    ${eff.timeToCompleteSec}s total`);
      } catch { /* ignore */ }
    }

    // ── Composite Score ──
    if (run.compositeScore != null) {
      log(`\n  ── Composite Score ${'─'.repeat(34)} ${(run.compositeScore * 100).toFixed(0)}%`);
      // Show weight breakdown
      const oc = outcomeData ? `outcome(${outcomeData.outcome})` : 'outcome(—)';
      const jd = judgeEvals.find(e => e.metric === 'overall');
      const jdStr = jd ? `judge(${(jd.score * 100).toFixed(0)}%)` : 'judge(—)';
      const vibe = apme.store.latestVibeForRun(run.id);
      const vibeStr = vibe ? `vibe(${vibe.verdict})` : 'vibe(—)';
      log(`    ${oc} × 0.4 + ${jdStr} × 0.3 + efficiency × 0.2 + ${vibeStr} × 0.1`);
    }

    // ── Turns ──
    const turns = apme.store.listTurns(run.id);
    if (turns.length > 0) {
      log(`\n  ── Turns (${turns.length}) ${'─'.repeat(38)}`);
      for (const t of turns) {
        const idx = t.turn_index as number;
        const prompt = t.prompt as string | null;
        const tc = t.tool_calls as number ?? 0;
        const fm = t.files_modified as number ?? 0;
        const fc = t.files_created as number ?? 0;
        const dur = t.ended_at && t.started_at
          ? `${Math.round(((t.ended_at as number) - (t.started_at as number)) / 1000)}s`
          : 'open';
        const gitChanged = t.git_before && t.git_after && t.git_before !== t.git_after ? ' +commit' : '';
        const turnEvals = apme.store.listEvalsForTurn(t.id as string);
        const turnOverall = turnEvals.find(e => e.metric === 'overall');
        const scoreStr = turnOverall ? ` score=${(turnOverall.score * 100).toFixed(0)}%` : '';

        const resp = t.response as string | null;
        log(`    [${idx}] ${prompt ? '"' + prompt.slice(0, 80) + (prompt.length > 80 ? '...' : '') + '"' : '(no prompt)'}`);
        if (resp) log(`        → ${resp.slice(0, 200)}${resp.length > 200 ? '...' : ''}`);
        log(`        ${tc} tools, ${fm} edits, ${fc} creates, ${dur}${gitChanged}${scoreStr}`);

        // Show judge reasoning if available for this turn
        if (turnOverall?.raw) {
          try {
            const raw = JSON.parse(turnOverall.raw) as { reasoning?: string; done?: string[]; missed?: string[] };
            if (raw.done?.length) for (const item of raw.done) log(`        ✓ ${item}`);
            if (raw.missed?.length) for (const item of raw.missed) log(`        ✗ ${item}`);
          } catch { /* ignore */ }
        }
      }
    }

    // ── Steps summary ──
    const steps = apme.store.listSteps(run.id);
    if (steps.length > 0) {
      log(`\n  ── Steps (${steps.length}) ${'─'.repeat(38)}`);
      for (const s of steps.slice(-10)) {
        const tool = s.toolName ? ` [${s.toolName}]` : '';
        log(`    ${new Date(s.ts).toISOString().slice(11, 19)} ${s.kind}${tool}`);
      }
      if (steps.length > 10) log(`    ... ${steps.length - 10} more`);
    }

    const vibe = apme.store.latestVibeForRun(run.id);
    if (vibe) log(`\n  Vibe: ${vibe.verdict}${vibe.note ? ` — ${vibe.note}` : ''}`);
  });

apme
  .command('scorecard')
  .description('Model performance scorecard')
  .action(async () => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const cards = apme.store.scorecard();
    if (cards.length === 0) { log('No scorecard data yet.'); return; }

    log(`\n  ${'Model'.padEnd(26)} ${'Agent'.padEnd(14)} ${'Runs'.padEnd(6)} ${'Score'.padEnd(8)} ${'Tests'.padEnd(8)} ${'Cost'.padEnd(10)} $/Quality`);
    log(`  ${'─'.repeat(26)} ${'─'.repeat(14)} ${'─'.repeat(6)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(10)} ${'─'.repeat(9)}`);
    for (const c of cards) {
      const score = c.avgOverall != null ? `${(c.avgOverall * 100).toFixed(0)}%` : '—';
      const tests = c.avgTestsPass != null ? `${(c.avgTestsPass * 100).toFixed(0)}%` : '—';
      const cost = c.totalCost != null ? `$${c.totalCost.toFixed(2)}` : '—';
      const cpq = c.costPerQuality != null ? `$${c.costPerQuality.toFixed(2)}` : '—';
      log(`  ${c.modelId.slice(0, 26).padEnd(26)} ${c.agentType.padEnd(14)} ${String(c.runs).padEnd(6)} ${score.padEnd(8)} ${tests.padEnd(8)} ${cost.padEnd(10)} ${cpq}`);
    }
  });

apme
  .command('stop-health')
  .description('Stop-hook delivery rate — how turns actually got closed')
  .option('--since <window>', 'Lookback window, e.g. 6h / 3d / 2w (default 7d)', '7d')
  .option('--agent <type>', 'Restrict to one agent type (claude-code, codex-cli, …)')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const windowMs = parseLookbackWindow(opts.since);
    if (windowMs == null) { log(`Unrecognized --since value: ${opts.since}`); process.exit(1); }
    const sinceMs = Date.now() - windowMs;
    const rows = apme.store.stopDelivery({ sinceMs, agentType: opts.agent });
    if (rows.length === 0) { log(`No turns started in the last ${opts.since}.`); return; }

    log(`\n  Turns started in the last ${opts.since} — how each one's end was learned`);
    log(`  ${'Agent'.padEnd(14)} ${'Turns'.padEnd(7)} ${'Stop'.padEnd(7)} ${'Synth'.padEnd(7)} ${'NoStop'.padEnd(7)} ${'Esc'.padEnd(6)} ${'Abort'.padEnd(6)} ${'Folded'.padEnd(7)} ${'Inject'.padEnd(7)} ${'SessEnd'.padEnd(8)} ${'Reaped'.padEnd(7)} ${'Open'.padEnd(6)} ${'?'.padEnd(6)} Stop loss`);
    log(`  ${'─'.repeat(14)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(6)} ${'─'.repeat(6)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(8)} ${'─'.repeat(7)} ${'─'.repeat(6)} ${'─'.repeat(6)} ${'─'.repeat(9)}`);
    for (const r of rows) {
      // Which buckets the ratio may read is defined once, in shared — see
      // `stopDeliveryLoss`. Restating it here is how the instrument would come
      // to measure something other than what its legend claims.
      const { adjudicated, ratio } = stopDeliveryLoss(r);
      const rate = ratio != null ? `${(ratio * 100).toFixed(0)}% of ${adjudicated}` : '—';
      log(`  ${r.agentType.slice(0, 14).padEnd(14)} ${String(r.total).padEnd(7)} ${String(r.stop).padEnd(7)} ${String(r.syntheticStop).padEnd(7)} ${String(r.nextPrompt).padEnd(7)} ${String(r.interrupted).padEnd(6)} ${String(r.aborted).padEnd(6)} ${String(r.superseded).padEnd(7)} ${String(r.injected).padEnd(7)} ${String(r.sessionEnd).padEnd(8)} ${String(r.runClose).padEnd(7)} ${String(r.open).padEnd(6)} ${String(r.preInstrument).padEnd(6)} ${rate}`);
    }
    log('');
    log("  Synth  = Stop hook dropped, recovered from the agent's own record (transcript watchdog; rollout at the next prompt for Codex)");
    log('  NoStop = Stop hook dropped and nothing recovered it (closed by the next prompt)');
    log('  Esc    = user cancelled the turn — Claude Code owes no Stop, so not a loss');
    log('  Abort  = usage limit / auth / API error ended the turn — no Stop is fired for those');
    log('  Folded = a second prompt arrived before this one ran; one turn served both');
    log('  Inject = a queued message (task notification, agent or cross-session message) arrived mid-turn — the Stop was still owed and closed the turn it opened, so not a loss');
    log('  Reaped = the run was reaped under the open turn — the daemon that would have taken its Stop was gone (a restart)');
    log('  ?      = closed before end_source existed — signal unknown, never guessed');
    log('');
  });

/** Where a judge-health window starts, as an instant.
 *
 *  Day-or-longer windows snap back to a LOCAL midnight: `sinceMs` is an instant
 *  while the buckets are local dates, so an unsnapped 14d makes the oldest row
 *  a partial day that renders identically to a full one, with coverage computed
 *  over a partial denominator. Sub-day windows are NOT snapped — that would
 *  move `--since 6h` to yesterday's midnight and report 25 hours under a header
 *  saying 6h; there the single partial day is exactly what was asked for.
 *
 *  Snapping can only move the start EARLIER, never past `now - windowMs`, so a
 *  23-hour or 25-hour local day (a DST transition) cannot shorten the window. */
export function judgeHealthWindowStart(windowMs: number, now: number = Date.now()): number {
  const raw = now - windowMs;
  if (windowMs < 86_400_000) return raw;
  const start = new Date(raw);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

/** A local YYYY-MM-DD, matching the day buckets the store groups by. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Coverage as text, rounded DOWN.
 *
 *  `toFixed(0)` rounded 469/471 to `100%` while the Waiting column on the same
 *  line said 2. An instrument whose only job is surfacing loss must never round
 *  toward perfection. `Math.floor` alone is sufficient — it can only reach 100
 *  at a true ratio of 1 — so there is deliberately no `>99%` special case to go
 *  stale beside it. */
export function coverageText(c: { adjudicable: number; ratio: number | null }): string {
  if (c.ratio == null) return '—';
  return `${Math.floor(c.ratio * 100)}% of ${c.adjudicable}`;
}

/** A span in the largest unit that keeps it readable. Seconds alone printed a
 *  real p90 as `369266s`, which is the multi-day case this command exists to
 *  surface. */
export function duration(ms: number | null): string {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  // FLOOR the demoted unit. Rounding it inflated every seam by up to a third —
  // 90s printed `2m`, 90m printed `2h` — and the 1m and 1h bands did not exist
  // at all. An instrument for surfacing loss must not overstate its own spans.
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

apme
  .command('judge-health')
  .description('Judge coverage — whether closed work actually got a verdict')
  .option('--since <window>', 'Lookback window, e.g. 6h / 3d / 2w (default 14d)', '14d')
  .option('--json', 'Emit JSON instead of the table')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const { TASK_JUDGE_DRAIN_WINDOW_MS } = await import('./apme/runner.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const windowMs = parseLookbackWindow(opts.since);
    if (windowMs == null) { log(`Unrecognized --since value: ${opts.since}`); process.exit(1); }
    // One `now` for both, or the label compares against a later instant and
    // reports every window as snapped.
    const nowMs = Date.now();
    const sinceMs = judgeHealthWindowStart(windowMs, nowMs);
    const snapped = sinceMs !== nowMs - windowMs;
    // The drain's own boundary, not a second copy of it — see
    // TASK_JUDGE_DRAIN_WINDOW_MS.
    const agedCutoffMs = nowMs - TASK_JUDGE_DRAIN_WINDOW_MS;
    const rows = apme.store.judgeHealth({ sinceMs, agedCutoffMs });
    const latency = apme.store.judgeLatency({ sinceMs });
    // Whole-store, not windowed — see judgeAgedOutTotal.
    const agedOutTotal = apme.store.judgeAgedOutTotal({ agedCutoffMs });
    // Not all of them are lost verdicts, and saying so is the difference
    // between a number and a claim: these were never offered to
    // task-gradeability either, and measured on one store it refuses 70% of
    // them for having no agent reply. Computing that here would mean loading
    // every turn of every aged-out task.
    const logLegend = () => {
      log('  Declined = the judge correctly refused: no reply, aborted-only, trivial, or only background-task notices. Not a miss.');
      log('  Waiting  = unjudged but still inside the drain\'s lookback — the judge may yet reach it.');
      log(`  AgedOut  = unjudged and older than the drain's ${TASK_JUDGE_DRAIN_WINDOW_MS / 86_400_000}-day lookback. Nothing will judge these.`);
      log('  Coverage = judged / (judged + waiting + aged out). Declined rows are not in the denominator.');
      log('');
    };
    const logAgedOutTotal = () => {
      log(`  Aged out, whole store: ${agedOutTotal} task(s) older than the drain's ${TASK_JUDGE_DRAIN_WINDOW_MS / 86_400_000}-day lookback and never judged.`);
      log(`  ${' '.repeat(21)} Not all are gradeable — they were never offered to the gradeability check either.`);
    };

    if (opts.json) {
      log(JSON.stringify({
        since: opts.since,
        sinceMs,
        drainWindowDays: TASK_JUDGE_DRAIN_WINDOW_MS / 86_400_000,
        agedOutTotal,
        // Coverage travels with the counts: a consumer left to recompute it is
        // a consumer restating the denominator rule, which is what
        // `judgeCoverage` exists to prevent.
        days: rows.map((r) => ({ ...r, coverage: judgeCoverage(r) })),
        latency,
      }, null, 2));
      return;
    }
    // The aged-out total and the legend print even with no rows. A machine idle
    // for a fortnight with hundreds of aged-out tasks is exactly the state this
    // command exists for, and returning early there showed only "nothing
    // closed" — while --json still carried the number, so the two output modes
    // disagreed about whether it exists.
    if (rows.length === 0) {
      log(`\n  No tasks closed since ${localDay(sinceMs)} (--since ${opts.since}).`);
      logAgedOutTotal();
      // The legend too: a reader looking at a store with nothing recent and
      // hundreds of aged-out rows is exactly the reader who needs the one
      // sentence defining what "aged out" means.
      logLegend();
      return;
    }

    // The RANGE actually rendered, not the flag. Snapping to a day boundary
    // means `--since 1d` covers two local dates and `14d` fifteen of them; a
    // header echoing the flag claims a span the table does not show.
    log(`\n  Tasks closed since ${localDay(sinceMs)} (--since ${opts.since}${snapped ? ', snapped to a local day' : ''}) — whether each day's work got a verdict`);
    log(`  ${'Day'.padEnd(12)} ${'Closed'.padEnd(7)} ${'Judged'.padEnd(7)} ${'Declined'.padEnd(9)} ${'Waiting'.padEnd(8)} ${'AgedOut'.padEnd(8)} Coverage`);
    log(`  ${'─'.repeat(12)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(9)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(9)}`);
    const totals: ApmeJudgeHealthRow = { day: 'total', closed: 0, judged: 0, declined: 0, waiting: 0, agedOut: 0 };
    for (const r of rows) {
      totals.closed += r.closed; totals.judged += r.judged; totals.declined += r.declined;
      totals.waiting += r.waiting; totals.agedOut += r.agedOut;
      const cov = coverageText(judgeCoverage(r));
      log(`  ${r.day.padEnd(12)} ${String(r.closed).padEnd(7)} ${String(r.judged).padEnd(7)} ${String(r.declined).padEnd(9)} ${String(r.waiting).padEnd(8)} ${String(r.agedOut).padEnd(8)} ${cov}`);
    }
    const t = judgeCoverage(totals);
    log(`  ${'─'.repeat(12)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(9)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(9)}`);
    log(`  ${'all'.padEnd(12)} ${String(totals.closed).padEnd(7)} ${String(totals.judged).padEnd(7)} ${String(totals.declined).padEnd(9)} ${String(totals.waiting).padEnd(8)} ${String(totals.agedOut).padEnd(8)} ${coverageText(t)}`);
    log('');
    // `n > 0 || excluded > 0`: when EVERY judged task in the window has a
    // backdated close the counts are n=0, excluded>0 — the reaper case the
    // store comment describes — and gating on `n` alone printed nothing while
    // --json still carried the number, which is the very silence `excluded`
    // was added to end.
    if (latency.n > 0 || latency.excluded > 0) {
      const excl = latency.excluded > 0 ? `, ${latency.excluded} excluded (verdict predates the close)` : '';
      log(`  Close → verdict: p50 ${duration(latency.p50Ms)}  p90 ${duration(latency.p90Ms)}  max ${duration(latency.maxMs)}  (n=${latency.n}${excl})`);
    }
    // Unconditional: the per-day column can only be non-zero for days older
    // than the drain window, so at any --since inside it the column is all
    // zeros and this line is the only place the leak shows.
    logAgedOutTotal();
    logLegend();
  });

/** `mlx:mlx-community/gemma-4-26b-a4b-it-4bit` → `mlx:gemma-4-26b-a4b-it-4bit`. */
function shortJudgeLabel(label: string | null): string {
  if (!label) return 'unknown';
  const colon = label.indexOf(':');
  const backend = colon >= 0 ? label.slice(0, colon) : '';
  const model = (colon >= 0 ? label.slice(colon + 1) : label).split('/').pop() ?? label;
  return backend ? `${backend}:${model}` : model;
}

function score2(value: number | null): string {
  return value == null ? '—' : value.toFixed(2);
}

function signed2(value: number | null): string {
  return value == null ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
}

function printReferenceReport(report: import('./apme/reference-judge.js').ReferenceReport): void {
  const s = report.stats;
  const ci = (range: [number, number] | null, fmt: (v: number) => string) =>
    range ? ` (95% CI ${fmt(range[0])} … ${fmt(range[1])})` : '';
  log(`\n  ${report.judge} · sample ${report.sample}: ${report.attempts} attempt(s), ${report.failures} failed, ${s.n} compared with a local verdict`);
  if (report.sample !== 'uniform') log('  A filtered sample: these figures hold for that slice, not for every judged task.');
  for (const f of report.failureReasons.slice(0, 3)) log(`    failed ×${f.count}: ${f.reason}`);
  if (s.n === 0) return;
  log(`  MAE ${score2(s.mae)}${ci(s.maeCi, (v) => v.toFixed(2))}   bias ${signed2(s.bias)}${ci(s.biasCi, (v) => signed2(v))}  (bias > 0: the local judge scores higher)`);
  log(`  Spearman ${score2(s.spearman)}   same outcome band ${s.bucketAgreement == null ? '—' : `${Math.round(s.bucketAgreement * 100)}%`}   Cohen's kappa ${score2(s.kappa)}`);
  const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);
  log(`  Scores at exactly 0 or 1: local ${pct(s.localExtremeShare)}, reference ${pct(s.referenceExtremeShare)}`);
  if (s.n < 30) log(`  n=${s.n}: read these as direction, not as a measurement.`);
  log('  Outcome bands, local (rows) × reference (columns):');
  log(`    ${''.padEnd(8)} ${'success'.padStart(8)} ${'partial'.padStart(8)} ${'fail'.padStart(8)}`);
  for (const l of ['success', 'partial', 'fail'] as const) {
    const row = s.confusion[l];
    log(`    ${l.padEnd(8)} ${String(row.success).padStart(8)} ${String(row.partial).padStart(8)} ${String(row.fail).padStart(8)}`);
  }
  const groups = (title: string, rows: import('./apme/reference-judge.js').ReferenceGroupStats[], label: (k: string) => string) => {
    if (rows.length < 2) return;
    log(`  By ${title}:`);
    for (const g of rows) log(`    ${label(g.key).padEnd(34)} n=${String(g.n).padEnd(4)} MAE ${score2(g.mae)}  bias ${signed2(g.bias)}`);
  };
  groups('local judge', report.byLocalJudge, shortJudgeLabel);
  groups('category', report.byCategory, (k) => k);
  if (report.medianLatencyMs != null || report.medianInputTokens != null) {
    log(`  Per call: median ${report.medianLatencyMs == null ? '—' : `${Math.round(report.medianLatencyMs / 1000)} s`}, median ${report.medianInputTokens == null ? '—' : `${Math.round(report.medianInputTokens / 1000)}k`} input tokens`);
  }
  if (report.disagreements.length > 0) {
    log('  Largest disagreements:');
    for (const d of report.disagreements) {
      log(`    ${d.taskId.slice(0, 8)}  ${(d.category ?? 'unknown').padEnd(12)} local ${d.local.toFixed(2)}  ref ${d.reference.toFixed(2)}  Δ ${signed2(d.delta)}  ${shortJudgeLabel(d.localJudge)}`);
      if (d.localSummary) log(`      local: ${d.localSummary.slice(0, 160)}`);
      if (d.referenceSummary) log(`      ref:   ${d.referenceSummary.slice(0, 160)}`);
      if (d.referenceMissed.length > 0) log(`      ref missed: ${d.referenceMissed.slice(0, 3).join(' · ').slice(0, 200)}`);
    }
  }
}

apme
  .command('reference-judge')
  .description(
    'Score tasks the local judge already scored with a stronger model through your Codex CLI login ' +
    '(codex exec), to measure the local judge. Default is a DRY RUN that lists what would be sent and ' +
    'prints the --run command that sends that list; pass --run to send. Each call sends that task\'s ' +
    'prompts, replies and tool trajectory to the model behind your Codex login. Credentials with a ' +
    'recognizable shape are redacted first (best effort: a credential with no such shape is sent).',
  )
  .option('--run', 'Actually call the reference model (default: dry run)')
  .option('-n, --limit <n>', 'Tasks to score in this run', '10')
  .option('--since <window>', 'Only tasks closed within this window before --until, e.g. 7d / 2w', '30d')
  .option('--until <time>', 'Read the pool as it stood at this time, epoch ms or ISO (default: now); the dry run prints it for --run')
  .option('--expect <digest>', 'Send nothing unless the picked list matches this digest (the dry run prints it)')
  .option('--retry-parked', 'Also send tasks parked after repeated failed attempts in this sample')
  .option('--model <model>', 'Codex model (default: the `model` set in ~/.codex/config.toml)')
  .option('--effort <effort>', 'Reasoning effort: low / medium / high / xhigh / max (default: high)')
  .option('--category <category>', 'Only tasks of this category')
  .option('--local-band <band>', 'Only tasks the local judge put in this band: success / partial / fail')
  .option('--project <names>', 'Only tasks from these projects, comma-separated, as the Work board names them: an allow-list of what may be sent')
  .option('--seed <seed>', 'Sampling seed: the same seed keeps the same order', 'agentdeck')
  .option('--timeout <sec>', 'Per-task timeout in seconds', '300')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const ref = await import('./apme/reference-judge.js');
    const { readKnownTokens } = await import('./auth.js');
    const { constants: osConstants } = await import('os');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const windowMs = parseLookbackWindow(opts.since);
    if (windowMs == null) { log(`Unrecognized --since value: ${opts.since}`); process.exit(1); }
    const limit = Number(opts.limit);
    if (!Number.isInteger(limit) || limit <= 0) { log(`Invalid --limit: ${opts.limit}`); process.exit(1); }
    const timeoutSec = Number(opts.timeout);
    if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) { log(`Invalid --timeout: ${opts.timeout}`); process.exit(1); }
    let untilMs = Date.now();
    if (opts.until !== undefined) {
      const until = ref.parseReferenceUntil(String(opts.until), untilMs);
      if ('error' in until) { log(until.error); process.exit(1); }
      untilMs = until.untilMs;
    }
    const model: string | null = opts.model ?? ref.readCodexDefaultModel();
    if (!model) {
      log('No --model given and ~/.codex/config.toml sets no `model`. Pass --model <name>.');
      process.exit(1);
    }
    const effort: string = opts.effort ?? ref.DEFAULT_REFERENCE_EFFORT;
    if (opts.localBand && !ref.OUTCOME_BUCKETS.includes(opts.localBand)) {
      log(`Invalid --local-band: ${opts.localBand} (success / partial / fail)`);
      process.exit(1);
    }
    const projects: string[] = typeof opts.project === 'string'
      ? opts.project.split(',').map((p: string) => p.trim()).filter(Boolean)
      : [];
    if (opts.project !== undefined && projects.length === 0) { log(`Invalid --project: ${opts.project}`); process.exit(1); }
    const retryParked = Boolean(opts.retryParked);
    const judge = ref.referenceJudgeTag(model, effort);
    const sample = ref.referenceSampleLabel({ category: opts.category, localBand: opts.localBand, projects });

    const plan = ref.planReferenceRun(apme.store, {
      judge, sample, untilMs, windowMs, limit, seed: String(opts.seed),
      category: opts.category, localBand: opts.localBand, projects, retryParked,
    });
    const asOf = new Date(untilMs).toISOString();
    log(`\n  Reference judge ${judge} · sample ${sample} · pool as of ${asOf}`);
    log(`  ${plan.pool.length} locally judged task(s) closed in the ${opts.since} before then; ${plan.scored.size} already scored by this judge in this sample; ` +
      `${plan.parked.size} parked after ${ref.REFERENCE_PARK_AFTER_FAILURES} failed attempts${plan.parked.size > 0 ? ' (--retry-parked sends them)' : ''}; ${plan.picks.length} picked.`);
    if (opts.expect !== undefined && String(opts.expect) !== plan.digest) {
      log(`  The picked list is ${plan.digest}, not ${opts.expect}: what the pool held at ${asOf} changed (a task re-categorized or removed). Nothing was sent; run the dry run again.\n`);
      process.exit(1);
    }
    if (plan.picks.length === 0) { log(''); return; }

    const secrets = readKnownTokens();
    if (!opts.run) {
      log(`  ${'Task'.padEnd(9)} ${'Project'.padEnd(16)} ${'Category'.padEnd(12)} ${'Agent'.padEnd(12)} ${'Local'.padEnd(6)} ${'Local judge'.padEnd(30)} Prompt`);
      let tokens = 0;
      for (const pick of plan.picks) {
        const input = ref.buildReferenceInput(apme.store, pick, secrets);
        const size = input.kind === 'ready'
          ? `${input.prompt.length} chars${input.redactions > 0 ? `, ${input.redactions} redacted` : ''}`
          : `skipped (${input.kind === 'declined' ? `declined: ${input.reason}` : 'missing'})`;
        if (input.kind === 'ready') tokens += ref.estimateCodexInputTokens(input.prompt);
        log(`  ${pick.taskId.slice(0, 8).padEnd(9)} ${(pick.project ?? '?').slice(0, 16).padEnd(16)} ${(pick.category ?? 'unknown').padEnd(12)} ${(pick.agentType ?? '?').padEnd(12)} ${pick.localOverall.toFixed(2).padEnd(6)} ${shortJudgeLabel(pick.localJudge).padEnd(30)} ${size}`);
      }
      log(`\n  Estimated input: ~${Math.round(tokens / 1000)}k tokens (the prompts, plus ~${Math.round(ref.CODEX_FIXED_INPUT_TOKENS / 1000)}k of Codex's own instructions per call).`);
      log('  --run sends each prompt above to the model behind your Codex login. Credentials with a recognizable');
      log('  shape are redacted (the count above); a credential with no such shape is sent as it is.');
      log('  To send exactly this list:');
      log(`    ${ref.referenceRunCommand({
        untilMs, since: String(opts.since), limit, model, effort, seed: String(opts.seed),
        category: opts.category, localBand: opts.localBand, projects,
        timeoutSec: opts.timeout === '300' ? undefined : timeoutSec, retryParked, digest: plan.digest,
      })}`);
      log('  This was a DRY RUN: nothing was sent.\n');
      return;
    }

    // Picks scored or parked after --until (an earlier run of this command)
    // are dropped, not replaced: a run never sends what its dry run did not list.
    const handled = ref.handledSince(apme.store, plan, { judge, sample, retryParked });
    const picks = plan.picks.filter((p) => !handled.has(p.taskId));
    if (handled.size > 0) log(`  ${handled.size} of them scored or parked since ${asOf}: not sent again.`);

    const pairs: Array<{ local: number; reference: number }> = [];
    let stoppedBecause: string | null = null;
    const { interrupted } = await ref.withInterruptAbort(async (signal) => {
      let index = 0;
      let failedInARow = 0;
      for (const pick of picks) {
        if (signal.aborted) break;
        index++;
        const tag = `  [${index}/${picks.length}] ${pick.taskId.slice(0, 8)}`;
        const input = ref.buildReferenceInput(apme.store, pick, secrets);
        if (input.kind !== 'ready') { log(`${tag} skipped (${input.kind === 'declined' ? `declined: ${input.reason}` : 'missing'})`); continue; }
        const schema = ref.verdictSchemaFromRubric(input.local.rubric.prompt);
        const result = await ref.runCodexJudge(input.prompt, { model, effort, schema, timeoutMs: timeoutSec * 1000, signal });
        const row = ref.referenceEvalRow({ pick, input, result, judge, sample, createdAt: Date.now() });
        if (!row) {
          // Interrupted, or Codex could not be started: nothing about the task.
          if (result.end === 'not_started') stoppedBecause = result.error;
          log(`${tag} ${result.end === 'interrupted' ? 'interrupted' : result.error}; nothing recorded`);
          break;
        }
        apme.store.insertReferenceEval(row);
        const category = (input.local.category ?? 'unknown').padEnd(12);
        const secs = `${Math.round(result.latencyMs / 1000)} s`;
        const redactNote = input.redactions > 0 ? `, ${input.redactions} redacted` : '';
        if (row.overall == null) {
          log(`${tag} ${category} failed after ${secs}: ${(row.error ?? 'unparseable verdict').slice(0, 160)}${redactNote}`);
          failedInARow++;
          if (failedInARow >= ref.REFERENCE_STOP_AFTER_CONSECUTIVE_FAILURES) {
            stoppedBecause = `${failedInARow} calls in a row failed, which is more likely Codex or the network than the tasks`;
            break;
          }
          continue;
        }
        failedInARow = 0;
        pairs.push({ local: pick.localOverall, reference: row.overall });
        log(`${tag} ${category} local ${pick.localOverall.toFixed(2)}  ref ${row.overall.toFixed(2)}  Δ ${signed2(pick.localOverall - row.overall)}  ${secs}${result.usage ? `, ${Math.round(result.usage.inputTokens / 1000)}k in` : ''}${redactNote}`);
      }
    }, (signal) => log(`\n  ${signal}: stopping the call in flight and every process it started…`));

    const stats = ref.computeAgreement(pairs);
    const parkedNow = ref.parkedReferenceTasks(apme.store.referenceFailureCounts(judge, sample), apme.store.referenceVerdictTaskIds(judge, sample));
    log(`\n  This run: n=${stats.n}, MAE ${score2(stats.mae)}, bias ${signed2(stats.bias)}, same outcome band ${stats.bucketAgreement == null ? '—' : `${Math.round(stats.bucketAgreement * 100)}%`}.`);
    log(`  Parked in this sample: ${parkedNow.size} task(s) after ${ref.REFERENCE_PARK_AFTER_FAILURES} failed attempts${parkedNow.size > 0 ? '; --retry-parked sends them again' : ''}.`);
    if (stoppedBecause) log(`  Stopped early: ${stoppedBecause}.`);
    log(`  Every reference verdict so far: agentdeck apme agreement${sample === 'uniform' ? '' : ` --sample ${sample}`}\n`);
    if (interrupted) process.exit(128 + (osConstants.signals[interrupted] ?? 0));
    if (stoppedBecause) process.exitCode = 1;
  });

apme
  .command('agreement')
  .description('How closely the local judge agrees with the reference judge (scores from `apme reference-judge`)')
  .option('--judge <tag>', 'Only this reference judge, e.g. codex:gpt-6-astra@high')
  .option('--sample <design>', 'Only this sampling design, e.g. uniform or local_band=fail')
  .option('--since <window>', 'Only reference verdicts made within this window')
  .option('--top <n>', 'Largest disagreements to list per judge', '5')
  .option('--json', 'Emit JSON instead of the report')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const { buildReferenceReports } = await import('./apme/reference-judge.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }
    let sinceMs: number | undefined;
    if (opts.since) {
      const windowMs = parseLookbackWindow(opts.since);
      if (windowMs == null) { log(`Unrecognized --since value: ${opts.since}`); process.exit(1); }
      sinceMs = Date.now() - windowMs;
    }
    const top = Number(opts.top);
    const rows = apme.store.listReferenceEvals({ judge: opts.judge, sample: opts.sample, sinceMs });
    const reports = buildReferenceReports(rows, {
      top: Number.isInteger(top) && top >= 0 ? top : 5,
      localSummary: (taskId) => apme.store.getTask(taskId)?.summary ?? null,
    });
    if (opts.json) {
      log(JSON.stringify({ judges: reports }, null, 2));
      return;
    }
    if (reports.length === 0) {
      log('\n  No reference verdicts yet. Run `agentdeck apme reference-judge` (dry run), then add --run.\n');
      return;
    }
    for (const report of reports) printReferenceReport(report);
    log('');
  });

/** A capture rate as text, rounded DOWN for the reason `coverageText` gives. */
export function captureRateText(part: number, whole: number): string {
  if (whole <= 0) return '—';
  return `${Math.floor((part / whole) * 100)}% of ${whole}`;
}

apme
  .command('coverage')
  .description('Per-agent coverage — whether each agent\'s work reached the judge with its reply and model')
  .option('--since <window>', 'Lookback window, e.g. 7d / 2w / 60d (default 30d, the judge drain\'s lookback)', '30d')
  .option('--json', 'Emit JSON instead of the table')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const { TASK_JUDGE_DRAIN_WINDOW_MS } = await import('./apme/runner.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const windowMs = parseLookbackWindow(opts.since);
    if (windowMs == null) { log(`Unrecognized --since value: ${opts.since}`); process.exit(1); }
    const nowMs = Date.now();
    const sinceMs = nowMs - windowMs;
    const agedCutoffMs = nowMs - TASK_JUDGE_DRAIN_WINDOW_MS;
    const rows = apme.store.agentCoverage({ sinceMs, agedCutoffMs });

    if (opts.json) {
      log(JSON.stringify({
        since: opts.since,
        sinceMs,
        drainWindowDays: TASK_JUDGE_DRAIN_WINDOW_MS / 86_400_000,
        // Rates travel with the counts, as in judge-health: the denominators
        // (finished turns; judged + waiting + aged out) are the instrument.
        agents: rows.map((r) => ({
          ...r,
          replyRate: r.finishedTurns > 0 ? r.repliedTurns / r.finishedTurns : null,
          modelRate: r.finishedTurns > 0 ? r.modelTurns / r.finishedTurns : null,
          coverage: judgeCoverage(r),
        })),
      }, null, 2));
      return;
    }
    if (rows.length === 0) { log(`\n  No APME data since ${localDay(sinceMs)} (--since ${opts.since}).\n`); return; }

    log(`\n  Work since ${localDay(sinceMs)} (--since ${opts.since}) — what each agent left for the judge`);
    log(`  ${'Agent'.padEnd(14)} ${'Runs'.padEnd(6)} ${'Turns'.padEnd(7)} ${'Reply'.padEnd(13)} ${'Model'.padEnd(13)} ${'Tasks'.padEnd(7)} ${'Judged'.padEnd(7)} ${'Declined'.padEnd(9)} ${'Waiting'.padEnd(8)} ${'AgedOut'.padEnd(8)} Coverage`);
    log(`  ${'─'.repeat(14)} ${'─'.repeat(6)} ${'─'.repeat(7)} ${'─'.repeat(13)} ${'─'.repeat(13)} ${'─'.repeat(7)} ${'─'.repeat(7)} ${'─'.repeat(9)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(9)}`);
    for (const r of rows) {
      log(`  ${r.agentType.slice(0, 14).padEnd(14)} ${String(r.runs).padEnd(6)} ${String(r.turns).padEnd(7)} ${captureRateText(r.repliedTurns, r.finishedTurns).padEnd(13)} ${captureRateText(r.modelTurns, r.finishedTurns).padEnd(13)} ${String(r.closedTasks).padEnd(7)} ${String(r.judged).padEnd(7)} ${String(r.declined).padEnd(9)} ${String(r.waiting).padEnd(8)} ${String(r.agedOut).padEnd(8)} ${coverageText(judgeCoverage(r))}`);
    }
    const reasons = rows
      .map((r) => {
        const parts = [
          r.declinedNoReply > 0 ? `no reply ${r.declinedNoReply}` : '',
          r.declinedAbortedOnly > 0 ? `aborted ${r.declinedAbortedOnly}` : '',
          r.declinedTrivial > 0 ? `trivial ${r.declinedTrivial}` : '',
          r.declinedNotificationOnly > 0 ? `notice-only ${r.declinedNotificationOnly}` : '',
        ].filter(Boolean);
        return parts.length > 0 ? `${r.agentType} (${parts.join(', ')})` : '';
      })
      .filter(Boolean);
    log('');
    if (reasons.length > 0) log(`  Declined by reason: ${reasons.join('; ')}`);
    log('  Reply    = finished turns (a Stop, or one recovered from the agent\'s own record) that kept the agent\'s reply');
    log('  Model    = finished turns that know which model served them — the scorecard ranks by the turn\'s model');
    log('  Declined = the judge correctly refused: no reply, aborted-only, trivial, or only background-task notices. Not a miss.');
    log('  Coverage = judged / (judged + waiting + aged out), as in judge-health. Declined rows are not in the denominator.');
    log('  An agent absent from the table recorded nothing in the window; docs/apme.md lists the agents with no APME producer.');
    log('');
  });

apme
  .command('judge')
  .description('Run evaluation on unevaluated runs')
  .option('--all', 'Judge all unevaluated runs (default: up to 10)')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const limit = opts.all ? 100 : 10;
    const pending = apme.store.listUnevaluatedRuns(limit);
    if (pending.length === 0) { log('All runs already evaluated.'); return; }

    log(`Evaluating ${pending.length} run(s)...`);
    let completed = 0;
    apme.runner.onResult((r) => {
      completed++;
      const tag = [r.layer1Ran && 'L1', r.layer2Ran && 'L2'].filter(Boolean).join('+') || 'skip';
      log(`  [${completed}/${pending.length}] ${r.runId.slice(0, 10)} → ${tag}${r.overall != null ? ` overall=${(r.overall * 100).toFixed(0)}%` : ''}`);
    });

    for (const run of pending) {
      apme.runner.enqueue({ runId: run.id, projectPath: run.projectPath ?? undefined });
    }
    await apme.runner.drain();
    log(`Done. ${completed} run(s) evaluated.`);
  });

apme
  .command('vibe <runId> <verdict>')
  .description('Submit vibe feedback (approve|reject|neutral)')
  .option('-n, --note <text>', 'Optional note')
  .action(async (runId: string, verdict: string, opts) => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    if (!['approve', 'reject', 'neutral'].includes(verdict)) {
      log('Verdict must be approve, reject, or neutral.'); process.exit(1);
    }
    // Support partial id
    let run = apme.store.getRun(runId);
    if (!run) {
      const all = apme.store.listRuns({ limit: 500 });
      const match = all.find(r => r.id.startsWith(runId));
      if (match) run = match;
    }
    if (!run) { log(`Run ${runId} not found.`); process.exit(1); }

    apme.store.insertVibe({
      runId: run.id,
      verdict: verdict as 'approve' | 'reject' | 'neutral',
      note: opts.note ?? null,
      ts: Date.now(),
    });
    log(`Vibe ${verdict} recorded for run ${run.id.slice(0, 10)}.`);
  });

apme
  .command('prune')
  .description(
    'Reclaim apme.sqlite disk space by clearing old tool payloads (#302). ' +
    'Rows are KEPT — only steps.payload and tool sample_events.payload are ' +
    'replaced with a small marker; runs/tasks/turns/evals are never touched. ' +
    'Default is a DRY RUN (reports what would be reclaimed and changes nothing); ' +
    'pass --apply to actually prune. There is no automatic or background ' +
    'pruning — this command must be run by hand (or from your own cron/launchd).',
  )
  .option('--older-than <days>', 'Age cutoff in days', String(APME_RETENTION.defaultDays))
  .option('--apply', 'Actually prune (default is dry-run)')
  .option('--vacuum', 'Run VACUUM after --apply, only if free disk space is >= 1.1x the file size')
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const { checkVacuumSpace } = await import('./apme/payload-prune.js');
    const apme = await initApme();
    if (!apme) { log('APME not available (better-sqlite3 missing)'); process.exit(1); }

    const days = Number(opts.olderThan);
    if (!Number.isFinite(days) || days <= 0) {
      log(`Invalid --older-than value: ${opts.olderThan} (must be a positive number of days)`);
      process.exit(1);
    }
    const cutoffMs = Date.now() - days * APME_RETENTION.dayMs;
    const fileSizeOf = (p: string): number => { try { return statSync(p).size; } catch { return 0; } };
    const sizeBefore = fileSizeOf(apme.store.dbPath);

    log('');
    log(`  ${apme.store.dbPath}`);
    log(`  Current file size: ${formatBytes(sizeBefore)}`);
    log(`  Pruning payloads older than ${days}d (before ${new Date(cutoffMs).toISOString()})`);
    log('  Kept forever, never touched: runs / tasks / turns / evals.');
    log('  Rows are never deleted — only payload content is replaced with a pruned marker.');
    log("  A row whose age is unknown (ts=0) is never a candidate — that would be a guess, not a measurement.");

    if (!opts.apply) {
      const preview = apme.store.previewPrune(cutoffMs);
      log('');
      log(`  ${'Table'.padEnd(24)} ${'Rows'.padEnd(10)} Payload bytes`);
      log(`  ${'steps'.padEnd(24)} ${String(preview.steps.rows).padEnd(10)} ${formatBytes(preview.steps.bytesBefore)}`);
      log(`  ${"sample_events (kind='tool')".padEnd(24)} ${String(preview.sampleEvents.rows).padEnd(10)} ${formatBytes(preview.sampleEvents.bytesBefore)}`);
      const totalRows = preview.steps.rows + preview.sampleEvents.rows;
      const totalBytes = preview.steps.bytesBefore + preview.sampleEvents.bytesBefore;
      log('');
      log(`  ${totalRows} rows, ~${formatBytes(totalBytes)} of payload would be reclaimed (marker overhead is negligible).`);
      log('  This was a DRY RUN — nothing changed. Re-run with --apply to prune for real.');
      log('  (Reclaiming the bytes on disk also needs --vacuum, or run `agentdeck apme prune --apply --vacuum`.)');
      log('');
      return;
    }

    const result = apme.store.applyPrune(cutoffMs);
    log('');
    log(`  Pruned ${result.steps.rows} steps rows: ${formatBytes(result.steps.bytesBefore)} -> ${formatBytes(result.steps.bytesAfter ?? 0)} of payload`);
    log(`  Pruned ${result.sampleEvents.rows} sample_events (kind='tool') rows: ${formatBytes(result.sampleEvents.bytesBefore)} -> ${formatBytes(result.sampleEvents.bytesAfter ?? 0)} of payload`);

    if (opts.vacuum) {
      const check = checkVacuumSpace(apme.store.dbPath);
      if (!check.ok) {
        log('');
        log(
          `  Skipping VACUUM: free disk space (${formatBytes(check.freeBytes)}) is below ` +
          `1.1x the current file size (${formatBytes(check.requiredBytes)} required). ` +
          'Free up space and re-run `agentdeck apme prune --vacuum` (with nothing new to ' +
          'prune, --apply is a no-op) to reclaim the bytes on disk.',
        );
      } else {
        log('  Running VACUUM (this rewrites the whole file; may take a while on a large store)...');
        apme.store.vacuum();
        log('  VACUUM complete.');
      }
    } else {
      log('  Skipped VACUUM (pass --vacuum to reclaim the freed bytes on disk — SQLite does not shrink the file on its own).');
    }

    const sizeAfter = fileSizeOf(apme.store.dbPath);
    log('');
    log(`  File size: ${formatBytes(sizeBefore)} -> ${formatBytes(sizeAfter)}`);
    log('');
  });

apme
  .command('export')
  .description('Export runs (default) or tasks as JSONL/CSV — dataset for offline analysis or meta-eval')
  .option('-n, --limit <n>', 'Maximum rows', '100')
  .option('-o, --output <file>', 'Output file (default: stdout)')
  .option('-b, --by <unit>', 'Row unit: run | task', 'run')
  .option('-f, --format <fmt>', 'Format: jsonl | csv', 'jsonl')
  .option('--closed-only', 'Tasks only: skip in-progress tasks (no ended_at)', false)
  .action(async (opts) => {
    const { initApme } = await import('./apme/index.js');
    const { writeFileSync: wfs } = await import('fs');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const limit = parseInt(opts.limit, 10) || 100;
    const by: 'task' | 'run' = opts.by === 'task' ? 'task' : 'run';
    const format: 'csv' | 'jsonl' = opts.format === 'csv' ? 'csv' : 'jsonl';

    let rows: Array<Record<string, unknown>>;
    if (by === 'task') {
      // Task-unit dataset: one row per task (group of turns between
      // boundary signals). This is the dataset format that supports
      // meaningful agent evaluation per the user requirement —
      // "의미 있는 단위의 세션을 데이터셋으로 저장".
      const tasks = apme.store.listAllTasks({ limit, closedOnly: !!opts.closedOnly });
      rows = tasks.map((t) => {
        const turns = apme.store.listTurnsForTask(t.id);
        const evals = apme.store.listEvalsForTask(t.id);
        const run = apme.store.getRun(t.runId);
        const vibe = apme.store.latestVibeForRun(t.runId);

        const axes: Record<string, number> = {};
        for (const e of evals) {
          if (e.layer === 'task_judge') axes[e.metric] = e.score;
        }
        const overallEval = evals.find((e) => e.layer === 'task_judge' && e.metric === 'overall');
        let reasoning: string | null = null;
        let done: string[] | null = null;
        let missed: string[] | null = null;
        if (overallEval?.raw) {
          try {
            const parsed = JSON.parse(overallEval.raw) as { reasoning?: string; done?: string[]; missed?: string[] };
            reasoning = parsed.reasoning ?? null;
            done = parsed.done ?? null;
            missed = parsed.missed ?? null;
          } catch { /* ignore parse failure */ }
        }

        const toolCalls = turns.reduce((n, tu) => n + ((tu.tool_calls as number | undefined) ?? 0), 0);
        const filesModified = turns.reduce((n, tu) => n + ((tu.files_modified as number | undefined) ?? 0), 0);
        const filesCreated = turns.reduce((n, tu) => n + ((tu.files_created as number | undefined) ?? 0), 0);
        const firstPrompt = (turns[0]?.prompt as string | undefined) ?? null;
        const lastResponse = (turns[turns.length - 1]?.response as string | undefined) ?? null;

        return {
          taskId: t.id,
          runId: t.runId,
          taskIndex: t.taskIndex,
          agentType: run?.agentType ?? null,
          modelId: run?.modelId ?? null,
          projectName: run?.projectName ?? null,
          taskCategory: t.taskCategory ?? run?.taskCategory ?? null,
          boundarySignal: t.boundarySignal,
          startedAt: t.startedAt,
          endedAt: t.endedAt,
          durationSec: t.endedAt ? Math.round((t.endedAt - t.startedAt) / 1000) : null,
          turnCount: turns.length,
          firstTurnIndex: t.firstTurnIndex,
          lastTurnIndex: t.lastTurnIndex,
          toolCalls,
          filesModified,
          filesCreated,
          firstPrompt: firstPrompt ? firstPrompt.slice(0, 500) : null,
          lastResponse: lastResponse ? lastResponse.slice(0, 500) : null,
          summary: t.summary ?? null,
          composite: t.compositeScore ?? null,
          outcome: t.outcome ?? null,
          axes,
          overall: axes.overall ?? null,
          reasoning,
          done,
          missed,
          vibeVerdict: vibe?.verdict ?? null,
          vibeNote: vibe?.note ?? null,
        };
      });
    } else {
      const runRows = apme.store.listRuns({ limit });
      rows = runRows.map((r) => {
        const evals = apme.store.listEvalsForRun(r.id);
        const vibe = apme.store.latestVibeForRun(r.id);
        return { ...r, evals, vibe };
      });
    }

    const output = format === 'csv' ? rowsToCsv(rows) : rowsToJsonl(rows);
    if (opts.output) {
      wfs(opts.output, output, 'utf-8');
      log(`Exported ${rows.length} ${by}(s) to ${opts.output} (${format})`);
    } else {
      process.stdout.write(output);
    }
  });

function rowsToJsonl(rows: Array<Record<string, unknown>>): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

function rowsToCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return '';
  const headerSet = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) headerSet.add(k);
  const headers = Array.from(headerSet);
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[,"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines: string[] = [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => escape(r[h])).join(',')),
  ];
  return lines.join('\n') + '\n';
}

apme
  .command('rubric')
  .description('Show current judge rubric')
  .action(async () => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const rubric = apme.store.getCurrentRubric('general');
    if (!rubric) { log('No rubric seeded.'); return; }

    log(`\n  Rubric v${rubric.version} (purpose: ${rubric.purpose})`);
    log(`  Created: ${new Date(rubric.createdAt).toISOString()}`);
    if (rubric.parentVer) log(`  Parent: v${rubric.parentVer}`);
    if (rubric.notes) log(`  Notes: ${rubric.notes}`);
    log(`\n  Weights: ${rubric.weights}`);
    log(`\n  Prompt:\n${rubric.prompt.split('\n').map(l => '    ' + l).join('\n')}`);
  });

apme
  .command('tag <runId> <category>')
  .description('Override task category for a run (user label)')
  .action(async (runId: string, category: string) => {
    const { initApme, TASK_CATEGORIES } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    // Support partial id
    let run = apme.store.getRun(runId);
    if (!run) {
      const all = apme.store.listRuns({ limit: 500 });
      const match = all.find(r => r.id.startsWith(runId));
      if (match) run = match;
    }
    if (!run) { log(`Run ${runId} not found.`); process.exit(1); }

    if (!TASK_CATEGORIES.includes(category as any) && category !== 'unknown') {
      log(`Known categories: ${TASK_CATEGORIES.join(', ')}`);
      log(`You can also use any custom string.`);
    }
    apme.store.updateRun(run.id, {
      taskCategory: category,
      taskCategorySource: 'user',
    });
    log(`Tagged run ${run.id.slice(0, 10)} as "${category}" (source: user).`);
  });

apme
  .command('reclassify')
  .description('Re-classify all runs using the current rule-based classifier')
  .option('--force', 'Overwrite user-tagged runs too')
  .action(async (opts) => {
    const { initApme, classifyRun } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const runs = apme.store.listRuns({ limit: 5000 });
    let updated = 0;
    let skipped = 0;
    for (const r of runs) {
      if (!opts.force && r.taskCategorySource === 'user') {
        skipped++;
        continue;
      }
      const { signals, category } = classifyRun(apme.store, r.id);
      apme.store.updateRun(r.id, {
        taskSignals: JSON.stringify(signals),
        taskCategory: category,
        taskCategorySource: 'auto',
      });
      updated++;
    }
    log(`Reclassified ${updated} run(s).${skipped > 0 ? ` Skipped ${skipped} user-tagged (use --force to overwrite).` : ''}`);
  });

apme
  .command('categories')
  .description('Show task category scorecard (model × category performance)')
  .action(async () => {
    const { initApme } = await import('./apme/index.js');
    const apme = await initApme();
    if (!apme) { log('APME not available'); process.exit(1); }

    const cards = apme.store.categoryScorecard();
    if (cards.length === 0) { log('No category data yet.'); return; }

    log(`\n  ${'Category'.padEnd(16)} ${'Model'.padEnd(22)} ${'Runs'.padEnd(6)} ${'Score'.padEnd(8)} ${'Tests'.padEnd(8)} Cost`);
    log(`  ${'─'.repeat(16)} ${'─'.repeat(22)} ${'─'.repeat(6)} ${'─'.repeat(8)} ${'─'.repeat(8)} ${'─'.repeat(8)}`);
    for (const c of cards) {
      const score = c.avgOverall != null ? `${(c.avgOverall * 100).toFixed(0)}%` : '—';
      const tests = c.avgTestsPass != null ? `${(c.avgTestsPass * 100).toFixed(0)}%` : '—';
      const cost = c.totalCost != null ? `$${c.totalCost.toFixed(2)}` : '—';
      log(`  ${c.taskCategory.padEnd(16)} ${c.modelId.slice(0, 22).padEnd(22)} ${String(c.runs).padEnd(6)} ${score.padEnd(8)} ${tests.padEnd(8)} ${cost}`);
    }
  });

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  const thisFile = fileURLToPath(import.meta.url);
  try {
    return realpathSync(thisFile) === realpathSync(process.argv[1]);
  } catch {
    return thisFile === process.argv[1];
  }
}

export async function runCli(argv: string[] = process.argv): Promise<void> {
  if (argv.slice(2).length === 0) {
    void notifyUpdate(packageJson.version);
    await showDefaultStatusOrHelp();
    return;
  }
  program.parse(applyGlobalEnvArgs(argv));
}

export { program };

if (isMainModule()) {
  void runCli();
}
