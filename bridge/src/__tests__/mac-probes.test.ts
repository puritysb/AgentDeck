import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MacProbes, MAX_CONCURRENT_PROBES, type Probe } from '../mac-probes.js';

const workers: FakeWorker[] = [];
class FakeWorker extends EventEmitter {
  sent: Probe[] = [];
  constructor() { super(); workers.push(this); }
  unref() {}
  postMessage(probe: Probe) { if ('id' in probe) this.sent.push(probe); }
  reply(index: number, answer: string | null) {
    this.emit('message', { id: this.sent[index].id, answer: { code: answer ? 0 : 1, stdout: answer ?? '' } });
  }
}
vi.mock('node:worker_threads', () => ({ get Worker() { return FakeWorker; } }));

beforeEach(() => {
  workers.length = 0;
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); });

async function read(client: MacProbes, port: number, timeout: number) {
  const answer = await client.read('/usr/sbin/lsof', [String(port)], timeout, 1024);
  return answer?.code === 1 ? null : answer?.stdout;
}

it('keeps simultaneous owner checks separate even if the second finishes first', async () => {
  const client = new MacProbes();
  const a = read(client, 4001, 500);
  const b = read(client, 4002, 500);
  expect(workers[0].sent.map(p => Number(p.args[0]))).toEqual([4001, 4002]);
  workers[0].reply(1, null);
  workers[0].reply(0, 'first');
  expect(await Promise.all([a, b])).toEqual(['first', null]);
});

it('bounds a stalled worker queue and discards late proof, even for the same port', async () => {
  const client = new MacProbes();
  const pending = Array.from({ length: MAX_CONCURRENT_PROBES }, () => read(client, 4001, 50));
  await vi.advanceTimersByTimeAsync(51);
  expect(await Promise.all(pending)).toEqual(pending.map(() => undefined));
  expect(await read(client, 4001, 50)).toBeUndefined();
  expect(workers[0].sent).toHaveLength(MAX_CONCURRENT_PROBES);
  workers[0].reply(0, 'expired');
  const fresh = read(client, 4001, 50);
  workers[0].reply(1, 'expired');
  workers[0].reply(MAX_CONCURRENT_PROBES, null);
  expect(await fresh).toBeNull();
});

it('returns unknown on worker failure and ignores its exit after replacement', async () => {
  const client = new MacProbes();
  const first = read(client, 4001, 500);
  workers[0].emit('error', new Error('failed'));
  expect(await first).toBeUndefined();
  const retry = read(client, 4001, 500);
  workers[0].emit('exit', 1);
  workers[1].reply(0, 'retry');
  expect(await retry).toBe('retry');
});

it('keeps background scans independent of ownership and rejects a late native reply', async () => {
  const background = new MacProbes();
  const peers = new MacProbes();
  const finished = vi.fn();
  background.run('pmset', ['-g'], 50, 1024, finished);
  const check = read(peers, 4001, 500);
  workers[1].reply(0, 'owner');
  expect(await check).toBe('owner');
  expect(finished).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(55);
  workers[0].reply(0, 'stale display state');
  expect(finished).toHaveBeenCalledWith(undefined);
});
