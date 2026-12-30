import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REQUIRED_PR_AUDITS, workflowHealth } from '../security-pipeline-health.mjs';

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
  it('requires the scheduled run itself to recover even after a newer push passes', () => {
    const scheduled = { ...success, event: 'schedule', conclusion: 'failure', run_attempt: 1 };
    const push = { ...success, id: 2, event: 'push' };
    expect(workflowHealth(workflow, [push, scheduled], [scheduled], now).status).toBe('failed');
    const retry = { ...scheduled, conclusion: 'success', run_attempt: 2 };
    expect(workflowHealth(workflow, [push, retry], [retry], now).status).toBe('healthy');
  });

  describe('a scan that ran and reported a finding, seen from a pull request', () => {
    const passed = ['AgentDeck token detection', 'Dependency audit', 'Rust dependency audit'].map(name => ({ name, conclusion: 'success' }));
    const scan = (...jobs: { name: string; conclusion: string | null }[]) => ({ ...success, conclusion: 'failure', jobs });
    const python = { name: 'Python dependency audit', conclusion: 'failure' };
    const health = (run: ReturnType<typeof scan>) => workflowHealth(workflow, [run], [run], now).status;

    const firmware = { name: 'ESP32 dependency inventory', conclusion: 'failure' };
    const others = [...passed, { name: python.name, conclusion: 'success' },
      { name: 'Android runtime dependency audit', conclusion: 'success' }];
    const inventory = scan(...others, firmware);

    it('requires this PR to resolve every target before accepting an inventory-only failure', () => {
      expect(health(inventory)).toBe('failed');
      for (const result of ['failure', 'skipped', 'cancelled', 'missing']) {
        expect(workflowHealth(workflow, [inventory], [inventory], now, 0, result).status).toBe('failed');
        expect(workflowHealth(workflow, [success], [success], now, 0, result).status).toBe('failed');
      }
      expect(workflowHealth(workflow, [inventory], [inventory], now, 0, 'success').status).toBe('finding');
      expect(workflowHealth(workflow, [success], [inventory], now, 0, 'success').status).toBe('finding');
    });
    it('rejects incomplete, mixed, stale and unrelated failures even with a successful PR inventory', () => {
      for (const bad of [scan(firmware), scan(...others, firmware, python), scan(...others, { ...firmware, conclusion: 'skipped' }),
        { ...inventory, updated_at: date(27) }, scan(...others, { ...firmware, conclusion: 'cancelled' })]) {
        expect(workflowHealth(workflow, [success], [bad], now, 0, 'success').status).toBe('failed');
      }
      expect(workflowHealth(workflow, [inventory], [], now, 0, 'success').status).toBe('failed');
      expect(workflowHealth({ ...workflow, path: '.github/workflows/codeql.yml' },
        [inventory], [inventory], now, 0, 'success').status).toBe('failed');
    });
    it('runs the required PR check even when its inventory dependency fails', () => {
      const source = readFileSync('.github/workflows/security-scan.yml', 'utf8').split('  freshness:')[1];
      expect(source).toContain('name: Security pipeline freshness');
      expect(source).toContain('needs: firmware');
      expect(source).toContain("if: always() && github.event_name == 'pull_request'");
      expect(source).toContain('PR_INVENTORY_RESULT: ${{ needs.firmware.result }}');
      expect(readFileSync('.github/workflows/security-health.yml', 'utf8')).not.toMatch(/^  pull_request:/m);
      const monitor = { name: 'Security pipeline freshness', conclusion: 'skipped' };
      expect(health(scan(...passed, python, monitor))).toBe('finding');
      expect(health(scan(...passed, python, { ...monitor, conclusion: 'failure' }))).toBe('failed');
    });

    it('leaves the decision to the audit that runs on the pull request', () => {
      expect(health(scan(...passed, python))).toBe('finding');
      // The scheduled run still carries the finding after a later push scan passed.
      expect(workflowHealth(workflow, [success], [scan(...passed, python)], now).status).toBe('finding');
    });
    it('still fails outside a pull request, where no job list is attached', () => {
      const run = { ...success, conclusion: 'failure' };
      expect(workflowHealth(workflow, [run], [run], now).status).toBe('failed');
    });
    it('still fails when anything without a required pull request check went wrong', () => {
      expect(health(scan(python, { name: 'AgentDeck token detection', conclusion: 'failure' }))).toBe('failed');
      expect(health(scan(python, { name: 'Android runtime dependency audit', conclusion: 'failure' }))).toBe('failed');
    });
    it('still fails when an audit did not finish, or the failure is unexplained', () => {
      for (const conclusion of ['cancelled', 'timed_out', 'skipped', null]) expect(health(scan(...passed, { ...python, conclusion }))).toBe('failed');
      expect(health(scan(...passed))).toBe('failed');
      expect(health(scan())).toBe('failed');
    });
    it('still fails when that scan is overdue', () => {
      const old = { ...scan(...passed, python), updated_at: date(27) };
      expect(workflowHealth(workflow, [success], [old], now).status).toBe('failed');
      expect(workflowHealth(workflow, [old], [success], now).status).toBe('failed');
    });
    it('names only jobs that the scan workflow really runs on pull requests', () => {
      const source = readFileSync('.github/workflows/security-scan.yml', 'utf8');
      expect(source).toMatch(/^ {2}pull_request:/m);
      for (const name of REQUIRED_PR_AUDITS) expect(source).toContain(`    name: ${name}\n`);
    });
  });
});
