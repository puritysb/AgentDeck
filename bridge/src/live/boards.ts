import { readBoundedRegularFile } from '../private-files.js';
import { createHash, randomUUID } from 'node:crypto';
import { Desk, directed, type Row } from './desk.js';
import { Evidence, type Source } from './evidence.js';
import { REVIEW_LIMIT_MS, secondLook, type Review } from './review.js';
import { measure } from './endpoint.js';
import { readMono } from './audio.js';

export type BoardMode = 'shadow' | 'desk' | 'daily';
export function boardMode(voice: unknown, board?: string): BoardMode | undefined {
  if (board !== undefined && !['t_embed', 'ips_10', 'host-speaker'].includes(board)) return;
  const settings = voice as { liveBoards?: unknown; liveHostPtt?: unknown } | undefined;
  const mode = board === 'host-speaker' ? settings?.liveHostPtt : settings?.liveBoards;
  return mode === 'shadow' || mode === 'desk' || mode === 'daily' ? mode : undefined;
}

export class BoardDesk {
  private desk = new Desk();
  private lastPhoto?: { id: string; path: string; target: string; digest: string; expires: number };
  constructor(private readonly directory: string, private readonly now = Date.now) {}

  stage(path: string, target: string) {
    this.lastPhoto = undefined;
    const bytes = readBoundedRegularFile(path, 1024 * 1024);
    if (!bytes || !target || bytes.length < 4 || bytes.readUInt16BE() !== 0xffd8 ||
        bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw new Error('Live photo unavailable');
    const digest = createHash('sha256').update(bytes).digest('hex');
    this.lastPhoto = { id: randomUUID(), path, target, digest, expires: this.now() + 60_000 };
  }
  pending() {
    if (this.lastPhoto && this.lastPhoto.expires <= this.now()) this.lastPhoto = undefined;
    return this.lastPhoto;
  }
  consume(id: string, target: string) {
    const photo = this.pending();
    if (!photo || photo.id !== id || !target || photo.target !== target) return;
    this.lastPhoto = undefined;
    return photo;
  }

  // Daily mode leaves manual turns and photos on their original routes.
  // Keep the hold feature independent of delivery and retain no content.
  manual(source: Source, wav: string, released: boolean, elapsedMs: number) {
    let gap: number | undefined;
    if (released) {
      try {
        const features = measure(readMono(wav));
        if (features.voicedMs >= 160 && features.durationMs < 29900) gap = features.gapMs;
      } catch { /* Unknown audio cannot teach the endpoint. */ }
    }
    try { new Evidence(this.directory, source).record('dictated', elapsedMs, gap); }
    catch { /* Leave dictation alone when storage is unavailable. */ }
  }

  photoOutcome(routed: boolean, elapsedMs: number) {
    try { new Evidence(this.directory, 't_display_pro').record(routed ? 'photoRouted' : 'photoUnrouted', elapsedMs); }
    catch { /* Leave camera delivery alone. */ }
  }

  begin(mode: BoardMode, source: Source, automatic: boolean, manual = source === 't_embed' && !automatic) {
    const current = this.desk.reserve();
    const start = performance.now();
    let finished = false;
    let review: Review | undefined;
    let reviewMs: number | undefined;
    let limitMs: number | undefined;
    const record = (outcome: Parameters<Evidence['record']>[0], gap?: number) => {
      if (finished) return;
      finished = true;
      try { new Evidence(this.directory, source).record(outcome, performance.now() - start, gap, automatic, review, reviewMs, limitMs); }
      catch { /* Telemetry cannot alter a delivery decision. */ }
    };
    return {
      current,
      failed: (silence = false) => record(!current() ? 'superseded' : silence ? 'rejected' : 'failed'),
      answer: async (text: string, wav: string, snapshot: () => Promise<Row[] | undefined>,
        recheck?: (limit: number) => Promise<string>, panelHit = false, deadline = () => REVIEW_LIMIT_MS) => {
        if (current() && automatic && recheck) {
          const checked = await secondLook(text, async () => {
            limitMs = deadline();
            const started = performance.now();
            try { return await recheck(limitMs); }
            finally { reviewMs = Math.round(performance.now() - started); }
          }, panelHit);
          text = checked.text;
          review = checked.review;
          if (current() && review === 'unavailable') { record('failed'); return; }
        }
        if (!current()) { record('superseded'); return; }
        if (automatic && !directed(text)) { record('rejected'); return; }
        if (mode === 'shadow') { record('shadow'); return; }
        const rows = await snapshot();
        if (!current()) { record('superseded'); return; }
        if (!rows) throw new Error('Live snapshot unavailable');
        const answer = this.desk.answer(text, rows, automatic);
        if (!answer) { record('rejected'); return; }
        let gap: number | undefined;
        if (manual && !automatic) {
          try {
            const features = measure(readMono(wav));
            if (features.voicedMs >= 160) gap = features.gapMs;
          } catch { /* An unknown format cannot train an endpoint. */ }
        }
        record('answered', gap);
        return answer;
      },
    };
  }
}
