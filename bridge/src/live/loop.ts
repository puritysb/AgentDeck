import { Evidence, type ReviewTiming } from './evidence.js';
import { REVIEW_LIMIT_MS, REVIEW_CANDIDATES } from './review.js';

const hour = 60 * 60 * 1000;
const margin = 500;

// Only a failed wait can supply evidence of savings. A completed review,
// even a disagreement, must still fit with headroom. A failed shorter wait
// is censored: we cannot know whether the worker would have answered.
export function replayReviews(rows: ReviewTiming[]) {
  const train = rows.slice(0, -4);
  const validation = rows.slice(-4);
  const completed = train.filter(r => r.review !== 'unavailable');
  const result = (reason: string, selectedMs = REVIEW_LIMIT_MS, replaySavedMs = 0) => ({
    samples: rows.length, validationSamples: validation.length, selectedMs, reason, replaySavedMs,
  });
  if (rows.slice(-16).some(r => r.limitMs < REVIEW_LIMIT_MS && r.review === 'unavailable')) {
    return result('rollback');
  }
  if (completed.length < 12 || !completed.some(r => r.review === 'confirmed')) return result('collecting');
  const candidate = REVIEW_CANDIDATES.find(ms => completed.every(r => r.reviewMs + margin <= ms));
  if (!candidate) return result('slow-completions');
  const saved = train.reduce((sum, r) => sum + (r.review === 'unavailable' && r.limitMs === REVIEW_LIMIT_MS
    ? Math.max(0, Math.min(r.reviewMs, REVIEW_LIMIT_MS) - candidate) : 0), 0);
  if (!saved) return result('no-measured-benefit');
  if (!validation.some(r => r.review === 'confirmed') ||
      validation.some(r => r.review === 'unavailable' || r.reviewMs + margin > candidate)) {
    return result('holdout-veto');
  }
  return result('validated', candidate, saved);
}

function analyze(directory: string) {
  const ips = new Evidence(directory, 'ips_10');
  const wake = ips.report().wake!;
  const camera = new Evidence(directory, 't_display_pro').report().counts;
  const pause = (source: 'mac' | 't_embed') => {
    const { samples, selectedMs, selectedCuts, reason } = new Evidence(directory, source).report().endpoint;
    return { samples, selectedMs, selectedCuts, reason };
  };
  return {
    review: replayReviews(ips.timings()),
    secondPass: wake.secondPass,
    macPcm: pause('mac'), tEmbedAdvisory: pause('t_embed'),
    camera: { routed: camera.photoRouted, unrouted: camera.photoUnrouted },
  };
}

// One owner. Rebuild from bounded local evidence at startup. No mutable
// policy file, no votes for rereading the same history, no separate job.
export class LiveLoop {
  private checkedAt?: number;
  private report?: ReturnType<typeof analyze>;
  private activeMs = REVIEW_LIMIT_MS;
  constructor(private readonly directory: string, private readonly now = Date.now) {}

  tick() {
    const now = this.now();
    if (this.checkedAt !== undefined && now >= this.checkedAt && now - this.checkedAt < hour) return;
    this.checkedAt = now;
    try { this.report = analyze(this.directory); }
    catch { this.report = undefined; }
    this.activeMs = this.report?.review.selectedMs ?? REVIEW_LIMIT_MS;
  }

  // A reset, a new veto or an unreadable history can withdraw a shorter
  // deadline immediately. Only a scheduled replay can promote one.
  limit() {
    if (this.activeMs < REVIEW_LIMIT_MS) {
      try {
        const fresh = replayReviews(new Evidence(this.directory, 'ips_10').timings());
        if (fresh.selectedMs > this.activeMs) this.activeMs = REVIEW_LIMIT_MS;
      } catch { this.activeMs = REVIEW_LIMIT_MS; }
    }
    return this.activeMs;
  }

  status() {
    return { checkedAt: this.checkedAt, intervalMs: hour, activeReviewMs: this.limit(),
      state: this.report ? 'ready' : 'unavailable', lastReplay: this.report };
  }
}
