import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { updateCli, updateTarget } from '../cli-update.js';

const mocks = vi.hoisted(() => ({
  exec: vi.fn(), realpath: vi.fn(), read: vi.fn(), source: vi.fn(), probe: vi.fn(), owner: vi.fn(),
}));
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec }));
vi.mock('node:fs', () => ({ realpathSync: mocks.realpath, readFileSync: mocks.read }));
vi.mock('../daemon-build-identity.js', () => ({ distBuildId: () => 'original', findSourceCheckout: mocks.source }));
vi.mock('../local-peer.js', () => ({ hasVerifiedHealthOwner: mocks.owner }));
vi.mock('../session-registry.js', () => ({
  readDaemonInfo: () => ({ pid: 42, port: 9130 }), probeDaemonHealth: mocks.probe,
}));

const health = { mode: 'daemon', pid: 42, isSwift: false, build: 'original' };
const latest = '2.10.0';
const current = '2.9.0';
describe('CLI updates', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.exec.mockReturnValueOnce(latest).mockReturnValueOnce('/global');
    mocks.realpath.mockReturnValue(resolve(import.meta.dirname, '../..'));
    mocks.read.mockReturnValue(JSON.stringify({ name: '@agentdeck/bridge', version: latest }));
    mocks.probe.mockResolvedValue(health);
    mocks.owner.mockReturnValue(true);
  });

  it.each([[current, true], [latest, false], ['3.0.0', false]] as const)('only queries npm for %s check=%s', async (version, check) => {
    await updateCli(version, { check });
    expect(mocks.exec).toHaveBeenCalledTimes(1);
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it('pins the checked version in the per-user prefix and runs the new CLI', async () => {
    await updateCli(current, {});
    expect(mocks.exec.mock.calls[2][1]).toEqual(['install', '-g', '@agentdeck/bridge@2.10.0']);
    expect(mocks.exec.mock.calls[2][2].env.npm_config_prefix).toBe(resolve(homedir(), '.agentdeck/npm'));
    expect(mocks.probe).toHaveBeenCalledWith(9130, 'status');
    const [node, args, opts] = mocks.exec.mock.calls[3];
    expect(node).toBe(process.execPath);
    expect(args.slice(1)).toEqual(['daemon', 'restart']);
    expect(opts.env.AGENTDECK_UPDATE_TARGET).toBe('42/original');
    expect(updateTarget({ pid: 42, port: 9130, startedAt: '' }, { ...health, pid: 99 })).toBeUndefined();
  });

  it('allows a deferred restart without probing the daemon', async () => {
    mocks.realpath.mockReturnValueOnce('/other');
    await updateCli(current, { restart: false });
    expect(mocks.exec.mock.calls[2][2].env.npm_config_prefix).toBe('/global');
    expect(mocks.probe).not.toHaveBeenCalled();
    expect(mocks.exec).toHaveBeenCalledTimes(3);
  });

  it.each([null, { ...health, isSwift: true }, { ...health, build: 'other' }, { ...health, pid: 55 }])(
    'leaves other or missing daemons alone (%j)', async result => {
      mocks.probe.mockResolvedValue(result);
      await updateCli(current, {});
      expect(mocks.exec).toHaveBeenCalledTimes(3);
    });

  it('does not restart an unverified owner', async () => {
    mocks.owner.mockReturnValue(false);
    await updateCli(current, {});
    expect(mocks.exec).toHaveBeenCalledTimes(3);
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
});
