import type { SessionInfo } from './protocol.js';

export const DECK_IDLE_RETURN_MS = 60_000;

/** Count uninterrupted, confirmed idle time for the session on this deck. */
export class DeckIdleReturn {
  private sessionId?: string;
  private since = 0;

  reset(): void { this.sessionId = undefined; }

  due(row: SessionInfo | undefined, state: unknown, blocked: boolean, now = Date.now()): boolean {
    if (!row?.alive || row.state !== 'idle' || state !== 'idle' || blocked || row.requestId
      || row.options?.length || row.stopRequested || row.reviewStatus === 'running'
      || (row.queuedDirectives ?? 0) > 0 || (row.subagents?.active ?? 0) > 0 || (row.backgroundTaskCount ?? 0) > 0) {
      this.reset();
      return false;
    }
    if (this.sessionId !== row.id) {
      this.sessionId = row.id;
      this.since = now;
    }
    return now - this.since >= DECK_IDLE_RETURN_MS;
  }
}
