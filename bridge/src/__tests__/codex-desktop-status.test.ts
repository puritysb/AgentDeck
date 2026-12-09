import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { expect, it, vi } from 'vitest';
import { CodexDesktopApprovals, readCodexDesktopApprovals } from '../codex-desktop-status.js';
import type { ObservedSession } from '../passive-observer.js';

const THREAD = '01a2565b-eac4-7062-9d99-000000000001';
const OTHER = '01a2565b-eac4-7062-9d99-000000000002';

it.skipIf(process.platform === 'win32')('uses exact live thread status and clears the display when it resolves', async () => {
  const path = await mkdtemp(join(tmpdir(), 'ad-status-'));
  const listener = createServer();
  const ws = new WebSocketServer({ server: listener });
  const requests: string[] = [];
  let waiting = true;
  let invalidReply = false;
  const now = vi.spyOn(Date, 'now');
  try {
    const socket = join(path, 'server.sock');
    await new Promise<void>(resolve => listener.listen(socket, resolve));
    const controlDir = join(path, 'app-server-control');
    await mkdir(controlDir, { mode: 0o700 });
    const alias = join(controlDir, 'app-server-control.sock');
    await symlink(socket, alias);

    ws.on('connection', client => client.on('message', data => {
      const request = JSON.parse(data.toString());
      requests.push(request.method);
      if (request.method === 'initialize') client.send(JSON.stringify({ id: request.id, result: {} }));
      if (request.method !== 'thread/read') return;
      expect(request.params.includeTurns).toBe(false);
      const id = request.params.threadId;
      client.send(JSON.stringify({
        id: request.id,
        result: { thread: {
          id: invalidReply || id === OTHER ? 'different-thread' : id,
          status: { type: 'active', activeFlags: waiting ? ['waitingOnApproval'] : ['waitingOnUserInput'] },
        } },
      }));
    }));

    const row: ObservedSession = {
      id: 'observed:codex-app:' + THREAD, agentType: 'codex-app', state: 'processing',
      projectName: 'Fixture', alive: true, pid: 0, port: 0, controlMode: 'observed',
    };
    const unrelated = { ...row, id: 'observed:codex-app:' + OTHER };
    const cli = { ...row, agentType: 'codex-cli' as const };
    const changed = vi.fn();
    const approvals = new CodexDesktopApprovals(changed, alias);

    expect(await approvals.diagnostics()).toEqual({
      connectionState: 'connected',
      lastSuccessfulReadAt: null,
    });
    expect(approvals.applyTo([row, unrelated, cli])).toEqual([row, unrelated, cli]);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(approvals.applyTo([row, unrelated, cli])).toEqual([
      { ...row, state: 'awaiting_permission' }, unrelated, { ...cli, state: 'awaiting_permission' },
    ]);
    const firstRead = (await approvals.diagnostics()).lastSuccessfulReadAt;
    expect(firstRead).toEqual(expect.any(Number));
    waiting = false;
    now.mockReturnValue(Date.now() + 4_000);
    approvals.applyTo([row, unrelated, cli]);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(approvals.applyTo([row, unrelated, cli])).toEqual([row, unrelated, cli]);
    const diagnostics = await approvals.diagnostics();
    expect(diagnostics.connectionState).toBe('connected');
    expect(diagnostics.lastSuccessfulReadAt).toBeGreaterThan(firstRead!);

    invalidReply = true;
    now.mockReturnValue(Date.now() + 4_000);
    approvals.applyTo([row]);
    expect(await approvals.diagnostics()).toEqual(diagnostics);

    await rm(alias);
    now.mockReturnValue(Date.now() + 4_000);
    expect(await approvals.diagnostics()).toEqual({
      connectionState: 'missing',
      lastSuccessfulReadAt: diagnostics.lastSuccessfulReadAt,
    });
    await writeFile(alias, 'fixture');
    expect(await new CodexDesktopApprovals(changed, alias).diagnostics()).toEqual({
      connectionState: 'unsafe',
      lastSuccessfulReadAt: null,
    });
    expect(new Set(requests)).toEqual(new Set(['initialize', 'initialized', 'thread/read']));
    expect(await readCodexDesktopApprovals(join(path, 'absent.sock'), [THREAD])).toEqual(new Set());
  } finally {
    now.mockRestore();
    for (const client of ws.clients) client.terminate();
    ws.close();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await rm(path, { recursive: true, force: true });
  }
});
