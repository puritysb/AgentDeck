/**
 * A session key on Stream Deck, Ulanzi or the Mac preview must say "working"
 * and "needs you" in the same two colours as every other product screen
 * (DESIGN.md §2.7). The key renderer once carried its own teal for working and
 * Tailwind ambers for its text, so a working session was cyan on the island and
 * teal on the hardware. No snapshot noticed, because none pinned a colour.
 */
import { describe, it, expect } from 'vitest';
import { renderSessionSlot, renderDetailInfo } from '../svg-renderers/session-slot-renderer.js';
import { Session } from '../design-tokens.js';
import { State } from '../states.js';
import type { SessionInfo } from '../protocol.js';

const session = (state: string): SessionInfo =>
  ({ id: 'a', port: 0, projectName: 'api', agentType: 'claude-code', state }) as SessionInfo;
const hues = (svg: string) => new Set((svg.match(/#[0-9A-Fa-f]{6}\b/g) ?? []).map((c) => c.toUpperCase()));
// The colours the key renderer used before it was bound to the session tokens.
const RETIRED = ['#2DD4BF', '#CCFBF1', '#FCD34D', '#FBBF24'];

describe('session key state colours', () => {
  it('draws working and waiting keys in the shared session colours', () => {
    const working = hues(renderSessionSlot(session(State.PROCESSING), false, 3));
    const waiting = hues(renderSessionSlot(session(State.AWAITING_PERMISSION), false, 3));
    expect(working.has(Session.working.toUpperCase())).toBe(true);
    expect(waiting.has(Session.awaiting.toUpperCase())).toBe(true);
    expect(working.has(Session.awaiting.toUpperCase()), 'amber is reserved for needs-you').toBe(false);
    for (const retired of RETIRED) {
      expect(working.has(retired)).toBe(false);
      expect(waiting.has(retired)).toBe(false);
    }
  });

  it('keeps amber for the question on the detail key, not for a running tool', () => {
    const asking = renderDetailInfo({ ...session(State.AWAITING_PERMISSION), question: 'Edit config?' }, State.AWAITING_PERMISSION);
    const running = renderDetailInfo(session(State.PROCESSING), State.PROCESSING, 'Bash');
    expect(hues(asking).has(Session.awaiting.toUpperCase())).toBe(true);
    expect(hues(running).has(Session.awaiting.toUpperCase())).toBe(false);
    expect(hues(running).has(Session.working.toUpperCase())).toBe(true);
    for (const retired of RETIRED) expect(hues(asking).has(retired) || hues(running).has(retired)).toBe(false);
  });
});
