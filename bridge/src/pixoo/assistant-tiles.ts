import { UI, TASK_ART, TASK_ORDER, readExternalTasks, type DeckAssistant } from '@agentdeck/shared';
import { assistantRows } from '../assistant-registry.js';

const ink: Record<DeckAssistant['phase'], string> = {
  ready: UI.idle, opening: UI.cyan, waiting: UI.cyan, answered: UI.ok,
  blocked: UI.attn, unknown: UI.idle, error: UI.error,
};

// Same order as CompactAssistantPreview.paged. Legacy-only rosters keep
// their established order. No URL, id or capability enters the pixel cache.
const order: Record<DeckAssistant['phase'], number> = {
  ready: 6, opening: 2, waiting: 2, answered: 3, blocked: 1, unknown: 4, error: 1,
};

export interface AssistantTile {
  pixels: Uint8Array;
  color: number;
  signature: string;
}

/** Decode on receipt, never in the animation loop. The full portraits and
 * local action configuration are not needed on any of these displays. */
export function readAssistantTiles(value: unknown, snapshot?: unknown): AssistantTile[] {
  const seen = new Set<string>();
  const sorted = readExternalTasks(snapshot).sort((a, b) => TASK_ORDER[a.state] - TASK_ORDER[b.state]);
  const tasks = sorted.flatMap(({ provider, state }) => {
    if (seen.has(provider)) return [];
    seen.add(provider);
    const { tile } = TASK_ART[provider];
    const color = parseInt((state === 'failed' ? UI.error : state === 'working' ? UI.cyan :
      state === 'input_requested' ? UI.attn : UI.idle).slice(1), 16);
    return [{ rank: TASK_ORDER[state], pixels: Buffer.from(tile, 'base64'), color, signature: `${tile}:${color}` }];
  });
  const legacy = assistantRows(value).sort((a, b) => a.id < b.id ? -1 : 1).flatMap(({ tile, phase }) => {
    if (!tile) return [];
    const pixels = Buffer.from(tile, 'base64');
    if (pixels.length !== 64 || !pixels.some(Boolean)) return [];
    const color = parseInt(ink[phase].slice(1), 16);
    return [{ rank: order[phase], pixels, color, signature: `${tile}:${color}` }];
  });
  const tiles = [...legacy, ...tasks];
  if (tasks.length) tiles.sort((a, b) => a.rank - b.rank);
  return tiles.map(({pixels, color, signature}) => ({pixels, color, signature}));
}

/** Page only when the available pixels are occupied. The page is also
 * the upload cache key so hidden work cannot repaint a device. */
export function visibleTiles(tiles: AssistantTile[], size: number, now: number): AssistantTile[] {
  const count = size === 11 ? 1 : 2;
  if (tiles.length <= count) return tiles;
  const first = (Math.floor(Math.max(0, now) / 4000) % Math.ceil(tiles.length / count)) * count;
  return tiles.slice(first, first + count);
}

/** One static 8x8 RGB332 tile per app. The phase belongs to the line below
 * it. BLE panels use their empty face, Pixoo keeps the aquarium underneath. */
export function paintAssistantTiles(frame: Uint8Array, size: 11 | 32 | 64, tiles: AssistantTile[], now: number): Uint8Array {
  if (!tiles.length) return frame;
  const out = size === 64 ? frame.slice() : new Uint8Array(frame.length);
  const shown = visibleTiles(tiles, size, now);
  const x = size === 64 ? 44 : size === 11 ? 1 : shown.length === 1 ? 12 : 7;
  const y = size === 64 ? 5 : size === 11 ? 1 : 11;
  for (const [slot, { pixels, color }] of shown.entries()) {
    const left = x + 10 * slot;
    for (const [p, value] of pixels.entries()) {
      if (!value) continue;
      const offset = ((y + (p >> 3)) * size + left + (p & 7)) * 3;
      out[offset] = Math.round((value >> 5) * 255 / 7);
      out[offset + 1] = Math.round(((value >> 2) & 7) * 255 / 7);
      out[offset + 2] = (value & 3) * 85;
    }
    for (let i = 0; i < 8; ++i) {
      const offset = ((y + 9) * size + left + i) * 3;
      out[offset] = color >> 16;
      out[offset + 1] = color >> 8;
      out[offset + 2] = color;
    }
  }
  return out;
}
