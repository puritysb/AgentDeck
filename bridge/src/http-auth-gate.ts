/** The ordinary HTTP listener is local-only except for secret-free health.
 * Enrollment belongs exclusively to DeviceTLSServer. No address approval or
 * fleet credential can authorize LAN traffic on this listener.
 */
import type { IncomingMessage } from 'http';
import { isDeviceCredential } from '@agentdeck/shared';
import { isLocalConnection, localTrustOf, validateToken } from './auth.js';

export type HttpGateDecision = 'allow' | 'public-health' | 'deny';

export function isAuthorizedHttpRequest(
  req: Pick<IncomingMessage, 'url' | 'headers' | 'method'> & { socket: { remoteAddress?: string; localPort?: number } },
  peerOwnedByUser = false,
): boolean {
  // Scoped device credentials belong only to the TLS listener. Check before
  // loopback trust and legacy IP/device approval, including malformed tokens.
  const bearer = req.headers.authorization;
  if (typeof bearer === 'string' && isDeviceCredential(bearer.replace(/^Bearer /, ''))) return false;
  try {
    if (isDeviceCredential(new URL(req.url ?? '/', 'http://localhost').searchParams.get('token'))) return false;
  } catch { return false; }
  if (!isLocalConnection(req.socket.remoteAddress ?? '') || localTrustOf(req) !== 'trusted') return false;
  if (peerOwnedByUser) return true;

  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ') && validateToken(auth.slice(7))) {
    return true;
  }

  return false;
}

/** An open pairing window never changes the cleartext listener. */
export function gateHttpRequest(
  method: string,
  pathname: string,
  authorized: boolean,
): HttpGateDecision {
  if (authorized) return 'allow';
  if (method === 'GET' && pathname === '/health') return 'public-health';
  return 'deny';
}

/**
 * The `/health` payload served to unauthenticated LAN peers. Discovery-grade
 * only: enough for a companion app to identify a daemon (`mode`) and for a
 * remote worker to see the attach capability bits — never credentials,
 * device inventory, or session state. `authRequired` tells clients to open
 * their pairing flow instead of retrying.
 */
export function buildPublicHealth(port: number): Record<string, unknown> {
  return {
    status: 'ok',
    mode: 'daemon',
    port,
    sameSocketControl: true,
    daemonRelay: true,
    authRequired: true,
  };
}
