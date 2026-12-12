/**
 * openclaw-approval.ts — SSOT for OpenClaw exec-approval prompts.
 *
 * WHY THIS FILE EXISTS. The approval surface was originally typed from an
 * assumption rather than from OpenClaw's own SDK, and every part of that guess
 * was wrong in a way that failed silently:
 *
 *  - The `exec.approval.requested` event was read as a FLAT payload
 *    (`payload.command` / `payload.ask`). The Gateway actually nests the whole
 *    thing under `request` (`buildRequestedApprovalEvent` →
 *    `{ id, request, createdAtMs, expiresAtMs }`), so every field read as
 *    `undefined` and the prompt collapsed to the literal fallback string
 *    "Approve tool execution?" — the user could see that something wanted
 *    approval but never WHAT.
 *  - `ask` is the approval POLICY ("on-miss" / "always"), not a question. It
 *    was being rendered as if it were the human-readable ask.
 *  - The decision vocabulary was typed as `'allow' | 'deny'`. The Gateway
 *    accepts only `'allow-once' | 'allow-always' | 'deny'` (its
 *    `isApprovalDecision`), and validates the decision BEFORE it looks the
 *    approval id up — so every "allow" AgentDeck ever sent came back
 *    INVALID_REQUEST and the approval stayed pending. The wrong vocabulary was
 *    baked into the shared TypeScript type, so the compiler actively enforced
 *    the unusable value.
 *
 * The lesson that keeps this file honest: the requested format lives in THEIR
 * SDK. Everything below is derived from the OpenClaw gateway bundle
 * (`approval-shared`, `exec-approval`, `exec-approvals`), not from inference.
 *
 * Parsing is pure and lives here so the Node adapter, the Swift daemon mirror,
 * and the tests all agree on one normalization.
 */

/**
 * The decisions the Gateway will accept for an exec approval.
 * Mirror of OpenClaw's `isApprovalDecision` / `DEFAULT_EXEC_APPROVAL_DECISIONS`.
 * `'allow'` is NOT a member — sending it is rejected as an invalid decision.
 */
export type ExecApprovalDecision = 'allow-once' | 'allow-always' | 'deny';

/** Default observer scopes for the machine-wide Gateway approval stream.
 * operator.approvals admits approval RPCs but does not expose another
 * connection's requests; operator.admin supplies that visibility. Existing
 * device grants remain authoritative and are never expanded on reconnect. */
export const OPENCLAW_APPROVAL_OPERATOR_SCOPES: readonly string[] = [
  'operator.admin', 'operator.approvals', 'operator.read',
];

export function openClawOperatorScopes(granted?: readonly string[] | null): string[] {
  return [...(granted ?? OPENCLAW_APPROVAL_OPERATOR_SCOPES)];
}

/** Full decision set, in the order the Gateway lists them. */
export const EXEC_APPROVAL_DECISIONS: readonly ExecApprovalDecision[] = [
  'allow-once',
  'allow-always',
  'deny',
];

export function isExecApprovalDecision(value: unknown): value is ExecApprovalDecision {
  return value === 'allow-once' || value === 'allow-always' || value === 'deny';
}

/** `true` for the decisions that let the command run. */
export function execApprovalAllows(decision: string | null | undefined): boolean {
  return decision === 'allow-once' || decision === 'allow-always';
}

/**
 * Device-facing labels. Kept short because they land on 72×72 Stream Deck keys
 * and D200H cells; `shortcut` is what a non-navigable `respond` press carries.
 */
const DECISION_DISPLAY: Record<ExecApprovalDecision, { label: string; shortcut: string }> = {
  'allow-once': { label: 'Allow once', shortcut: 'y' },
  'allow-always': { label: 'Always allow', shortcut: 'a' },
  deny: { label: 'Deny', shortcut: 'n' },
};

export function execApprovalDecisionLabel(decision: ExecApprovalDecision): string {
  return DECISION_DISPLAY[decision].label;
}

/** The `request` body OpenClaw nests inside the requested event. */
export interface ExecApprovalRequestBody {
  /** Sanitized command display text — the thing the user is approving. */
  command?: string;
  /** Non-node hosts send a preview instead of the full command. */
  commandPreview?: string;
  commandArgv?: string[];
  cwd?: string | null;
  host?: string | null;
  /** Approval POLICY ("on-miss" | "always" | …), never a question. */
  ask?: string | null;
  security?: string | null;
  /** Human-readable risk note, when the Gateway produced one. */
  warningText?: string | null;
  /** Gateway-side static analysis summary of the command. */
  commandAnalysis?: string | null;
  /** Decisions this specific request permits (policy may drop allow-always). */
  allowedDecisions?: string[];
  unavailableDecisions?: string[];
  agentId?: string | null;
  sessionKey?: string | null;
  resolvedPath?: string | null;
}

/**
 * `exec.approval.requested` payload. The nested `request` is the real shape;
 * the flat fields are tolerated so a future/legacy Gateway that inlines them
 * still parses instead of silently producing an empty prompt.
 */
export interface ExecApprovalRequestedPayload extends Partial<ExecApprovalRequestBody> {
  id: string;
  request?: ExecApprovalRequestBody;
  createdAtMs?: number;
  expiresAtMs?: number;
}

/** `exec.approval.resolved` payload (`buildResolvedEvent` in exec-approval). */
export interface ExecApprovalResolvedPayload {
  id: string;
  decision: ExecApprovalDecision | string;
  resolvedBy?: string | null;
  ts?: number;
  request?: ExecApprovalRequestBody;
}

/** One renderable choice on a deck surface. */
export interface ExecApprovalOption {
  index: number;
  label: string;
  shortcut: string;
  decision: ExecApprovalDecision;
}

/**
 * Normalized prompt — what every surface renders and what an answer maps back
 * through. Deliberately carries the decision on each option so an index press
 * can never be re-derived (and mis-derived) at the answer site.
 */
export interface OpenClawApprovalPrompt {
  id: string;
  /** Headline: the command itself, so the user knows what they are approving. */
  question: string;
  /**
   * Plain-language headline ("Run inline Python code in BabelForge?"). Display
   * only. It is NOT the echo a press carries: two different commands can share
   * one summary, so matching on it could approve the wrong one. `question`
   * (the command itself) stays the identity.
   */
  summary: string;
  /** Supporting lines (cwd, warning, analysis) for surfaces with room. */
  detail?: string;
  /** Raw command text, unprefixed — for the timeline row. */
  command: string;
  cwd?: string;
  options: ExecApprovalOption[];
  /** Wall-clock expiry, when the Gateway set one. */
  expiresAtMs?: number;
  requestedAtMs: number;
  sessionKey?: string;
}

function firstNonEmpty(...values: Array<unknown>): string | undefined {
  for (const v of values) {
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

/**
 * Which decisions this request permits. The Gateway computes `allowedDecisions`
 * per-request (an `ask: "always"` policy drops `allow-always`), so honor what it
 * sent and fall back to the full set only when it sent nothing — never invent a
 * decision the request forbids, which comes back as
 * "allow-always is unavailable because the effective policy requires approval
 * every time".
 */
function resolveDecisions(body: ExecApprovalRequestBody): ExecApprovalDecision[] {
  const allowed = Array.isArray(body.allowedDecisions)
    ? body.allowedDecisions.filter(isExecApprovalDecision)
    : [];
  const base = allowed.length > 0 ? allowed : [...EXEC_APPROVAL_DECISIONS];
  const unavailable = new Set(
    Array.isArray(body.unavailableDecisions) ? body.unavailableDecisions : [],
  );
  const kept = base.filter((d) => !unavailable.has(d));
  // Deny must always be offered: a prompt the user can only accept is not a
  // prompt. If the policy filtering emptied the set, fall back to deny alone.
  return kept.length > 0 ? kept : ['deny'];
}

/** Programs whose `-c` / `-e` argument is code rather than a file. */
export const INLINE_LANGUAGES: Readonly<Record<string, string>> = {
  python: 'Python', node: 'JavaScript', bun: 'JavaScript', deno: 'JavaScript',
  ruby: 'Ruby', perl: 'Perl', php: 'PHP',
};
export const SUMMARY_MAX_PROGRAMS = 3;
/** Words that open shell control flow, where the first word is not the program. */
export const SHELL_KEYWORDS: readonly string[] = [
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'function', '!', 'time',
];

/**
 * Name what a command runs, in words a person can read.
 *
 * States only what the text proves: which programs start, whether one of them
 * is handed inline code, and whether output is redirected to a file. It never
 * says a command is safe or read-only. Anything this small scanner does not
 * fully understand (substitution, heredoc, several lines, unbalanced quotes, a
 * computed program name) is called "a shell script", because a confident but
 * incomplete list would hide the part that matters.
 */
export function summarizeApprovalCommand(command: string, cwd?: string): string {
  const folder = (cwd ?? '').split(/[\\/]/).filter(Boolean).pop();
  const where = folder ? ` in ${folder}` : '';
  const text = command.trim();
  if (!text) return `Run a command${where}?`;
  const what = describeCommand(text);
  return `Run ${what}${where}?`;
}

function describeCommand(text: string): string {
  const opaque = 'a shell script';
  const segments: string[][] = [[]];
  let word = '';
  let inWord = false;
  let writes = false;
  let quote = '';
  const endWord = () => {
    if (inWord) segments[segments.length - 1].push(word);
    word = '';
    inWord = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] ?? '';
    if (quote === "'") {
      if (ch === "'") quote = ''; else word += ch;
      continue;
    }
    // Substitution runs inside double quotes too.
    if (ch === '`' || (ch === '$' && next === '(')) return opaque;
    if (quote === '"') {
      if (ch === '"') quote = '';
      else if (ch === '\\') { word += next; i += 1; }
      else word += ch;
      continue;
    }
    if (ch === '\n' || ch === '\r') return opaque;
    if ((ch === '<' || ch === '>') && next === '(') return opaque;
    if (ch === '<' && next === '<') return opaque;
    if (ch === '(' || ch === ')' || ch === '{' || ch === '}') return opaque;
    if (ch === '\\') { word += next; inWord = true; i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; inWord = true; continue; }
    if (ch === '>' || ch === '<' || (ch === '&' && next === '>')) {
      // `2>` and `2>&1`: a bare number glued to the operator is a descriptor.
      if (/^\d+$/.test(word)) { word = ''; inWord = false; }
      endWord();
      const target = /^(?:&>>?|>>|>\||>|<)(&\d+|&-)?[ \t]*/.exec(text.slice(i))!;
      let j = i + target[0].length;
      if (!target[1]) {
        const rest = /^[^\s;|&<>'"`$()\\]+/.exec(text.slice(j));
        if (!rest) return opaque;
        if (ch !== '<' && rest[0] !== '/dev/null') writes = true;
        j += rest[0].length;
      }
      i = j - 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&') { endWord(); segments.push([]); continue; }
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === '#' && !inWord) return opaque;
    word += ch;
    inWord = true;
  }
  if (quote) return opaque;
  endWord();

  const names: string[] = [];
  for (const segment of segments) {
    const start = segment.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
    if (start < 0) {
      if (segment.length > 0) return opaque;
      continue;
    }
    const program = segment[start].split('/').pop() ?? '';
    if (!/^[A-Za-z0-9_.+-]+$/.test(program) || SHELL_KEYWORDS.includes(program)) return opaque;
    const language = INLINE_LANGUAGES[program.toLowerCase().replace(/[\d.]+$/, '')];
    const inline = language && segment.slice(start + 1).some((w) => ['-c', '-e', '--eval'].includes(w));
    const name = inline ? `inline ${language} code` : program;
    if (!names.includes(name)) names.push(name);
  }
  if (names.length === 0) return opaque;
  // Past the cap, a count: a partial list would hide the one that matters.
  const shown = names.length > SUMMARY_MAX_PROGRAMS ? `${names.length} different programs` : names.join(', ');
  return `${shown}${writes ? ', writing to a file' : ''}`;
}

/** The Gateway's own reason, reworded only where we know what it means. */
export function approvalReasonText(warning: string): string {
  return /strict inline-eval mode requires/i.test(warning)
    ? 'OpenClaw asks every time for code typed into the command (strict inline-eval).'
    : warning;
}

/**
 * Normalize a raw `exec.approval.requested` payload. Returns `null` when explicitly
 * expired or the payload carries no usable id — a request with no command text still
 * produces a prompt (labeled as unknown) so the user keeps the ability to deny.
 */
export function parseExecApprovalRequest(
  payload: ExecApprovalRequestedPayload | Record<string, unknown> | null | undefined,
  nowMs: number,
): OpenClawApprovalPrompt | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as ExecApprovalRequestedPayload;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  if (typeof raw.expiresAtMs === 'number' && Number.isFinite(raw.expiresAtMs)
    && raw.expiresAtMs <= nowMs) return null;

  // Nested `request` is authoritative; the flat spread is the compatibility
  // path only. Merging (rather than picking one) means a Gateway that moves a
  // field between the two levels degrades instead of blanking the prompt.
  const body: ExecApprovalRequestBody = { ...raw, ...(raw.request ?? {}) };

  const command = firstNonEmpty(
    body.command,
    body.commandPreview,
    Array.isArray(body.commandArgv) ? body.commandArgv.join(' ') : undefined,
  ) ?? '';

  const cwd = firstNonEmpty(body.cwd ?? undefined);
  // Most-decisive-first. A surface with room for ONE supporting line takes the
  // head of this list, and the line that decides an approval is the one saying
  // WHY it was demanded ("strict inline-eval mode requires reviewer or explicit
  // approval for sed inline program") — not the working directory, which is the
  // same for every request from a given agent and therefore distinguishes
  // nothing. cwd led this list, so the one-line surfaces showed the one part
  // that carried no information.
  const detailParts: string[] = [];
  const warning = firstNonEmpty(body.warningText ?? undefined);
  if (warning) detailParts.push(approvalReasonText(warning));
  const analysis = firstNonEmpty(body.commandAnalysis ?? undefined);
  if (analysis && analysis !== warning) detailParts.push(analysis);
  if (cwd) detailParts.push(`cwd: ${cwd}`);

  const options: ExecApprovalOption[] = resolveDecisions(body).map((decision, index) => ({
    index,
    label: DECISION_DISPLAY[decision].label,
    shortcut: DECISION_DISPLAY[decision].shortcut,
    decision,
  }));

  return {
    id,
    // No command text is a degraded prompt, not a broken one — say so plainly
    // rather than falling back to a string that reads like a normal ask.
    question: command || 'Approve tool execution (command not reported)',
    summary: summarizeApprovalCommand(command, cwd),
    ...(detailParts.length > 0 ? { detail: detailParts.join('\n') } : {}),
    command,
    ...(cwd ? { cwd } : {}),
    options,
    ...(typeof raw.expiresAtMs === 'number' ? { expiresAtMs: raw.expiresAtMs } : {}),
    requestedAtMs: typeof raw.createdAtMs === 'number' ? raw.createdAtMs : nowMs,
    ...(firstNonEmpty(body.sessionKey ?? undefined)
      ? { sessionKey: firstNonEmpty(body.sessionKey ?? undefined) }
      : {}),
  };
}

/** Map a `select_option` index onto the decision that option represents. */
export function decisionForOptionIndex(
  prompt: OpenClawApprovalPrompt,
  index: number,
): ExecApprovalDecision | null {
  const byIndex = prompt.options.find((o) => o.index === index);
  return byIndex ? byIndex.decision : null;
}

/**
 * Map a `respond` value onto a decision. Accepts the option shortcut, the
 * decision name itself, and the y/n/a spellings a hardware key or the wake-word
 * assistant sends. Anything unrecognized returns `null` — an ambiguous press
 * must never be guessed into an approval.
 */
export function decisionForRespondValue(
  prompt: OpenClawApprovalPrompt,
  value: string,
): ExecApprovalDecision | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  const byDecision = prompt.options.find((o) => o.decision === v);
  if (byDecision) return byDecision.decision;
  const byShortcut = prompt.options.find((o) => o.shortcut === v);
  if (byShortcut) return byShortcut.decision;
  const byLabel = prompt.options.find((o) => o.label.toLowerCase() === v);
  if (byLabel) return byLabel.decision;
  const alias: Record<string, ExecApprovalDecision> = {
    y: 'allow-once',
    yes: 'allow-once',
    allow: 'allow-once',
    once: 'allow-once',
    a: 'allow-always',
    always: 'allow-always',
    n: 'deny',
    no: 'deny',
    reject: 'deny',
  };
  const mapped = alias[v];
  if (!mapped) return null;
  // Honor the request's own policy: if it forbids allow-always, a spoken
  // "always" must not silently become a one-shot allow either — refuse.
  return prompt.options.some((o) => o.decision === mapped) ? mapped : null;
}

// ===== "This approval is gone" =====

/**
 * Did the Gateway say this approval no longer exists?
 *
 * A resolve can fail for two unrelated reasons and the difference is the whole
 * decision: a transport failure (socket down, RPC timeout) means "we do not
 * know", and the prompt must stay up so the user can press again; an answer
 * from the Gateway naming the approval as unknown, expired or already resolved
 * means the prompt is **not answerable by anyone, ever**, and leaving it up
 * re-arms a button that can only fail the same way.
 *
 * Measured 2026-09-09: an approval created 23:14:25 was dropped by the Gateway
 * at 23:29:33 when the agent run that asked for it ended (`exec.approval.
 * waitDecision` returned after 15m 9s, and the follow-up request was refused
 * with `agent runtime authority is no longer active`). No `exec.approval.
 * resolved` is emitted for that path, so the deck kept offering the prompt; the
 * press at 23:40:37 came back `unknown or expired approval id` and the failure
 * was treated as retryable, which put the same dead prompt straight back on
 * every surface.
 *
 * The predicate is a mirror of the Gateway's OWN classifier (`isApprovalStale
 * Error` in `src/infra/approval-errors.ts`, read from the installed package):
 * the structured `code` / `details.reason` are the durable channel and the
 * message regexes are the legacy path it still keeps for older gateways. Both
 * are kept for the same reason.
 *
 * Unknown shapes are **false** — the safe direction. A wrong "gone" silently
 * discards a live approval the agent is still blocked on; a wrong "not gone"
 * costs one more press.
 */
const APPROVAL_NOT_FOUND_RE = /\b(?:unknown or expired approval id|approval expired or not found)\b/i;
const APPROVAL_ALREADY_RESOLVED_RE = /approval already resolved/i;

export function isApprovalGoneError(err: unknown): boolean {
  if (!err || (typeof err !== 'object' && typeof err !== 'string')) return false;
  if (typeof err === 'string') {
    return APPROVAL_NOT_FOUND_RE.test(err) || APPROVAL_ALREADY_RESOLVED_RE.test(err);
  }
  const box = err as Record<string, unknown>;
  // `gatewayCode` is what the Node adapter attaches to the rejection; `code` is
  // the raw frame's own spelling. Reading both means the same function serves
  // an Error and a decoded `{ code, message, details }` frame.
  const codeRaw = typeof box.gatewayCode === 'string' ? box.gatewayCode
    : (typeof box.code === 'string' ? box.code : '');
  const code = codeRaw.trim();
  const details = box.details;
  const reason = details && typeof details === 'object' && !Array.isArray(details)
    && typeof (details as Record<string, unknown>).reason === 'string'
    ? ((details as Record<string, unknown>).reason as string).trim()
    : '';
  if (code === 'APPROVAL_NOT_FOUND') return true;
  if (code === 'INVALID_REQUEST'
    && (reason === 'APPROVAL_NOT_FOUND' || reason === 'APPROVAL_ALREADY_RESOLVED')) return true;
  const message = typeof box.message === 'string' ? box.message : '';
  return APPROVAL_NOT_FOUND_RE.test(message) || APPROVAL_ALREADY_RESOLVED_RE.test(message);
}
