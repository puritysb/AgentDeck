import {
  MAX_EXTERNAL_TASKS, TASK_ORDER, TASK_TIMING, isTabProvider, readExternalTask, taskFocus, validTaskKey,
  type ExternalTask, type ExternalTaskFocus, type ExternalTaskSnapshot,
} from '@agentdeck/shared';

interface Entry<Client> { task: ExternalTask; owner?: Client }

/** Local reports are opt-in. Browser observations live only on the producing
 * connection. CLI hooks are one-shot and must age out even after a crash. */
export class ExternalTaskRegistry<Client extends object> {
  private readonly entries = new Map<string, Entry<Client>>();
  private readonly closed = new Map<string, number>();

  // After a burst of closures, reject delayed starts through the last
  // discarded timestamp. Running turns and live tabs keep their own clocks.
  private closedThrough = 0;

  private remember(id: string, revision: number) {
    // Eviction can revisit a turn receipt older than its session close.
    if (revision <= (this.closed.get(id) ?? this.closedThrough)) return;
    this.closed.set(id, revision);
    if (this.closed.size <= 64) return;
    this.closedThrough = Math.max(this.closedThrough, Math.min(...this.closed.values()));
    for (const [key, time] of this.closed) if (time <= this.closedThrough) this.closed.delete(key);
  }

  update(client: Client, value: unknown, now = Date.now()): boolean {
    const { type, version, id, provider, state, revision, canCompose } = (value ?? {}) as Omit<ExternalTask, 'state'> & {
      type: string; version: number; state: unknown;
    };
    if (type !== 'external_task_update' || version !== 1 || !validTaskKey(id, revision)
      || revision < now - TASK_TIMING.maxLag || revision > now + TASK_TIMING.maxAhead) return false;
    const prior = this.entries.get(id);
    const tab = isTabProvider(provider);
    if (revision <= (this.closed.get(id) ?? 0) || (prior && (prior.task.provider !== provider
      || prior.task.revision >= revision || (tab && prior.owner !== client)))) return false;
    // A prompt-mode CLI can deliver sessionEnd before agentStop, or lose the
    // latter on shutdown. A normal close supplies a neutral turn-end receipt.
    // Never re-date or replace an already observed terminal result.
    const complete = provider === 'copilot-cli' && state === 'complete';
    const terminal = prior?.task.state === 'ended' || prior?.task.state === 'failed';
    if ((!prior || (terminal && !tab)) && revision <= this.closedThrough) return false;
    if (provider === 'copilot-cli' && (state === 'closed' || (complete && terminal))) {
      this.remember(id, revision);
      if (!terminal) this.entries.delete(id);
      return true;
    }
    const task = readExternalTask({ id, provider, state: complete ? 'ended' : state, revision, canFocus: tab, canCompose });
    if (!task || state === 'unknown') return false;
    if (!prior && tab && Array.from(this.entries.values()).some(e => e.owner === client)) return false;
    if (!prior && this.entries.size >= MAX_EXTERNAL_TASKS) {
      // Only expired/inert hook receipts are replaceable. Never steal a pinned tab.
      const victim = Array.from(this.entries.values())
        .filter(e => !e.owner && e.task.state !== 'working' && e.task.state !== 'input_requested')
        // For equal timestamps, keep the first IDs in the snapshot on both daemons.
        .sort((a, b) => a.task.revision - b.task.revision || b.task.id.localeCompare(a.task.id))[0];
      if (!victim) return false;
      this.remember(victim.task.id, victim.task.revision);
      this.entries.delete(victim.task.id);
    }
    this.entries.set(id, tab ? { task, owner: client } : { task });
    return true;
  }

  remove(client: Client): boolean {
    for (const [id, row] of this.entries) {
      if (row.owner !== client) continue;
      this.remember(id, row.task.revision);
      this.entries.delete(id);
      return true;
    }
    return false;
  }

  sweep(now = Date.now()): boolean {
    let changed = false;
    if (now - this.closedThrough > TASK_TIMING.maxLag) this.closedThrough = 0;
    for (const [id, time] of this.closed) if (now - time > TASK_TIMING.maxLag) this.closed.delete(id);
    for (const [id, entry] of this.entries) {
      if (entry.owner) continue;
      const { task } = entry;
      const age = now - task.revision;
      const running = task.state === 'working' || task.state === 'unknown';
      if (age >= (running ? TASK_TIMING.working : 0) + TASK_TIMING.receipt) {
        this.entries.delete(id);
        changed = true;
      } else if (task.state === 'working' && age >= TASK_TIMING.working) {
        entry.task = { ...task, state: 'unknown' };
        changed = true;
      }
    }
    return changed;
  }

  target(input: unknown): { client: Client; frame: ExternalTaskFocus } | undefined {
    const { type, version, id, revision, intent } = (input ?? {}) as ExternalTaskFocus;
    if (type !== 'external_task_focus' || version !== 1 || !validTaskKey(id, revision)) return;
    const entry = this.entries.get(id);
    if (!entry?.owner || entry.task.revision !== revision) return;
    const frame = taskFocus(entry.task, intent);
    if (frame) return { client: entry.owner, frame };
  }

  snapshot(): ExternalTaskSnapshot {
    const items = Array.from(this.entries.values(), e => e.task);
    items.sort((a,b) => TASK_ORDER[a.state] - TASK_ORDER[b.state]
      || b.revision - a.revision || a.id.localeCompare(b.id));
    return { version: 1, items };
  }
}
