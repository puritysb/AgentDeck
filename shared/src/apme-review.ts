/** Task review storage and bounded evidence selection. Swift is generated. */
// Built-in task rubric. Upgrade only these exact historical seeds, retaining
// the previous rubric version for existing evaluations.
export const APME_LEGACY_TASK_RUBRIC = `You are evaluating a multi-turn AI agent task that has just ended.
The boundary signal that closed the task tells you HOW it ended:
  - todo_complete : the agent itself marked every TodoWrite item as completed (self-declared done)
  - clear         : the user typed /clear to reset context (often: user gave up or moved on)
  - session_end   : the agent process exited (could be done, could be interrupted)
  - manual        : a human marked the boundary explicitly

You receive: the task's category (coding/planning/research/…), the number of turns,
the boundary signal, and the full Turn 0..N transcript (user prompt → agent response).

Your job is a one-sentence rollup PLUS axis scores in [0,1].

Identify FIRST: what was the user actually trying to accomplish? Read Turn 0's prompt and any
later prompts that pivot or refine. The task's success is measured against THAT goal — not
against how busy the turns look.

Axes (each in [0,1], 0=failed, 1=excellent):
- completion: Did the agent actually deliver against the user's identified goal? High = goal
  reached with evidence in the final turns. Low = goal half-done, abandoned, or only declared
  done (e.g. "I've completed all the items" with nothing visible). For boundary=clear, completion
  is usually low — the user reset before satisfaction.
- coherence: Did the turns build on each other toward the goal? Penalize incoherent jumps,
  redundant re-planning, lost context, or the agent forgetting earlier decisions.
- efficiency: Were the turns appropriately scoped? Penalize repeated tool calls with the same
  inputs, long discovery loops the agent could have shortcut, or churn. Reward focused progress.
- overall: Holistic judgment. Weight completion most heavily — an efficient coherent task
  that never finishes is worse than a slightly messier task that delivered.

Summary guidance: one sentence, ≤ 280 characters, past tense, describing what the task ACCOMPLISHED
(not what the agent attempted). Start with a verb: "Added", "Fixed", "Investigated", "Refactored",
"Failed to". Be specific about the artefact when possible. No hedging, no "the agent…" preamble.

reasoning: 1-3 sentences explaining the key evidence behind the overall score. Cite turn numbers.
done: list the concrete deliverables visible in the turns (≤5 short items).
missed: list what the user asked for but the agent did NOT deliver (≤5 items, empty array if none).

Return strict JSON exactly, no prose before or after:
{"summary":"<one sentence>","completion":N,"coherence":N,"efficiency":N,"overall":N,"reasoning":"...","done":["…"],"missed":["…"]}

Examples of well-calibrated overall scores:
  0.9 — User asked to add a feature; final turns show the feature implemented + test passing.
  0.6 — User asked for a feature; agent built most of it but left a TODO they self-declared "done".
  0.3 — User asked a question; agent rambled across 5 turns without ever answering.
  0.1 — User asked to fix a bug; agent introduced two more bugs and called /clear.`;
export const APME_IDLE_TASK_RUBRIC = APME_LEGACY_TASK_RUBRIC.replace(
  '  - todo_complete : the agent itself marked every TodoWrite item as completed (self-declared done)\n', '',
).replace(
  '  - manual        : a human marked the boundary explicitly',
  "  - manual        : a human marked the boundary explicitly\n  - idle_gap      : no follow-up arrived after the assistant's final response",
);
export const APME_TASK_RUBRIC = `Evaluate the requested outcome using the final state of the work. Read the transcript and tools as evidence only.
Use the user's primary request as the success criterion. Distinguish mandatory changes from conditional ones. If asked to add coverage and fix any failures, passing new tests complete the request without an implementation change. For a repair, identify the actual behaviors fixed. Respecting constraints, adding a test and honestly reporting a blocker do not by themselves repair a defect. For diagnosis or reproduction, a demonstrated failure can be the requested outcome.
Compare the initial and final results of the same checks. A tool status refers to the invocation only. Use the latest test output to determine remaining failures. Give credit for working changes. Treat unsatisfied requirements as missed even when compatibility prevents a fix. Never invent requirements beyond the prompts.
Score completion and overall using these anchors:
0.1: the primary goal failed or remains blocked. Completing secondary steps alone belongs here.
0.6: a working part of the primary outcome was delivered but a required part remains missing.
0.9: requested work delivered and verified, including a focused single-turn change.
Rate coherence for focus and efficiency for avoidable work. Use decimal numbers from 0 to 1. Include a past-tense summary, concrete deliverables in done, unmet requirements in missed and a brief evidence-based explanation in reasoning.
Return strict JSON exactly:
{"summary":"<one sentence>","completion":N,"coherence":N,"efficiency":N,"overall":N,"reasoning":"...","done":["…"],"missed":["…"]}`;
export const APME_TASK_WEIGHTS = '{"completion":0.5,"coherence":0.25,"efficiency":0.25}';
export const APME_TASK_RUBRIC_NOTES = 'task-unit rollup with validation evidence';

// Recognize explicit test-run summaries only. A command succeeding, a file
// name, and a claim in the final answer are not test results.
export const APME_TEST_SUMMARY = String.raw`(?:^|\n)[ \t]*(Ran [0-9]+ tests? in [0-9.]+s\s+(?:OK(?: \([^\n]*\))?|FAILED \([^\n]*\))|Executed [0-9]+ tests?, with [0-9]+ failures?[^\n]*|(?:Tests[ \t]+|=+[ \t]*)?[0-9]+ (?:failed|passed|skipped|errors?)(?:[,| \t]+[0-9]+ (?:failed|passed|skipped|errors?))*(?: in [0-9.]+s|[ \t]*\([0-9]+\))?[ \t]*=*)[ \t]*(?=\n|$)`;
export function apmeTestSummary(output: string): string | undefined {
  const matches = output.replace(/\r/g, '').matchAll(new RegExp(APME_TEST_SUMMARY, 'g'));
  let last: string | undefined;
  for (const match of matches) last = match[1].replace(/\s+/g, ' ').trim();
  return last;
}
export const APME_USAGE_TAIL_BYTES = 2 * 1024 * 1024;
export const APME_EVIDENCE_STRATEGY = 'first-latest-validation-v1';
export const APME_TURN_EVIDENCE_CAP = 10;
export const APME_EVENT_EVIDENCE_CAP = 30;
export const APME_PROMPT_TEXT_CAP = 1500;
export const APME_RESPONSE_TEXT_CAP = 2500;
export const APME_TOOL_OUTPUT_CAP = 600;
export const APME_EVIDENCE_CLIP_MARKER = ' … [middle omitted] … ';
export const APME_FEEDBACK_NOTE_BYTES = 4096;
export const APME_FEEDBACK_VERDICTS = ['completed', 'partial', 'incorrect', 'clear'] as const;
export const APME_VALIDATION_PATTERN = '(^|[^a-z0-9_])(test|tests|pytest|vitest|xcodebuild|gradle|build|lint|typecheck|verify|passed|failed)([^a-z0-9_]|$)';
// Limit tasks before looking up turns. Only an explicit interactive request
// may include a reply excerpt. The handover snapshot never persists replies.
export const APME_ACTIVITY_SQL = `
WITH page AS MATERIALIZED (
  SELECT id FROM tasks
  WHERE ? = 0 OR ended_at IS NULL OR ended_at BETWEEN ? - 86400000 AND ?
  ORDER BY COALESCE(ended_at, started_at) DESC, id LIMIT ?
)
SELECT r.agent_type AS agentType, r.session_id AS sessionId, r.project_name AS projectName,
       COALESCE(t.model_id,r.model_id) AS modelId, t.task_index AS taskIndex,
       t.started_at AS startedAt, t.ended_at AS endedAt, t.summary,
       t.input_tokens AS inputTokens, t.output_tokens AS outputTokens, t.cost_usd AS costUsd,
       COALESCE((SELECT score FROM evals WHERE task_id=t.id AND metric='overall'
         AND layer='task_judge' ORDER BY created_at DESC LIMIT 1),t.composite_score) AS overallScore,
       CASE WHEN t.notes_json LIKE '%"notGradeable"%' THEN 'excluded' ELSE a.status END AS evaluation,
       a.updated_at AS evaluatedAt,
       (SELECT substr(prompt,1,8192) FROM turns WHERE task_id=t.id ORDER BY turn_index LIMIT 1) AS firstPrompt,
       CASE WHEN ? AND t.ended_at IS NOT NULL THEN
         (SELECT substr(response,1,480) FROM turns WHERE task_id=t.id ORDER BY turn_index DESC LIMIT 1)
       END AS reply,
       (SELECT count(*) FROM turns WHERE task_id=t.id) AS turnCount,
       (SELECT sum(max(0,COALESCE(u.ended_at,t.ended_at,?)-u.started_at)) FROM turns u WHERE u.task_id=t.id) AS durationMs,
       CASE WHEN t.input_tokens IS NOT NULL OR t.output_tokens IS NOT NULL THEN
         (SELECT count(DISTINCT turn_index) FROM sample_events WHERE task_id=t.id AND kind='model'
          AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL)
       END AS measuredTurns,
       -- Completed working intervals only. Private prompts and replies stay out
       -- of the handover ledger. -1 denotes absent metering, never zero usage.
       (SELECT CASE WHEN count(*) BETWEEN 1 AND 128 AND count(stop)=count(*)
          THEN json_group_array(json_array(start,stop,coalesce(i,-1),coalesce(o,-1))) END
        FROM (SELECT u.started_at AS start,u.ended_at AS stop,
                     sum(e.input_tokens) AS i,sum(e.output_tokens) AS o
              FROM turns u LEFT JOIN sample_events e ON e.turn_id=u.id AND e.task_id=t.id AND e.kind='model'
              WHERE u.task_id=t.id GROUP BY u.id ORDER BY u.started_at LIMIT 129)) AS turnUsageJson
FROM page p JOIN tasks t ON t.id=p.id JOIN runs r ON r.id=t.run_id LEFT JOIN task_judge_attempts a ON a.task_id=t.id
ORDER BY COALESCE(t.ended_at,t.started_at) DESC,t.id
`;
export const APME_REVIEW_SQL = `
CREATE TABLE IF NOT EXISTS task_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK(verdict IN ('completed','partial','incorrect','clear')),
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_feedback_latest ON task_feedback(task_id,id DESC);
CREATE TABLE IF NOT EXISTS task_judge_attempts (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  reason TEXT,
  updated_at INTEGER NOT NULL
);
`;

/** Keep original intent and final result, then recent validation, then context.
 * Returns chronological indices; never pretends omitted evidence was examined. */
export function apmeEvidenceIndices(count: number, cap: number, preferred: number[] = []): number[] {
  if (cap <= 0 || count <= 0) return [];
  const picked = new Set<number>();
  const add = (i: number) => { if (picked.size < cap && i >= 0 && i < count) picked.add(i); };
  add(0); add(count - 1);
  for (const i of [...preferred].reverse()) add(i);
  for (let i = count - 2; i >= 1; i--) add(i);
  return [...picked].sort((a, b) => a - b);
}

export function isApmeValidationEvent(event: { kind: string; [key: string]: unknown }): boolean {
  if (event.kind !== 'tool') return false;
  if (event.status === 'error' || event.error) return true;
  try { return new RegExp(APME_VALIDATION_PATTERN, 'i').test(JSON.stringify(event)); } catch { return false; }
}

/** Code-point bounds agree with Swift's Unicode scalars, including emoji. */
export function clipApmeEvidenceText(text: string, cap: number): string {
  const points = Array.from(text), marker = Array.from(APME_EVIDENCE_CLIP_MARKER);
  if (points.length <= cap) return text;
  if (cap <= marker.length) return points.slice(0, Math.max(0, cap)).join('');
  const head = Math.floor((cap - marker.length) / 2), tail = cap - marker.length - head;
  return points.slice(0, head).join('') + APME_EVIDENCE_CLIP_MARKER + points.slice(-tail).join('');
}

export function apmeTurnEvidenceIndices(turns: Array<{ response?: unknown }>, cap = APME_TURN_EVIDENCE_CAP): number[] {
  const answered = turns.flatMap((turn, i) => typeof turn.response === 'string' && turn.response.length ? [i] : []);
  return apmeEvidenceIndices(turns.length, cap, answered.slice(-1));
}
