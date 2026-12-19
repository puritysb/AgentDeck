#!/usr/bin/env node
// lint.sh scopes every rule to tracked and new, non-ignored sources.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baselineText = readFileSync(resolve(root, 'docs/design-lint-baseline.md'), 'utf8');
const baseline = Number(/Total: \*\*(\d+) violations\*\*/.exec(baselineText)?.[1]);
if (!Number.isInteger(baseline)) {
  console.error('check-design-lint-baseline: could not parse "Total: **N violations**" from docs/design-lint-baseline.md');
  process.exit(1);
}

// lint.sh exits with the violation count, so a non-zero status is expected.
const run = spawnSync('bash', ['design/lint.sh', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error('check-design-lint-baseline: design/lint.sh --json did not print JSON');
  console.error(run.stderr);
  process.exit(1);
}

const counted = report.records;
const current = counted.length;
if (run.status !== Math.min(255, current) || report.total !== current) {
  throw new Error('Inconsistent design lint exit status or record count');
}
console.log(`Design lint: ${current} violations in source files (baseline ${baseline})`);
if (process.argv.includes('--by-file')) {
  const files = new Map();
  for (const { file } of counted) files.set(file, (files.get(file) ?? 0) + 1);
  for (const [file, n] of [...files].sort((a, b) => b[1] - a[1])) {
    console.log(`${n}\t${file}`);
  }
}
if (current > baseline) {
  const byRule = {};
  for (const r of counted) byRule[r.rule] = (byRule[r.rule] ?? 0) + 1;
  console.error(`Design-lint regression: ${current - baseline} over the baseline. By rule: ${JSON.stringify(byRule)}`);
  console.error('Run `bash design/lint.sh` to see each violation; fix them rather than raising the baseline.');
  process.exit(1);
}
if (current < baseline) {
  console.log(`Improved by ${baseline - current}. Update docs/design-lint-baseline.md to lock in the gain.`);
}
