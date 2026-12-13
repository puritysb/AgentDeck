import { describe, expect, it, vi } from 'vitest';
import { verifyCiResult } from '../ci-result-evidence.js';

const target = {
  repo: 'puritysb/AgentDeck',
  sha: 'd31c01ab54210e098921c2ce4d33bf648a222d7d',
  run: '879', attempt: '2', job: 'Test macOS', step: 'Run tests',
};
const run = {
  id: 879, run_attempt: 2, head_sha: target.sha, status: 'completed',
  repository: { full_name: target.repo },
};
const step = {
  number: 3, name: target.step, status: 'completed', conclusion: 'success',
  started_at: '2026-12-08T10:01:00Z', completed_at: '2026-12-08T10:02:00Z',
};
const job = {
  id: 900, name: target.job, run_id: 879, run_attempt: 2, head_sha: target.sha,
  status: 'completed', conclusion: 'success', steps: [step],
};
const read = (jobPatch = {}, stepPatch = {}) => vi.fn()
  .mockResolvedValueOnce(run)
  .mockResolvedValueOnce({ total_count: 1, jobs: [{ ...job, steps: [{ ...step, ...stepPatch }], ...jobPatch }] });

describe('exact CI evidence', () => {
  it('matches the attempt, job, and executed step by exact identity', async () => {
    const get = read({ head_sha: target.sha.toUpperCase() });
    const result = await verifyCiResult({ ...target, sha: target.sha.toUpperCase() }, get);
    expect(result).toMatchObject({ state: 'verified', reason: 'job_and_step_passed', jobId: 900, stepNumber: 3 });
    expect(get.mock.calls.map(call => call[0])).toEqual([
      'repos/puritysb/agentdeck/actions/runs/879/attempts/2',
      'repos/puritysb/agentdeck/actions/runs/879/attempts/2/jobs?per_page=100&page=1',
    ]);
  });

  it.each([
    ['wrong commit', { head_sha: 'a'.repeat(40) }],
    ['old attempt', { run_attempt: 1 }],
    ['wrong repository', { repository: { full_name: 'someone/else' } }],
    ['wrong run', { id: 877 }],
  ])('rejects %s even if jobs would pass', async (_name, patch) => {
    const get = vi.fn().mockResolvedValueOnce({ ...run, ...patch });
    expect(await verifyCiResult(target, get)).toMatchObject({ state: 'unverified', reason: 'run_identity_mismatch' });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('does not promote a jobless startup to completion', async () => {
    const get = vi.fn().mockResolvedValueOnce({ ...run, conclusion: 'startup_failure' })
      .mockResolvedValueOnce({ total_count: 0, jobs: [] });
    expect(await verifyCiResult(target, get)).toMatchObject({ state: 'unverified', reason: 'job_not_found' });
  });

  it.each(['skipped', 'failure', 'cancelled'])('does not pass a %s step', async conclusion => {
    expect(await verifyCiResult(target, read({}, { conclusion }))).toMatchObject({ state: 'not_met', reason: 'step_did_not_pass' });
  });

  it('does not treat a successful build step as the named test step', async () => {
    expect(await verifyCiResult(target, read({}, { name: 'Build' }))).toMatchObject({ state: 'unverified', reason: 'step_not_found' });
  });

  it('does not accept a successful step without recorded execution', async () => {
    expect(await verifyCiResult(target, read({}, { started_at: null }))).toMatchObject({ state: 'unverified', reason: 'missing_step_execution_times' });
  });

  it('rejects a job from the wrong attempt', async () => {
    expect(await verifyCiResult(target, read({ run_attempt: 1 }))).toMatchObject({ state: 'unverified', reason: 'job_identity_or_listing_mismatch' });
  });

  it('requires a complete, unambiguous job list', async () => {
    const truncated = vi.fn().mockResolvedValueOnce(run)
      .mockResolvedValueOnce({ total_count: 2, jobs: [job] })
      .mockResolvedValueOnce({ total_count: 2, jobs: [] });
    expect(await verifyCiResult(target, truncated)).toMatchObject({ state: 'unverified', reason: 'incomplete_jobs' });
    const ambiguous = vi.fn().mockResolvedValueOnce(run)
      .mockResolvedValueOnce({ total_count: 2, jobs: [job, { ...job, id: 901 }] });
    expect(await verifyCiResult(target, ambiguous)).toMatchObject({ state: 'unverified', reason: 'ambiguous_job' });
  });

  it('checks later pages rather than accepting or rejecting a partial listing', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({ ...job, id: 1_000 + index, name: `Other ${index}` }));
    const get = vi.fn().mockResolvedValueOnce(run)
      .mockResolvedValueOnce({ total_count: 101, jobs: firstPage })
      .mockResolvedValueOnce({ total_count: 101, jobs: [job] });
    expect(await verifyCiResult(target, get)).toMatchObject({ state: 'verified', jobId: job.id });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('will not infer a verdict from duplicate step names', async () => {
    expect(await verifyCiResult(target, read({ steps: [step, { ...step, number: 4 }] })))
      .toMatchObject({ state: 'unverified', reason: 'ambiguous_step' });
  });

  it('reports pending and inaccessible evidence separately', async () => {
    expect(await verifyCiResult(target, vi.fn().mockResolvedValueOnce({ ...run, status: 'in_progress' })))
      .toMatchObject({ state: 'pending', reason: 'attempt_not_finished' });
    expect(await verifyCiResult(target, vi.fn().mockRejectedValueOnce(new Error('private detail'))))
      .toMatchObject({ state: 'unverified', reason: 'github_evidence_unavailable' });
  });

  it('rejects an invalid target before any request', async () => {
    const get = vi.fn();
    expect(await verifyCiResult({ ...target, repo: '../AgentDeck' }, get)).toEqual({ state: 'unverified', reason: 'invalid_target' });
    expect(get).not.toHaveBeenCalled();
  });
});

describe('task-bound evidence', () => {
  it('checks the current attempt and PR after reading the step', async () => {
    const current = { ...run, pull_requests: [{ number: 22 }] };
    const get = read().mockResolvedValueOnce(current).mockResolvedValueOnce({ number: 22, head: { sha: target.sha } });
    expect((await verifyCiResult({ ...target, pr: '22' }, get, true)).state).toBe('verified');
    const changed = read().mockResolvedValueOnce(current).mockResolvedValueOnce({ number: 22, head: { sha: 'b'.repeat(40) } });
    expect((await verifyCiResult({ ...target, pr: '22' }, changed, true)).state).toBe('unverified');
    const rerun = read().mockResolvedValueOnce({ ...run, run_attempt: 3 });
    expect((await verifyCiResult(target, rerun, true)).reason).toBe('run_changed');
    expect((await verifyCiResult(target, read().mockRejectedValueOnce(new Error()), true)).state).toBe('unverified');
  });

  it('requires a declared active task and discards a late result after redeclaration', async () => {
    const { TaskCiChecks } = await import('../task-ci.js');
    const emit = vi.fn();
    const verify = vi.fn().mockResolvedValue({ state: 'verified', reason: 'job_and_step_passed' });
    const tasks = new TaskCiChecks(s => s === 'a' ? 't' : undefined, emit, verify);
    const declaration = { ...target, action: 'expect', sessionId: 'a' };
    const check = { action: 'check', sessionId: 'a', taskId: 't' };
    expect(await tasks.handle(check)).toHaveProperty('error');
    expect(await tasks.handle({ ...declaration, taskId: 'other' })).toHaveProperty('error');
    expect(await tasks.handle({ ...declaration, run: 123 })).toHaveProperty('error');
    await tasks.handle(declaration);
    expect(verify).not.toHaveBeenCalled();
    expect(await tasks.handle({ ...check, sessionId: 'b' })).toHaveProperty('error');
    const pending = tasks.handle(check);
    await tasks.handle({ ...declaration, attempt: '3' });
    expect(await pending).toEqual({ error: 'declaration_changed' });
    expect(emit).toHaveBeenCalledTimes(2);
    await tasks.handle(check);
    expect(verify).toHaveBeenLastCalledWith({ ...target, attempt: '3' });
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'scheduled', sessionId: 'a', taskId: 't', raw: expect.stringContaining('Task CI · verified'),
    }));
    expect(JSON.stringify(emit.mock.calls)).not.toContain(target.repo);
  });
});
