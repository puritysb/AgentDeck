import {
  State,
  OPENCODE_PERMISSION_CHOICES,
  type PromptOption,
  type PromptOptionsEvent,
  type SessionInfo,
  type StateUpdateEvent,
} from '@agentdeck/shared';

/** Session-owned state used exclusively by the keypad detail view. */
export interface FocusedDetailSnapshot {
  sessionId: string;
  state: State;
  options: PromptOption[];
  tool?: string;
  toolInput?: string;
  question?: string;
  requestId?: string;
  promptInstanceId?: string;
  modelName?: string;
  mode?: string;
  effortLevel?: string;
  suggestedPrompt?: string;
}

/** Exported so the slot manager seeds its own detail cache identically. */
export function stateFromSession(session: SessionInfo): State {
  const state = session.state;
  if (
    state === State.IDLE
    || state === State.PROCESSING
    || state === State.AWAITING_PERMISSION
    || state === State.AWAITING_OPTION
    || state === State.AWAITING_DIFF
    || state === State.DISCONNECTED
  ) {
    return state;
  }
  return session.alive ? State.IDLE : State.DISCONNECTED;
}

/**
 * Prefer an explicit user focus, then the event's source session.
 *
 * `focusedSessionId` is load-bearing, not a hint: `buildStateEvent` sets no
 * `sessionId` at all, so a hook-observed session's AWAITING_PERMISSION options
 * reach the deck attributed only by this field. Narrowing it to `sessionId`
 * silently drops Allow/Deny routing (bridge/src/__tests__/session-deck-awaiting).
 */
function eventSessionId(ev: { sessionId?: string; focusedSessionId?: string }): string | undefined {
  return ev.focusedSessionId || ev.sessionId || undefined;
}

/**
 * Keeps detail rendering isolated from plugin-global state. A state_update is a
 * replacement snapshot, not a partial merge: an omitted model/tool/question is
 * unknown for this session and must never inherit another agent's value.
 */
export class FocusedDetailState {
  private current: FocusedDetailSnapshot | null = null;

  get snapshot(): FocusedDetailSnapshot | null {
    return this.current;
  }

  clear(): void {
    this.current = null;
  }

  prime(session: SessionInfo): FocusedDetailSnapshot {
    this.current = {
      sessionId: session.id,
      state: stateFromSession(session),
      options: session.options ?? [],
      tool: session.currentTool ?? session.currentTask,
      question: session.question,
      requestId: session.requestId,
      promptInstanceId: session.promptInstanceId,
      modelName: session.modelName,
      mode: session.permissionMode,
      effortLevel: session.effortLevel,
    };
    return this.current;
  }

  applyState(ev: StateUpdateEvent, focused: SessionInfo): FocusedDetailSnapshot | null {
    const sourceId = eventSessionId(ev);
    const legacyOpenClawMatch = !sourceId
      && focused.agentType === 'openclaw'
      && ev.agentType === 'openclaw';
    if (sourceId !== focused.id && !legacyOpenClawMatch) return null;

    // An observed session has no live state channel: its state, question and
    // options only ever arrive on its sessions_list row. Opening one sends
    // `focus_session`, and the daemon answers with its GLOBAL state snapshot
    // stamped with that session's focusedSessionId — which passes the check
    // above and, applied as a replacement, blanks the live question and its
    // options off the deck. Re-seed from the row instead, which is per-session
    // by construction.
    if (focused.controlMode === 'observed' || focused.promptInstanceId) {
      return this.prime(focused);
    }

    this.current = {
      sessionId: focused.id,
      state: ev.state,
      options: ev.options ?? [],
      tool: ev.currentTool,
      toolInput: ev.toolInput,
      question: ev.question,
      // SessionInfo is the only safe fallback. Never retain the preceding
      // global model (the GLM→Claude contamination reproduced in device logs).
      modelName: ev.modelName ?? focused.modelName,
      mode: ev.permissionMode ?? focused.permissionMode,
      effortLevel: ev.effortLevel ?? focused.effortLevel,
      suggestedPrompt: ev.state === State.IDLE ? ev.suggestedPrompt : undefined,
    };
    return this.current;
  }

  applyOptions(ev: PromptOptionsEvent, focused: SessionInfo): FocusedDetailSnapshot | null {
    // prompt_options is backward compatibility only. It is actionable in a
    // detail view solely when the daemon correlated it to the selected session.
    if (eventSessionId(ev) !== focused.id) return null;
    if (focused.promptInstanceId) return this.prime(focused);
    const base = this.current?.sessionId === focused.id
      ? this.current
      : this.prime(focused);
    this.current = {
      ...base,
      options: ev.options,
      question: ev.question,
    };
    return this.current;
  }
}

/** Bind approval to the permission actually represented by the detail view.
 * A newer roster row or an old question press must not authorize another tool. */
export function permissionCommandForDetail(
  session: SessionInfo | undefined, detail: FocusedDetailSnapshot | null,
  index: unknown, question: unknown,
): { type: 'permission_decision'; requestId: string; decision: 'allow' | 'deny' } | undefined {
  if (!session || !detail || session.id !== detail.sessionId || session.agentType !== 'opencode'
    || session.controlMode !== 'observed' || session.liveAnswerable !== true
    || session.state !== State.AWAITING_PERMISSION || detail.state !== State.AWAITING_PERMISSION
    || !detail.requestId?.startsWith('ocperm:') || session.requestId !== detail.requestId
    || typeof question !== 'string' || question !== detail.question || question !== session.question) return;
  const choice = OPENCODE_PERMISSION_CHOICES.find(c => c.index === index);
  if (choice) return { type: 'permission_decision', requestId: detail.requestId, decision: choice.decision };
}
