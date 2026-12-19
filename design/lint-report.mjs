// Consume NUL-delimited fields from lint.sh. Git paths and source snippets
// can contain quotes, pipes, tabs and other JSON control characters.
import { readFileSync } from 'node:fs';

const fields = readFileSync(0, 'utf8').split('\0');
if (fields.pop() !== '' || fields.length % 4) throw new Error('Incomplete design lint record');
const records = [];
const rules = {};
const radii = new Set([0, 4, 8, 10, 12, 14, 16, 18, 999]);
for (let i = 0; i < fields.length; i += 4) {
  const [rule, file, line, source] = fields.slice(i, i + 4);
  if (rule === 'R7_arbitrary_radius' && radii.has(Number(source.match(/border-radius:\s*(\d+)/)?.[1]))) continue;
  rules[rule] = (rules[rule] ?? 0) + 1;
  records.push({ rule, file: `./${file}`, line: Number(line), text: source.trimStart().slice(0, 160) });
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ total: records.length, rules, records }));
} else {
  for (const [rule, count] of Object.entries(rules)) {
    console.log(`\n${rule} (${count})`);
    for (const r of records) if (r.rule === rule) console.log(`  ${r.file}:${r.line}  ${r.text}`);
  }
  console.log(`\n${records.length} violation(s) across ${Object.keys(rules).length} rule(s).`);
}
process.exitCode = Math.min(255, records.length);
