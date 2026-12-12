import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { LocalSessionOrigins, trustedOriginRequest, webSessionOrigin } from '../local-session-origin.js';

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

describe('webSessionOrigin', () => {
  const none = () => undefined;
  const base = { gatewayConnected: true, gatewayUrl: 'ws://127.0.0.1:18789', hermes: none };

  it('opens the OpenClaw row in the Control UI at the targeted session', () => {
    expect(webSessionOrigin('openclaw-gateway', { ...base, gatewaySessionKey: 'agent:main:telegram:12345' }))
      .toEqual({ id: 'openclaw-gateway', openClawGateway: 'ws://127.0.0.1:18789', openClawSessionKey: 'agent:main:telegram:12345' });
    expect(webSessionOrigin('openclaw-gateway', { ...base, gatewaySessionKey: null }))
      .toEqual({ id: 'openclaw-gateway', openClawGateway: 'ws://127.0.0.1:18789' });
    expect(webSessionOrigin('openclaw-gateway', { ...base, gatewayUrl: 'http://127.0.0.1:18789' })).toBeUndefined();
  });

  it('omits Gateway paths, query parameters and fragments from the origin response', () => {
    expect(webSessionOrigin('openclaw-gateway', {
      ...base, gatewayUrl: 'wss://localhost:18789/private?token=fixture#fragment',
    })).toEqual({ id: 'openclaw-gateway', openClawGateway: 'wss://localhost:18789' });
  });

  it('offers nothing for a disconnected Gateway', () => {
    expect(webSessionOrigin('openclaw-gateway', { ...base, gatewayConnected: false })).toBeUndefined();
  });

  it('opens a Hermes CLI conversation through its process and a messaging one in the dashboard', () => {
    const hermes = (id: string) => id === 'observed:hermes:cli' ? { pid: 42, cli: true, observedAt: 7 }
      : id === 'observed:hermes:tg' ? { cli: false, observedAt: 7 }
      : id === 'observed:hermes:nopid' ? { cli: true, observedAt: 7 } : undefined;
    expect(webSessionOrigin('observed:hermes:cli', { ...base, hermes })).toEqual({ id: 'observed:hermes:cli', pid: 42, observedAt: 7 });
    expect(webSessionOrigin('observed:hermes:tg', { ...base, hermes })).toEqual({ id: 'observed:hermes:tg', hermesDashboard: true });
    expect(webSessionOrigin('observed:hermes:nopid', { ...base, hermes })).toBeUndefined();
    expect(webSessionOrigin('observed:claude:x', { ...base, hermes })).toBeUndefined();
  });
});
