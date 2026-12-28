import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import http from 'http';
import {
  scanDaemonPortWindow, shouldConcedePortToOccupant, waitForDaemonExit, waitForPortBindable,
  resolveDaemonPortWindow, isDefaultDaemonPortWindow, DEFAULT_DAEMON_PORT_WINDOW,
  readDaemonInfo, listActive, register, findAvailablePort, type SessionEntry,
} from '../session-registry.js';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Server, type AddressInfo } from 'net';

function session(id: string, port: number, pid = process.pid): SessionEntry {
  return { id, port, pid, projectName: id, startedAt: new Date(0).toISOString() };
}

async function listen(body?: Record<string, unknown>) {
  const server = http.createServer((req, res) => {
    if (body && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // Match the allocator's bind address. On macOS a loopback listener
    // can coexist with a wildcard listener on the same port.
    server.listen(0, body ? '127.0.0.1' : '0.0.0.0', resolve);
  });
  const port = (server.address() as AddressInfo).port;
  const close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  onTestFinished(async () => {
    if (server.listening) await close();
  });
  return { port, server, close };
}

describe('session registry', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'agentdeck-registry-input-'));
    vi.stubEnv('AGENTDECK_DATA_DIR', directory);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });
  it('rejects registry ports that could change a loopback URL authority', () => {
    for (const port of ['9120@outside.invalid', '9120/path', '9120', 0, -1, 65536, 1.5, null, {}]) {
      writeFileSync(join(directory, 'daemon.json'), JSON.stringify({ pid: process.pid, port }));
      expect(readDaemonInfo()).toBeNull();
    }
    writeFileSync(join(directory, 'daemon.json'), JSON.stringify({ pid: process.pid, port: 9120 }));
    expect(readDaemonInfo()?.port).toBe(9120);
  });
  it('retains valid session rows while rejecting malformed peer ports and pids', () => {
    const valid = { id: 'valid', pid: process.pid, port: 9121, projectName: 'fixture', startedAt: new Date(0).toISOString() };
    writeFileSync(join(directory, 'sessions.json'), JSON.stringify([
      { ...valid, id: 'foreign-url', port: '9120@outside.invalid' },
      { ...valid, id: 'fraction', port: 1.5 },
      { ...valid, id: 'pid', pid: 'self' }, valid,
    ]));
    expect(listActive()).toEqual([valid]);
  });

  it('pruneDeadSessions via listActive keeps live sessions and persists removal of exited processes', () => {
    const alive = session('old', 9121);
    const dead = session('exited', 9122, process.pid + 1);
    const file = join(directory, 'sessions.json');
    writeFileSync(file, JSON.stringify([alive, dead]));
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal !== 0) throw new Error('Unexpected signal');
      if (pid === dead.pid) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      return true;
    });
    expect(listActive()).toEqual([alive]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([alive]);
  });

  it('replaces a registration by id without losing siblings or leaving temporary files', () => {
    const sibling = session('sibling', 9121);
    const updated = session('moving', 9123);
    register(sibling);
    register(session('moving', 9122));
    register(updated);
    expect(JSON.parse(readFileSync(join(directory, 'sessions.json'), 'utf8'))).toEqual([sibling, updated]);
    expect(readdirSync(directory).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  describe('port allocation', () => {
    it('uses the configured base unless the session bridge reserves it for the daemon', async () => {
      const { port, close } = await listen();
      await close();
      vi.stubEnv('AGENTDECK_PORT_WINDOW', `${port}-${port}`);
      await expect(findAvailablePort()).resolves.toBe(port);
      await expect(findAvailablePort({ reserveDaemon: true })).rejects.toThrow('All AgentDeck ports');
    });

    it('finds a free gap between registered sessions', async () => {
      let holder = await listen();
      if (holder.port === 65535) holder = await listen();
      const { port, close } = holder;
      await close();
      vi.stubEnv('AGENTDECK_PORT_WINDOW', `${port - 1}-${port + 1}`);
      register(session('first', port - 1));
      register(session('last', port + 1));
      await expect(findAvailablePort()).resolves.toBe(port);
    });

    it('distinguishes registered ports from unregistered listeners on exhaustion', async () => {
      const { port } = await listen();
      vi.stubEnv('AGENTDECK_PORT_WINDOW', `${port - 1}-${port}`);
      register(session('first', port - 1));
      await expect(findAvailablePort()).rejects.toThrow(/1 held by this install.*1 by processes outside/);
    });
  });
});

describe('Session Registry Logic', () => {
  describe('shouldConcedePortToOccupant (startup-race hardening)', () => {
    const SELF = 4242;
    const alive = () => true;
    const dead = () => false;

    it('does not concede to a non-daemon occupant (session bridge)', () => {
      expect(shouldConcedePortToOccupant({ mode: 'session', pid: 99 }, SELF, alive)).toBe(false);
    });

    it('does not concede when the probe failed (null occupant)', () => {
      expect(shouldConcedePortToOccupant(null, SELF, alive)).toBe(false);
    });

    it('concedes to a daemon backed by a live, distinct PID', () => {
      expect(shouldConcedePortToOccupant({ mode: 'daemon', pid: 1234 }, SELF, alive)).toBe(true);
    });

    it('does NOT concede to a forged/stale daemon whose PID is dead', () => {
      expect(shouldConcedePortToOccupant({ mode: 'daemon', pid: 1234 }, SELF, dead)).toBe(false);
    });

    it('does NOT concede when the reported PID is our own', () => {
      expect(shouldConcedePortToOccupant({ mode: 'daemon', pid: SELF }, SELF, alive)).toBe(false);
    });

    it('trusts the mode when no PID is reported (e.g. Swift App Store daemon)', () => {
      expect(shouldConcedePortToOccupant({ mode: 'daemon' }, SELF, dead)).toBe(true);
    });
  });

  describe('scanDaemonPortWindow / waitForDaemonExit (split-brain guard)', () => {
    it('finds a Swift daemon at the upper end of the window and respects exclusions', async () => {
      const health = { mode: 'daemon', isSwift: true };
      const { port } = await listen(health);
      const window = [port - 1, port] as const;
      expect(await scanDaemonPortWindow(new Set([port - 1]), window)).toEqual([{ port, health }]);
      expect(await scanDaemonPortWindow(new Set([port]), [port, port])).toEqual([]);
    });

    it('ignores a responding session bridge', async () => {
      const { port } = await listen({ mode: 'session' });
      expect(await scanDaemonPortWindow(new Set(), [port, port])).toEqual([]);
    });

    it('waits for a live daemon to stop answering health probes', async () => {
      const { port, server, close } = await listen({ mode: 'daemon', isSwift: true });
      const request = vi.fn(() => { void close(); });
      server.once('request', request);
      expect(await waitForDaemonExit(port)).toBe(true);
      expect(request).toHaveBeenCalledOnce();
      expect(server.listening).toBe(false);
      expect(await scanDaemonPortWindow(new Set(), [port, port])).toEqual([]);
    });

    it('reports a timeout while the daemon keeps answering', async () => {
      const { port } = await listen({ mode: 'daemon', isSwift: true });
      expect(await waitForDaemonExit(port, 600)).toBe(false);
    });

    it('distinguishes failed health from a released socket during takeover', async () => {
      const { port, close, server } = await listen();
      const response = vi.fn();
      server.once('request', response);
      // Give the real local owner check the production polling window. An
      // unanswered probe is deliberately inconclusive until a 404 arrives.
      expect(await waitForDaemonExit(port)).toBe(true);
      expect(response).toHaveBeenCalledOnce();
      expect(await waitForPortBindable(port, 400)).toBe(false);
      await close();
      expect(await waitForPortBindable(port)).toBe(true);
    });

    it('retries binding until a held socket is released', async () => {
      const { port, close } = await listen();
      const attempts = vi.spyOn(Server.prototype, 'listen');
      onTestFinished(() => { attempts.mockRestore(); });
      const pending = waitForPortBindable(port);
      // Let the initial bind report EADDRINUSE before releasing the listener.
      await new Promise<void>(resolve => setImmediate(resolve));
      await close();
      expect(await pending).toBe(true);
      expect(attempts.mock.calls.filter(([target]) => target === port).length).toBeGreaterThan(1);
    });
  });
});

describe('daemon port window', () => {
  // The window is a discovery contract every client scans, and the singleton
  // guard sweeps it to refuse a second daemon. Both are correct for the one
  // real daemon and are exactly what made a throwaway daemon unstartable:
  // neither AGENTDECK_DATA_DIR nor an explicit -p moved the sweep off 9120.
  // Overriding it is therefore allowed, but a MALFORMED override must fall
  // back to the default rather than widen, narrow or disable the guard.
  it('defaults when unset or blank', () => {
    vi.stubEnv('AGENTDECK_PORT_WINDOW', undefined);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    expect(resolveDaemonPortWindow()).toEqual(DEFAULT_DAEMON_PORT_WINDOW);
    expect(resolveDaemonPortWindow('')).toEqual(DEFAULT_DAEMON_PORT_WINDOW);
    expect(resolveDaemonPortWindow('   ')).toEqual(DEFAULT_DAEMON_PORT_WINDOW);
  });

  it('accepts a well-formed range', () => {
    expect(resolveDaemonPortWindow('9200-9209')).toEqual([9200, 9209]);
    expect(resolveDaemonPortWindow(' 9200 - 9209 ')).toEqual([9200, 9209]);
    expect(resolveDaemonPortWindow('1024-65535')).toEqual([1024, 65535]);
  });

  it('falls back to the default for anything it cannot trust', () => {
    for (const bad of [
      'nonsense',
      '9200',            // not a range
      '9209-9200',       // inverted
      '80-90',           // below the privileged-port floor
      '9200-70000',      // above the port ceiling
      '9200-',           // truncated
      '-9209',
      '9200-9209-9210',
      '0x2400-0x2409',
    ]) {
      expect(resolveDaemonPortWindow(bad), bad).toEqual(DEFAULT_DAEMON_PORT_WINDOW);
    }
  });

  it('reports whether the resolved window is the documented one', () => {
    expect(isDefaultDaemonPortWindow(DEFAULT_DAEMON_PORT_WINDOW)).toBe(true);
    expect(isDefaultDaemonPortWindow([9200, 9209])).toBe(false);
    // A malformed override reads as default — the CLI relies on this to know
    // it should say "not parseable" rather than announce a custom window.
    expect(isDefaultDaemonPortWindow(resolveDaemonPortWindow('nonsense'))).toBe(true);
  });
});
