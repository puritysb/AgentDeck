import type { DeckAction } from '@agentdeck/shared';

/** Studio sends run after keydown, sometimes without keydown. A pending
 * repaint or a prompt swap must not change an answer or turn NEXT into OPEN. */
export class DecisionKeys {
  private readonly shown = new Map<string, string>();
  private readonly held = new Map<string, string | undefined>();

  static binding(action?: DeckAction) {
    if (action?.kind === 'decision') return JSON.stringify([action.sessionId, action.promptInstanceId, action.index]);
    if (action?.kind === 'open' || action?.kind === 'page' || action?.kind === 'back') return JSON.stringify(action);
  }

  pushed(context: string, binding?: string) {
    if (binding) this.shown.set(context, binding);
    else this.shown.delete(context);
  }

  down(context: string) { this.held.set(context, this.shown.get(context)); }
  up(context: string) { this.held.delete(context); }
  clear(context: string) { this.up(context); this.shown.delete(context); }

  matches(context: string, action?: DeckAction) {
    const binding = DecisionKeys.binding(action);
    return this.shown.get(context) === binding && (!this.held.has(context) || this.held.get(context) === binding);
  }
}
