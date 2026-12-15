export { DAEMON_CONFIGURATION_POLICY } from './daemon-configuration.js';
export { DAEMON_RECOVERY_POLICY } from './daemon-recovery.js';
/** Pure policies shared by the Node and native Swift daemons. */
export const DAEMON_CHECKPOINT_POLICY = {
  version: 1, subscriptionId: 'subscribe', maxBytes: 262_144, receiptLimit: 1024, ackTimeoutMs: 1500,
  prepareLeaseMs: 10_000,
  maxCounter: Number.MAX_SAFE_INTEGER - 1,
  receiptFields: ['cardId', 'sessionId', 'requestId', 'action', 'choiceId', 'decision', 'index', 'value', 'text', 'question'],
  statuses: ['applied', 'expired', 'unknown_card', 'rejected'],
} as const;
export const DAEMON_HANDOVER = {
  exitWaitMs: 12_000,
  bindableWaitMs: 30_000,
  preferredPortReclaimMs: 20_000,
  darwinPortReclaimMs: 90_000,
  startupMarginMs: 15_000,
  localKeyHeader: 'x-agentdeck-handover-key',
  healthProofHeader: 'x-agentdeck-health-proof',
  localKeyBytes: 32,
  localKeySuffix: '.key',
} as const;

/** Cover negotiation, the macOS bind retry and startup before Swift reclaims. */
export const DAEMON_TAKEOVER_YIELD_MS = DAEMON_HANDOVER.exitWaitMs
  + DAEMON_HANDOVER.bindableWaitMs + DAEMON_HANDOVER.darwinPortReclaimMs
  + DAEMON_HANDOVER.startupMarginMs;

export const KIRO_OBSERVATION_WINDOW_MS = 30 * 60 * 1000;
export const KIRO_TURN_BOUNDARIES = { turn_start: 'processing', turn_end: 'idle' } as const;

/** Silence and late message records do not synthesize a turn boundary. */
export function kiroTurnState(state: 'processing' | 'idle', event: string): 'processing' | 'idle' {
  return Object.hasOwn(KIRO_TURN_BOUNDARIES, event)
    ? KIRO_TURN_BOUNDARIES[event as keyof typeof KIRO_TURN_BOUNDARIES] : state;
}

/** Missing legacy identity is unknown; only an explicit runtime conflicts. */
export function acceptsDaemonRuntime(isSwift: boolean | undefined, expectingNode: boolean): boolean {
  return !expectingNode || isSwift !== true;
}

export const KIRO_LEGACY_BOUNDARIES = {
  Prompt: 'processing', ToolResult: 'processing', ToolResults: 'processing', TurnEnd: 'idle',
} as const;
export function kiroLegacyTurnState(state: 'processing' | 'idle', event: string, hasToolUse: boolean): 'processing' | 'idle' {
  if (event === 'AssistantMessage') return hasToolUse ? 'processing' : 'idle';
  return Object.hasOwn(KIRO_LEGACY_BOUNDARIES, event)
    ? KIRO_LEGACY_BOUNDARIES[event as keyof typeof KIRO_LEGACY_BOUNDARIES] : state;
}

/** Discovery/fallback contract. Override only for an isolated daemon group. */
export const DEFAULT_DAEMON_PORT_WINDOW: readonly [number, number] = [9120, 9139];
export const DAEMON_PORT_WINDOW_LIMITS = { min: 1024, max: 65535 } as const;
/** ECMAScript whitespace, shared with the native parser. */
export const DAEMON_PORT_WINDOW_WHITESPACE = [9, 10, 11, 12, 13, 32, 160, 5760,
  8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279];
export function parseDaemonPortWindow(raw?: string): readonly [number, number] {
  const match = /^(\d{4,5})\s*-\s*(\d{4,5})$/.exec(raw?.trim() ?? '');
  if (!match) return DEFAULT_DAEMON_PORT_WINDOW;
  const lo = Number(match[1]), hi = Number(match[2]);
  if (lo < DAEMON_PORT_WINDOW_LIMITS.min || hi > DAEMON_PORT_WINDOW_LIMITS.max || hi < lo) return DEFAULT_DAEMON_PORT_WINDOW;
  return [lo, hi];
}

/**
 * How long an observed session stays listed, whichever daemon lists it.
 * A process known to host only that session decides: the row lives as long as
 * the process does. These windows apply when no such process is known.
 */
export const SESSION_PRESENCE_POLICY = {
  /** No hook at all. */
  silentMs: 30 * 60_000,
  /** Waiting for the user, who may be away. */
  awaitingMs: 6 * 60 * 60_000,
  /** A Codex thread whose turn ended, with no process to show it is still open. */
  codexFinishedMs: 60_000,
  /** An idle Codex thread in an app server, which keeps old threads open. */
  codexSharedHostIdleMs: 90_000,
  /** A silent working turn with no tool running is presumed over. */
  staleTurnMs: 10 * 60_000,
} as const;
