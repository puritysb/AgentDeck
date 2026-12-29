import { createServer, type Server, type ServerOptions } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import {
  RELAY_POLICY, DEVICE_SNAPSHOT as P, DEVICE_CONTROL as C, buildDeviceSnapshot, deviceHttpAllowed,
  deviceControlCommand, type DeviceControlCommand,
} from '@agentdeck/shared';
import { DeviceCredentialStore } from './device-credential-store.js';
import { pairingWindowOpen, redeemPairingCode } from './pairing-window.js';
import { TRANSPORT_AUTH_POLICY } from './transport-auth-policy.generated.js';

import { workerPaths, type WorkerRole } from './worker-tls.js';

export type WorkerFrame = (role: WorkerRole, frame: Record<string,unknown>, socket: WebSocket) => void;

type Snapshot = () => Promise<{ sessions: unknown; usage: unknown; display?: unknown }>;
export type DeviceControl = (command: DeviceControlCommand) => void;

function validHeaders(req: IncomingMessage): boolean {
  const names = req.rawHeaders.filter((_, i) => i % 2 === 0).map(k => k.toLowerCase());
  return !!req.headers.host && new Set(names).size === names.length && req.headers.origin === undefined &&
    req.headers['transfer-encoding'] === undefined && req.headers.expect === undefined;
}

function bearer(req: IncomingMessage): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7) : '';
}

function send(res: ServerResponse, status: number, body = ''): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
    Connection: 'close', 'Cache-Control': 'no-store' });
  res.end(body);
}

/** Independent of the local hub: no legacy auth, arbitrary RPC, or unfiltered broadcasts. */
export class DeviceTLSServer {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly controls = new Map<WebSocket, string>();
  private readonly workerOwners = new Map<string, { id: string; ws: WebSocket }>();
  private readonly upgrades = new WebSocketServer({ noServer: true, clientTracking: false,
    perMessageDeflate: false, maxPayload: C.frameBytes });
  private readonly workerUpgrades = new WebSocketServer({ noServer: true, clientTracking: false,
    perMessageDeflate: false, maxPayload: RELAY_POLICY.RELAY_MAX_MESSAGE_BYTES });
  private stopped = false;

  constructor(identity: Pick<ServerOptions, 'pfx' | 'passphrase'>, private credentials: DeviceCredentialStore,
    private snapshot: Snapshot, private control?: DeviceControl, private worker?: WorkerFrame) {
    if (!identity.pfx) throw new Error('device-tls-identity-required');
    this.server = createServer({ ...identity, minVersion: 'TLSv1.2', maxHeaderSize: P.headerBytes,
      handshakeTimeout: P.timeoutMs }, (req, res) => {
      if (!validHeaders(req)) return send(res, 400);
      if (this.control && req.method === 'POST') {
        if (req.url !== C.pairPath) return send(res, 401);
        this.pair(req, res);
        return;
      }
      if (!deviceHttpAllowed(req.method ?? '', req.url ?? '') || Number(req.headers['content-length'] ?? 0) !== 0) {
        return send(res, 400);
      }
      const token = bearer(req);
      try { if (!credentials.authenticate(token)?.scopes.some(s => s.endsWith('.read'))) return send(res, 401); }
      catch { return send(res, 503); }
      const deadline = setTimeout(() => send(res, 504), P.timeoutMs);
      void Promise.resolve().then(snapshot).then(value => {
        if (res.writableEnded || res.destroyed || this.stopped) return;
        const current = credentials.authenticate(token);
        if (!current?.scopes.some(s => s.endsWith('.read'))) return send(res, 401);
        const body = JSON.stringify(buildDeviceSnapshot(current.scopes, value.sessions, value.usage,
          req.headers['x-agentdeck-display-state'] === '1' ? value.display : undefined));
        if (Buffer.byteLength(body) > P.maxBytes) return send(res, 503);
        send(res, 200, body);
      }).catch(() => send(res, 503)).finally(() => clearTimeout(deadline));
    });
    this.server.headersTimeout = P.timeoutMs;
    this.server.requestTimeout = P.timeoutMs;
    this.server.setTimeout(P.timeoutMs, socket => socket.destroy());
    this.server.on('connection', socket => {
      if (this.stopped || this.sockets.size >= P.maxConnections) { socket.destroy(); return; }
      this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket));
    });
    this.server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      const reject = () => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      const role = (Object.keys(workerPaths) as WorkerRole[]).find(r => workerPaths[r] === req.url);
      const enabled = role ? !!this.worker : !!this.control && req.url === C.path;
      if (!enabled || this.stopped || req.method !== 'GET' || !validHeaders(req)
        || req.headers['sec-websocket-protocol'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0) {
        reject(); return;
      }
      const token = bearer(req);
      const device = this.current(token, role);
      if (!device) { reject(); return; }
      const upgrades = role ? this.workerUpgrades : this.upgrades;
      upgrades.handleUpgrade(req, socket, head, ws => {
        req.socket.setTimeout(0);
        if (role) this.attachWorker(ws, token, device.id, role);
        else this.attach(ws, token, device.id);
      });
    });
    this.server.on('clientError', (_error, socket) => socket.destroy());
    this.server.on('tlsClientError', () => {});
  }

  private pair(req: IncomingMessage, res: ServerResponse): void {
    if (!pairingWindowOpen()) return send(res, 401);
    const size = Number(req.headers['content-length']);
    if (req.headers.authorization !== undefined || !Number.isSafeInteger(size) || size < 1 || size > C.pairBytes ||
      req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return send(res, 400);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => req.destroy(), P.timeoutMs);
    req.on('error', () => clearTimeout(timer));
    req.once('close', () => clearTimeout(timer));
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.once('end', () => {
      clearTimeout(timer);
      if (this.stopped || !pairingWindowOpen() || res.destroyed) return send(res, 401);
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400);
      try {
        // The caller cannot select its own scopes. Reuse the global guess budget and expiry check.
        const result = redeemPairingCode(body.code, { ip: req.socket.remoteAddress ?? '', name: body.name, kind: body.kind },
          name => this.credentials.issue(name, ['sessions.read', 'usage.read', 'display-state.read', C.scope]).token);
        send(res, result.status, JSON.stringify(result.token ? { token: result.token, port: req.socket.localPort }
          : { error: result.outcome, attemptsRemaining: result.attemptsRemaining }));
      } catch { send(res, 503); }
    });
  }

  private current(token: string, scope: WorkerRole | typeof C.scope = C.scope) {
    if (this.stopped) return null;
    try {
      const device = this.credentials.authenticate(token);
      return device?.scopes.includes(scope) ? device : null;
    } catch { return null; }
  }

  private attachWorker(ws: WebSocket, token: string, id: string, role: WorkerRole): void {
    this.controls.set(ws, id);
    const active = () => {
      if (ws.readyState !== WebSocket.OPEN) return false;
      if (this.current(token, role)) return true;
      ws.close(TRANSPORT_AUTH_POLICY.websocketUnauthorized, 'Unauthorized');
      return false;
    };
    // Push and relay have separate authority. Both reply over the admitted
    // socket; neither can register as a dashboard or access its broadcasts.
    const send = ws.send.bind(ws);
    ws.send = (data, options?: Parameters<WebSocket['send']>[1] | ((error?: Error) => void), callback?: (error?: Error) => void) => {
      if (!active()) {
        const onError = typeof options === 'function' ? options : callback;
        onError?.(new Error('Worker authorization lost'));
        return;
      }
      if (typeof options === 'function') send(data, options);
      else if (!options) send(data, callback);
      else send(data, options, callback);
    };
    let registered: string | undefined;
    // A live session or relay instance may reconnect using its own grant.
    // A different grant cannot replace it or inherit its same-socket controls.
    const claim = (value: unknown): boolean => {
      if (registered || typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)
        || Buffer.byteLength(value) > C.idBytes) return false;
      const key = role + ':' + value;
      const owner = this.workerOwners.get(key);
      if (owner && owner.id !== id) return false;
      registered = value;
      this.workerOwners.set(key, { id, ws });
      ws.once('close', () => {
        if (this.workerOwners.get(key)?.ws === ws) this.workerOwners.delete(key);
      });
      owner?.ws.terminate();
      return true;
    };
    let alive = true;
    const timer = setInterval(() => {
      if (!alive) return ws.terminate();
      if (!active()) return;
      alive = false;
      ws.ping();
    }, 30000);
    ws.on('pong', () => { alive = true; });
    ws.once('close', () => { clearInterval(timer); this.controls.delete(ws); });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (binary || !active()) return;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return ws.close(1007); }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      if (role === 'worker.attach') {
        if (msg.type === 'session_push_register') {
          if (msg.remoteAttach !== true || typeof msg.projectName !== 'string'
            || typeof msg.agentType !== 'string' || !Number.isInteger(msg.port)
            || msg.port < 1 || msg.port > 65535 || !claim(msg.sessionId)) return ws.close(1008, 'Invalid registration');
        } else if (!registered || registered !== msg.sessionId ||
          (msg.type !== 'session_push_state' && msg.type !== 'session_event_up')) return;
      } else if (msg.type === 'relay_hello') {
        if (!claim(msg.instanceId)) return ws.close(1008, 'Invalid registration');
      } else if (msg.type !== 'relay_sessions' || !registered) return;
      try { this.worker?.(role, msg, ws); } catch { ws.terminate(); }
    });
  }

  private attach(ws: WebSocket, token: string, id: string): void {
    this.controls.set(ws, id);
    const close = () => ws.close(TRANSPORT_AUTH_POLICY.websocketUnauthorized, 'Unauthorized');
    const sendEvent = (event: unknown) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!this.current(token)) return close();
      const payload = JSON.stringify(event);
      if (Buffer.byteLength(payload) > C.frameBytes) return;
      if (ws.bufferedAmount > P.maxBytes) return ws.terminate();
      ws.send(payload);
    };
    let active = false;
    const refresh = async () => {
      if (active || ws.readyState !== WebSocket.OPEN) return;
      if (!this.current(token)) return close();
      active = true;
      const deadline = setTimeout(() => ws.terminate(), P.timeoutMs);
      try {
        const value = await this.snapshot();
        if (ws.readyState !== WebSocket.OPEN) return;
        const device = this.current(token);
        if (!device) return close();
        const { events } = buildDeviceSnapshot(device.scopes, value.sessions, value.usage, value.display, true);
        for (const event of events) if (event.type !== 'surface_welcome') sendEvent(event);
      } catch { ws.terminate(); }
      finally { active = false; clearTimeout(deadline); }
    };
    const timer = setInterval(() => void refresh(), C.refreshMs);
    ws.once('close', () => { clearInterval(timer); this.controls.delete(ws); });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (binary) return ws.close(1003);
      let raw;
      try { raw = JSON.parse(data.toString()); } catch { return ws.close(1007); }
      const command = deviceControlCommand(raw);
      if (!command) return; // Registrations and unknown verbs grant nothing.
      if (!this.current(token)) return close();
      try { this.control?.(command); } catch { ws.terminate(); }
    });
    sendEvent({ type: 'connection', status: 'connected' });
    void refresh();
  }

  disconnect(id: string): void {
    for (const [socket, deviceId] of this.controls) {
      if (deviceId === id) socket.close(TRANSPORT_AUTH_POLICY.websocketUnauthorized, 'Unauthorized');
    }
  }

  async start(port: number, host = '0.0.0.0'): Promise<number> {
    if (port !== 0 && (!Number.isInteger(port) || port < 1024 || port > 65535 || (port >= 9120 && port <= 9139))) throw new Error('device-tls-dedicated-port-required');
    this.stopped = false;
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => { this.server.off('listening', ready); reject(error); };
      const ready = () => { this.server.off('error', failed); resolve(); };
      this.server.once('error', failed); this.server.once('listening', ready); this.server.listen(port, host);
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('device-tls-not-listening');
    return address.port;
  }
  async stop(): Promise<void> {
    this.stopped = true;
    for (const ws of this.controls.keys()) ws.terminate();
    for (const socket of this.sockets) socket.destroy();
    if (!this.server.listening) return;
    await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()));
  }
}
