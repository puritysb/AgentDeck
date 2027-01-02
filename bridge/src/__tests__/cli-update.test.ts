import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { updateCli, updateTarget, installRelease, notifyUpdate } from '../cli-update.js';

const mocks = vi.hoisted(() => ({
  mkdir: vi.fn(), release: vi.fn(), write: vi.fn(),
  notice: vi.fn(), stat: vi.fn(), exec: vi.fn(), realpath: vi.fn(), read: vi.fn(), source: vi.fn(), probe: vi.fn(), owner: vi.fn(),
}));
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec, execFile: mocks.notice }));
vi.mock('node:fs', () => ({ statSync: mocks.stat, mkdirSync: mocks.mkdir, rmdirSync: mocks.release, realpathSync: mocks.realpath, readFileSync: mocks.read }));
vi.mock('../private-files.js', () => ({ atomicWritePrivateFile: mocks.write }));
vi.mock('../daemon-build-identity.js', () => ({ distBuildId: () => 'ab1234567890', findSourceCheckout: mocks.source }));
vi.mock('../local-peer.js', () => ({ hasVerifiedHealthOwner: mocks.owner }));
vi.mock('../session-registry.js', () => ({
  getDataDir: () => "/test", readDaemonInfo: () => ({ pid: 42, port: 9130 }), probeDaemonHealth: mocks.probe,
}));

const health = { mode: 'daemon', pid: 42, isSwift: false, build: 'ab1234567890', packageVersion: '2.9.0' };
const latest = '2.10.0';
const current = '2.9.0';
describe('CLI updates', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.exec.mockImplementation((_cmd, args) => {
      if (args[0] === 'view') return latest;
      if (args[0] === 'prefix') return '/global';
      if (args[1] === 'diag') return JSON.stringify({ ok: true, betterSqlite3: { status: 'ready' } });
    });
    mocks.realpath.mockReturnValue(resolve(import.meta.dirname, '../..'));
    mocks.read.mockReturnValue(JSON.stringify({ name: '@agentdeck/bridge', version: latest }));
    mocks.probe.mockResolvedValue(health);
    mocks.owner.mockReturnValue(true);
  });

  it.each([[current, true], [latest, false], ['3.0.0', false]] as const)('only queries npm for %s check=%s', async (version, check) => {
    await updateCli(version, { check });
    expect(mocks.exec).toHaveBeenCalledTimes(1);
    expect(mocks.probe).toHaveBeenCalledOnce();
  });

  it('pins the checked version in the per-user prefix and runs the new CLI', async () => {
    await updateCli(current, {});
    expect(mocks.exec.mock.calls[2][1]).toEqual(['install', '-g', '@agentdeck/bridge@2.10.0']);
    expect(mocks.exec.mock.calls[2][2].env.npm_config_prefix).toBe(resolve(homedir(), '.agentdeck/npm'));
    expect(mocks.probe).toHaveBeenCalledWith(9130, 'status');
    expect(mocks.exec.mock.calls[3][1].slice(1)).toEqual(['diag', 'native', '--json']);
    const [node, args, opts] = mocks.exec.mock.calls[4];
    expect(node).toBe(process.execPath);
    expect(args.slice(1)).toEqual(['daemon', 'restart']);
    expect(opts.env.AGENTDECK_UPDATE_TARGET).toBe('42/ab1234567890/9130');
    expect(updateTarget({ pid: 42, port: 9130, startedAt: '' }, { ...health, pid: 99 })).toBeUndefined();
  });

  it('reports the active build but defers restart', async () => {
    mocks.realpath.mockReturnValueOnce('/other');
    await updateCli(current, { restart: false });
    expect(mocks.exec.mock.calls[2][2].env.npm_config_prefix).toBe('/global');
    expect(mocks.probe).toHaveBeenCalledOnce();
    expect(mocks.exec).toHaveBeenCalledTimes(4);
  });

  it.each([null, { ...health, isSwift: true }, { ...health, build: 'other' }, { ...health, pid: 55 }])(
    'leaves other or missing daemons alone (%j)', async result => {
      mocks.probe.mockResolvedValue(result);
      await updateCli(current, {});
      expect(mocks.exec).toHaveBeenCalledTimes(4);
    });

  it('does not restart an unverified owner', async () => {
    mocks.owner.mockReturnValue(false);
    await updateCli(current, {});
    expect(mocks.exec).toHaveBeenCalledTimes(4);
  });

  it('never installs over a source checkout', async () => {
    mocks.source.mockReturnValue('/src');
    await expect(updateCli(current, {})).rejects.toThrow('Source checkout');
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it('stops before restart when the installed package does not match', async () => {
    mocks.read.mockReturnValue('{}');
    await expect(updateCli(current, {})).rejects.toThrow('verify');
    expect(mocks.exec).toHaveBeenCalledTimes(3);
  });

  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it('warns about an older running build even when npm matches disk', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.probe.mockResolvedValue({ ...health, build: 'aaaaaaaaaaaa' });
    await updateCli(latest, {});
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Running Node daemon 2.9.0'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('agentdeck daemon restart'));
    expect(mocks.exec).toHaveBeenCalledTimes(1);
  });

  it('also reports deferred updates when only the package version changed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await updateCli(latest, { check: true });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('agentdeck daemon restart'));
  });

  it('refuses to restart after failed native validation', async () => {
    mocks.exec.mockReturnValueOnce(latest).mockReturnValueOnce('/global').mockReturnValueOnce('').mockReturnValueOnce('{"ok":false}');
    await expect(updateCli(current, {})).rejects.toThrow('diag native');
    expect(mocks.exec).toHaveBeenCalledTimes(4);
  });

  it('guards the compatibility installer against downgrades and untrusted version strings', () => {
    for (const bad of ['1.0.0', '2.9.0', 'latest', '2.10.0 & echo bad']) {
      expect(() => installRelease(current, bad)).toThrow();
    }
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it('shares the verified install path with compatibility updates without restarting', () => {
    installRelease(current, latest);
    expect(mocks.exec.mock.calls[1][2].env.npm_config_prefix).toBe(resolve(homedir(), '.agentdeck/npm'));
    expect(mocks.exec.mock.calls[2][1].slice(1)).toEqual(['diag', 'native', '--json']);
    expect(mocks.exec).toHaveBeenCalledTimes(3);
  });

  it('limits interactive notices to one per day and respects opt-out', async () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('AGENTDECK_NO_UPDATE_CHECK', '');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const original = [process.stdout.isTTY, process.stderr.isTTY];
    try {
      process.stdout.isTTY = process.stderr.isTTY = true;
      // Another terminal owns the lock. Leave its marker and lock untouched.
      mocks.mkdir.mockReturnValueOnce(undefined).mockImplementationOnce(() => {
        throw Object.assign(new Error('busy'), { code: 'EEXIST' });
      });
      await notifyUpdate(current);
      expect(mocks.stat).not.toHaveBeenCalled();
      expect(mocks.release).not.toHaveBeenCalled();
      expect(mocks.write).not.toHaveBeenCalled();
      mocks.stat.mockReturnValueOnce({ mtimeMs: Date.now() - 86400001 }).mockReturnValueOnce({ mtimeMs: Date.now() });
      mocks.notice.mockImplementation((_cmd, _args, _opts, callback) => callback(null, { stdout: latest }));
      await notifyUpdate(current);
      await notifyUpdate(current);
      vi.stubEnv('AGENTDECK_NO_UPDATE_CHECK', '1');
      await notifyUpdate(current);
      expect(mocks.write).toHaveBeenCalledTimes(1);
      expect(mocks.release).toHaveBeenCalledTimes(2);
      expect(mocks.notice).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Run agentdeck update'));
    } finally {
      [process.stdout.isTTY, process.stderr.isTTY] = original;
    }
  });
});
