import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECURITY_FRESHNESS = {
  'security-scan.yml': { hours: 26, name: 'Dependency scans' },
  'codeql.yml': { hours: 24 * 8, name: 'CodeQL' },
};

/** Scan jobs that run again on every PR as required checks, on the PR's own code. */
export const REQUIRED_PR_AUDITS = ['Dependency audit', 'Python dependency audit', 'Rust dependency audit'];

/**
 * Did a completed scan fail only because one of those audits did? Then the
 * pipeline is alive, and a PR's own audit already decides whether that PR may
 * merge. Counting it here as well would also block the PR that fixes it, because
 * the scheduled scan cannot pass until the fix is on master.
 * `jobs` is attached for pull requests only, so everywhere else this is false.
 */
function auditFindingOnly(run, inventoryPassed) {
  // The PR-only freshness job is skipped on default-branch scans.
  const jobs = (run.jobs ?? []).filter(job =>
    !(job.name === 'Security pipeline freshness' && job.conclusion === 'skipped'));
  const unsuccessful = jobs.filter(job => job.conclusion !== 'success');
  if (inventoryPassed && run.conclusion === 'failure' && unsuccessful.length === 1
      && unsuccessful[0].name === 'ESP32 dependency inventory' && unsuccessful[0].conclusion === 'failure') {
    return [...REQUIRED_PR_AUDITS, 'AgentDeck token detection', 'Android runtime dependency audit']
      .every(name => jobs.some(job => job.name === name && job.conclusion === 'success'));
  }
  return run.conclusion === 'failure' && unsuccessful.length > 0
    && unsuccessful.every(job => job.conclusion === 'failure' && REQUIRED_PR_AUDITS.includes(job.name));
}

function latestCompleted(runs, currentRunId) {
  return runs.find(r => r.id !== currentRunId && r.status === 'completed' && r.conclusion !== 'cancelled');
}

/** A manual/push success never supplies evidence that cron itself ran. */
export function workflowHealth(workflow, runs, scheduled, now = Date.now(), currentRunId = 0, prInventory) {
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
  const limit = policy.hours * 3_600_000;
  const lastScheduled = latestCompleted(scheduled, currentRunId);
  const dependencyScan = workflow.path.endsWith('/security-scan.yml');
  const inventoryPassed = dependencyScan && prInventory === 'success';
  if (dependencyScan && prInventory !== undefined && !inventoryPassed) fail('Pull request ESP32 inventory did not succeed');
  const finding = run => auditFindingOnly(run, inventoryPassed && !!lastScheduled);
  const ranProperly = run => run.conclusion === 'success' || finding(run);
  if (!completed || !ranProperly(completed)) fail('No successful latest completed scan');
  else if (age(completed.updated_at) > limit) fail('Latest scan is overdue');
  if (latest && latest.status !== 'completed') {
    // GitHub retains created_at from the first run when starting a new attempt.
    const pendingSince = latest.run_attempt > 1 ? latest.run_started_at ?? latest.created_at : latest.created_at;
    if (age(pendingSince) > 90 * 60_000) fail('Scan has been pending for over 90 minutes');
  }
  if (!lastScheduled) {
    if (age(workflow.created_at) > limit) fail('No scheduled execution within the startup deadline');
    else {
      if (status !== 'failed') status = 'unverified';
      messages.push('First scheduled execution is unverified during the bounded startup window');
    }
  } else if (!ranProperly(lastScheduled) || age(lastScheduled.updated_at) > limit) {
    fail('Scheduled execution failed or is overdue');
  }
  if (status !== 'failed' && [completed, lastScheduled].some(run => run && finding(run))) {
    status = 'finding';
    messages.push('The scan on the default branch reports a dependency finding. The corresponding pull request check must pass');
  }
  return { name: policy.name, status, messages, latest: completed?.html_url ?? null,
    lastScheduled: lastScheduled?.html_url ?? null, maximumAgeHours: policy.hours };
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
  const results = await Promise.all(Object.keys(SECURITY_FRESHNESS).map(async (file) => {
    const base = `actions/workflows/${file}`;
    const [workflow, runs, scheduled] = await Promise.all([
      get(base), get(`${base}/runs?branch=${branch}&per_page=10`),
      get(`${base}/runs?branch=${branch}&event=schedule&per_page=5`),
    ]);
    if (!Array.isArray(runs.workflow_runs) || !Array.isArray(scheduled.workflow_runs)) throw new Error('Incomplete run inventory');
    const runId = Number(process.env.GITHUB_RUN_ID ?? 0);
    const isPR = process.env.GITHUB_EVENT_NAME === 'pull_request';
    if (isPR) {
      const failed = [runs, scheduled].map(list => latestCompleted(list.workflow_runs, runId)).filter(run => run?.conclusion === 'failure');
      await Promise.all(failed.map(async (run) => {
        const { jobs, total_count: total } = await get(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
        if (!Array.isArray(jobs) || jobs.length !== total) throw new Error('Incomplete job inventory');
        run.jobs = jobs;
      }));
    }
    return workflowHealth(workflow, runs.workflow_runs, scheduled.workflow_runs, Date.now(), runId,
      isPR ? process.env.PR_INVENTORY_RESULT ?? 'missing' : undefined);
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
