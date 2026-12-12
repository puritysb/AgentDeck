import { afterEach, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerDeviceSecurityCommands } from '../device-security-cli.js';
import { fetchLocalOperator } from '../local-peer.js';
import { findDaemonPortAsync } from '../session-registry.js';
vi.mock('../session-registry.js',()=>({findDaemonPortAsync:vi.fn()}));
vi.mock('../local-peer.js', () => ({ fetchLocalOperator: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.mocked(fetchLocalOperator).mockReset(); });
it.each([{port:9120},{port:9120,httpPort:9140}])('uses the discovered HTTP endpoint %j',async owner=>{
  vi.mocked(findDaemonPortAsync).mockResolvedValue(owner);
  vi.mocked(fetchLocalOperator).mockImplementation(async () => new Response('{}', { status: 200 }));
  vi.spyOn(console,'log').mockImplementation(()=>{});
  const program=new Command();registerDeviceSecurityCommands(program);
  await program.parseAsync(['node','agentdeck','device-security','status']);
  const port = owner.httpPort ?? owner.port;
  expect(vi.mocked(fetchLocalOperator).mock.calls.map(([port, path]) => [port, path])).toEqual([
    [port, '/device-security/status'],
    [port, '/device-security/devices'],
  ]);
});
it('refuses an unavailable owner without sending a request',async()=>{
  vi.mocked(findDaemonPortAsync).mockResolvedValue(null);
  const program=new Command();registerDeviceSecurityCommands(program);
  await expect(program.parseAsync(['node','agentdeck','device-security','status'])).rejects.toThrow('No local daemon');
  expect(fetchLocalOperator).not.toHaveBeenCalled();
});
