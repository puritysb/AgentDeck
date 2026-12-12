const MAX_RETAINED_TURNS = 2048;

export function codexApprovalTurnId(payload: Record<string, unknown>): string | undefined {
  const turn = payload.turn_id ?? payload['turn-id'];
  return typeof turn === 'string' && turn.length > 0 && turn.length <= 256 ? turn : undefined;
}

/** Pending asynchronous reads are invalidated by later session activity.
 * Only pending reads are retained; parallel notification/hold twins coexist. */
export class CodexApprovalProbes {
  private pending = new Map<string, Map<object, () => boolean>>();
  private readonly closed = new Set<string>();

  isClosed(sessionId: string, turnId: string | undefined): boolean {
    return turnId !== undefined && this.closed.has(JSON.stringify([sessionId, turnId]));
  }

  close(sessionId: string, turnId: string | undefined): void {
    this.invalidate(sessionId);
    if (!turnId || sessionId.length > 256) return;
    this.closed.add(JSON.stringify([sessionId, turnId]));
    if (this.closed.size > MAX_RETAINED_TURNS) {
      const oldest = this.closed.values().next().value;
      if (oldest !== undefined) this.closed.delete(oldest);
    }
  }

  begin(sessionId: string, liveHold: () => boolean = () => false): { current: () => boolean; dispose: () => void } {
    const token = {};
    const tokens = this.pending.get(sessionId) ?? new Map<object, () => boolean>();
    tokens.set(token, liveHold);
    this.pending.set(sessionId, tokens);
    return {
      current: () => this.pending.get(sessionId)?.has(token) === true,
      dispose: () => {
        tokens.delete(token);
        if (tokens.size === 0 && this.pending.get(sessionId) === tokens) this.pending.delete(sessionId);
      },
    };
  }

  invalidate(sessionId: string, terminal = true): void {
    // Parallel tool progress cannot release a hook that Codex is still
    // waiting for. Terminal activity always invalidates both twins.
    if (!terminal && [...(this.pending.get(sessionId)?.values() ?? [])].some(live => live())) return;
    this.pending.delete(sessionId);
  }
}
