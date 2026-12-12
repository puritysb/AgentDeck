import { EventEmitter } from 'events';
import { createServer, type Server } from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { createPublicKey, createPrivateKey, sign as cryptoSign, randomUUID } from 'crypto';
import WebSocket from 'ws';
import { debug, log, logError } from '../logger.js';
import { localTrustOf, logLocalTrustRefusal } from '../auth.js';
import { summarizeResponse } from '../timeline-summarizer.js';
import { nextOpenClawSteeringKey, openClawMainSessionKeyFromHello, pickOpenClawSteeringKey } from '@agentdeck/shared';
import { extractTopicHint, extractTopicHintWithKind, promptSnippetFallback, prepareMarkdownDetail } from '@agentdeck/shared';
import {
  cleanRawText,
  cleanNopMarkers,
  isOpenClawCronPrompt,
  ED25519_SPKI_PREFIX_LEN,
  GATEWAY_PROTOCOL_VERSION,
  GatewayLiveActivity,
  GATEWAY_LIVE_RULES,
  resolveGatewayHealth,
} from '@agentdeck/shared';
import type {
  AgentAdapter,
  AgentCapabilities,
  AdapterStartOptions,
  AdapterEvent,
  PluginCommand,
  TimelineEntry,
  GatewayResponseFrame,
  GatewayEventFrame,
  GatewaySession,
  GatewayMethodMap,
  DeviceIdentity,
  DeviceAuthToken,
} from '../types.js';
import type { AdapterContext, ChatEventPayload } from '@agentdeck/shared';
import { openClawSessionSettings, isSessionSettingsTargetKey, isSessionSettingKey, isSessionSettingValue, SESSION_SETTINGS_RULES, type SessionSetting } from '@agentdeck/shared';
import {
  isApprovalGoneError,
  openClawOperatorScopes,
  parseExecApprovalRequest,
  decisionForOptionIndex,
  decisionForRespondValue,
  execApprovalAllows,
  type OpenClawApprovalPrompt,
  type ExecApprovalDecision,
} from '@agentdeck/shared';
import {
  parsePluginApprovalRequest,
  parsePluginApprovalRemoved,
  pluginDecisionForOptionIndex,
  pluginDecisionForRespondValue,
  pluginApprovalAllows,
  type OpenClawPluginApprovalPrompt,
  type PluginApprovalDecision,
} from '@agentdeck/shared';
import { OPENCLAW_CAPABILITIES, OPENCLAW_GATEWAY_PORT } from '../types.js';
import { SURFACE_SERVER_VERSION } from '../surface-protocol.js';
import { fetchModelCatalog, getDefaultModelName, invalidateModelCache } from '../model-catalog.js';
import { catalogFromModelsList, catalogRetryDelayMs, type ResolvedModelCatalog } from '../openclaw-model-catalog.js';
import type { GatewayDoctorVerdict } from '../gateway-probe.js';
import { getApme } from '../apme/index.js';
import { ApmeCollector } from '../apme/collector.js';
import {
  openclawChatEventToSpans,
  openclawChatErrorLabel,
  openclawChatErrorDetail,
  openclawChatSendToSpan,
  openclawIdleGapTaskBoundary,
  openclawSessionToolToSpans,
  openclawSessionMessageToSpans,
  OPENCLAW_IDLE_GAP_MS,
  type OpenClawChatEventInput,
} from '../apme/adapters/openclaw-hook.js';
import type { SessionToolPayload, SessionMessagePayload } from '@agentdeck/shared';

function extractGatewayTokenFromJson(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;

  const readPath = (root: unknown, path: string[]): string | null => {
    let current: unknown = root;
    for (const [index, key] of path.entries()) {
      if (!current || typeof current !== 'object' || Array.isArray(current)) return null;
      const next = (current as Record<string, unknown>)[key];
      if (next == null) return null;
      if (index === path.length - 1) {
        if (typeof next !== 'string') return null;
        const trimmed = next.trim();
        return trimmed || null;
      }
      current = next;
    }
    return null;
  };

  for (const path of [
    ['gateway', 'auth', 'token'],
    ['auth', 'token'],
    ['gateway', 'token'],
  ]) {
    const token = readPath(json, path);
    if (token) return token;
  }

  return null;
}

/**
 * Inbound message envelopes — responses to our requests, or server-initiated events.
 * Frame definitions live in `@agentdeck/shared/gateway-protocol.ts` (single source
 * of truth for Swift / Kotlin / TypeScript).
 */
type GatewayMessage = GatewayResponseFrame | GatewayEventFrame;

/**
 * An RPC rejection that still carries the Gateway's own error frame.
 *
 * The Gateway classifies its approval failures by a structured `code` plus a
 * `details.reason`, and keeps the message text only as a legacy channel for
 * older gateways. Rejecting with `new Error(message)` threw the durable half
 * away, so every caller was left matching sentences.
 */
function gatewayRpcError(error: { code?: string; message?: string; details?: unknown }): Error {
  const err = new Error(error.message || 'RPC error') as Error & {
    gatewayCode?: string; details?: unknown;
  };
  if (typeof error.code === 'string') err.gatewayCode = error.code;
  if (error.details !== undefined) err.details = error.details;
  return err;
}

/**
 * The rows of an `exec.approval.list` answer, or null when the payload cannot
 * be read as one.
 *
 * Null is not an empty list — "I could not read the answer" must never close a
 * prompt. The boxed `{ approvals: [...] }` shape is accepted because the Swift
 * adapter already reads it, and one daemon deciding an approval is gone while
 * the other cannot even parse the reply is the drift this reader removes.
 */
type ApprovalListRow = Record<string, unknown> & { id?: unknown; createdAtMs?: number };

function approvalListRows(payload: unknown): ApprovalListRow[] | null {
  if (Array.isArray(payload)) return payload as ApprovalListRow[];
  if (payload && typeof payload === 'object') {
    const boxed = (payload as { approvals?: unknown }).approvals;
    if (Array.isArray(boxed)) return boxed as ApprovalListRow[];
  }
  return null;
}

/**
 * OpenClaw adapter — connects to OpenClaw Gateway via WebSocket.
 *
 * Protocol: Custom framing (req/res/event), Ed25519 device auth handshake,
 * v3 protocol. Unlike ClaudeCodeAdapter (PTY-based), this adapter:
 * - Connects to an already-running Gateway process
 * - Authenticates via Ed25519 device signature (~/.openclaw/identity/)
 * - Uses req/res framing over WebSocket for all commands
 * - Has no terminal (PTY), mode switching, or diff review
 * - Handles select_option/navigate_option/send_prompt directly via RPC
 */
export interface OpenClawAdapterOptions {
  gatewayUrl?: string;
  /** Set false to disable automatic reconnect (daemon manages lifecycle externally) */
  autoReconnect?: boolean;
}

export class OpenClawAdapter extends EventEmitter implements AgentAdapter {
  readonly capabilities: AgentCapabilities = OPENCLAW_CAPABILITIES;

  private gatewayUrl: string;
  private ws: WebSocket | null = null;
  private httpServer: Server;
  private reqId = 0;
  private pendingRpc = new Map<string, {
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
    method: string;
  }>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private catalogRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private catalogAttempt = 0;
  /** Bumped on every connect and disconnect: a fetch that started under an
   *  older generation belongs to a link that is gone and must not emit. */
  private catalogGeneration = 0;
  /** Methods the Gateway advertised in hello-ok (`features.methods`), when it did. */
  private gatewayMethods: Set<string> | null = null;
  private projectName: string | null = null;
  private alive = false;
  private shutdownRequested = false;
  private externalHttpServer = false;
  private diagHandler: ((tail?: number) => unknown) | null = null;
  private rawDataCallback: ((data: string) => void) | null = null;
  private autoReconnect: boolean;

  // Session tracking. `currentSessionKey` is the ACTIVITY key — whichever
  // session spoke last, which may be a cron tick, a heartbeat or an eval run.
  // `steeringSessionKey` is where the user's actions go (prompt, stop,
  // settings); only a conversation-shaped key takes it over
  // (`shared/src/openclaw-session-key.ts`).
  private currentSessionKey: string | null = null;
  private steeringSessionKey: string | null = null;

  get deckConversationKey(): string | null { return this.steeringSessionKey; }
  /** The Gateway WebSocket URL this adapter dials (Control UI links derive from it). */
  get endpoint(): string { return this.gatewayUrl; }
  /** `hello-ok.snapshot.sessionDefaults.mainSessionKey` of this connection —
   *  the deck's target when a paged `sessions.list` shows no conversation. */
  private gatewayMainSessionKey: string | null = null;
  private currentRunId: string | null = null;
  /** The approval the Gateway is currently blocked on, normalized for display
   *  AND for answering — the options carry their own decision so an index press
   *  is never re-derived at the answer site. `null` ⇒ nothing to approve. */
  private pendingApproval: OpenClawApprovalPrompt | null = null;
  private execInstance = randomUUID();
  private pluginInstance = randomUUID();
  private readonly resolving = new Set<string>();

  getApprovalInstance(): string | undefined {
    const active = this.activePendingApproval();
    if (active) return active.kind === 'exec' ? this.execInstance : this.pluginInstance;
  }

  submitApproval(instance: string, question: string, index: number): 'expired' | 'submitted' | 'rejected' {
    const active = this.activePendingApproval();
    if (!active || this.getApprovalInstance() !== instance || this.resolving.has(instance)) return 'expired';
    if (active.kind === 'plugin') {
      if (question !== '[Plugin] ' + active.prompt.question) return 'expired';
      const choice = pluginDecisionForOptionIndex(active.prompt, index);
      if (!choice) return 'rejected';
      this.resolvePluginApproval(active.prompt, choice);
    } else {
      if (question !== active.prompt.question) return 'expired';
      const choice = decisionForOptionIndex(active.prompt, index);
      if (!choice) return 'rejected';
      this.resolveApproval(active.prompt, choice);
    }
    return 'submitted';
  }
  /** Fires at `expiresAtMs`. The Gateway drops an expired approval without
   *  emitting `exec.approval.resolved`, so without this the deck would keep
   *  offering buttons that resolve to "unknown or expired approval id". */
  private approvalExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Polls `exec.approval.list` while a prompt is up. The expiry timer above
   *  reads the RECORD's clock (30 min by default), but the run that asked for
   *  the approval dies on its own, much shorter, schedule — measured 2026-09-09
   *  at 15m 9s — and the Gateway drops the record then with no event at all. So
   *  the only honest close is to ask what is still pending. */
  private approvalReconcileTimer: ReturnType<typeof setInterval> | null = null;
  /** The plugin approval (`plugin.approval.*`) the Gateway is blocked on, when
   *  there is one — the parallel surface to `pendingApproval` above for a
   *  request that is not a shell command (issue #309). Its own slot rather
   *  than a shared one: an exec approval and a plugin approval can be pending
   *  at the same time (different callers, different queues on the Gateway
   *  side), and collapsing them into one variable would let a plugin approval
   *  silently clobber — or be clobbered by — an unrelated exec one. Only ONE
   *  is ever the deck's ACTIVE prompt at a time (`activePendingApproval`
   *  picks the older of the two by `requestedAtMs`); the other stays queued in
   *  its own slot, with its own expiry/reconcile timers still running, and
   *  surfaces automatically once the shown one clears. */
  private pendingPluginApproval: OpenClawPluginApprovalPrompt | null = null;
  private pluginApprovalExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  private pluginApprovalReconcileTimer: ReturnType<typeof setInterval> | null = null;

  // Chat tracking for timeline events
  private readonly personalActivity = new Set<symbol>();
  private readonly liveActivity = new GatewayLiveActivity();
  private readonly liveSubscriptions = new Set<string>();
  private liveTimelineEvent = false;
  private chatStarted = false;
  private chatStartTime = 0;
  private chatToolCount = 0;
  private chatToolNames: string[] = [];
  private lastPrompt: string | null = null;
  private accumulatedResponse = '';
  private topicExtracted = false;
  private chatIsAutomated = false;

  // Device identity (loaded once on start)
  private deviceIdentity: DeviceIdentity | null = null;
  private deviceAuthToken: DeviceAuthToken | null = null;
  private sharedGatewayToken: string | null = null;
  private disableDeviceAuthForNextConnect = false;

  // APME bridge — set by `setApmeSession`. OpenClaw has no hook layer; the
  // Gateway WS stream is the only event source. Without this APME wiring,
  // OpenClaw sessions land in the runs table but fall through to a single
  // `session_end` task boundary per session, collapsing all conversations
  // into one "task" and defeating per-task evaluation.
  private apmeSessionId: string | null = null;
  private apmeTraceId = randomUUID();
  private apmeCwdHint: string | undefined;
  /** Opens (or returns) the APME run for one Gateway session key. Supplied by
   *  the daemon, which owns the collector. */
  private apmeRunFor: ((sessionKey: string) => string | null) | null = null;
  /** Opens (or returns) the CONNECTION-scoped fallback run — the one a frame
   *  carrying no session key lands in. Supplied by the daemon alongside the
   *  session id, which is minted eagerly (so `hasDirectApmeIngestion` still
   *  answers at connect time) while the row itself is created on first use. */
  private apmeFallbackRunFor: (() => string | null) | null = null;
  /** Whether `apmeSessionId`'s run row actually exists yet. */
  private apmeFallbackRunOpened = false;
  /** Per-Gateway-session-key APME state.
   *
   *  **Why this is keyed by session key and not by connection.** One Gateway
   *  connection sees every session the agent has: the chat the user is looking
   *  at (`agent:main:main`), each cron job (`agent:main:cron:<id>`), and one
   *  fresh key per model-eval run (`agent:main:eval-…__r2` — a suite opens six
   *  in three hours). A run scoped to the connection therefore interleaves all
   *  of them into one trajectory under one `model_id`, and the idle-gap
   *  boundary is computed across traffic from conversations that have nothing
   *  to do with each other. Turn ordering, per-task cost and every judge
   *  verdict derived from them describe a conversation that never happened.
   *
   *  Each entry owns its own idle-gap timer for the same reason: a cron
   *  heartbeat firing every few minutes would otherwise keep resetting the
   *  timer for a user chat that ended half an hour ago, and that task would
   *  never close — a task that never closes is never evaluated. */
  private apmeBySessionKey = new Map<string, {
    /** null until this key's first ingestable span opens its run. */
    sessionId: string | null;
    traceId: string;
    idleTimer: ReturnType<typeof setTimeout> | null;
  }>();
  /** Idle-gap timer for frames that arrive without a session key (the
   *  connection-scoped fallback run). */
  private apmeFallbackIdleTimer: ReturnType<typeof setTimeout> | null = null;

  /** Reconnect delay (doubles on each failure, max 30s) */
  private reconnectDelay = 1000;
  private static readonly MAX_RECONNECT_DELAY = 30_000;
  private static readonly RPC_TIMEOUT = 10_000;
  /** How often to ask the Gateway whether a displayed approval still exists.
   *  Bounded by how long a ghost prompt may sit on a deck, not by cost: the
   *  poll runs only while one is up, and it is one RPC. */
  private static readonly APPROVAL_RECONCILE_MS = 30_000;

  constructor(options?: string | OpenClawAdapterOptions) {
    super();
    if (typeof options === 'string') {
      // Legacy: constructor(gatewayUrl?: string)
      this.gatewayUrl = options || `ws://127.0.0.1:${OPENCLAW_GATEWAY_PORT}`;
      this.autoReconnect = true;
    } else {
      this.gatewayUrl = options?.gatewayUrl || `ws://127.0.0.1:${OPENCLAW_GATEWAY_PORT}`;
      this.autoReconnect = options?.autoReconnect ?? true;
    }

    // Create bare HTTP server for WsServer (plugin) attachment.
    this.httpServer = createServer((req, res) => {
      // Loopback-bound and read-only, but a page whose host name re-resolves
      // to 127.0.0.1 reads it same-origin; /diag is the session's history.
      const verdict = localTrustOf(req);
      if (verdict !== 'trusted') {
        logLocalTrustRefusal('OpenClaw bridge', verdict, req);
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'ok',
          agent: 'openclaw',
          gateway: this.alive ? 'connected' : 'disconnected',
          session: this.currentSessionKey ?? undefined,
          uptime: process.uptime(),
        }));
        return;
      }

      if (req.method === 'GET' && req.url?.startsWith('/diag')) {
        if (!this.diagHandler) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Diagnostic system not initialized' }));
          return;
        }
        const urlObj = new URL(req.url, `http://localhost`);
        const tail = urlObj.searchParams.get('tail');
        try {
          const dump = this.diagHandler(tail ? parseInt(tail, 10) : undefined);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(dump));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          debug('OpenClaw', `Diagnostic request failed: ${String(err)}`);
          res.end(JSON.stringify({ error: 'Diagnostic request failed' }));
        }
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  }

  /** Bind the adapter to an APME session id so Gateway events can be
   *  ingested as TelemetrySpans. No-op when APME isn't initialized. */
  setApmeSession(sessionId: string, cwd?: string, openRun?: () => string | null): void {
    this.apmeSessionId = sessionId;
    this.apmeCwdHint = cwd;
    this.apmeFallbackRunFor = openRun ?? null;
    this.apmeFallbackRunOpened = false;
  }

  /** Install the per-session-key run opener. The daemon owns the collector, so
   *  the adapter asks it for the APME session id belonging to a Gateway
   *  session key and caches the answer. Returning `null` (APME disabled, or
   *  `openRun` threw) makes that key fall back to the connection-scoped id,
   *  which is the pre-split behaviour rather than silence. */
  setApmeRunResolver(resolve: (sessionKey: string) => string | null): void {
    this.apmeRunFor = resolve;
  }

  /** APME session ids this adapter has opened, so the daemon can close them
   *  all when the Gateway link drops. */
  apmeSessionIds(): string[] {
    return [...this.apmeBySessionKey.values()]
      .map((e) => e.sessionId)
      .filter((id): id is string => id !== null);
  }

  /** True when this adapter pipes Gateway events into the APME collector
   *  itself — the bridge must then NOT also convert its timeline entries to
   *  spans, or every turn and tool would be counted twice. */
  hasDirectApmeIngestion(): boolean {
    return this.apmeSessionId != null && getApme() != null;
  }

  /** Resolve the APME context for a Gateway session key.
   *
   *  A frame with no session key falls back to the connection-scoped id — that
   *  is what the adapter had before the split, and dropping such a frame would
   *  trade a mis-scoped record for no record at all. */
  private buildApmeCtx(sessionKey?: string | null): AdapterContext | null {
    if (!getApme()) return null;
    const entry = sessionKey ? this.apmeEntryFor(sessionKey) : null;
    // `sessionId` here is provisional: for a keyed context the run may not be
    // open yet (see `apmeEntryFor`), and `ingestApmeSpans` re-resolves it
    // against `sessionKey` before writing anything. It is never read into a
    // span attribute — only used to route the ingest.
    const sessionId = entry?.sessionId ?? this.apmeSessionId;
    if (!sessionId && !entry) return null;
    return {
      sessionId: sessionId ?? '',
      agentType: 'openclaw',
      cwd: this.apmeCwdHint,
      traceId: entry?.traceId ?? this.apmeTraceId,
      activeTurnId: undefined,
    };
  }

  /** Get-or-create the per-session-key entry — WITHOUT opening its APME run.
   *
   *  Opening the run here is what a first version did, and it manufactured
   *  exactly the noise this whole split exists to remove: a context is built
   *  for every frame, including ones that parse to zero spans, so a real
   *  `agent:main:main:heartbeat` key opened a run holding 0 turns, 0 steps and
   *  0 events (measured on live traffic 2026-08-23). The Gateway filters
   *  heartbeat message pairs out of `session.message`, so such a key can emit
   *  frames that carry nothing to record. A run is opened on the first span
   *  that is actually ingested. */
  private apmeEntryFor(sessionKey: string): {
    sessionId: string | null; traceId: string; idleTimer: ReturnType<typeof setTimeout> | null;
  } | null {
    const existing = this.apmeBySessionKey.get(sessionKey);
    if (existing) return existing;
    if (!this.apmeRunFor) return null;
    const entry = { sessionId: null as string | null, traceId: randomUUID(), idleTimer: null };
    this.apmeBySessionKey.set(sessionKey, entry);
    return entry;
  }

  /** The APME session id for a key, opening its run on first use. */
  private apmeSessionIdFor(sessionKey: string): string | null {
    const entry = this.apmeEntryFor(sessionKey);
    if (!entry) return null;
    if (entry.sessionId) return entry.sessionId;
    const sessionId = this.apmeRunFor?.(sessionKey) ?? null;
    if (!sessionId) return null;
    entry.sessionId = sessionId;
    debug('adapter:openclaw', `APME run opened for ${sessionKey} → ${sessionId.slice(0, 16)}`);
    return sessionId;
  }

  /** Ingest spans against the run belonging to `sessionKey`.
   *
   *  The target must be re-resolved from the key, never read off
   *  `this.apmeSessionId` — reading that field here is what would silently
   *  re-collapse every per-key run back into one.
   *
   *  A run is opened only for a span that can actually record something in an
   *  empty run (`ApmeCollector.spanCanOpenRun`). A non-empty span LIST is not
   *  that question: an assistant `session.message` always builds a
   *  `session_meta`, and one carrying text also builds a `turn_response`, so
   *  the array is never empty — but with no turn open the collector discards
   *  both, leaving a run with nothing in it until the 30-minute orphan reaper.
   *  Measured over the week to 2026-09-09: 25 per-key and 57 connection-scoped
   *  OpenClaw runs held zero turns, zero steps and zero events. Spans that
   *  cannot open a run are still ingested once one is open — they are dropped
   *  here only while there is nothing to drop them into, which is what the
   *  collector was doing to them anyway. */
  private ingestApmeSpans(
    sessionKey: string | null | undefined,
    spans: ReadonlyArray<ReturnType<typeof openclawChatSendToSpan>>,
  ): void {
    const apme = getApme();
    if (!apme || spans.length === 0) return;
    // A key can only get its OWN run when a resolver is installed; without one
    // it falls back to the connection-scoped run, which is the pre-split
    // behaviour. Reading the fallback for a key that COULD have its own run is
    // what would silently re-collapse every per-key run back into one.
    const keyedOwnRun = sessionKey != null && sessionKey !== '' && this.apmeRunFor != null;
    // Already-open runs only: no branch may OPEN one before a span has earned it.
    let target = keyedOwnRun
      ? this.apmeBySessionKey.get(sessionKey as string)?.sessionId ?? null
      : this.apmeFallbackSessionIdIfOpen();
    for (const span of spans) {
      if (!target) {
        if (!ApmeCollector.spanCanOpenRun(span.kind)) continue;
        target = keyedOwnRun
          ? this.apmeSessionIdFor(sessionKey as string) ?? this.openApmeFallbackRun()
          : this.openApmeFallbackRun();
        if (!target) return;
      }
      try { apme.collector.ingestSpan(target, span); }
      catch (err) { debug('apme:openclaw', `ingestSpan failed: ${String(err)}`); }
    }
  }

  /** The connection-scoped fallback run's id, but only once its row exists.
   *
   *  With no opener supplied the caller is pre-lazy wiring that opened the run
   *  eagerly at connect, so the id names a run that already exists. Reading
   *  `this.apmeSessionId` unconditionally instead would name one that may never
   *  have been opened at all. */
  private apmeFallbackSessionIdIfOpen(): string | null {
    if (!this.apmeFallbackRunFor) return this.apmeSessionId;
    return this.apmeFallbackRunOpened ? this.apmeSessionId : null;
  }

  /** Open the connection-scoped fallback run on first use. */
  private openApmeFallbackRun(): string | null {
    if (!this.apmeSessionId) return null;
    if (!this.apmeFallbackRunFor || this.apmeFallbackRunOpened) return this.apmeSessionId;
    if (!this.apmeFallbackRunFor()) return null;
    this.apmeFallbackRunOpened = true;
    debug('adapter:openclaw', `APME fallback run opened → ${this.apmeSessionId.slice(0, 16)}`);
    return this.apmeSessionId;
  }

  /** Reset (or start) the idle-gap timer. Fires
   *  `openclawIdleGapTaskBoundary` after OPENCLAW_IDLE_GAP_MS of silence
   *  (no new `chat.send`) following the last `chat.final`. */
  private armIdleGapTimer(sessionKey?: string | null): void {
    this.clearIdleGapTimer(sessionKey);
    const ctx = this.buildApmeCtx(sessionKey);
    if (!ctx) return;
    const holder = sessionKey ? this.apmeBySessionKey.get(sessionKey) : null;
    const timer = setTimeout(() => {
      if (holder) holder.idleTimer = null;
      else this.apmeFallbackIdleTimer = null;
      const apme = getApme();
      if (!apme) return;
      // Resolve at FIRE time, and never open a run here: a boundary closing a
      // task that was never opened would mint an empty run at the exact moment
      // the conversation went quiet.
      const target = holder?.sessionId ?? (sessionKey ? null : this.apmeSessionId);
      if (!target) return;
      const span = openclawIdleGapTaskBoundary(ctx);
      try { apme.collector.ingestSpan(target, span); }
      catch (err) { debug('apme:openclaw', `idle_gap ingestSpan failed: ${String(err)}`); }
    }, OPENCLAW_IDLE_GAP_MS);
    // Don't keep the event loop alive just for this timer; the adapter is
    // already pinning the loop via WebSocket.
    timer.unref?.();
    if (holder) holder.idleTimer = timer;
    else this.apmeFallbackIdleTimer = timer;
  }

  private clearIdleGapTimer(sessionKey?: string | null): void {
    const holder = sessionKey ? this.apmeBySessionKey.get(sessionKey) : null;
    if (holder) {
      if (holder.idleTimer) clearTimeout(holder.idleTimer);
      holder.idleTimer = null;
      return;
    }
    if (this.apmeFallbackIdleTimer) {
      clearTimeout(this.apmeFallbackIdleTimer);
      this.apmeFallbackIdleTimer = null;
    }
  }

  /** Clear every per-key timer (shutdown). */
  private clearAllIdleGapTimers(): void {
    for (const entry of this.apmeBySessionKey.values()) {
      if (entry.idleTimer) clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    // ...and the keyless fallback timer.
    this.clearIdleGapTimer();
  }

  async start(options: AdapterStartOptions & { externalServer?: Server }): Promise<void> {
    if (options.gatewayUrl) {
      this.gatewayUrl = options.gatewayUrl;
    }

    // Load device identity for Ed25519 auth (non-fatal if missing)
    this.loadDeviceIdentity();

    if (options.externalServer) {
      // Use externally provided HTTP server (daemon mode)
      this.httpServer = options.externalServer;
      this.externalHttpServer = true;
      debug('adapter:openclaw', 'Using external HTTP server');
    } else {
      // Start own HTTP server for plugin WebSocket attachment
      await new Promise<void>((resolve, reject) => {
        this.httpServer.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') {
            reject(new Error(`Port ${options.port} is already in use.`));
          } else {
            reject(err);
          }
        });
        this.httpServer.listen(options.port, '127.0.0.1', () => {
          debug('adapter:openclaw', `HTTP server listening on 127.0.0.1:${options.port}`);
          resolve();
        });
      });
    }

    // Connect to OpenClaw Gateway
    this.connectGateway();
  }

  // ===== Pending exec approval =====

  /**
   * The prompt currently shown on every deck surface, whichever kind it is —
   * an exec approval and a plugin approval can both be pending at once (the
   * Gateway queues each kind separately), and the deck renders one question
   * at a time. Presented is the OLDER of the two by `requestedAtMs`, mirroring
   * `adoptPendingApprovals`' own "oldest wins" rule for approvals of the same
   * kind: the older one has been blocking work longer. The other is never
   * dropped — it stays in its own state slot with its own expiry/reconcile
   * timers still running, and this getter (read fresh on every `sessions_list`
   * build) surfaces it automatically the moment the shown one resolves,
   * expires, or is abandoned.
   */
  private activePendingApproval():
    | { kind: 'exec'; prompt: OpenClawApprovalPrompt }
    | { kind: 'plugin'; prompt: OpenClawPluginApprovalPrompt }
    | null {
    if (this.pendingApproval && this.pendingPluginApproval) {
      return this.pendingApproval.requestedAtMs <= this.pendingPluginApproval.requestedAtMs
        ? { kind: 'exec', prompt: this.pendingApproval }
        : { kind: 'plugin', prompt: this.pendingPluginApproval };
    }
    if (this.pendingApproval) return { kind: 'exec', prompt: this.pendingApproval };
    if (this.pendingPluginApproval) return { kind: 'plugin', prompt: this.pendingPluginApproval };
    return null;
  }

  /**
   * The approval the Gateway is blocked on, or `null`. Read by the daemon so
   * the virtual `openclaw-gateway` session row can carry the real question and
   * option list — without it every deck falls back to "PERMIT? / answer in
   * terminal", which is not answerable anywhere.
   */
  getPendingApproval(): OpenClawApprovalPrompt | OpenClawPluginApprovalPrompt | null {
    return this.activePendingApproval()?.prompt ?? null;
  }

  /**
   * Read the approvals the Gateway is already blocked on (both kinds) and
   * surface the oldest of each. Called once per handshake.
   *
   * Only one of each kind is adopted: the Gateway blocks the agent (or the
   * plugin caller) on each in turn, so the oldest is the one actually holding
   * work up. The rest arrive as `requested` events (or on the next catch-up)
   * once the held one is answered.
   */
  private async adoptPendingApprovals(): Promise<void> {
    // Two INDEPENDENT catch-ups. They used to share one `await` chain, so an
    // `exec.approval.list` rejection — an RPC timeout, an error frame, an older
    // Gateway without the method — skipped the plugin half entirely and left
    // the adapter blocked on an approval that exists on exactly one side: the
    // precise failure this function was written to prevent. The caller's single
    // `.catch()` only debug-logs, so it was invisible with debug off.
    await this.adoptPendingExecApproval()
      .catch((e) => debug('adapter:openclaw', `exec approval catch-up failed: ${String(e)}`));
    await this.adoptPendingPluginApprovalOnConnect()
      .catch((e) => debug('adapter:openclaw', `plugin approval catch-up failed: ${String(e)}`));
  }

  private async adoptPendingExecApproval(): Promise<void> {
    const pending = approvalListRows(await this.rpcCall('exec.approval.list', {}));
    if (pending && pending.length > 0) {
      const now = Date.now();
      const prompt = [...pending].sort(
        (a, b) => (a?.createdAtMs ?? 0) - (b?.createdAtMs ?? 0),
      ).map((row) => parseExecApprovalRequest(row, now)).find((row) => row !== null);
      // Already tracking it (a reconnect that raced the event) — don't re-emit.
      if (prompt && this.pendingApproval?.id !== prompt.id) {
        debug('adapter:openclaw', `adopted pending approval ${prompt.id} on connect`);
        this.setPendingApproval(prompt);
        this.emitTimelineEntry({
          ts: Date.now(), type: 'tool_request',
          raw: prompt.question.length > 500 ? prompt.question.slice(0, 497) + '...' : prompt.question,
          ...(prompt.detail ? { detail: prompt.detail } : {}),
          approvalId: prompt.id, status: 'pending',
        });
        this.rebroadcastActivePrompt();
      }
    }
  }

  private async adoptPendingPluginApprovalOnConnect(): Promise<void> {
    const pendingPlugin = approvalListRows(await this.rpcCall('plugin.approval.list', {}));
    if (pendingPlugin && pendingPlugin.length > 0) {
      const now = Date.now();
      const prompt = [...pendingPlugin].sort(
        (a, b) => (a?.createdAtMs ?? 0) - (b?.createdAtMs ?? 0),
      ).map((row) => parsePluginApprovalRequest(row, now)).find((row) => row !== null);
      if (prompt && this.pendingPluginApproval?.id !== prompt.id) {
        debug('adapter:openclaw', `adopted pending plugin approval ${prompt.id} on connect`);
        this.setPendingPluginApproval(prompt);
        this.emitTimelineEntry({
          ts: Date.now(), type: 'tool_request',
          raw: `[Plugin] ${prompt.question.length > 490 ? prompt.question.slice(0, 487) + '...' : prompt.question}`,
          ...(prompt.detail ? { detail: prompt.detail } : {}),
          approvalId: prompt.id, status: 'pending',
        });
        this.rebroadcastActivePrompt();
      }
    }
  }

  private setPendingApproval(prompt: OpenClawApprovalPrompt): void {
    if (this.pendingApproval?.id !== prompt.id) this.execInstance = randomUUID();
    this.clearPendingApproval();
    // Which OpenClaw session asked is the single most orienting fact about an
    // approval — `agent:main:main` (the chat the user is looking at) vs
    // `agent:main:cron:<id>` vs `agent:main:eval-…__r2` are wildly different
    // things to approve, and the deck row is pinned to the literal "OpenClaw"
    // for all of them. The Gateway does not always put `sessionKey` on the
    // approval body, but the adapter has been tracking it off the chat stream
    // all along, so fall back to that rather than surfacing nothing.
    this.pendingApproval = prompt.sessionKey || !this.currentSessionKey
      ? prompt
      : { ...prompt, sessionKey: this.currentSessionKey };
    if (typeof prompt.expiresAtMs === 'number') {
      const delay = prompt.expiresAtMs - Date.now();
      // An already-expired stamp still needs the sweep to run (on the next
      // tick, not inline) so the row and the state settle the same way.
      this.approvalExpiryTimer = setTimeout(
        () => this.abandonPendingApproval(prompt.id, 'Expired'),
        Math.max(0, delay),
      );
      this.approvalExpiryTimer.unref?.();
    }
    this.startApprovalReconcile();
  }

  private clearPendingApproval(): void {
    if (this.approvalExpiryTimer) {
      clearTimeout(this.approvalExpiryTimer);
      this.approvalExpiryTimer = null;
    }
    if (this.approvalReconcileTimer) {
      clearInterval(this.approvalReconcileTimer);
      this.approvalReconcileTimer = null;
    }
    this.pendingApproval = null;
  }

  /**
   * Ask the Gateway what is still pending while a prompt is on screen.
   *
   * The expiry timer alone is structurally late. An approval carries TWO
   * lifetimes and AgentDeck only ever saw the longer one: the record's
   * `expiresAtMs` is `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS` (30 min in
   * openclaw 2026.9.3), while the agent run waiting on it gives up far sooner —
   * measured 2026-09-09 as a 908,788 ms `exec.approval.waitDecision`, after
   * which the Gateway refused the follow-up with `agent runtime authority is no
   * longer active` and dropped the record. No `exec.approval.resolved` is
   * emitted on that path, so the deck offered an unanswerable prompt for the
   * remaining 15 minutes and the user's press failed with `unknown or expired
   * approval id`.
   *
   * Only a READABLE answer that does not contain our id closes the prompt. A
   * transport failure, an RPC timeout, or a payload this cannot parse are all
   * "no information" and leave it exactly where it is — the same polarity as
   * every other probe here, and the one that cannot discard a live approval the
   * agent is still blocked on.
   */
  private startApprovalReconcile(): void {
    if (this.approvalReconcileTimer) return;
    this.approvalReconcileTimer = setInterval(() => {
      void this.reconcilePendingApproval();
    }, OpenClawAdapter.APPROVAL_RECONCILE_MS);
    this.approvalReconcileTimer.unref?.();
  }

  private async reconcilePendingApproval(): Promise<void> {
    const prompt = this.pendingApproval;
    if (!prompt) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    let rows: ApprovalListRow[] | null;
    try {
      rows = approvalListRows(await this.rpcCall('exec.approval.list', {}));
    } catch {
      return; // silence is not an answer
    }
    if (!rows) return; // an unreadable answer is not "gone" either
    if (rows.some((row) => row?.id === prompt.id)) return;
    // It may have been answered or replaced while we were asking.
    if (this.pendingApproval?.id !== prompt.id) return;
    this.abandonPendingApproval(prompt.id, 'No longer pending');
  }

  /**
   * The approval went away without a decision — it expired, its run was
   * cancelled, or the Gateway link dropped. The Gateway emits no
   * `exec.approval.resolved` for any of those, so nothing else would ever close
   * the `tool_request` row or move the session off `awaiting_permission`: the
   * deck kept showing PERMIT? for a request that no longer existed.
   */
  private abandonPendingApproval(approvalId: string, reason: string): void {
    if (!this.pendingApproval || this.pendingApproval.id !== approvalId) return;
    this.clearPendingApproval();
    this.emitTimelineEntry({
      ts: Date.now(), type: 'tool_resolved', raw: `Not approved · ${reason}`,
      // NOT `denied` — nobody refused this. It expired, its run was cancelled,
      // its turn ended, or the link dropped. Writing `denied` here made a user's
      // deliberate refusal byte-identical to an approval that was never
      // answered, which is the commoner case by far and the one that means the
      // prompt failed to reach a human in time. `raw` names which of the four.
      approvalId, status: 'abandoned',
    });
    this.settleApprovalActivity(false);
  }

  /**
   * A chat turn ended. That does NOT end the approval: one Gateway multiplexes
   * many sessions and runs, and a run that yields (or a cron tick, or a voice
   * turn) ends while another is still blocked. Measured 2026-12-12: a prompt
   * taken down as `turn ended` stayed pending in the Gateway for another 28
   * minutes, until its own timeout denied it. So ask the Gateway instead; only
   * a readable list without our id takes the prompt down.
   */
  private reconcileApprovalAfterTurn(): void {
    void this.reconcilePendingApproval();
  }

  /**
   * Send the decision the Gateway actually accepts. The pending pointer is held
   * until the RPC succeeds: clearing it optimistically (as this used to) meant a
   * rejected call left the user with no prompt on screen AND an approval still
   * blocking the agent, with the failure swallowed into a debug line that is off
   * by default.
   */
  private resolveApproval(prompt: OpenClawApprovalPrompt, decision: ExecApprovalDecision): void {
    const instance = this.execInstance;
    if (this.resolving.has(instance)) return;
    this.resolving.add(instance);
    debug('adapter:openclaw', `exec.approval.resolve ${prompt.id} → ${decision}`);
    this.rpcCall('exec.approval.resolve', { id: prompt.id, decision })
      .then(() => {
        // The `exec.approval.resolved` event is the authoritative close (it also
        // arrives when another operator answers). Clear here too so a dropped
        // event cannot strand the prompt.
        if (this.pendingApproval?.id === prompt.id) {
          this.handleGatewayEvent('exec.approval.resolved', { id: prompt.id, decision });
        }
      })
      .catch((err) => {
        logError(`[adapter:openclaw] exec.approval.resolve failed (${decision}): ${String(err)}`);
        this.emitTimelineEntry({
          ts: Date.now(), type: 'error',
          raw: `Approval failed: ${err instanceof Error ? err.message : String(err)}`,
        });
        // Two failures, two answers. The Gateway naming this approval as
        // unknown, expired or already resolved is not a retryable error — it is
        // the answer, and re-offering the prompt re-arms a button that can only
        // fail the same way. That is exactly what happened on 2026-09-09: the
        // press at 23:40:37 came back `unknown or expired approval id` and put
        // the dead prompt straight back on every surface. A transport failure
        // stays retryable, because there we know nothing.
        if (isApprovalGoneError(err)) {
          this.abandonPendingApproval(prompt.id, 'No longer pending');
          return;
        }
        // Put the prompt back on every surface so the user can retry rather
        // than staring at a deck that silently did nothing.
        this.rebroadcastPendingApproval();
      }).finally(() => this.resolving.delete(instance));
  }

  /** Re-emit the pending prompt so devices re-sync after a dropped press. */
  private rebroadcastPendingApproval(): void {
    const prompt = this.pendingApproval;
    if (!prompt) return;
    this.emitAdapterEvent({
      source: 'parser',
      event: 'permission_prompt',
      data: {
        question: prompt.question,
        options: prompt.options.map((o) => ({
          index: o.index, label: o.label, shortcut: o.shortcut,
        })),
        navigable: false,
        cursorIndex: 0,
      },
    });
  }

  /**
   * Truncation-tolerant echo check. Devices cap the question they display
   * (ESP32 buffers, 16-char key labels), so an exact compare would refuse every
   * legitimate press from a small surface. Compare on UTF-16 units to match the
   * TS producers; the Swift mirror compares `.utf16` for the same reason.
   */
  private approvalEchoMatches(prompt: OpenClawApprovalPrompt, echo: string): boolean {
    const a = prompt.question.trim();
    const b = echo.trim();
    if (!b) return true;
    return a.startsWith(b) || b.startsWith(a);
  }

  // ===== Pending plugin approval (plugin.approval.*, issue #309) =====
  //
  // Mirrors the exec block above field-for-field — same expiry/reconcile
  // shape, same "gone vs no information" resolve-failure split (reusing
  // `isApprovalGoneError`, which classifies the Gateway's OWN error codes and
  // is shared code on the Gateway side between `exec.approval.resolve` and
  // `plugin.approval.resolve`). Like an exec approval, a plugin approval is
  // not scoped to whichever turn happens to be ending elsewhere in this adapter
  // (a cron job's approval has no relationship to the user's chat finishing), so
  // neither kind is abandoned on turn-end, only on Gateway disconnect
  // (where every id becomes meaningless regardless of kind), its own record
  // expiry, a `plugin.approval.resolved`/`removed` event, or a reconcile miss.

  private setPendingPluginApproval(prompt: OpenClawPluginApprovalPrompt): void {
    if (this.pendingPluginApproval?.id !== prompt.id) this.pluginInstance = randomUUID();
    // Unlike exec approvals — serialized by the single chat turn that blocks on
    // them — plugin approvals come from independent plugins and cron jobs and
    // can genuinely overlap. `adoptPendingApprovals` only runs at handshake and
    // the reconcile timer follows the NEW id, so a silently dropped predecessor
    // stays pending on the Gateway, unanswerable from any surface, with its
    // `tool_request` row stuck at pending forever. Close its row the way every
    // other path does before taking the slot.
    const superseded = this.pendingPluginApproval;
    this.clearPendingPluginApproval();
    if (superseded && superseded.id !== prompt.id) {
      this.emitTimelineEntry({
        ts: Date.now(), type: 'tool_resolved',
        raw: 'Not approved (plugin) · Superseded by a newer plugin approval',
        approvalId: superseded.id, status: 'abandoned',
      });
    }
    this.pendingPluginApproval = prompt.sessionKey || !this.currentSessionKey
      ? prompt
      : { ...prompt, sessionKey: this.currentSessionKey };
    if (typeof prompt.expiresAtMs === 'number') {
      const delay = prompt.expiresAtMs - Date.now();
      this.pluginApprovalExpiryTimer = setTimeout(
        () => this.abandonPendingPluginApproval(prompt.id, 'Expired'),
        Math.max(0, delay),
      );
      this.pluginApprovalExpiryTimer.unref?.();
    }
    this.startPluginApprovalReconcile();
  }

  private clearPendingPluginApproval(): void {
    if (this.pluginApprovalExpiryTimer) {
      clearTimeout(this.pluginApprovalExpiryTimer);
      this.pluginApprovalExpiryTimer = null;
    }
    if (this.pluginApprovalReconcileTimer) {
      clearInterval(this.pluginApprovalReconcileTimer);
      this.pluginApprovalReconcileTimer = null;
    }
    this.pendingPluginApproval = null;
  }

  private startPluginApprovalReconcile(): void {
    if (this.pluginApprovalReconcileTimer) return;
    this.pluginApprovalReconcileTimer = setInterval(() => {
      void this.reconcilePendingPluginApproval();
    }, OpenClawAdapter.APPROVAL_RECONCILE_MS);
    this.pluginApprovalReconcileTimer.unref?.();
  }

  private async reconcilePendingPluginApproval(): Promise<void> {
    const prompt = this.pendingPluginApproval;
    if (!prompt) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    let rows: ApprovalListRow[] | null;
    try {
      rows = approvalListRows(await this.rpcCall('plugin.approval.list', {}));
    } catch {
      return; // silence is not an answer
    }
    if (!rows) return; // an unreadable answer is not "gone" either
    if (rows.some((row) => row?.id === prompt.id)) return;
    if (this.pendingPluginApproval?.id !== prompt.id) return;
    this.abandonPendingPluginApproval(prompt.id, 'No longer pending');
  }

  private abandonPendingPluginApproval(approvalId: string, reason: string): void {
    if (!this.pendingPluginApproval || this.pendingPluginApproval.id !== approvalId) return;
    this.clearPendingPluginApproval();
    this.emitTimelineEntry({
      ts: Date.now(), type: 'tool_resolved', raw: `Not approved (plugin) · ${reason}`,
      approvalId, status: 'abandoned',
    });
    this.settleApprovalActivity(false);
  }

  private resolvePluginApproval(
    prompt: OpenClawPluginApprovalPrompt,
    decision: PluginApprovalDecision,
  ): void {
    const instance = this.pluginInstance;
    if (this.resolving.has(instance)) return;
    this.resolving.add(instance);
    debug('adapter:openclaw', `plugin.approval.resolve ${prompt.id} → ${decision}`);
    this.rpcCall('plugin.approval.resolve', { id: prompt.id, decision })
      .then(() => {
        if (this.pendingPluginApproval?.id === prompt.id) {
          this.handleGatewayEvent('plugin.approval.resolved', { id: prompt.id, decision });
        }
      })
      .catch((err) => {
        logError(`[adapter:openclaw] plugin.approval.resolve failed (${decision}): ${String(err)}`);
        this.emitTimelineEntry({
          ts: Date.now(), type: 'error',
          raw: `Plugin approval failed: ${err instanceof Error ? err.message : String(err)}`,
        });
        if (isApprovalGoneError(err)) {
          this.abandonPendingPluginApproval(prompt.id, 'No longer pending');
          return;
        }
        this.rebroadcastPendingPluginApproval();
      }).finally(() => this.resolving.delete(instance));
  }

  /** Re-emit the pending plugin prompt so devices re-sync after a dropped press. */
  private rebroadcastPendingPluginApproval(): void {
    const prompt = this.pendingPluginApproval;
    if (!prompt) return;
    this.emitAdapterEvent({
      source: 'parser',
      event: 'permission_prompt',
      data: {
        question: `[Plugin] ${prompt.question}`,
        options: prompt.options.map((o) => ({
          index: o.index, label: o.label, shortcut: o.shortcut,
        })),
        navigable: false,
        cursorIndex: 0,
      },
    });
  }

  /** Re-emit whichever prompt is currently active (exec or plugin). Used after
   *  adopting a catch-up prompt on connect and after a dropped resolve. */
  /**
   * The activity state a CLOSING approval leaves behind.
   *
   * An approval closing does not mean the Gateway stopped waiting. The two
   * queues are independent — an exec approval and a plugin approval can be
   * pending at once — and the deck shows one question at a time, so closing
   * the shown one can leave a live, answerable prompt behind. Emitting
   * `spinner_start`/`idle` there flips the Gateway row out of
   * `awaiting_permission` (`daemon-server.ts` maps these straight onto
   * `gatewaySessionState`), so `sessionTier` stops returning `attention` and
   * no surface renders PERM — while `getPendingApproval()` keeps handing the
   * row a question and options nobody will show. The user sees an idle deck
   * and the agent stays blocked.
   *
   * Re-broadcasting the survivor is what `activePendingApproval`'s doc means
   * by "surfaces automatically": it restores the state AND swaps the rendered
   * question in one step.
   *
   * This also settles a resolution for an approval we do not track: our own
   * prompt is still pending, so it is re-shown rather than having its state
   * stolen by someone else's resolution.
   */
  private settleApprovalActivity(allowed: boolean): void {
    if (this.activePendingApproval()) {
      this.rebroadcastActivePrompt();
      return;
    }
    this.emitAdapterEvent({ source: 'parser', event: allowed ? 'spinner_start' : 'idle' });
  }

  private rebroadcastActivePrompt(): void {
    const active = this.activePendingApproval();
    if (!active) return;
    if (active.kind === 'exec') this.rebroadcastPendingApproval();
    else this.rebroadcastPendingPluginApproval();
  }

  private pluginApprovalEchoMatches(prompt: OpenClawPluginApprovalPrompt, echo: string): boolean {
    // Compare against what was actually DISPLAYED, not the raw title: every
    // broadcast prefixes `[Plugin] ` onto `prompt.question` so the user knows
    // which kind of approval they are answering, so a device that echoes back
    // what it rendered sends the prefixed form. Comparing against the
    // unprefixed title here would refuse every press from a surface that
    // actually renders the question.
    const a = `[Plugin] ${prompt.question}`.trim();
    const b = echo.trim();
    if (!b) return true;
    return a.startsWith(b) || b.startsWith(a);
  }

  handleCommand(cmd: PluginCommand): boolean {
    switch (cmd.type) {
      case 'respond': {
        debug('adapter:openclaw', `respond: "${cmd.value}"`);
        const active = this.activePendingApproval();
        if (active?.kind === 'plugin') {
          const prompt = active.prompt;
          const decision = pluginDecisionForRespondValue(prompt, cmd.value);
          if (!decision) {
            logError(
              `[adapter:openclaw] respond "${cmd.value}" does not name a decision this plugin approval allows` +
                ` (${prompt.options.map((o) => o.decision).join('/')}) — ignored`,
            );
            return true;
          }
          this.resolvePluginApproval(prompt, decision);
          return true;
        }
        const prompt = active?.kind === 'exec' ? active.prompt : null;
        if (prompt) {
          const decision = decisionForRespondValue(prompt, cmd.value);
          if (!decision) {
            logError(
              `[adapter:openclaw] respond "${cmd.value}" does not name a decision this approval allows` +
                ` (${prompt.options.map((o) => o.decision).join('/')}) — ignored`,
            );
            return true;
          }
          this.resolveApproval(prompt, decision);
        }
        return true;
      }

      case 'select_option': {
        debug('adapter:openclaw', `select_option: idx=${cmd.index}`);
        const active = this.activePendingApproval();
        if (active?.kind === 'plugin') {
          const prompt = active.prompt;
          if (cmd.question && !this.pluginApprovalEchoMatches(prompt, cmd.question)) {
            logError(
              '[adapter:openclaw] select_option dropped: question echo does not match the pending plugin approval',
            );
            this.rebroadcastPendingPluginApproval();
            return true;
          }
          const decision = pluginDecisionForOptionIndex(prompt, cmd.index);
          if (!decision) {
            logError(`[adapter:openclaw] select_option index ${cmd.index} out of range — ignored`);
            return true;
          }
          this.resolvePluginApproval(prompt, decision);
          return true;
        }
        const prompt = active?.kind === 'exec' ? active.prompt : null;
        if (prompt) {
          // The index names an option in the list the device was DISPLAYING.
          // `question` echoes that list's headline; a press aimed at an
          // approval the Gateway has already moved past must be dropped rather
          // than applied to the new one — approving the wrong command is the
          // single worst outcome this path can produce.
          if (cmd.question && !this.approvalEchoMatches(prompt, cmd.question)) {
            logError(
              '[adapter:openclaw] select_option dropped: question echo does not match the pending approval',
            );
            this.rebroadcastPendingApproval();
            return true;
          }
          const decision = decisionForOptionIndex(prompt, cmd.index);
          if (!decision) {
            logError(`[adapter:openclaw] select_option index ${cmd.index} out of range — ignored`);
            return true;
          }
          this.resolveApproval(prompt, decision);
        }
        return true;
      }

      case 'navigate_option':
        // OpenClaw doesn't have navigable prompts — no-op but mark as handled
        return true;

      case 'send_prompt': {
        const liveRunId = randomUUID();
        debug('adapter:openclaw', `send_prompt: "${cmd.text.slice(0, 60)}"`);
        this.lastPrompt = cmd.text;

        // Optimistic: immediate timeline + PROCESSING state (no waiting for delta)
        if (!this.chatStarted) {
          this.chatStarted = true;
          this.chatIsAutomated = false;
          this.chatStartTime = Date.now();
          this.chatToolCount = 0;
          this.chatToolNames = [];
          const prompt = cmd.text;
          const promptRaw = prompt.length > 500 ? prompt.slice(0, 497) + '...' : prompt;
          const promptDetail = prompt.length > 100 ? (prompt.length > 1000 ? prompt.slice(0, 997) + '...' : prompt) : undefined;
          if (!this.steeringSessionKey) this.emitTimelineEntry({
            ts: Date.now(), type: 'chat_start', raw: promptRaw,
            ...(promptDetail ? { detail: promptDetail } : {}),
          });
          this.emitAdapterEvent({ source: 'parser', event: 'spinner_start' });
        }

        if (this.steeringSessionKey) {
          void this.sendTrackedPrompt(cmd.text, this.steeringSessionKey, liveRunId).catch((err) => {
            debug('adapter:openclaw', `chat.send failed: ${err}`);
            this.emitTimelineEntry({
              ts: Date.now(), type: 'error', raw: `Send failed: ${err instanceof Error ? err.message : String(err)}`,
            });
            this.chatStarted = false;
            this.lastPrompt = null;
            this.accumulatedResponse = '';
            this.currentRunId = null;
            this.emitAdapterEvent({ source: 'parser', event: 'idle' });
          });
        } else {
          debug('adapter:openclaw', 'send_prompt: no active session');
          this.emitTimelineEntry({
            ts: Date.now(), type: 'error', raw: 'No active session',
          });
          this.chatStarted = false;
          this.emitAdapterEvent({ source: 'parser', event: 'idle' });
          return false;
        }
        return true;
      }

      case 'interrupt': {
        debug('adapter:openclaw', 'interrupt: sending chat.abort');
        if (this.steeringSessionKey) {
          // The running run id belongs to the activity key; scope the abort
          // to it only when that is the conversation the user is stopping.
          const runId = this.steeringSessionKey === this.currentSessionKey ? this.currentRunId : null;
          this.rpcCall('chat.abort', {
            sessionKey: this.steeringSessionKey,
            ...(runId ? { runId } : {}),
          }).catch((err) => {
            debug('adapter:openclaw', `chat.abort failed: ${err}`);
          });
        }
        return true;
      }

      case 'escape': {
        debug('adapter:openclaw', 'escape: sending chat.abort');
        if (this.steeringSessionKey) {
          this.rpcCall('chat.abort', {
            sessionKey: this.steeringSessionKey,
          }).catch((err) => {
            debug('adapter:openclaw', `chat.abort failed: ${err}`);
          });
        }
        return true;
      }

      case 'switch_mode':
        // OpenClaw doesn't have mode switching
        return false;

      case 'voice':
      case 'query_usage':
        // Handled by bridge (VoiceManager, UsageTracker)
        return false;

      default:
        return false;
    }
  }

  writeInput(data: string): void {
    // Fallback: send raw text as a chat message
    debug('adapter:openclaw', `writeInput fallback: "${data.slice(0, 60)}"`);
    if (this.steeringSessionKey) {
      this.rpcCall('chat.send', {
        sessionKey: this.steeringSessionKey,
        message: data,
        idempotencyKey: randomUUID(),
      }).catch((err) => {
        debug('adapter:openclaw', `writeInput RPC failed: ${err}`);
      });
    }
  }

  isAlive(): boolean {
    return this.alive;
  }

  attachTerminal(_stdin: NodeJS.ReadableStream, _stdout: NodeJS.WritableStream): void {
    // No-op: OpenClaw has no PTY terminal
  }

  getTtyPath(): string | undefined {
    return undefined;
  }

  getProjectName(): string | null {
    return this.projectName;
  }

  getHttpServer(): Server {
    return this.httpServer;
  }

  onDiag(handler: (tail?: number) => unknown): void {
    this.diagHandler = handler;
  }

  onRawData(callback: (data: string) => void): void {
    this.rawDataCallback = callback;
  }

  async shutdown(): Promise<void> {
    this.shutdownRequested = true;
    this.liveActivity.reset();
    this.liveSubscriptions.clear();

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    // Not just the timer: a fetch in flight (the CLI fallback runs on its own
    // 15 s subprocess clock) must find the generation moved, because shutdown
    // must not depend on the socket's close callback firing first.
    this.invalidateCatalogFetch();

    // Cancel any pending idle-gap timer so it doesn't fire after shutdown.
    this.clearAllIdleGapTimers();

    // And the approval timers. `ws.close()` below does reach the 'close'
    // handler that abandons a pending approval, but shutdown must not depend on
    // a socket callback firing — an interval that outlives the adapter polls a
    // Gateway this process no longer talks to.
    this.clearPendingApproval();
    this.clearPendingPluginApproval();

    for (const [id, pending] of this.pendingRpc) {
      pending.reject(new Error('Adapter shutting down'));
      this.pendingRpc.delete(id);
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.alive = false;

    if (!this.externalHttpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer.close(() => resolve());
      });
    }
  }

  // ===== Private: Device Identity =====

  private loadDeviceIdentity(): void {
    const identityDir = join(homedir(), '.openclaw', 'identity');
    try {
      const deviceJson = JSON.parse(
        readFileSync(join(identityDir, 'device.json'), 'utf-8'),
      );
      this.deviceIdentity = {
        deviceId: deviceJson.deviceId,
        publicKeyPem: deviceJson.publicKeyPem,
        privateKeyPem: deviceJson.privateKeyPem,
      };

      const authJson = JSON.parse(
        readFileSync(join(identityDir, 'device-auth.json'), 'utf-8'),
      );
      const operatorToken = authJson.tokens?.operator;
      if (operatorToken) {
        this.deviceAuthToken = {
          token: operatorToken.token,
          role: operatorToken.role,
          scopes: operatorToken.scopes,
        };
      }

      this.sharedGatewayToken = this.loadSharedGatewayToken();
      debug('adapter:openclaw', `Device identity loaded: ${this.deviceIdentity.deviceId.slice(0, 16)}...`);
    } catch (err) {
      debug('adapter:openclaw', `Device identity not available: ${err}`);
      this.sharedGatewayToken = this.loadSharedGatewayToken();
    }
  }

  private loadSharedGatewayToken(): string | null {
    try {
      const json = JSON.parse(
        readFileSync(join(homedir(), '.openclaw', 'openclaw.json'), 'utf-8'),
      ) as unknown;
      return extractGatewayTokenFromJson(json);
    } catch {
      return null;
    }
  }

  /** Extract raw 32-byte Ed25519 public key from PEM → base64url */
  private getPublicKeyBase64Url(): string {
    if (!this.deviceIdentity) throw new Error('No device identity');
    const pubKey = createPublicKey(this.deviceIdentity.publicKeyPem);
    const spki = pubKey.export({ type: 'spki', format: 'der' });
    const rawKey = (spki as Buffer).subarray(ED25519_SPKI_PREFIX_LEN);
    return rawKey.toString('base64url');
  }

  /** Build signed device auth for connect request */
  private buildDeviceAuth(nonce: string, requestScopes: string[], authToken: string): {
    id: string;
    publicKey: string;
    signature: string;
    signedAt: number;
    nonce: string;
  } {
    if (!this.deviceIdentity || !this.deviceAuthToken) {
      throw new Error('Device identity or auth token not loaded');
    }

    const signedAt = Date.now();
    const scopes = requestScopes.join(',');

    // v3|deviceId|clientId|clientMode|role|scopes|signedAtMs|token|nonce|platform|deviceFamily
    const payload = [
      'v3',
      this.deviceIdentity.deviceId,
      'gateway-client',
      'backend',
      this.deviceAuthToken.role,
      scopes,
      String(signedAt),
      authToken,
      nonce,
      'darwin',
      'mac',
    ].join('|');

    const privateKey = createPrivateKey(this.deviceIdentity.privateKeyPem);
    const signature = cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey);

    return {
      id: this.deviceIdentity.deviceId,
      publicKey: this.getPublicKeyBase64Url(),
      signature: signature.toString('base64url'),
      signedAt,
      nonce,
    };
  }

  // ===== Private: Gateway WebSocket Connection =====

  private connectGateway(): void {
    if (this.shutdownRequested) return;

    debug('adapter:openclaw', `Connecting to Gateway: ${this.gatewayUrl}`);

    try {
      this.ws = new WebSocket(this.gatewayUrl);
    } catch (err) {
      debug('adapter:openclaw', `WebSocket constructor error: ${err}`);
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      debug('adapter:openclaw', 'WebSocket connected, awaiting connect.challenge...');
      // alive is set only after successful handshake (hello-ok response)
    });

    this.ws.on('message', (data: WebSocket.RawData) => {
      const raw = data.toString();

      if (this.rawDataCallback) {
        this.rawDataCallback(raw);
      }

      try {
        const msg = JSON.parse(raw) as GatewayMessage;
        this.handleGatewayMessage(msg);
      } catch (err) {
        debug('adapter:openclaw', `Failed to parse gateway message: ${err}`);
      }
    });

    this.ws.on('close', () => {
      debug('adapter:openclaw', 'Gateway disconnected');
      const wasAlive = this.alive;
      this.liveActivity.reset();
      this.liveSubscriptions.clear();
      this.alive = false;
      this.invalidateCatalogFetch();
      // Pending approvals are Gateway-process state: a reconnect issues new
      // ids, so holding the old one would offer buttons that resolve to
      // "unknown or expired approval id". A turn ending never abandons one; a dropped
      // link invalidates every id regardless of kind.
      if (this.pendingApproval) {
        this.abandonPendingApproval(this.pendingApproval.id, 'gateway disconnected');
      }
      if (this.pendingPluginApproval) {
        this.abandonPendingPluginApproval(this.pendingPluginApproval.id, 'gateway disconnected');
      }

      if (wasAlive) {
        this.emitAdapterEvent({ source: 'connection', status: 'disconnected' });
        this.emitAdapterEvent({ source: 'hook', event: 'SessionEnd', data: {} });
      }

      for (const [id, pending] of this.pendingRpc) {
        pending.reject(new Error('Gateway disconnected'));
        this.pendingRpc.delete(id);
      }

      // Without autoReconnect this socket was the adapter's only life: say so,
      // or the owner holds a dead adapter that its `if (adapter) return` guard
      // then treats as connected — the daemon wedge of 2026-09-16 and 09-26.
      if (!this.autoReconnect && !this.shutdownRequested) {
        this.emit('exit', 0, 0);
        return;
      }
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      debug('adapter:openclaw', `Gateway WebSocket error: ${err.message}`);
    });
  }

  private scheduleReconnect(): void {
    if (this.shutdownRequested || this.reconnectTimer || !this.autoReconnect) return;

    debug('adapter:openclaw', `Reconnecting in ${this.reconnectDelay}ms...`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectGateway();
    }, this.reconnectDelay);

    this.reconnectDelay = Math.min(
      this.reconnectDelay * 2,
      OpenClawAdapter.MAX_RECONNECT_DELAY,
    );
  }

  // ===== Private: Request/Response =====

  /** Activity starts at dispatch, including the silent model-thinking interval.
   * The voice turn owns the bounded lifetime (completion, refusal or timeout).
   * Separate leases prevent an unrelated/older final from hiding a newer turn. */
  beginPersonalActivity(sessionKey: string): () => void {
    const token = Symbol(sessionKey);
    this.personalActivity.add(token);
    this.emitAdapterEvent({ source: 'parser', event: 'spinner_start' });
    return () => {
      if (!this.personalActivity.delete(token)) return;
      if (this.activePendingApproval()) {
        this.rebroadcastActivePrompt();
        return;
      }
      const otherChat = this.chatStarted && this.currentSessionKey !== sessionKey;
      this.emitAdapterEvent({ source: 'parser', event: otherChat ? 'spinner_start' : 'idle' });
    };
  }

  private recordPromptForApme(text: string, sessionKey: string) {
    const ctx = this.buildApmeCtx(sessionKey);
    if (ctx) {
      this.clearIdleGapTimer(sessionKey);
      this.ingestApmeSpans(sessionKey, [openclawChatSendToSpan(ctx, text)]);
    }
  }

  private async sendTrackedPrompt(text: string, sessionKey: string, id: string) {
    for (const update of this.liveActivity.dispatch(sessionKey, id, text, Date.now())) {
      this.emitAdapterEvent({ source: 'timeline', ...update });
    }
    this.recordPromptForApme(text, sessionKey);
    try {
      return await this.rpcCall('chat.send', { sessionKey, message: text, idempotencyKey: id });
    } catch (error) {
      this.liveActivity.ingest('chat', { sessionKey, runId: id, state: 'error' }, Date.now());
      throw error;
    }
  }

  /** Explicit personal voice route; acknowledgement is not inferred from enqueue. */
  async sendPersonalPrompt(text: string, sessionKey: string, idempotencyKey: string, thinking?: 'off' | 'low') {
    this.recordPromptForApme(text, sessionKey);
    const startedAt = Date.now();
    const ack = await this.rpcCall('chat.send', { sessionKey, message: text, idempotencyKey, ...(thinking ? { thinking } : {}) });
    if (ack.runId) {
      for (const update of this.liveActivity.recordVoicePrompt(sessionKey, ack.runId, text, startedAt)) {
        this.emitAdapterEvent({ source: 'timeline', ...update });
      }
    }
    return ack;
  }

  /**
   * Typed RPC dispatch. `GatewayMethodMap` correlates the method name with
   * its param shape and result shape (declared in `shared/gateway-protocol.ts`),
   * so misuse — wrong params for a method, or calling an unknown method — is
   * a compile error here rather than a runtime surprise.
   */
  private rpcCall<M extends keyof GatewayMethodMap>(
    method: M,
    params: GatewayMethodMap[M]['params'],
    timeoutMs = OpenClawAdapter.RPC_TIMEOUT,
  ): Promise<GatewayMethodMap[M]['result']> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('Gateway not connected'));
        return;
      }

      const id = `r${++this.reqId}`;
      const message = { type: 'req' as const, id, method, params };

      this.pendingRpc.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        method,
      });

      setTimeout(() => {
        if (this.pendingRpc.has(id)) {
          this.pendingRpc.delete(id);
          reject(new Error(`RPC timeout: ${method} (id=${id})`));
        }
      }, timeoutMs);

      try {
        this.ws.send(JSON.stringify(message));
        debug('adapter:openclaw', `→ ${method} (id=${id})`);
      } catch (err) {
        this.pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  // ===== Private: Gateway Message Handling =====

  private handleGatewayMessage(msg: GatewayMessage): void {
    // Response to a request we sent
    if (msg.type === 'res') {
      const pending = this.pendingRpc.get(msg.id);
      if (pending) {
        this.pendingRpc.delete(msg.id);
        if (!msg.ok && msg.error) {
          debug('adapter:openclaw', `RPC error (${pending.method}): ${JSON.stringify(msg.error)}`);
          // Carry the frame's own `code`/`details` onto the rejection. The
          // Gateway's structured reason is the durable channel — its message
          // text is explicitly the legacy path — and dropping it here left every
          // caller classifying failures by sentence.
          pending.reject(gatewayRpcError(msg.error));
        } else {
          debug('adapter:openclaw', `← ${pending.method} (id=${msg.id})`);
          pending.resolve(msg.payload);
        }
      }
      return;
    }

    // Unsolicited event from Gateway
    if (msg.type === 'event') {
      // Only emit activity after handshake is complete
      if (this.alive) {
        this.emitAdapterEvent({ source: 'activity' });
      }
      this.handleGatewayEvent(msg.event, (msg.payload ?? {}) as Record<string, unknown>);
    }
  }

  private handleGatewayEvent(event: string, payload: Record<string, unknown>): void {
    debug('adapter:openclaw', `Event: ${event}`);

    const previousBusy = this.liveActivity.busy;
    const updates = this.liveActivity.ingest(event, payload, Date.now());
    for (const update of updates) {
      this.emitAdapterEvent({ source: 'timeline', ...update });
      const entry = update.entry;
      if (!update.upsert && entry.type === 'chat_response' && !entry.automated && (entry.detail?.length ?? 0) > 30) {
        summarizeResponse(entry.detail!).then(summary => {
          if (summary) this.emitAdapterEvent({ source: 'timeline', upsert: true,
            entry: { ...entry, raw: summary, summaryKind: 'llm' } });
        }).catch(err => logError(`[adapter:openclaw] post-summary upsert threw: ${String(err)}`));
      }
    }
    if (previousBusy !== this.liveActivity.busy) {
      this.emitAdapterEvent({ source: 'parser', event: this.liveActivity.busy ? 'spinner_start' : 'idle' });
    }
    if (event === 'sessions.changed' && typeof payload.sessionKey === 'string') {
      this.subscribeLiveSession(payload.sessionKey);
    }
    // The live reducer owns chat/tool rows. The legacy switch still feeds APME,
    // approvals and voice listeners, but must not create a second timeline.
    this.liveTimelineEvent = typeof payload.sessionKey === 'string';
    try {

    switch (event) {
      // ===== Connection handshake =====
      case 'connect.challenge': {
        const nonce = payload.nonce as string;
        if (!nonce) {
          debug('adapter:openclaw', 'connect.challenge missing nonce');
          return;
        }
        debug('adapter:openclaw', `Challenge nonce: ${nonce.slice(0, 8)}...`);
        this.sendConnectRequest(nonce);
        break;
      }

      // ===== Chat streaming =====
      case 'chat': {
        const state = payload.state as string;
        const runId = payload.runId as string;
        const sessionKey = payload.sessionKey as string;
        this.emit('voice_chat', {
          state, runId, sessionKey, text: this.extractMessageText(payload),
        });

        // Debug: log payload structure for diagnostic (delta/final only)
        if (state === 'delta' || state === 'final') {
          const keys = Object.keys(payload).join(',');
          debug('adapter:openclaw', `Chat ${state} keys=[${keys}]`);
          if (state === 'delta') {
            // Log first delta fully for prompt discovery, then just keys
            if (!this.chatStarted) {
              debug('adapter:openclaw', `First delta payload: ${JSON.stringify(payload).slice(0, 800)}`);
            }
          } else {
            debug('adapter:openclaw', `Final payload: ${JSON.stringify(payload).slice(0, 800)}`);
          }
        }

        // Track active run and session
        if (runId) this.currentRunId = runId;
        if (sessionKey) this.currentSessionKey = sessionKey;
        this.steeringSessionKey = nextOpenClawSteeringKey(this.steeringSessionKey, sessionKey, this.gatewayMainSessionKey);

        switch (state) {
          case 'delta': {
            // Extract text from Gateway message structure:
            // payload.message = { role: "assistant", content: [{ type: "text", text: "..." }] }
            const deltaText = this.extractMessageText(payload);

            if (!this.chatStarted) {
              // Non-optimistic path: gateway-initiated chat (cron, web, etc.)
              this.chatStarted = true;
              // Automated when there's no user prompt (pure gateway-initiated
              // cron/web run) OR when the prompt itself is a `[cron:…]` job
              // injection. The bare `!lastPrompt` heuristic mis-flagged cron
              // turns whose prompt reached the adapter as `[cron:…]` text (a
              // stale lastPrompt left `automated:false`), so recurring cron
              // status polls ("Still translating") escaped the 8h automated
              // repetitive-dedup and stacked as N separate rows instead of one
              // `×count` row.
              this.chatIsAutomated = !this.lastPrompt || isOpenClawCronPrompt(this.lastPrompt);
              this.chatStartTime = Date.now();
              this.chatToolCount = 0;
              this.chatToolNames = [];
              this.topicExtracted = false;
              this.accumulatedResponse = deltaText || '';
              const prompt = this.lastPrompt || '자동 작업';
              const promptRaw = prompt.length > 500 ? prompt.slice(0, 497) + '...' : prompt;
              const promptDetail = prompt.length > 100 ? (prompt.length > 1000 ? prompt.slice(0, 997) + '...' : prompt) : undefined;
              this.emitTimelineEntry({
                ts: Date.now(), type: 'chat_start', raw: promptRaw,
                ...(promptDetail ? { detail: promptDetail } : {}),
                ...(this.chatIsAutomated ? { automated: true } : {}),
                startedAt: this.chatStartTime,
              });
            } else {
              // Gateway always sends cumulative content — replace, never append
              if (deltaText) {
                this.accumulatedResponse = deltaText;
              }

              // Early topic extraction — upsert chat_start with topic hint
              if (!this.topicExtracted && this.accumulatedResponse.length > 20) {
                const topicHint = extractTopicHint(this.accumulatedResponse);
                if (topicHint && (!this.lastPrompt || this.lastPrompt === '자동 작업')) {
                  this.topicExtracted = true;
                  this.emitTimelineUpsert({
                    ts: this.chatStartTime, type: 'chat_start',
                    raw: cleanRawText(topicHint),
                    startedAt: this.chatStartTime,
                  });
                }
              }
            }

            this.emitAdapterEvent({
              source: 'parser',
              event: 'spinner_start',
              data: { runId, sessionKey },
            });
            break;
          }

          case 'final': {
            // Extract modelId from payload if present (fallback when catalog probe fails)
            const modelId = payload.model ?? payload.modelId;
            if (typeof modelId === 'string' && modelId) {
              this.emitAdapterEvent({
                source: 'parser', event: 'model_info',
                data: { model: modelId, plan: null },
              });
            }

            const duration = this.chatStarted ? Math.round((Date.now() - this.chatStartTime) / 1000) : 0;
            const toolSummary = this.buildToolSummary();

            // Extract response content for detail + LLM summarization
            const finalText = this.extractMessageText(payload);
            const responseContent = (finalText || undefined)
              || (this.accumulatedResponse || undefined);

            const cleanedResponse = responseContent ? cleanNopMarkers(prepareMarkdownDetail(responseContent)) : undefined;
            const responseDetail = cleanedResponse
              ? (cleanedResponse.length > 1000 ? cleanedResponse.slice(0, 997) + '...' : cleanedResponse)
              : undefined;

            // Pick the turn-close summary label. Same kind-classification rule
            // as wireClaudeCodeTimeline: 'topic' hint \u2192 heuristic, fallback /
            // "Completed" \u2192 'none' so clients can suppress the
            // (likely-redundant) detail pane.
            const respHint = responseContent ? extractTopicHintWithKind(responseContent) : { hint: null, kind: null };
            const promptHint = this.lastPrompt ? extractTopicHintWithKind(this.lastPrompt) : { hint: null, kind: null };
            let heuristicLabel: string;
            let summaryKind: 'heuristic' | 'none';
            if (respHint.kind === 'topic' && respHint.hint) {
              heuristicLabel = respHint.hint;
              summaryKind = 'heuristic';
            } else if (promptHint.kind === 'topic' && promptHint.hint) {
              heuristicLabel = promptHint.hint;
              summaryKind = 'heuristic';
            } else if (respHint.hint || promptHint.hint) {
              heuristicLabel = (respHint.hint || promptHint.hint)!;
              summaryKind = 'none';
            } else {
              heuristicLabel = promptSnippetFallback(this.lastPrompt, 60) ?? 'Completed';
              summaryKind = 'none';
            }
            const parts = [heuristicLabel];
            if (duration > 0) parts.push(`${duration}s`);
            if (toolSummary) parts.push(toolSummary);
            const chatEndTs = Date.now();

            // Single turn-close row — mirrors wireClaudeCodeTimeline's
            // emitCompletion: `chat_response` when there is response text,
            // `chat_end` only for response-less turns. Emitting both used to
            // put the same response `detail` on two rows milliseconds apart,
            // so every OpenClaw turn rendered twice on the flat surfaces.
            if (responseContent) {
              const respRaw = responseContent.length > 500 ? responseContent.slice(0, 497) + '...' : responseContent;
              this.emitTimelineEntry({
                ts: chatEndTs, type: 'chat_response',
                raw: cleanRawText(respRaw),
                detail: prepareMarkdownDetail(responseContent.slice(0, 3000)),
                ...(this.chatIsAutomated ? { automated: true } : {}),
                startedAt: this.chatStartTime,
                endedAt: chatEndTs,
              });
            } else {
              this.emitTimelineEntry({
                ts: chatEndTs, type: 'chat_end', raw: parts.join(' \u00b7 '),
                ...(this.chatIsAutomated ? { automated: true } : {}),
                startedAt: this.chatStartTime,
                endedAt: chatEndTs,
                summaryKind,
              });
            }

            // Async LLM summarization — fire-and-forget, upserts the turn's
            // chat_response raw with "summary · Ns · tools" (detail keeps the
            // full response). Skipped for automated turns: their low-signal
            // polling responses are dropped at storage time, and an upsert
            // that finds no match falls through to addEntry — the enriched
            // label would resurrect the dropped noise row.
            if (responseContent && responseContent.length > 30 && !this.chatIsAutomated && !this.liveTimelineEvent) {
              const savedToolSummary = toolSummary;
              const savedDuration = duration;
              const savedStartedAt = this.chatStartTime;
              summarizeResponse(responseContent).then((summary) => {
                if (summary) {
                  const enrichedParts = [summary];
                  if (savedDuration > 0) enrichedParts.push(`${savedDuration}s`);
                  if (savedToolSummary) enrichedParts.push(savedToolSummary);
                  debug('adapter:openclaw', `LLM summary: ${summary}`);
                  this.emitTimelineUpsert({
                    ts: chatEndTs, type: 'chat_response',
                    raw: enrichedParts.join(' \u00b7 '),
                    ...(responseDetail ? { detail: responseDetail } : {}),
                    startedAt: savedStartedAt,
                    endedAt: chatEndTs,
                    summaryKind: 'llm',
                  });
                }
              }).catch((err) => {
                // `summarizeResponse` itself swallows MLX/Ollama errors;
                // this catches only post-summary upsert/closure throws.
                // Backend-offline messaging is surfaced inside summarizeResponse.
                logError(`[adapter:openclaw] post-summary upsert threw: ${String(err)}`);
              });
            }

            // APME: emit turn_response + tool_result spans, then arm the
            // idle-gap timer. If the user sends a new prompt within
            // OPENCLAW_IDLE_GAP_MS the timer is cancelled (above in
            // `send_prompt`); otherwise it fires `task_boundary` (idle_gap)
            // and closes the task.
            const apmeCtx = this.buildApmeCtx(sessionKey);
            if (apmeCtx) {
              const apmePayload: ChatEventPayload = {
                state: 'final',
                ...(payload.runId ? { runId: payload.runId as string } : {}),
                ...(payload.sessionKey ? { sessionKey: payload.sessionKey as string } : {}),
                ...(responseContent ? { response: responseContent } : {}),
                ...(Array.isArray(payload.tools) ? { tools: payload.tools as ChatEventPayload['tools'] } : {}),
              };
              this.ingestApmeSpans(sessionKey, openclawChatEventToSpans(apmeCtx, apmePayload));
              this.armIdleGapTimer(sessionKey);
            }

            this.chatStarted = false;
            this.lastPrompt = null;
            this.accumulatedResponse = '';
            this.currentRunId = null;
            this.reconcileApprovalAfterTurn();
            this.emitAdapterEvent({ source: 'parser', event: 'idle' });
            break;
          }

          case 'aborted': {
            const abortDuration = this.chatStarted ? Math.round((Date.now() - this.chatStartTime) / 1000) : 0;
            const abortToolSummary = this.buildToolSummary();
            const abortParts = ['Aborted'];
            if (abortDuration > 0) abortParts.push(`after ${abortDuration}s`);
            if (abortToolSummary) abortParts.push(abortToolSummary);
            const abortDetail = this.accumulatedResponse || undefined;
            this.emitTimelineEntry({
              ts: Date.now(), type: 'chat_end', raw: abortParts.join(' \u00b7 '),
              ...(abortDetail ? { detail: abortDetail } : {}),
              ...(this.chatIsAutomated ? { automated: true } : {}),
            });
            // APME: emit task_boundary so the abort itself closes the task
            // immediately \u2014 don't wait for the idle timer. The user
            // explicitly stopped this turn.
            const abortCtx = this.buildApmeCtx(sessionKey);
            if (abortCtx) {
              this.clearIdleGapTimer(sessionKey);
              this.ingestApmeSpans(sessionKey, openclawChatEventToSpans(abortCtx, {
                state: 'aborted',
                ...(payload.runId ? { runId: payload.runId as string } : {}),
                ...(payload.sessionKey ? { sessionKey: payload.sessionKey as string } : {}),
              }));
            }
            this.chatStarted = false;
            this.lastPrompt = null;
            this.accumulatedResponse = '';
            this.currentRunId = null;
            // A run cancelled under its own approval drops that approval
            // without an event; the list no longer carrying it is what says so.
            this.reconcileApprovalAfterTurn();
            this.emitAdapterEvent({ source: 'parser', event: 'idle' });
            break;
          }

          case 'error': {
            // The Gateway's error frame reports only the user-facing message
            // plus `errorKind`/`stopReason`/`runId` — never the provider or
            // model that failed (OpenClaw's failover means the failing model
            // isn't the one the turn ends on anyway). So the row is built from
            // the frame PLUS this adapter's own turn counters; anything not
            // reported stays absent rather than getting guessed. `runId` is
            // the join key into the gateway log, where the provider/model and
            // the HTTP status do live.
            //
            // The frame spells the sentence `errorMessage` while
            // `ChatEventPayload` declares `error` — accept either rather than
            // silently losing it to a name mismatch.
            const errText = [payload.errorMessage, payload.error]
              .find((v): v is string => typeof v === 'string' && v.trim().length > 0)?.trim();
            const errInput: OpenClawChatEventInput = {
              state: 'error',
              ...(errText ? { error: errText } : {}),
              ...(typeof payload.errorKind === 'string' ? { errorKind: payload.errorKind } : {}),
              ...(typeof payload.stopReason === 'string' ? { stopReason: payload.stopReason } : {}),
              ...(runId ? { runId } : {}),
              ...(sessionKey ? { sessionKey } : {}),
              durationSec: this.chatStarted ? Math.round((Date.now() - this.chatStartTime) / 1000) : 0,
              toolNames: [...this.chatToolNames],
            };
            const errLabel = openclawChatErrorLabel(errInput);
            const errDetail = openclawChatErrorDetail(errInput);
            const errTs = Date.now();
            this.emitTimelineEntry({
              ts: errTs, type: 'error', raw: errLabel,
              ...(errDetail ? { detail: errDetail } : {}),
              // Parity with the `final`/`aborted` rows: without this an
              // errored cron turn is indistinguishable from a user's.
              ...(this.chatIsAutomated ? { automated: true } : {}),
              ...(this.chatStarted ? { startedAt: this.chatStartTime, endedAt: errTs } : {}),
            });

            // APME: record the failure in the trajectory, then re-arm the
            // idle-gap timer. `chat.send` cleared that timer and only `final`
            // used to re-arm it, so a prompt that errored and was then
            // abandoned left its task open indefinitely.
            const errCtx = this.buildApmeCtx(sessionKey);
            if (errCtx) {
              this.ingestApmeSpans(sessionKey, openclawChatEventToSpans(errCtx, errInput));
              this.armIdleGapTimer(sessionKey);
            }

            this.chatStarted = false;
            this.lastPrompt = null;
            this.accumulatedResponse = '';
            this.currentRunId = null;
            debug('adapter:openclaw', `Chat error: ${errLabel}`);
            this.reconcileApprovalAfterTurn();
            this.emitAdapterEvent({ source: 'parser', event: 'idle' });
            break;
          }
        }
        break;
      }

      // ===== Tool approval =====
      case 'exec.approval.requested': {
        // The Gateway nests everything under `request` and describes the
        // permitted decisions per-request. Both facts are handled in the shared
        // parser — reading this payload flat here is what left every approval
        // rendered as a bare "Approve tool execution?" with no command on it.
        const prompt = parseExecApprovalRequest(payload, Date.now());
        if (!prompt) {
          logError('[adapter:openclaw] exec.approval.requested without a usable id — ignored');
          break;
        }
        this.setPendingApproval(prompt);

        // Track tool for chat summary
        const toolName = prompt.command.split(/\s+/)[0] || 'tool';
        this.chatToolCount++;
        if (!this.chatToolNames.includes(toolName)) {
          this.chatToolNames.push(toolName);
        }

        const toolRequestRaw = prompt.question.length > 500
          ? prompt.question.slice(0, 497) + '...'
          : prompt.question;
        const toolRequestDetail = prompt.detail && prompt.detail.length > 1000
          ? prompt.detail.slice(0, 997) + '...'
          : prompt.detail;
        this.emitTimelineEntry({
          ts: Date.now(), type: 'tool_request', raw: toolRequestRaw,
          ...(toolRequestDetail ? { detail: toolRequestDetail } : {}),
          approvalId: prompt.id, status: 'pending',
        });

        this.emitAdapterEvent({
          source: 'parser',
          event: 'permission_prompt',
          data: {
            question: prompt.question,
            options: prompt.options.map((o) => ({
              index: o.index, label: o.label, shortcut: o.shortcut,
            })),
            navigable: false,
            cursorIndex: 0,
          },
        });
        break;
      }

      case 'exec.approval.resolved': {
        // Resolved by us or by another operator client. Key off the payload's
        // own id, not our pending pointer: a resolution can arrive for an
        // approval we already dropped (expiry, abort), and treating it as
        // "whatever we last saw" mislabels an unrelated row.
        const resolvedId = typeof payload.id === 'string' && payload.id
          ? payload.id
          : this.pendingApproval?.id;
        const decision = typeof payload.decision === 'string' ? payload.decision : '';
        const allowed = execApprovalAllows(decision);
        if (this.pendingApproval && resolvedId === this.pendingApproval.id) {
          this.clearPendingApproval();
        }

        if (resolvedId) {
          this.emitTimelineEntry({
            ts: Date.now(), type: 'tool_resolved',
            // `decision` is allow-once / allow-always / deny. Comparing it to
            // 'allow' (as this did) labeled every real approval "Denied".
            raw: decision === 'allow-always' ? 'Approved (always)'
              : allowed ? 'Approved' : 'Denied',
            approvalId: resolvedId,
            status: allowed ? 'approved' : 'denied',
          });
        }

        // Denial does not resume the turn — the tool call fails and the agent
        // either recovers or ends. Only an allow means work continues.
        this.settleApprovalActivity(allowed);
        break;
      }

      // ===== Plugin approval (plugin.approval.*, issue #309) =====
      //
      // Same three-event surface as exec, mirrored field-for-field — the
      // Gateway nests everything under `request` here too
      // (`buildRequestedApprovalEvent(record, 'plugin')`).
      case 'plugin.approval.requested': {
        const prompt = parsePluginApprovalRequest(payload, Date.now());
        if (!prompt) {
          logError('[adapter:openclaw] plugin.approval.requested without a usable id — ignored');
          break;
        }
        this.setPendingPluginApproval(prompt);

        const toolRequestRaw = `[Plugin] ${prompt.question.length > 490
          ? prompt.question.slice(0, 487) + '...'
          : prompt.question}`;
        const toolRequestDetail = prompt.detail && prompt.detail.length > 1000
          ? prompt.detail.slice(0, 997) + '...'
          : prompt.detail;
        this.emitTimelineEntry({
          ts: Date.now(), type: 'tool_request', raw: toolRequestRaw,
          ...(toolRequestDetail ? { detail: toolRequestDetail } : {}),
          approvalId: prompt.id, status: 'pending',
        });

        // Only broadcast the live prompt event when this plugin approval is
        // actually the ACTIVE one (oldest of whichever is pending) — an exec
        // approval already on screen must not be silently replaced by a
        // plugin one that arrived later.
        const active = this.activePendingApproval();
        if (active?.kind === 'plugin' && active.prompt.id === prompt.id) {
          this.rebroadcastPendingPluginApproval();
        }
        break;
      }

      case 'plugin.approval.resolved': {
        const resolvedId = typeof payload.id === 'string' && payload.id
          ? payload.id
          : this.pendingPluginApproval?.id;
        const decision = typeof payload.decision === 'string' ? payload.decision : '';
        const allowed = pluginApprovalAllows(decision);
        if (this.pendingPluginApproval && resolvedId === this.pendingPluginApproval.id) {
          this.clearPendingPluginApproval();
        }

        if (resolvedId) {
          this.emitTimelineEntry({
            ts: Date.now(), type: 'tool_resolved',
            raw: decision === 'allow-always' ? 'Approved (always, plugin)'
              : allowed ? 'Approved (plugin)' : 'Denied (plugin)',
            approvalId: resolvedId,
            status: allowed ? 'approved' : 'denied',
          });
        }
        this.settleApprovalActivity(allowed);
        break;
      }

      case 'plugin.approval.removed': {
        // NOT declared in any `.d.ts` the installed package ships — real wire
        // protocol confirmed only at the embedded/TUI-local approval broker's
        // string literal, a different runtime from the persisted Gateway
        // approval manager this adapter connects through. Handled
        // defensively: the payload is just `{id}`, no decision, so this can
        // only ABANDON, never resolve — the resolve path stays owned by
        // `plugin.approval.resolved`.
        const removedId = parsePluginApprovalRemoved(payload);
        if (removedId && this.pendingPluginApproval?.id === removedId) {
          this.abandonPendingPluginApproval(removedId, 'Removed by Gateway');
        }
        break;
      }

      // ===== Gateway health =====
      case 'health': {
        // Forward the payload whole and let `resolveGatewayHealth` read it.
        // This used to cast `payload.ok` to a boolean here and drop the rest,
        // so the two shapes the frame may also use — a `checks` array and a
        // top-level `status` string, both of which the Swift adapter already
        // understood — reached the daemon as `undefined` and were read as a
        // failure. `ok` stays on the event for older consumers.
        this.emitAdapterEvent({
          source: 'metadata',
          event: 'gateway_health',
          data: { ok: payload.ok as boolean | undefined, payload },
        });
        break;
      }

      // ===== Presence / keepalive =====
      case 'presence':
      case 'tick':
        // Activity already emitted in handleGatewayMessage
        break;

      // ===== Lifecycle =====
      case 'shutdown':
        debug('adapter:openclaw', 'Gateway shutdown event');
        this.emitAdapterEvent({ source: 'hook', event: 'SessionEnd', data: {} });
        break;

      // ===== Granular session streams (previously dropped) =====
      // `session.tool` carries per-tool input/output; `session.message` carries
      // out-of-band (e.g. cron/automation) prompts & responses. Both were
      // silently swallowed by the old default case, leaving the sample's tool
      // trajectory empty of detail. Route them into the APME normalizer so the
      // SessionSample captures the full tool-use trajectory (req #6).
      case 'session.tool': {
        const toolPayload = payload as SessionToolPayload;
        const apmeCtx = this.buildApmeCtx(toolPayload.sessionKey);
        if (apmeCtx) this.ingestApmeSpans(toolPayload.sessionKey, openclawSessionToolToSpans(apmeCtx, toolPayload));
        break;
      }
      case 'session.message': {
        const msgPayload = payload as SessionMessagePayload;
        const apmeCtx = this.buildApmeCtx(msgPayload.sessionKey);
        if (!apmeCtx) break;
        this.ingestApmeSpans(msgPayload.sessionKey, openclawSessionMessageToSpans(apmeCtx, msgPayload));
        // A user message re-opens the conversation: cancel the pending
        // idle-gap boundary for THIS key so a follow-up question stays in the
        // same task. An assistant message means the turn just landed, so the
        // gap starts counting from here.
        const role = ((msgPayload.message as { role?: string } | undefined)?.role ?? '').toLowerCase();
        if (role === 'user') this.clearIdleGapTimer(msgPayload.sessionKey);
        else if (role === 'assistant') this.armIdleGapTimer(msgPayload.sessionKey);
        break;
      }

      default:
        debug('adapter:openclaw', `Unhandled event: ${event}`);
        break;
    }
    } finally { this.liveTimelineEvent = false; }
  }

  private subscribeLiveSession(key: string): void {
    if (!this.alive || this.liveSubscriptions.has(key)) return;
    if (this.liveSubscriptions.size >= GATEWAY_LIVE_RULES.maxRuns) {
      const oldest = this.liveSubscriptions.values().next().value!;
      this.liveSubscriptions.delete(oldest);
      this.rpcCall('sessions.messages.unsubscribe', { key: oldest }).catch(() => {});
    }
    this.liveSubscriptions.add(key);
    const socket = this.ws;
    this.rpcCall('sessions.messages.subscribe', { key }).catch(err => {
      if (this.ws === socket) this.liveSubscriptions.delete(key);
      debug('adapter:openclaw', `session subscription failed: ${String(err)}`);
    });
  }

  /**
   * Send `connect` request with Ed25519 device authentication.
   * Called when Gateway sends `connect.challenge` event with nonce.
   */
  private sendConnectRequest(nonce: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    // Scopes must match between signed payload and request params — Gateway
    // reconstructs the payload from request params for signature verification.
    const scopes = openClawOperatorScopes(this.deviceAuthToken?.scopes);
    const sharedToken = this.sharedGatewayToken ?? '';
    const deviceToken = this.deviceAuthToken?.token ?? '';

    const params: Record<string, unknown> = {
      minProtocol: GATEWAY_PROTOCOL_VERSION,
      maxProtocol: GATEWAY_PROTOCOL_VERSION,
      client: {
        id: 'gateway-client',
        displayName: 'AgentDeck',
        // The installed package, never a historical constant: the Gateway
        // lists this in its device inventory (Swift sends the bundle version).
        version: SURFACE_SERVER_VERSION,
        platform: process.platform,
        deviceFamily: 'mac',
        mode: 'backend',
      },
      role: 'operator',
      scopes,
      // `approvals` is not decorative: since openclaw 2026.9.x the Gateway
      // delivers `exec.approval.requested`/`resolved` (and the plugin
      // equivalents) only to connections whose handshake advertises an
      // approvals cap or a known approval-client id (canDeliverApprovals).
      // Without it the scopes above grant the RPCs while the push events go
      // only to the TUI/mobile apps, and the daemon learns an approval exists
      // solely through the handshake catch-up — a PERM raised while the link
      // stayed up never reached any deck (measured 2026-09-19 against
      // openclaw 2026.9.4).
      caps: ['tool-events', 'approvals'],
    };

    // Add device auth if identity is available. Fallback mode suppresses all
    // device-derived credentials so the retry is token-only.
    if (this.deviceIdentity && this.deviceAuthToken && !this.disableDeviceAuthForNextConnect) {
      try {
        params.device = this.buildDeviceAuth(nonce, scopes, sharedToken);
      } catch (err) {
        debug('adapter:openclaw', `Device auth signing failed: ${err}`);
      }
    }

    const auth: Record<string, string> = {};
    if (sharedToken) auth.token = sharedToken;
    if (deviceToken && !this.disableDeviceAuthForNextConnect) {
      auth.deviceToken = deviceToken;
    }
    if (Object.keys(auth).length > 0) {
      params.auth = auth;
    }

    debug(
      'adapter:openclaw',
      `connect.RPC: fallback=${this.disableDeviceAuthForNextConnect}` +
        ` hasDevice=${params.device != null}` +
        ` hasSharedToken=${!!auth.token}` +
        ` hasDeviceToken=${!!auth.deviceToken}` +
        ` scopes=${scopes.length}`,
    );

    const id = 'init-1';
    const message = { type: 'req' as const, id, method: 'connect', params };
    // A socket that never completes the handshake is never `alive`, so close
    // it: the close handler is the one path that reconnects (or, without
    // autoReconnect, reports exit).
    const handshakeWs = this.ws;

    this.pendingRpc.set(id, {
      resolve: (payload) => {
        debug('adapter:openclaw', 'Handshake complete (hello-ok)');
        this.alive = true;
        this.gatewayMainSessionKey = openClawMainSessionKeyFromHello(payload);
        this.catalogGeneration += 1;
        this.reconnectDelay = 1000;

        this.emitAdapterEvent({ source: 'connection', status: 'connected' });
        this.emitAdapterEvent({ source: 'hook', event: 'SessionStart', data: {} });

        // Log available features
        if (payload && typeof payload === 'object') {
          const p = payload as Record<string, unknown>;
          const features = p.features as Record<string, unknown> | undefined;
          if (features) {
            const methods = features.methods as string[] | undefined;
            const events = features.events as string[] | undefined;
            debug('adapter:openclaw', `Gateway features: ${methods?.length || 0} methods, ${events?.length || 0} events`);
            this.gatewayMethods = Array.isArray(methods) ? new Set(methods.filter((m) => typeof m === 'string')) : null;
          }
        }

        // Fetch sessions (async, non-blocking)
        this.fetchSessions().catch(err => debug('adapter:openclaw', `fetchSessions error: ${err}`));

        // Fetch model catalog (async, non-blocking)
        this.emitModelCatalog().catch(err => debug('adapter:openclaw', `emitModelCatalog error: ${err}`));

        // Fetch Gateway health immediately over the open socket (~2-5 ms) so
        // `gatewayHasError` does not depend on push events or subprocess probes.
        this.emitInitialHealth().catch(err => debug('adapter:openclaw', `emitInitialHealth error: ${err}`));

        // Subscribe to the session event stream. Without this call the
        // Gateway puts us in NEITHER `sessionEventSubscribers` nor
        // `sessionMessageSubscribers`, and those two sets are the entire
        // recipient list for `session.message` and `session.tool` — so the
        // handlers for both events below have existed since they were written
        // without ever receiving one frame. That is what left APME with 657 of
        // 665 OpenClaw runs holding zero turns: the `chat` frame carries only
        // the ASSISTANT message, so nothing ever opened a turn for a
        // conversation the user started in the OpenClaw app, and a
        // `turn_response` with no open turn is dropped on the floor
        // (`Collector.setTurnResponse` → `if (!turnId) return`).
        //
        // `operator.read` is already in our requested scopes (it is what
        // `sessions.list` runs under), so this needs no new permission.
        this.subscribeSessionEvents().catch(err =>
          debug('adapter:openclaw', `subscribeSessionEvents error: ${err}`));

        // Catch up on approvals that were already waiting — both exec and
        // plugin. `exec.approval.requested` / `plugin.approval.requested` are
        // broadcasts and are never replayed, so without this read a daemon
        // restart (or any Gateway reconnect) leaves the agent (or the plugin
        // caller) blocked on an approval that exists on exactly one side: the
        // user sees an idle deck and nothing ever moves.
        this.adoptPendingApprovals().catch(err =>
          debug('adapter:openclaw', `adoptPendingApprovals error: ${err}`));
      },
      reject: (err) => {
        debug('adapter:openclaw', `Handshake failed: ${err.message}`);
        handshakeWs?.close();
      },
      method: 'connect',
    });

    // Timeout for handshake
    setTimeout(() => {
      if (this.pendingRpc.has(id)) {
        this.pendingRpc.delete(id);
        debug('adapter:openclaw', 'Connect handshake timeout');
        handshakeWs?.terminate();
      }
    }, OpenClawAdapter.RPC_TIMEOUT);

    try {
      this.ws.send(JSON.stringify(message));
      debug('adapter:openclaw', '→ connect (handshake)');
    } catch (err) {
      this.pendingRpc.delete(id);
      debug('adapter:openclaw', `Failed to send connect request: ${err}`);
    }
  }

  /** Join the Gateway's session event stream (`sessions.subscribe`, scope
   *  `operator.read`).
   *
   *  The Gateway's recipient set for `session.message` is
   *  `sessionEventSubscribers ∪ sessionMessageSubscribers`, and the former is
   *  unioned in unconditionally — so this one no-param call delivers the
   *  messages of EVERY session, which is what we want: AgentDeck observes the
   *  whole agent, not one chat. `sessions.messages.subscribe` is the per-key
   *  alternative and would need a subscribe/unsubscribe cycle for every
   *  session key the store mints (an eval suite opens a fresh one per run), so
   *  it is the wrong shape here.
   *
   *  Failure is non-fatal and stays visible: without the subscription the
   *  adapter degrades to exactly its previous behaviour (chat + approvals
   *  only), which is a smaller timeline, not a broken one. */
  private async subscribeSessionEvents(): Promise<void> {
    const result = await this.rpcCall('sessions.subscribe', {});
    const subscribed = !!(result && typeof result === 'object'
      && (result as { subscribed?: boolean }).subscribed);
    if (!subscribed) {
      // The Gateway answers `{subscribed:false}` when the connection has no
      // `connId` — a real refusal, not a transport error, so it never lands in
      // the catch above.
      logError('[adapter:openclaw] sessions.subscribe returned subscribed:false — session.message/session.tool will not arrive');
      return;
    }
    debug('adapter:openclaw', 'sessions.subscribe ok');
  }

  /** Fetch sessions and set the most recently updated one as active. */
  private async fetchSessions(): Promise<void> {
    try {
      const result = await this.rpcCall('sessions.list', {});
      if (!result || typeof result !== 'object') return;

      const resp = result as { sessions?: GatewaySession[]; count?: number };
      const sessions = resp.sessions;
      if (!sessions || sessions.length === 0) {
        debug('adapter:openclaw', 'No sessions available');
        return;
      }

      debug('adapter:openclaw', `Sessions: ${sessions.length}`);

      // Pick the most recently updated session
      const sorted = [...sessions].sort(
        (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
      );
      this.currentSessionKey = sorted[0].key;
      // The newest key is often an eval run or a cron job; the deck talks to
      // the newest conversation (`agent:main:main` on a quiet day).
      this.steeringSessionKey = pickOpenClawSteeringKey(sorted.map((s) => s.key), this.gatewayMainSessionKey);

      // Use fixed name — Gateway session labels can be user identifiers
      // (e.g. phone numbers) which are unsuitable as project names
      this.projectName = 'OpenClaw';
      this.emitAdapterEvent({
        source: 'parser',
        event: 'project_name',
        data: { name: 'OpenClaw' },
      });

      debug('adapter:openclaw', `Active session: ${this.currentSessionKey}; deck targets ${this.steeringSessionKey}`);
    } catch (err) {
      debug('adapter:openclaw', `sessions.list failed: ${err}`);
    }
  }

  /**
   * Deck-switchable settings (#463) of the session the deck talks to — the
   * same `steeringSessionKey` that `send_prompt` targets — read fresh from the
   * Gateway: the row's own thinking levels/default and the `models.list`
   * catalog. Nothing is defaulted here; see `openClawSessionSettings`.
   */
  async querySessionSettings(targetSessionKey = this.steeringSessionKey): Promise<{ targetSessionKey: string; settings: SessionSetting[] }> {
    // Capture before any await. Chat events can change steeringSessionKey while
    // a read is pending; neither that read nor post-write readback may retarget.
    if (!isSessionSettingsTargetKey(targetSessionKey)) throw new Error('No OpenClaw session to read');
    const result = await this.rpcCall('sessions.list', {}, SESSION_SETTINGS_RULES.rpcTimeoutMs);
    const rows = Array.isArray(result?.sessions) ? result.sessions : [];
    const row = rows.find((r) => r.key === targetSessionKey);
    if (!row) throw new Error('The OpenClaw session the deck targets is not listed');
    const catalog = await this.fetchCatalogViaGateway(SESSION_SETTINGS_RULES.rpcTimeoutMs);
    return { targetSessionKey, settings: openClawSessionSettings(row, result.defaults, catalog) };
  }

  /** Only an explicit null clears. Validate even direct adapter callers. */
  async setSessionSetting(targetSessionKey: string, key: SessionSetting['key'], value: string | null): Promise<void> {
    if (!isSessionSettingsTargetKey(targetSessionKey)) throw new Error('Invalid settings target');
    if (!isSessionSettingKey(key)) throw new Error('Unknown session setting');
    if (!isSessionSettingValue(value)) throw new Error('Invalid session setting value');
    if (targetSessionKey !== this.steeringSessionKey) throw new Error('OpenClaw conversation changed; reopen the picker');
    await this.rpcCall('sessions.patch', key === 'model'
      ? { key: targetSessionKey, model: value }
      : { key: targetSessionKey, thinkingLevel: value }, SESSION_SETTINGS_RULES.rpcTimeoutMs);
  }

  private clearCatalogRetry(): void {
    if (this.catalogRetryTimer) {
      clearTimeout(this.catalogRetryTimer);
      this.catalogRetryTimer = null;
    }
  }

  /**
   * The link is gone: whatever catalog fetch is in flight belongs to it. A
   * fast reconnect starts a fresh fetch, and without this the old one — often
   * the slower CLI fallback — resolved afterwards and overwrote the fresh
   * catalog with a stale one (adversarial review, 2026-09-11).
   */
  private invalidateCatalogFetch(): void {
    this.catalogGeneration += 1;
    this.gatewayMethods = null;
    this.clearCatalogRetry();
  }

  /**
   * Query the Gateway's own `health` RPC over the socket we already hold
   * (~2–5 ms, zero subprocesses, zero extra connections — mirrors Swift
   * `OpenClawAdapter.fetchHealthHasError` and Node `fetchCatalogViaGateway`).
   *
   * Returns `null` only when the socket is not connected or the Gateway
   * explicitly omitted `health` from `hello-ok.features.methods` (signalling
   * the caller may fall back to the CLI probe). A transient RPC error returns
   * `{ known: false }` so the caller retains its previous verdict without
   * spawning a subprocess.
   */
  async fetchHealth(timeoutMs = OpenClawAdapter.RPC_TIMEOUT): Promise<GatewayDoctorVerdict | null> {
    const result = await this.fetchHealthViaGateway(timeoutMs);
    return result ? result.verdict : null;
  }

  private async fetchHealthViaGateway(
    timeoutMs = OpenClawAdapter.RPC_TIMEOUT,
  ): Promise<{ payload: Record<string, unknown> | null; verdict: GatewayDoctorVerdict } | null> {
    if (!this.alive || (this.ws && this.ws.readyState !== WebSocket.OPEN)) {
      return null;
    }
    if (this.gatewayMethods && !this.gatewayMethods.has('health')) {
      debug('adapter:openclaw', 'Gateway does not advertise health — falling back to CLI health probe');
      return null;
    }
    try {
      const result = await this.rpcCall('health', {}, timeoutMs);
      const payload = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
      return { payload, verdict: resolveGatewayHealth(result) };
    } catch (err) {
      debug('adapter:openclaw', `health RPC failed: ${err}`);
      return {
        payload: null,
        verdict: {
          known: false,
          hasError: false,
          reason: 'rpc_error',
          detail: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  private async emitInitialHealth(): Promise<void> {
    const generation = this.catalogGeneration;
    const res = await this.fetchHealthViaGateway();
    if (!res?.payload || generation !== this.catalogGeneration || !this.alive || this.shutdownRequested) return;
    this.emitAdapterEvent({
      source: 'metadata',
      event: 'gateway_health',
      data: { ok: res.payload.ok as boolean | undefined, payload: res.payload },
    });
  }

  /** The Gateway's own `models.list` — the socket we already hold, no subprocess. */
  private async fetchCatalogViaGateway(timeoutMs = OpenClawAdapter.RPC_TIMEOUT): Promise<ResolvedModelCatalog | null> {
    // A Gateway that advertised its methods and left this one out is asked
    // nothing: a build that drops unknown methods on the floor would cost the
    // full RPC timeout on every retry tick, forever.
    if (this.gatewayMethods && !this.gatewayMethods.has('models.list')) {
      debug('adapter:openclaw', 'Gateway does not advertise models.list — using the CLI catalog');
      return null;
    }
    try {
      const result = await this.rpcCall('models.list', {}, timeoutMs);
      const catalog = catalogFromModelsList(result);
      if (!catalog) debug('adapter:openclaw', 'models.list answered without a usable model list');
      return catalog;
    } catch (err) {
      debug('adapter:openclaw', `models.list RPC failed: ${err}`);
      return null;
    }
  }

  /** `openclaw models list --json` — kept as the fallback for a Gateway build without `models.list`. */
  private async fetchCatalogViaCli(): Promise<ResolvedModelCatalog | null> {
    invalidateModelCache();
    try {
      const catalog = await fetchModelCatalog();
      if (!catalog) return null;
      return { entries: catalog.entries, defaultModel: await getDefaultModelName() };
    } catch (err) {
      debug('adapter:openclaw', `Model catalog CLI fetch failed: ${err}`);
      return null;
    }
  }

  /**
   * Fetch the model catalog and emit `model_info` + `model_catalog`.
   *
   * Gateway RPC first, CLI second, and a failure is never final while the
   * adapter is alive: the previous shape (CLI only, 5 s budget, one retry ten
   * seconds later, then nothing until the next reconnect) left every surface
   * without a catalog for the connection's whole lifetime when both attempts
   * happened to land under build load (2026-09-11). Retries follow
   * `catalogRetryDelayMs` — quick, then every five minutes — and stop on
   * shutdown or disconnect (`alive` is re-checked on every tick).
   */
  private async emitModelCatalog(): Promise<void> {
    this.clearCatalogRetry();
    if (!this.alive) return;
    const generation = this.catalogGeneration;

    const catalog = await this.fetchCatalogViaGateway() ?? await this.fetchCatalogViaCli();
    // The link this fetch started on is gone (or was replaced): its result,
    // success or failure, is not ours to emit or to retry.
    if (generation !== this.catalogGeneration || !this.alive || this.shutdownRequested) return;
    if (!catalog) {
      if (!this.alive || this.shutdownRequested) return;
      const delay = catalogRetryDelayMs(this.catalogAttempt);
      this.catalogAttempt += 1;
      // The first miss is routine (the Gateway is often busy right after
      // connect); from the second on it is worth a line in the daemon log,
      // because until it succeeds the Gateway row shows no model and every
      // surface shows no catalog.
      const line = `OpenClaw model catalog unavailable (models.list RPC and CLI both failed, attempt ${this.catalogAttempt}) — retrying in ${Math.round(delay / 1000)}s`;
      if (this.catalogAttempt >= 2) log(`[agentdeck] ${line}`); else debug('adapter:openclaw', line);
      this.catalogRetryTimer = setTimeout(() => {
        this.catalogRetryTimer = null;
        this.emitModelCatalog().catch((err) => debug('adapter:openclaw', `emitModelCatalog retry error: ${err}`));
      }, delay);
      this.catalogRetryTimer.unref?.();
      return;
    }

    if (this.catalogAttempt > 0) {
      log(`[agentdeck] OpenClaw model catalog recovered after ${this.catalogAttempt} failed attempt(s): ${catalog.entries.length} models`);
    }
    this.catalogAttempt = 0;

    // Emit model_info for the configured default model (StateMachine uses this)
    if (catalog.defaultModel) {
      this.emitAdapterEvent({
        source: 'parser',
        event: 'model_info',
        data: { model: catalog.defaultModel, plan: null },
      });
    }

    // Emit model_catalog metadata for the full list
    this.emitAdapterEvent({
      source: 'metadata',
      event: 'model_catalog',
      data: { models: catalog.entries },
    });
  }

  /**
   * Extract text from Gateway chat message structure.
   * Format: payload.message = { role, content: [{ type: "text", text: "..." }], timestamp }
   */
  private extractMessageText(payload: Record<string, unknown>): string | undefined {
    const msg = payload.message as Record<string, unknown> | undefined;
    if (!msg) return undefined;
    if (typeof msg.content === 'string') return msg.content || undefined;
    const content = msg.content as Array<{ type: string; text: string }> | undefined;
    if (!content || !Array.isArray(content)) return undefined;
    const texts = content
      .filter(c => c && c.type === 'text' && typeof c.text === 'string' && c.text)
      .map(c => c.text);
    return texts.length > 0 ? texts.join('') : undefined;
  }

  /** Build tool count summary like "Read(3), Bash(2)" */
  private buildToolSummary(): string {
    if (this.chatToolNames.length === 0) return '';
    // Count occurrences (simplified — uses total count distributed)
    return this.chatToolNames.join(', ');
  }

  /** Emit a timeline event through the adapter event system */
  private emitTimelineEntry(entry: TimelineEntry): void {
    if (this.liveTimelineEvent && ['chat_start', 'chat_response', 'chat_end', 'error'].includes(entry.type)) return;
    this.emitAdapterEvent({ source: 'timeline', entry });
  }

  /** Emit a timeline upsert (update existing entry with same ts+type, or add new) */
  private emitTimelineUpsert(entry: TimelineEntry): void {
    if (this.liveTimelineEvent) return;
    this.emitAdapterEvent({ source: 'timeline', entry, upsert: true });
  }

  private emitAdapterEvent(evt: AdapterEvent): void {
    if (evt.source === 'parser' && (evt.event === 'idle' || evt.event === 'spinner_start')) {
      // Active permissions outrank work, including while a voice turn is open.
      if (this.activePendingApproval()) {
        this.rebroadcastActivePrompt();
        return;
      }
      if (evt.event === 'idle' && (this.personalActivity.size > 0 || this.liveActivity.busy)) {
        evt = { ...evt, event: 'spinner_start' };
      }
    }
    this.emit('event', evt);
  }
}
