import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { LocalSessionOrigins, trustedOriginRequest } from '../local-session-origin.js';

const raw = '019fc7c8-23b0-7aa1-bd65-8758d55a56e8';
const id = 'observed:claude:' + raw;
const local = { id, pid: 101, agentType: 'claude-code', alive: true, tty: 'ttys1' };
const terminal = 'w0t1p2:' + raw;

describe('local island origin', () => {
  it('refuses LAN, browser and rebinding requests even if a pairing credential exists', () => {
    const request = (ip = '127.0.0.1', headers = {}) => trustedOriginRequest({
      method: 'GET', socket: { remoteAddress: ip, localPort: 9120 },
      headers: { host: '127.0.0.1:9120', authorization: 'Bearer paired', ...headers },
    } as IncomingMessage);
    expect(request()).toBe(true);
    expect(request('192.0.2.1')).toBe(false);
    expect(request(undefined, { origin: 'null' })).toBe(false);
    expect(request(undefined, { 'sec-fetch-site': 'same-origin' })).toBe(false);
    expect(request(undefined, { host: 'attacker.test:9120' })).toBe(false);
  });

  it('binds terminal evidence to a single live local row, retiring it on end and pid conflict', async () => {
    const store = new LocalSessionOrigins();
    store.note('claude-code', raw, 'session_start', 101, terminal);
    expect(await store.lookup(id)).toBeUndefined();
    store.update([local], Date.now(), new Set());
    expect(await store.lookup(id)).toMatchObject({ pid: 101, iTermSessionID: terminal });
    store.update([{ ...local, pid: 102 }], Date.now(), new Set());
    expect(await store.lookup(id)).toBeUndefined();
    store.note('claude-code', raw, 'session_end', 0, undefined);
    expect(await store.lookup(id)).toEqual({ id, pid: 102, observedAt: expect.any(Number) });
    for (const rows of [[local, local], [{ ...local, alive: false }], []]) {
      store.update(rows, Date.now(), new Set());
      expect(await store.lookup(id)).toBeUndefined();
    }
    store.update([local], Date.now(), new Set([id]));
    expect(await store.lookup(id)).toBeUndefined();
    store.update([local], Date.now() - 60_000, new Set());
    expect(await store.lookup(id)).toBeUndefined();
  });

  it('projects only the observed Codex thread, never a client-supplied destination', async () => {
    const store = new LocalSessionOrigins();
    const codex = { ...local, id: 'observed:codex-app:' + raw, agentType: 'codex-app', pid: 0 };
    store.update([codex], Date.now(), new Set());
    expect(await store.lookup(codex.id)).toEqual({ id: codex.id, codexThread: raw });
    expect(await store.lookup('observed:codex:' + raw)).toBeUndefined();
  });

  it('drops a desktop record if the session ended during the read', async () => {
    const store = new LocalSessionOrigins();
    store.update([{ ...local, tty: '??' }], Date.now(), new Set());
    expect(await store.lookup(id, async () => 'local_chat')).toMatchObject({ claudeChat: 'local_chat' });
    expect(await store.lookup(id, async () => {
      store.update([], Date.now(), new Set());
      return 'local_obsolete';
    })).toBeUndefined();
  });
});
