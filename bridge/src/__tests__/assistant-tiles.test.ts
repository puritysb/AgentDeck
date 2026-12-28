import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UI, type BridgeEvent, type DeckAssistant } from '@agentdeck/shared';
import { paintAssistantTiles, readAssistantTiles } from '../pixoo/assistant-tiles.js';
import { broadcastMatrix, broadcastPixoo, renderPreviewFrame, startPixooBridge, stopPixooBridge } from '../pixoo/pixoo-bridge.js';
import { TIDE_POLICY } from '../pixoo/pixoo-tide.js';

const upload = vi.hoisted(() => vi.fn(async (_ip: string, _frames: Uint8Array[]) => true));
vi.mock('../pixoo/pixoo-client.js', () => ({
  setBrightness: vi.fn(async () => true), switchToCustomChannel: vi.fn(async () => true),
  pushFrame: vi.fn(async () => true), pushFrames: upload, clearText: vi.fn(async () => true),
  onDeviceStatusChange: vi.fn(), stopProbeTimer: vi.fn(), checkDeviceContent: vi.fn(async () => 'current'),
}));

const now = 1_800_000_000_000;
const tile = (first: number) => Buffer.from([first, ...Array(63).fill(0)]).toString('base64');
const muse: DeckAssistant = { id: 'muse', phase: 'waiting', tile: tile(0xe0) };
const pickle: DeckAssistant = { id: 'pickle', phase: 'answered', tile: tile(0x1c) };
const roster = { type: 'sessions_list' as const, sessions: [], assistants: [pickle, muse] };
const pixel = (frame: Uint8Array, x: number, y: number) => {
  const p = (y * Math.sqrt(frame.length / 3) + x) * 3;
  return [...frame.slice(p, p + 3)];
};
const rgb = (hex: string) => [...Buffer.from(hex.slice(1), 'hex')];

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(async () => { await stopPixooBridge(); vi.clearAllTimers(); vi.useRealTimers(); vi.clearAllMocks(); });

it('renders only bounded, visible RGB332 tiles and keeps the Pixoo aquarium intact', () => {
  const water = new Uint8Array(64 * 64 * 3).fill(12);
  const tiles = readAssistantTiles([pickle, muse]);
  const result = paintAssistantTiles(water, 64, tiles, now);
  expect(pixel(result, 44, 5)).toEqual([255, 0, 0]);
  expect(pixel(result, 54, 5)).toEqual([0, 255, 0]);
  expect(pixel(result, 45, 5)).toEqual([12, 12, 12]);
  expect(pixel(result, 44, 14)).toEqual(rgb(UI.cyan));
  expect(pixel(result, 61, 14)).toEqual(rgb(UI.ok));
  expect(pixel(water, 44, 5)).toEqual([12, 12, 12]);
  expect(readAssistantTiles([{ ...muse, tile: tile(0) }, { ...pickle, tile: 'bad' }])).toEqual([]);
  expect(readAssistantTiles([muse, pickle, muse])).toEqual([]);
});

it('presents the empty BLE roster without a Pixoo subscription and clears on replacement', () => {
  broadcastMatrix(roster);
  expect(pixel(renderPreviewFrame(11), 1, 1)).toEqual([255, 0, 0]);
  expect(pixel(renderPreviewFrame(11), 1, 10)).toEqual(rgb(UI.cyan));
  vi.setSystemTime(now + 4000);
  expect(pixel(renderPreviewFrame(11), 1, 1)).toEqual([0, 255, 0]);
  expect(pixel(renderPreviewFrame(32), 7, 11)).toEqual([255, 0, 0]);
  expect(pixel(renderPreviewFrame(32), 17, 20)).toEqual(rgb(UI.ok));
  broadcastMatrix({ ...roster, assistants: [muse] });
  expect(pixel(renderPreviewFrame(32), 12, 11)).toEqual([255, 0, 0]);
  broadcastMatrix({ type: 'sessions_list', sessions: [] });
  expect(pixel(renderPreviewFrame(32), 12, 11)).not.toEqual([255, 0, 0]);
});

it('gives even an idle resident, Dot and Gateway failures priority over the BLE empty face', () => {
  const idle = { id: 'a', alive: true, state: 'idle', port: 1 };
  const dot = { configured: true, hosting: true, authorized: true, reportedAt: null, reportState: null, expiresAt: null };
  for (const event of [{ ...roster, sessions: [idle] }, { ...roster, dot }, roster]) {
    if (event === roster) broadcastMatrix({ type: 'state_update', gatewayHasError: true } as BridgeEvent);
    broadcastMatrix(event as BridgeEvent);
    const a = renderPreviewFrame(32), b = renderPreviewFrame(11);
    broadcastMatrix({ ...event, assistants: [] } as BridgeEvent);
    expect(renderPreviewFrame(32)).toEqual(a);
    expect(renderPreviewFrame(11)).toEqual(b);
  }
});

it('keeps tasks, a reported Dot result and disconnects ahead of Pixoo tiles', () => {
  broadcastPixoo(roster);
  expect(pixel(renderPreviewFrame(64), 44, 5)).toEqual([255, 0, 0]);
  const dot = { configured: true, hosting: true, authorized: true, reportedAt: now, reportState: 'completed', expiresAt: null };
  for (const event of [{ ...roster, sessions: [{ id: 'a', alive: true, state: 'processing', port: 1 }] },
      { ...roster, dot }, { type: 'connection', status: 'disconnected' }]) {
    broadcastPixoo(event as BridgeEvent);
    expect(pixel(renderPreviewFrame(64), 44, 5)).not.toEqual([255, 0, 0]);
  }
});

it('refreshes a Tide upload only for a visible change, and removes a cleared tile from every frame', async () => {
  startPixooBridge([{ ip: '127.0.0.2', animation: 'tide' }]);
  broadcastPixoo(roster);
  await vi.advanceTimersByTimeAsync(500);
  expect(upload).toHaveBeenCalledTimes(1);
  for (const frame of upload.mock.calls[0][1]) expect(pixel(frame, 44, 5)).toEqual([255, 0, 0]);
  broadcastPixoo({ ...roster, assistants: [{ ...muse, phase: 'opening' }, pickle] });
  await vi.advanceTimersByTimeAsync(TIDE_POLICY.sceneFloorMs + 500);
  expect(upload).toHaveBeenCalledTimes(1);
  broadcastPixoo({ type: 'sessions_list', sessions: [] });
  await vi.advanceTimersByTimeAsync(500);
  expect(upload).toHaveBeenCalledTimes(2);
  for (const frame of upload.mock.calls[1][1]) expect(pixel(frame, 44, 5)).not.toEqual([255, 0, 0]);
});

it('pages a third service without painting over an adjacent row or reading a supplied tile', () => {
  const task = {id:'abcdef0123456789',provider:'gemini',revision:1,canFocus:true,state:'ended',tile:tile(0xe0)};
  const tiles = readAssistantTiles(roster.assistants,{version:1,items:[task]});
  expect(tiles).toHaveLength(3);
  expect(tiles[2].pixels.length).toBe(64);
  expect(tiles[2].pixels).not.toEqual(tiles[0].pixels);
  for (const size of [11,32,64] as const) {
    const initial = new Uint8Array(size*size*3);
    const first = paintAssistantTiles(initial,size,tiles,0);
    const last = paintAssistantTiles(initial,size,tiles,size===11 ? 8000 : 4000);
    expect(last.length).toBe(initial.length);
    expect(last).not.toEqual(first);
    expect(pixel(last,size===11?1:size===32?12:44,size===11?10:size===32?20:14)).toEqual(rgb(UI.idle));
    expect(pixel(last,0,7)).toEqual([0,0,0]);
  }
});

it('reserves the amber line for a reported input request, not the end of a turn', () => {
  const task = {id:'abcdef0123456789',provider:'copilot-cli',revision:2,canFocus:false};
  for (const [state, color] of [['input_requested', UI.attn], ['ended', UI.idle], ['working', UI.cyan]]) {
    const tiles = readAssistantTiles([], {version:1,items:[{...task,state}]});
    expect(pixel(paintAssistantTiles(new Uint8Array(11*11*3),11,tiles,0),1,10)).toEqual(rgb(color));
  }
});

it('uses one matrix position per provider and keeps input ahead of unrelated idle apps', () => {
  const base = { provider: 'gemini', state: 'watching', canFocus: true, revision: 1 };
  const items = [
    { ...base, id: '0011223344556677' },
    { ...base, id: '1122334455667788', state: 'working' },
    { ...base, id: '2233445566778899', provider: 'copilot-cli', canFocus: false, state: 'input_requested' },
  ];
  const tiles = readAssistantTiles([{ ...muse, phase: 'ready' }], { version: 1, items });
  expect(tiles).toHaveLength(3);
  expect(tiles.map(t => t.color)).toEqual([UI.attn, UI.cyan, UI.idle].map(c => parseInt(c.slice(1), 16)));
  expect(tiles[2].pixels[0]).toBe(0xe0);
});
