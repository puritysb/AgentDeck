import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionInfo } from '@agentdeck/shared';
import { revealSession, rolloutOwners } from '../system/reveal-session.js';

const { execute } = vi.hoisted(() => ({execute: vi.fn()}));
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) };
});

const id = 'aabbccdd-1234-4321-aabc-123456789abc';
const row: SessionInfo = {
  id: 'observed:antigravity:' + id, agentType: 'antigravity', controlMode: 'observed',
  alive: true, projectName: 'same name', port: 0,
};
const ps = '21 1 ?? /Applications/iTerm.app/Contents/MacOS/iTerm2\n30 21 ttys003 agy\n31 21 ttys004 agy';

it('only associates a Codex process with the complete rollout ID', () => {
  expect(rolloutOwners('p10\nn/tmp/rollout-date-' + id + '.jsonl.bak\np20\nn/tmp/rollout-date-' + id + '.jsonl', id)).toEqual([20]);
});

describe.runIf(process.platform === 'darwin')('macOS session reveal', () => {
  beforeEach(() => execute.mockReset());

  it('selects the TTY of the process holding this conversation lock', async () => {
    execute.mockResolvedValueOnce({stdout: ps}).mockResolvedValueOnce({stdout: '31'}).mockResolvedValueOnce({stdout:'Tab selected'});
    expect(await revealSession(row)).toBe('Tab selected');
    expect(execute.mock.calls[1][1].at(-1)).toMatch(new RegExp(id + '\\.lock$'));
    expect(execute.mock.calls[2][1][1]).toContain('/dev/ttys004');
  });

  it('leaves ambiguous holders and a changed selection alone', async () => {
    execute.mockResolvedValueOnce({stdout:ps}).mockResolvedValueOnce({stdout:'30\n31'});
    expect(await revealSession(row)).toBe('Window unknown');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(await revealSession(row, () => false)).toBe('Window unknown');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it.each([id, 'observed:codex-app:' + id])('opens the exact native or Node Codex id %s', async sessionId => {
    execute.mockResolvedValueOnce({stdout:''});
    expect(await revealSession({...row, id:sessionId, agentType:'codex-app'})).toBe('Link requested');
    expect(execute.mock.calls[0][1]).toEqual(['-b','com.openai.codex','codex://threads/' + id]);
  });

  it('declines a desktop thread ID containing URL parameters', async () => {
    execute.mockResolvedValueOnce({stdout: ps});
    expect(await revealSession({...row, id:id + '?prompt=other', agentType:'codex-app'})).toBe('Window unknown');
    expect(execute.mock.calls.every(([file]) => file !== '/usr/bin/open')).toBe(true);
  });
});
