import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { TASK_ART } from '../../shared/src/external-task-art.generated.js';

it('keeps task names, state labels and device artwork aligned across clients', () => {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/generate-external-tasks.mjs', '--check'], {
    cwd: resolve(import.meta.dirname, '../..'),
    timeout: 60_000,
  });
}, 65_000);

it('retains both loop centres of the Duet mark on an 8-pixel matrix', () => {
  const tile = Buffer.from(TASK_ART['claude-duet'].tile, 'base64');
  expect(tile.length).toBe(64);
  for (const y of [3, 4]) {
    const red = (x: number) => tile[y * 8 + x] >> 5;
    for (const x of [2, 5]) {
      expect(red(x)).toBeGreaterThan(red(x - 1));
      expect(red(x)).toBeGreaterThan(red(x + 1));
    }
  }
});

it('rebuilds the four Android aquarium models with the current Gemini artwork', () => {
  execFileSync(process.execPath, ['assets/terrarium/build-personal-swimmers.mjs', '--check'], {
    cwd: resolve(import.meta.dirname, '../..'),
    timeout: 30_000,
  });
}, 35_000);
