import { peerProbes, MAX_CONCURRENT_PROBES } from './mac-probes.js';
import { request, type ClientRequest } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, renameSync, lstatSync, openSync, readSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { isIP, type Socket } from 'node:net';
import { endianness } from 'node:os';
import { createHmac, randomBytes } from 'node:crypto';
import { log } from './logger.js';
import { atomicWritePrivateFile, ensurePrivateDirectory } from './private-files.js';
import { windowsTCPPeerOwner } from './windows-peer-owner.js';
import { promisify } from 'node:util';
import { DAEMON_HANDOVER } from '@agentdeck/shared';
import { DARWIN_UNIX_SOCKET_PATH_MAX_BYTES, MAC_APP_BUNDLE_ID, MAC_OWNER_LOOKUP_MS, macOwnerSocketDirectories, swiftOwnerSocketPath } from '@agentdeck/shared/mac-owner-socket';
export { swiftOwnerSocketPath } from '@agentdeck/shared/mac-owner-socket';

const execFileAsync = promisify(execFile);

// A busy Mac took up to 5.13 s to identify a dashboard. Let one lookup
// complete. Keep the whole check below the task channel's 6 s handshake,
// including any retry after a missing answer.
const LSOF_TIMEOUT_MS = 5_500;
const LSOF_RETRY_TIMEOUT_MS = 1_250;
const NO_ANSWER_LOG_MS = 60_000;
type SocketAddresses = Pick<Socket, 'localAddress' | 'localPort' | 'remoteAddress' | 'remotePort' | 'destroyed'>;
type Endpoint = { address: string; port: number };
type SocketOwner = { uid: number; pid?: number } | { uid?: never; pid: number };
/** null: the system named no owner. undefined: it did not answer, which proves nothing. */
type Lookup = SocketOwner | null | undefined;
let activeLsof = 0;
let noAnswerLoggedAt = 0;
const cache = new WeakMap<SocketAddresses, Promise<Lookup>>();

function normalize(address: string): string | null {
  const raw = address.split('%', 1)[0];
  if (isIP(raw) === 4) return raw;
  if (isIP(raw) !== 6) return null;
  const canonical = new URL('http://[' + raw + ']').hostname.slice(1, -1);
  if (canonical.startsWith('::ffff:')) {
    const parts = canonical.slice(7).split(':');
    if (parts.length === 2) return parts.flatMap(part => {
      const word = Number.parseInt(part, 16);
      return [word >>> 8, word & 255];
    }).join('.');
  }
  return canonical;
}

function endpoint(text: string | undefined): Endpoint | null {
  const match = /^(.+):(\d+)$/.exec(text ?? '');
  if (!match) return null;
  const address = normalize(match[1].replace(/^\[|\]$/g, ''));
  const port = Number(match[2]);
  return address && port > 0 && port <= 65535 ? { address, port } : null;
}

function same(actual: Endpoint | null, expected: Endpoint): boolean {
  return actual?.address === expected.address && actual.port === expected.port;
}

export function lsofSocketOwner(text: string, peer: Endpoint, target: Endpoint): SocketOwner | null {
  let uid = Number.NaN;
  let pid = Number.NaN;
  let result: SocketOwner | null = null;
  for (const record of text.split('\0')) {
    const field = record.replace(/^\n+/, '');
    if (field.startsWith('p')) {
      pid = Number(field.slice(1));
      uid = Number.NaN;
    } else if (field.startsWith('u')) {
      uid = /^u\d+$/.test(field) ? Number(field.slice(1)) : Number.NaN;
    } else if (field.startsWith('n')) {
      const [from, to] = field.slice(1).split('->');
      if (!same(endpoint(from), peer) || !same(endpoint(to), target)) continue;
      if (!Number.isSafeInteger(uid) || uid < 0 || !Number.isSafeInteger(pid) || pid <= 0) return null;
      if (result && (result.uid !== uid || result.pid !== pid)) return null;
      result = { uid, pid };
    }
  }
  return result;
}

function linuxEndpoint(value: string | undefined): Endpoint | null {
  const [rawIP, rawPort] = (value ?? '').split(':');
  if (!rawPort || !/^[0-9A-Fa-f]{4}$/.test(rawPort) || !/^(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{32})$/.test(rawIP ?? '')) return null;
  const bytes = Buffer.from(rawIP, 'hex');
  if (endianness() === 'LE') {
    for (let at = 0; at < bytes.length; at += 4) bytes.subarray(at, at + 4).reverse();
  }
  const ip = bytes.length === 4 ? [...bytes].join('.') : (bytes.toString('hex').match(/.{4}/g) ?? []).join(':');
  const address = normalize(ip);
  return address ? { address, port: Number.parseInt(rawPort, 16) } : null;
}

export function procSocketOwner(text: string, peer: Endpoint, target: Endpoint): SocketOwner | null {
  let result: SocketOwner | null = null;
  for (const line of text.split('\n').slice(1)) {
    const field = line.trim().split(/\s+/);
    if (field[3] !== '01' || !same(linuxEndpoint(field[1]), peer) || !same(linuxEndpoint(field[2]), target)) continue;
    const uid = Number(field[7]);
    if (!Number.isSafeInteger(uid) || uid < 0 || (result && result.uid !== uid)) return null;
    result = { uid };
  }
  return result;
}

async function lsofOwner(peer: Endpoint, target: Endpoint, timeout = LSOF_TIMEOUT_MS): Promise<Lookup> {
  if (activeLsof >= MAX_CONCURRENT_PROBES) return undefined;
  activeLsof += 1;
  try {
    // Without -b, lsof first calls stat() on every mounted volume, and one slow disk
    // holds up the answer. A connection needs none of that. -w drops its warnings.
    const args = [
      '-b', '-w', '-nP', '-a', '-iTCP:' + peer.port, '-sTCP:ESTABLISHED', '-F0pun',
    ];
    const maxBuffer = 32 * 1024;
    if (peerProbes) {
      const result = await peerProbes.read('/usr/sbin/lsof', args, timeout, maxBuffer);
      if (result?.code === 1) return null;
      return result?.code === 0 && result.stdout ? lsofSocketOwner(result.stdout, peer, target) : undefined;
    }
    const { stdout } = await execFileAsync('/usr/sbin/lsof', args, { timeout, maxBuffer });
    // lsof never succeeds without output. Node returns none when its own time limit runs
    // late and drops an answer that had already arrived.
    return stdout ? lsofSocketOwner(stdout, peer, target) : undefined;
  } catch (error) {
    // lsof exits with 1 when nothing matches. Any other failure is no answer.
    return (error as { code?: unknown }).code === 1 ? null : undefined;
  } finally {
    activeLsof -= 1;
  }
}

async function lookup(peer: Endpoint, target: Endpoint): Promise<Lookup> {
  try {
    if (process.platform === 'win32') {
      const pid = await windowsTCPPeerOwner(peer, target);
      return pid == null ? pid : { pid };
    }
    if (process.platform === 'darwin') {
      // One lookup without an answer must not cost this account its access, so ask
      // once more.
      const deadline = performance.now() + MAC_OWNER_LOOKUP_MS;
      const first = await lsofOwner(peer, target);
      if (first !== undefined) return first;
      const remaining = Math.floor(deadline - performance.now());
      if (remaining <= 0) return undefined;
      return await lsofOwner(peer, target, Math.min(remaining, LSOF_RETRY_TIMEOUT_MS));
    }
    if (process.platform === 'linux') {
      const rows = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(path =>
        readFile(path, 'utf8').catch(() => '')));
      const matches = rows.map(row => procSocketOwner(row, peer, target)).filter(owner => owner !== null);
      return matches.every(owner => owner.uid === matches[0].uid) ? matches[0] ?? null : null;
    }
  } catch { /* An unreadable tuple has no authority. */ }
  return null;
}

function noteNoAnswer(now = Date.now()): void {
  if (now - noAnswerLoggedAt < NO_ANSWER_LOG_MS) return;
  noAnswerLoggedAt = now;
  log('The system did not say in time which account a local connection belongs to. '
    + 'The request was answered as a LAN peer (pairing token required), and the next one asks again.');
}

function ownerOf(socket: SocketAddresses): Promise<Lookup> {
  let proof = cache.get(socket);
  if (!proof) {
    const address = socket.remoteAddress && normalize(socket.remoteAddress);
    const local = socket.localAddress && normalize(socket.localAddress);
    const remotePort = socket.remotePort;
    const localPort = socket.localPort;
    if (!address || !local || !remotePort || !localPort || socket.destroyed) return Promise.resolve(null);
    proof = lookup({ address, port: remotePort }, { address: local, port: localPort });
    cache.set(socket, proof);
    // Kept, a missing answer would refuse this connection for as long as it lives.
    void proof.then(owner => { if (owner === undefined) cache.delete(socket); });
  }
  return proof.then(owner => socket.destroyed ? null : owner);
}

export async function tcpPeerOwner(socket: SocketAddresses): Promise<SocketOwner | null> {
  return await ownerOf(socket) ?? null;
}

export const socketOwnerProofSupported = ['darwin', 'linux', 'win32'].includes(process.platform);

/** undefined: the system did not answer. Only true is proof. */
async function ownedByThisAccount(socket: SocketAddresses): Promise<boolean | undefined> {
  if (!socketOwnerProofSupported) return true;
  const owner = await ownerOf(socket);
  if (owner === undefined) return undefined;
  if (process.platform === 'win32') return owner !== null;
  const uid = process.getuid?.();
  return uid !== undefined && owner?.uid === uid;
}

/** Only true proves ownership. A missing answer can be retried on a new connection. */
export async function currentUserTCPPeerStatus(socket: SocketAddresses): Promise<boolean | undefined> {
  const owned = await ownedByThisAccount(socket);
  if (owned === undefined) noteNoAnswer();
  return owned;
}

export async function isCurrentUserTCPPeer(socket: SocketAddresses): Promise<boolean> {
  return await currentUserTCPPeerStatus(socket) === true;
}

const verifiedHealth = new WeakSet<object>();

export function markOwnerVerifiedHealth(health: object): void {
  verifiedHealth.add(health);
}

export function hasVerifiedHealthOwner(health: object): boolean {
  return verifiedHealth.has(health);
}

/** Send on the exact socket whose connected peer the OS identified. */
export function endAfterOwnerCheck(request: ClientRequest, body?: string): void {
  request.on('socket', socket => {
    const verify = () => {
      // Without a log line: the terminal dashboard gets here too, and it would stay on screen.
      void ownedByThisAccount(socket).then(owned => {
        if (request.destroyed) return;
        if (!owned) {
          request.destroy(new Error('Cannot verify this local daemon’s socket owner'));
          return;
        }
        if (process.platform !== 'darwin') {
          request.end(body);
          return;
        }
        void tcpPeerOwner(socket).then(owner => {
          if (request.destroyed || socket.destroyed) return;
          const proof = owner?.pid && socket.remotePort && readSwiftHandoverKey(socket.remotePort, owner.pid);
          if (proof) request.setHeader(DAEMON_HANDOVER.localKeyHeader, proof);
          request.end(body);
        });
      });
    };
    if (socket.connecting) socket.once('connect', verify);
    else verify();
  });
}

let macAppCache: string | null | undefined;

function macAppCacheDirectory(): string | null {
  if (macAppCache !== undefined) return macAppCache;
  macAppCache = null;
  try {
    const root = execFileSync('/usr/bin/getconf', ['DARWIN_USER_CACHE_DIR'], {
      encoding: 'utf8', timeout: 500, maxBuffer: 4096, windowsHide: true,
    }).trim();
    if (!isAbsolute(root)) return null;
    const status = lstatSync(root);
    if (!status.isDirectory() || status.uid !== process.getuid?.() || (status.mode & 0o077) !== 0) return null;
    macAppCache = join(root, MAC_APP_BUNDLE_ID);
  } catch { /* No account-private Darwin cache was available. */ }
  return macAppCache;
}

// A login service cannot always publish a socket inside the app container.
// Authenticate the exact response and the live loopback port pair instead.
// The random key never crosses HTTP. A new listener replaces the old key.
export function nodeHealthSigner(port: number, cache: () => string | null = macAppCacheDirectory) {
  const key = randomBytes(DAEMON_HANDOVER.localKeyBytes);
  let published = false;
  return (nonce: string, client: number, body: string): string | undefined => {
    if (!/^[0-9a-f-]{36}$/i.test(nonce) || !client) return;
    try {
      const root = cache();
      if (!root) return;
      const folder = join(root, 'adk');
      const file = join(folder, 'n-' + port + DAEMON_HANDOVER.localKeySuffix);
      if (!published || !lstatSync(file, { throwIfNoEntry: false })) {
        const parent = lstatSync(root);
        if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077)) return;
        ensurePrivateDirectory(folder);
        atomicWritePrivateFile(file, key);
        published = true;
      }
      return createHmac('sha256', key).update([port, client, nonce, body].join('\n')).digest('base64');
    } catch { return; }
  };
}

function readSwiftHandoverKey(port: number, pid: number): string | undefined {
  if (process.env.AGENTDECK_DATA_DIR) return;
  const appCache = macAppCacheDirectory();
  if (!appCache) return;
  const directory = join(appCache, 'adk');
  let fd: number | undefined;
  try {
    const parent = lstatSync(directory);
    const uid = process.getuid?.();
    if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077) !== 0) return;
    const path = join(directory, `s-${port}-${pid}${DAEMON_HANDOVER.localKeySuffix}`);
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    const length = DAEMON_HANDOVER.localKeyBytes * 2;
    if (!file.isFile() || file.uid !== uid || (file.mode & 0o077) !== 0 || file.size !== length) return;
    const bytes = Buffer.alloc(length);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return;
    const key = bytes.toString('latin1');
    if (/^[0-9a-f]+$/.test(key)) return key;
  } catch { /* No proof file for this connected peer. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

// A LaunchAgent can own the Node listener but lack permission to publish
// its health socket inside the sandbox. A successful interactive start can
// publish the same socket inode, without copying credentials or granting the
// service access to the container. Both directories must already be private.
export function publishNodeHealthSocket(port: number, pid: number, directories = macOwnerSocketDirectories()): boolean {
  if (process.platform !== 'darwin' || !Number.isInteger(port) || port < 1 || port > 65535
      || !Number.isSafeInteger(pid) || pid <= 0 || directories.length !== 2) return false;
  const [source, target] = directories;
  try {
    const uid = process.getuid?.();
    for (const dir of directories) {
      const parent = lstatSync(dirname(dir));
      const info = lstatSync(dir);
      if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) !== 0
          || !info.isDirectory() || info.uid !== uid || (info.mode & 0o077) !== 0) return false;
    }
    const name = 'n-' + port + '-' + pid + '.sock';
    const socket = join(source, name + '.handoff');
    const info = lstatSync(socket);
    if (!info.isSocket() || info.uid !== uid) return false;
    const direct = lstatSync(join(target, name), { throwIfNoEntry: false });
    if (direct) return direct.isSocket() && direct.uid === uid;
    const alias = join(target, 'n-' + port + '-supervised.sock');
    if (Buffer.byteLength(alias) > DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) return false;
    const old = lstatSync(alias, { throwIfNoEntry: false });
    if (old && (!old.isSocket() || old.uid !== uid)) return false;
    // A second hard link still resolves to the service's private path in
    // the App Sandbox. Move a dedicated listener, retaining the original.
    renameSync(socket, alias);
    return true;
  } catch { return false; }
}

// POSIX installers look for s-<port>-*<pid>.sock. The hooks infix keeps
// this write-only endpoint out of swiftOwnerSocketPath's numeric PID match.
export function nodeHookSocketPath(port: number): string | undefined {
  if (process.platform !== 'darwin') return;
  const directory = macOwnerSocketDirectories()[0];
  const socket = join(directory, `s-${port}-hooks-${process.pid}.sock`);
  if (Buffer.byteLength(socket) > DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) return;
  try {
    const parent = lstatSync(dirname(directory));
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0) return;
    ensurePrivateDirectory(directory);
    return socket;
  } catch { return; }
}

export function nodeOwnerSocketPaths(port: number): string[] {
  if (process.platform !== 'darwin') return [];
  const directories = macOwnerSocketDirectories();
  const paths = directories.flatMap(directory => {
    try {
      const parent = lstatSync(dirname(directory));
      if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0) return [];
      const path = join(directory, 'n-' + port + '-' + process.pid + '.sock');
      if (Buffer.byteLength(path) > DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) return [];
      ensurePrivateDirectory(directory);
      return [path];
    } catch { return []; }
  });
  if (directories.length === 2 && paths.length === 1 && dirname(paths[0]) === directories[0]) {
    const handoff = paths[0] + '.handoff';
    if (Buffer.byteLength(handoff) <= DARWIN_UNIX_SOCKET_PATH_MAX_BYTES) paths.push(handoff);
  }
  return paths;
}

export async function fetchLocalOperator(port: number, path: string, init: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  redirect?: 'error';
} = {}): Promise<Response> {
  const socketPath = swiftOwnerSocketPath(port);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, socketPath, path, method: init.method, signal: init.signal, agent: false,
      headers: {
        Host: '127.0.0.1:' + port,
        ...init.headers,
        ...(init.body === undefined ? {} : { 'Content-Length': Buffer.byteLength(init.body) }),
      },
    }, async res => {
      try {
        const status = res.statusCode ?? 500;
        if (init.redirect === 'error' && [301, 302, 303, 307, 308].includes(status)) {
          throw new Error('Local operator request cannot follow a redirect');
        }
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of res) {
          length += chunk.length;
          if (length > 16 * 1024 * 1024) throw new Error('Local operator response too large');
          chunks.push(chunk);
        }
        const body = [204, 205, 304].includes(status) ? null : Uint8Array.from(Buffer.concat(chunks));
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
        resolve(new Response(body, { status, headers }));
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.on('error', reject);
    if (socketPath) req.end(init.body);
    else endAfterOwnerCheck(req, init.body);
  });
}
