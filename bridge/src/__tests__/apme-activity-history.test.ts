import { handoverPrompt, usageFromTail } from '../codex-rollout-response.js';
import { describe, expect, it } from 'vitest';
import {
  activityOriginKey,
  makeActivitySnapshot,
  mergeActivityRows,
  type ApmeActivityRow,
} from '../apme/activity-history.js';

function row(patch: Partial<ApmeActivityRow> = {}): ApmeActivityRow {
  return {
    originKey: 'activity:v1:a',
    agentType: 'codex-cli',
    sessionId: 'thread-1',
    taskIndex: 0,
    projectName: 'AgentDeck',
    modelId: null,
    task: 'Fix the parser',
    startedAt: 1_000,
    endedAt: 11_000,
    durationMs: 10_000,
    turnCount: 1,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    overallScore: null,
    provenance: ['node'],
    ...patch,
  };
}

describe('APME unified activity history', () => {
  it('requires evidence on both sides of takeover before reopening a Codex turn', () => {
    const rowAt = (second: number, type: string, payload: unknown) => JSON.stringify({
      timestamp: new Date(second * 1000).toISOString(), type, payload,
    });
    const tail = [
      rowAt(1, 'event_msg', { type: 'task_started' }),
      rowAt(2, 'response_item', { role: 'user', content: [{ type: 'input_text', text: 'fix tests' }] }),
      rowAt(4, 'event_msg', { type: 'token_count', info: {} }),
    ].join('\n');
    expect(handoverPrompt(tail, 3000)).toEqual({ prompt: 'fix tests', startedAt: 1000 });
    expect(handoverPrompt(tail, 5000)).toBeUndefined();
    expect(handoverPrompt(tail, 500)).toBeUndefined();
    expect(handoverPrompt(tail.slice(tail.indexOf('\n')), 3000)).toBeUndefined();
  });

  it('unions distinct turns once even after multiple peer cache round trips', () => {
    const a = row({ request: 'first', endedAt: null, overallScore: 1, evaluatedAt: 30000, inputTokens: 47106, outputTokens: 275,
      turnUsage: [[1000, 11000, 47106, 275]] });
    const b = row({ startedAt: 402000, endedAt: 403000, inputTokens: 51730, outputTokens: 210,
      reply: 'five passed', overallScore: 0.6, evaluatedAt: 21000, turnUsage: [[12000, 20000, 51730, 210]], provenance: ['swift'] });
    const once = mergeActivityRows([a, b]);
    const replay = mergeActivityRows([...once, b, a, ...once]);
    expect(replay).toHaveLength(1);
    expect(replay[0]).toMatchObject({ inputTokens: 98836, outputTokens: 485, turnCount: 2,
      measuredTurns: 2, durationMs: 18000, overallScore: 0.6, request: 'first', reply: 'five passed' });
    const ambiguous = { ...b, turnUsage: [[10500, 20000, 51730, 210]] };
    expect(mergeActivityRows([a, ambiguous])[0].turnCount).toBe(1);
  });

  it('uses the same deterministic identity contract as the Swift mirror', () => {
    expect(activityOriginKey({
      agentType: 'codex-cli', sessionId: 'codex:thread-1', taskIndex: 3,
      firstPrompt: '  Fix   the parser  ',
    })).toBe('activity:v1:da0d9af3fd0f247f1befac63');
  });

  it('collapses exact duplicates and keeps the richer fields without summing them', () => {
    const merged = mergeActivityRows([
      row(),
      row({
        provenance: ['swift'], modelId: 'gpt-5', endedAt: 12_000,
        durationMs: 11_000, inputTokens: 100, overallScore: 0.8,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      modelId: 'gpt-5', endedAt: 12_000, durationMs: 11_000,
      inputTokens: 100, overallScore: 0.8, provenance: ['node', 'swift'],
    });
  });

  it('stitches a handover fragment only when native session/task and time agree', () => {
    const near = row({ originKey: 'activity:v1:b', startedAt: 12_000, endedAt: 20_000, provenance: ['swift'] });
    const hoursLater = row({ startedAt: 8 * 60 * 60 * 1000, endedAt: null, provenance: ['swift'] });
    expect(mergeActivityRows([row(), near])).toHaveLength(1);
    expect(mergeActivityRows([row(), hoursLater])).toHaveLength(2);
  });

  it('builds one glanceable per-agent total after dedup', () => {
    const snapshot = makeActivitySnapshot([
      row(),
      row({ originKey: 'activity:v1:2', agentType: 'claude-code', sessionId: 's2', durationMs: 4_000 }),
    ]);
    expect(snapshot.agents).toEqual([
      expect.objectContaining({ agentType: 'codex-cli', taskCount: 1, durationMs: 10_000 }),
      expect.objectContaining({ agentType: 'claude-code', taskCount: 1, durationMs: 4_000 }),
    ]);
  });

  it('replaces an old zero aggregate with recovered usage without adding both copies', () => {
    const stale = row({ inputTokens: 0, outputTokens: 0, measuredTurns: 1 });
    const repaired = row({ inputTokens: 21998, outputTokens: 14, measuredTurns: 1 });
    for (const rows of [[stale, repaired], [repaired, stale]]) {
      expect(mergeActivityRows(rows)).toEqual([expect.objectContaining({ inputTokens: 21998, outputTokens: 14 })]);
    }
  });

  it('keeps a corrected lower score together with its result across owners', () => {
    const merged = mergeActivityRows([
      row({ overallScore: 0.9, result: 'old', evaluatedAt: 12_000 }),
      row({ overallScore: 0.5, result: 'partial', evaluatedAt: 14_000, provenance: ['swift'] }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ overallScore: 0.5, result: 'partial' });
  });

  it('counts unique per-message usage and rejects an incomplete tail', () => {
    const stamp = '2026-01-01T00:00:00.000Z';
    const start = Date.parse(stamp);
    const line = (obj: object) => JSON.stringify({ timestamp: stamp, ...obj });
    const event = (payload: object) => line({ type: 'event_msg', payload });
    const token = (n: number) => event({ type: 'token_count', info: {
      total_token_usage: { total_tokens: n }, last_token_usage: { input_tokens: 8, output_tokens: 2 },
    } });
    const tail = [token(90), event({ type: 'task_started' }), token(100), token(100), token(110)].join('\n');
    expect(usageFromTail(tail, true, start)).toMatchObject({ inputTokens: 16, outputTokens: 4 });
    const later = token(120).replace(stamp, new Date(start + 2000).toISOString());
    expect(usageFromTail(tail + '\n' + later, true, start, start + 1000)).toMatchObject({ inputTokens: 16, outputTokens: 4 });
    expect(usageFromTail(token(100), true, start)).toBeNull();
    const msg = line({ type: 'assistant', message: { id: 'm', usage: {
      input_tokens: 2, output_tokens: 5, cache_read_input_tokens: 9, cache_creation_input_tokens: 1,
    } } });
    expect(usageFromTail([line({ type: 'user', message: { content: 'go' } }), msg, msg].join('\n'), false, start))
      .toMatchObject({ inputTokens: 12, outputTokens: 5 });
  });
});
