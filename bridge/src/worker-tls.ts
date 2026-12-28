import { createHash, X509Certificate } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { isAbsolute } from 'node:path';
import type { RequestOptions } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import WebSocket from 'ws';
import { DEVICE_SECURITY, deviceCredentialId, RELAY_POLICY } from '@agentdeck/shared';

export const workerPaths = { 'worker.attach': '/device/attach', 'worker.relay': '/device/relay' } as const;
export type WorkerRole = keyof typeof workerPaths;

interface WorkerProfile {
  version: 1; host: string; port: number; hostname: string; ca_der: string;
  token: string; role: WorkerRole; trust: { version: 1; sha256: string };
}

/** The endpoint and its trust root come from one private, operator-delivered file.
 * Never consult discovery, plaintext health, or a remote-provided replacement. */
export function loadWorkerProfile(file: string, role: WorkerRole): WorkerProfile {
  if (!isAbsolute(file)) throw new Error('Use an absolute worker profile path');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > DEVICE_SECURITY.maxBytes || (process.platform !== 'win32' &&
      (st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0))) throw new Error('Worker profile must be a private file');
    const p = JSON.parse(readFileSync(fd,'utf8'));
    if (p?.version !== 1 || p.role !== role || !isIPv4(p.host) || !Number.isInteger(p.port)
      || p.port < 1024 || p.port > 65535 || (p.port >= 9120 && p.port <= 9139)
      || typeof p.hostname !== 'string' || p.hostname.length > 253 ||
      !p.hostname.split('.').every((s:string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
      || !deviceCredentialId(p.token) || p.trust?.version !== 1 || typeof p.trust.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(p.trust.sha256) || typeof p.ca_der !== 'string') throw new Error('Invalid worker profile');
    const ca = new X509Certificate(Buffer.from(p.ca_der,'base64'));
    if (ca.raw.toString('base64') !== p.ca_der) throw new Error('Invalid worker CA');
    return p;
  } catch { throw new Error('Invalid, unreadable or non-private worker profile'); }
  finally { closeSync(fd); }
}

export function openWorkerSocket(file: string, expected: {host:string;port:number}, role: WorkerRole, timeout: number) {
  const p = loadWorkerProfile(file, role);
  if (p.host !== expected.host || p.port !== expected.port) throw new Error('Worker endpoint changed');
  // ws forwards these options to https.request. Its standalone type for
  // checkServerIdentity describes key bytes instead of Node's PeerCertificate.
  const options: RequestOptions & Pick<WebSocket.ClientOptions,
    'handshakeTimeout'|'followRedirects'|'perMessageDeflate'|'maxPayload'> = {
    handshakeTimeout: timeout, followRedirects: false, agent: false, perMessageDeflate: false,
    maxPayload: RELAY_POLICY.RELAY_MAX_MESSAGE_BYTES, servername: p.hostname, rejectUnauthorized: true,
    ca: new X509Certificate(Buffer.from(p.ca_der,'base64')).toString(), minVersion: 'TLSv1.2',
    checkServerIdentity: (_name, cert) => checkServerIdentity(p.hostname, cert) ??
      (createHash('sha256').update(cert.raw).digest('hex') === p.trust.sha256 ? undefined : new Error('Worker certificate mismatch')),
    headers: {Authorization: `Bearer ${p.token}`},
  };
  return new WebSocket(`wss://${p.host}:${p.port}${workerPaths[role]}`, options);
}
