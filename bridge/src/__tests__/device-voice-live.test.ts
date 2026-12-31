import { DeviceVoiceCollector, reviewAudio } from '../device-voice.js';
import { Panel } from '../live/panel.js';
import { Presence } from '../live/presence.js';
import { secondLook, localReview } from '../live/review.js';

import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { Desk, directed, summary } from '../live/desk.js';
import { BoardDesk, boardMode } from '../live/boards.js';
import { Evidence } from '../live/evidence.js';
import { evaluatePauses, FRAME_BYTES, measure } from '../live/endpoint.js';
import { readMono, collectTurn } from '../live/audio.js';
import { buildWav } from '../device-voice.js';

const paths: string[] = [];
function temp() {
  const root = mkdtempSync(join(tmpdir(), 'desk-test-'));
  paths.push(root);
  return root;
}
afterEach(() => { for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true }); });

const rows = [
  { id: 'one', alive: true, agentType: 'codex', state: 'processing' },
  { id: 'two', alive: true, agentType: 'claude', state: 'awaiting_permission' },
  { id: 'three', alive: false, agentType: 'codex', state: 'processing' },
];
function frames(n: number, voice = false) {
  return Buffer.alloc(FRAME_BYTES * n, voice ? 4 : 0);
}
describe('Live read-only desk', () => {
  it('answers the waiting question and keeps the same target after a roster reorder', () => {
    let now = 0;
    const desk = new Desk(() => now);
    expect(summary(rows)).toEqual({ total: 2, working: 1, waiting: 1 });
    expect(desk.answer('누가 기다리고 있어?', rows)).toContain('claude');
    expect(desk.answer('again', [...rows].reverse())).toContain('claude');
    expect(desk.answer('again', [rows[0]])).toBeUndefined();
    now += 30001;
    expect(desk.answer('again', rows)).toBeUndefined();
    expect(desk.answer('approve waiting permission', rows)).toBeUndefined();
  });
  it('rejects mentioned, absent and wake-only keywords and deduplicates repeated calls', () => {
    for (const phrase of ['a video said open claw status', '오픈클로', '오픈클로라고 말했어', '상태 알려줘']) {
      expect(directed(phrase)).toBe(false);
    }
    const desk = new Desk();
    expect(desk.answer('오픈클로, 상태 알려줘', rows, true)).toContain('2개');
    expect(desk.answer('Open Claw status', rows, true)).toBeUndefined();
  });
  it('defaults to existing delivery and keeps silent candidates away from the roster', async () => {
    expect(boardMode({}, 't_embed')).toBeUndefined();
    expect(boardMode({ liveBoards: 'desk' }, 'host')).toBeUndefined();
    const dir = temp();
    const board = new BoardDesk(dir);
    const never = async () => { throw new Error('unexpected lookup'); };
    await board.begin('shadow', 'ips_10', true).answer('오픈클로 현황', '', never);
    await board.begin('desk', 'ips_10', true).answer('status', '', never);
    await board.begin('shadow', 'ips_10', false).answer('status', '', never);
    const report = new Evidence(dir, 'ips_10').report();
    expect(report.counts).toMatchObject({ shadow: 2, rejected: 1 });
    expect(report.wake).toMatchObject({ retained: 2, counts: { shadow: 1, rejected: 1 } });
  });
  it('keeps host controls independent and trains only on manual releases', async () => {
    const dir = temp();
    const board = new BoardDesk(dir);
    expect(boardMode({ liveBoards: 'desk' }, 'host-speaker')).toBeUndefined();
    expect(boardMode({ liveHostPtt: 'desk' }, 'host-speaker')).toBe('desk');
    expect(boardMode({ liveHostPtt: 'desk' }, 'ips_10')).toBeUndefined();
    const file = join(dir, 'hold.wav');
    writeFileSync(file, buildWav(Buffer.concat([frames(10, true), frames(38), frames(12, true)]), 16000));
    for (const released of [true, false]) {
      await board.begin('desk', 'mac', false, released).answer('status', file, async () => rows);
    }
    const report = new Evidence(dir, 'mac').report();
    expect(report.counts.answered).toBe(2);
    expect(report.endpoint.samples).toBe(1);
    expect(report.endpoint.candidates[0].validationCuts).toBe(1);
  });
  it('suppresses delayed results from another device and keeps content out of persisted evidence', async () => {
    const dir = temp();
    const board = new BoardDesk(dir);
    const old = board.begin('desk', 'ips_10', false);
    const pending = old.answer('working secret', '', async () => rows);
    const current = board.begin('desk', 't_embed', false);
    expect(await pending).toBeUndefined();
    expect(await current.answer('status secret', '', async () => rows)).toContain('2 sessions');
    for (const file of readdirSync(dir)) {
      expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(/secret|claude|codex|one|two/);
    }
  });
  it('requires the current still, an exact target, a single use and an unexpired window', () => {
    let now = 0;
    const dir = temp();
    const desk = new BoardDesk(dir, () => now);
    const file = join(dir, 'still.jpg');
    writeFileSync(file, Buffer.from([255,216,255,217]));
    desk.stage(file, 'one');
    const first = desk.pending()!;
    desk.stage(file, 'two');
    const second = desk.pending()!;
    expect(desk.consume(first.id, 'one')).toBeUndefined();
    expect(desk.consume(second.id, 'one')).toBeUndefined();
    expect(desk.consume(second.id, 'two')).toEqual(second);
    expect(desk.consume(second.id, 'two')).toBeUndefined();
    desk.stage(file, 'two');
    now = 60000;
    expect(desk.pending()).toBeUndefined();
  });
});
describe('Live endpoint feedback loop', () => {
  it('uses held-out pauses to veto a premature cut and rolls back after drift', () => {
    const gaps = Array<number>(16).fill(260);
    expect(evaluatePauses(gaps.slice(1)).selectedMs).toBe(1200);
    expect(evaluatePauses(gaps).selectedMs).toBe(600);
    expect(evaluatePauses([...gaps, 640])).toMatchObject({ reason: 'holdout-veto', selectedMs: 1200 });
    expect(evaluatePauses([...gaps, 1520])).toMatchObject({ selectedMs: 1800, baselineCuts: 1, selectedCuts: 0 });
  });
  it('learns from complete turns and applies the chosen policy across process lifetimes and split frames', async () => {
    const pcm = Buffer.concat([frames(9,true),frames(20),frames(10,true),frames(80)]);
    const dir = temp();
    const evidence = new Evidence(dir, 'mac');
    for (let i = 0; i < 16; i++) evidence.record('answered', 100 + i, measure(pcm).gapMs);
    const learned = new Evidence(dir, 'mac').report();
    expect(learned.endpoint.selectedMs).toBe(600);
    const turn = await collectTurn(Readable.from([pcm.subarray(0, 17), pcm.subarray(17)]), learned.endpoint.selectedMs);
    expect(measure(turn)).toEqual({ gapMs: 400, voicedMs: 380, durationMs: 1380 });
    expect(learned.localAnswerMs.p95).toBe(115);
    evidence.reset();
    expect(evidence.report().endpoint.selectedMs).toBe(1200);
  });
  it('rejects corrupt history, bad rate, invalid feedback and incomplete audio', async () => {
    const dir = temp();
    const evidence = new Evidence(dir, 'mac');
    expect(() => evidence.record('rejected', 1, 150)).toThrow();
    expect(() => evidence.record('answered', 1, 150, true)).toThrow();
    writeFileSync(join(dir,'live-mac.json'), '{"version":1,"samples":[{"outcome":"secret"}]}');
    expect(() => evidence.report()).toThrow();
    const path = join(dir, 'audio.wav');
    writeFileSync(path, buildWav(frames(5), 8000));
    expect(() => readMono(path)).toThrow();
    await expect(collectTurn(Readable.from([Buffer.alloc(3)]), 600)).rejects.toThrow();
  });
});

describe('Live daily use', () => {
  it('uses only the current automatic capture for local review, without serializing audio', async () => {
    const collector = new DeviceVoiceCollector();
    const meta = { board: 'ips_10', sessionId: 'openclaw-personal' };
    const pcm = Buffer.alloc(640, 2);
    collector.begin('usb', meta);
    collector.append('usb', pcm);
    const usb = collector.end('usb', {})!;
    const wifi = collector.saveDirect(pcm, meta);
    const manual = collector.saveDirect(pcm, { board: 'ips_10' });
    try {
      for (const capture of [usb, wifi]) {
        const bytes = readFileSync(capture.wavPath);
        writeFileSync(capture.wavPath, 'changed');
        expect({ ...capture }[reviewAudio]).toEqual(bytes);
        expect(JSON.stringify(capture)).not.toContain('Buffer');
      }
      expect(manual[reviewAudio]).toBeUndefined();
      await expect(localReview(undefined, 'http://127.0.0.1:19121/inference')).rejects.toThrow('audio');
    } finally { usb.cleanup(); wifi.cleanup(); manual.cleanup(); }
  });

  it('reviews only plausible misses, requires matching intent, and rejects an unavailable model', async () => {
    const dir = temp();
    const desk = new BoardDesk(dir);
    let calls = 0;
    const ask = (text: string, reply?: string, panelHit = false) =>
      desk.begin('desk', 'ips_10', true).answer(text, '', async () => rows, async () => {
        ++calls;
        if (!reply) throw new Error('timeout');
        return reply;
      }, panelHit);
    for (const text of ['오픈클로', '오픈글로', '지금 작업 상태 알려줘', '오픈글로 상태 알려줘라고 말했어', '오픈글로 실행해']) {
      expect(await ask(text)).toBeUndefined();
    }
    expect(await ask('오픈클로, 작업 중')).toContain('작업 중');
    expect(calls).toBe(0);
    const near = '오픈글로, 지금 작업 상태 알려줘.';
    expect(await ask(near, '오픈클로, 누가 기다려?')).toBeUndefined();
    expect(await ask(near)).toBeUndefined();
    expect(await ask(near, '오픈클로 지금 작업 상태 알려줘.')).toContain('세션');
    expect(calls).toBe(3);
    expect(new Evidence(dir, 'ips_10').report().wake?.secondPass).toEqual({ confirmed: 1, disagreed: 1, unavailable: 1 });
    const q = '지금 작업 상태 알려줘.';
    expect((await secondLook(q, async () => q, true)).review).toBe('confirmed');
    expect((await secondLook(q, async () => '상태', true)).review).toBe('disagreed');
    expect((await secondLook(q, async () => q)).review).toBeUndefined();
    for (const url of ['https://example.org/inference', 'http://127.0.0.1:19121/other']) {
      await expect(localReview(undefined, url)).rejects.toThrow('endpoint');
    }
  });

  it('counts real manual holds and photo routing independently of automatic wake', () => {
    const dir = temp();
    const desk = new BoardDesk(dir);
    const file = join(dir, 'hold.wav');
    writeFileSync(file, buildWav(frames(20, true), 16000));
    desk.manual('t_embed', file, true, 123);
    desk.manual('ips_10', file, false, 123);
    desk.photoOutcome(true, 42);
    expect(new Evidence(dir, 't_embed').report().endpoint.samples).toBe(1);
    expect(new Evidence(dir, 'ips_10').report().wake?.retained).toBe(0);
    expect(new Evidence(dir, 't_display_pro').report().counts.photoRouted).toBe(1);
    expect(desk.pending()).toBeUndefined();
  });

  it('deduplicates transport observations, expires old snapshots and retains no device identifiers', () => {
    const dir = temp();
    let now = 0;
    const p = new Presence(dir, () => now);
    p.sample(['ips_10', 'ips_10', 'secret']);
    p.sample(['t_embed']);
    p.info({ board: 'ips_10', wakeReady: true, wakeEnabled: false });
    expect(p.status(['ips_10']).wake?.enabled).toBe(false);
    now = 300000;
    expect(p.status(['ips_10']).wake).toBeNull();
    p.sample(['ips_10']);
    expect(new Presence(dir, () => now).status([]).seenWindows).toEqual({ t_embed: 1, ips_10: 2, t_display_pro: 0 });
    expect(readFileSync(join(dir, 'live-presence.json'), 'utf8')).not.toContain('secret');
  });

  it('enables only one freshly identified panel, confirms via telemetry and never reapplies after manual mute', async () => {
    let now = 0, enabled = false, detections = 1;
    const ports = [{ port: 'a', board: 'ips_10', deviceInfoFresh: false }];
    const edits: boolean[] = [];
    const p: Panel = new Panel(() => ports, (port, msg) => {
      if (msg.type === 'wake_word_config') {
        enabled = msg.enabled === true;
        edits.push(enabled);
      }
      p.info(port, { board: 'ips_10', wakeReady: true, wakeEnabled: enabled, wakeDetections: detections });
      return true;
    }, () => now);
    expect(await p.configure(true)).toBeUndefined();
    ports[0].deviceInfoFresh = true;
    expect((await p.configure(true))?.enabled).toBe(true);
    expect(await p.takeDetection()).toBe(false);
    detections++;
    expect(await p.takeDetection()).toBe(true);
    expect(await p.takeDetection()).toBe(false);
    now += 100000;
    detections++;
    expect(await p.takeDetection()).toBe(false);
    enabled = false;
    expect((await p.configure())?.enabled).toBe(false);
    ports.push({ ...ports[0], port: 'b' });
    expect(await p.configure(true)).toBeUndefined();
    expect(edits).toEqual([true]);
  });
});
