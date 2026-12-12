import { PROMPT_DECISION_HISTORY_LIMIT } from '@agentdeck/shared';
import { createHash } from 'node:crypto';
import type { PromptDecisionCommand, PromptDecisionResultEvent } from '@agentdeck/shared';

type Status = PromptDecisionResultEvent['status'];

/** One per requesting connection. The live gate, never this bounded receipt
 * history, decides whether an answer may still be consumed. */
export class PromptDecisions {
  private receipts = new Map<string, { digest: string; status: Status }>();

  decide(cmd: PromptDecisionCommand, consume: (session: string) => Status): Status {
    const { sessionId, promptInstanceId, decisionId, question, index } = cmd;
    if (![sessionId, promptInstanceId, decisionId, question].every(s => typeof s === 'string' && s.length)
      || !Number.isSafeInteger(index) || !(sessionId === 'openclaw-gateway'
        || /^observed:(claude|opencode):.+$/.test(sessionId))) return 'rejected';
    const digest = createHash('sha256').update(JSON.stringify([sessionId, promptInstanceId, question, index])).digest('hex');
    const previous = this.receipts.get(decisionId);
    if (previous) return previous.digest === digest ? previous.status : 'rejected';
    const status = consume(sessionId);
    if (this.receipts.size >= PROMPT_DECISION_HISTORY_LIMIT) this.receipts.delete(this.receipts.keys().next().value!);
    this.receipts.set(decisionId, { digest, status });
    return status;
  }
}
