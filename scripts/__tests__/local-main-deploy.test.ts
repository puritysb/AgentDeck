import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { realpathSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beforeSwap, detachedEnv, hasAppStoreReceipt, installMacApp, isDeploymentBackup, isRunnerTestHost, launchInstalledApp, pruneAppBackups, validateCheckout, waitForDaemonHealth, waitForTestHosts } from '../deploy-local-main.mjs';

const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentdeck-deploy-test-')));
  roots.push(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'master');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  const commit = (body: string) => {
    writeFileSync(join(root, 'source.txt'), body);
    git('add', 'source.txt');
    git('-c', 'commit.gpgsign=false', 'commit', '-m', body);
    return git('rev-parse', 'HEAD');
  };
  const sha = commit('initial');
  git('update-ref', 'refs/remotes/origin/master', sha);
  return { root, git, sha, commit };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('local deployment checkout ownership', () => {
  it('accepts an older queued event but deploys the newest main commit', () => {
    const f = fixture();
    const latest = f.commit('new main');
    f.git('update-ref', 'refs/remotes/origin/master', latest);
    expect(validateCheckout(f.root, f.sha)).toBe(latest);
  });
  it('refuses tracked edits without changing another session’s file', () => {
    const f = fixture();
    writeFileSync(join(f.root, 'source.txt'), 'in progress');
    expect(() => validateCheckout(f.root, f.sha)).toThrow('Tracked changes belong to another session: source.txt');
    expect(f.git('diff')).toContain('in progress');
  });
  it('ignores a rewritten scheme it never builds, and still refuses its own', () => {
    const f = fixture();
    const schemes = 'apple/AgentDeck.xcodeproj/xcshareddata/xcschemes';
    mkdirSync(join(f.root, schemes), { recursive: true });
    for (const name of ['AgentDeck_watchOS', 'AgentDeck_macOS']) writeFileSync(join(f.root, schemes, `${name}.xcscheme`), 'generated');
    f.git('add', 'apple');
    const sha = f.commit('schemes');
    f.git('update-ref', 'refs/remotes/origin/master', sha);

    writeFileSync(join(f.root, schemes, 'AgentDeck_watchOS.xcscheme'), 'saved by Xcode');
    expect(validateCheckout(f.root, sha)).toBe(sha);
    expect(readFileSync(join(f.root, schemes, 'AgentDeck_watchOS.xcscheme'), 'utf8')).toBe('saved by Xcode');

    writeFileSync(join(f.root, schemes, 'AgentDeck_macOS.xcscheme'), 'saved by Xcode');
    expect(() => validateCheckout(f.root, sha)).toThrow(/session: apple\/.*AgentDeck_macOS\.xcscheme$/);
  });
  it('reports the check on stdout only when it ran and passed', () => {
    const f = fixture();
    // The workflow runs a copy from its temp directory, which may be a symlink.
    const directory = mkdtempSync(join(tmpdir(), 'agentdeck-deploy-check-'));
    const copy = join(directory, 'deploy-check.mjs');
    writeFileSync(copy, readFileSync('scripts/deploy-local-main.mjs'));
    try {
      const check = () => spawnSync(process.execPath, [copy, '--check-changes'],
        { cwd: f.root, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
      expect(check().stdout.trim()).toBe('unchanged');
      writeFileSync(join(f.root, 'source.txt'), 'in progress');
      const refused = check();
      expect(refused.status).toBe(1);
      expect(refused.stdout).toBe('');
      expect(refused.stderr).toContain('::error::Tracked changes belong to another session: source.txt');
    } finally { rmSync(directory, { recursive: true }); }
  });
  it('refuses a task branch or a local-only commit', () => {
    const f = fixture();
    f.git('checkout', '-b', 'codex/other-session');
    expect(() => validateCheckout(f.root, f.sha)).toThrow('requires master');
    f.git('checkout', 'master');
    f.commit('unmerged local work');
    expect(() => validateCheckout(f.root, f.sha)).toThrow('differs from origin/master');
  });
  it('rejects a trigger from an unmerged branch', () => {
    const f = fixture();
    f.git('checkout', '-b', 'codex/unmerged');
    const unmerged = f.commit('unmerged');
    f.git('checkout', 'master');
    expect(() => validateCheckout(f.root, unmerged)).toThrow();
  });
  it('permits untracked development diagnostics', () => {
    const f = fixture();
    writeFileSync(join(f.root, 'local-diagnostics.txt'), 'owned by another session');
    expect(validateCheckout(f.root, f.sha)).toBe(f.sha);
  });
});

describe('local deployment runtime handover', () => {
  it('leaves only the dedicated runner’s exact XCTest hosts out of handover', () => {
    const temp = '/runner/_work/_temp';
    const debug = join(temp, 'AgentDeckDerivedData/Build/Products/Debug/AgentDeck.app');
    expect(isRunnerTestHost(debug, temp)).toBe(true);
    expect(isRunnerTestHost(debug.replace('Debug', 'DotPreviewRelease'), temp)).toBe(true);
    expect(isRunnerTestHost(debug.replace('DerivedData', 'CloudKitDerivedData').replace('Debug', 'CloudKitPoCDebug'), temp)).toBe(true);
    expect(isRunnerTestHost(debug, undefined)).toBe(false);
    expect(isRunnerTestHost(debug, '/other/_work/_temp')).toBe(false);
    expect(isRunnerTestHost(debug.replace('Debug', 'Release'), temp)).toBe(false);
    expect(isRunnerTestHost('/Applications/AgentDeck.app', temp)).toBe(false);
  });
  it('waits through successive XCTest hosts and returns the current installed and external copies', async () => {
    const temp = '/runner/_work/_temp';
    const debug = { pid: 12, path: join(temp, 'AgentDeckDerivedData/Build/Products/Debug/AgentDeck.app') };
    const installed = { pid: 42, path: '/Applications/AgentDeck.app' };
    const other = { pid: 34, path: '/other/AgentDeck.app' };
    const copies = vi.fn().mockReturnValueOnce([installed, debug])
      .mockReturnValueOnce([{ ...debug, pid: 13, path: debug.path.replace('Debug', 'DotPreviewRelease') }])
      .mockReturnValue([installed, other]);
    const sleep = vi.fn(async () => {});
    expect(await waitForTestHosts(copies, temp, { sleep })).toEqual([installed, other]);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('fails closed if XCTest never finishes or the process list becomes unreadable', async () => {
    let time = 0;
    const host = { pid: 7, path: '/runner/AgentDeckDerivedData/Build/Products/Debug/AgentDeck.app' };
    const options = { now: () => time, timeoutMs: 15, intervalMs: 10, sleep: async (ms: number) => { time += ms; } };
    await expect(waitForTestHosts(() => [host], '/runner', options)).rejects.toThrow('PID 7');
    expect(time).toBe(15);
    const denied = vi.fn().mockReturnValueOnce([host]).mockImplementation(() => { throw Error('denied'); });
    await expect(waitForTestHosts(denied, '/runner', options)).rejects.toThrow('denied');
  });

  it('keeps a surviving installed app during recovery even if a new test is running', async () => {
    const target = '/Applications/AgentDeck.app';
    const copies = [{ pid: 7, path: '/runner/AgentDeckDerivedData/Build/Products/Debug/AgentDeck.app' },
      { pid: 8, path: target }];
    const ready = await waitForTestHosts(() => copies, '/runner', { alreadyRunning: target, timeoutMs: 0 });
    const run = vi.fn();
    launchInstalledApp(target, run, {}, () => ready);
    expect(run).not.toHaveBeenCalled();
  });

  it('hands over only the runner’s archived copies', () => {
    const { root } = fixture();
    for (const [path, expected] of [
      ['diagnostics/release-candidates/npm-2.1.3/mac-app-backups/AgentDeck 2.app', true],
      ['diagnostics/backups/AgentDeck-1795094507375.app', true],
      ['diagnostics/release-candidates/npm-2.1.3/mac-app-backups/public-store/AgentDeck.app', false],
      ['apple/DerivedData/Build/Products/Debug/AgentDeck.app', false],
    ] as const) {
      const app = join(root, path);
      mkdirSync(app, { recursive: true });
      expect(isDeploymentBackup(root, app)).toBe(expected);
    }
  });

  it('requests a new instance of the exact installed app without inheriting runner cleanup', () => {
    const run = vi.fn();
    const env = { RUNNER_TRACKING_ID: 'github_1234', PATH: '/usr/bin' };
    launchInstalledApp('/Applications/AgentDeck.app', run, env, () => []);
    expect(run).toHaveBeenCalledExactlyOnceWith('open-app', 'open',
      ['-n', '/Applications/AgentDeck.app'], 60_000,
      { PATH: '/usr/bin', RUNNER_TRACKING_ID: '' });
    expect(env.RUNNER_TRACKING_ID).toBe('github_1234');
  });

  it('keeps the exact installed process during recovery from a quit timeout', () => {
    const run = vi.fn();
    launchInstalledApp('/Applications/AgentDeck.app', run, {}, () => [{ path: '/Applications/AgentDeck.app', pid: 42 }]);
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses a new instance when the installed-process probe is unreadable', () => {
    const run = vi.fn();
    const denied = Object.assign(new Error('probe denied'), { status: 2 });
    expect(() => launchInstalledApp('/Applications/AgentDeck.app', run, {}, () => { throw denied; })).toThrow(denied);
    expect(run).not.toHaveBeenCalled();
  });

  it('launches the app outside the runner job so job cleanup cannot kill it', () => {
    const env = detachedEnv({ RUNNER_TRACKING_ID: 'github_1234', PATH: '/usr/bin' });
    expect(env.RUNNER_TRACKING_ID).toBe('');
    expect(env.PATH).toBe('/usr/bin');
  });

  const healthy = (body: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => body });

  it('keeps probing a daemon that is still starting instead of failing the deployment', async () => {
    let clock = 0;
    const answers = [
      () => { throw new Error('The operation was aborted due to timeout'); },
      () => healthy({ pid: 41, build: 'old' }),
      () => healthy({ pid: 42, build: 'new' }),
    ];
    const registries = [{ port: 9120, pid: 41 }, { port: 9120, pid: 41 }, { port: 9120, pid: 42 }];
    let attempt = 0;
    const result = await waitForDaemonHealth({
      build: 'new',
      readRegistry: () => registries[Math.min(attempt, registries.length - 1)],
      fetchImpl: async () => answers[attempt++](),
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
    });
    expect(result.health).toEqual({ pid: 42, build: 'new' });
    expect(attempt).toBe(3);
  });

  it('fails with the last reason once the deadline passes', async () => {
    let clock = 0;
    await expect(waitForDaemonHealth({
      build: 'new',
      readRegistry: () => ({ port: 9120, pid: 7 }),
      fetchImpl: async () => healthy({ pid: 7, build: 'old' }),
      deadlineMs: 3_000,
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
    })).rejects.toThrow('build old differs from installed new');
  });

  it('fails a deployment when the restarted daemon stops responding after its first healthy probe', async () => {
    let clock = 0;
    const fetchImpl = vi.fn(async () => {
      if (clock >= 30_000) throw new Error('Health request timed out');
      return healthy({ pid: 42, build: 'new' });
    });
    await expect(waitForDaemonHealth({
      build: 'new',
      readRegistry: () => ({ port: 9120, pid: 42 }),
      fetchImpl,
      deadlineMs: 30_000,
      stableForMs: 45_000,
      intervalMs: 5000,
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
    })).rejects.toThrow('Health request timed out');
    expect(clock).toBe(75_000);
  });

  it('discards the staged app when a step before the swap fails, and keeps it otherwise', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentdeck-staged-')));
    roots.push(dir);
    const staged = join(dir, 'AgentDeck.deploy-staged.app');
    const stage = () => mkdirSync(join(staged, 'Contents'), { recursive: true });
    const quitTimeout = new Error('Installed app did not quit; preserving it');
    await expect(beforeSwap(staged, async () => { stage(); throw quitTimeout; })).rejects.toBe(quitTimeout);
    expect(existsSync(staged)).toBe(false);
    // A step that fails before anything was copied still reports its own error.
    const noSource = new Error('stage-app failed');
    await expect(beforeSwap(staged, async () => { throw noSource; })).rejects.toBe(noSource);
    await beforeSwap(staged, async () => { stage(); });
    expect(existsSync(staged)).toBe(true);
  });

  it('keeps the newest app backups and leaves unrelated files alone', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentdeck-backups-')));
    roots.push(dir);
    for (const stamp of [100, 400, 200, 300, 50]) mkdirSync(join(dir, `AgentDeck-${stamp}.app`, 'Contents'), { recursive: true });
    writeFileSync(join(dir, 'notes.txt'), 'keep');
    expect(pruneAppBackups(dir, 3).sort()).toEqual(['AgentDeck-100.app', 'AgentDeck-50.app']);
    expect(readdirSync(dir).sort()).toEqual(['AgentDeck-200.app', 'AgentDeck-300.app', 'AgentDeck-400.app', 'notes.txt']);
    expect(pruneAppBackups(join(dir, 'missing'))).toEqual([]);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });
});

describe('macOS installation provenance and recovery', () => {
  function appFixture() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentdeck-store-deploy-')));
    roots.push(dir);
    const target = join(dir, 'AgentDeck.app');
    const staged = join(dir, 'AgentDeck.deploy-staged.app');
    const backup = join(dir, 'AgentDeck-123.app');
    mkdirSync(target);
    writeFileSync(join(target, 'build'), '9401');
    const receipt = () => {
      mkdirSync(join(target, 'Contents/_MASReceipt'), { recursive: true });
      writeFileSync(join(target, 'Contents/_MASReceipt/receipt'), 'store receipt');
    };
    const prepare = vi.fn(async () => { mkdirSync(staged); writeFileSync(join(staged, 'build'), 'development'); });
    const quit = vi.fn(async () => {});
    const launch = vi.fn(async () => {});
    return { target, staged, backup, receipt, prepare, quit, launch };
  }

  it('never stages, quits or replaces a Store app, including when an old stage is present', async () => {
    const f = appFixture(); f.receipt(); mkdirSync(f.staged);
    const rename = vi.fn();
    expect(await installMacApp({ ...f, rename })).toEqual({ action: 'preserved-app-store', backup: null });
    for (const action of [f.prepare, f.quit, f.launch, rename]) expect(action).not.toHaveBeenCalled();
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('9401');
    expect(readFileSync(join(f.target, 'Contents/_MASReceipt/receipt'), 'utf8')).toBe('store receipt');
    expect(existsSync(f.staged)).toBe(true); // Does not remove an interrupted deployment's evidence.
  });

  it('does not treat a failed receipt probe as a development installation', () => {
    const denied = Object.assign(new Error('receipt denied'), { code: 'EACCES' });
    expect(() => hasAppStoreReceipt('/unused', () => { throw denied; })).toThrow(denied);
    expect(hasAppStoreReceipt('/unused', () => { throw Object.assign(new Error(), { code: 'ENOENT' }); })).toBe(false);
  });

  it('protects a Store install that appears while preparing the development build', async () => {
    const f = appFixture();
    const prepare = async () => { await f.prepare(); f.receipt(); };
    await expect(installMacApp({ ...f, prepare })).rejects.toThrow('App Store installation appeared');
    expect(f.quit).not.toHaveBeenCalled(); expect(f.launch).not.toHaveBeenCalled();
    expect(existsSync(f.staged)).toBe(false);
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('9401');
  });

  it('cleans its stage and relaunches the original when moving the backup is denied', async () => {
    const f = appFixture();
    const denied = Object.assign(new Error('rename denied'), { code: 'EACCES' });
    await expect(installMacApp({ ...f, rename: () => { throw denied; } })).rejects.toThrow(denied);
    expect(f.quit).toHaveBeenCalledOnce(); expect(f.launch).toHaveBeenCalledOnce();
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('9401');
    expect(existsSync(f.staged)).toBe(false); expect(existsSync(f.backup)).toBe(false);
  });

  it('restores the backup and cleans its stage when installing the staged app fails', async () => {
    const f = appFixture();
    const rename = (from: string, to: string) => {
      if (from === f.staged) throw new Error('swap denied');
      renameSync(from, to);
    };
    await expect(installMacApp({ ...f, rename })).rejects.toThrow('swap denied');
    expect(f.launch).toHaveBeenCalledOnce();
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('9401');
    expect(existsSync(f.staged)).toBe(false); expect(existsSync(f.backup)).toBe(false);
  });

  it('still replaces a development app and retains the previous build', async () => {
    const f = appFixture();
    expect(await installMacApp(f)).toEqual({ action: 'replaced-development', backup: f.backup });
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('development');
    expect(readFileSync(join(f.backup, 'build'), 'utf8')).toBe('9401');
    expect(f.quit).toHaveBeenCalledOnce(); expect(f.launch).toHaveBeenCalledOnce();
    expect(existsSync(f.staged)).toBe(false);
  });

  it('rolls back a new build that fails to launch', async () => {
    const f = appFixture();
    const launch = vi.fn().mockRejectedValueOnce(new Error('launch failed')).mockResolvedValueOnce(undefined);
    await expect(installMacApp({ ...f, launch })).rejects.toThrow('launch failed');
    expect(launch).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(f.target, 'build'), 'utf8')).toBe('9401');
    expect(existsSync(f.staged)).toBe(false);
  });

  it('keeps both recovery copies when restoring the backup fails', async () => {
    const f = appFixture();
    const rename = (from: string, to: string) => {
      if (from === f.staged || from === f.backup) throw new Error('recovery denied');
      renameSync(from, to);
    };
    await expect(installMacApp({ ...f, rename })).rejects.toThrow('recovery denied');
    expect(readFileSync(join(f.backup, 'build'), 'utf8')).toBe('9401');
    expect(readFileSync(join(f.staged, 'build'), 'utf8')).toBe('development');
    expect(f.launch).not.toHaveBeenCalled();
  });
});
