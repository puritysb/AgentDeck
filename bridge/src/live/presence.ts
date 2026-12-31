import { join } from 'node:path';
import { atomicWritePrivateFile, readBoundedRegularFile } from '../private-files.js';

const boards = ['t_embed', 'ips_10', 't_display_pro'] as const;
const interval = 300_000;
type Tick = { slot: number; mask: number };

// One bit per model, regardless of USB/WiFi duplication. Presence is not
// listening time. Never infer a missed wake from a missing sample.
export class Presence {
  private readonly path: string;
  private ticks: Tick[] = [];
  private panel?: { at: number; enabled: boolean; ready: boolean; detections: number | null };
  constructor(directory: string, private readonly now = Date.now) {
    this.path = join(directory, 'live-presence.json');
    try {
      const bytes = readBoundedRegularFile(this.path, 192 * 1024);
      if (!bytes) return;
      const data = JSON.parse(bytes.toString('utf8'));
      if (Array.isArray(data)) this.ticks = data.slice(-4032)
        .filter(t => t && Number.isSafeInteger(t.slot) && Number.isInteger(t.mask) && t.mask >= 0 && t.mask <= 7)
        .map(({ slot, mask }) => ({ slot, mask }));
    } catch { /* Diagnostics cannot prevent daemon startup. */ }
  }

  info(frame: unknown) {
    const m = frame as { board?: unknown; wakeReady?: unknown; wakeEnabled?: unknown; wakeDetections?: unknown };
    if (m?.board !== 'ips_10' || typeof m.wakeReady !== 'boolean' || typeof m.wakeEnabled !== 'boolean') return;
    this.panel = { at: this.now(), ready: m.wakeReady, enabled: m.wakeEnabled,
      detections: typeof m.wakeDetections === 'number' && Number.isSafeInteger(m.wakeDetections)
        && m.wakeDetections >= 0 ? m.wakeDetections : null };
  }

  sample(names: string[]) {
    const slot = Math.floor(this.now() / interval);
    const mask = boards.reduce((bits, b, i) => names.includes(b) ? bits | (1 << i) : bits, 0);
    const last = this.ticks.at(-1);
    if (last?.slot === slot && (last.mask | mask) === last.mask) return;
    this.ticks = this.ticks.filter(t => t.slot > slot - 4032 && t.slot < slot);
    this.ticks.push({ slot, mask: mask | (last?.slot === slot ? last.mask : 0) });
    try { atomicWritePrivateFile(this.path, JSON.stringify(this.ticks)); } catch { /* Keep in-memory state. */ }
  }

  status(names: string[]) {
    const now = this.now();
    const recent = this.ticks.filter(t => t.slot > Math.floor(now / interval) - 4032 && t.slot <= Math.floor(now / interval));
    const panel = this.panel && now - this.panel.at >= 0 && now - this.panel.at < 90000 ? this.panel : null;
    return {
      observed: boards.filter(b => names.includes(b)),
      wake: names.includes('ips_10') ? panel : null,
      sampledWindows: recent.length,
      seenWindows: Object.fromEntries(boards.map((b, i) => [b, recent.filter(t => t.mask & (1 << i)).length])),
    };
  }
}
