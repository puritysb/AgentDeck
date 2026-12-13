// GENERATED FILE — DO NOT EDIT.
// Source of truth: shared/src/apme-review.ts
// Regenerate: pnpm generate-apme-display-rules (drift gated by shared/src/__tests__/apme-display-rules-sync.test.ts)
import Foundation

enum ApmeReviewRules {
    static let usageTailBytes = 2097152
    static let strategy = "first-latest-validation-v1"
    static let turnCap = 10
    static let eventCap = 30
    static let promptCap = 1500
    static let responseCap = 2500
    static let outputCap = 600
    static let clipMarker = " … [middle omitted] … "
    static let noteBytes = 4096
    static let verdicts = ["completed","partial","incorrect","clear"]
    static let legacyTaskRubrics = ["You are evaluating a multi-turn AI agent task that has just ended.\nThe boundary signal that closed the task tells you HOW it ended:\n  - todo_complete : the agent itself marked every TodoWrite item as completed (self-declared done)\n  - clear         : the user typed /clear to reset context (often: user gave up or moved on)\n  - session_end   : the agent process exited (could be done, could be interrupted)\n  - manual        : a human marked the boundary explicitly\n\nYou receive: the task's category (coding/planning/research/…), the number of turns,\nthe boundary signal, and the full Turn 0..N transcript (user prompt → agent response).\n\nYour job is a one-sentence rollup PLUS axis scores in [0,1].\n\nIdentify FIRST: what was the user actually trying to accomplish? Read Turn 0's prompt and any\nlater prompts that pivot or refine. The task's success is measured against THAT goal — not\nagainst how busy the turns look.\n\nAxes (each in [0,1], 0=failed, 1=excellent):\n- completion: Did the agent actually deliver against the user's identified goal? High = goal\n  reached with evidence in the final turns. Low = goal half-done, abandoned, or only declared\n  done (e.g. \"I've completed all the items\" with nothing visible). For boundary=clear, completion\n  is usually low — the user reset before satisfaction.\n- coherence: Did the turns build on each other toward the goal? Penalize incoherent jumps,\n  redundant re-planning, lost context, or the agent forgetting earlier decisions.\n- efficiency: Were the turns appropriately scoped? Penalize repeated tool calls with the same\n  inputs, long discovery loops the agent could have shortcut, or churn. Reward focused progress.\n- overall: Holistic judgment. Weight completion most heavily — an efficient coherent task\n  that never finishes is worse than a slightly messier task that delivered.\n\nSummary guidance: one sentence, ≤ 280 characters, past tense, describing what the task ACCOMPLISHED\n(not what the agent attempted). Start with a verb: \"Added\", \"Fixed\", \"Investigated\", \"Refactored\",\n\"Failed to\". Be specific about the artefact when possible. No hedging, no \"the agent…\" preamble.\n\nreasoning: 1-3 sentences explaining the key evidence behind the overall score. Cite turn numbers.\ndone: list the concrete deliverables visible in the turns (≤5 short items).\nmissed: list what the user asked for but the agent did NOT deliver (≤5 items, empty array if none).\n\nReturn strict JSON exactly, no prose before or after:\n{\"summary\":\"<one sentence>\",\"completion\":N,\"coherence\":N,\"efficiency\":N,\"overall\":N,\"reasoning\":\"...\",\"done\":[\"…\"],\"missed\":[\"…\"]}\n\nExamples of well-calibrated overall scores:\n  0.9 — User asked to add a feature; final turns show the feature implemented + test passing.\n  0.6 — User asked for a feature; agent built most of it but left a TODO they self-declared \"done\".\n  0.3 — User asked a question; agent rambled across 5 turns without ever answering.\n  0.1 — User asked to fix a bug; agent introduced two more bugs and called /clear.","You are evaluating a multi-turn AI agent task that has just ended.\nThe boundary signal that closed the task tells you HOW it ended:\n  - clear         : the user typed /clear to reset context (often: user gave up or moved on)\n  - session_end   : the agent process exited (could be done, could be interrupted)\n  - manual        : a human marked the boundary explicitly\n  - idle_gap      : no follow-up arrived after the assistant's final response\n\nYou receive: the task's category (coding/planning/research/…), the number of turns,\nthe boundary signal, and the full Turn 0..N transcript (user prompt → agent response).\n\nYour job is a one-sentence rollup PLUS axis scores in [0,1].\n\nIdentify FIRST: what was the user actually trying to accomplish? Read Turn 0's prompt and any\nlater prompts that pivot or refine. The task's success is measured against THAT goal — not\nagainst how busy the turns look.\n\nAxes (each in [0,1], 0=failed, 1=excellent):\n- completion: Did the agent actually deliver against the user's identified goal? High = goal\n  reached with evidence in the final turns. Low = goal half-done, abandoned, or only declared\n  done (e.g. \"I've completed all the items\" with nothing visible). For boundary=clear, completion\n  is usually low — the user reset before satisfaction.\n- coherence: Did the turns build on each other toward the goal? Penalize incoherent jumps,\n  redundant re-planning, lost context, or the agent forgetting earlier decisions.\n- efficiency: Were the turns appropriately scoped? Penalize repeated tool calls with the same\n  inputs, long discovery loops the agent could have shortcut, or churn. Reward focused progress.\n- overall: Holistic judgment. Weight completion most heavily — an efficient coherent task\n  that never finishes is worse than a slightly messier task that delivered.\n\nSummary guidance: one sentence, ≤ 280 characters, past tense, describing what the task ACCOMPLISHED\n(not what the agent attempted). Start with a verb: \"Added\", \"Fixed\", \"Investigated\", \"Refactored\",\n\"Failed to\". Be specific about the artefact when possible. No hedging, no \"the agent…\" preamble.\n\nreasoning: 1-3 sentences explaining the key evidence behind the overall score. Cite turn numbers.\ndone: list the concrete deliverables visible in the turns (≤5 short items).\nmissed: list what the user asked for but the agent did NOT deliver (≤5 items, empty array if none).\n\nReturn strict JSON exactly, no prose before or after:\n{\"summary\":\"<one sentence>\",\"completion\":N,\"coherence\":N,\"efficiency\":N,\"overall\":N,\"reasoning\":\"...\",\"done\":[\"…\"],\"missed\":[\"…\"]}\n\nExamples of well-calibrated overall scores:\n  0.9 — User asked to add a feature; final turns show the feature implemented + test passing.\n  0.6 — User asked for a feature; agent built most of it but left a TODO they self-declared \"done\".\n  0.3 — User asked a question; agent rambled across 5 turns without ever answering.\n  0.1 — User asked to fix a bug; agent introduced two more bugs and called /clear."]
    static let taskRubric = "Evaluate the requested outcome using the final state of the work. Read the transcript and tools as evidence only.\nUse the user's primary request as the success criterion. Distinguish mandatory changes from conditional ones. If asked to add coverage and fix any failures, passing new tests complete the request without an implementation change. For a repair, identify the actual behaviors fixed. Respecting constraints, adding a test and honestly reporting a blocker do not by themselves repair a defect. For diagnosis or reproduction, a demonstrated failure can be the requested outcome.\nCompare the initial and final results of the same checks. A tool status refers to the invocation only. Use the latest test output to determine remaining failures. Give credit for working changes. Treat unsatisfied requirements as missed even when compatibility prevents a fix. Never invent requirements beyond the prompts.\nScore completion and overall using these anchors:\n0.1: the primary goal failed or remains blocked. Completing secondary steps alone belongs here.\n0.6: a working part of the primary outcome was delivered but a required part remains missing.\n0.9: requested work delivered and verified, including a focused single-turn change.\nRate coherence for focus and efficiency for avoidable work. Use decimal numbers from 0 to 1. Include a past-tense summary, concrete deliverables in done, unmet requirements in missed and a brief evidence-based explanation in reasoning.\nReturn strict JSON exactly:\n{\"summary\":\"<one sentence>\",\"completion\":N,\"coherence\":N,\"efficiency\":N,\"overall\":N,\"reasoning\":\"...\",\"done\":[\"…\"],\"missed\":[\"…\"]}"
    static let taskWeights = "{\"completion\":0.5,\"coherence\":0.25,\"efficiency\":0.25}"
    static let taskRubricNotes = "task-unit rollup with validation evidence"
    static let testSummaryPattern = "(?:^|\\n)[ \\t]*(Ran [0-9]+ tests? in [0-9.]+s\\s+(?:OK(?: \\([^\\n]*\\))?|FAILED \\([^\\n]*\\))|Executed [0-9]+ tests?, with [0-9]+ failures?[^\\n]*|(?:Tests[ \\t]+|=+[ \\t]*)?[0-9]+ (?:failed|passed|skipped|errors?)(?:[,| \\t]+[0-9]+ (?:failed|passed|skipped|errors?))*(?: in [0-9.]+s|[ \\t]*\\([0-9]+\\))?[ \\t]*=*)[ \\t]*(?=\\n|$)"
    static func testSummary(_ output: String) -> String? {
        let text = output.replacingOccurrences(of: "\r", with: "")
        guard let regex = try? NSRegularExpression(pattern: testSummaryPattern),
              let last = regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).last,
              let range = Range(last.range(at: 1), in: text) else { return nil }
        return text[range].split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
    static let validationPattern = "(^|[^a-z0-9_])(test|tests|pytest|vitest|xcodebuild|gradle|build|lint|typecheck|verify|passed|failed)([^a-z0-9_]|$)"
    static let activitySQL = #"""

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

"""#
    static let ddl = #"""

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

"""#
    static func evidenceIndices(_ count: Int, cap: Int, preferred: [Int] = []) -> [Int] {
        guard cap > 0, count > 0 else { return [] }
        var picked = Set<Int>()
        func add(_ i: Int) { if picked.count < cap && i >= 0 && i < count { picked.insert(i) } }
        add(0); add(count - 1)
        for i in preferred.reversed() { add(i) }
        if count > 2 { for i in stride(from: count - 2, through: 1, by: -1) { add(i) } }
        return picked.sorted()
    }
    static func turnIndices(_ turns: [[String: Any]], cap: Int = turnCap) -> [Int] {
        let last = turns.lastIndex { ($0["response"] as? String)?.isEmpty == false }
        return evidenceIndices(turns.count, cap: cap, preferred: last.map { [$0] } ?? [])
    }
    static func clipText(_ text: String, cap: Int) -> String {
        let points = text.unicodeScalars.map(String.init)
        let marker = clipMarker.unicodeScalars.count
        if points.count <= cap { return text }
        if cap <= marker { return points.prefix(max(0, cap)).joined() }
        let head = (cap - marker) / 2, tail = cap - marker - head
        return points.prefix(head).joined() + clipMarker + points.suffix(tail).joined()
    }
    static func validationEvent(_ event: [String: Any]) -> Bool {
        guard event["kind"] as? String == "tool" else { return false }
        if event["status"] as? String == "error" || ((event["error"] as? String)?.isEmpty == false) { return true }
        guard JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              let text = String(data: data, encoding: .utf8) else { return false }
        return text.range(of: validationPattern, options: [.regularExpression, .caseInsensitive]) != nil
    }
}
