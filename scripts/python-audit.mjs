import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCOPES = { ble: 'bridge/python/requirements-ble.txt', robot: 'esp32/robot/requirements.txt' };

/** pip-audit's own --ignore-vuln has no expiry and hides the finding, so the policy is applied here. */
export function validateExceptions(exceptions, now = new Date()) {
  if (!Array.isArray(exceptions)) throw new Error('Invalid Python exception policy');
  const today = now.toISOString().slice(0, 10);
  const seen = new Set();
  for (const e of exceptions) {
    const key = `${e.advisory}:${e.package}:${e.version}`;
    if (!/^GHSA-[\w-]+$/.test(e.advisory) || !e.package || !e.version || !e.owner || !e.reason || !e.tracking ||
        !/^\d{4}-\d{2}-\d{2}$/.test(e.expires) || !Number.isFinite(Date.parse(e.expires)) || seen.has(key)) {
      throw new Error(`Invalid exception: ${key}`);
    }
    if (e.expires <= today) throw new Error(`Expired exception: ${key} (${e.expires})`);
    seen.add(key);
  }
  return exceptions;
}

/** Any finding blocks, whatever its severity, unless advisory, package and version all match. */
export function evaluate(report, status, exceptions) {
  if (![0, 1].includes(status)) throw new Error(`pip-audit exited with ${status}`);
  if (!Array.isArray(report?.dependencies) || !report.dependencies.length) throw new Error('Incomplete pip-audit report');
  const findings = report.dependencies.flatMap(d => {
    if (d.skip_reason) throw new Error(`${d.name} was not audited: ${d.skip_reason}`);
    if (!d.name || !d.version || !Array.isArray(d.vulns)) throw new Error('Unknown pip-audit schema');
    return d.vulns.map(v => {
      if (!v.id || !Array.isArray(v.aliases) || !Array.isArray(v.fix_versions)) throw new Error('Unknown pip-audit schema');
      const ids = [v.id, ...v.aliases];
      const exception = exceptions.find(e => ids.includes(e.advisory) && e.package === d.name && e.version === d.version) ?? null;
      return { ids, package: d.name, version: d.version, fixVersions: v.fix_versions, exception, blocking: !exception };
    });
  });
  // Exit 1 also covers execution errors, so it must be explained by a finding.
  if ((status === 1) !== (findings.length > 0)) throw new Error('pip-audit exit status does not match its report');
  return { audited: report.dependencies.length, findings, blocked: findings.some(f => f.blocking) };
}

export function main() {
  const pipAudit = process.argv[2];
  if (!pipAudit) throw new Error('Usage: node scripts/python-audit.mjs <pip-audit executable> [output directory]');
  const dir = resolve(process.argv[3] ?? 'diagnostics/python-audit');
  mkdirSync(dir, { recursive: true });
  const policyText = readFileSync('security/audit-policy.json', 'utf8');
  const exceptions = validateExceptions(JSON.parse(policyText).pythonExceptions);
  const receipt = { capturedAt: new Date().toISOString(),
    policySha256: createHash('sha256').update(policyText).digest('hex'), scopes: {} };
  const lines = ['# Python dependency audit', '', '| Scope | Packages | Findings | Blocking |', '|---|---:|---:|---:|'];
  const details = [];
  const errors = [];
  for (const [scope, requirements] of Object.entries(SCOPES)) {
    const output = resolve(dir, `${scope}.json`);
    rmSync(output, { force: true }); // a report from an earlier run must not stand in for this one
    const run = spawnSync(pipAudit, ['-r', requirements, '-f', 'json', '-o', output],
      { stdio: 'inherit', timeout: 5 * 60_000 });
    try {
      if (run.error) throw run.error;
      if (!existsSync(output)) throw new Error(`pip-audit wrote no report (exit ${run.status ?? run.signal})`);
      const result = evaluate(JSON.parse(readFileSync(output, 'utf8')), run.status, exceptions);
      receipt.scopes[scope] = result;
      lines.push(`| ${scope} | ${result.audited} | ${result.findings.length} | ${result.findings.filter(f => f.blocking).length} |`);
      for (const f of result.findings) {
        const name = `${f.ids.join(' / ')}, ${f.package}@${f.version}`;
        if (f.blocking) errors.push(`${scope}: ${name}; fixed in ${f.fixVersions.join(', ') || 'no release yet'}`);
        else details.push(`Reviewed exception (${scope}): ${name}; expires ${f.exception.expires}. ${f.exception.reason}`);
        if (f.exception && f.fixVersions.length) console.log(`::warning::${name} is fixed in ${f.fixVersions.join(', ')}; upgrade and remove its exception`);
      }
    } catch (error) {
      receipt.scopes[scope] = { error: error.message };
      lines.push(`| ${scope} | unknown | unknown | unknown |`);
      errors.push(`${scope}: ${error.message}`);
    }
  }
  const used = Object.values(receipt.scopes).flatMap(s => s.findings ?? []).map(f => f.exception);
  for (const e of errors.length ? [] : exceptions.filter(e => !used.includes(e))) {
    console.log(`::warning::Exception ${e.advisory} (${e.package}@${e.version}) matches nothing; remove it`);
  }
  writeFileSync(resolve(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  const summary = [...lines, '', ...details, ...errors.map(e => `Blocking: ${e}`)].join('\n') + '\n';
  writeFileSync(resolve(dir, 'summary.md'), summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  console.log(summary);
  for (const e of errors) console.log(`::error::${e}`);
  if (errors.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`Python audit failed: ${error.message}`); process.exitCode = 1; }
}
