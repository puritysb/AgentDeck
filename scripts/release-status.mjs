import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findEntry, parseTag } from './release-notes.mjs';
import { readTargetVersion, releaseTargets } from './release-version.mjs';

const root = join(import.meta.dirname, '..');
const boundary = '<!-- release tracking boundary -->';
const baseline = '9bc86267270440d3e55c755acf65807731b2b8b8'; // #917
const labels = new Map(releaseTargets.map(id => [parseTag(id + '-v0.0.0').label, id]));
export const prs = body => [...new Set(Array.from(body.matchAll(/\bPR #([1-9]\d*)\b/g), m => m[1]))];

export function reviewQueue(subjects, recorded) {
  // Traverse nested merges too. Never print untrusted commit subjects into Actions.
  const ids = new Set();
  for (const line of subjects.split('\n')) {
    const match = /^Merge pull request #(\d+)\b/.exec(line) ?? /\(#(\d+)\)$/.exec(line);
    if (match && !recorded.has(match[1])) ids.add(match[1]);
  }
  return [...ids];
}

export function inventory(markdown) {
  const pieces = markdown.split(boundary);
  if (pieces.length !== 2) throw new Error('Expected one release tracking boundary');
  const [current, history] = pieces;
  const sections = current.split(/^## /m).slice(1);
  if (!sections.length || sections[0].split('\n')[0].trim() !== 'Unreleased') {
    throw new Error('Start with ## Unreleased');
  }
  const rows = new Map();
  function add(key, body) {
    if (rows.has(key)) throw new Error('Duplicate section ' + key);
    const items = body.trim().split(/^- /m);
    if (items.shift() || !items.length) throw new Error(key + ': expected a bullet list');
    for (const item of items) {
      if (!prs(item).length || !item.replace(/PR #\d+|#\d+/g, '').match(/\p{L}/u)) {
        throw new Error(key + ': describe the change and include PR #123 on each bullet');
      }
    }
    rows.set(key, body.trim());
  }
  const pending = sections.shift().split(/^### /m);
  if (pending.shift().trim() !== 'Unreleased') throw new Error('Group Unreleased by channel');
  for (const part of pending) {
    const [name, ...lines] = part.split('\n');
    if (!labels.has(name.trim())) throw new Error('Unknown release channel ' + name);
    add(labels.get(name.trim()), lines.join('\n'));
  }
  for (const part of sections) {
    const [heading, ...lines] = part.split('\n');
    const match = /^\d{4}-\d{2}-\d{2} — (.+) ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(heading.trim());
    if (!match || !labels.has(match[1])) throw new Error('Use one channel and version per heading: ' + heading);
    const [, label, version] = match;
    const tag = labels.get(label) + '-v' + version;
    if (findEntry(history, { label, version })) throw new Error('Duplicate historical tag ' + tag);
    add(tag, lines.join('\n'));
  }
  return rows;
}

export function classifiedPRs(rows, reviewed) {
  if (!reviewed || typeof reviewed !== 'object' || Array.isArray(reviewed)) {
    throw new Error('Expected a map of internal PR numbers to reasons');
  }
  const recorded = new Set([...rows.values()].flatMap(prs));
  for (const [id, reason] of Object.entries(reviewed)) {
    if (!/^[1-9]\d*$/.test(id) || typeof reason !== 'string' || !reason.trim() || recorded.has(id)) {
      throw new Error('Invalid or conflicting internal PR disposition: ' + id);
    }
    recorded.add(id);
  }
  return recorded;
}

export function checkSources(markdown, versions, reviewed = {}) {
  const rows = inventory(markdown);
  const history = markdown.split(boundary)[1];
  for (const [id, version] of Object.entries(versions)) {
    const tag = id + '-v' + version;
    const { label } = parseTag(tag);
    if (!findEntry(markdown, { label, version })?.body) throw new Error('Missing notes for ' + tag);
    const prefix = id + '-v';
    const cuts = [...rows.keys()].filter(k => k.startsWith(prefix));
    if (cuts.length && cuts[0] !== tag) throw new Error('Latest entry must match source: ' + tag);
    const previous = history
      .split('\n').find(line => line.startsWith('## ') && line.includes(label + ' '));
    const floor = previous?.split(label + ' ')[1].match(/^\d+\.\d+\.\d+/)?.[0];
    if (!floor) throw new Error('Missing historical version for ' + id);
    let last = floor;
    for (const cut of cuts.reverse()) {
      const next = cut.slice(prefix.length);
      if (next.localeCompare(last, 'en', { numeric: true }) <= 0) throw new Error(cut + ' must exceed ' + last);
      last = next;
    }
    if (last !== version) throw new Error(tag + ' is below the recorded version ' + last);
  }
  return classifiedPRs(rows, reviewed);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const markdown = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  const rows = inventory(markdown);
  const formatPR = id => process.env.GITHUB_STEP_SUMMARY
    ? `[#${id}](https://github.com/puritysb/AgentDeck/pull/${id})` : '#' + id;
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const tags = git('tag', '--sort=-version:refname').split('\n');
  console.log('Channel | Source | Highest local tag | Pending PRs');
  console.log('--- | --- | --- | ---');
  for (const id of releaseTargets) {
    const latest = tags.find(t => t.startsWith(id + '-v') && /-v\d+\.\d+\.\d+$/.test(t));
    console.log([id, readTargetVersion(root, id), latest ?? 'unknown', prs(rows.get(id) ?? '').map(formatPR).join(', ') || '—'].join(' | '));
  }
  console.log('\nLocal tags can be incomplete. Store and registry status require separate readback.\n');
  for (const [key, body] of rows) {
    if (key.includes('-v')) console.log(key + ' → ' + prs(body).map(formatPR).join(', '));
  }
  const recorded = classifiedPRs(rows, JSON.parse(readFileSync(join(root, 'scripts/release-review.json'), 'utf8')));
  git('merge-base', '--is-ancestor', baseline, 'HEAD');
  const queue = reviewQueue(git('log', '--format=%s', baseline + '..HEAD'), recorded);
  console.log('Unclassified merge or squash subjects since #917: ' + (queue.map(formatPR).join(', ') || 'none'));
  if (process.argv.includes('--strict') && queue.length) process.exitCode = 1;
}
