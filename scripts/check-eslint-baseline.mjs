#!/usr/bin/env node
// Give ESLint literal source paths. A recursive scan also reads ignored
// diagnostics, SDK downloads and virtual environments in a built checkout.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = JSON.parse(readFileSync(resolve(root, 'scripts/eslint-baseline.json'), 'utf8')).errors;
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
  cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
}).split('\0').filter((file) => /\.[cm]?[jt]sx?$/.test(file)
  && lstatSync(resolve(root, file), { throwIfNoEntry: false })?.isFile());
if (!files.length) throw new Error('No lint sources found');
const eslint = new ESLint({ cwd: root, globInputPaths: false, warnIgnored: false });
const results = await eslint.lintFiles(files);

const errors = results.flatMap((r) => r.messages.filter((m) => m.severity === 2).map((m) => ({ file: relative(root, r.filePath), line: m.line, rule: m.ruleId })));
console.log(`ESLint: ${errors.length} errors (baseline ${baseline})`);
if (errors.length > baseline) {
  console.error(`ESLint regression: ${errors.length - baseline} over the baseline.`);
  for (const e of errors) console.error(`  ${e.file}:${e.line}  ${e.rule}`);
  process.exit(1);
}
if (errors.length < baseline) console.log(`Improved by ${baseline - errors.length}. Lower "errors" in scripts/eslint-baseline.json to lock in the gain.`);
