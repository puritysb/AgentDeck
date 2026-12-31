import { REVIEW_LIMIT_MS, REVIEW_CANDIDATES, reviews, type Review } from './review.js';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivateFile, readBoundedRegularFile } from '../private-files.js';
import { evaluatePauses, percentile } from './endpoint.js';

export const sources = ['mac', 't_embed', 'ips_10', 't_display_pro', 'openai', 'gemini'] as const;
export type Source = typeof sources[number];
const outcomes = ['answered', 'rejected', 'shadow', 'superseded', 'failed', 'closed', 'interrupted', 'dictated', 'photoRouted', 'photoUnrouted'] as const;
type Outcome = typeof outcomes[number];
interface Sample { outcome: Outcome; elapsedMs: number; gapMs?: number; automatic?: true; review?: Review; reviewMs?: number; limitMs?: number }
export interface ReviewTiming { review: Review; reviewMs: number; limitMs: number }
const limit = 128;

// Project onto a closed schema on write AND read. No strings from device IDs,
// session state, user text, provider responses or filenames can enter a report.
function sample(value: Sample): Sample {
  if (!value || !outcomes.includes(value.outcome) ||
      !Number.isSafeInteger(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs > 3600000) {
    throw new Error('Invalid Live measurement');
  }
  const result: Sample = { outcome: value.outcome, elapsedMs: value.elapsedMs };
  if (value.automatic !== undefined) {
    if (value.automatic !== true || value.gapMs !== undefined) throw new Error('Invalid wake measurement');
    result.automatic = true;
  }
  if (value.review !== undefined) {
    if (!value.automatic || !reviews.includes(value.review)) throw new Error('Invalid Live review');
    result.review = value.review;
  }
  if (value.reviewMs !== undefined || value.limitMs !== undefined) {
    if (!value.review || value.reviewMs === undefined || value.limitMs === undefined ||
        !Number.isSafeInteger(value.reviewMs) || value.reviewMs < 0 || value.reviewMs > value.elapsedMs ||
        ![...REVIEW_CANDIDATES, REVIEW_LIMIT_MS].includes(value.limitMs)) {
      throw new Error('Invalid Live timing');
    }
    result.reviewMs = value.reviewMs;
    result.limitMs = value.limitMs;
  }
  if (value.gapMs !== undefined) {
    if (!['answered', 'dictated'].includes(value.outcome) || !Number.isSafeInteger(value.gapMs) ||
        value.gapMs < 0 || value.gapMs > 30000) throw new Error('Invalid pause');
    result.gapMs = value.gapMs;
  }
  return result;
}

export class Evidence {
  private readonly path: string;
  constructor(directory: string, readonly source: Source) {
    if (!sources.includes(source)) throw new Error('Unknown Live source');
    this.path = join(directory, 'live-' + source + '.json');
  }
  private load(): Sample[] {
    if (!existsSync(this.path)) return [];
    const bytes = readBoundedRegularFile(this.path, 32768);
    let data;
    try { data = bytes && JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('Unreadable Live history'); }
    if (data?.version !== 1 || !Array.isArray(data.samples) || data.samples.length > limit) {
      throw new Error('Unreadable Live history');
    }
    return data.samples.map(sample);
  }
  timings(): ReviewTiming[] {
    return this.load().flatMap(s => s.review && s.reviewMs !== undefined && s.limitMs !== undefined
      ? [{ review: s.review, reviewMs: s.reviewMs, limitMs: s.limitMs }] : []);
  }
  record(outcome: Outcome, elapsedMs: number, gapMs?: number, automatic = false, review?: Review, reviewMs?: number, limitMs?: number) {
    const samples = this.load().slice(1 - limit);
    samples.push(sample({ outcome, elapsedMs: Math.round(elapsedMs), gapMs, review, reviewMs, limitMs, automatic: automatic ? true : undefined }));
    atomicWritePrivateFile(this.path, JSON.stringify({ version: 1, samples }));
  }
  reset() { if (existsSync(this.path)) unlinkSync(this.path); }
  report() {
    const samples = this.load();
    const times = samples.filter(s => s.outcome === 'answered').map(s => s.elapsedMs);
    const gaps = samples.flatMap(s => s.gapMs === undefined ? [] : [s.gapMs]);
    const count = (rows: Sample[]) => Object.fromEntries(outcomes.map(k => [k, rows.filter(s => s.outcome === k).length]));
    const wake = samples.filter(s => s.automatic);
    const secondPass = Object.fromEntries(reviews.map(k => [k, wake.filter(s => s.review === k).length]));
    return {
      source: this.source, retained: samples.length,
      counts: count(samples),
      ...(this.source === 'ips_10' || wake.length ? { wake: { retained: wake.length, counts: count(wake), secondPass } } : {}),
      localAnswerMs: { p50: percentile(times, .5), p95: percentile(times, .95) },
      sessionMs: samples.filter(s => s.outcome === 'closed' || s.outcome === 'interrupted')
        .reduce((sum, s) => sum + s.elapsedMs, 0),
      endpoint: evaluatePauses(gaps),
    };
  }
}
