import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenForTaskReports, taskSocketPath } from '../external-task-socket.js';
import { openTaskChannel, sendHook } from '../external-task-transport.js';

describe.runIf(process.platform === 'darwin')('macOS task publisher socket', () => {
  const port = 45201;
  let root: string;
  let folder: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'adk-'));
    vi.stubEnv('AGENTDECK_DATA_DIR', root);
    folder = join(root, 'adk');
    mkdirSync(folder, { mode: 0o700 });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('requires a private directory and a real owned socket, and leaves occupied paths alone', () => {
    const path = taskSocketPath(port, process.pid, 'listen')!;
    expect(path).toBe(join(folder, 't-' + port + '-' + process.pid + '.sock'));
    expect(taskSocketPath(port, process.pid, 'connect')).toBeUndefined();
    for (const [target, mode] of [[folder, 0o750], [root, 0o770]] as const) {
      chmodSync(target, mode);
      expect(taskSocketPath(port, process.pid, 'listen')).toBeUndefined();
      chmodSync(target, 0o700);
    }
    writeFileSync(path, '');
    expect(taskSocketPath(port, process.pid, 'listen')).toBeUndefined();
    expect(taskSocketPath(port, process.pid, 'connect')).toBeUndefined();
    rmSync(path);
    symlinkSync(join(root, 'missing'), path);
    expect(taskSocketPath(port, process.pid, 'listen')).toBeUndefined();
    expect(taskSocketPath(port, process.pid, 'connect')).toBeUndefined();
  });

  it('delivers a short-lived Copilot hook without asking the TCP listener for a dashboard', async () => {
    let tcp = 0;
    const daemon = createServer();
    daemon.on('connection', socket => { ++tcp; socket.destroy(); });
    daemon.listen(0, '127.0.0.1');
    await once(daemon, 'listening');
    const handle = daemon.address();
    if (!handle || typeof handle === 'string') throw new Error('No loopback port');
    const port = handle.port;
    const removed = vi.fn(), unavailable = vi.fn();
    const updates: Record<string, unknown>[] = [];
    const path = taskSocketPath(port, process.pid, 'listen')!;
    try {
      listenForTaskReports(daemon, port, (socket, frame) => {
        updates.push(frame);
        socket.send(JSON.stringify({ type: 'external_task_ack', version: 1, accepted: true }));
      }, removed, unavailable);
      await vi.waitFor(() => expect(taskSocketPath(port, process.pid, 'connect')).toBe(path));
      writeFileSync(join(root, 'daemon.json'), JSON.stringify({ port, pid: process.pid }));
      const timestamp = Date.now();
      const event = { timestamp, sessionId: 'private-id', prompt: 'private-data' };
      await sendHook('userPromptSubmitted', Readable.from([JSON.stringify(event)]));
      await vi.waitFor(() => expect(removed).toHaveBeenCalledOnce());
      expect(tcp).toBe(0);
      expect(updates).toEqual([{ type: 'external_task_update', version: 1,
        provider: 'copilot-cli', state: 'working', revision: timestamp, id: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
      expect(unavailable).not.toHaveBeenCalled();
    } finally {
      daemon.close();
    }
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  }, 15_000);

  it('accepts reports without a dashboard connection and retires the link on close', async () => {
    const daemon = createServer();
    const removed = vi.fn(), unavailable = vi.fn();
    const submitted = vi.fn((socket: WebSocket) => {
      socket.send(JSON.stringify({ type: 'external_task_ack', version: 1, accepted: true }));
    });
    const path = taskSocketPath(port, process.pid, 'listen')!;
    const active = listenForTaskReports(daemon, port, submitted, removed, unavailable);
    const open = (origin?: string) => new WebSocket('ws://127.0.0.1:' + port + '/tasks/v1', {
      createConnection: () => connect(path), origin,
    });
    try {
      await vi.waitFor(() => expect(taskSocketPath(port, process.pid, 'connect')).toBe(path));
      expect(taskSocketPath(port, process.pid + 1, 'connect')).toBeUndefined();
      await expect(openTaskChannel(() => open('https://example.invalid'))).rejects.toThrow('unavailable');
      const client = await openTaskChannel(() => open());
      expect(active?.size).toBe(1);
      const report = { type: 'external_task_update', version: 1, id: '1415666655554444',
        provider: 'gemini', state: 'watching', revision: Date.now() };
      const reply = once(client, 'message');
      client.send(JSON.stringify(report));
      const [raw] = await reply;
      expect(JSON.parse(raw.toString())).toEqual({ type: 'external_task_ack', version: 1, accepted: true });
      expect(submitted).toHaveBeenCalledWith(expect.anything(), report);
      const closed = once(client, 'close');
      client.send(JSON.stringify({ type: 'external_task_focus', id: report.id }));
      await closed;
      expect(submitted).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(removed).toHaveBeenCalledWith(submitted.mock.calls[0][0]));
      expect(active?.size).toBe(0);
      expect(unavailable).not.toHaveBeenCalled();
    } finally {
      daemon.emit('close');
    }
    await vi.waitFor(() => expect(existsSync(path)).toBe(false));
  }, 15_000);
});
