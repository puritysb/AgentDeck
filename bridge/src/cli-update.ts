import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmdirSync, statSync } from 'node:fs';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { distBuildId, findSourceCheckout } from './daemon-build-identity.js';
import { hasVerifiedHealthOwner } from './local-peer.js';
import { getDataDir, probeDaemonHealth, readDaemonInfo } from './session-registry.js';
import { atomicWritePrivateFile } from './private-files.js';
import { satisfiesRange } from './version-check.js';

const root = resolve(import.meta.dirname, '..');
const bridge = '@agentdeck/bridge';
const stable = /^\d+\.\d+\.\d+$/;
const latestArgs = ['view', bridge + '@latest', 'version', '--prefer-online', '--fetch-retries=0'];
const cli = join(root, 'dist', 'cli.js');

export function newerRelease(current: string, version: string): boolean {
  return stable.test(current) && stable.test(version) && satisfiesRange(version, '>' + current);
}

// Claim the interval before the request. Concurrent shells and offline starts
// should neither flood the registry nor interfere with the requested command.
export async function notifyUpdate(current: string): Promise<void> {
  if (!process.stderr.isTTY || !process.stdout.isTTY || process.env.CI ||
      process.env.AGENTDECK_NO_UPDATE_CHECK === '1' || findSourceCheckout()) return;
  try {
    const dir = getDataDir();
    const marker = join(dir, 'update-check');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Serialize the freshness check and atomic replacement, never the npm
    // request. A crash during this short section blocks at most today's lock.
    const day = 86_400_000;
    const lock = join(dir, `update-check-${Math.floor(Date.now() / day)}.lock`);
    mkdirSync(lock, { mode: 0o700 });
    try {
      const last = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
      if (last !== undefined && Date.now() - last < day) return;
      atomicWritePrivateFile(marker, '');
    } finally {
      rmdirSync(lock);
    }
    const { stdout } = await promisify(execFile)('npm', latestArgs, {
      cwd: homedir(), windowsHide: true, shell: process.platform === 'win32',
      timeout: 3000, encoding: 'utf8', maxBuffer: 65536,
    });
    const latest = stdout.trim();
    if (newerRelease(current, latest)) {
      console.error(`AgentDeck ${latest} is available (installed ${current}). Run agentdeck update.`);
    }
  } catch { /* optional notice */ }
}

function npm(args: string[], prefix?: string): string {
  // Only fixed arguments and a validated numeric version reach cmd.exe.
  // Keep paths out of the shell, and ignore the caller's project .npmrc.
  const install = args[0] === 'install';
  const output = execFileSync('npm', args, {
    cwd: homedir(), windowsHide: true, shell: process.platform === 'win32',
    env: prefix ? { ...process.env, npm_config_prefix: prefix } : process.env,
    encoding: 'utf8', timeout: install ? 180_000 : 20_000,
    stdio: ['ignore', install ? 'inherit' : 'pipe', 'inherit'],
  });
  return output?.trim() ?? '';
}

function installPrefix(): string {
  const user = join(homedir(), '.agentdeck', 'npm');
  for (const prefix of [user, npm(['prefix', '-g'])]) {
    if (!prefix) continue;
    const modules = process.platform === 'win32' ? prefix : join(prefix, 'lib');
    try {
      if (realpathSync(join(modules, 'node_modules', bridge)) === root) return prefix;
    } catch { /* absent or inaccessible */ }
  }
  throw new Error('Cannot match this CLI to an npm installation. Use its original package manager.');
}

export function updateTarget(
  info: ReturnType<typeof readDaemonInfo>,
  health: Awaited<ReturnType<typeof probeDaemonHealth>>,
): string | undefined {
  if (info && health?.mode === 'daemon' && health.isSwift === false && health.pid === info.pid
      && health.build && hasVerifiedHealthOwner(health)) return `${info.pid}/${health.build}/${info.httpPort ?? info.port}`;
}

async function runningDaemon() {
  const info = readDaemonInfo();
  if (!info) return;
  const health = await probeDaemonHealth(info.httpPort ?? info.port, 'status');
  const target = updateTarget(info, health);
  if (!health || !target || !health.build || !/^[a-f0-9]{12}$/.test(health.build)) return;
  const version = health.packageVersion;
  return { target, build: health.build, version: typeof version === 'string' && stable.test(version) ? version : undefined };
}

export async function updateCli(current: string, opts: { check?: boolean; restart?: boolean }): Promise<void> {
  const source = findSourceCheckout();
  if (source && !opts.check) {
    throw new Error('Source checkout detected. Update the checkout, run pnpm build, then agentdeck daemon restart.');
  }
  const running = await runningDaemon();
  const build = running && distBuildId();
  console.log(`Installed CLI ${current}. ` + (running
    ? `Running Node daemon ${running.version ?? '(version unknown)'} (build ${running.build}).`
    : 'No verified Node daemon detected.'));
  if (running && ((build && build !== running.build) || (running.version && running.version !== current))) {
    console.log('The running daemon differs from the installed CLI. Check agentdeck diag native and agentdeck daemon status before running agentdeck daemon restart.');
  }
  const latest = npm(latestArgs);
  if (!stable.test(latest) || !stable.test(current)) throw new Error('Expected stable npm versions (x.y.z).');
  if (!newerRelease(current, latest)) {
    console.log(current === latest ? 'The installed CLI is up to date.' : 'Installed version is newer. Skipping downgrade.');
    return;
  }
  if (opts.check) {
    console.log(`AgentDeck ${latest} is available. ` + (source ? 'Update your source checkout.' : 'Run agentdeck update to install it.'));
    return;
  }
  installRelease(current, latest, opts.restart !== false && running && running.build === build ? running.target : undefined);
}

// Compatibility updates use the same package, prefix, version and native checks.
// Only the explicit update command can request a daemon restart.
export function installRelease(current: string, latest: string, target?: string): void {
  if (findSourceCheckout() || !newerRelease(current, latest)) {
    throw new Error('Automatic installation requires an npm installation and a newer stable version.');
  }
  const prefix = installPrefix();
  console.log(`Installing ${bridge}@${latest} in ${prefix}…`);
  npm(['install', '-g', bridge + '@' + latest], prefix);
  const installed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (installed.name !== bridge || installed.version !== latest) {
    throw new Error('Could not verify the update at this CLI path. Check your npm prefix and PATH.');
  }
  console.log(`Installed AgentDeck ${latest}.`);
  try {
    const report = JSON.parse(execFileSync(process.execPath, [cli, 'diag', 'native', '--json'], {
      encoding: 'utf8', windowsHide: true, timeout: 20_000,
    }));
    if (report.ok !== true || report.betterSqlite3?.status !== 'ready') throw new Error('Native database unavailable');
  } catch {
    throw new Error('Installed files failed native verification. No restart attempted. Run agentdeck diag native for recovery.');
  }
  if (!target) {
    console.log('No restart attempted. If a CLI daemon is running, apply the update with agentdeck daemon restart.');
    return;
  }
  // Re-enter the installed CLI so the supervisor sees the new build identity.
  execFileSync(process.execPath, [cli, 'daemon', 'restart'], {
    stdio: 'inherit', windowsHide: true, timeout: 240_000,
    env: { ...process.env, AGENTDECK_UPDATE_TARGET: target },
  });
}
