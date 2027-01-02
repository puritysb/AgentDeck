import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { distBuildId, findSourceCheckout } from './daemon-build-identity.js';
import { hasVerifiedHealthOwner } from './local-peer.js';
import { probeDaemonHealth, readDaemonInfo } from './session-registry.js';
import { satisfiesRange } from './version-check.js';

const root = resolve(import.meta.dirname, '..');
const bridge = '@agentdeck/bridge';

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
      && health.build && hasVerifiedHealthOwner(health)) return `${info.pid}/${health.build}`;
}

async function runningTarget(build: string | null): Promise<string | undefined> {
  if (!build) return;
  const info = readDaemonInfo();
  if (!info) return;
  const health = await probeDaemonHealth(info.httpPort ?? info.port, 'status');
  if (health?.build === build) return updateTarget(info, health);
}

export async function updateCli(current: string, opts: { check?: boolean; restart?: boolean }): Promise<void> {
  const source = findSourceCheckout();
  if (source && !opts.check) {
    throw new Error('Source checkout detected. Update the checkout, run pnpm build, then agentdeck daemon restart.');
  }
  const latest = npm(['view', bridge + '@latest', 'version', '--prefer-online']);
  const stable = /^\d+\.\d+\.\d+$/;
  if (!stable.test(latest) || !stable.test(current)) throw new Error('Expected stable npm versions (x.y.z).');
  console.log(`AgentDeck CLI and daemon: installed ${current}, npm latest ${latest}.`);
  if (!satisfiesRange(latest, '>' + current)) {
    console.log(current === latest ? 'Already up to date.' : 'Installed version is newer. Skipping downgrade.');
    return;
  }
  if (opts.check) {
    console.log(source ? 'Update your source checkout.' : 'Run agentdeck update to install it.');
    return;
  }

  const prefix = installPrefix();
  const target = opts.restart === false ? undefined : await runningTarget(distBuildId());
  console.log(`Installing ${bridge}@${latest} in ${prefix}…`);
  npm(['install', '-g', bridge + '@' + latest], prefix);
  const installed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  if (installed.name !== bridge || installed.version !== latest) {
    throw new Error('Could not verify the update at this CLI path. Check your npm prefix and PATH.');
  }
  console.log(`Installed AgentDeck ${latest}.`);
  if (!target) {
    console.log('No restart attempted. If a CLI daemon is running, apply the update with agentdeck daemon restart.');
    return;
  }
  // Re-enter the installed CLI so the supervisor sees the new build identity.
  execFileSync(process.execPath, [join(root, 'dist', 'cli.js'), 'daemon', 'restart'], {
    stdio: 'inherit', windowsHide: true, timeout: 240_000,
    env: { ...process.env, AGENTDECK_UPDATE_TARGET: target },
  });
}
