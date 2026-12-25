import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { lsof, windowsLookup } = vi.hoisted(() => ({ lsof: vi.fn(), windowsLookup: vi.fn() }));
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: lsof }),
}));
vi.mock('../windows-peer-owner.js', () => ({ windowsTCPPeerOwner: windowsLookup }));

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const on = (value: string) => Object.defineProperty(process, 'platform', { ...realPlatform, value });
const uid = process.getuid?.() ?? 0;

const connection = () => ({
  remoteAddress: '127.0.0.1', remotePort: 43210, localAddress: '127.0.0.1', localPort: 9120, destroyed: false,
});
const ownedBy = (account: number) => async () => ({ stdout: `p55\0u${account}\0\nf9\0n127.0.0.1:43210->127.0.0.1:9120\0\n` });
const fails = (how: object) => async () => { throw Object.assign(new Error('Command failed'), how); };
const timeLimit = fails({ killed: true, signal: 'SIGTERM', code: null });
const noMatch = fails({ killed: false, signal: null, code: 1 });
// What Node returns when its time limit runs late, after lsof has already answered.
const lostOutput = async () => ({ stdout: '' });

describe('a local ownership lookup without an answer', () => {
  let logged: string[];
  let peer: typeof import('../local-peer.js');

  beforeEach(async () => {
    lsof.mockReset();
    windowsLookup.mockReset();
    logged = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(line => { logged.push(String(line)); return true; });
    vi.resetModules(); // the once-a-minute log limit starts over
    peer = await import('../local-peer.js');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(process, 'platform', realPlatform);
  });

  // These compare user ids, which Windows does not have.
  describe.skipIf(!process.getuid)('on macOS', () => {
    beforeEach(() => { on('darwin'); });

    it.each([
      ['runs out of time', timeLimit],
      ['loses its output', lostOutput],
    ])('asks once more when a lookup %s', async (_what, first) => {
      lsof.mockImplementationOnce(first).mockImplementationOnce(ownedBy(uid));
      expect(await peer.isCurrentUserTCPPeer(connection())).toBe(true);
      expect(lsof).toHaveBeenCalledTimes(2);
      expect(logged).toEqual([]);
    });

    it('leaves the mounted volumes alone, so a slow disk cannot hold it up', async () => {
      lsof.mockImplementation(ownedBy(uid));
      await peer.isCurrentUserTCPPeer(connection());
      expect(lsof.mock.calls[0][1]).toEqual(expect.arrayContaining(['-b', '-w']));
    });

    it('refuses without proof, says so once, and asks again for the next request', async () => {
      const socket = connection();
      lsof.mockImplementation(timeLimit);
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(false);
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(false);
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain('pairing token required');
      lsof.mockReset().mockImplementation(ownedBy(uid));
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(true);
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(true);
      expect(lsof).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no such connection', noMatch],
      ['another account', ownedBy(uid + 1)],
    ])('takes %s as an answer and keeps it for the connection', async (_what, answer) => {
      const socket = connection();
      lsof.mockImplementation(answer);
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(false);
      expect(await peer.isCurrentUserTCPPeer(socket)).toBe(false);
      expect(lsof).toHaveBeenCalledTimes(1);
      expect(logged).toEqual([]);
    });

    it('keeps a client quiet, because its line would stay on the terminal dashboard', async () => {
      lsof.mockImplementation(timeLimit);
      const server = createServer((_request, response) => { response.end(); });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const { port } = server.address() as AddressInfo;
        await expect(peer.fetchLocalOperator(port, '/', { signal: AbortSignal.timeout(4_000) }))
          .rejects.toThrow('Cannot verify');
        expect(logged).toEqual([]);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    });
  });

  it('is refused and asked again on Windows, and a real refusal is kept', async () => {
    on('win32');
    const socket = connection();
    windowsLookup.mockResolvedValueOnce(undefined).mockResolvedValueOnce(55);
    expect(await peer.isCurrentUserTCPPeer(socket)).toBe(false);
    expect(await peer.isCurrentUserTCPPeer(socket)).toBe(true);
    const other = connection();
    windowsLookup.mockResolvedValue(null);
    expect(await peer.isCurrentUserTCPPeer(other)).toBe(false);
    expect(await peer.isCurrentUserTCPPeer(other)).toBe(false);
    expect(windowsLookup).toHaveBeenCalledTimes(3);
  });
});
