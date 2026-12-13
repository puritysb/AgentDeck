import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface CiResultTarget {
  repo: string;
  sha: string;
  run: string;
  attempt: string;
  job: string;
  step: string;
  pr?: string;
}

export interface CiResultEvidence {
  state: 'verified' | 'not_met' | 'pending' | 'unverified';
  reason: string;
  runUrl?: string;
  jobId?: number;
  stepNumber?: number;
}

type GitHubRead = (endpoint: string, timeoutMs: number) => Promise<unknown>;
const PAGE_SIZE = 100;
const MAX_PAGES = 5;
const DEADLINE_MS = 20_000;
const exec = promisify(execFile);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function positiveId(value: string): boolean {
  return /^[1-9][0-9]{0,15}$/.test(value) && positiveNumber(Number(value));
}
function validName(value: string): boolean {
  return value.length > 0 && value.length <= 256 && value.trim() === value
    && !Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}
function validRepo(repo: string): boolean {
  return repo.length <= 160 && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)
    && repo.split('/').every(part => part !== '.' && part !== '..');
}

async function readGitHub(endpoint: string, timeoutMs: number): Promise<unknown> {
  const { stdout } = await exec('gh', ['api', '--method', 'GET', '--hostname', 'github.com', endpoint], {
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  });
  return JSON.parse(stdout);
}

const PENDING = new Set<unknown>(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const NEGATIVE = new Set<unknown>(['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required', 'skipped', 'stale']);

const completedTimestamp = (value: unknown): number =>
  typeof value === 'string' && value.length <= 40 ? Date.parse(value) : Number.NaN;

export function validCiTarget(target: CiResultTarget): boolean {
  const { repo, sha, run, attempt, job, step, pr } = target;
  return [repo, sha, run, attempt, job, step].every(value => typeof value === 'string')
    && validRepo(repo) && /^[a-f0-9]{40}$/i.test(sha)
    && positiveId(run) && positiveId(attempt) && validName(job) && validName(step)
    && (pr === undefined || (typeof pr === 'string' && positiveId(pr)));
}

/** Validate a specific job and step, not the workflow aggregate or the agent's
 * claim. The attempt endpoint is immutable with respect to a later rerun.
 * Missing, ambiguous or incomplete evidence must never count as a pass. */
export async function verifyCiResult(
  target: CiResultTarget, read: GitHubRead = readGitHub, requireCurrent = false,
): Promise<CiResultEvidence> {
  if (!validCiTarget(target)) return { state: 'unverified', reason: 'invalid_target' };
  const deadline = Date.now() + DEADLINE_MS;
  const readWithinDeadline = (endpoint: string) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('deadline');
    return read(endpoint, Math.min(remaining, 8_000));
  };
  const sha = target.sha.toLowerCase();
  const repo = target.repo.toLowerCase();
  const run = Number(target.run);
  const attempt = Number(target.attempt);
  const endpoint = `repos/${repo}/actions/runs/${run}/attempts/${attempt}`;
  const runUrl = `https://github.com/${repo}/actions/runs/${run}/attempts/${attempt}`;
  const result = (state: CiResultEvidence['state'], reason: string, extra?: Partial<CiResultEvidence>): CiResultEvidence =>
    ({ state, reason, runUrl, ...extra });

  try {
    const info = await readWithinDeadline(endpoint);
    if (!isRecord(info) || info.id !== run || info.run_attempt !== attempt
        || typeof info.head_sha !== 'string' || info.head_sha.toLowerCase() !== sha
        || !isRecord(info.repository) || typeof info.repository.full_name !== 'string'
        || info.repository.full_name.toLowerCase() !== repo) {
      return result('unverified', 'run_identity_mismatch');
    }
    if (info.status !== 'completed' && !PENDING.has(info.status)) {
      return result('unverified', 'unrecognized_run_status');
    }
    // Do not aggregate jobs while GitHub is still assembling the attempt.
    if (PENDING.has(info.status)) return result('pending', 'attempt_not_finished');
    const matches: Record<string, unknown>[] = [];
    const seen = new Set<number>();
    let total: number | undefined;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await readWithinDeadline(`${endpoint}/jobs?per_page=${PAGE_SIZE}&page=${page}`);
      if (!isRecord(batch) || typeof batch.total_count !== 'number'
          || !Number.isSafeInteger(batch.total_count) || batch.total_count < 0
          || batch.total_count > MAX_PAGES * PAGE_SIZE
          || (total !== undefined && total !== batch.total_count)
          || !Array.isArray(batch.jobs) || batch.jobs.length > PAGE_SIZE) {
        return result('unverified', 'incomplete_jobs');
      }
      total = batch.total_count;
      for (const job of batch.jobs) {
        if (!isRecord(job) || !positiveNumber(job.id) || seen.has(job.id)
            || job.run_id !== run || typeof job.head_sha !== 'string' || job.head_sha.toLowerCase() !== sha
            || (job.run_attempt !== undefined && job.run_attempt !== attempt) || typeof job.name !== 'string') {
          return result('unverified', 'job_identity_or_listing_mismatch');
        }
        seen.add(job.id);
        if (job.name === target.job) matches.push(job);
      }
      if (seen.size === total) break;
      if (batch.jobs.length === 0 || seen.size > total) return result('unverified', 'incomplete_jobs');
    }
    if (total === undefined || seen.size !== total) return result('unverified', 'incomplete_jobs');
    if (matches.length !== 1) {
      return result('unverified', matches.length > 1 ? 'ambiguous_job' : 'job_not_found');
    }
    const job = matches[0];
    const jobId = job.id as number;
    if (PENDING.has(job.status)) return result('pending', 'job_not_finished', { jobId });
    if (job.status !== 'completed') return result('unverified', 'unrecognized_job_status', { jobId });
    if (NEGATIVE.has(job.conclusion)) return result('not_met', 'job_did_not_pass', { jobId });
    if (job.conclusion !== 'success') return result('unverified', 'unrecognized_job_conclusion', { jobId });
    if (!Array.isArray(job.steps) || job.steps.some(step => !isRecord(step) || typeof step.name !== 'string')) {
      return result('unverified', 'incomplete_steps', { jobId });
    }
    const steps = (job.steps as Record<string, unknown>[]).filter(step => step.name === target.step);
    if (steps.length !== 1) {
      return result('unverified', steps.length > 1 ? 'ambiguous_step' : 'step_not_found', { jobId });
    }
    const step = steps[0];
    if (!positiveNumber(step.number)) return result('unverified', 'invalid_step_number', { jobId });
    const evidence = { jobId, stepNumber: step.number };
    if (PENDING.has(step.status)) return result('pending', 'step_not_finished', evidence);
    if (step.status !== 'completed') return result('unverified', 'unrecognized_step_status', evidence);
    if (NEGATIVE.has(step.conclusion)) return result('not_met', 'step_did_not_pass', evidence);
    if (step.conclusion !== 'success') return result('unverified', 'unrecognized_step_conclusion', evidence);
    const start = completedTimestamp(step.started_at);
    const end = completedTimestamp(step.completed_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
      return result('unverified', 'missing_step_execution_times', evidence);
    }
    // Attempt URLs remain green even when a newer attempt has started.
    if (requireCurrent) {
      const current = await readWithinDeadline(`repos/${repo}/actions/runs/${run}`);
      if (!isRecord(current) || current.id !== run || current.run_attempt !== attempt
          || current.head_sha !== sha || current.status !== 'completed'
          || !isRecord(current.repository) || typeof current.repository.full_name !== 'string'
          || current.repository.full_name.toLowerCase() !== repo) {
        return result('unverified', 'run_changed');
      }
      if (target.pr) {
        const pull = await readWithinDeadline(`repos/${repo}/pulls/${target.pr}`);
        if (!isRecord(pull) || pull.number !== Number(target.pr) || !isRecord(pull.head)
            || pull.head.sha !== sha || !Array.isArray(current.pull_requests)
            || !current.pull_requests.some(item => isRecord(item) && item.number === pull.number)) {
          return result('unverified', 'pull_request_changed');
        }
      }
    }
    return result('verified', 'job_and_step_passed', evidence);
  } catch {
    // Do not echo stderr: gh can print account or repository details.
    return result('unverified', 'github_evidence_unavailable');
  }
}
