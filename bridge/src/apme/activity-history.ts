/**
 * Content-minimized, rebuildable activity history shared across daemon owners.
 *
 * The App Store daemon and CLI daemon intentionally keep separate SQLite
 * databases. They exchange this projection over authenticated loopback HTTP;
 * neither process opens or mutates the other's source DB. The cache may be
 * deleted at any time and rebuilt from the source rows on the next handover.
 */

import { deriveTaskTitle } from '@agentdeck/shared';
import { createHash } from 'crypto';
import { mkdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { request } from 'http';
import { getDataDir } from '../session-registry.js';
import { atomicWritePrivateFile } from '../private-files.js';
import type { ApmeStore } from './store.js';

export const APME_ACTIVITY_SCHEMA = 'agentdeck-activity/v1' as const;
const CACHE_FILE = 'apme-peer-activity.json';
const MAX_ROWS = 500;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const FUZZY_HANDOVER_GAP_MS = 5 * 60 * 1000;

export interface ApmeActivityRow {
  request?: string | null;
  result?: string | null;
  reply?: string | null;
  evaluation?: string | null;
  evaluatedAt?: number | null;
  turnUsage?: number[][];
  measuredTurns?: number | null;
  originKey: string;
  agentType: string;
  sessionId: string;
  taskIndex: number;
  projectName: string | null;
  modelId: string | null;
  task: string;
  startedAt: number;
  endedAt: number | null;
  durationMs: number;
  turnCount: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  overallScore: number | null;
  provenance: Array<'node' | 'swift'>;
}

export interface ApmeAgentActivitySummary {
  agentType: string;
  taskCount: number;
  durationMs: number;
  firstAt: number;
  lastAt: number;
}

export interface ApmeActivitySnapshot {
  schema: typeof APME_ACTIVITY_SCHEMA;
  capturedAt: number;
  rows: ApmeActivityRow[];
  agents: ApmeAgentActivitySummary[];
}

function canonicalAgent(value: string): string {
  const v = value.trim().toLowerCase();
  if (v === 'codex' || v === 'codex-app') return 'codex-cli';
  if (v === 'open-code') return 'opencode';
  return v || 'unknown';
}

function canonicalSession(agentType: string, value: string): string {
  let v = value.trim();
  const prefixes = agentType === 'codex-cli' ? ['codex:']
    : agentType === 'opencode' ? ['opencode:'] : [];
  for (const prefix of prefixes) {
    if (v.toLowerCase().startsWith(prefix)) v = v.slice(prefix.length);
  }
  return v || 'unknown';
}

function normalizedTask(value: string): string {
  return value.trim().replace(/\s+/g, ' ').slice(0, 2_000);
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

export function activityOriginKey(input: {
  agentType: string;
  sessionId: string;
  taskIndex: number;
  firstPrompt: string;
}): string {
  const agent = canonicalAgent(input.agentType);
  const session = canonicalSession(agent, input.sessionId);
  return `activity:v1:${digest(`${agent}\0${session}\0${input.taskIndex}\0${normalizedTask(input.firstPrompt)}`)}`;
}

export function localActivityRows(store: ApmeStore, limit = MAX_ROWS, includeReply = false): ApmeActivityRow[] {
  return store.activityRows(Math.min(Math.max(limit, 1), MAX_ROWS), includeReply).map((task) => {
    const agentType = canonicalAgent(String(task.agentType));
    const sessionId = canonicalSession(agentType, task.sessionId);
    const firstPrompt = normalizedTask(task.firstPrompt ?? '');
    const label = normalizedTask(task.summary ?? firstPrompt) || '(task details unavailable)';
    const endedAt = task.endedAt ?? null;
    return {
      originKey: activityOriginKey({ agentType, sessionId, taskIndex: task.taskIndex, firstPrompt }),
      agentType,
      sessionId,
      taskIndex: task.taskIndex,
      projectName: task.projectName ?? null,
      modelId: task.modelId ?? null,
      task: label.slice(0, 500),
      startedAt: task.startedAt,
      endedAt,
      durationMs: task.durationMs ?? 0,
      request: deriveTaskTitle(firstPrompt),
      result: normalizedTask(task.summary ?? '').slice(0, 500) || null,
      reply: includeReply && task.reply ? normalizedTask(task.reply) : null,
      evaluation: task.evaluation,
      evaluatedAt: task.evaluatedAt,
      measuredTurns: task.measuredTurns,
      turnUsage: task.turnUsageJson ? JSON.parse(task.turnUsageJson) : undefined,
      turnCount: task.turnCount,
      inputTokens: task.inputTokens ?? null,
      outputTokens: task.outputTokens ?? null,
      costUsd: task.costUsd ?? null,
      overallScore: task.overallScore ?? null,
      provenance: ['node'],
    };
  });
}

function intervalsTouch(a: ApmeActivityRow, b: ApmeActivityRow): boolean {
  const aEnd = a.endedAt ?? a.startedAt;
  const bEnd = b.endedAt ?? b.startedAt;
  return a.startedAt <= bEnd + FUZZY_HANDOVER_GAP_MS
    && b.startedAt <= aEnd + FUZZY_HANDOVER_GAP_MS;
}

function isSameActivity(a: ApmeActivityRow, b: ApmeActivityRow): boolean {
  // Even a deterministic key is not a native task id: task_index can reset
  // after a daemon restart and a user can repeat the same first prompt later.
  // Time agreement is therefore mandatory on every merge path.
  if (a.originKey === b.originKey) return intervalsTouch(a, b);
  // Conservative legacy/handover fallback: never match on text alone. Native
  // session + agent + task index must all agree, and the time intervals must
  // overlap or nearly touch. A resumed same-session task hours later remains
  // separate even when it repeats the same prompt.
  return a.agentType === b.agentType
    && a.sessionId === b.sessionId
    && a.taskIndex === b.taskIndex
    && intervalsTouch(a, b);
}

function quality(row: ApmeActivityRow): number {
  return (row.task && row.task !== '(task details unavailable)' ? 4 : 0)
    + (row.endedAt != null ? 2 : 0)
    + (row.modelId ? 1 : 0)
    + (row.overallScore != null ? 1 : 0)
    + (row.inputTokens != null || row.outputTokens != null || row.costUsd != null ? 1 : 0);
}

// Snapshots can make several round trips. Union complete turn intervals,
// never add task totals. Ambiguous overlaps retain the conservative rollup.
function ledger(row: ApmeActivityRow): number[][] | undefined {
  const turns = row.turnUsage;
  if (!Array.isArray(turns) || !turns.length || turns.length !== row.turnCount
    || !turns.every(t => Array.isArray(t) && t.length === 4 && t.every(Number.isSafeInteger)
      && t[0] >= 0 && t[1] >= t[0] && t[2] >= -1 && t[3] >= -1)) return;
  for (const [axis, total] of [[2, row.inputTokens], [3, row.outputTokens]] as const) {
    if (turns.reduce((n, t) => n + Math.max(0, t[axis]), 0) !== (total ?? 0)) return;
  }
  return turns;
}

function joinUsage(a: ApmeActivityRow, b: ApmeActivityRow): Partial<ApmeActivityRow> | undefined {
  const left = ledger(a), right = ledger(b);
  if (!left || !right) return;
  const turns: number[][] = [];
  for (const t of [...left, ...right].sort((x, y) => x[0] - y[0])) {
    const prev = turns.at(-1);
    if (prev && t[0] === prev[0]) {
      if (t[2] + t[3] > prev[2] + prev[3]) turns[turns.length - 1] = t;
    } else if (prev && t[0] < prev[1]) return;
    else turns.push(t);
  }
  const total = (axis: number) => turns.some(t => t[axis] >= 0)
    ? turns.reduce((n, t) => n + Math.max(0, t[axis]), 0) : null;
  const inputTokens = total(2), outputTokens = total(3);
  const durationMs = turns.reduce((n, t) => n + (t[1] - t[0]), 0);
  if (![inputTokens ?? 0, outputTokens ?? 0, durationMs].every(Number.isSafeInteger)) return;
  // An abandoned first fragment may be judged after the final turn.
  // Compare turn chronology before comparing judge timestamps.
  const delta = left[left.length - 1][0] - right[right.length - 1][0];
  const latest = delta > 0 ? a : delta < 0 ? b : undefined;
  const first = left[0][0] === right[0][0] ? (left.length <= right.length ? a : b)
    : left[0][0] < right[0][0] ? a : b;
  return { turnUsage: turns, turnCount: turns.length, inputTokens, outputTokens, durationMs,
    measuredTurns: turns.filter(t => t[2] >= 0 && t[3] >= 0).length,
    request: first.request ?? a.request ?? b.request,
    reply: latest ? latest.reply : b.reply ?? a.reply,
    ...(latest && { overallScore: latest.overallScore, result: latest.result, task: latest.task,
      evaluatedAt: latest.evaluatedAt, evaluation: latest.evaluation, endedAt: latest.endedAt }),
    costUsd: turns.length === left.length ? a.costUsd : turns.length === right.length ? b.costUsd : null };
}

function mergePair(a: ApmeActivityRow, b: ApmeActivityRow): ApmeActivityRow {
  const rich = quality(b) > quality(a) ? b : a;
  const other = rich === a ? b : a;
  const ended = [a.endedAt, b.endedAt].filter((v): v is number => typeof v === 'number');
  const startedAt = Math.min(a.startedAt, b.startedAt);
  const endedAt = ended.length ? Math.max(...ended) : null;
  // A score and its summary are one verdict. A later correction can lower it.
  const usage = (other.measuredTurns ?? 0) > (rich.measuredTurns ?? 0)
    || (rich.inputTokens == null && rich.outputTokens == null)
    || (rich.inputTokens === 0 && rich.outputTokens === 0
        && ((other.inputTokens ?? 0) > 0 || (other.outputTokens ?? 0) > 0)) ? other : rich;
  const verdict = b.overallScore != null && (a.overallScore == null || (b.evaluatedAt ?? 0) > (a.evaluatedAt ?? 0))
    ? b : a.overallScore != null ? a : (b.evaluatedAt ?? 0) > (a.evaluatedAt ?? 0) ? b : rich;
  return {
    ...rich,
    request: rich.request ?? other.request,
    result: verdict.result,
    reply: rich.reply ?? other.reply,
    evaluation: verdict.evaluation,
    evaluatedAt: verdict.evaluatedAt,
    measuredTurns: usage.measuredTurns,
    originKey: [a.originKey, b.originKey].sort()[0],
    projectName: rich.projectName ?? other.projectName,
    modelId: rich.modelId ?? other.modelId,
    task: verdict.result ?? (rich.task || other.task),
    startedAt,
    endedAt,
    // Durations already represent summed turn-working intervals. Rebuilding
    // from the merged wall-clock bounds would put user think time back in.
    durationMs: Math.max(a.durationMs, b.durationMs),
    turnCount: Math.max(a.turnCount, b.turnCount),
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    turnUsage: ledger(usage) ?? (other.turnCount === usage.turnCount ? ledger(other) : undefined),
    overallScore: verdict.overallScore,
    ...joinUsage(a, b),
    provenance: Array.from(new Set([...a.provenance, ...b.provenance])).sort() as Array<'node' | 'swift'>,
  };
}

export function mergeActivityRows(rows: ApmeActivityRow[], limit = MAX_ROWS): ApmeActivityRow[] {
  const merged: ApmeActivityRow[] = [];
  // A Stop recovered after takeover creates a task at receipt time.
  // Its first turn may have started minutes earlier on the other daemon.
  const chronological = rows.map(row => {
    const start = ledger(row)?.[0]?.[0];
    return start != null && start < row.startedAt ? { ...row, startedAt: start } : row;
  });
  for (const row of chronological.sort((a, b) => a.startedAt - b.startedAt || a.originKey.localeCompare(b.originKey))) {
    const index = merged.findIndex((candidate) => isSameActivity(candidate, row));
    if (index >= 0) merged[index] = mergePair(merged[index], row);
    else merged.push(row);
  }
  return merged.sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt) || a.originKey.localeCompare(b.originKey)).slice(0, limit);
}

export function summarizeActivity(rows: ApmeActivityRow[]): ApmeAgentActivitySummary[] {
  const groups = new Map<string, ApmeAgentActivitySummary>();
  for (const row of rows) {
    const existing = groups.get(row.agentType);
    const lastAt = row.endedAt ?? row.startedAt;
    if (!existing) {
      groups.set(row.agentType, {
        agentType: row.agentType, taskCount: 1, durationMs: row.durationMs,
        firstAt: row.startedAt, lastAt,
      });
    } else {
      existing.taskCount += 1;
      existing.durationMs += row.durationMs;
      existing.firstAt = Math.min(existing.firstAt, row.startedAt);
      existing.lastAt = Math.max(existing.lastAt, lastAt);
    }
  }
  return [...groups.values()].sort((a, b) => b.durationMs - a.durationMs || a.agentType.localeCompare(b.agentType));
}

function cachePath(): string { return join(getDataDir(), CACHE_FILE); }

export function loadPeerActivityRows(): ApmeActivityRow[] {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), 'utf8')) as Partial<ApmeActivitySnapshot>;
    if (parsed.schema !== APME_ACTIVITY_SCHEMA || !Array.isArray(parsed.rows)) return [];
    return parsed.rows.filter(isActivityRow).slice(0, MAX_ROWS);
  } catch {
    return [];
  }
}

export function savePeerActivityRows(rows: ApmeActivityRow[]): void {
  const merged = mergeActivityRows([...loadPeerActivityRows(), ...rows])
    .map(row => ({ ...row, reply: null }));
  const snapshot = makeActivitySnapshot(merged);
  const path = cachePath();
  mkdirSync(getDataDir(), { recursive: true });
  atomicWritePrivateFile(path, JSON.stringify(snapshot));
}

export function makeActivitySnapshot(rows: ApmeActivityRow[]): ApmeActivitySnapshot {
  const merged = mergeActivityRows(rows);
  return { schema: APME_ACTIVITY_SCHEMA, capturedAt: Date.now(), rows: merged, agents: summarizeActivity(merged) };
}

export function activitySnapshotForStore(store: ApmeStore, limit = MAX_ROWS, includeReply = false): ApmeActivitySnapshot {
  return makeActivitySnapshot([...localActivityRows(store, limit, includeReply), ...loadPeerActivityRows()]);
}

function isActivityRow(value: unknown): value is ApmeActivityRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.originKey === 'string'
    && typeof row.agentType === 'string'
    && typeof row.sessionId === 'string'
    && typeof row.taskIndex === 'number'
    && typeof row.task === 'string'
    && typeof row.startedAt === 'number'
    && typeof row.durationMs === 'number'
    && Array.isArray(row.provenance);
}

/** Capture a same-user Swift daemon's projection before asking it to yield.
 * Failure is deliberately non-blocking: activity sync must never prevent the
 * CLI daemon from taking over the port. */
export function capturePeerActivity(port: number, token: unknown): Promise<boolean> {
  const headers = typeof token === 'string' && token ? { Authorization: `Bearer ${token}` } : undefined;
  return new Promise((resolve) => {
    const req = request({
      hostname: '127.0.0.1', port, headers, path: '/apme/activity', method: 'GET', timeout: 2500,
    }, (res) => {
      if ((res.statusCode ?? 500) >= 300) { res.resume(); resolve(false); return; }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BODY_BYTES) { req.destroy(); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Partial<ApmeActivitySnapshot>;
          if (parsed.schema !== APME_ACTIVITY_SCHEMA || !Array.isArray(parsed.rows)) { resolve(false); return; }
          savePeerActivityRows(parsed.rows.filter(isActivityRow));
          resolve(true);
        } catch { resolve(false); }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.end();
  });
}
