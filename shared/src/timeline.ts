import { firstTagContent, hasOrderedTerms, stripCodeFences } from './text-scanning.js';

/**
 * Shared timeline types and log parser for OpenClaw mode.
 * Used by both bridge (BridgeLogStream) and plugin (LogStream).
 */

export type TimelineEntryType =
  | 'tool_request' | 'tool_resolved' | 'chat_start' | 'chat_end'
  | 'chat_response' | 'error' | 'scheduled' | 'user_action'
  | 'model_call' | 'model_response' | 'memory_recall' | 'tool_exec'
  | 'eval_result'
  // Task hierarchy — emitted by APME collector when a task opens/closes.
  // A task spans one or more turns and represents an evaluable unit of work.
  | 'task_start' | 'task_end'
  // Mid-task completion milestone — the agent declared its todos all done
  // (TodoWrite-all-completed soft hint). Non-segmenting: the task stays open;
  // this row only makes the completion visible inside long tasks.
  | 'task_milestone';

// TaskBoundarySignal is defined in eval-schema.ts (single source of truth);
// imported below for use on TimelineEntry.boundarySignal.
import type { TaskBoundarySignal } from './eval-schema.js';
import { rawSessionId } from './session-utils.js';
export type { TaskBoundarySignal } from './eval-schema.js';

export interface TimelineEntry {
  ts: number;
  type: TimelineEntryType;
  raw: string;
  detail?: string;
  approvalId?: string;
  /** Claude hook tool invocation identity (distinct from an approval id). */
  toolUseId?: string;
  /** True for bounded per-tool rows produced from Claude Code hooks. */
  toolEvent?: boolean;
  /**
   * Approval lifecycle. `'abandoned'` is a NON-decision and is deliberately not
   * folded into `'denied'`: an approval that went away because its run was
   * cancelled, its turn ended, the Gateway link dropped, or it expired was never
   * refused by anyone. Both closures used to write `'denied'`, so a row reading
   * "the user said no" was byte-identical to "nobody was ever asked" — and the
   * measured traffic is overwhelmingly the second (7 of 8 OpenClaw approvals on
   * 2026-08-23 closed as `run cancelled`, waits of 75s–402s, while the deck was
   * showing a question nobody could read). The reason itself rides `raw`
   * ("Not approved · run cancelled"); this field is what a renderer branches on.
   */
  status?: 'pending' | 'approved' | 'denied' | 'abandoned';
  agentType?: string;
  projectName?: string;
  sessionId?: string;
  runId?: string;
  startedAt?: number;
  endedAt?: number;
  repeatCount?: number;
  automated?: boolean;
  /** APME task id. Set on task_start/task_end and on every turn entry inside the task scope. */
  taskId?: string;
  /**
   * Child-agent identity for subagent rows — the dispatch burst id on the
   * `tool_exec` row, the child's own id on its `tool_resolved` row.
   *
   * It exists because these rows are *structural*, not content: a fan-out of
   * eight children of the same `agent_type` produces eight byte-identical raw
   * strings in the same instant, and the 8-second exact-dedup below then keeps
   * one and drops seven. Parallelism was therefore unrepresentable — measured
   * on a real workflow session, 66 children with a peak of 8 concurrent left
   * zero start rows in the buffer. Keying off an id (as task rows already do)
   * is what lets identical-looking siblings coexist.
   */
  subagentId?: string;
  /** Only on task_end. Why the task closed. */
  boundarySignal?: TaskBoundarySignal;
  /**
   * Per-task evaluation result, attached when the task_judge resolves
   * (always AFTER the initial task_end emit — clients upsert the existing
   * row by (type='task_end', taskId) and merge these four fields).
   *
   *   - `taskScore`   : 0..1 composite (matches `tasks.composite_score`)
   *   - `taskOutcome` : terminal outcome string from `bridge/src/apme/outcome.ts`
   *     (`'committed' | 'abandoned' | 'iterated' | 'ab_winner' | 'ab_loser'
   *     | 'interrupted' | 'exploratory' | 'pending'`). UIs collapse into
   *     three visual classes — success / fail / partial / pending — and pick
   *     the badge color via design-system status tokens.
   *   - `taskCategory`: task_rollup category ('general' | 'conversation' | …)
   *   - `taskSummary` : one-line judge summary
   */
  taskScore?: number;
  taskOutcome?: string;
  taskCategory?: string;
  taskSummary?: string;
  /**
   * How the row's `raw` summary was produced. Lets clients decide whether
   * the detail pane is worth showing — when `'none'`, detail is just the
   * unfiltered response that the heuristic couldn't summarize, and showing
   * it duplicates content rather than adding value.
   *   - `'llm'`     : LLM-summarized (clean, short, distinct from detail)
   *   - `'heuristic'`: topic-hint extracted from response or prompt
   *   - `'none'`    : last-resort fallback (literal "Completed", bare tool name, etc.)
   *   - `'progress'`: non-terminal assistant status update (work still running)
   */
  summaryKind?: 'llm' | 'heuristic' | 'none' | 'progress';
}

/**
 * Extract a human-readable summary from a raw OpenClaw log message.
 * Strips JSON prefixes, key=value noise, and extracts error descriptions.
 */
function extractReadableMessage(message: string): string {
  let cleaned = message;

  // If entire message is a JSON object, extract error field
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed.error) cleaned = String(parsed.error);
      else cleaned = JSON.stringify(parsed).slice(0, 200);
    } catch { /* not valid JSON, continue with regex strip */ }
  }

  // Strip leading JSON object fragments: {"subsystem":"diagnostic"} ...
  cleaned = cleaned.replace(/^\{[^}]*\}\s*/, '');

  // Strip [subsystem] prefix: "[tools] read failed..." → "read failed..."
  const bracketMatch = cleaned.match(/^\[(\w+)\]\s*(.*)/);
  const contextTag = bracketMatch ? bracketMatch[1] : null;
  if (bracketMatch) cleaned = bracketMatch[2];

  // Extract error= quoted value if present: error="FailoverError: LLM request timed out."
  const errorMatch = cleaned.match(/error="([^"]+)"/);
  if (errorMatch) {
    // Also extract lane/context if available
    const laneMatch = cleaned.match(/lane=(\S+)/);
    const lane = laneMatch ? `[${laneMatch[1]}] ` : (contextTag ? `[${contextTag}] ` : '');
    cleaned = `${lane}${errorMatch[1]}`;
  } else {
    // For ENOENT/file errors: extract the file path and simplify
    const enoentAt = cleaned.indexOf('ENOENT:');
    const enoentMatch = enoentAt < 0 ? null : cleaned.slice(enoentAt + 7).split(/[\r\n\u2028\u2029]/, 1)[0].match(/['"]([^'"]+)['"]/);
    if (enoentMatch) {
      const filePath = enoentMatch[1];
      // Show just filename or last 2 path components
      const shortPath = filePath.split('/').slice(-2).join('/');
      cleaned = `파일 없음: ${shortPath}`;
    } else {
      // Strip key=value pairs that are noise (conn=..., durationMs=...)
      cleaned = cleaned
        .replace(/\b(conn|durationMs|stateVersion|seq)=\S+/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
  }

  // Truncate
  if (cleaned.length > 500) cleaned = cleaned.slice(0, 497) + '...';
  return cleaned || message.slice(0, 500);
}

/**
 * Prepare a chat-response body for storage as `entry.detail` while keeping
 * markdown intact. Use this on chat_response / chat_end emit paths so the
 * client renderer can apply heading / bullet / table / inline span styles —
 * `cleanDetailText` would have stripped all of that before it ever reached
 * the dashboard.
 *
 * Filters and caps:
 *   - System JSON blobs (`{"connectionId": ...}` etc.) → empty
 *   - Error JSON (`{"error": ...}`) → the error string
 *   - Other JSON object → compact stringified form (200 char cap)
 *   - Otherwise → original text with 3+ blank lines collapsed to 2, trimmed
 *
 * Markdown markers (`**`, `##`, `|`, `` ` ``, `[text](url)`, etc.) are
 * preserved verbatim so the client `parseTimelineMarkdown` /
 * `parseInlineSpans` can do their job.
 */
export function prepareMarkdownDetail(text: string): string {
  if (!text) return text;
  if (typeof text !== 'string') return '';

  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed.connectionId || parsed.stateVersion || parsed.seq) return '';
      if (parsed.error) return String(parsed.error);
      return JSON.stringify(parsed).slice(0, 200);
    } catch { /* not valid JSON, fall through */ }
  }

  // Preserve markdown — only collapse runs of blank lines + trim ends.
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Clean detail text — strip markdown artifacts, JSON blobs, and system noise.
 * Applied to timeline entry `detail` fields before storage on **non-chat**
 * paths (tool errors, system log lines). Chat response detail should go
 * through `prepareMarkdownDetail` instead so the dashboard can render the
 * markdown.
 */
export function cleanDetailText(text: string): string {
  if (!text) return text;
  if (typeof text !== 'string') return '';

  // If entire text is a JSON object, extract readable message
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      // System JSON blobs (connectionId, status codes, etc.) → filter
      if (parsed.connectionId || parsed.stateVersion || parsed.seq) return '';
      if (parsed.error) return String(parsed.error);
      // Other JSON → compact readable form
      return JSON.stringify(parsed).slice(0, 200);
    } catch { /* not valid JSON, continue */ }
  }

  let cleaned = text;

  // Strip code fences: ```lang\n...\n``` → contents
  cleaned = stripCodeFences(cleaned);

  // Strip bold: **text** → text
  cleaned = cleaned.replace(/\*\*([^*]+)\*\*/g, '$1');
  // Strip italic: *text* or _text_ (but not __dunder__)
  cleaned = cleaned.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1');

  // Strip headings: ## heading → heading
  cleaned = cleaned.replace(/^#{1,6}\s+/gm, '');

  // Strip blockquotes: > text → text
  cleaned = cleaned.replace(/^>\s+/gm, '');

  // Strip markdown links: [text](url) → text
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Strip list markers: - item or * item → item (only at line start)
  cleaned = cleaned.replace(/^[-*]\s+/gm, '');

  // Strip inline code backticks: `code` → code
  cleaned = cleaned.replace(/`([^`]+)`/g, '$1');

  // Collapse multiple blank lines
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  return cleaned.trim();
}

/**
 * Strip inline markdown from raw text (lightweight version of cleanDetailText).
 * Handles: **bold**, # heading, `code`, [text](url).
 */
export function cleanRawText(text: string): string {
  if (!text) return text;
  if (typeof text !== 'string') return '';
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

/**
 * Remove NOP/NOOP markers from text.
 * Applied to both raw and detail fields.
 */
export function cleanNopMarkers(text: string): string {
  if (!text) return text;
  return text
    .replace(/\bN[Oo][Oo]?[Pp]\b\s*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function isAssistantProgressUpdate(text?: string): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const head = trimmed.slice(0, 800);
  const lower = head.toLowerCase();

  const explicitProgress =
    /\b(still|currently|continues? to|is|are)\s+(running|building|installing|executing|processing|waiting)\b/.test(lower) ||
    /\b(still running|still building|build is running|is still running|are still running)\b/.test(lower) ||
    /\b(waiting for|wait until|once (?:the )?.*(?:finishes|completes|arrives)|continue once|will continue once|i.ll continue once)\b/.test(lower) ||
    /\b(no interim lines|buffers? output until completion|tail buffers output)\b/.test(lower) ||
    /(아직|계속)\s*(실행|진행|빌드|설치)\s*중/.test(head) ||
    /(완료|끝나|도착)면\s*(계속|이어)/.test(head) ||
    /(기다리는 중|대기 중)/.test(head);

  if (!explicitProgress) return false;

  const startsAsFinal = /^(done|completed|complete|fixed|merged|verified|all done)\b/i.test(trimmed) ||
    /^(완료|수정 완료|검증 완료|반영 완료|머지 완료)/.test(trimmed);
  return !startsAsFinal;
}

export function detailHasRealSignal(detail?: string): boolean {
  if (!detail) return false;
  for (const line of detail.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.toLowerCase().startsWith('status:')) return true;
  }
  return false;
}

export function isOpenClawPlaceholderRaw(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  return normalized === 'tool' || normalized.startsWith('tool \u00b7 ');
}

/**
 * A user prompt that invokes a slash command ("/merge", "/session-end args").
 *
 * Two wire shapes reach the daemons' UserPromptSubmit paths:
 *   1. Plain text — the user's literal keystrokes: "/merge --squash"
 *   2. Claude Code's command XML envelope (what the transcript records and
 *      some hook versions forward):
 *        <command-message>merge</command-message>
 *        <command-name>/merge</command-name>
 *        <command-args>--squash</command-args>
 *
 * `parseSlashCommandPrompt` recognizes both and returns the normalized
 * invocation, so emit paths can store a clean "/merge --squash" row and
 * renderers can style command turns distinctly (terminal glyph instead of a
 * chat bubble). Returns null for ordinary prompts — including absolute paths
 * ("/Users/x/file" never matches because path segments contain further "/").
 *
 * Mirror: TimelineStripView.swift `timelineSlashCommand` must match.
 */
export interface SlashCommandInvocation {
  /** Command including the leading slash, e.g. "/merge". */
  command: string;
  /** Argument string after the command, if any. */
  args?: string;
}

export function parseSlashCommandPrompt(text?: string): SlashCommandInvocation | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Shape 2: command XML envelope.
  if (trimmed.includes('<command-name>')) {
    const name = /<command-name>\s*(\/?[A-Za-z][\w:-]*)\s*<\/command-name>/.exec(trimmed)?.[1];
    if (!name) return null;
    const args = firstTagContent(trimmed, '<command-args>', '</command-args>')?.trim();
    return {
      command: name.startsWith('/') ? name : `/${name}`,
      ...(args ? { args } : {}),
    };
  }

  // Shape 1: plain "/command [args...]" — the command token must be the whole
  // first word (a "/" inside the token means it's a filesystem path, not a
  // command).
  const m = /^\/([A-Za-z][\w:-]*)/.exec(trimmed);
  if (!m) return null;
  const rest = trimmed.slice(m[0].length);
  if (rest && !/^\s/.test(rest)) return null;
  const args = rest.trim();
  return { command: `/${m[1]}`, ...(args ? { args } : {}) };
}

const QUESTION_REPLY_OPEN = '<send_user_message_question_reply>';
const QUESTION_REPLY_CLOSE = '</send_user_message_question_reply>';

/** The user's own words from a Codex question-reply envelope: its JSON rows
 *  carry the question, an internal call id and the typed `answer`. Returns
 *  null when the text is not that envelope or holds no readable answer, so an
 *  unreadable envelope is shown as it arrived rather than as an empty turn.
 *  Plain string tests, not a pattern: the text is whatever an agent sent. */
export function questionReplyAnswers(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(QUESTION_REPLY_OPEN) || !trimmed.endsWith(QUESTION_REPLY_CLOSE) ||
      trimmed.length < QUESTION_REPLY_OPEN.length + QUESTION_REPLY_CLOSE.length) return null;
  const body = trimmed.slice(QUESTION_REPLY_OPEN.length, trimmed.length - QUESTION_REPLY_CLOSE.length);
  if (body.includes(QUESTION_REPLY_CLOSE)) return null;
  let rows: unknown;
  try { rows = JSON.parse(body); } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const answers = rows
    .map(row => (row && typeof row === 'object' && typeof (row as { answer?: unknown }).answer === 'string'
      ? (row as { answer: string }).answer.trim() : ''))
    .filter(Boolean);
  return answers.length ? answers.join('\n') : null;
}

/** Normalize a prompt for timeline display: command XML envelopes collapse to
 *  their "/name args" form and a question-reply envelope to the answer the
 *  user typed; everything else passes through unchanged. */
export function normalizeCommandPrompt(text: string): string {
  const answers = questionReplyAnswers(text);
  if (answers !== null) return answers;
  if (!text.includes('<command-name>')) return text;
  const cmd = parseSlashCommandPrompt(text);
  if (!cmd) return text;
  return cmd.args ? `${cmd.command} ${cmd.args}` : cmd.command;
}

export function isTaskNotificationChatStart(entry: TimelineEntry): boolean {
  if (entry.type !== 'chat_start') return false;
  const raw = entry.raw.trim().toLowerCase();
  const detail = entry.detail?.trim().toLowerCase() ?? '';
  return raw.startsWith('<task-notification>') || detail.startsWith('<task-notification>');
}

function hasOpenClawNotificationFailureSignal(text: string): boolean {
  return /\b(line|notification|userid|target id|target issue)\b/i.test(text) &&
    /\b(fail(?:ed|ure)?|missing|unconfigured|notified|needed|pending)\b/i.test(text) ||
    hasOrderedTerms(text, /LINE|알림|userId|사용자 ID|대상 ID/i, /실패|미등록|미설정|구성되지|필요|대기/i);
}

export function isOpenClawLowSignalResponse(entry: TimelineEntry): boolean {
  if (entry.agentType !== 'openclaw') return false;
  const isResponse = entry.type === 'chat_response' || entry.type === 'model_response';
  const isAutomatedStart = entry.type === 'chat_start' && entry.automated === true;
  if (!isResponse && !isAutomatedStart) return false;
  const text = `${entry.raw}\n${entry.detail ?? ''}`.trim();
  if (!text) return false;
  if (hasOpenClawNotificationFailureSignal(text)) return false;

  const lower = text.toLowerCase();
  const hasNoReply = /\bno_reply\b/.test(lower);
  const looksLikePolling =
    /\bstill translating\b/.test(lower) ||
    /\btranslation still in progress\b/.test(lower) ||
    /\bnot all .*?(terminal|published|failed|complete|completed)\b/.test(lower) ||
    /\b(in progress|still active|no action needed|nothing to notify yet)\b/.test(lower) ||
    /\bcron job (?:stays|retained|active)\b/.test(lower) ||
    /\bpipeline still active\b/.test(lower) ||
    hasOrderedTerms(text, /아직|여전히|계속/, /(?:번역|진행)\s*중/) ||
    /알릴 필요 없음|수행할 작업이 없음|대기합니다/.test(text);

  if (isAutomatedStart) return looksLikePolling;
  return looksLikePolling && (hasNoReply || /no action needed|nothing to notify yet|알릴 필요 없음/.test(lower));
}

export function isOpenClawCronPrompt(text?: string): boolean {
  return !!text && text.trimStart().startsWith('[cron:');
}

export function summarizeOpenClawCronPrompt(text?: string): string {
  if (!text) return '자동 작업';
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('[cron:')) return '자동 작업';
  const end = trimmed.indexOf(']', 6);
  if (end < 0) return '자동 작업';
  const header = trimmed.slice(6, end);
  // Locate the separator once: overlapping whitespace/label repetitions let
  // a malformed header make the previous regexp retry quadratically (#314).
  const separator = header.search(/\s/);
  if (separator <= 0) return '자동 작업';
  const job = header.slice(separator)
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!job) return '자동 작업';
  const capped = job.length > 64 ? `${job.slice(0, 61)}...` : job;
  return `자동 작업 \u00b7 ${capped}`;
}

/**
 * Agents whose OBSERVED per-tool rows are kept out of the user-facing timeline.
 *
 * A list rather than an inline chain because it is mirrored on four surfaces
 * (Swift `TimelineStripView`, Kotlin `TimelineDisplay`, and the device
 * renderers) and the chain drifted: Kiro was added here and to nothing else, so
 * a Kiro turn drowned its own prompt/response rows on iOS/macOS and Android
 * while reading clean on the deck. Generated outward by
 * `pnpm generate-observed-agent-rules` (vitest drift gate).
 *
 * Claude is deliberately absent: its tool rows are the managed-session signal
 * the strip is built around.
 */
export const TOOL_EXEC_SUPPRESSED_AGENTS = [
  'codex-cli', 'codex-app', 'opencode', 'antigravity', 'kiro-cli', 'kiro-ide', 'hermes',
] as const;

/** True when this agent's observed `tool_exec` rows must not be persisted. */
export function isToolExecSuppressedAgent(agentType: string | undefined): boolean {
  return (TOOL_EXEC_SUPPRESSED_AGENTS as readonly string[]).includes(agentType ?? '');
}

export function shouldDropLowSignalTimelineEntry(entry: TimelineEntry): boolean {
  if (isTaskNotificationChatStart(entry)) return true;
  if (isOpenClawLowSignalResponse(entry)) return true;

  const lowSignalTypes = new Set<TimelineEntryType>(['tool_exec', 'tool_request', 'tool_resolved']);
  if (!lowSignalTypes.has(entry.type)) return false;
  // Subagent lifecycle is already coalesced to one start + one completion.
  // It is not the per-tool firehose the observed-agent filter targets.
  if (entry.type === 'tool_exec' && entry.raw.trimStart().startsWith('Subagent ')) {
    return false;
  }
  // Observed-agent tool hooks are extremely high volume (Bash/MCP/read/
  // todowrite start+complete for every internal action). Keep them available
  // to APME ingestion, but do not persist them into the bounded user-facing
  // timeline buffer — otherwise a tool-heavy observed turn drowns its own
  // prompt/response rows (OpenCode had no suppression and flooded the strip
  // with one row per tool while Claude/Codex read clean). Antigravity is
  // included forward-compat: `classifyObservedHookEvent` already accepts
  // `antigravity_*` hooks, so if an AGY observer producer lands its tool rows
  // must not flood the strip either.
  if (isToolExecSuppressedAgent(entry.agentType) && entry.type === 'tool_exec') {
    return true;
  }
  if (detailHasRealSignal(entry.detail)) return false;

  const raw = entry.raw.trim().toLowerCase();
  if ((entry.agentType === 'codex-cli' || entry.agentType === 'codex-app') && entry.sessionId === 'codex:otel-active') {
    return new Set(['tool', 'tool completed', 'unknown', 'unknown completed', 'exec', 'exec completed']).has(raw);
  }
  if (entry.agentType === 'openclaw') {
    return isOpenClawPlaceholderRaw(raw);
  }
  return false;
}

export function normalizeTimelineEntryForStorage(entry: TimelineEntry): TimelineEntry | null {
  if (shouldDropLowSignalTimelineEntry(entry)) return null;

  if (
    entry.agentType === 'openclaw' &&
    entry.type === 'model_call' &&
    (entry.automated || isOpenClawCronPrompt(entry.raw) || isOpenClawCronPrompt(entry.detail)) &&
    (isOpenClawCronPrompt(entry.raw) || isOpenClawCronPrompt(entry.detail))
  ) {
    const source = isOpenClawCronPrompt(entry.raw) ? entry.raw : entry.detail;
    return {
      ...entry,
      raw: summarizeOpenClawCronPrompt(source),
      detail: undefined,
      automated: true,
      summaryKind: entry.summaryKind ?? 'heuristic',
    };
  }

  return entry;
}

/**
 * Extract the semantic core of a timeline entry for dedup comparison.
 * For chat_end: strip duration/tool suffix (everything after first ' · ').
 * For chat_start: use full raw text.
 */
export function extractSemanticCore(raw: string, type: TimelineEntryType): string {
  if (type === 'chat_end') {
    const sepIdx = raw.indexOf(' \u00b7 ');
    return sepIdx >= 0 ? raw.slice(0, sepIdx).trim() : raw.trim();
  }
  return raw.trim();
}

/**
 * Normalize a semantic core for fuzzy comparison.
 * Extracts sorted unique keywords, stripping punctuation and common suffixes.
 * "WhatsApp 연결 상태 확인 완료, 정상 작동" → "whatsapp 연결 상태 완료 작동 정상 확인"
 */
function normalizeCore(core: string): string {
  return core
    .toLowerCase()
    .replace(/[.,!?·✓✅:…""''`\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract a keyword bag from text for similarity comparison.
 * Strips Korean verb/adjective endings and common fillers.
 */
function extractKeywords(text: string): Set<string> {
  const normalized = normalizeCore(text);
  const words = normalized.split(' ').filter(w => w.length >= 2);

  // Strip common Korean verbal endings for stemming
  const stemmed = words.map(w =>
    w.replace(/(하겠습니다|합니다|합니다|한다|시작|완료|중|확인됨|됨|했습니다)$/, '')
     .replace(/(을|를|이|가|의|에|에서|으로|로|는|은|도|만|까지)$/, '')
  ).filter(w => w.length >= 2);

  // Remove common filler words
  const fillers = new Set(['시작', '완료', '중', '및', '조치', '불필요', '정상', 'completed', 'prompt', 'sent', 'noop', 'nop']);
  return new Set(stemmed.filter(w => !fillers.has(w)));
}

/**
 * Check if two semantic cores are similar enough to be considered duplicates.
 * Uses keyword overlap — if 60%+ of smaller keyword set overlaps, it's a dupe.
 */
function isSimilarCore(a: string, b: string): boolean {
  const na = normalizeCore(a);
  const nb = normalizeCore(b);
  if (na === nb) return true;

  // Keyword-based similarity
  const ka = extractKeywords(a);
  const kb = extractKeywords(b);
  if (ka.size === 0 || kb.size === 0) return false;

  const smaller = ka.size <= kb.size ? ka : kb;
  const larger = ka.size > kb.size ? ka : kb;
  let overlap = 0;
  for (const w of smaller) {
    if (larger.has(w)) overlap++;
  }

  // 60% overlap of the smaller set → similar
  return overlap >= smaller.size * 0.6 && overlap >= 2;
}

/**
 * Check if an entry is repetitive compared to recent entries.
 * Returns the index of the matching entry in recentEntries, or -1 if not repetitive.
 */
export function isRepetitiveEntry(
  entry: TimelineEntry,
  recentEntries: readonly TimelineEntry[],
  windowMs = 3_600_000,
): number {
  if (
    entry.type !== 'chat_end' &&
    entry.type !== 'chat_start' &&
    entry.type !== 'error' &&
    entry.type !== 'chat_response'
  ) {
    return -1;
  }

  // Automated entries (cron/channel-initiated): 8h window, any automated pair is a dupe
  const effectiveWindowMs = entry.automated ? 8 * 3_600_000 : windowMs;

  const core = extractSemanticCore(entry.raw, entry.type);
  if (!core) return -1;

  for (let i = recentEntries.length - 1; i >= 0; i--) {
    const e = recentEntries[i];
    if (entry.ts - e.ts > effectiveWindowMs) break;
    if (e.type !== entry.type) continue;
    // Never merge across sessions. Turn rows are structural (a chat_end pairs
    // with ITS session's chat_start); merging session B's "Interrupted"/
    // "Completed" close into session A's row moves the close out of B — and
    // the merge path reassigns sessionId, stealing A's close too. Only applies
    // when both sides carry a sessionId (legacy unattributed rows keep the
    // old behavior).
    if (entry.sessionId && e.sessionId && entry.sessionId !== e.sessionId) continue;
    // Distinct anchored turn-closes belong to distinct turns; merging them steals
    // the earlier turn's completion and reopens its spinner.
    if (entry.type === 'chat_end' && !entry.automated
      && entry.startedAt != null && e.startedAt != null && entry.startedAt !== e.startedAt) {
      continue;
    }

    // Automated entries: content-agnostic dedup (any two automated chats collapse).
    // NOT for `error` rows. That rule exists to stop cron chatter from flooding
    // the strip, and it merges on the flag alone — so with an 8 h window two
    // automated turns that failed for completely different reasons would
    // collapse into one row wearing the newer message. A failure's whole value
    // IS its content; errors still dedup by similarity below, which keeps a
    // genuinely recurring failure at one row with a repeatCount.
    if (entry.automated && e.automated && entry.type !== 'error') return i;

    const eCore = extractSemanticCore(e.raw, e.type);
    if (isSimilarCore(core, eCore)) return i;
  }
  return -1;
}

/**
 * Shared dedup pipeline for timeline stores.
 * Cleans text, checks exact dedup (8s), and repetitive dedup (1h).
 * Returns: 'skip' (duplicate), 'merge' + index (repetitive), or 'add' (new).
 *
 * Window rationale: lifecycle and durable-log producers can report the same
 * completion several seconds apart. Eight seconds covers that reconciliation
 * race without merging genuinely separate turns.
 */
export type DeduplicateResult =
  | { action: 'skip' }
  | { action: 'merge'; index: number; removeChatStartIndex?: number }
  | { action: 'add'; entry: TimelineEntry };

export function deduplicateEntry(
  entry: TimelineEntry,
  entries: readonly TimelineEntry[],
): DeduplicateResult {
  // 1. Clean text artifacts
  if (entry.raw) entry = { ...entry, raw: cleanNopMarkers(cleanRawText(entry.raw)) };
  if (entry.detail) entry = { ...entry, detail: cleanNopMarkers(entry.detail) };

  // Task hierarchy entries bypass dedup — they're hierarchy markers keyed by
  // taskId, not content. Two adjacent task_starts are legitimately distinct,
  // and two `task_milestone` rows carrying identical raw ("Todos done") but
  // different taskIds within the 8s exact-dedup window must not collapse.
  if (entry.type === 'task_start' || entry.type === 'task_end' || entry.type === 'task_milestone') {
    return { action: 'add', entry };
  }

  // Subagent rows bypass dedup for the same reason task rows do: they are
  // hierarchy markers keyed by `subagentId`, not content. Siblings of one
  // fan-out share an `agent_type` and therefore a raw string, and they start
  // within the same millisecond — so content dedup reads a burst of eight as
  // one row and silently discards the other seven. The id is what distinguishes
  // them; a caller that sets it is asserting "this is a distinct child".
  if (entry.subagentId) {
    return { action: 'add', entry };
  }

  // 2. Exact dedup: skip if same type + raw within 8 seconds.
  //
  // The window is |Δ|, not Δ. The `break` bounds entries OLDER than the
  // incoming one, which is the only direction a live append can produce — so
  // a BACK-DATED insert was compared against the entire newer tail of the
  // buffer with no window at all. The turn watchdog inserts exactly that: a
  // `chat_end` stamped at the orphan turn's own timestamp. Every orphan close
  // renders as the byte-identical string `Interrupted · –`, so one earlier
  // close anywhere in the buffer made the new one a "duplicate" — the close
  // was skipped, the orphan `chat_start` was never paired, and the 60 s
  // watchdog re-reaped the same row forever (measured 2026-09-07: 10,603
  // fires, exactly 60 s apart, since 2026-08-21, the orphan still open and
  // spinning on every surface).
  //
  // A turn-close is also identified by the TURN it closes, not by its text:
  // two different turns both closing as `Interrupted · –` are not duplicates
  // of each other. So when either side carries `startedAt`, it must match.
  // (Step 3 exempts these from the 1h repetitive dedup for the same reason.)
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (entry.ts - e.ts > 8_000) break;
    if (Math.abs(entry.ts - e.ts) > 8_000) continue;
    if (e.type !== entry.type || e.raw !== entry.raw) continue;
    // A row belongs to its session. Two real sessions can say the same words
    // within seconds — concurrent CI waits share a label, two Codex threads
    // can both answer "pong" — and neither is a duplicate of the other (#490:
    // collapsing them dropped one session's reply). Same session in either id
    // form still dedups; unattributed legacy rows keep content dedup.
    if (entry.sessionId && e.sessionId && rawSessionId(entry.sessionId) !== rawSessionId(e.sessionId)) continue;
    if (entry.type === 'chat_end' && (entry.startedAt != null || e.startedAt != null)
      && entry.startedAt !== e.startedAt) continue;
    return { action: 'skip' };
  }

  // 3. Repetitive entry dedup (1h window). Structural turn-closes are exempt:
  // they are pair-closers for a specific turn (their semantic core collapses to
  // a generic status label, so two response-less/failed/interrupted turns in
  // the window would merge — silently reopening the earlier turn's spinner).
  // The exact 8s dedup above still absorbs duplicate emits of the same close.
  if (entry.type === 'chat_end' && /^(?:Interrupted|Execution failed|Failed|Turn ended)\b/.test(entry.raw)) {
    return { action: 'add', entry };
  }
  const repIdx = isRepetitiveEntry(entry, entries);
  if (repIdx >= 0) {
    let removeChatStartIndex: number | undefined;
    // For chat_end dedup, find paired chat_start that's also repetitive
    if (entry.type === 'chat_end') {
      for (let j = entries.length - 1; j >= 0; j--) {
        const cs = entries[j];
        if (cs.type !== 'chat_start') continue;
        if (entry.ts - cs.ts > 3_600_000) break;
        if (isRepetitiveEntry(cs, entries.slice(0, j)) >= 0) {
          removeChatStartIndex = j;
          break;
        }
      }
    }
    return { action: 'merge', index: repIdx, removeChatStartIndex };
  }

  return { action: 'add', entry };
}

/** Parse a single JSON log line into a TimelineEntry, or null if unrecognized. */
export function parseLogLine(json: unknown): TimelineEntry | null {
  if (!json || typeof json !== 'object') return null;
  const obj = json as Record<string, unknown>;

  // ===== OpenClaw logs --json format =====
  // { type: "log", time: "ISO", level: "info|debug", message: "...", subsystem?: "...", module?: "...", raw: "..." }
  const message = (obj.message as string | undefined) || (obj.msg as string | undefined) || '';
  const subsystem = obj.subsystem as string | undefined;
  const module_ = obj.module as string | undefined;

  // Parse timestamp: ISO string (OpenClaw) or numeric
  let ts: number;
  const timeStr = obj.time as string | undefined;
  if (timeStr && typeof timeStr === 'string') {
    const parsed = new Date(timeStr).getTime();
    ts = isNaN(parsed) ? Date.now() : parsed;
  } else {
    ts = (obj.ts as number) || (obj.timestamp as number) || Date.now();
  }

  // ===== Legacy structured format (backward compat) =====
  const action = obj.action as string | undefined;
  const model = obj.model as string | undefined;
  const tool = obj.tool as string | undefined;
  const component = obj.component as string | undefined;
  const tokens = obj.tokens as number | undefined;

  // Model inference start/complete (legacy structured) — suppressed
  // Adapter generates richer chat_start/chat_end with prompt, duration, tool summary
  if (model && (action === 'start' || action === 'request' || action === 'complete' || action === 'done' || action === 'response')) {
    return null;
  }

  // Memory / recall (legacy structured)
  if (component === 'memory' || action === 'recall' || action === 'search') {
    const query = (obj.query as string) || message || 'memory search';
    return {
      ts, type: 'memory_recall',
      raw: `Memory: ${query}`,
      detail: query.length > 50 ? query : undefined,
    };
  }

  // Tool execution (legacy structured)
  if (tool || (component === 'tool' && action)) {
    const toolName = tool || action || 'tool';
    const toolDetail = (obj.detail as string) || (obj.command as string) || '';
    const toolRaw = toolDetail ? `${toolName}: ${toolDetail}` : toolName;
    return {
      ts, type: 'tool_exec',
      raw: toolRaw.length > 500 ? toolRaw.slice(0, 497) + '...' : toolRaw,
      detail: toolDetail.length > 100 ? (toolDetail.length > 1000 ? toolDetail.slice(0, 997) + '...' : toolDetail) : undefined,
    };
  }

  // ===== OpenClaw message-text based matching =====
  if (!message) return null;

  // Skip very short messages (JSON fragments, truncated output)
  if (message.length < 5) return null;

  // Gateway WS subsystem: all RPC events are redundant with adapter-generated timeline
  // (chat.send → chat_start, chat.abort → chat_end, exec.approval.resolve → tool_resolved)
  if (subsystem === 'gateway/ws') return null;

  // Cron list table rows: UUID-prefixed lines from `openclaw cron list` output
  // Keep error rows as summarized entries; skip ok/skipped rows
  const cronPrefix = /^[0-9a-f]{8}-[0-9a-f]{4}-\S+\s+(\S+)/i.exec(message);
  const cronStatus = cronPrefix && /\b(error|ok|skipped)\b/i.exec(message.slice(cronPrefix[0].length).split(/[\r\n\u2028\u2029]/, 1)[0]);
  if (cronPrefix && cronStatus) {
    const jobName = cronPrefix[1], status = cronStatus[1];
    if (status.toLowerCase() !== 'error') return null; // ok/skipped → skip
    // Extract human-readable job name (strip trailing ...)
    const name = jobName.replace(/\.{3}$/, '').replace(/-/g, ' ');
    return { ts, type: 'error', raw: `Cron error: ${name}` };
  }

  // Skip cron module noise and JSON blobs (internal state, not user-facing)
  if (module_ === 'cron' || subsystem === 'cron') return null;
  if (/^"jobs"\s*:\s*\[|^\{"jobs":/i.test(message)) return null;

  // Skip noisy infrastructure messages
  if (message.startsWith('- agent:main:') && message.includes(' ago)')) return null;
  if (message.startsWith('Agents:') || message.startsWith('Session store')) return null;
  if (message.startsWith('Heartbeat interval:') || message.startsWith('WhatsApp:') || message.startsWith('LINE:')) return null;
  if (message.startsWith('Web Channel:') || message.startsWith('Run "openclaw')) return null;
  if (message.includes('web gateway heartbeat') || module_ === 'web-heartbeat') return null;
  // Skip hook registration and session setup noise
  if (/\bRegistered hook\b/i.test(message)) return null;
  if (/\bSession (store|restored|loaded)\b/i.test(message)) return null;
  // Skip diagnostic noise, but keep errors
  if (subsystem === 'diagnostic' && !/\b(error|fail|timed?\s*out)\b/i.test(message)) return null;

  // Skip transient/retriable errors that agents handle internally
  if (/\b(web_fetch|http_request|fetch)\b/i.test(message) &&
      /\b(timed?\s*out|ECONNREFUSED|ECONNRESET|ETIMEDOUT|retry|retrying)\b/i.test(message)) {
    return null;
  }

  // Skip web_fetch/browser tool failures (404, generic fetch, tab errors) — agents handle internally
  if (/\bweb_fetch failed\b/i.test(message) && /\b(404|403)\b/.test(message)) {
    return null;
  }
  if (/\bweb_fetch failed:\s*fetch failed\b/i.test(message)) {
    return null;
  }
  if (/\bbrowser failed:\s*tab not found\b/i.test(message)) {
    return null;
  }
  // Skip browser sandbox configuration messages (setting issue, not runtime error)
  if (/\bSandbox browser is unavailable\b/i.test(message)) {
    return null;
  }

  // Skip tool errors that agents retry internally (edit mismatch, EISDIR, ENOENT on memory)
  if (/\bedit failed:\s*Could not find the exact text\b/i.test(message)) {
    return null;
  }
  if (/\bread failed\b/i.test(message) && /\bEISDIR\b/.test(message)) {
    return null;
  }
  if (/\bread failed\b/i.test(message) && /\bENOENT\b/.test(message) &&
      /workspace\/memory\//i.test(message)) {
    return null;
  }

  // Skip failover cascade noise — the initial timeout/error is already shown
  if (/\bProfile\s+\S+\s+timed out\b/i.test(message) ||
      /\bFailoverError:\s+LLM request timed out\b/i.test(message)) {
    return null;
  }

  // Messaging channel infrastructure detection — only filter when from known infra subsystems/modules
  // (avoid filtering user-facing messages that mention "whatsapp" etc.)
  const isChannelInfra = subsystem === 'channel' || module_ === 'whatsapp' || module_ === 'line'
    || module_ === 'web-channel' || subsystem === 'messaging';

  // Skip transient network_error — only from known infra subsystems (not user-facing tool errors)
  if (/\bnetwork_error\b/i.test(message) &&
      (subsystem === 'gateway/ws' || subsystem === 'diagnostic' || module_ === 'web-heartbeat' || isChannelInfra)) {
    return null;
  }
  if (/\bembedded run agent end\b/i.test(message) && /\berror=500\b/.test(message)) {
    return null;
  }

  if (isChannelInfra) {
    // Auto-reconnect, retry, connection status — all infra noise
    if (/\b(Web connection closed|Retry \d+\/\d+|reconnect|heartbeat)\b/i.test(message)) {
      return null;
    }
    if (/\bWebSocket error\b/i.test(message)) {
      return null;
    }
  }
  // Skip raw JSON blobs — connection status, event payloads, cron state
  if (/^\{"connectionId":/i.test(message)) {
    return null;
  }
  if (/^\{"event":/i.test(message)) {
    return null;
  }

  // Skip delivery retry noise (infrastructure auto-recovery)
  if (/\bDelivery\b.*\bexceeded max retries\b/i.test(message)) {
    return null;
  }
  if (/\bDelivery recovery complete\b/i.test(message)) {
    return null;
  }
  if (/\bRetry failed for delivery\b/i.test(message)) {
    return null;
  }

  // Skip model_fallback_decision JSON blobs (internal routing noise)
  if (/model_fallback_decision/i.test(message)) {
    return null;
  }

  // --- Error patterns FIRST (before model/tool matching to avoid misclassification) ---
  if (obj.level === 'error' || /\b(error|fail(?:ed|ure)?|exception|timed?\s*out|ENOENT|EACCES)\b/i.test(message)) {
    // Extract meaningful error description from structured messages
    const errorRaw = extractReadableMessage(message);
    return { ts, type: 'error', raw: errorRaw };
  }

  // Model/inference patterns: suppressed — adapter generates richer chat_start/chat_end
  // (these broad patterns match too many internal logs: "inference completed", "thinking process", etc.)
  if (/\b(inference|model|llm)\b.*\b(start|request|call|complet|done|response|finish)\b/i.test(message)) {
    return null;
  }

  // Anything else — skip. Real chat/tool/error activity flows through the
  // OpenClaw Gateway adapter's RPC events, not heuristic log parsing.
  return null;
}
