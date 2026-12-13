/**
 * Extract a Codex turn's final response text from its rollout JSONL.
 *
 * Why this exists: observed (direct-run) Codex sessions reach the daemon
 * only through codex_* lifecycle hooks, and `codex_stop`'s stdin payload
 * does not reliably carry the assistant text (the Swift daemon probes
 * `last_assistant_message`/`response`/`output`/`result` and usually finds
 * nothing). The rollout Codex writes under `~/.codex/sessions/` DOES hold
 * it: `event_msg` records of type `agent_message` (`payload.message`) and,
 * at turn end, `task_complete` (`payload.last_agent_message`). This is the
 * Codex counterpart of `lastAssistantTextFromTranscript` for Claude —
 * hooks stay the boundary signal, the agent's own on-disk log supplies the
 * body, and nothing parses terminal output.
 *
 * Self-contained and read-only on purpose (mirrors
 * session-transcript-timeline.ts): never throws, returns '' when nothing
 * is found. Locating scans recent `~/.codex/sessions/<y>/<m>/<d>/` dirs
 * newest-first for `rollout-*-<sessionId>.jsonl` — the filename embeds the
 * session uuid, and scanning across day dirs (bounded) covers turns that
 * roll past midnight (memory: cross-day rollout selection).
 */

import { readdirSync } from 'fs';
import { readBoundedRegularFile } from './private-files.js';
import { homedir } from 'os';
import { join } from 'path';
import { debug } from './logger.js';
import { open as openAsync, readdir as readdirAsync, stat as statAsync } from 'fs/promises';
import { APME_USAGE_TAIL_BYTES, CODEX_APPROVAL_CONTEXT_BYTES, CODEX_APPROVAL_SCAN_WINDOW_BYTES, CODEX_APPROVAL_READ_TIMEOUT_MS, codexApprovalLatestReviewerRecord, codexApprovalSettingsPrefix, codexApprovalReviewerRecord, CODEX_OTEL_METADATA_RULES, codexSessionMetaSubagentVerdict } from '@agentdeck/shared';

/** Max day directories to inspect, newest first. */
const MAX_DAY_DIRS = 30;
/** Tail window — final agent_message + task_complete land at the end. */
const TAIL_BYTES = 128 * 1024;

function numericDesc(names: string[]): string[] {
  return names
    .filter((n) => /^\d+$/.test(n))
    .sort((a, b) => Number(b) - Number(a));
}

function safeReaddir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

/** Locate `rollout-*-<sessionId>.jsonl` under the newest day dirs. */
export function locateCodexRollout(sessionId: string, sessionsRoot?: string): string | null {
  if (!sessionId || !/^[0-9a-f-]{8,}$/i.test(sessionId)) return null;
  const root = sessionsRoot ?? join(homedir(), '.codex', 'sessions');
  const suffix = `-${sessionId}.jsonl`;
  let dayDirsChecked = 0;
  for (const year of numericDesc(safeReaddir(root))) {
    for (const month of numericDesc(safeReaddir(join(root, year)))) {
      for (const day of numericDesc(safeReaddir(join(root, year, month)))) {
        if (++dayDirsChecked > MAX_DAY_DIRS) return null;
        const dir = join(root, year, month, day);
        for (const name of safeReaddir(dir)) {
          if (name.startsWith('rollout-') && name.endsWith(suffix)) {
            return join(dir, name);
          }
        }
      }
    }
  }
  return null;
}

/** Async counterpart for recurring hook-only reconciliation. Exact session-id
 * filenames and the same recent-day bound keep this off the broadcast executor. */
export async function locateCodexRolloutAsync(sessionId: string, sessionsRoot?: string): Promise<string | null> {
  if (!sessionId || !/^[0-9a-f-]{8,}$/i.test(sessionId)) return null;
  const root = sessionsRoot ?? join(homedir(), '.codex', 'sessions');
  const list = async (path: string): Promise<string[]> => readdirAsync(path).catch(() => []);
  let checked = 0;
  for (const year of numericDesc(await list(root))) {
    for (const month of numericDesc(await list(join(root, year)))) {
      for (const day of numericDesc(await list(join(root, year, month)))) {
        if (++checked > MAX_DAY_DIRS) return null;
        const dir = join(root, year, month, day);
        const name = (await list(dir)).find(name => name.startsWith('rollout-') && name.endsWith(`-${sessionId}.jsonl`));
        if (name) return join(dir, name);
      }
    }
  }
  return null;
}

/** OTel must not walk/read the rollout on the span dispatch executor. Read
 * only the immutable first line asynchronously; undefined means unreadable. */
export async function codexRolloutIsSubagent(sessionId: string, sessionsRoot?: string): Promise<boolean | undefined> {
  if (!/^[0-9a-f-]{8,}$/i.test(sessionId)) return undefined;
  const root = sessionsRoot ?? join(homedir(), '.codex', 'sessions');
  const list = async (path: string): Promise<string[]> => readdirAsync(path).catch(() => []);
  let checked = 0;
  for (const year of numericDesc(await list(root))) {
    for (const month of numericDesc(await list(join(root, year)))) {
      for (const day of numericDesc(await list(join(root, year, month)))) {
        if (++checked > MAX_DAY_DIRS) return undefined;
        const dir = join(root, year, month, day);
        const name = (await list(dir)).find(name => name.startsWith('rollout-') && name.endsWith(`-${sessionId}.jsonl`));
        if (!name) continue;
        try {
          const handle = await openAsync(join(dir, name), 'r');
          try {
            const buffer = Buffer.alloc(CODEX_OTEL_METADATA_RULES.headBytes);
            const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
            const bytes = buffer.subarray(0, bytesRead);
            const newline = bytes.indexOf(10);
            if (newline < 0 && bytesRead === buffer.length) return undefined;
            const record = JSON.parse(bytes.subarray(0, newline < 0 ? bytesRead : newline).toString('utf8'));
            if (record?.type !== 'session_meta' || !record.payload || typeof record.payload !== 'object' || Array.isArray(record.payload)) return undefined;
            if (typeof record.payload.id !== 'string' || record.payload.id !== sessionId) return undefined;
            return codexSessionMetaSubagentVerdict(record.payload);
          } finally { await handle.close(); }
        } catch { return undefined; }
      }
    }
  }
  return undefined;
}

/** Observed sessions bypass the PTY usage tracker. Read only model records
 * inside this turn. A truncated window is unknown, never a session total. */
export function observedTurnUsage(agent: string, session: string, transcript: string, startedAt: number, endedAt?: number) {
  const codex = agent === 'codex-cli';
  if (!codex && agent !== 'claude-code') return null;
  const path = transcript || (codex && locateCodexRollout(session.replace(/^codex:/, '')));
  if (!path) return null;
  return usageFromTail(readTail(path, APME_USAGE_TAIL_BYTES), codex, startedAt, endedAt);
}

// A Stop can be the first hook seen by a new owner. Only recover a
// native turn spanning this boot, from the session's own bounded rollout.
export function handoverPrompt(tail: string, boot: number) {
  let prompt: string | undefined;
  let afterBoot = false;
  for (const line of tail.split('\n').reverse()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const ts = Date.parse(row.timestamp);
      if (!Number.isFinite(ts)) return;
      const p = row.payload;
      if (row.type === 'event_msg') {
        if (p?.type === 'task_started') {
          return ts < boot && afterBoot && prompt ? { prompt, startedAt: ts } : undefined;
        }
        if (p?.type === 'turn_aborted' || (p?.type === 'task_complete' && ts < boot)) return;
        if (p?.type === 'token_count' && p.info && ts >= boot) afterBoot = true;
      }
      if (row.type === 'response_item' && p?.role === 'user' && prompt == null) {
        const text = p.content?.find((c: { type: string }) => c.type === 'input_text')?.text;
        if (typeof text !== 'string' || ts >= boot || text.startsWith('# AGENTS.md')) return;
        prompt = text;
      }
    } catch { return; }
  }
}

export function codexHandoverPrompt(session: string, boot: number) {
  const path = locateCodexRollout(session.replace(/^codex:/, ''));
  return path ? handoverPrompt(readTail(path, APME_USAGE_TAIL_BYTES), boot) : undefined;
}

export function usageFromTail(tail: string, codex: boolean, startedAt: number, endedAt = Infinity) {
  const seen = new Set<string>();
  let inputTokens = 0, outputTokens = 0;
  for (const line of tail.split('\n').reverse()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      const ts = Date.parse(row.timestamp);
      if (!Number.isFinite(ts) || ts > endedAt) continue;
      const p = row.payload;
      if (ts < startedAt || (codex ? row.type === 'event_msg' && p?.type === 'task_started'
        : row.type === 'user' && typeof row.message?.content === 'string')) {
        return seen.size && (inputTokens || outputTokens) ? { inputTokens, outputTokens, costUsd: null } : null;
      }
      if (codex ? row.type !== 'event_msg' || p?.type !== 'token_count' : row.type !== 'assistant') continue;
      const usage = codex ? p.info?.last_token_usage : row.message?.usage;
      const id = codex ? p.info?.total_token_usage?.total_tokens : row.message?.id;
      if (!usage || id == null || seen.has(String(id))) continue;
      // Codex repeats snapshots. Claude can stream the same message in blocks.
      const counts = [usage.input_tokens, usage.output_tokens];
      if (!codex) counts.push(usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0);
      if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
      seen.add(String(id));
      inputTokens += counts[0] + (counts[2] ?? 0) + (counts[3] ?? 0);
      outputTokens += counts[1];
      if (inputTokens + outputTokens > 2147483647) return null;
    } catch { return null; }
  }
  return null;
}

function readTail(path: string, maxBytes: number): string {
  return readBoundedRegularFile(path, maxBytes, true)?.toString('utf8') ?? '';
}

/**
 * What the rollout says happened on a turn.
 *
 * A turn ends one of two ways and the tail records both, but only one used to
 * be read. `text` is the assistant's reply; `error` is the failure Codex wrote
 * instead — quota exhausted, a model the account may not use, a stream that
 * died. Codex does not run its `Stop` hook on a failed turn, so this file is
 * the ONLY place the failure is observable, and dropping it is what left a
 * turn spinning with its cause sitting unread on disk (issue: "ChatGPT free
 * request fails, timeline stays in progress").
 */
export interface CodexTurnOutcome {
  /** Assistant reply, empty when the turn produced none. */
  text: string;
  /** Human-readable failure text, when the turn ended in one. */
  error?: string;
  /** Codex's own classification, e.g. `usage_limit_exceeded`. */
  errorKind?: string;
}

/** Longest error text worth carrying onto a timeline row. */
const MAX_ERROR_CHARS = 400;

function cleanErrorText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let text = raw.trim();
  if (!text) return undefined;
  // Codex nests the upstream JSON body inside `message` for HTTP failures.
  // The useful sentence is the inner `message`; the envelope is noise.
  if (text.startsWith('{')) {
    try {
      const inner = JSON.parse(text) as Record<string, unknown>;
      const nested = (inner.message ?? (inner.error as Record<string, unknown> | undefined)?.message);
      if (typeof nested === 'string' && nested.trim()) text = nested.trim();
    } catch { /* not JSON after all — keep the raw text */ }
  }
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS - 1)}…` : text;
}

/**
 * Parse the rollout tail for how the turn ended, newest record first.
 *
 * The scan stops at the turn's own opening record (`task_started` /
 * `user_message`). Without that stop a failed turn — which contributes no
 * `agent_message` of its own — kept walking into the PREVIOUS turn and
 * returned its reply as this one's, quietly attributing old text to a request
 * that never produced any.
 */
export function codexTurnOutcomeFromRollout(sessionId: string, sessionsRoot?: string): CodexTurnOutcome {
  const path = locateCodexRollout(sessionId, sessionsRoot);
  if (!path) return { text: '' };
  return codexTurnOutcomeFromRolloutPath(path);
}

/**
 * Same read, from a path the caller already holds. Codex's own hooks carry
 * `transcript_path`, and for Codex that path IS the rollout — so the daemon
 * need not locate it by id. (It used to hand that path to the CLAUDE
 * transcript reader instead, which returned '' for every Codex turn: 3 of
 * 128 codex stop-turns in a week held a response, measured 2026-09-03.)
 */
export function codexTurnOutcomeFromRolloutPath(path: string): CodexTurnOutcome {
  const lines = readTail(path, TAIL_BYTES).split('\n');
  let text = '';
  let error: string | undefined;
  let errorKind: string | undefined;

  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // torn first line of the tail window
    }
    if (record.type !== 'event_msg') continue;
    const payload = record.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== 'object') continue;

    // Turn boundary — everything above belongs to an earlier turn.
    if (payload.type === 'task_started' || payload.type === 'user_message') break;

    if (payload.type === 'error') {
      error ??= cleanErrorText(payload.message);
      if (typeof payload.codex_error_info === 'string') errorKind ??= payload.codex_error_info;
      continue;
    }

    if (payload.type === 'task_complete') {
      const failure = payload.error as Record<string, unknown> | undefined;
      if (failure && typeof failure === 'object') {
        error ??= cleanErrorText(failure.message);
        if (typeof failure.codex_error_info === 'string') errorKind ??= failure.codex_error_info;
      }
      if (typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
        return { text: payload.last_agent_message.trim(), error, errorKind };
      }
      continue;
    }

    if (!text && payload.type === 'agent_message'
        && typeof payload.message === 'string' && payload.message.trim()) {
      text = payload.message.trim();
      // task_complete always FOLLOWS agent_message, so scanning backwards past
      // this point can only reach older records.
      break;
    }
  }

  if (!text && !error) debug('codex-rollout', `no agent_message or error in tail of ${path}`);
  return { text, error, errorKind };
}

/** What the rollout proves about a turn that opened at or after `sinceMs`. */
export interface CodexTurnCompletion {
  /** Rollout record timestamp of the `task_complete`, epoch ms. */
  completedAt: number;
  /** `last_agent_message` of that record, empty when Codex wrote none. */
  text: string;
  /** The failure Codex wrote on that record, when the turn ended in one
   *  (an API 404, a usage limit). Such a turn fires no Stop hook at all —
   *  measured 2026-09-03, six consecutive turns against a dead endpoint all
   *  reached the next prompt open and read as dropped hooks. */
  error?: string;
  /** Codex's own classification of that failure, e.g. `usage_limit_exceeded`. */
  errorKind?: string;
}

/**
 * Did the turn that started at or after `sinceMs` COMPLETE, per the rollout?
 *
 * The rollout is Codex's own record of the turn, written by the process that
 * ran it, so it can answer a question no hook can: whether a turn whose Stop
 * never reached this daemon nevertheless finished. The daemon needs that
 * answer exactly once — at startup, for a turn it finds still open in the
 * store. Measured 2026-09-03: of 52 turns the reaper had closed under an open
 * state, 45 straddled a daemon restart, and the rollouts behind them held a
 * `task_complete` for every one; the Stop had been posted to a port nobody
 * was listening on.
 *
 * Reads the tail newest-first and stops at the first record older than
 * `sinceMs` (records carry their own ISO `timestamp`), so a completion
 * belonging to an EARLIER turn can never be returned for this one — the same
 * discipline as the Claude transcript probe. A `task_started` newer than the
 * completion means a further turn opened after it; the completion still
 * stands for the turn asked about. Never throws; null means "no evidence",
 * which callers must not resolve as a verdict.
 */
export function codexTurnCompletionSince(sessionId: string, sinceMs: number, sessionsRoot?: string): CodexTurnCompletion | null {
  const path = locateCodexRollout(sessionId, sessionsRoot);
  if (!path) return null;
  const lines = readTail(path, TAIL_BYTES).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // torn first line of the tail window
    }
    const ts = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    // A record older than the turn: everything above it is older still.
    if (Number.isFinite(ts) && ts < sinceMs) return null;
    if (record.type !== 'event_msg') continue;
    const payload = record.payload as Record<string, unknown> | undefined;
    if (!payload || typeof payload !== 'object' || payload.type !== 'task_complete') continue;
    if (!Number.isFinite(ts)) continue; // a completion with no time cannot be placed
    const text = typeof payload.last_agent_message === 'string' ? payload.last_agent_message.trim() : '';
    const failure = payload.error as Record<string, unknown> | undefined;
    const error = failure && typeof failure === 'object' ? cleanErrorText(failure.message) : undefined;
    const errorKind = failure && typeof failure === 'object' && typeof failure.codex_error_info === 'string'
      ? failure.codex_error_info
      : undefined;
    return { completedAt: ts, text, ...(error ? { error } : {}), ...(errorKind ? { errorKind } : {}) };
  }
  return null;
}

/**
 * Back-compat shim: the turn's reply text only.
 * Prefer `codexTurnOutcomeFromRollout`, which also reports failures.
 */
export function lastAgentMessageFromCodexRollout(sessionId: string, sessionsRoot?: string): string {
  return codexTurnOutcomeFromRollout(sessionId, sessionsRoot).text;
}

/** PermissionRequest fires before Codex chooses automatic vs human review.
 * Read the hook's own rollout, with the existing locator as a legacy fallback.
 * Never infer the reviewer from a command name, global config or tool timing. */
export async function codexApprovalReviewerForHook(json: Record<string, unknown>): Promise<string | undefined> {
  if (typeof json.approvals_reviewer === 'string') return json.approvals_reviewer;
  const sid = typeof json.session_id === 'string' ? json.session_id : '';
  const deadline = performance.now() + CODEX_APPROVAL_READ_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const path = typeof json.transcript_path === 'string' && json.transcript_path
      ? json.transcript_path : sid ? await Promise.race([
        locateCodexRolloutAsync(sid),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), CODEX_APPROVAL_READ_TIMEOUT_MS); }),
      ]) : null;
    if (!path || performance.now() >= deadline) return undefined;
    return await readCodexApprovalReviewer(path, typeof json.turn_id === 'string' ? json.turn_id : undefined, deadline);
  } finally { if (timer) clearTimeout(timer); }
}

/** Read complete JSONL records backwards, with overlapping bounded windows.
 * There is no total-byte ceiling: a quiet, long turn still has a reviewer.
 * Async filesystem reads yield between windows. Never cache across writes. */
export async function readCodexApprovalReviewer(
  path: string, turnId?: string, deadline = performance.now() + CODEX_APPROVAL_READ_TIMEOUT_MS,
): Promise<string | undefined> {
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async (): Promise<string | undefined> => {
    while (!abandoned && performance.now() < deadline) {
      const pathBefore = await statAsync(path, { bigint: true });
      if (!pathBefore.isFile()) return undefined;
      const fd = await openAsync(path, 'r');
      try {
        const before = await fd.stat({ bigint: true });
        const signature = (s: typeof before) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
        if (signature(before) !== signature(pathBefore)) continue;
        const size = Number(before.size);
        if (!Number.isSafeInteger(size)) return undefined;
        const readRange = async (start: number, length: number): Promise<Buffer> => {
          const data = Buffer.alloc(length);
          let offset = 0;
          while (offset < length) {
            if (abandoned || performance.now() >= deadline) throw new Error('reviewer read deadline');
            const { bytesRead } = await fd.read(data, offset, length - offset, start + offset);
            if (bytesRead === 0) throw new Error('short reviewer read');
            offset += bytesRead;
          }
          return data;
        };
        const readSettingsLine = async (start: number) => {
          const pieces: Buffer[] = [];
          while (start < size) {
            const data = await readRange(start, Math.min(CODEX_APPROVAL_CONTEXT_BYTES, size - start));
            const newline = data.indexOf(10);
            pieces.push(newline < 0 ? data : data.subarray(0, newline));
            if (newline >= 0) break;
            start += data.length;
          }
          return codexApprovalReviewerRecord(Buffer.concat(pieces).toString('utf8'), turnId) ?? {};
        };
        let end = size;
        let result: ReturnType<typeof codexApprovalLatestReviewerRecord>;
        while (end > 0 && !abandoned && performance.now() < deadline) {
          const start = Math.max(0, end - CODEX_APPROVAL_SCAN_WINDOW_BYTES);
          const data = await readRange(start, end - start);
          let first = 0, last = data.length;
          if (start > 0) {
            const newline = data.indexOf(10);
            first = newline < 0 ? last : newline + 1;
          }
          if (end < size) {
            const trailingStart = data.lastIndexOf(10) + 1;
            if (trailingStart >= first && trailingStart < data.length && codexApprovalSettingsPrefix(data.subarray(trailingStart).toString('utf8'))) {
              result = await readSettingsLine(start + trailingStart);
              break;
            }
            last = Math.max(first, trailingStart);
          }
          result = codexApprovalLatestReviewerRecord(data.subarray(first, last).toString('utf8'), turnId);
          if (result || start === 0) break;
          end -= CODEX_APPROVAL_CONTEXT_BYTES;
        }
        if (abandoned || performance.now() >= deadline) return undefined;
        const after = await fd.stat({ bigint: true });
        const pathAfter = await statAsync(path, { bigint: true });
        // A rewrite, replacement, truncation or concurrent append is not the
        // snapshot we read. Retry current bytes; never reuse an earlier user.
        if (signature(before) !== signature(after) || signature(before) !== signature(pathAfter)) continue;
        return result?.reviewer;
      } catch {
        const current = await statAsync(path, { bigint: true }).catch(() => undefined);
        if (current && (current.ino !== pathBefore.ino || current.size !== pathBefore.size
          || current.mtimeNs !== pathBefore.mtimeNs || current.ctimeNs !== pathBefore.ctimeNs)) continue;
        return undefined;
      } finally { await fd.close(); }
    }
    return undefined;
  };
  try {
    return await Promise.race([
      work().catch(() => undefined),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => { abandoned = true; resolve(undefined); }, Math.max(0, deadline - performance.now()));
      }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}
