import type { PromptDecisionResultEvent, SessionInfo } from './protocol.js';

export const emptyDeckStatus = { label: 'HUB READY', subtitle: 'NO SESSION', icon: 'hub', tone: 'ready' } as const;

/** A display-only wait might belong to a messaging app, with no terminal on this host. */
export function deckWaitHint(agent: SessionInfo['agentType'], state: string | undefined) {
  return {
    label: state === 'awaiting_option' ? 'QUESTION' : 'PERMIT?',
    subtitle: agent === 'hermes' ? 'answer in Hermes' : agent === 'openclaw' ? 'check Gateway' : 'answer in terminal',
  };
}

export interface DeckDecisionReceipt {
  instance: string;
  id: string;
  status?: PromptDecisionResultEvent['status'];
}

/** Only a matching decision and prompt can update the displayed receipt. */
export class DeckPromptDecisions {
  private readonly pending = new Map<string, DeckDecisionReceipt>();
  // Legacy gateways may never publish instance IDs. Once a specific gateway
  // has supplied one, an older relay cannot re-arm its unbound choices.
  private readonly identifiedGateways = new Set<string>();

  requiresGatewayInstance(sessionId?: string) {
    return !!sessionId && this.identifiedGateways.has(sessionId);
  }

  disconnect() {
    this.pending.clear();
    this.identifiedGateways.clear();
  }

  get(sessionId: string) { return this.pending.get(sessionId); }

  begin(session: SessionInfo, id: string): boolean {
    const instance = session.promptInstanceId;
    if (!instance || this.get(session.id)?.instance === instance) return false;
    this.pending.set(session.id, { instance, id });
    return true;
  }

  receive(event: PromptDecisionResultEvent): boolean {
    const pending = this.get(event.sessionId);
    if (!pending || pending.id !== event.decisionId || pending.instance !== event.promptInstanceId || pending.status) return false;
    pending.status = event.status;
    return true;
  }

  retain(sessions: readonly SessionInfo[]) {
    for (const row of sessions) {
      if (row.agentType === 'openclaw' && row.promptInstanceId) this.identifiedGateways.add(row.id);
    }
    for (const [id, entry] of this.pending) {
      if (!sessions.some(row => row.id === id && row.promptInstanceId === entry.instance)) this.pending.delete(id);
    }
  }
}
