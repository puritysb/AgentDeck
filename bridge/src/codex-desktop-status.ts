import { lstat, realpath } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { rawSessionId } from '@agentdeck/shared';
import type { ObservedSession } from './passive-observer.js';

const REFRESH_MS = 3_000;
const TIMEOUT_MS = 1_500;
const MAX_THREADS = 32;
const MAX_AGE_MS = 15_000;
const THREAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

interface ReadResponse {
  id?: number;
  result?: {
    thread?: { id?: string; status?: { type?: string; activeFlags?: unknown } };
  };
}

function isWaiting(threadId: string, response: ReadResponse): boolean {
  const thread = response.result?.thread;
  return thread?.id === threadId && thread.status?.type === 'active'
    && Array.isArray(thread.status.activeFlags) && thread.status.activeFlags.includes('waitingOnApproval');
}

/** Read status from an already-running shared Codex App Server. Codex can link
 * its default socket to a short path under tmp, so check both directories.
 * The request carries only an ID and excludes turn content. */
export async function readCodexDesktopApprovals(socketPath: string, ids: string[]): Promise<Set<string>> {
  let target: string;
  try {
    const uid = process.getuid?.();
    const sourceDirectory = await lstat(dirname(socketPath));
    target = await realpath(socketPath);
    const [directory, socket] = await Promise.all([lstat(dirname(target)), lstat(target)]);
    if (uid === undefined || socket.uid !== uid || !socket.isSocket()
      || ![sourceDirectory, directory].every(entry =>
        entry.isDirectory() && entry.uid === uid && (entry.mode & 0o077) === 0)) return new Set();
  } catch {
    return new Set();
  }

  return new Promise(resolve => {
    const waiting = new Set<string>();
    const pending = new Map(ids.map((id, index) => [index + 1, id]));
    const ws = new WebSocket('ws://localhost/', {
      createConnection: () => connect(target),
      handshakeTimeout: TIMEOUT_MS,
      maxPayload: 512 * 1024,
      followRedirects: false,
    });
    const timer = setTimeout(() => finish(), TIMEOUT_MS);
    let initialized = false;
    let finished = false;

    function finish() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ws.terminate();
      resolve(waiting);
    }

    ws.once('open', () => {
      ws.send(JSON.stringify({
        id: 0, method: 'initialize',
        params: { clientInfo: { name: 'agentdeck', version: '1' } },
      }));
    });
    ws.on('message', data => {
      let response: ReadResponse | null;
      try { response = JSON.parse(data.toString()); } catch { return; }
      if (!response || typeof response.id !== 'number') return;
      if (response.id === 0 && !initialized) {
        if (!response.result) return finish();
        initialized = true;
        ws.send(JSON.stringify({ method: 'initialized' }));
        for (const [id, threadId] of pending) {
          ws.send(JSON.stringify({ id, method: 'thread/read', params: { threadId, includeTurns: false } }));
        }
      }
      if (!initialized) return;
      const threadId = pending.get(response.id);
      if (threadId === undefined) return;
      pending.delete(response.id);
      if (isWaiting(threadId, response)) waiting.add(threadId);
      if (!pending.size) finish();
    });
    ws.on('error', finish);
    ws.once('close', finish);
  });
}

function isObservedCodex(row: ObservedSession): boolean {
  // A shared App Server can host the same session under either frontend.
  return row.alive && (row.agentType === 'codex-app' || row.agentType === 'codex-cli');
}

/** Only decorate existing local Codex sessions confirmed by exact ID. Display
 * evidence never provides a request ID or a device answer channel. */
export class CodexDesktopApprovals {
  private waiting = new Map<string, number>();
  private nextRefreshAt = 0;
  private reading = false;
  private offset = 0;

  constructor(
    private readonly onChanged: () => void,
    private readonly socketPath = join(process.env.CODEX_HOME || join(homedir(), '.codex'),
      'app-server-control', 'app-server-control.sock'),
  ) {}

  applyTo(rows: ObservedSession[]): ObservedSession[] {
    const ids = [...new Set(rows.filter(isObservedCodex)
      .map(row => rawSessionId(row.id)).filter(id => THREAD_ID.test(id)))].sort();
    const now = Date.now();
    if (ids.length && !this.reading && now >= this.nextRefreshAt) {
      this.nextRefreshAt = now + REFRESH_MS;
      this.reading = true;
      const offset = this.offset < ids.length ? this.offset : 0;
      const batch = ids.slice(offset, offset + MAX_THREADS);
      this.offset = offset + MAX_THREADS;
      void readCodexDesktopApprovals(this.socketPath, batch).then(next => {
        const current = new Set(ids);
        const checked = new Set(batch);
        const waiting = new Map([...this.waiting].filter(([id]) => current.has(id) && !checked.has(id)));
        for (const id of next) waiting.set(id, now);
        const changed = waiting.size !== this.waiting.size || [...waiting.keys()].some(id => !this.waiting.has(id));
        this.waiting = waiting;
        if (changed) this.onChanged();
      }).finally(() => { this.reading = false; });
    }
    return rows.map(row => isObservedCodex(row)
      && (row.state === 'idle' || row.state === 'processing')
      && now - (this.waiting.get(rawSessionId(row.id)) ?? -Infinity) < MAX_AGE_MS
      ? { ...row, state: 'awaiting_permission' } : row);
  }
}
