/**
 * Where a session with no local window is opened: its own web UI.
 *
 * Session Island opens a session where it runs: a terminal tab, a desktop app
 * thread. An OpenClaw Gateway session and a Hermes messaging session have no
 * window on this Mac, so each daemon answers the island's origin lookup with
 * the agent's own web UI instead, and the app offers the link only when that
 * page answers. Nothing falls back to the AgentDeck Dashboard.
 *
 * OpenClaw: the Gateway serves its Control UI on the Gateway's own port. Chat
 * links follow the documented, stable path grammar (docs/web/urls.md in the
 * OpenClaw package, "Session and dashboard URLs"): `/chat/<agentId>` for the
 * main session, the 32-hex UUID short id when the key's rest ends in a UUID,
 * and one URL segment per colon-delimited rest segment otherwise. The
 * `?session=` form is a migration aid that new links must not emit. A key
 * this rule does not understand opens `/chat`, which restores the browser's
 * last selected session.
 *
 * Hermes: `hermes dashboard` serves on 127.0.0.1:9119 by default, and its
 * Sessions page lists live sessions. `/chat?resume=<id>` is not a view link:
 * it launches a second Hermes process on the same session, so it is never
 * used here.
 *
 * Swift mirror: apple/AgentDeck/App/SessionWebLinkRules.swift. Both suites
 * replay shared/session-web-link-vectors.json; the drift gate is
 * shared/src/__tests__/session-web-link.test.ts.
 */

export const HERMES_DASHBOARD_SESSIONS_URL = 'http://127.0.0.1:9119/sessions';

const UUID_TAIL = /([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/i;

function literalSegment(segment: string): string {
  if (segment === '.') return '~dot';
  if (segment === '..') return '~dotdot';
  return encodeURIComponent(segment.startsWith('~') ? '~' + segment : segment);
}

/** The Control UI chat path for one Gateway session key. */
export function openClawChatPath(sessionKey?: string | null): string {
  const match = typeof sessionKey === 'string' && sessionKey.length <= 512
    ? /^agent:([^:]+):(.+)$/.exec(sessionKey) : null;
  if (!match) return '/chat';
  const [, agent, rest] = match;
  const base = '/chat/' + encodeURIComponent(agent);
  if (rest === 'main') return base;
  const segments = rest.split(':');
  if (segments.some((s) => s.length === 0)) return '/chat';
  const uuid = segments.every((s) => !s.startsWith('incognito-')) ? UUID_TAIL.exec(rest) : null;
  if (uuid) return base + '/' + uuid.slice(1).join('').toLowerCase();
  // One literal segment could read as a short reference; `~key` forces the
  // literal reading, as the Control UI's own builder does.
  const marker = segments.length === 1 ? '/~key' : '';
  return base + marker + '/' + segments.map(literalSegment).join('/');
}

// scheme://host[:port][/path] with a DNS name, IPv4 or bracketed IPv6 host and
// no credentials. Anything else is not a Gateway address this link can trust.
const GATEWAY_URL = /^(wss?):\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::([0-9]{1,5}))?(?:[/?#].*)?$/i;

/** The Control UI link for a Gateway WebSocket URL, or null when it is not ws/wss. */
export function openClawControlUiUrl(gatewayUrl: string, sessionKey?: string | null): string | null {
  const match = GATEWAY_URL.exec(gatewayUrl);
  if (!match) return null;
  const secure = match[1].toLowerCase() === 'wss';
  const port = match[3] === undefined ? null : Number(match[3]);
  if (port !== null && (port < 1 || port > 65535)) return null;
  const keepPort = port !== null && port !== (secure ? 443 : 80);
  const host = match[2].toLowerCase() + (keepPort ? ':' + port : '');
  return `${secure ? 'https' : 'http'}://${host}${openClawChatPath(sessionKey)}`;
}
