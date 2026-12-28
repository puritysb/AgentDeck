import type { DeckAssistant } from '@agentdeck/shared';

const phases = new Set<DeckAssistant['phase']>(['ready','opening','waiting','answered','blocked','unknown','error']);

/** Authenticated, same-user plugin advertisements only. Never copy arbitrary
 * client fields, especially task content or a renderer-supplied image URL. */
export function assistantRows(value: unknown): DeckAssistant[] {
  if (!Array.isArray(value) || value.length > 2) return [];
  const rows: DeckAssistant[] = [];
  for (const item of value) {
    const {id, phase, portrait, portrait2x, tile} = item ?? {};
    if ((id !== 'muse' && id !== 'pickle') || !phases.has(phase) || rows.some(r => r.id === id)) continue;
    rows.push({ id, phase,
      ...(typeof portrait === 'string' && portrait.length === 1368 && /^[A-Za-z0-9+/]{1365}[AQgw]==$/.test(portrait) ? {portrait} : {}),
      ...(typeof portrait2x === 'string' && portrait2x.length === 5464 && /^[A-Za-z0-9+/]{5461}[AQgw]==$/.test(portrait2x) ? {portrait2x} : {}),
      ...(typeof tile === 'string' && tile.length === 88 && /^[A-Za-z0-9+/]{85}[AQgw]==$/.test(tile) ? {tile} : {}),
    });
  }
  return rows;
}

export class AssistantRegistry<Client extends object> {
  private clients = new Map<Client, DeckAssistant[]>();
  register(client: Client, value: unknown): boolean {
    const before = JSON.stringify(this.snapshot());
    const rows = assistantRows(value);
    // A partial/invalid advertisement must not erase a known good peer.
    // Absent and [] are the existing explicit unregister paths.
    if (value !== undefined && (!Array.isArray(value) || rows.length !== value.length)) return false;
    this.clients.delete(client);
    if (rows.length) this.clients.set(client, rows);
    return JSON.stringify(this.snapshot()) !== before;
  }
  remove(client: Client): boolean {
    return this.clients.delete(client);
  }
  snapshot(): DeckAssistant[] {
    const rows = new Map<string, DeckAssistant>();
    for (const client of this.clients.values()) for (const row of client) rows.set(row.id, row);
    return [...rows.values()].sort((a,b) => a.id < b.id ? -1 : 1);
  }
}
