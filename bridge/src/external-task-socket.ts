import { lstatSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { DARWIN_UNIX_SOCKET_PATH_MAX_BYTES, macOwnerSocketDirectories } from '@agentdeck/shared/mac-owner-socket';

/** The Node daemon already creates a private directory for its macOS hooks.
 * Keep task traffic off both the hook listener and the health listener. */
export function taskSocketPath(port: number, pid: number, mode: 'listen' | 'connect'): string | undefined {
  if (process.platform !== 'darwin' || !Number.isInteger(port) || port < 1 || port > 65535
      || !Number.isSafeInteger(pid) || pid < 1) return;
  const dir = macOwnerSocketDirectories()[0];
  const path = join(dir, `t-${port}-${pid}.sock`);
  if (Buffer.byteLength(path) > DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) return;
  try {
    const uid = process.getuid?.();
    const parent = lstatSync(dirname(dir));
    const folder = lstatSync(dir);
    if (uid === undefined || !parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) !== 0
        || !folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o077) !== 0) return;
    const socket = lstatSync(path, { throwIfNoEntry: false });
    if (mode === 'listen' ? !socket : socket?.isSocket() && socket.uid === uid) return path;
  } catch { /* No verified private path. The normal loopback checks still apply. */ }
}

/**
 * Short-lived hooks can finish before lsof answers on a busy Mac. This
 * per-account listener speaks the same task protocol, without joining the
 * dashboard broadcast set or exposing any command or HTTP route.
 */
export function listenForTaskReports(
  daemon: Server, port: number,
  update: (client: WebSocket, frame: Record<string, unknown>) => void,
  remove: (client: WebSocket) => void,
  unavailable: (error: Error) => void,
): ReadonlySet<WebSocket> | undefined {
  const path = taskSocketPath(port, process.pid, 'listen');
  if (!path) return;
  const listener = createServer((_, res) => res.writeHead(404).end());
  const reports = new WebSocketServer({
    server: listener, maxPayload: 512, perMessageDeflate: false,
    verifyClient: ({ req }: { req: IncomingMessage }) => req.method === 'GET' && req.url === '/tasks/v1'
      && req.headers.host === '127.0.0.1:' + port && req.headers.origin === undefined
      && req.headers['sec-fetch-site'] === undefined,
  });
  reports.on('connection', client => {
    client.on('error', () => client.terminate());
    client.once('close', () => remove(client));
    client.on('message', (raw, binary) => {
      if (binary) return client.terminate();
      let frame;
      try { frame = JSON.parse(raw.toString()); } catch { return client.terminate(); }
      if (frame?.type !== 'external_task_update') return client.terminate();
      update(client, frame);
    });
    client.send(JSON.stringify({ type: 'connection', status: 'connected' }));
  });
  reports.on('error', unavailable);
  daemon.once('close', () => {
    for (const client of reports.clients) client.terminate();
    reports.close();
    listener.close();
  });
  listener.listen(path);
  return reports.clients;
}
