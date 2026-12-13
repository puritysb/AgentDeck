// Writes WebVTT tracks for the intro film from copy.json, on the film's caption clock.
// usage: node scripts/intro-film/captions.mjs <out-dir>
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const copy = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'copy.json'), 'utf8'));
const out = process.argv[2] ?? '.';
const ts = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return `00:${String(m).padStart(2, '0')}:${r.toFixed(3).padStart(6, '0')}`; };
const cues = (L) => [
  [0.4, 5.0, `${L.hero[0]}\n${L.hero[1]}`],
  [5.6, 8.4, 'c1'], [8.9, 14.6, 'c2'], [15.4, 19.4, 'c3'], [20.8, 27.2, 'c4'], [27.8, 33.6, 'c5'],
  [38.8, 46.2, `${L.statesTitle}\n${L.statesSub}`],
  [46.4, 57.8, 'c6'], [58.8, 70.2, 'c7'],
  [70.3, 76.6, `AgentDeck\n${L.end[0]}`],
].map(([a, b, k]) => [a, b, L[k] ? `${L[k][1]}\n${L[k][2]}` : k]);
for (const [loc, L] of Object.entries(copy)) {
  writeFileSync(`${out}/agentdeck-intro.${loc}.vtt`, 'WEBVTT\n\n' + cues(L)
    .map(([a, b, t], i) => `${i + 1}\n${ts(a)} --> ${ts(b)}\n${t}\n`).join('\n'));
}
