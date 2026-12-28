import { DOT_LIMITS } from './dot-rules.js';
import type { DeckAssistant, ExternalTask, SessionsListEvent } from './protocol.js';

// Shared visual identity only. These providers keep their session transport
// and permission controls. They never accept an external task receipt.
export const PERSONAL_SESSION_NAMES = { openclaw: 'OpenClaw', hermes: 'Hermes' } as const;

// One loop of a working mark on the dashboard. Each evenly spaced key is
// [horizontal pt, vertical pt, clockwise degrees, scale change in percent]
// for a 36-point icon. Begin and end in the idle pose. Only the mark moves.
type AgentKeyframe = readonly [number, number, number, number];
export const AGENT_MOTION = {
  // Tilt the linked loops together, then settle back to level.
  'claude-duet': { period: 3200, keys: [
    [0,0,0,0], [0,0.5,-5,-2], [0,-0.5,4,3], [0,-1.5,13,5],
    [0,-1,9,3], [0,0.5,1,0], [0,0,-3,-1], [0,0,0,0],
  ] },
  // Follow the rising tip of the star. A quick glint, then a long fall.
  gemini: { period: 2600, keys: [
    [0,0,0,0], [0.5,-1,1,2], [1,-2.5,3,10], [1.5,-2,2,4],
    [1,-1,1,1], [0,0,0,0], [-1,1,-2,-3], [-0.5,1,-1,-2],
  ] },
  // Hatch tilts to listen, with a short pause before nodding.
  muse: { period: 4500, keys: [
    [0,0,0,0], [1,-0.5,3,1], [2,-0.5,8,2], [2,0,8,1],
    [1,0,2,0], [0,1,-2,-1], [-1,-1,-3,2], [-1,0,-2,0],
  ] },
  // A small anticipation and two hops of unequal height.
  pickle: { period: 2050, keys: [
    [0,0,0,0], [0,1,0,-3], [0.5,-3,4,4], [1,0,2,-2],
    [0.5,-1.8,-3,3], [0,0,-1,0], [0,0.3,0,-1], [0,0,0,0],
  ] },
  // Two sideways steps, with a short lift on each step.
  openclaw: { period: 3400, keys: [
    [0,0,0,0], [1.5,-1,2,1], [3,0,0,0], [1.5,-1,-2,1],
    [0,0,0,0], [-1.5,-1,-2,1], [-3,0,0,0], [-1.5,-1,2,1],
  ] },
  // A shallow figure eight, turning before the direction changes.
  hermes: { period: 4200, keys: [
    [0,0,0,0], [2,-1.7,4,1], [2.7,0,2,1], [2,1.7,-3,0],
    [0,0,-4,0], [-2,-1.7,-2,1], [-2.7,0,2,1], [-2,1.7,3,0],
  ] },
  // Slow buoyant rise. Stay near the crest for a beat before descending.
  dot: { period: 3900, keys: [
    [0,0,0,0], [0.5,-1.8,-2,1], [1,-2.6,-3,3], [1,-2.4,-2,3],
    [0.5,-1,0,1], [-0.5,0.8,2,0], [-1,1.5,3,-2], [-0.5,1,2,-1],
  ] },
} as const satisfies Record<string, { period: number; keys: readonly AgentKeyframe[] }>;

export function isPersonalSession(agent: unknown): agent is keyof typeof PERSONAL_SESSION_NAMES {
  return typeof agent === 'string' && Object.hasOwn(PERSONAL_SESSION_NAMES, agent);
}

export const MAX_EXTERNAL_TASKS = 8;
// Only a first-party dashboard or a registered board receives the private
// roster. A role never replaces transport authentication or host ownership.
export const TASK_DASHBOARD_CLIENTS: readonly string[] = ['mac-dashboard', 'streamdeck-plugin', 'ulanzi-plugin'];
// A local simulator can share the daemon's account with a deck. Its announced
// display role still rules out publishing work or returning to a browser tab.
export const TASK_DISPLAY_CLIENTS: readonly string[] = ['ios-dashboard', 'android-dashboard', 'eink-device', 'tui'];
/** Shared Node/Swift admission window and CLI expiry, in milliseconds. */
export const TASK_TIMING = {
  maxLag: 60_000, maxAhead: 5_000, working: 30 * 60_000, receipt: 3 * 60_000,
} as const;
export const TASK_NAMES = { gemini: 'Gemini', 'claude-duet': 'Claude Duet', 'copilot-cli': 'Copilot CLI' } as const;
export const TASK_STATES = {
  watching: 'Tab linked', working: 'Working', input_requested: 'Input request',
  ended: 'Turn ended', failed: 'Failed', unknown: 'Unknown',
} as const satisfies Record<ExternalTask['state'], string>;
export const TASK_ORDER = {
  input_requested: 0, failed: 1, working: 2, ended: 3, unknown: 4, watching: 5,
} as const satisfies Record<ExternalTask['state'], number>;
export const TAB_TASK_STATES: readonly ExternalTask['state'][] = ['watching', 'working', 'ended'];
export const HOOK_TASK_STATES: readonly ExternalTask['state'][] = ['working', 'input_requested', 'ended', 'failed', 'unknown'];

export function isTabProvider(value: unknown): value is 'gemini' | 'claude-duet' {
  return value === 'gemini' || value === 'claude-duet';
}

export function validTaskKey(id: unknown, revision: unknown): boolean {
  return typeof id === 'string' && /^[0-9a-f]{16}$/.test(id)
    && typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0;
}

/** Validate independently at ingress and display. Never relay unknown fields. */
export function readExternalTask(input: unknown): ExternalTask | undefined {
  if (!input || typeof input !== 'object') return;
  const { id, revision, provider, state, canFocus } = input as ExternalTask;
  if (!validTaskKey(id, revision) || typeof canFocus !== 'boolean') return;
  if (isTabProvider(provider)) {
    if (!TAB_TASK_STATES.includes(state)) return;
  } else if (provider !== 'copilot-cli' || canFocus || !HOOK_TASK_STATES.includes(state)) return;
  const compose = canFocus && state !== 'working' && (input as ExternalTask).canCompose === true;
  return { id, provider, state, revision, canFocus, ...(compose && { canCompose: true }) };
}

/** Omit all tab controls on read-only surfaces, including compact serial. */
export function readOnlyTask({ id, provider, state, revision }: ExternalTask): ExternalTask {
  return { id, provider, state, revision, canFocus: false };
}

export function readExternalTasks(input: unknown): ExternalTask[] {
  const { version, items } = (input ?? {}) as { version?: unknown; items?: unknown };
  if (version !== 1 || !Array.isArray(items) || items.length > MAX_EXTERNAL_TASKS) return [];
  const rows: ExternalTask[] = [];
  for (const item of items) {
    const row = readExternalTask(item);
    if (!row) continue;
    if (rows.some(r => r.id === row.id)) return []; // Ambiguous target.
    rows.push(row);
  }
  return rows;
}

export interface ExternalTaskFocus {
  type: 'external_task_focus';
  version: 1;
  id: string;
  revision: number;
  intent?: 'compose';
}

/** This channel can reveal a tab or open an empty editor in Chrome.
 * No prompt or instruction supplied over this channel can be executed. */
export function taskFocus(task: ExternalTask, intent?: unknown): ExternalTaskFocus | undefined {
  const target = readExternalTask(task);
  if (!target?.canFocus) return;
  const frame: ExternalTaskFocus = { type: 'external_task_focus', version: 1, id: task.id, revision: task.revision };
  if (intent === undefined) return frame;
  if (intent === 'compose' && target.canCompose) return { ...frame, intent };
}

// Legacy producers retain their own wire shapes, scopes and interaction policies.
// A wait for an app reply is never presented as a user approval or successful run.
export type LinkedTask = ExternalTask & { name: string; source: 'tab' | 'hook'; focus?: ExternalTaskFocus };
export type ExternalWork =
  | LinkedTask
  | { id: 'dot'; name: 'Dot'; provider: 'dot'; source: 'report'; revision: number;
      state: 'needs_attention' | 'working' | 'completed' | 'failed'; focus?: never }
  | { id: DeckAssistant['id']; name: string; provider: DeckAssistant['id']; source: 'receipt';
      state: Exclude<DeckAssistant['phase'], 'ready'>; focus?: never };

/** Presentation only. Count the complete live snapshot before paging.
 * A short badge can collide, so distinguish collisions deterministically.
 * Navigation always uses the full handle and revision. */
export function taskTag(task: ExternalTask, snapshot: readonly ExternalTask[]): string | undefined {
  const peers = snapshot.filter(t => t.provider === task.provider);
  if (peers.length < 2) return;
  const suffix = task.id.slice(-4);
  const code = suffix.toUpperCase();
  const matching = peers.filter(t => t.id.endsWith(suffix)).map(t => t.id).sort();
  return matching.length > 1 ? code + '-' + (matching.indexOf(task.id) + 1) : code;
}

export function compareTaskPositions(a: ExternalTask, b: ExternalTask): number {
  const left = a.provider === b.provider ? a.id : a.provider;
  const right = a.provider === b.provider ? b.id : b.provider;
  return left < right ? -1 : left > right ? 1 : 0;
}

// Choose the visible subset by urgency first. Only rearrange browser tabs,
// leaving desktop launchers, CLI notifications and approvals in their slots.
export function stableTabPositions<T>(visible: T[], taskOf: (row: T) => ExternalTask | undefined): T[] {
  const tabs = visible.flatMap((row, index) => {
    const task = taskOf(row);
    return task && isTabProvider(task.provider) ? [{ index, row, task }] : [];
  });
  if (tabs.length < 2) return visible;
  const ordered = tabs.slice().sort((a, b) => compareTaskPositions(a.task, b.task));
  const result = visible.slice();
  tabs.forEach(({ index }, i) => { result[index] = ordered[i]!.row; });
  return result;
}

export function isLinkedTask(row: ExternalWork): row is LinkedTask {
  return row.source === 'tab' || row.source === 'hook';
}

export function externalWork(
  event: Pick<SessionsListEvent, 'externalTasks' | 'assistants' | 'dot'>,
  now = Date.now(),
): ExternalWork[] {
  const rows = readExternalTasks(event.externalTasks).map((task): ExternalWork => {
    const focus = taskFocus(task);
    return {
      ...task, name: TASK_NAMES[task.provider],
      source: isTabProvider(task.provider) ? 'tab' : 'hook', ...(focus ? { focus } : {}),
    };
  });
  const dot = event.dot;
  if (dot?.configured === true && dot.hosting === true && dot.authorized === true
      && dot.reportedAt !== null && Number.isSafeInteger(dot.reportedAt)
      && dot.reportedAt >= 0 && dot.reportedAt <= now && now - dot.reportedAt < DOT_LIMITS.reportFreshMs
      && (dot.expiresAt === null || (Number.isSafeInteger(dot.expiresAt) && dot.expiresAt > now))) {
    const state = dot.reportState;
    if (state === 'needs_attention' || state === 'working' || state === 'failed' || state === 'completed') {
      rows.push({ id: 'dot', name: 'Dot', provider: 'dot', state, revision: dot.reportedAt, source: 'report' });
    }
  }
  const { assistants } = event;
  if (Array.isArray(assistants) && assistants.length <= 2) {
    for (const item of assistants) {
      if (item?.id !== 'muse' && item?.id !== 'pickle') continue;
      const { id, phase } = item;
      if (!['opening','waiting','answered','blocked','unknown','error'].includes(phase)
        || phase === 'ready' || rows.some(r => r.id === id)) continue;
      rows.push({ id, provider: id, state: phase, name: id === 'muse' ? 'Muse' : 'Pickle', source: 'receipt' });
    }
  }
  return rows;
}
