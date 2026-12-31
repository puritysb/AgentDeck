import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardDesk } from '../live/boards.js';
import { Evidence, type ReviewTiming } from '../live/evidence.js';
import { LiveLoop, replayReviews } from '../live/loop.js';

const fast: ReviewTiming = { review: 'confirmed', reviewMs: 2000, limitMs: 5000 };
const stall: ReviewTiming = { review: 'unavailable', reviewMs: 5010, limitMs: 5000 };
const history = [stall, ...Array<ReviewTiming>(16).fill(fast)];
let directory: string;
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

function setup() {
  directory = mkdtempSync(join(tmpdir(), 'live-feedback-'));
  const evidence = new Evidence(directory, 'ips_10');
  const seed = () => {
    for (const r of history) {
      evidence.record(r.review === 'confirmed' ? 'answered' : 'failed', r.reviewMs + 200,
        undefined, true, r.review, r.reviewMs, r.limitMs);
    }
  };
  return { evidence, seed };
}

describe('daily Live replay', () => {
  it('requires a measured benefit, margin and independent recent completions', () => {
    expect(replayReviews(history.slice(1)).reason).toBe('no-measured-benefit');
    expect(replayReviews(history.slice(0, -1)).selectedMs).toBe(5000);
    expect(replayReviews(history)).toMatchObject({ selectedMs: 3000, replaySavedMs: 2000, validationSamples: 4 });
    const slow = { ...fast, reviewMs: 2600 };
    expect(replayReviews([slow, ...history]).selectedMs).toBe(4000);
    expect(replayReviews([...history, slow]).reason).toBe('holdout-veto');
    expect(replayReviews([...history, stall]).selectedMs).toBe(5000);
    expect(replayReviews(history.map(r => r === fast ? { ...r, review: 'disagreed' } : r)).selectedMs).toBe(5000);
  });

  it('promotes only on the scheduled check, passes the actual deadline and rolls back on failure', async () => {
    const { seed, evidence } = setup();
    let now = 0;
    const loop = new LiveLoop(directory, () => now);
    loop.tick();
    seed();
    now = 3599999;
    loop.tick();
    expect(loop.limit()).toBe(5000);
    now++;
    loop.tick();
    expect(loop.limit()).toBe(3000);
    const desk = new BoardDesk(directory);
    const budgets: number[] = [];
    const ask = (text: string) => desk.begin('desk', 'ips_10', true).answer(
      text, '', async () => [], async ms => { budgets.push(ms); throw new Error('offline'); }, false, () => loop.limit());
    await ask('일상 대화');
    expect(budgets).toEqual([]);
    expect(await ask('오픈글로, 지금 작업 상태 알려줘')).toBeUndefined();
    expect(evidence.timings().at(-1)).toMatchObject({ limitMs: 3000, review: 'unavailable' });
    await ask('오픈글로, 지금 작업 상태 알려줘');
    expect(budgets).toEqual([3000, 5000]);
    const restarted = new LiveLoop(directory);
    restarted.tick();
    expect(restarted.status().lastReplay?.review.reason).toBe('rollback');
    expect(restarted.limit()).toBe(5000);
  });

  it('does not multiply evidence on reread and falls back on reset or damaged data', () => {
    const { seed, evidence } = setup();
    seed();
    let now = 0;
    const loop = new LiveLoop(directory, () => now);
    loop.tick();
    now += 3600000;
    loop.tick();
    expect(loop.status().lastReplay?.review.samples).toBe(17);
    expect(loop.limit()).toBe(3000);
    evidence.reset();
    expect(loop.limit()).toBe(5000);
    seed();
    now += 3600000;
    loop.tick();
    expect(loop.limit()).toBe(3000);
    writeFileSync(join(directory, 'live-ips_10.json'), '{"version":1,"samples":[{"outcome":"failed","elapsedMs":1,"reviewMs":-1}]}');
    expect(loop.limit()).toBe(5000);
    now += 3600000;
    loop.tick();
    expect(loop.status().state).toBe('unavailable');
  });
});
