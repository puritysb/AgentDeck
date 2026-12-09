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

type ConnectionState = 'missing' | 'unsafe' | 'unreachable' | 'connected';

interface SharedAppServerDiagnostics {
  connectionState: ConnectionState;
  lastSuccessfulReadAt: number | null;
}

interface ReadResult extends SharedAppServerDiagnostics {
  waiting: Set<string>;
}

const THREAD_STATUS_TYPES = new Set(['notLoaded', 'idle', 'systemError', 'active']);

function readThreadStatus(threadId: string, response: ReadResponse) {
  const thread = response.result?.thread;
  const status = thread?.status;
  if (thread?.id !== threadId || !status?.type || !THREAD_STATUS_TYPES.has(status.type)) return;
  if (status.type === 'active' && !Array.isArray(status.activeFlags)) return;
  return status;
}

/** Read status from an already-running shared Codex App Server. Codex can link
 * its default socket to a short path under tmp, so check both directories.
 * The request carries only an ID and excludes turn content. */
async function inspectSharedAppServer(socketPath: string, ids: string[]): Promise<ReadResult> {
  const result: ReadResult = {
    connectionState: 'unreachable',
    lastSuccessfulReadAt: null,
    waiting: new Set(),
  };
  let target: string;
  try {
    const uid = process.getuid?.();
    const sourceDirectory = await lstat(dirname(socketPath));
    target = await realpath(socketPath);
    const [directory, socket] = await Promise.all([lstat(dirname(target)), lstat(target)]);
    if (uid === undefined || socket.uid !== uid || !socket.isSocket()
      || ![sourceDirectory, directory].every(entry =>
        entry.isDirectory() && entry.uid === uid && (entry.mode & 0o077) === 0)) {
      result.connectionState = 'unsafe';
      return result;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') result.connectionState = 'missing';
    return result;
  }

  return new Promise(resolve => {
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
      resolve(result);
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
        result.connectionState = 'connected';
        ws.send(JSON.stringify({ method: 'initialized' }));
        if (!pending.size) return finish();
        for (const [id, threadId] of pending) {
          ws.send(JSON.stringify({ id, method: 'thread/read', params: { threadId, includeTurns: false } }));
        }
      }
      if (!initialized) return;
      const threadId = pending.get(response.id);
      if (threadId === undefined) return;
      pending.delete(response.id);
      const status = readThreadStatus(threadId, response);
      if (status) {
        result.lastSuccessfulReadAt = Date.now();
        if (status.type === 'active' && Array.isArray(status.activeFlags)
          && status.activeFlags.includes('waitingOnApproval')) result.waiting.add(threadId);
      }
      if (!pending.size) finish();
    });
    ws.on('error', finish);
    ws.once('close', finish);
  });
}

export async function readCodexDesktopApprovals(socketPath: string, ids: string[]): Promise<Set<string>> {
  return (await inspectSharedAppServer(socketPath, ids)).waiting;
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
  private reading?: Promise<void>;
  private probe?: Promise<void>;
  private connectionState: ConnectionState = 'unreachable';
  private lastSuccessfulReadAt: number | null = null;
  private lastCheckAt = -Infinity;
  private checkSequence = 0;
  private latestCompletedCheck = 0;
  private offset = 0;

  constructor(
    private readonly onChanged: () => void,
    private readonly socketPath = join(process.env.CODEX_HOME || join(homedir(), '.codex'),
      'app-server-control', 'app-server-control.sock'),
  ) {}

  async diagnostics(): Promise<SharedAppServerDiagnostics> {
    await this.reading;
    if (Date.now() - this.lastCheckAt >= REFRESH_MS) {
      this.probe ??= this.inspect([]).then(() => {}).finally(() => { this.probe = undefined; });
      await this.probe;
    }
    return { connectionState: this.connectionState, lastSuccessfulReadAt: this.lastSuccessfulReadAt };
  }

  private async inspect(ids: string[]): Promise<ReadResult> {
    const sequence = ++this.checkSequence;
    const result = await inspectSharedAppServer(this.socketPath, ids);
    if (sequence > this.latestCompletedCheck) {
      this.latestCompletedCheck = sequence;
      this.connectionState = result.connectionState;
      this.lastCheckAt = Date.now();
    }
    if (result.lastSuccessfulReadAt !== null) {
      this.lastSuccessfulReadAt = Math.max(this.lastSuccessfulReadAt ?? 0, result.lastSuccessfulReadAt);
    }
    return result;
  }

  applyTo(rows: ObservedSession[]): ObservedSession[] {
    const ids = [...new Set(rows.filter(isObservedCodex)
      .map(row => rawSessionId(row.id)).filter(id => THREAD_ID.test(id)))].sort();
    const now = Date.now();
    if (ids.length && !this.reading && now >= this.nextRefreshAt) {
      this.nextRefreshAt = now + REFRESH_MS;
      const offset = this.offset < ids.length ? this.offset : 0;
      const batch = ids.slice(offset, offset + MAX_THREADS);
      this.offset = offset + MAX_THREADS;
      this.reading = this.inspect(batch).then(({ waiting: next }) => {
        const current = new Set(ids);
        const checked = new Set(batch);
        const waiting = new Map([...this.waiting].filter(([id]) => current.has(id) && !checked.has(id)));
        for (const id of next) waiting.set(id, now);
        const changed = waiting.size !== this.waiting.size || [...waiting.keys()].some(id => !this.waiting.has(id));
        this.waiting = waiting;
        if (changed) this.onChanged();
      }).finally(() => { this.reading = undefined; });
    }
    return rows.map(row => isObservedCodex(row)
      && (row.state === 'idle' || row.state === 'processing')
      && now - (this.waiting.get(rawSessionId(row.id)) ?? -Infinity) < MAX_AGE_MS
      ? { ...row, state: 'awaiting_permission' } : row);
  }
}
