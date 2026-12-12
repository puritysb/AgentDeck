import type { IncomingMessage } from 'node:http';
import { localTrustOf } from './auth.js';
import { claudeDesktopSession } from '@agentdeck/shared/reveal-session';
import { openClawControlUiUrl } from '@agentdeck/shared';
import type { HermesOrigin } from './hermes-sessions.js';
import { OPENCLAW_SESSION_ID } from './openclaw-session.js';
import type { ObservedSession } from './passive-observer.js';

type Row = Pick<ObservedSession, 'id' | 'pid' | 'alive' | 'tty' | 'agentType'>;
type Evidence = { pid: number; observedAt: number; iTermSessionID?: string };

export function trustedOriginRequest(req: IncomingMessage): boolean {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
    && req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined
    && localTrustOf(req) === 'trusted';
}

export interface WebOriginContext {
  gatewayConnected: boolean;
  gatewayUrl?: string;
  /** The pending approval's session, else the deck's conversation. */
  gatewaySessionKey?: string | null;
  hermes: (id: string) => HermesOrigin | undefined;
}

/** Sessions with no window of their own on this Mac open in their agent's web
 *  UI; a Hermes CLI conversation opens its terminal. The daemon sends facts,
 *  never a URL: the app builds the link with the shared rule
 *  (`session-web-link.ts`) and opens loopback pages only. Mirror of
 *  `DaemonServer.localOriginForSession` (Swift). */
export function webSessionOrigin(id: string, ctx: WebOriginContext) {
  if (id === OPENCLAW_SESSION_ID) {
    const gateway = ctx.gatewayConnected ? ctx.gatewayUrl : undefined;
    if (!gateway || !openClawControlUiUrl(gateway, ctx.gatewaySessionKey)) return;
    // Only the authority is needed. Gateway paths and queries can carry credentials.
    const endpoint = gateway.match(/^wss?:\/\/[^/?#]+/i)?.[0];
    if (!endpoint) return;
    return { id, openClawGateway: endpoint, ...(ctx.gatewaySessionKey ? { openClawSessionKey: ctx.gatewaySessionKey } : {}) };
  }
  const hermes = ctx.hermes(id);
  if (!hermes) return;
  if (hermes.cli) return hermes.pid ? { id, pid: hermes.pid, observedAt: hermes.observedAt } : undefined;
  return { id, hermesDashboard: true as const };
}

// Only the local observer and trusted hook headers supply evidence. Never copy
// fields from an attached bridge, relay, hook body or a client-supplied URL.
export class LocalSessionOrigins {
  private readonly hooks = new Map<string, Evidence>();
  private rows = new Map<string, Row>();
  private capturedAt = 0;

  note(agent: string, id: unknown, boundary: string, pid: number, terminal: unknown): void {
    if (typeof id !== 'string' || !id || id.length > 128 || !['claude-code', 'codex-cli'].includes(agent)) return;
    const key = agent + ':' + id;
    if (boundary === 'session_end' || boundary === 'session_start') this.hooks.delete(key);
    if (boundary === 'session_end' || !Number.isSafeInteger(pid) || pid <= 1) return;
    const previous = this.hooks.get(key);
    const iTermSessionID = typeof terminal === 'string' && /^[a-zA-Z0-9:-]{1,128}$/.test(terminal)
      ? terminal : previous?.pid === pid ? previous.iTermSessionID : undefined;
    this.hooks.delete(key);
    if (this.hooks.size >= 1024) this.hooks.delete(this.hooks.keys().next().value!);
    this.hooks.set(key, { pid, observedAt: Date.now(), iTermSessionID });
  }

  update(rows: Row[], capturedAt: number, excluded: Set<string>): void {
    const unique = new Map<string, Row>();
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.id)) unique.delete(row.id);
      else if (row.alive && !excluded.has(row.id)) unique.set(row.id, row);
      seen.add(row.id);
    }
    this.rows = unique;
    this.capturedAt = capturedAt;
  }

  async lookup(id: string, desktop = claudeDesktopSession) {
    const row = this.rows.get(id);
    if (!row || !id.startsWith('observed:')) return;
    const raw = id.split(':').slice(2).join(':');
    if (row.agentType === 'codex-app' && id === 'observed:codex-app:' + raw) {
      return { id, codexThread: raw };
    }
    const hook = this.hooks.get(row.agentType + ':' + raw);
    if (hook && row.pid > 1 && row.pid !== hook.pid) return;
    const evidence = hook ?? (row.pid > 1 && Date.now() - this.capturedAt < 30_000
      ? { pid: row.pid, observedAt: this.capturedAt } : undefined);
    if (!evidence) return;
    if (row.agentType === 'claude-code' && (!row.tty || row.tty === '??') && !evidence.iTermSessionID) {
      const claudeChat = await desktop(raw);
      const current = this.rows.get(id);
      if (!current || current.pid !== row.pid || this.hooks.get(row.agentType + ':' + raw) !== hook) return;
      return { id, ...evidence, claudeChat };
    }
    return { id, ...evidence };
  }
}
