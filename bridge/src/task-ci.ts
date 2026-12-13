import { createHash } from 'node:crypto';
import type { TimelineEntry } from '@agentdeck/shared';
import { validCiTarget, verifyCiResult, type CiResultTarget, type CiResultEvidence } from './ci-result-evidence.js';

type Binding = { sessionId: string; taskId: string; target: CiResultTarget; checking: boolean };
type Result = { taskId: string; target: CiResultTarget; evidence: CiResultEvidence } | { error: string };

/** Only the local user can declare and check. A daemon restart drops the
 * authority to check, but timestamped receipts remain in timeline history. */
export class TaskCiChecks {
  private readonly bindings = new Map<string, Binding>();

  constructor(
    private readonly active: (session: string) => string | undefined | null,
    private readonly emit: (entry: TimelineEntry) => void,
    private readonly verify = (target: CiResultTarget) => verifyCiResult(target, undefined, true),
  ) {}

  async handle(body: Record<string, unknown>): Promise<Result> {
    const { sessionId, taskId, action } = body;
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 512) return { error: 'invalid_session' };
    if (action === 'expect') {
      const current = this.active(sessionId);
      if (!current || (taskId !== undefined && taskId !== current)) return { error: 'no_matching_active_task' };
      const { repo, sha, run, attempt, job, step, pr } = body;
      const target = { repo, sha, run, attempt, job, step, pr } as CiResultTarget;
      if (!validCiTarget(target)) return { error: 'invalid_target' };
      const binding = { sessionId, taskId: current, target, checking: false };
      this.bindings.delete(current);
      if (this.bindings.size >= 128) this.bindings.delete(this.bindings.keys().next().value!);
      this.bindings.set(current, binding);
      return this.record(binding, { state: 'unverified', reason: 'declared' });
    }
    if (action !== 'check' || typeof taskId !== 'string') return { error: 'invalid_check' };
    const binding = this.bindings.get(taskId);
    if (!binding || binding.sessionId !== sessionId) return { error: 'no_matching_declaration' };
    if (binding.checking) return { error: 'check_in_progress' };
    binding.checking = true;
    try {
      const evidence = await this.verify(binding.target);
      if (this.bindings.get(taskId) !== binding) return { error: 'declaration_changed' };
      return this.record(binding, evidence);
    } finally {
      binding.checking = false;
    }
  }

  private record({ sessionId, taskId, target }: Binding, evidence: CiResultEvidence): Result {
    const { run, attempt, sha } = target;
    // No private repo, job, step names or credentials on paired displays.
    const label = { verified: 'verified', not_met: 'not met', pending: 'pending', unverified: 'unverified' }[evidence.state];
    const key = createHash('sha256').update(JSON.stringify([sessionId, taskId, target])).digest('hex').slice(0, 12);
    const detail = evidence.stepNumber ? ` · job ${evidence.jobId} step ${evidence.stepNumber}` : '';
    this.emit({ ts: Date.now(), sessionId, taskId, type: 'scheduled', summaryKind: 'none',
      raw: `Task CI · ${label} · ${sha.slice(0, 12)} · run ${run}/${attempt}${detail} · ${evidence.reason} · ref ${key}` });
    return { taskId, target, evidence };
  }
}
