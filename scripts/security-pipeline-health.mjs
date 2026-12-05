import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const SECURITY_FRESHNESS = {
  'security-scan.yml': { hours: 26, name: 'Dependency scans' },
  'codeql.yml': { hours: 24 * 8, name: 'CodeQL' },
};

function latestCompleted(runs, currentRunId) {
  return runs.find(r => r.id !== currentRunId && r.status === 'completed' && r.conclusion !== 'cancelled');
}

/** A manual/push success never supplies evidence that cron itself ran. */
export function workflowHealth(workflow, runs, scheduled, now = Date.now(), currentRunId = 0, remediation = null) {
  const age = (value) => {
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp) || timestamp > now) throw new Error('Invalid workflow timestamp');
    return now - timestamp;
  };
  const policy = SECURITY_FRESHNESS[workflow.path.split('/').at(-1)];
  if (!policy || !Array.isArray(runs) || !Array.isArray(scheduled)) throw new Error('Invalid workflow inventory');
  const messages = [];
  let status = 'healthy';
  const fail = (message) => { status = 'failed'; messages.push(message); };
  if (workflow.state !== 'active') fail('Workflow is not active');
  const prior = runs.filter(r => r.id !== currentRunId);
  const latest = prior[0];
  const completed = latestCompleted(prior, currentRunId);
  const repaired = run => Boolean(remediation && policy.name === 'Dependency scans'
    && run?.id === remediation.scheduledRun && run.run_attempt === remediation.scheduledAttempt
    && run.event === 'schedule' && run.conclusion === 'failure');
  const limit = policy.hours * 3_600_000;
  if (!completed || (completed.conclusion !== 'success' && !repaired(completed))) fail('No successful latest completed scan');
  else if (age(completed.updated_at) > limit) fail('Latest scan is overdue');
  if (latest && latest.status !== 'completed') {
    // GitHub retains created_at from the first run when starting a new attempt.
    const pendingSince = latest.run_attempt > 1 ? latest.run_started_at ?? latest.created_at : latest.created_at;
    if (age(pendingSince) > 90 * 60_000) fail('Scan has been pending for over 90 minutes');
  }
  const lastScheduled = latestCompleted(scheduled, currentRunId);
  if (!lastScheduled) {
    if (age(workflow.created_at) > limit) fail('No scheduled execution within the startup deadline');
    else {
      if (status !== 'failed') status = 'unverified';
      messages.push('First scheduled execution is unverified during the bounded startup window');
    }
  } else if ((lastScheduled.conclusion !== 'success' && !repaired(lastScheduled)) || age(lastScheduled.updated_at) > limit) {
    fail('Scheduled execution failed or is overdue');
  }
  if (repaired(lastScheduled)) messages.push(`PR #${REMEDIATION_PR} audit run ${remediation.candidateRun} removed all advisory matches from scheduled run ${lastScheduled.id}.`);
  return { name: policy.name, status, messages, latest: completed?.html_url ?? null,
    lastScheduled: lastScheduled?.html_url ?? null, maximumAgeHours: policy.hours,
    ...(repaired(lastScheduled) ? { remediation } : {}) };
}

const REPOSITORY = 'puritysb/AgentDeck';
// Only this incident-specific PR may prove recovery using the exact audit receipts below.
const REMEDIATION_PR = 863;
const AUDIT_WORKFLOW = '.github/workflows/security-scan.yml';
const AUDIT_JOB = 'Dependency audit';
const AUDIT_STEP = 'Run pnpm security:audit';
const OTHER_SCAN_JOBS = [
  'AgentDeck token detection', 'ESP32 dependency inventory', 'Python dependency audit',
  'Android runtime dependency audit', 'Rust dependency audit',
];
const ADVISORY_SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];
const MAX_AUDIT_BYTES = 2 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const commitSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const requireEvidence = (ok, reason) => { if (!ok) throw new Error(reason); };
const timestampWithin = (value, start, end) => {
  const actual = Date.parse(value);
  return Date.parse(start) <= actual && actual <= Date.parse(end);
};

function oneAuditJob(jobs, expectedConclusion) {
  const audits = jobs.filter(job => job.name === AUDIT_JOB);
  requireEvidence(audits.length === 1, 'Expected exactly one npm audit job');
  const job = audits[0];
  const auditSteps = job.steps?.filter(step => step.name === AUDIT_STEP) ?? [];
  requireEvidence(job.status === 'completed' && job.conclusion === expectedConclusion
    && auditSteps.length === 1 && auditSteps[0].conclusion === expectedConclusion
    && job.steps.every(step => step.name === AUDIT_STEP || step.conclusion === 'success'),
  'npm audit job did not finish with the expected step outcomes');
  return job;
}

function auditAdvisories(receipt, job, commit, policyDigest) {
  requireEvidence(receipt?.commit === commit && receipt.policySha256 === policyDigest
    && /^[0-9a-f]{64}$/.test(receipt.lockfileSha256)
    && timestampWithin(receipt.capturedAt, job.started_at, job.completed_at),
  'Audit receipt does not describe the expected commit, policy and job');
  const reports = ['all', 'production'].map(scope => receipt.scopes?.[scope]);
  for (const report of reports) {
    requireEvidence(report && Array.isArray(report.findings) && typeof report.blocked === 'boolean'
      && ADVISORY_SEVERITIES.every(level => Number.isSafeInteger(report.counts?.[level]) && report.counts[level] >= 0)
      && report.findings.every(finding => /^GHSA-[a-z0-9-]+$/.test(finding?.advisory)
        && ADVISORY_SEVERITIES.includes(finding.severity) && typeof finding.blocking === 'boolean')
      && report.blocked === report.findings.some(finding => finding.blocking)
      && ADVISORY_SEVERITIES.every(level => new Set(report.findings.filter(f => f.severity === level)
        .map(f => f.advisory)).size === report.counts[level]),
    'Audit receipt is missing a scope or contains inconsistent findings');
  }
  return {
    blocked: reports.some(report => report.blocked),
    advisories: [...new Set(reports.flatMap(report => report.findings.map(f => f.advisory)))].sort(),
  };
}

function readAuditReceipt(artifact) {
  const zip = execFileSync('gh', ['api', `repos/${REPOSITORY}/actions/artifacts/${artifact.id}/zip`], {
    timeout: 30_000, maxBuffer: MAX_AUDIT_BYTES, stdio: ['ignore', 'pipe', 'ignore'],
  });
  requireEvidence(zip.length === artifact.size_in_bytes && `sha256:${sha256(zip)}` === artifact.digest,
    'Downloaded audit artifact failed its GitHub integrity check');
  const scratch = mkdtempSync(join(tmpdir(), 'agentdeck-audit-'));
  try {
    const path = join(scratch, 'audit.zip');
    writeFileSync(path, zip, { mode: 0o600 });
    const json = execFileSync('unzip', ['-p', path, 'receipt.json'], {
      timeout: 5_000, maxBuffer: MAX_AUDIT_BYTES, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(json.toString('utf8'));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function runReceipt(get, readReceipt, run, job, repositoryId) {
  const artifacts = await get(`actions/runs/${run.id}/artifacts?per_page=100`);
  const audits = artifacts.artifacts.filter(artifact => artifact.name === 'dependency-audit');
  requireEvidence(artifacts.total_count === artifacts.artifacts.length && audits.length === 1,
    'Expected exactly one dependency-audit artifact');
  const artifact = audits[0];
  const source = artifact.workflow_run;
  requireEvidence(Number.isSafeInteger(artifact.id) && artifact.expired === false
    && Number.isSafeInteger(artifact.size_in_bytes) && artifact.size_in_bytes > 0 && artifact.size_in_bytes <= MAX_AUDIT_BYTES
    && /^sha256:[0-9a-f]{64}$/.test(artifact.digest)
    && timestampWithin(artifact.created_at, job.started_at, job.completed_at)
    && source?.id === run.id && source.head_sha === run.head_sha && source.head_branch === run.head_branch
    && source.repository_id === repositoryId && source.head_repository_id === repositoryId,
  'Audit artifact does not belong to the expected run and job attempt');
  return readReceipt(artifact);
}

export async function verifyRemediation({ get, readReceipt = readAuditReceipt, scheduled, pr, repo, mergeSha,
  lockDigest, policyDigest, deadline = Date.now() + 120_000, pause = delay }) {
  requireEvidence(repo.full_name === REPOSITORY && pr?.number === REMEDIATION_PR
    && pr.base?.ref === repo.default_branch && pr.base.repo?.id === repo.id && pr.head?.repo?.id === repo.id
    && commitSha(pr.head.sha) && commitSha(mergeSha), `Audit recovery is restricted to the same-repository PR #${REMEDIATION_PR}`);
  requireEvidence(Number.isSafeInteger(scheduled?.id) && Number.isSafeInteger(scheduled?.run_attempt)
    && scheduled.path === AUDIT_WORKFLOW && scheduled.event === 'schedule' && scheduled.status === 'completed'
    && scheduled.conclusion === 'failure' && scheduled.head_branch === repo.default_branch
    && scheduled.head_sha === pr.base.sha && commitSha(scheduled.head_sha)
    && scheduled.repository?.id === repo.id && scheduled.head_repository?.id === repo.id
    && Date.now() - Date.parse(scheduled.updated_at) <= SECURITY_FRESHNESS['security-scan.yml'].hours * 3_600_000,
  'Expected a recent scheduled failure on the PR base');
  const scheduledJobs = (await get(`actions/runs/${scheduled.id}/attempts/${scheduled.run_attempt}/jobs?per_page=100`)).jobs;
  const otherJobs = scheduledJobs.filter(job => job.name !== AUDIT_JOB);
  requireEvidence(otherJobs.length === OTHER_SCAN_JOBS.length && OTHER_SCAN_JOBS.every(name =>
    otherJobs.filter(job => job.name === name && job.status === 'completed' && job.conclusion === 'success').length === 1),
  'Another scheduled scan job did not succeed');
  const failedJob = oneAuditJob(scheduledJobs, 'failure');
  const priorReceipt = await runReceipt(get, readReceipt, scheduled, failedJob, repo.id);
  const previous = auditAdvisories(priorReceipt, failedJob, pr.base.sha, policyDigest);
  requireEvidence(previous.blocked, 'Scheduled failure has no blocking advisory in a complete audit receipt');

  do {
    const { workflow_runs: runs } = await get(`actions/workflows/security-scan.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=10`);
    const candidate = runs.find(run => run.path === AUDIT_WORKFLOW && run.event === 'pull_request'
      && run.head_sha === pr.head.sha && run.head_branch === pr.head.ref
      && run.repository?.id === repo.id && run.head_repository?.id === repo.id
      && run.pull_requests?.some(row => row.number === pr.number && row.head?.sha === pr.head.sha && row.base?.sha === pr.base.sha));
    if (candidate) {
      requireEvidence(Number.isSafeInteger(candidate.id) && Number.isSafeInteger(candidate.run_attempt), 'Invalid candidate audit run');
      const { jobs } = await get(`actions/runs/${candidate.id}/attempts/${candidate.run_attempt}/jobs?per_page=100`);
      if (jobs.some(job => job.name === AUDIT_JOB && job.status === 'completed')) {
        const job = oneAuditJob(jobs, 'success');
        const receipt = await runReceipt(get, readReceipt, candidate, job, repo.id);
        const current = auditAdvisories(receipt, job, mergeSha, policyDigest);
        requireEvidence(receipt.lockfileSha256 === lockDigest && receipt.lockfileSha256 !== priorReceipt.lockfileSha256
          && !current.blocked && previous.advisories.every(advisory => !current.advisories.includes(advisory)),
        'Candidate lockfile has not resolved all advisory matches from the scheduled run');
        return { scheduledRun: scheduled.id, scheduledAttempt: scheduled.run_attempt, candidateRun: candidate.id,
          candidateAttempt: candidate.run_attempt, candidateCommit: mergeSha, resolvedAdvisories: previous.advisories };
      }
    }
    if (Date.now() < deadline) await pause(Math.min(8_000, deadline - Date.now()));
  } while (Date.now() < deadline);
  throw new Error('Successful audit evidence for the exact PR merge commit did not arrive');
}

export async function main() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repository ?? '')) throw new Error('GITHUB_REPOSITORY is required');
  const get = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repository}${path ? `/${path}` : ''}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AgentDeck-security-health',
        ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    if (!response.ok) throw new Error(`GitHub evidence unavailable: HTTP ${response.status}`);
    return response.json();
  };
  const repo = await get('');
  if (typeof repo.default_branch !== 'string') throw new Error('Missing default branch');
  const branch = encodeURIComponent(repo.default_branch);
  const pr = repository === REPOSITORY && process.env.GITHUB_EVENT_NAME === 'pull_request'
    && process.env.GITHUB_REF === `refs/pull/${REMEDIATION_PR}/merge`
    ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request : null;
  const results = await Promise.all(Object.keys(SECURITY_FRESHNESS).map(async (file) => {
    const base = `actions/workflows/${file}`;
    const [workflow, runs, scheduled] = await Promise.all([
      get(base), get(`${base}/runs?branch=${branch}&per_page=10`),
      get(`${base}/runs?branch=${branch}&event=schedule&per_page=5`),
    ]);
    if (!Array.isArray(runs.workflow_runs) || !Array.isArray(scheduled.workflow_runs)) throw new Error('Incomplete run inventory');
    const runId = Number(process.env.GITHUB_RUN_ID ?? 0);
    const history = [workflow, runs.workflow_runs, scheduled.workflow_runs];
    let result = workflowHealth(...history, Date.now(), runId);
    const lastScheduled = latestCompleted(scheduled.workflow_runs, runId);
    if (file !== 'security-scan.yml' || !pr || result.status !== 'failed' || lastScheduled?.conclusion !== 'failure') return result;
    try {
      const remediation = await verifyRemediation({
        get, repo, pr, scheduled: lastScheduled, mergeSha: process.env.GITHUB_SHA,
        lockDigest: sha256(readFileSync('pnpm-lock.yaml')), policyDigest: sha256(readFileSync('security/audit-policy.json')),
      });
      result = workflowHealth(...history, Date.now(), runId, remediation);
    } catch (error) {
      result.messages.push(`PR #${REMEDIATION_PR} audit recovery refused: ${error.message}`);
    }
    return result;
  }));
  const directory = resolve(process.argv[2] ?? 'diagnostics/security-health');
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, 'receipt.json'), JSON.stringify({ capturedAt: new Date().toISOString(), repository, results }, null, 2) + '\n');
  const summary = ['# Security pipeline freshness', '', '| Pipeline | State | Latest scan | Last scheduled run |', '|---|---|---|---|',
    ...results.map(r => `| ${r.name} | ${r.status} | ${r.latest ? `[run](${r.latest})` : 'unknown'} | ${r.lastScheduled ? `[run](${r.lastScheduled})` : 'unverified'} |`),
    '', ...results.flatMap(r => r.messages.map(m => `- ${r.name}: ${m}`))].join('\n') + '\n';
  writeFileSync(resolve(directory, 'summary.md'), summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  for (const r of results) {
    console.log(`${r.name}: ${r.status}`);
    for (const message of r.messages) console.log(`::${r.status === 'failed' ? 'error' : 'warning'}::${r.name}: ${message}`);
  }
  if (results.some(r => r.status === 'failed')) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`Security freshness check failed: ${error.message}`); process.exitCode = 1; });
}
