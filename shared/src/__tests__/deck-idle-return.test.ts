import { expect, it } from 'vitest';
import { DECK_IDLE_RETURN_MS, DeckIdleReturn } from '../deck-idle-return.js';
import type { SessionInfo } from '../protocol.js';

it('counts uninterrupted idle time and restarts after an action or a focus change', () => {
  const timer = new DeckIdleReturn();
  const row = { id: 'a', alive: true, state: 'idle' } as SessionInfo;
  const due = (now: number, changes: Partial<SessionInfo> = {}, blocked = false) =>
    timer.due({ ...row, ...changes }, 'idle', blocked, now);
  expect(due(0)).toBe(false);
  expect(due(DECK_IDLE_RETURN_MS - 1)).toBe(false);
  expect(due(DECK_IDLE_RETURN_MS)).toBe(true);
  for (const changes of [{ state: 'processing' }, { requestId: 'approval' }, { backgroundTaskCount: 1 }, { state: undefined }]) {
    expect(due(70000, changes)).toBe(false);
    expect(due(80000)).toBe(false);
  }
  expect(due(150000, {}, true)).toBe(false);
  expect(due(160000)).toBe(false);
  expect(due(230000, { id: 'b' })).toBe(false);
  timer.reset();
  expect(due(300000, { id: 'b' })).toBe(false);
});
