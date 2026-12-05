import { describe, expect, it } from 'vitest';
import { verifyRemediation, workflowHealth } from '../security-pipeline-health.mjs';

const now = Date.parse('2026-11-03T10:00:00Z');
const date = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
const workflow = { path: '.github/workflows/security-scan.yml', state: 'active', created_at: date(2) };
const success = { id: 1, status: 'completed', conclusion: 'success', updated_at: date(1), created_at: date(1), html_url: 'https://github.com/fixture/run/1' };

describe('security pipeline freshness', () => {
  it('keeps an absent first scheduled run unverified despite a manual success', () => {
    expect(workflowHealth(workflow, [success], [], now).status).toBe('unverified');
  });
  it('fails when no scheduled run arrived before the startup deadline', () => {
    expect(workflowHealth({ ...workflow, created_at: date(27) }, [success], [], now).status).toBe('failed');
  });
  it('requires recent successful scheduled and general execution evidence', () => {
    expect(workflowHealth(workflow, [success], [success], now).status).toBe('healthy');
    expect(workflowHealth(workflow, [success], [{ ...success, updated_at: date(27) }], now).status).toBe('failed');
    expect(workflowHealth(workflow, [{ ...success, updated_at: date(27) }], [success], now).status).toBe('failed');
  });
  it('does not hide a failed scan behind an earlier success', () => {
    expect(workflowHealth(workflow, [{ ...success, id: 2, conclusion: 'failure' }, success], [success], now).status).toBe('failed');
  });
  it('fails closed for disabled workflows, invalid evidence and stuck execution', () => {
    expect(workflowHealth({ ...workflow, state: 'disabled_manually' }, [success], [success], now).status).toBe('failed');
    expect(() => workflowHealth(workflow, [success], [{ ...success, updated_at: 'invalid' }], now)).toThrow();
    expect(workflowHealth(workflow, [{ ...success, id: 2, status: 'in_progress', created_at: date(2) }, success], [success], now).status).toBe('failed');
  });
  it('measures a retry from its own start without extending the original queue deadline', () => {
    const retry = { ...success, id: 2, status: 'in_progress', run_attempt: 2, created_at: date(10) };
    expect(workflowHealth(workflow, [{ ...retry, run_started_at: date(0.5) }, success], [success], now).status).toBe('healthy');
    expect(workflowHealth(workflow, [{ ...retry, run_started_at: date(2) }, success], [success], now).status).toBe('failed');
    expect(workflowHealth(workflow, [retry, success], [success], now).status).toBe('failed');
    expect(workflowHealth(workflow, [{ ...retry, run_attempt: 1, run_started_at: date(0.5) }, success], [success], now).status).toBe('failed');
  });
});

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const mergeSha = 'c'.repeat(40);
const lockDigest = 'd'.repeat(64);
const policyDigest = 'e'.repeat(64);
const advisory = 'GHSA-w3gc-668g-rf8f';

function recoveryFixture() {
  const stamp = new Date().toISOString();
  const ref = { id: 100 };
  const repo = { full_name: 'puritysb/AgentDeck', default_branch: 'master', ...ref };
  const pr = { number: 863, base: { ref: 'master', repo: ref, sha: baseSha },
    head: { ref: 'fix/cross-spawn-7.1.1-security', repo: ref, sha: headSha } };
  const fields = { path: '.github/workflows/security-scan.yml', repository: ref, head_repository: ref, run_attempt: 1 };
  const scheduled = { ...fields, id: 25, event: 'schedule', status: 'completed', conclusion: 'failure',
    head_sha: baseSha, head_branch: 'master', updated_at: stamp };
  const candidate = { ...fields, id: 26, event: 'pull_request', head_sha: headSha,
    head_branch: pr.head.ref, pull_requests: [structuredClone(pr)] };
  const audit = (conclusion: string) => ({ name: 'Dependency audit', status: 'completed', conclusion,
    started_at: stamp, completed_at: stamp, steps: [
      { name: 'Set up job', conclusion: 'success' },
      { name: 'Run pnpm security:audit', conclusion },
      { name: 'Publish audit summary', conclusion: 'success' },
    ] });
  const scheduledJobs = [audit('failure'), ...[
    'AgentDeck token detection', 'ESP32 dependency inventory', 'Python dependency audit',
    'Android runtime dependency audit', 'Rust dependency audit',
  ].map(name => ({ name, status: 'completed', conclusion: 'success', steps: [] }))];
  const candidateJobs = [audit('success')];
  const clean = { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
    findings: [] as Array<{advisory: string; severity: string; blocking: boolean}>, blocked: false };
  const receipt = (commit: string, lockfileSha256: string) => ({ commit, lockfileSha256, policySha256: policyDigest,
    capturedAt: stamp, scopes: { all: structuredClone(clean), production: structuredClone(clean) } });
  const scheduledReceipt = receipt(baseSha, 'f'.repeat(64));
  scheduledReceipt.scopes.all = { counts: { ...clean.counts, high: 1 }, blocked: true,
    findings: [{ advisory, severity: 'high', blocking: true }] };
  const candidateReceipt = receipt(mergeSha, lockDigest);
  const artifact = (run: typeof scheduled | typeof candidate) => ({
    id: run.id, name: 'dependency-audit', size_in_bytes: 100, digest: `sha256:${'f'.repeat(64)}`,
    expired: false, created_at: stamp, workflow_run: { id: run.id, head_sha: run.head_sha, head_branch: run.head_branch,
      repository_id: ref.id, head_repository_id: ref.id },
  });
  const candidateArtifact = artifact(candidate);
  const map: Record<string, unknown> = {
    'actions/runs/25/attempts/1/jobs?per_page=100': { jobs: scheduledJobs },
    'actions/runs/26/attempts/1/jobs?per_page=100': { jobs: candidateJobs },
    'actions/runs/25/artifacts?per_page=100': { total_count: 1, artifacts: [artifact(scheduled)] },
    'actions/runs/26/artifacts?per_page=100': { total_count: 1, artifacts: [candidateArtifact] },
    [`actions/workflows/security-scan.yml/runs?event=pull_request&head_sha=${headSha}&per_page=10`]: {
      workflow_runs: [candidate],
    },
  };
  return { args: { get: async (endpoint: string) => map[endpoint], readReceipt: ({ id }: { id: number }) =>
    id === scheduled.id ? scheduledReceipt : candidateReceipt, scheduled, pr, repo, mergeSha, lockDigest, policyDigest,
    deadline: Date.now() - 1 }, scheduledJobs, candidateJobs, candidate, candidateArtifact, candidateReceipt, scheduledReceipt };
}

describe('cross-spawn dependency remediation evidence', () => {
  it('accepts the exact successful PR audit and identifies the recovered scheduled run', async () => {
    const { args } = recoveryFixture();
    const evidence = await verifyRemediation(args);
    expect(evidence).toEqual({ scheduledRun: 25, scheduledAttempt: 1, candidateRun: 26, candidateAttempt: 1,
      candidateCommit: mergeSha, resolvedAdvisories: [advisory] });
    const scheduled = { ...args.scheduled, updated_at: date(2) };
    expect(workflowHealth(workflow, [scheduled], [scheduled], now).status).toBe('failed');
    expect(workflowHealth(workflow, [scheduled], [scheduled], now, 0, evidence).status).toBe('healthy');
    expect(workflowHealth(workflow, [scheduled], [{ ...scheduled, updated_at: date(27) }], now, 0, evidence).status).toBe('failed');
    expect(workflowHealth(workflow, [{ ...scheduled, id: 24 }, scheduled], [scheduled], now, 0, evidence).status).toBe('failed');
    expect(workflowHealth(workflow, [{ ...scheduled, run_attempt: 2 }], [scheduled], now, 0, evidence).status).toBe('failed');
    expect(workflowHealth({ ...workflow, path: '.github/workflows/codeql.yml' },
      [scheduled], [scheduled], now, 0, evidence).status).toBe('failed');
  });

  it('requires PR #863, the same repository and the scheduled scan of the PR base', async () => {
    const { args } = recoveryFixture();
    await expect(verifyRemediation({ ...args, pr: { ...args.pr, number: 858 } })).rejects.toThrow('restricted');
    await expect(verifyRemediation({ ...args, pr: { ...args.pr, head: { ...args.pr.head, repo: { id: 999 } } } }))
      .rejects.toThrow('restricted');
    await expect(verifyRemediation({ ...args, scheduled: { ...args.scheduled, head_sha: headSha } }))
      .rejects.toThrow('PR base');
  });

  it('refuses non-audit and incomplete scheduled failures', async () => {
    const fixture = recoveryFixture();
    fixture.scheduledJobs[1].conclusion = 'failure';
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('Another scheduled scan job');
    fixture.scheduledJobs[1].conclusion = 'success';
    fixture.scheduledJobs[0].steps[0].conclusion = 'failure';
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('expected step outcomes');
    fixture.scheduledJobs[0].steps[0].conclusion = 'success';
    fixture.scheduledReceipt.scopes.all = structuredClone(fixture.scheduledReceipt.scopes.production);
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('no blocking advisory');
  });

  it('refuses a missing, stale, wrong-commit, or failed candidate audit', async () => {
    const fixture = recoveryFixture();
    fixture.candidate.pull_requests[0].base.sha = headSha;
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('did not arrive');
    fixture.candidate.pull_requests[0].base.sha = baseSha;
    fixture.candidateArtifact.created_at = date(27);
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('expected run and job attempt');
    fixture.candidateArtifact.created_at = fixture.candidateReceipt.capturedAt;
    fixture.candidateReceipt.commit = headSha;
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('expected commit, policy and job');
    fixture.candidateReceipt.commit = mergeSha;
    fixture.candidateJobs[0].conclusion = 'failure';
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('expected step outcomes');
  });

  it('requires unchanged policy, exact candidate lockfile and disappearance of the advisory itself', async () => {
    const fixture = recoveryFixture();
    fixture.candidateReceipt.policySha256 = '9'.repeat(64);
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('expected commit, policy and job');
    fixture.candidateReceipt.policySha256 = policyDigest;
    fixture.candidateReceipt.lockfileSha256 = fixture.scheduledReceipt.lockfileSha256;
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('has not resolved');
    fixture.candidateReceipt.lockfileSha256 = lockDigest;
    fixture.candidateReceipt.scopes.all.counts.high = 1;
    fixture.candidateReceipt.scopes.all.findings = [{ advisory, severity: 'high', blocking: false }];
    await expect(verifyRemediation(fixture.args)).rejects.toThrow('has not resolved');
  });
});
