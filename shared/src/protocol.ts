import type { DotAppearance, DotSurfaceRelation } from './dot-appearance.js';
import { State, PermissionMode, PromptOption } from './states.js';
import type { AgentType, AgentCapabilities } from './adapter.js';
import type { TimelineEntry } from './timeline.js';

// ===== Billing Type =====

export type BillingType = 'subscription' | 'api' | 'unknown';

// ===== Model Catalog (OpenClaw) =====

export interface ModelCatalogEntry {
  key: string;
  name: string;
  role: 'default' | `fallback-${number}` | 'configured';
  available: boolean;
}

// ===== OpenClaw Session Status =====

export interface OcSessionStatus {
  model?: string;
  contextTokens?: number;
  messageCount?: number;
  uptime?: string;
  sessionId?: string;
  [key: string]: unknown;
}

// ===== Button State (Bridge → Android) =====

export interface ButtonSlotState {
  slot: number;           // 0-7
  title: string;
  subtitle?: string;
  bgColor: string;        // hex
  textColor: string;      // hex
  enabled: boolean;
  icon?: string;
  badge?: string;         // "★", "1/3"
  action?: string;        // "switch_mode" | "command:go on" | "respond:y" | "select_option:2" | "interrupt" | "escape" | "expand_options"
  dim?: boolean;
}

export interface ButtonStateEvent {
  type: 'button_state';
  buttons: ButtonSlotState[];
}

// ===== Encoder LCD State (Bridge → Plugin/Android) =====

export interface EncoderSlotState {
  slot: number; // 0-3 (E1~E4)
  encoderType: 'utility' | 'action' | 'usage' | 'voice';
  header: string;         // "VOLUME", "PROMPT", "SESSION", "VOICE"
  value?: string;         // "65%", "go on", session name, "Ready"
  icon?: string;          // emoji
  accentColor: string;    // hex — bottom indicator bar color
  progress?: number;      // 0-1, indicator bar fill
  counter?: string;       // "1/4" format
  detail?: string;        // additional text (option description, error msg, etc.)
  // Voice specific
  voiceState?: 'idle' | 'recording' | 'transcribing' | 'error' | 'review';
  recordingMs?: number;
  transcription?: string;
}

export interface EncoderStateEvent {
  type: 'encoder_state';
  encoders: EncoderSlotState[];
  takeoverActive: boolean; // AWAITING states: all encoders show options
}

// ===== Deck Slot Map (Plugin → Bridge → Android) =====

export interface DeckSlotConfig {
  slot: number;
  actionType: string; // 'mode-button' | 'session-button' | 'usage-button' | 'response-button' | 'stop-button' | 'utility-dial' | 'option-dial' | 'iterm-dial' | 'voice-dial'
  settings?: Record<string, unknown>;
}

export interface DeckSlotMapEvent {
  type: 'deck_slot_map';
  buttons: DeckSlotConfig[];
  encoders: DeckSlotConfig[];
}

// ===== Ollama Status =====

export interface OllamaModel {
  name: string;
  size: number;
  sizeVram: number;
}

/** A completed residency observation. Unknown is explicit; [] with known=true means none. */
export interface ModelResidency {
  known: boolean;
  models: string[];
}

export interface OllamaStatus {
  available: boolean;
  models: OllamaModel[];
  /** Optional additive metadata; old producers cannot prove non-residency. */
  residency?: ModelResidency;
  installedModelsKnown?: boolean;
}

export interface SubscriptionInfo {
  name: string;
  until?: string;
}

export interface AntigravityStatusInfo {
  planName?: string;
  availableCredits?: number;
  minimumCreditAmountForUsage?: number;
  subscriptionActiveUntil?: string;
}

/** One Codex (ChatGPT) rate-limit window, mirroring the Claude 5h/7d shape.
 *  Sourced from the user's own local Codex session rollout files — Codex CLI
 *  writes these snapshots itself, so this is local-file data, not an API call. */
export interface CodexRateLimitWindow {
  usedPercent: number;
  /** Rolling window length in minutes (primary ≈ 300 = 5h, secondary ≈ 10080 = 7d). */
  windowMinutes: number;
  /** ISO-8601 reset instant (converted from the rollout's unix `resets_at`). */
  resetsAt?: string;
  /** True when this window's snapshot has expired (its `resets_at` slid into the
   *  past with no fresher Codex activity). The passive rollout read is frozen, so
   *  the percent is last-known-only — renderers should dim the gauge and show a
   *  "stale" marker instead of a misleading "now" countdown. Set centrally in
   *  `buildUsageEvent`; `resetsAt` is cleared at the same time so no formatter
   *  prints "now".
   *
   *  This is the HARD signal — slot-based consumers (Pixoo renderers, ESP32
   *  firmware) drop the gauge entirely on it. A merely OLD snapshot of a still-
   *  live window must therefore never set it; that rides `capturedAt` instead. */
  stale?: boolean;
}

/** Codex credits balance, the metering Codex reports for credit-based plans
 *  (e.g. `limit_id: "premium"`) where the rolling 5h/7d windows are null.
 *  Mirrors the rollout's `rate_limits.credits` block. */
export interface CodexCredits {
  /** Whether the plan has any credit allowance configured. */
  hasCredits: boolean;
  /** Unlimited credits (no balance ceiling). */
  unlimited: boolean;
  /** Remaining balance — Codex reports this as a string (e.g. "0"). */
  balance?: string;
}

/** Luna-only reserve window returned as an additional Codex rate-limit pool. */
export interface CodexLunaReserve {
  /** Percent of the reserve already consumed (0–100). */
  usedPercent: number;
  /** The reserve's own reset, when supplied. */
  resetsAt?: string;
  /** When the regular advanced-model allowance becomes available again. */
  regularResetsAt?: string;
  /** Whether the reserve is currently usable. */
  available?: boolean;
}

/** Codex usage limits parsed from local rollout files. `primary` is the short
 *  (5h-style) window, `secondary` the long (weekly) window — same idea as the
 *  Claude 5h/7d gauges. Credit-based plans report `primary`/`secondary` as null
 *  and convey usage via `credits` + `limitId` instead. */
export interface CodexRateLimits {
  primary?: CodexRateLimitWindow;
  secondary?: CodexRateLimitWindow;
  /** Plan tier reported alongside the limits (e.g. "plus", "pro"). */
  planType?: string;
  /** Limit identifier reported by Codex (e.g. "premium" for credit-based plans). */
  limitId?: string;
  /** Credit balance for credit-based plans (present when windows are null). */
  credits?: CodexCredits;
  /** Additional Luna-only pool, separate from the account 5h/7d windows. */
  lunaReserve?: CodexLunaReserve;
  /** ISO-8601 instant this snapshot was WRITTEN by Codex (the rate-limit line's
   *  own timestamp, falling back to the rollout file's mtime).
   *
   *  Required to tell "94% now" from "94% four hours ago": Codex usage is read
   *  passively from rollout files, so the numbers freeze the moment Codex stops
   *  being used, and the window's `resetsAt` cannot expose that — a weekly window
   *  stays in the future for up to 7 days. Consumers derive freshness from this
   *  against their own clock (`isCodexSnapshotAged` / `codexUsageFootnote` in
   *  shared/format-utils) and dim the gauge; they must NOT be given a producer-
   *  computed boolean, which would itself freeze between pushes. Distinct from
   *  the per-window `stale` flag, which means the window has ENDED. */
  capturedAt?: string;
}

/** Z.ai (GLM Coding Plan) usage limits, fetched directly from the provider's
 *  monitor endpoint with the account's coding-plan key — an active account
 *  query like the Claude OAuth usage read, not a passive local-file snapshot.
 *  Same slot grammar as `CodexRateLimits`: `primary` is the 5-hour credits
 *  window, `secondary` the long window when the plan reports one (weekly
 *  credits on the credit schema, or the monthly MCP tool quota on the standard
 *  schema — `limitId` says which quantity the number belongs to, the same
 *  "which limit" axis Codex carries). */
export interface ZaiRateLimits {
  /** Explicit provider credential rejection; false clears a prior failure. */
  authFailed?: boolean;
  primary?: ZaiWindow;
  secondary?: ZaiWindow;
  /** Plan tier stamped into every snapshot ("lite" | "pro" | "max"). */
  planType?: string;
  /** Schema family the windows were read from: "standard" (TOKENS_LIMIT +
   *  TIME_LIMIT items) or "credit" (credit-only schema, lite-tier plans). */
  limitId?: string;
  /** ISO-8601 instant this reading was fetched. Consumers derive age from it
   *  against their own clock — same contract as `CodexRateLimits.capturedAt`:
   *  an active poll re-fetches regularly, so an aged stamp means the poll is
   *  failing, and the reading dims rather than reading as live. */
  capturedAt?: string;
}

/** A z.ai quota window — the shared window shape plus WHICH QUANTITY it
 *  meters: token/credits windows (`tokens`) or the MCP tool-call quota
 *  (`mcp`). They are different kinds of usage rendered side by side, and a
 *  surface must never present an MCP gauge as token usage (or vice versa);
 *  the label follows the quantity ("5h" vs "MCP"). */
export interface ZaiWindow extends CodexRateLimitWindow {
  quantity?: 'tokens' | 'mcp';
}

// ===== Bridge → Plugin (State Updates) =====

export interface StateUpdateEvent {
  type: 'state_update';
  state: State;
  /** Same-machine daemon handover only: bounded aggregate/opaque-receipt JSON.
   * Never contains card copy, prompt text, source credentials or executable data. */
  daemonCheckpoint?: string;
  /** Private custody packet, unicast only to an admitted same-user native successor. Never broadcast to devices or relays. */
  deviceSecurityTransfer?: string;
  /** Private fresh challenge to recover custody from the local native client after a supervisor restart. */
  deviceSecurityRecovery?: string;
  permissionMode: PermissionMode;
  agentType?: AgentType;
  /** Session ID associated with this state payload; may move with hook activity. */
  sessionId?: string;
  /** Session explicitly focused by the user; visual selection should use this. */
  focusedSessionId?: string;
  agentCapabilities?: AgentCapabilities;
  currentTool?: string;
  toolInput?: string;
  toolProgress?: string;
  projectName?: string;
  modelName?: string;
  effortLevel?: string;
  billingType?: BillingType;
  options?: PromptOption[];
  promptType?: 'yes_no' | 'yes_no_always' | 'multi_select' | 'diff_review';
  question?: string;
  navigable?: boolean;
  cursorIndex?: number;
  /** Set when the focused session has a gated PreToolUse permission pending
   *  device approval — clients reply with `permission_decision { requestId }`
   *  instead of `select_option`. See bridge/src/permission-resolver.ts. */
  requestId?: string;
  suggestedPrompt?: string;
  modelCatalog?: ModelCatalogEntry[];
  sessionStatus?: OcSessionStatus;
  remoteUrl?: string;
  /** Legacy field for decoding only. Never emit a credential or enroll from a discovered URL. */
  pairingUrl?: string;
  /** Number of OpenClaw backend worker sessions (multi-agent) */
  workerSessionCount?: number;
  /** Ollama process status + running models */
  ollamaStatus?: OllamaStatus;
  /** MLX local server model list */
  mlxModels?: string[];
  mlxResidency?: ModelResidency;
  /** Subscription-backed authenticated services */
  subscriptions?: SubscriptionInfo[];
  /** Local Antigravity IDE quota summary, when available */
  antigravityStatus?: AntigravityStatusInfo;
  /** OpenClaw Gateway reachability (port 18789) */
  gatewayAvailable?: boolean;
  /** OpenClaw Gateway authenticated adapter connection */
  gatewayConnected?: boolean;
  /** OpenClaw Gateway has doctor warnings/errors */
  gatewayHasError?: boolean;
  /** OpenClaw Gateway auth/pairing state */
  gatewayAuthStatus?: 'gateway_not_found' | 'gateway_reachable' | 'gateway_token_missing' | 'pairing_required' | 'approval_pending' | 'connected' | 'auth_failed' | 'token_mismatch' | 'device_auth_invalid' | 'unsupported_protocol';
  /** OpenClaw device pairing request id, when Gateway requires approval */
  gatewayAuthRequestId?: string;
  /** Human-readable OpenClaw auth/pairing diagnostic */
  gatewayAuthMessage?: string;
  /** Daemon-owned hardware/module health, intentionally loose for cross-version clients */
  moduleHealth?: Record<string, unknown>;
  /** Voice assistant pipeline state (wake word → STT → LLM → TTS) */
  voiceAssistantState?: VoiceAssistantState;
  /** Transcribed user speech (processing/speaking) */
  voiceAssistantText?: string;
  /** LLM response text (speaking) */
  voiceAssistantResponseText?: string;
}

export interface PromptOptionsEvent {
  type: 'prompt_options';
  /** Session that produced these options. Required for safe device actions. */
  sessionId?: string;
  /** Session explicitly focused when the daemon relayed this event. */
  focusedSessionId?: string;
  promptType: 'yes_no' | 'yes_no_always' | 'multi_select' | 'diff_review';
  question?: string;
  options: PromptOption[];
}

/**
 * A per-model scoped usage limit (e.g. the Claude weekly cap for a specific
 * model like "Fable"). These come from the usage API's `limits[]` array and are
 * distinct from the account-wide 5h/7d windows: a scoped model can be the ACTIVE
 * binding constraint (`active: true`) while the 5h/7d numbers still read low.
 */
export interface ScopedUsageLimit {
  /** Raw API kind, e.g. "weekly_scoped". Forwarded for display grouping. */
  kind?: string;
  /** Human label — the scoped model display name (e.g. "Fable"), else the kind. */
  label: string;
  /** Percent of this limit already CONSUMED (0–100). */
  percent: number;
  /** API severity: "normal" | "warning" | "critical" (forwarded as-is). */
  severity?: string;
  /** ISO-8601 reset instant for this limit's window. */
  resetsAt?: string;
  /** True when this limit is the currently active/binding constraint. */
  active?: boolean;
}

export interface UsageEvent {
  type: 'usage_update';
  sessionDurationSec: number;
  inputTokens: number;
  outputTokens: number;
  toolCalls: number;
  estimatedCostUsd?: number;
  // Legacy PTY-parsed fields (kept for backward compat)
  sessionPercent?: number;
  costSpent?: number;
  costLimit?: number;
  resetTime?: string;
  resetDate?: string;
  // API-sourced global usage
  /** True: replaces Claude windows, scoped caps and extra usage; omissions clear.
   *  Absent/false preserves legacy partial-frame semantics. */
  claudeUsageSnapshot?: boolean;
  fiveHourPercent?: number;
  fiveHourResetsAt?: string;
  sevenDayPercent?: number;
  sevenDayResetsAt?: string;
  // Per-model scoped limits (e.g. weekly cap for a specific model). Distinct from
  // the 5h/7d windows above — a scoped model can be the ACTIVE binding constraint
  // while 5h/7d still read low. Sorted worst-first (active desc, then percent desc).
  scopedLimits?: ScopedUsageLimit[];
  // Extra usage (pay-per-use beyond plan limits)
  extraUsageEnabled?: boolean;
  extraUsageMonthlyLimit?: number;
  extraUsageUsedCredits?: number;
  extraUsageUtilization?: number;
  // OAuth connection status
  oauthConnected?: boolean;
  // Ollama process status + running models (piggyback on usage polling)
  ollamaStatus?: OllamaStatus;
  // True when displaying cached data after a fetch failure
  usageStale?: boolean;
  // OAuth token status: valid/expired/missing/unknown
  tokenStatus?: 'valid' | 'expired' | 'missing' | 'unknown';
  // Codex / ChatGPT web-auth metadata
  codexAuthMode?: string;
  codexWebAuthConnected?: boolean;
  codexPlanType?: string;
  codexAccountId?: string;
  codexSubscriptionActiveUntil?: string;
  codexLastRefreshAt?: string;
  // Codex usage limits (5h/7d-style) parsed from local rollout files
  codexRateLimits?: CodexRateLimits;
  // Z.ai GLM Coding Plan usage limits, fetched directly from the provider
  // account (monitor endpoint). Independent of any harness: the plan serves
  // Claude Code, Codex and other CLIs from one shared quota.
  zaiRateLimits?: ZaiRateLimits;
  // Local model/runtime summaries
  modelCatalog?: ModelCatalogEntry[];
  mlxModels?: string[];
  mlxResidency?: ModelResidency;
  subscriptions?: SubscriptionInfo[];
  antigravityStatus?: AntigravityStatusInfo;
}

export interface ConnectionEvent {
  type: 'connection';
  status: 'connected' | 'reconnecting' | 'disconnected';
  sessionId?: string;
}

export interface UserPromptEvent {
  type: 'user_prompt';
  text: string;
}

export type VoiceDeliveryStatus = 'delivered' | 'held' | 'refused' | 'denied' | 'expired' | 'dropped' | 'submitted' | 'unavailable';
export interface VoiceStateEvent {
  type: 'voice_state';
  state: 'idle' | 'recording' | 'transcribing' | 'error';
  text?: string;
  error?: string;
  /** Capture and peer delivery are separate axes. Null clears an older receipt. */
  deliveryStatus?: VoiceDeliveryStatus | null;
  deliveryReason?: string;
  /** Which session the capture targets, for daemon host push-to-talk. Absent
   *  on the legacy session-bridge voice path (implicitly that bridge's own
   *  session). */
  sessionId?: string;
}

// ===== Voice Assistant (Wake Word) =====

export type VoiceAssistantState =
  | 'idle'        // listening for wake word
  | 'listening'   // wake word detected, recording user speech
  | 'processing'  // STT + LLM in progress
  | 'speaking'    // TTS playback
  | 'disabled';   // wake word listener off

export interface VoiceAssistantStateEvent {
  type: 'voice_assistant_state';
  state: VoiceAssistantState;
  deviceId?: string;
  /** Transcribed user speech */
  text?: string;
  /** LLM response text */
  responseText?: string;
}

export interface WakeWordDetectedEvent {
  type: 'wake_word_detected';
  deviceId: string;
  timestamp: number;
}

/**
 * Per-broadcast instruction telling downstream devices HOW to dim when the
 * host display sleeps. Resolved by the daemon from the `displaySleepDim`
 * settings.json key and embedded in every `display_state` event so that
 * Pixoo / D200H / ESP32 dumb-apply a single consistent snapshot.
 * Absent ⇒ legacy behavior (full-off when displayOn=false).
 */
export interface DisplayDimInstruction {
  /** Master toggle. false ⇒ leave devices at their normal brightness. */
  enabled: boolean;
  /**
   * 'off' ⇒ the panel must read as dark; 'min' ⇒ dim to `level` but stay
   * readable.
   *
   * Consumers must branch on this rather than inferring intent from the
   * resulting brightness number: a device whose hardware floor is 5 cannot
   * distinguish "off" from "min at level 5" by value alone. Where a floor
   * makes brightness unable to express dark — the iDotMatrix firmware accepts
   * 5-100, and there is no screen-off command — 'off' means pushing black
   * pixels, not the lowest brightness.
   */
  mode: 'off' | 'min';
  /**
   * Minimum-brightness percent (1-100). Ignored when mode='off'.
   *
   * This is the requested level, not a promise. Consumers clamp it up to their
   * own hardware floor (Pixoo 1, iDotMatrix 5, Timebox 0 because brightness is
   * baked into the frame), so the same `level` legitimately renders differently
   * across panels. Do not "fix" that divergence by forcing a shared floor — it
   * would push devices below what their firmware accepts.
   */
  level: number;
}

export interface DisplayStateEvent {
  type: 'display_state';
  displayOn: boolean;
  /** How to dim on sleep. Absent ⇒ legacy full-off. */
  dim?: DisplayDimInstruction;
  /** Daemon host-local "HH:MM" at send time (same convention as timeline
   *  `localHm`). display_state is re-sent every 5 s over serial and 15 s over
   *  WebSocket, so this is the wall clock for boards that never reach NTP —
   *  a serial-primary board parks its radio — and for every board that only
   *  knows UTC. E-ink panels print it as their "as of HH:MM" freshness band.
   *  Absent ⇒ no information; a client keeps its last estimate. */
  hostHm?: string;
  /** Three ASCII indices into the shared phase, season and portable weather tables.
   * Optional on older hosts. Never carries a location or Apple Weather. */
  aquariumSky?: string;
}

// ===== Multi-session Discovery =====

/**
 * Live child-agent census for one session.
 *
 * A parent's `state` describes its OWN turn: when Claude Code dispatches eight
 * subagents and its turn then closes, the parent is genuinely `idle` while the
 * children keep working. That is a second axis, not a correction to the first,
 * and without it the deck says "idle" for half an hour of real work.
 *
 * The daemon's `SubagentTimelineTracker` is the source — it counts the
 * `SubagentStart`/`SubagentStop` hook pairs directly. It is deliberately NOT
 * derived from timeline rows: those are dropped by dedup and shed first by
 * eviction, so a timeline-derived count reads zero in exactly the fan-out case
 * it exists to describe.
 *
 * Children never become `SessionInfo` entries of their own. They are not
 * separately steerable, they would flood a deck sized for sessions, and a
 * device pressing one has nothing to press it with.
 */
export interface SubagentSummary {
  /** Children currently running (started, no stop seen). */
  active: number;
  /** Highest concurrent `active` since the last time it reached zero — the
   *  width of the current fan-out, which `active` alone loses as children
   *  drain one by one. */
  peak: number;
  /** Children finished in this wave (reset with `peak` when `active` hits 0). */
  completed: number;
  /** Epoch ms of the most recent child stop, if any. */
  lastCompletedAt?: number;
}

/**
 * Live cross-session coordination census for one session — the second axis
 * beside `subagents`, for work divided WITHOUT a SubagentStart: `claude -p`
 * workers spawned from a background Bash, peer sessions messaged over
 * SendMessage, and background processes the session is waiting on. Measured
 * 2026-09-06: a parent whose turn had closed read `idle` on every surface
 * while six spawned workers ran and a 22-minute background job it would be
 * re-invoked by was still going. Observed only — never inferred from shared
 * project membership. Emitted with explicit zeros once a session has ever had
 * a relation (retain-on-absent clients would otherwise latch the last count).
 */
export interface CoordinationSummary {
  /** Background processes started by this session still running (argv names its scratchpad). */
  backgroundJobs: number;
  /** Peer sessions spawned by this session whose process is still alive. */
  spawnedActive: number;
  /** Peer sessions spawned by this session that have ended. */
  spawnedCompleted: number;
  /** Cross-session messages received / sent in this session. */
  messagesIn: number;
  messagesOut: number;
  /** Name of the most recent peer messaged with, if the evidence carried one. */
  lastPeerName?: string;
  /** Epoch ms of the most recent relation observation. */
  lastRelationAt?: number;
}

export interface CiWaitStatus {
  kind: 'ci';
  provider: 'github-actions';
  phase: 'unknown' | 'queued' | 'running' | 'passed' | 'failed';
  agentWaiting: boolean;
  evidence: 'tool_input' | 'github';
  checks?: { total: number; passed: number; failed: number; pending: number };
  runUrl?: string;
  openedAt: number;
  repo?: string;
  ref?: string;
  pr?: number;
  runId?: number;
}

export interface SessionInfo {
  /** CI is a separate axis from agent state. Explicit null clears a prior wait. */
  waitingOn?: CiWaitStatus | null;
  /** Optional presentation hint; never identity, folding or command routing.
   * Absent retains the prior hint; explicit empty clears. Decks use it only
   * for same-project/agent collisions, preserving a short ID tag. Serial compact
   * projections may supply a complete device label instead (not a source hint). */
  displayName?: string;
  id: string;
  port: number;
  pid?: number;
  projectName: string;
  agentType?: AgentType;
  alive: boolean;
  state?: string;  // sibling's current state from /health query
  modelName?: string;  // sibling's current model from /health query
  /** The agent's own reasoning-effort word, verbatim (Claude `effort.level`,
   *  Codex `turn_context.effort`). An open set: each agent and model has its
   *  own levels, so surfaces render it as-is and never assume which one is the
   *  default. Absent means the agent has not reported one. */
  effortLevel?: string;
  /** The agent's own permission-mode word, verbatim — Claude `permission_mode`
   *  (default / acceptEdits / plan / auto / …), Codex `plan` or its
   *  `sandbox_policy.type`. Open set, rendered as-is; absent = not reported. */
  permissionMode?: string;
  startedAt?: string;  // ISO 8601 session start time
  weight?: number;  // explicit deck/tab sort override (integer in SESSION_WEIGHT_MIN..MAX, default 0); lower sorts first — see sortSessions
  currentTool?: string;
  groupSize?: number;
  foldedSessionIds?: string[];
  controlMode?: 'managed' | 'observed';
  cwd?: string;
  currentTask?: string;
  /** Daemon-synthesized "what is this agent doing right now" one-liner — a shared
   *  source so glance surfaces (XTeink X3 rows, TRMNL list) render the same text. */
  activity?: string;
  goal?: string;  // one-line gist of the session's purpose (first user prompt) — observed sessions
  contextPercent?: number;
  totalTokens?: number;
  question?: string;  // awaiting prompt question text (hook/observed sessions: from Notification message; managed PTY: parsed header)
  /** Supporting lines under `question` — the cwd it runs in, the policy warning
   *  that says WHY approval is required, the originating session key. Newline
   *  separated, ordered most-decisive-first, and additive: a surface with no
   *  room ignores it.
   *
   *  It exists because `question` alone is not a decision. An OpenClaw exec
   *  approval arrives with the reason attached ("strict inline-eval mode
   *  requires reviewer or explicit approval for sed inline program") and the
   *  daemon dropped it at the session-row boundary — so every deck asked the
   *  user to approve a benign-looking `sed -n` with no statement of what was
   *  being asked or why, and 7 of 8 real approvals on 2026-08-23 timed out
   *  unanswered. The text was never missing; it just had no field to ride in. */
  questionDetail?: string;
  /** Plain-language headline for a command approval ("Run inline Python code in
   *  BabelForge?"). Display only: `question` stays the echo a press must carry,
   *  because two different commands can share one summary. */
  questionSummary?: string;
  requestId?: string;  // present when a gated PreToolUse permission is pending device approval; devices render Allow/Deny + send permission_decision
  /** Observed sessions: a device requested a soft STOP (deny at the next tool call) — render "stopping…" instead of an active STOP. */
  stopRequested?: boolean;
  /** Observed sessions: deck prompts queued for delivery at the current turn's end (Stop-hook directive queue). */
  queuedDirectives?: number;
  /** On-demand review lifecycle for the REVIEW badge tile ('running' while the judge works). */
  reviewStatus?: 'running' | 'done' | 'error';
  /** Last review verdict (with reviewFindings) — devices render "risk: low · 2" on the REVIEW tile. */
  reviewRisk?: 'low' | 'medium' | 'high';
  reviewFindings?: number;
  /** Observed sessions: a device press on this session's `options` will reach
   *  the agent, so a deck may render them pressable instead of inert. True for
   *  either delivery rung — the daemon can type into the session's terminal/app
   *  host (`observed-inject.ts`, CLI daemon only), OR it is holding this
   *  session's AskUserQuestion PreToolUse open and will answer it with the
   *  device's choice (the ask-gate, available to both daemons including the
   *  sandboxed App Store one). Absent/false means neither: the prompt is
   *  display-only and the user must answer in their terminal. Emitted
   *  explicitly in BOTH polarities: a flag only ever sent when true latches
   *  one-way under retain-on-absent merging.
   *
   *  Note the ask-gate deliberately does NOT surface a `requestId` — that field
   *  makes devices render a binary Allow/Deny, which would collapse a 4-option
   *  question into a permission decision. Answers ride `select_option`. */
  liveAnswerable?: boolean;
  /** Opaque, per actionable question or approval. Presence opts this row into prompt_decision. */
  promptInstanceId?: string;
  /** Producer-verified compact-display delivery; false also covers truncated context. */
  controllerAnswerable?: boolean;
  /** User input/interrupt delivery exists for this compact session row. */
  controllerInput?: boolean;
  /** Planned dictation route for a hook-observed Claude session. */
  voiceInputRoute?: 'peer-first' | 'terminal' | 'turn-end';
  /** A single AskUserQuestion call may carry up to four question groups. The
   *  daemon presents them ONE AT A TIME (`question`/`options` above are the
   *  active group's projection) and advances as each is answered, so a device
   *  never has to flatten unrelated groups into one unsafe index space. These
   *  are present only while a multi-group prompt is pending, and let a surface
   *  render "Q 2/3". Absent ⇒ a single-question prompt. */
  askGroupIndex?: number;  // 0-based index of the group currently presented
  askGroupCount?: number;  // total groups in the pending AskUserQuestion call
  promptType?: 'yes_no' | 'yes_no_always' | 'multi_select' | 'diff_review';  // shape of the awaiting prompt (per-session, for inline approve/deny + option buttons on rich panels)
  options?: PromptOption[];  // per-session awaiting options (multi_select) — lets a 10-up panel render inline choices for any session, not just the focused one
  elapsedSec?: number;  // derived seconds since startedAt — devices without reliable NTP render elapsed without recomputing from a wall clock
  /** Live child-agent census — see SubagentSummary.
   *
   *  Emitted for every session that has EVER had a child, including once they
   *  all finish (`active: 0`). Absent means "no child was ever seen here", not
   *  "zero right now": clients merge retain-on-absent, so dropping the field
   *  when the last child exits would pin `8 running` on the row forever — the
   *  same one-way latch that `usageStale` hit twice. */
  subagents?: SubagentSummary;
  /** Active background work (shared/src/background-work.ts), separate from the
   * child-agent census. Explicit zero clears prior work; absent means the
   * producer has no snapshot. */
  backgroundTaskCount?: number;
  /** Background work that is still there but no longer counted as active: a
   * long-running process (dev server, monitor, idle teammate) past
   * `BACKGROUND_WORK_POLICY.standbyAfterMs`. Same emission rule as
   * `backgroundTaskCount`; an idle row with standby work stays idle. */
  backgroundStandbyCount?: number;
  /** Cross-session coordination census — see CoordinationSummary. Same
   *  emission rule as `subagents`: present with zeros once observed, absent
   *  only when this session has never had a relation. */
  coordination?: CoordinationSummary;
}

/** Separate integration presence; never a coding session or authority to execute. */
export interface DotDeckSnapshot {
  /** Active scoped MCP grant, not proof of Dot identity or global activity. Absent means unknown. */
  authorized?: boolean;
  configured: boolean;
  hosting: boolean;
  reportState: string | null;
  reportedAt: number | null;
  expiresAt: number | null;
  code?: number;
  validForMs?: number;
  appearance?: DotAppearance | null;
  relation?: DotSurfaceRelation | null;
}

// Local deck receipts are presentation only, never sessions or a control channel.
export interface DeckAssistant {
  id: 'muse' | 'pickle';
  phase: 'ready' | 'opening' | 'waiting' | 'answered' | 'blocked' | 'unknown' | 'error';
  /** 16 × 16 straight RGBA pixels. No URLs, executable content or file names. */
  portrait?: string;
  /** Optional 32 × 32 straight RGBA on private dashboards. Omit on compact links. */
  portrait2x?: string;
  /** 8 × 8 RGB332 for small displays. Zero is transparent. */
  tile?: string;
}

/**
 * Private, bounded observations. No titles, provider IDs, prompts, destinations
 * or authority to answer. The pair (id, revision) binds a key to one observation.
 * Consumers replace the entire snapshot on each sessions_list, including omission.
 */
export interface ExternalTask {
  id: string;
  provider: 'gemini' | 'claude-duet' | 'copilot-cli';
  state: 'watching' | 'working' | 'input_requested' | 'ended' | 'failed' | 'unknown';
  /** Milliseconds since the Unix epoch, increasing per id. */
  revision: number;
  canFocus: boolean;
  /** May open the extension's local command editor. Carries no send authority. */
  canCompose?: true;
}

export interface ExternalTaskSnapshot {
  version: 1;
  items: ExternalTask[];
}

export interface SessionsListEvent {
  externalTasks?: ExternalTaskSnapshot;
  assistants?: DeckAssistant[];
  type: 'sessions_list';
  sessions: SessionInfo[];
  /** Full snapshot: null clears Dot; absent from older daemons also clears it. */
  dot?: DotDeckSnapshot | null;
}

export interface TimelineEventMsg {
  type: 'timeline_event';
  entry: TimelineEntry;
  upsert?: boolean;
}

export interface TimelineHistoryMsg {
  type: 'timeline_history';
  entries: TimelineEntry[];
  /** Set when this history is a reply to `query_session_timeline` — scopes the
   *  entries to one session so reconnecting glance devices (XTeink X3) can fill a
   *  per-session Detail view on demand instead of waiting for live events. */
  sessionId?: string;
}

// ===== APME (Agent Performance Monitoring & Evaluation) =====

/** A single evaluation score on a completed run. */
export interface ApmeEvalRow {
  layer: 'deterministic' | 'llm_judge' | 'vibe' | 'turn_judge' | 'task_judge' | 'trajectory' | 'manual_review';
  metric: string;           // e.g. 'build_ok', 'tests_pass', 'intent', 'overall'
  score: number;            // 0.0 - 1.0
  rubricVer?: number;
  judgeModel?: string;
  createdAt: number;
}

/** A run that has finished evaluation. */
export interface ApmeRunSummary {
  runId: string;
  sessionId: string;
  agentType: AgentType;
  modelId?: string;
  projectName?: string;
  taskPrompt?: string;
  taskCategory?: string;
  outcome?: 'committed' | 'abandoned' | 'iterated' | 'ab_winner' | 'ab_loser' | 'interrupted' | 'exploratory' | 'pending';
  compositeScore?: number;
  startedAt: number;
  endedAt?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  exitCode?: number;
  overallScore?: number;    // cached aggregate of evals.overall
  evals: ApmeEvalRow[];
}

/** Bridge → clients — fires when a run completes evaluation (layer 1 or 2). */
export interface ApmeEvalEvent {
  type: 'apme_eval';
  run: ApmeRunSummary;
}

export interface ApmeModelScorecard {
  agentType: AgentType;
  modelId: string;
  /** Normalized endpoint provider, explicit null when unattributed. */
  provider: string | null;
  runs: number;
  avgOverall?: number;
  avgTestsPass?: number;
  totalCost?: number;
  costKnown: boolean;
  costPerQuality?: number;
}

/** Bridge → clients — scorecard refresh (broadcast after eval completes or on demand). */
export interface ApmeScorecardEvent {
  type: 'apme_scorecard';
  scorecards: ApmeModelScorecard[];
}

export interface ApmeRecommendation {
  modelId: string;
  agentType: AgentType;
  /** Normalized endpoint provider, explicit null when unattributed. */
  provider: string | null;
  expectedScore: number;    // 0-1
  /** Explicit null when the model has no trustworthy price source. */
  expectedCostUsd: number | null;
  confidence: number;       // 0-1
  rationale: string;
}

/** Bridge → clients — model recommendation for the next task (on-demand / context-aware). */
export interface ApmeRecommendationEvent {
  type: 'apme_recommendation';
  taskKind?: string;
  candidates: ApmeRecommendation[];
}

// ===== WiFi Provisioning (Bridge → ESP32 Serial) =====

export interface WifiProvisionMessage {
  type: 'wifi_provision';
  ssid: string;
  password: string;
  bridgeIp: string;
  bridgePort: number;
  authToken: string;
  /**
   * Id of exactly these credentials: HMAC-SHA256 keyed by `authToken` over
   * the SSID and password, 16 lowercase hex characters (rules:
   * `shared/src/esp32-wifi-provision.ts`). Absent when the daemon cannot form
   * one, and from daemons that predate it. Firmware stores it beside the
   * credentials and reports it back as {@link DeviceInfoMessage.wifiCredId};
   * a provision without one clears the board's stored id. Older firmware
   * ignores the unknown key.
   */
  credId?: string;
}

/**
 * Re-arm a board's pairing token over USB serial without touching its WiFi.
 *
 * `wifi_provision` is the first-setup message — it demands SSID + password and
 * on most boards joins the AP — which makes it the wrong tool for a board that
 * is already online but holding a credential the daemon no longer accepts.
 * That case stopped being hypothetical when discovery stopped carrying the
 * token (#145/#149): a board can be perfectly connected to WiFi and still be
 * closed 4001 on every dial, with serial as the only channel left to fix it.
 *
 * An absent `authToken` means "no information" and must never blank a working
 * credential — the board rejects the message instead.
 */
export interface AuthProvisionMessage {
  type: 'auth_provision';
  authToken: string;
  /** Optional endpoint refresh, applied only when both fields are present. */
  bridgeIp?: string;
  bridgePort?: number;
}

// ===== ESP32 Serial → Bridge =====

export interface DeviceInfoMessage {
  type: 'device_info';
  /** Stable product namespace; absent on legacy AgentDeck firmware. */
  productId?: string;
  productName?: string;
  surfaceProfile?: string;
  surfaceProtocol?: number;
  updateChannel?: string;
  sourceProvider?: string;
  // "86box" | "round_amoled" | "ips_35" | "ips_10" | "ttgo_t_display"
  // | "ulanzi_tc001" | "trmnl_75" | "t_embed" (wire strings — see esp32/src/net/protocol.cpp)
  // | "xteink_x3" | "xteink_x4" (external CrossPoint fork; see docs/esp32-client-contract.md)
  board: string;
  version: string;       // firmware version (FIRMWARE_VERSION — bumped rarely)
  buildHash?: string;    // git short-hash of the flashed source (GIT_SHA); "unknown" on non-git builds. Optional: pre-0.1.2 firmware omits it.
  buildEpoch?: number;   // unix seconds the firmware was compiled (BUILD_EPOCH)
  wifiConfigured: boolean;
  wifiConnected: boolean;
  /** True when firmware intentionally powered WiFi down because USB serial is primary. */
  wifiRadioParked?: boolean;
  /**
   * The {@link WifiProvisionMessage.credId} stored with this board's WiFi
   * credentials, or `""` when none is stored. Firmware that knows the field
   * always sends it, so absence means older firmware, and each daemon falls
   * back to its earlier rule (docs/esp32.md, "Which boards get a WiFi
   * provision"). It answers what `wifiConfigured` cannot: a parked
   * board reports `wifiConfigured: false` (its WiFi driver is off) while
   * holding these credentials, and a board that persists a provision reports
   * `true` while holding outdated ones. AgentDeck firmware sends it on the
   * serial copy of `device_info` only, and the daemon keeps it off `/devices`:
   * with the pairing token, it is an offline test for WiFi password guesses.
   */
  wifiCredId?: string;
  /** Board uptime in seconds at the moment the info frame was emitted. */
  uptimeSec?: number;
  /**
   * Internal (DMA-capable) heap diagnostics in KB. Added for the ips10, whose
   * ESP-Hosted WiFi glue asserts and reboots the board when an internal-heap
   * allocation fails (`pkt_rxbuff` / `copy_buff`) — the low-watermark trend
   * across successive device_info frames is what distinguishes a slow leak
   * from a burst. Absent on firmware that predates the field. The internal
   * reserve (internalReserveKb) is not counted in this or the next two.
   */
  freeHeapKb?: number;
  /**
   * Lowest internal-heap level since boot, in KB
   * (heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL)); since setup() on
   * a board that carved an internal reserve (internalReserveKb > 0). A 0 here
   * does not mean an allocation failed: on PSRAM boards a malloc that misses
   * internal RAM is retried in PSRAM. allocFailures answers that.
   */
  minFreeHeapKb?: number;
  /**
   * Largest CONTIGUOUS free internal DMA-capable block, in KB. The hosted SDIO
   * RX streaming mode allocates one buffer per coalesced burst, so this — not
   * total free — is what its allocation actually needs; fragmentation shows as
   * this value collapsing while freeHeapKb stays comfortable.
   */
  largestFreeBlockKb?: number;
  /**
   * Allocations that returned NULL since setup(), counted by ESP-IDF's
   * failed-allocation hook, which fires only after the last fallback has also
   * failed. 0 means counted and none; absent means firmware without the
   * counter. A deliberate attempt that has a fallback (an internal buffer
   * retried in PSRAM) counts too, so read it with the two fields below.
   */
  allocFailures?: number;
  /** Size in bytes of the most recent failed allocation; present when allocFailures > 0. */
  allocFailLastBytes?: number;
  /** MALLOC_CAP_* mask of the most recent failed allocation; present when allocFailures > 0. */
  allocFailLastCaps?: number;
  /**
   * Usable size, in KB, of the internal-RAM pool that malloc() cannot take
   * (firmware util/internal_reserve.h): the WiFi driver's internal buffers,
   * task stacks, DMA buffers and other allocations that must be internal fall
   * back on it once internal DRAM refuses them. Sent only by
   * firmware that asks for a pool (T-Embed so far); absent means none was
   * asked for. 0 means one was asked for and none could be carved (no PSRAM
   * found at boot).
   */
  internalReserveKb?: number;
  /** What is free in the pool now, in KB. Present when internalReserveKb > 0. */
  internalReserveFreeKb?: number;
  /**
   * The pool's low-water mark since setup(), in KB, tracked by ESP-IDF on
   * every allocation. Below internalReserveKb means something had to fall
   * back on it. Present when internalReserveKb > 0.
   */
  internalReserveMinKb?: number;
  /**
   * Heap census, in KB. Int = MALLOC_CAP_INTERNAL, Dma = INTERNAL|DMA, Psram =
   * SPIRAM. The internal figures leave the internal reserve pool out, like
   * freeHeapKb. Total is the size the heap manages (what static data left);
   * Min is the low-water mark since boot; Largest is the largest contiguous
   * free block. Sent by the ips10 and Waveshare P4 86 today; absent on other
   * boards and older firmware. The heapPsram fields are absent without PSRAM.
   */
  heapIntTotalKb?: number;
  heapIntFreeKb?: number;
  heapIntMinKb?: number;
  /**
   * Not sent: the query walks the internal heap with interrupts off and took up
   * to 1052 us on a Waveshare P4 86. It is in the [HeapMap] serial line.
   * Reserved, like heapPsramLargestKb.
   */
  heapIntLargestKb?: number;
  heapDmaFreeKb?: number;
  heapDmaMinKb?: number;
  heapDmaLargestKb?: number;
  heapPsramTotalKb?: number;
  heapPsramFreeKb?: number;
  /**
   * Not sent: a heap added after startup has a minimum of 0 for good
   * (heap_caps_add_region_with_caps), and Arduino adds PSRAM in initArduino().
   * Reserved for firmware that tracks it
   * (heap_caps_monitor_local_minimum_free_size_start).
   */
  heapPsramMinKb?: number;
  /**
   * Not sent yet: asking walks every PSRAM block with interrupts off, and that
   * has not been timed. Reserved so a later firmware needs no daemon change.
   */
  heapPsramLargestKb?: number;
  /**
   * allocFailures split by the capability mask of the request. A mask naming
   * several classes counts in each, so these need not sum to allocFailures.
   * Plain = none of INTERNAL/DMA/SPIRAM: on a PSRAM board, a malloc/new that
   * found no room anywhere.
   */
  allocFailInternal?: number;
  allocFailDma?: number;
  allocFailPsram?: number;
  allocFailPlain?: number;
  /** Board-held Codex window percentages; -1 means no window is displayed. */
  usageCodex5H?: number;
  usageCodex7D?: number;
  /** ESP-IDF reset reason as a stable diagnostic string, e.g. "brownout" or "panic". */
  resetReason?: string;
  /** Raw esp_reset_reason_t numeric code for cases not covered by resetReason. */
  resetReasonCode?: number;
  ip?: string;
  /**
   * WiFi signal strength in dBm (WiFi.RSSI()), emitted only while associated.
   * The one link-quality number a board can report about itself: without it a
   * weak radio is indistinguishable from a daemon-side fault (2026-09-26 round
   * AMOLED: 80% ping loss vs 0-15% on its neighbours). Absent on older firmware.
   */
  rssiDbm?: number;
  otaSupported?: boolean;
  otaSlotCount?: number;
  otaSlotSize?: number;
  otaFreeSketchSpace?: number;
  otaReason?: string;
  /** T-Display-S3-Pro: layout of the running render tree. */
  layout?: 'portrait' | 'landscape';
  /** T-Display-S3-Pro: persisted layout setting (`auto` follows the camera shield). */
  layoutSetting?: 'auto' | 'portrait' | 'landscape';
  /** Actual physical panel refreshes since boot; absent on non-e-ink/legacy firmware. */
  repaintCount?: number;
  /** Hard anti-ghost/full-waveform subset of repaintCount since boot. */
  fullRefreshCount?: number;
  /**
   * Peripheral capability advertisement (docs/esp32-companion-concepts.md
   * § Peripheral primitives) — what this board can sense/actuate beyond its
   * panel, e.g. "battery" | "nfc" | "ir_rx" | "ir_tx" | "subghz_rx" | "audio".
   * Absent on boards that predate the field.
   */
  capabilities?: string[];
  /** Battery state of charge 0-100 (boards with a fuel gauge, e.g. t_embed). */
  batteryPercent?: number;
  /** Measured cell voltage for charger-only boards without a fuel-gauge SOC. */
  batteryVoltageMv?: number;
  /** Charger reports active charging. */
  batteryCharging?: boolean;
  /** Charger reports external (USB) power good. */
  usbPowered?: boolean;
  /** Gauge-read failure diagnostic (Wire error code) when battery fields are absent. */
  batteryDiag?: number;
}

/**
 * Raw peripheral sensing primitive (device → daemon). One frame shape for
 * everything a peripheral-rich board senses; the daemon maps events to
 * existing commands via user config rather than the firmware growing bespoke
 * features. Kinds: "nfc_tag" (uid), "ir_rx" (protocol/code),
 * "subghz_rx" (freq/rssi/code).
 */
export interface PeripheralEventMessage {
  type: 'peripheral_event';
  /** Board wire string, e.g. "t_embed" — lets the daemon attribute the sensor. */
  board?: string;
  kind: 'nfc_tag' | 'ir_rx' | 'subghz_rx';
  /** NFC tag UID as uppercase hex, e.g. "04A1B2C3". */
  uid?: string;
  /** IR protocol name / raw code (hex string). */
  protocol?: string;
  code?: string;
  /** Sub-GHz capture metadata. */
  freq?: number;
  rssi?: number;
}

/**
 * Device-sourced voice capture. Over WebSocket the PCM travels as binary frames
 * between `voice_begin` and `voice_end`; over serial — which is line-delimited
 * JSON — the same PCM is base64-encoded inside `audio_chunk`, because raw
 * samples contain newlines and would tear the framing for every other reader of
 * that port. A board must not mix the two on one connection.
 */
export interface VoiceBeginMessage {
  type: 'voice_begin';
  board?: string;
  /** Capture rate in Hz (16000 in every shipping firmware). */
  sampleRate?: number;
  /** Session the utterance is aimed at — the one the knob was pointing at.
   *  May be device-truncated; the daemon restores it by unique prefix. */
  sessionId?: string;
}

export interface VoiceEndMessage {
  type: 'voice_end';
  board?: string;
}

/** Base64 PCM16LE fragment; serial transport only. */
export interface AudioChunkMessage {
  type: 'audio_chunk';
  d: string;
}

/**
 * The board buffered a whole utterance and failed to deliver it over
 * `POST /esp32/voice` (the HTTP path some boards prefer because their
 * live-streaming transports lose audio). Diagnostic only: without it the
 * failure reason exists solely on the board's serial console.
 */
export interface VoiceAbortMessage {
  type: 'voice_abort';
  /** e.g. "http_-1", "http_500". */
  reason?: string;
  /** PCM bytes the board tried to send. */
  total?: number;
}

/**
 * Device-sourced photo capture (T-Display-S3-Pro rear camera "show-and-tell").
 * Same transport split as voice: over WebSocket the JPEG travels as binary
 * frames between `photo_begin` and `photo_end`; over serial the same bytes
 * ride base64 inside `photo_chunk` lines. A board must not mix the two on one
 * connection, and must not interleave a photo with an open voice utterance.
 * The daemon assembles the JPEG, saves it, and routes a prompt referencing the
 * file path to the target session; it answers with a `photo_result` frame
 * (`{delivered, sessionId, bytes?, error?, via?, deliverReason?}`) on the same
 * transport, mirroring `voice_result`.
 */
export interface PhotoBeginMessage {
  type: 'photo_begin';
  board?: string;
  /** Only 'jpeg' ships today. */
  format?: string;
  width?: number;
  height?: number;
  /** Session the photo is aimed at — the strip's focus pick. May be
   *  device-truncated; the daemon restores it by unique prefix, and falls back
   *  to its own focused session when empty. */
  sessionId?: string;
}

export interface PhotoEndMessage {
  type: 'photo_end';
  board?: string;
  cancel?: boolean;
  /** Total JPEG bytes the board believes it sent (integrity cross-check). */
  bytes?: number;
}

/** Base64 JPEG fragment; serial transport only. */
export interface PhotoChunkMessage {
  type: 'photo_chunk';
  d: string;
}

export interface WifiProvisionAckMessage {
  type: 'wifi_provision_ack';
  success: boolean;
  /**
   * Whether the board joined the network (true) or only saved the credentials
   * for when it leaves USB (false). Absent from firmware that predates it,
   * whose `success` may mean either and whose `ip` may be an earlier join's.
   */
  joined?: boolean;
  ip?: string;           // the address it joined with; only when `joined`
  error?: string;        // reason on failure
  /**
   * The {@link WifiProvisionMessage.credId} of the provision this answers.
   * Absent from firmware that predates it and when that provision carried none.
   */
  credId?: string;
}

export interface AuthProvisionAckMessage {
  type: 'auth_provision_ack';
  success: boolean;
  /** True when the board was holding a different token before this message. */
  changed?: boolean;
  error?: string;
}

export interface WifiStatusMessage {
  type: 'wifi_status';
  connected: boolean;
  ssid?: string;
  ip?: string;
}

// ===== ESP32 WiFi OTA (Daemon → ESP32) =====

export interface Esp32OtaBeginEvent {
  type: 'esp32_ota_begin';
  otaId: string;
  size: number;
  md5: string;
}

export interface Esp32OtaChunkEvent {
  type: 'esp32_ota_chunk';
  otaId: string;
  seq: number;
  offset: number;
  data: string; // base64-encoded firmware bytes
}

export interface Esp32OtaEndEvent {
  type: 'esp32_ota_end';
  otaId: string;
}

export interface Esp32OtaAbortEvent {
  type: 'esp32_ota_abort';
  otaId: string;
}

/** Persisted ESP32 layout switch (Daemon → ESP32). `layout` is understood by
 *  the T-Display-S3-Pro, which stores it and restarts into portrait Pocket or
 *  the landscape Focus Strip (`auto` = portrait with a camera shield, else
 *  landscape). `landscape` is the legacy bool other LCD boards read. */
export interface SetOrientationEvent {
  type: 'set_orientation';
  layout?: 'auto' | 'portrait' | 'landscape';
  landscape?: boolean;
}

export interface Esp32OtaAckCommand {
  type: 'esp32_ota_ack';
  otaId: string;
  stage: 'begin' | 'chunk' | 'end' | 'abort';
  seq?: number;
  offset?: number;
  written?: number;
}

export interface Esp32OtaErrorCommand {
  type: 'esp32_ota_error';
  error: string;
  otaId?: string;
  stage?: string;
}

// ===== Card Feed Pull Sync (M6 — battery e-ink clients) =====
//
// HTTP pull counterpart to the WS live mode, for wake-sync-sleep clients
// (XTeink X3/X4 on battery). `GET /feed` returns the current card set;
// `POST /outbox` pushes decisions the device recorded while offline. Both are
// plain HTTP on the daemon port (9120) — no persistent socket, so a device can
// wake, sync, and deep-sleep in seconds. WS remains the docked live mode.
// Contract doc: docs/esp32-client-contract.md § Pull sync.

/**
 * Per-card offline-validity class. Decides what a *cached* card may do when
 * the daemon is unreachable (the fork's decision-card honesty rule):
 *
 * - `live` — must be answered against a live daemon (permission gates, PTY
 *   prompts). Cached copies grey out ("reconnect to act") and TTL-expire via
 *   `expiresAt`. An outbox decision for an expired live card is rejected, never
 *   silently applied.
 * - `day` — valid all day (M7 card modules: NUDGE / QUEST / INTERVAL / FORK).
 *   Decisions queue in the device outbox and apply on next sync. No daemon
 *   round trip is required at press time; the Node daemon's Autonomous Pocket
 *   engine currently emits NUDGE / QUEST cards in this class.
 * - `info` — read-only status (session rows, digests). Always valid to
 *   display; shows sync age; never gains buttons offline.
 */
export type CardActionClass = 'live' | 'day' | 'info';

// ===== Card modules (M7) — the non-session card producers =====
//
// M6 cards are all projections of a live session. A module card is authored by
// the daemon instead: a checkpoint, a digest, a nudge, a commitment. It carries
// its own body because there is no session row to render.
//
// The device grammar does not change: one screen, one question, at most four
// choices, one press. Slot 1 of the four front buttons is always **Later** and
// is supplied by the device, so a module binds at most three — `CARD_MAX_CHOICES`
// is that rule as a number, clamped at the daemon's build chokepoint so a
// device never has to decide what to do with a fifth.

/** Which daemon module authored a card. Session-derived cards carry none.
 *
 * - `thread` — work checkpoint: where each open thread stopped.
 * - `pulse`  — periodic digest of what happened.
 * - `nudge`  — a question the user agreed to be asked ("still on this?").
 * - `quest`  — a standing commitment tracked across days.
 *
 * `thread`/`pulse` are read-only (`info`); `nudge`/`quest` are the first `day`
 * class producers — answerable offline, queued in the device outbox. */
export type CardModuleId = 'thread' | 'pulse' | 'nudge' | 'quest' | 'dot';

/** Max choices a module card may bind (slot 1 is the device's own **Later**).
 *  Producers clamp; they never grow a fifth button. */
export const CARD_MAX_CHOICES = 3;
/** Max supporting lines under the question. The panel is small and the rule is
 *  one screen — a module that needs more is really two cards. */
export const CARD_MAX_CONTEXT_LINES = 4;

export interface CardChoice {
  /** Echoed back as the outbox decision's `choiceId`. Must be a stable
   *  meaning, never a position: a card answered from an hour-old cache has to
   *  select the same thing it displayed, even if the order has since changed. */
  id: string;
  /** Button label. The e-ink hint bar budgets by UTF-8 bytes, so CJK labels
   *  must stay short (see the device's card text caps). */
  label: string;
  /** Rendering hint only — it never affects routing. */
  intent?: 'affirm' | 'deny' | 'neutral';
}

/** Body of a module-authored card. */
export interface ModuleCard {
  module: CardModuleId;
  /** Card header — the module's own name in the device's voice ("THREAD"). */
  title: string;
  /** The one question or headline. */
  question: string;
  /** Supporting lines, at most `CARD_MAX_CONTEXT_LINES`. */
  context?: string[];
  /** At most `CARD_MAX_CHOICES`. Absent/empty = read-only card. */
  choices?: CardChoice[];
  /** The session this card is *about*, when it has one, so the device can
   *  offer Detail without inventing a link. */
  sessionId?: string;
}

/** One card in the pull feed. Exactly one body is present: `session` for the
 *  M6 session projections, `module` for an M7 module card. A client that
 *  predates modules skips bodies it doesn't recognise rather than rendering a
 *  blank card. */
export interface FeedCard {
  /** Stable id for outbox correlation — `session:<sessionId>` for
   *  session-derived cards, `module:<moduleId>:<key>` for module cards. */
  cardId: string;
  actionClass: CardActionClass;
  /** Epoch-ms after which a `live` card is no longer answerable. Absent on
   *  `day`/`info` cards. */
  expiresAt?: number;
  /** Session-derived card body (M6). */
  session?: SessionInfo;
  /** Module-authored card body (M7). */
  module?: ModuleCard;
}

// ===== Glance (sleep dashboard) — the away-from-desk feed content =====
//
// A battery client that wakes, syncs, and sleeps is not a live monitor: what
// its held frame should answer is "anything need me?", "how much AI budget is
// left?", "what was being worked on?", and "do I need an umbrella?". The
// glance block carries that daemon-authored summary alongside the cards. All
// strings are pre-trimmed by the daemon to the device byte caps (UTF-8 bytes,
// never code points) so the renderer only draws.
//
// Times inside the glance are ABSOLUTE ("HH:MM"), never relative ages — the
// frame persists on an unpowered panel, and only absolute times stay true
// without a repaint.

/** Today's next rain window, from hourly precipitation probability. Absent
 *  when no rain ≥ `GLANCE_RAIN_PROBABILITY_MIN` remains today. */
export interface GlanceRainWindow {
  /** Local "HH:MM" the window opens (first qualifying hour). */
  startHm: string;
  /** Local "HH:MM" the window closes. Absent = rest of the day. */
  endHm?: string;
  /** Peak probability inside the window, 0–100, when the provider supplies
   *  one. MET Norway's global forecast supplies precipitation amount instead. */
  probability?: number;
  /** Total forecast precipitation in the window, millimetres. */
  amountMm?: number;
}

/** One-day outlook (used for tomorrow). */
export interface GlanceDayWeather {
  /** Local calendar date (`YYYY-MM-DD`) when carried in the seven-day outlook. */
  date?: string;
  /** WMO weather interpretation code (Open-Meteo native). */
  code?: number;
  /** Short pre-rendered summary word ("Clear", "Rain", …). */
  summary?: string;
  minC?: number;
  maxC?: number;
  /** Max precipitation probability for the day, 0–100. */
  rainProbability?: number;
  /** Forecast precipitation total for the local day, millimetres. */
  precipitationMm?: number;
}

/** Attribution travels with cached weather because an offline Surface may show
 *  the snapshot days after it last saw the daemon. */
export interface GlanceWeatherSource {
  /** Stable provider id (`met-no`, `apple-weather`, `open-meteo`). */
  id: string;
  displayName: string;
  attributionText: string;
  attributionUrl: string;
  /** Provider-supplied marks. A capable color UI should prefer the variant
   *  matching its surface; constrained readers may expose attributionText. */
  markUrlDark?: string;
  markUrlLight?: string;
  /** True when AgentDeck mapped or derived the provider's source values. */
  modified: boolean;
}

export type GlanceWeatherCueKind =
  | 'precipitation.start'
  | 'snow.start'
  | 'temperature.high'
  | 'temperature.low';

/** A daemon-authored offline schedule entry. The reader persists it and does
 *  no meteorological inference of its own. All times are epoch-ms. */
export interface GlanceWeatherCue {
  /** Stable across refreshes while the same forecast event remains. */
  id: string;
  /** Bumps when timing or copy for this event changes. */
  revision: number;
  kind: GlanceWeatherCueKind;
  severity: 'info' | 'notice' | 'warning';
  /** Earliest time the cue may enter an ambient surface. */
  displayAt: number;
  /** Suggested attention time. Local permission and quiet-hours still win. */
  notifyAt?: number;
  startsAt: number;
  endsAt?: number;
  /** Never display or notify this cue after this instant. */
  expiresAt: number;
  /** Bounded daemon-authored copy for constrained clients. */
  title: string;
  detail?: string;
}

export interface GlanceWeather {
  /** Configured place label, verbatim (settings `weather.place`). */
  place?: string;
  /** Current temperature, °C (rounded by the daemon). */
  tempC?: number;
  /** WMO code for the current conditions. */
  code?: number;
  /** Short summary word for current conditions. */
  summary?: string;
  todayMinC?: number;
  todayMaxC?: number;
  /** Today's next rain window; absent = no rain expected today. */
  rain?: GlanceRainWindow;
  tomorrow?: GlanceDayWeather;
  /** Time the provider snapshot was normalized, epoch-ms. */
  issuedAt?: number;
  /** Last instant at which forecast-derived UI/cues remain valid. */
  validUntil?: number;
  /** IANA time-zone used to derive dates and display copy. */
  timeZone?: string;
  source?: GlanceWeatherSource;
  /** Bounded local-day outlook, today first, at most seven entries. */
  days?: GlanceDayWeather[];
  /** Bounded offline display/notification schedule. */
  cues?: GlanceWeatherCue[];
}

/** One provider quota row for the glance. Mirrors the wire-boolean rule:
 *  `stale` is emitted in both polarities by the daemon. */
export interface GlanceUsageRow {
  /** Stable provider key ("claude" | "codex" | …). */
  provider: string;
  /** Display label ("Claude", "Codex"). */
  label: string;
  /** Short-window (5h) used percent, 0–100 integer. */
  primaryPercent?: number;
  /** Local "HH:MM" the short window resets. */
  primaryResetHm?: string;
  /** Long-window (7d) used percent, 0–100 integer. */
  secondaryPercent?: number;
  /** Quota numbers are known-stale (token expired, fetch failing). */
  stale: boolean;
}

/** One of today's remaining calendar events (M9 stage 2). Times are the
 *  daemon's local "HH:MM" — absolute only, same honesty rule as the rest of
 *  the glance. `startHm` absent = all-day event. */
export interface GlanceEvent {
  startHm?: string;
  endHm?: string;
  /** Pre-trimmed to `GLANCE_EVENT_TITLE_MAX_BYTES` UTF-8 bytes. */
  title: string;
}

export interface CardFeedGlance {
  weather?: GlanceWeather;
  /** Provider quota rows, at most `GLANCE_MAX_USAGE_ROWS`. */
  usage?: GlanceUsageRow[];
  /** Work wrap-up lines ("AgentDeck · fixing OTA flash OOM · 14:02"), newest
   *  first, at most `GLANCE_MAX_WRAPUP_LINES`, each ≤ `GLANCE_LINE_MAX_BYTES`
   *  UTF-8 bytes. Pre-rendered by the daemon; devices draw them verbatim. */
  wrapup?: string[];
  /** Today's remaining schedule, all-day first then by start time, at most
   *  `GLANCE_MAX_EVENTS`. Config: settings.json `calendar: {ics}`
   *  (bridge/src/calendar.ts); no config → absent. */
  events?: GlanceEvent[];
}

export const GLANCE_MAX_WRAPUP_LINES = 4;
/** Claude, Codex and z.ai — a provider with no numbers gets no row, so the cap
 *  only bites when all three are live at once. */
export const GLANCE_MAX_USAGE_ROWS = 4;
export const GLANCE_MAX_EVENTS = 3;
/** Per-line UTF-8 byte budget (fits a 528px 1-bit panel row in KR16). */
export const GLANCE_LINE_MAX_BYTES = 64;
/** Event-title UTF-8 byte budget (leaves room for "HH:MM–HH:MM " on a row). */
export const GLANCE_EVENT_TITLE_MAX_BYTES = 48;
/** Hourly rain probability at or above this counts as a rain window. */
export const GLANCE_RAIN_PROBABILITY_MIN = 40;
export const GLANCE_MAX_WEATHER_DAYS = 7;
export const GLANCE_MAX_WEATHER_CUES = 8;

export interface SurfaceFirmwareAdvert {
  productId: string;
  board: string;
  updateChannel: string;
  size: number;
  md5: string;
}

/** Immutable, licensed offline course package advertised by a Surface
 * provider. The binary body is retrieved separately from `/learning/pack` so
 * an unchanged Card Feed stays small. */
export interface SurfaceLearningPackAdvert {
  id: string;
  version: number;
  format: number;
  size: number;
  md5: string;
  licenseSpdx: string;
}

/** Immutable OFL font bundle used by portable readers for automatic script
 * coverage. The binary body is retrieved separately from `/fonts/pack`. */
export interface SurfaceFontPackAdvert {
  id: string;
  version: number;
  format: number;
  size: number;
  md5: string;
  licenseSpdx: string;
}

export interface CardFeedResponse {
  type: 'card_feed';
  /** Contract revision — bump on breaking shape changes. */
  rev: 1;
  /** Daemon wall clock, epoch-ms. A drifty-RTC device re-anchors its clock
   *  estimate from this on every pull (the M5.5 "as of" age source). */
  serverTime: number;
  /** Daemon host-local "HH:MM" (same convention as timeline `localHm`) so an
   *  RTC-less client renders wall time without timezone math. */
  serverHm: string;
  /** Suggested seconds until the next pull — the daemon's half of the power
   *  ladder. Devices may clamp but should not poll faster than this while on
   *  battery. */
  nextPullSec: number;
  /** Content signature over `cards` + `glance` with volatile fields excluded
   *  (`expiresAt` churns every build). A device echoes this back as
   *  `GET /feed?sig=<deckSig>` on its next pull; when the daemon's current
   *  signature matches it answers `unchanged: true` with empty `cards` and no
   *  `glance` — the device keeps its cached deck, skips parse/persist, and
   *  re-sleeps immediately. Conditional pull is why an idle night costs a
   *  device almost nothing. */
  deckSig?: string;
  /** Present (true) only on the conditional-pull short-circuit response. */
  unchanged?: boolean;
  /** Sleep-dashboard summary. Omitted when `unchanged`. */
  glance?: CardFeedGlance;
  /** Exact pull-OTA namespace. Surface clients reject board-only adverts;
   * legacy clients may still receive the historical `{size,md5}` shape. */
  fw?: SurfaceFirmwareAdvert | { size: number; md5: string };
  /** Present on full and unchanged responses when the client negotiated
   * `learning.pack.update`. */
  learningPack?: SurfaceLearningPackAdvert;
  /** Present on full and unchanged responses when the client negotiated
   * `font.pack.update`. */
  fontPack?: SurfaceFontPackAdvert;
  cards: FeedCard[];
}

// `GET /feed` query parameters (a sleeping client's whole visit is this one
// bodyless request, so telemetry rides the query string):
//   sig  — deckSig echo for the conditional pull above.
//   surface=pocket-reader — omit live session projections; return only
//                           daemon-authored portable module cards.
//   batt — battery percent 0–100.   mv — battery millivolts.
//   rssi — WiFi RSSI dBm (negative).
// All optional; the daemon records them per-client (FeedPullTracker) as the
// only battery/link observability a wake-sync-sleep device has.

/** One decision recorded on-device, replayed via `POST /outbox`. The fields
 *  mirror the equivalent WS command so the daemon can route through the same
 *  dispatch path. */
export interface OutboxDecision {
  /** Feed card the decision answers. */
  cardId: string;
  /** Session the card was derived from (echo of `FeedCard.session.id`). */
  sessionId?: string;
  /** Permission gate correlation — required when action=`permission_decision`;
   *  the gate must still be pending or the decision is rejected as expired. */
  requestId?: string;
  action: 'permission_decision' | 'select_option' | 'respond' | 'send_prompt' | 'dismiss' | 'card_choice';
  /** action=card_choice — the `CardChoice.id` the user pressed on a module
   *  card. Routed back to the authoring module, which owns what it means.
   *  `later` is reserved as a device reading-state action: it suppresses that
   *  exact card without positive or negative learning feedback. */
  choiceId?: string;
  /** action=permission_decision */
  decision?: 'allow' | 'deny';
  /** action=select_option — wire option index. */
  index?: number;
  /** action=respond — option shortcut/value. */
  value?: string;
  /** action=send_prompt — prompt text. */
  text?: string;
  /** Prompt-content echo (the card's `question` at record time). The daemon
   *  refuses to apply an option decision when the session's *current* question
   *  no longer matches — an hour-old index must never press a different,
   *  newer prompt. */
  question?: string;
  /** Seconds elapsed on-device between recording and pushing. Drift-free age
   *  for validity checks — device epoch clocks are not trusted. */
  ageSec?: number;
}

export interface OutboxPushRequest {
  /** Device wire identity, e.g. "xteink_x4" — attribution/diagnostics. */
  board?: string;
  decisions: OutboxDecision[];
}

export type OutboxDecisionStatus = 'applied' | 'expired' | 'unknown_card' | 'rejected' | 'error';

/** Per-decision outcome. Order matches the request array. The device deletes
 *  every acknowledged decision from its outbox regardless of status — a
 *  rejection is terminal, not retryable. */
export interface OutboxDecisionResult {
  cardId: string;
  status: OutboxDecisionStatus;
  reason?: string;
}

export interface OutboxPushResponse {
  ok: boolean;
  results: OutboxDecisionResult[];
}

/** HTTP paths on the daemon port (BRIDGE_HTTP_PORT). */
export const CARD_FEED_PATH = '/feed';
export const CARD_OUTBOX_PATH = '/outbox';
export const LEARNING_PACK_PATH = '/learning/pack';
export const FONT_PACK_PATH = '/fonts/pack';
/**
 * Glance Frame (M8) — the daemon-rendered pixel form of the glance, for
 * clients that display rather than lay out. `GET /glance-frame?board=<id>`
 * (or `?w=&h=`) returns the frame as packed 1bpp rows (MSB-first, bit 1 =
 * white) with headers `X-Frame-Width`, `X-Frame-Height`, `X-Frame-Sig`;
 * `?format=png` returns the SAME dithered pixels as a PNG — the browser
 * preview is byte-for-byte what the panel will hold. `?sig=` echoes the last
 * applied frame sig; on a match the daemon answers 304 with no body (the
 * conditional-pull idea, one layer down). Same auth as the card-feed routes.
 * The device-side glance renderer remains the offline fallback.
 */
export const GLANCE_FRAME_PATH = '/glance-frame';
/** Pull cadence hints (`nextPullSec`): idle default vs. when any session is
 *  mid-turn / awaiting. Hourly idle matches what a drifty RTC can honour. */
export const CARD_FEED_IDLE_PULL_SEC = 3600;
export const CARD_FEED_ACTIVE_PULL_SEC = 900;

export type ESP32ToHostMessage =
  | DeviceInfoMessage
  | WifiProvisionAckMessage
  | AuthProvisionAckMessage
  | WifiStatusMessage
  | Esp32OtaAckCommand
  | Esp32OtaErrorCommand
  | PeripheralEventMessage
  | VoiceBeginMessage
  | VoiceEndMessage
  | AudioChunkMessage
  | VoiceAbortMessage
  | PhotoBeginMessage
  | PhotoEndMessage
  | PhotoChunkMessage;

/**
 * On-demand independent review lifecycle. Triggered by the REVIEW deck button
 * (ReviewRunCommand) — the daemon reviews the session's latest work with an
 * independent judge model (Node: working-tree diff; Swift: APME trajectory)
 * and reports risk findings. Needs no agent control, so it works for every
 * session type including observed codex.
 */
/** One value an agent offers for a session setting, in the agent's own words. */
export interface SessionSettingOption {
  /** The id the agent accepts back (OpenClaw thinking id, `provider/model`). */
  id: string;
  /** The agent's own display label when it gives one; render `id` otherwise. */
  label?: string;
}

/**
 * A session setting the deck can switch, as the agent itself describes it (#463).
 * Every value comes from the agent at request time — the deck never invents a
 * level, a list or a default, so an agent update cannot drift away from it.
 */
export interface SessionSetting {
  key: 'model' | 'effort';
  /** The value in effect now (an override or the inherited one). */
  current?: string;
  /** The agent's own default for this session/model; absent when it gives none. */
  default?: string;
  /** True when `current` is an explicit session override (clearing returns to `default`). */
  overridden?: boolean;
  options: SessionSettingOption[];
}

/**
 * Answer to `query_session_settings` / `set_session_setting`. Kept off
 * `sessions_list` on purpose: option lists are large and every board receives
 * that frame. `error` carries the agent's rejection (e.g. a level the model no
 * longer accepts); `settings` is then the freshest known state, possibly empty.
 */
export interface SessionSettingsEvent {
  type: 'session_settings';
  sessionId: string;
  /** Echoed request identity; clients ignore stale/uncorrelated responses. */
  requestId: string;
  /** Concrete Gateway conversation read or patched, never the virtual row id. */
  targetSessionKey?: string;
  settings: SessionSetting[];
  error?: string;
}

export interface ReviewStatusEvent {
  type: 'review_status';
  sessionId: string;
  status: 'running' | 'error';
  message?: string;
}

export interface ReviewResultEvent {
  type: 'review_result';
  sessionId: string;
  risk: 'low' | 'medium' | 'high';
  findings: number;
  summary: string;
  /** Local HTML report path (Node daemon writes + opens it in a browser). */
  reportPath?: string;
}

/** Additive public-protocol acknowledgement. Legacy WS clients never receive
 * or need this event. */
export interface SurfaceWelcomeEvent {
  type: 'surface_welcome';
  /** Negotiated major. Runtime v1 emits exactly `1`; modeled as a number here
   * so the cross-language generator does not collapse it into a Swift enum. */
  protocol: number;
  profile: string;
  capabilities: string[];
  serverVersion: string;
}

export type BridgeEvent =
  | StateUpdateEvent
  | PromptOptionsEvent
  | UsageEvent
  | ConnectionEvent
  | UserPromptEvent
  | VoiceStateEvent
  | VoiceAssistantStateEvent
  | WakeWordDetectedEvent
  | DisplayStateEvent
  | SessionsListEvent
  | EncoderStateEvent
  | DeckSlotMapEvent
  | ButtonStateEvent
  | TimelineEventMsg
  | TimelineHistoryMsg
  | ApmeEvalEvent
  | ApmeScorecardEvent
  | ApmeRecommendationEvent
  | ReviewStatusEvent
  | ReviewResultEvent
  | PromptDecisionResultEvent
  | SessionSettingsEvent
  | SurfaceWelcomeEvent
  | Esp32OtaBeginEvent
  | Esp32OtaChunkEvent
  | Esp32OtaEndEvent
  | Esp32OtaAbortEvent
  | SetOrientationEvent;

// ===== Plugin → Bridge (Commands) =====

export interface ResponseCommand {
  type: 'respond';
  value: string; // 'y' | 'n' | 'a' or option text
}

/** Scoped to the issuing daemon. Never route by focus or relay. */
export interface PromptDecisionCommand {
  type: 'prompt_decision';
  sessionId: string;
  promptInstanceId: string;
  decisionId: string;
  question: string;
  index: number;
}

export interface PromptDecisionResultEvent {
  type: 'prompt_decision_result';
  sessionId: string;
  promptInstanceId: string;
  decisionId: string;
  /** Recorded locally or submitted for asynchronous delivery. Neither confirms agent success. */
  status: 'recorded' | 'submitted' | 'expired' | 'rejected';
}

export interface SelectOptionCommand {
  type: 'select_option';
  index: number; // 0-based option index
  sessionId?: string; // route to a specific session's awaiting prompt; omitted ⇒ focused session (legacy)
  /** Echo of the question text the device was DISPLAYING when pressed. A
   *  multi-group AskUserQuestion advances to the next question as soon as one
   *  is answered, so an index pressed against the previous question would
   *  otherwise select the wrong option in the new one. The daemon drops a press
   *  whose echo no longer matches the active question and re-broadcasts so the
   *  device re-syncs. Optional: omitted ⇒ no guard (older clients, ESP32
   *  firmware) — never make this required. */
  question?: string;
}

export interface NavigateOptionCommand {
  type: 'navigate_option';
  direction: 'up' | 'down';
}

export interface SendPromptCommand {
  type: 'send_prompt';
  text: string;
}

export interface SwitchModeCommand {
  type: 'switch_mode';
  mode?: 'plan' | 'acceptEdits' | 'default';
}

export interface InterruptCommand {
  type: 'interrupt'; // Ctrl+C
}

export interface EscapeCommand {
  type: 'escape'; // Esc key — cancel prompt/selection
}

export interface VoiceCommand {
  type: 'voice';
  action: 'start' | 'stop' | 'cancel';
  /** Target session for daemon-side host push-to-talk (deck surfaces have no
   *  session of their own). Absent ⇒ the focused session, then the legacy
   *  session-bridge behavior when a bridge handles it directly. */
  sessionId?: string;
}

export interface QueryUsageCommand {
  type: 'query_usage';
}

/** Durable checkpoint receipt from the local native client, scoped to this socket. */
export interface DeviceSecurityAckCommand {
  type: 'device_security_ack';
  pid: number;
  nonce: string;
}
export interface DeviceSecurityRestoreCommand {
  type: 'device_security_restore';
  pid: number;
  nonce: string;
  transfer: string;
}

export interface DaemonCheckpointAckCommand {
  type: 'daemon_checkpoint_ack';
  checkpointId: string;
}

/** Request a session's recent timeline. The daemon replies (to the requester
 *  only) with a `timeline_history` carrying that session's entries. Lets a
 *  device that connects mid-session fill its per-session Detail view. */
export interface QuerySessionTimelineCommand {
  type: 'query_session_timeline';
  sessionId: string;
  /** Optional epoch-ms lower bound; omit for the full retained history. */
  since?: number;
}

export interface DiagCommand {
  type: 'diag';
  action: 'dump' | 'analyze';
}

export interface UtilityCommand {
  type: 'utility';
  action: 'adjust_volume' | 'toggle_mute' | 'adjust_brightness'
        | 'media_play_pause' | 'media_next' | 'media_prev';
  value?: number; // delta ticks (for adjust commands)
}

export interface SwitchAgentCommand {
  type: 'switch_agent';
  agent: 'openclaw' | 'claude-code';
}

export interface FocusSessionCommand {
  type: 'focus_session';
  sessionId: string;
}

export interface ClearSessionFocusCommand {
  type: 'clear_session_focus';
}

/** APME vibe check — user approves or rejects a completed run's output quality. */
export interface ApmeVibeFeedbackCommand {
  type: 'apme_vibe';
  runId: string;
  verdict: 'approve' | 'reject' | 'neutral';
  note?: string;
}

/** Ask bridge/daemon for model recommendation given a task context. */
export interface ApmeRecommendCommand {
  type: 'apme_recommend';
  taskKind?: string;
  budgetUsd?: number;
  latencyBudgetMs?: number;
  preferLocal?: boolean;
}

/**
 * Self-announcement from a rich UI client (Elgato Stream Deck plugin, a
 * future Android companion app, etc.) so the daemon can surface the
 * hardware under its rightful Downstream row instead of treating every
 * WS connection as an anonymous dashboard viewer. Sent once per connect,
 * immediately after the WebSocket opens. Daemon wipes the cached entry
 * when the WS connection closes.
 */
export interface ClientRegisterCommand {
  type: 'client_register';
  /** Short stable id — "streamdeck-plugin", "android-companion", etc. */
  clientType: string;
  /** Human-readable label for the surface (appears verbatim in diagnostics). */
  clientLabel?: string;
  /** Optional AgentDeck Surface Protocol offer. Its presence opts this socket
   * into bounded public negotiation; absence preserves the internal WS API. */
  surface?: {
    protocol: number;
    clientId: string;
    clientVersion: string;
    productId: string;
    profiles: Array<{ id: string; capabilities: string[] }>;
  };
  /** Physical device roster this client is driving, if any. */
  devices?: Array<{
    id: string;
    name: string;
    /** "streamdeck" | "streamdeckplus" | "streamdeckmini" | ... — free-form. */
    family?: string;
    columns?: number;
    rows?: number;
  }>;
  /** Private read-only advertisement from an authenticated local plugin. */
  assistants?: Array<DeckAssistant>;
}

/**
 * Session-scoped command — daemon forwards the inner command to the specified session's bridge.
 * Enables direct control of a specific session from any client (MenuBarExtra, Dashboard, etc.)
 */
export interface SessionCommand {
  type: 'session_command';
  sessionId: string;
  command: {
    type: string;
    [key: string]: unknown;
  };
}

/**
 * Trigger an independent on-demand review of a session's latest work (the
 * REVIEW deck button). Daemon-side eval with an independent judge model —
 * no agent control involved, so every session type qualifies. Results flow
 * back as review_status / review_result events plus SessionInfo badge fields.
 */
export interface ReviewRunCommand {
  type: 'review_run';
  sessionId: string;
}

/**
 * Device approval decision for a gated PreToolUse permission request (observed
 * sessions). The daemon holds the hook's HTTP response open keyed by
 * `requestId`; this command resolves it into a Claude Code permission decision.
 * See bridge/src/permission-resolver.ts.
 */
export interface PermissionDecisionCommand {
  type: 'permission_decision';
  requestId: string;
  decision: 'allow' | 'deny';
}

/** Ask the daemon which settings this session can switch (→ `session_settings`). */
export interface QuerySessionSettingsCommand {
  type: 'query_session_settings';
  sessionId: string;
  requestId: string;
}

/**
 * Switch a session setting to one of the agent-offered option ids. `null`
 * clears the override and returns to the agent's own default. Answered with a
 * fresh `session_settings` event (with `error` when the agent refused).
 */
export interface SetSessionSettingCommand {
  type: 'set_session_setting';
  sessionId: string;
  requestId: string;
  /** Echo the queried conversation. A changed active target refuses the write. */
  targetSessionKey: string;
  key: 'model' | 'effort';
  value: string | null;
}

export type PluginCommand =
  | ResponseCommand
  | SelectOptionCommand
  | NavigateOptionCommand
  | SendPromptCommand
  | SwitchModeCommand
  | InterruptCommand
  | EscapeCommand
  | VoiceCommand
  | QueryUsageCommand
  | DaemonCheckpointAckCommand
  | DeviceSecurityAckCommand
  | DeviceSecurityRestoreCommand
  | QuerySessionTimelineCommand
  | DiagCommand
  | UtilityCommand
  | SwitchAgentCommand
  | FocusSessionCommand
  | ClearSessionFocusCommand
  | SessionCommand
  | ClientRegisterCommand
  | ApmeVibeFeedbackCommand
  | ApmeRecommendCommand
  | PermissionDecisionCommand
  | ReviewRunCommand
  | PromptDecisionCommand
  | QuerySessionSettingsCommand
  | SetSessionSettingCommand
  | Esp32OtaAckCommand
  | Esp32OtaErrorCommand;

// ===== Hook Event Types =====

export interface HookEvent {
  event: string;
  data: Record<string, unknown>;
}

// ===== Constants =====

/** Events forwarded to display-only devices (Pixoo64) */
export const DISPLAY_FORWARDED_EVENTS = new Set([
  'state_update',
  'usage_update',
  'sessions_list',
  'connection',
  'display_state',
]);

/** Events forwarded to serial devices (ESP32) — display events + timeline */
export const SERIAL_FORWARDED_EVENTS = new Set([
  ...DISPLAY_FORWARDED_EVENTS,
  'timeline_event',
  'timeline_history',
  'set_orientation',
]);

export const BRIDGE_WS_PORT = 9120;
export const BRIDGE_HTTP_PORT = 9120; // Same port, different path
export const RECONNECT_INTERVAL_MS = 3000;
/** Plugin reconnect backoff ladder. Advances on each failed attempt, resets on `connected`. */
export const RECONNECT_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000];
export const STUCK_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes (PROCESSING hang)
/** Backstop for AWAITING_* states. Longer than STUCK_TIMEOUT_MS because a user
 *  can legitimately leave a permission/option/diff prompt unanswered for a
 *  while; this only fires when a managed PTY session never sees the recovery
 *  spinner/idle (parser miss) and no follow-up hook arrives. */
export const AWAITING_STUCK_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
export const WS_PING_INTERVAL_MS = 15_000;
export const WS_ACTIVITY_TIMEOUT_MS = 30_000;
/** Soft-stale threshold: shorter than WS_ACTIVITY_TIMEOUT_MS so a client can dim
 *  its last-known render (and flag it as stale) before the hard disconnect. The
 *  daemon pings every WS_PING_INTERVAL_MS, so this only trips when the daemon
 *  genuinely stops responding. Mirrors the 20s stale window in the TUI/Apple. */
export const WS_STALE_TIMEOUT_MS = 20_000;

/** Per authenticated WebSocket. Closing it discards all decision receipts. */
export const PROMPT_DECISION_HISTORY_LIMIT = 64;
