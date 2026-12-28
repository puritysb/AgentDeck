/** Server-owned device authority. Surface registration is never an authority grant. */
export const DEVICE_CREDENTIALS = {
  version: 1, prefix: 'addev1.', file: 'device-credentials.json',
  maxDevices: 256, maxBytes: 131_072, maxNameBytes: 160,
  scopes: ['sessions.read', 'usage.read', 'display-state.read', 'dashboard.control', 'worker.attach', 'worker.relay'],
} as const;
export type DeviceScope = typeof DEVICE_CREDENTIALS.scopes[number];
export interface DeviceCredentialRecord {
  id: string;
  name: string;
  verifier: string;
  scopes: DeviceScope[];
  createdAt: number;
  revokedAt: number | null;
}
export interface DeviceCredentialState {
  version: 1;
  authority: string;
  revision: number;
  devices: DeviceCredentialRecord[];
}
const hex32 = /^[a-f0-9]{32}$/;
const hex64 = /^[a-f0-9]{64}$/;
const integer = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** Reserve the whole namespace, including malformed credentials, against legacy approval fallback. */
export function isDeviceCredential(raw: unknown): boolean {
  return typeof raw === 'string' && raw.startsWith(DEVICE_CREDENTIALS.prefix);
}
export function deviceCredentialId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return /^addev1\.([a-f0-9]{32})\.[a-f0-9]{64}$/.exec(raw)?.[1] ?? null;
}
export function parseDeviceCredentialState(raw: unknown): DeviceCredentialState | null {
  if (!record(raw) || raw.version !== 1 || typeof raw.authority !== 'string' || !hex32.test(raw.authority)
    || !integer(raw.revision) || !Array.isArray(raw.devices) || raw.devices.length > DEVICE_CREDENTIALS.maxDevices) return null;
  const ids = new Set<string>();
  const devices: DeviceCredentialRecord[] = [];
  for (const item of raw.devices) {
    if (!record(item) || typeof item.id !== 'string' || !hex32.test(item.id) || ids.has(item.id)
      || typeof item.name !== 'string' || !item.name.trim() || new TextEncoder().encode(item.name).length > DEVICE_CREDENTIALS.maxNameBytes
      || /[\u0000-\u001f\u007f]/.test(item.name)
      || typeof item.verifier !== 'string' || !hex64.test(item.verifier)
      || !Array.isArray(item.scopes) || item.scopes.length === 0
      || !item.scopes.every(s => DEVICE_CREDENTIALS.scopes.some(known => known === s))
      || new Set(item.scopes).size !== item.scopes.length || !integer(item.createdAt)
      || (item.revokedAt !== null && (!integer(item.revokedAt) || item.revokedAt < item.createdAt))) return null;
    ids.add(item.id);
    devices.push({ id: item.id, name: item.name, verifier: item.verifier, scopes: [...item.scopes].sort() as DeviceScope[],
      createdAt: item.createdAt, revokedAt: item.revokedAt as number | null });
  }
  return {version: 1, authority: raw.authority, revision: raw.revision, devices: devices.sort((a, b) => a.id.localeCompare(b.id))};
}

/** Only an admitted current local owner can supply peer state. Never import from a device. */
export function mergeDeviceCredentialState(local: DeviceCredentialState, peer: DeviceCredentialState): DeviceCredentialState {
  const a = parseDeviceCredentialState(local), b = parseDeviceCredentialState(peer);
  if (!a || !b) throw new Error('invalid-device-credential-state');
  if (a.authority !== b.authority) {
    if (a.devices.length !== 0) throw new Error('conflicting-device-authority');
    return b;
  }
  const devices = new Map(a.devices.map(d => [d.id, d]));
  for (const incoming of b.devices) {
    const existing = devices.get(incoming.id);
    if (!existing) { devices.set(incoming.id, incoming); continue; }
    if (existing.verifier !== incoming.verifier || existing.createdAt !== incoming.createdAt
      || JSON.stringify(existing.scopes) !== JSON.stringify(incoming.scopes) || existing.name !== incoming.name) {
      throw new Error('conflicting-device-credential');
    }
    // A stale owner can never resurrect a revoked credential. Tombstones are retained.
    devices.set(incoming.id, {...existing, revokedAt: existing.revokedAt === null ? incoming.revokedAt
      : incoming.revokedAt === null ? existing.revokedAt : Math.max(existing.revokedAt, incoming.revokedAt)});
  }
  const merged = parseDeviceCredentialState({version: 1, authority: a.authority,
    revision: Math.max(a.revision, b.revision) + 1, devices: [...devices.values()]});
  if (!merged) throw new Error('device-credential-state-limit');
  return merged;
}

/** The read-only snapshot does not grant any control authority. */
export function deviceHttpAllowed(method: string, target: string): boolean {
  return method === 'GET' && target === '/device/snapshot';
}
export function deviceMessageAllowed(value: unknown): boolean {
  if (!record(value) || value.type !== 'client_register' || value.clientType !== 'companion' || !record(value.surface)) return false;
  const surface = value.surface;
  return surface.protocol === 1 && Array.isArray(surface.profiles) && surface.profiles.length === 1
    && record(surface.profiles[0]) && surface.profiles[0].id === 'display-only/v1'
    && Array.isArray(surface.profiles[0].capabilities)
    && surface.profiles[0].capabilities.every(s => DEVICE_CREDENTIALS.scopes.some(known => known.endsWith('.read') && known === s));
}


/** A separate credential grant and socket. Never attach it to the local hub's fan-out. */
export const DEVICE_CONTROL = {
  path: '/device/control', pairPath: '/pair', scope: 'dashboard.control',
  pairBytes: 4096, frameBytes: 8192, refreshMs: 5000, idBytes: 256, questionBytes: 4096, maxIndex: 255, maxOptions: 16,
  provision: 'device_provision', tokenLength: 104, maxCaDer: 2048, maxHostname: 253, maxProvisionBytes: 4094,
} as const;

type DeviceAction = { type: 'interrupt' | 'escape' } | { type: 'select_option'; index: number; question?: string };
export type DeviceControlCommand =
  | { type: 'permission_decision'; requestId: string; decision: 'allow' | 'deny' }
  | { type: 'session_command'; sessionId: string; command: DeviceAction };

const utf8 = new TextEncoder();
const validId = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
  && !/[\u0000-\u001f\u007f]/.test(v) && utf8.encode(v).length <= DEVICE_CONTROL.idBytes;
const only = (obj: Record<string, unknown>, ...keys: string[]) => Object.keys(obj).every(k => keys.includes(k));

/** Reconstruct every accepted command, including its inner payload. Never delegate a raw envelope. */
export function deviceControlCommand(raw: unknown): DeviceControlCommand | null {
  if (!record(raw)) return null;
  if (raw.type === 'permission_decision' && only(raw, 'type', 'requestId', 'decision') && validId(raw.requestId)
    && (raw.decision === 'allow' || raw.decision === 'deny')) {
    return { type: raw.type, requestId: raw.requestId, decision: raw.decision };
  }
  if (!validId(raw.sessionId)) return null;
  const sessionId = raw.sessionId;
  const nested = raw.type === 'session_command' && only(raw, 'type', 'sessionId', 'command');
  const cmd = nested ? raw.command : raw.type === 'select_option' ? raw : null;
  if (!record(cmd)) return null;
  if (nested && only(cmd, 'type') && (cmd.type === 'interrupt' || cmd.type === 'escape')) {
    return { type: 'session_command', sessionId, command: { type: cmd.type } };
  }
  if (cmd.type !== 'select_option' || !only(cmd, 'type', 'index', 'question', ...(nested ? [] : ['sessionId']))
    || typeof cmd.index !== 'number' || !Number.isInteger(cmd.index) || cmd.index < 0 || cmd.index > DEVICE_CONTROL.maxIndex
    || (cmd.question !== undefined && (typeof cmd.question !== 'string'
      || utf8.encode(cmd.question).length > DEVICE_CONTROL.questionBytes))) return null;
  return { type: 'session_command', sessionId, command: {
    type: 'select_option', index: cmd.index, ...(cmd.question === undefined ? {} : { question: cmd.question }),
  } };
}
