import { panelHint, type PanelBadge } from './dot-panel.js';
import type { DeckAssistant, ExternalTask } from './protocol.js';
import { stableTabPositions, readExternalTasks, taskTag, TASK_NAMES, TASK_STATES } from './external-tasks.js';
import { TASK_ART } from './external-task-art.generated.js';
import { renderAgentFace } from './svg-renderers/index.js';
import { UI } from './design-tokens.js';

// Desktop targets are fixed by the plugin. No incoming session, PI message or
// user prompt can select an executable or supply automation code.
export const desktopAgents = ['muse', 'pickle'] as const;
export type DesktopAgent = (typeof desktopAgents)[number];
export type AgentId = 'dot' | DesktopAgent;
export type AgentPreference = { mode: 'off' | 'open' } | { mode: 'task'; task: string };
export type ConnectorSettings = Record<DesktopAgent, AgentPreference>;
export interface AgentKey {
  id: DesktopAgent;
  art?: { png: string; portrait: string; portrait2x?: string; tile: string };
  badge: PanelBadge;
  revision: string;
  requestId?: string;
}
export interface TaskKey {
  id: 'task';
  task: ExternalTask;
  tag?: string;
  badge: 'OPEN' | 'WAIT';
}
export type ConnectorKey = AgentKey | TaskKey;

export function taskKeys(snapshot: unknown): TaskKey[] {
  const tasks = readExternalTasks(snapshot);
  return tasks.map(task => {
    const tag = taskTag(task, tasks);
    return { id: 'task', task, ...(tag && { tag }), badge: task.canFocus ? 'OPEN' : 'WAIT' };
  });
}

export const agentApps = {
  muse: { name: 'Muse', bundle: 'com.meta.endo', team: 'V9WTTPBFK9' },
  pickle: { name: 'Pickle', bundle: 'com.pickle.desktop', team: 'Z4W7D32JN6' },
} as const;

export function connectorSettings(input: unknown): ConnectorSettings {
  const parse = (id: DesktopAgent): AgentPreference => {
    const v = (input as Partial<ConnectorSettings> | null)?.[id];
    if (v?.mode === 'off' || v?.mode === 'open') return { mode: v.mode };
    if (
      v?.mode !== 'task' ||
      typeof v.task !== 'string' ||
      !v.task.trim() ||
      v.task.length > 500 ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(v.task)
    )
      throw new Error('Invalid agent settings');
    return { mode: 'task', task: v.task.trim() };
  };
  return { muse: parse('muse'), pickle: parse('pickle') };
}

// Leave a session and NEXT reachable even on sparse profiles. Dot keeps
// first priority and any quota strip is outside the available range.
export function connectorKeys(keys: readonly ConnectorKey[], available: number, sessions: number) {
  const keep = sessions > 1 ? 2 : sessions;
  const visible = keys.slice(0, Math.max(0, available - keep));
  return stableTabPositions(visible, key => key.id === 'task' ? key.task : undefined);
}

export function agentBinding(key: ConnectorKey | undefined, dotBinding = 'dot'): string {
  if (key?.id === 'task') return ['task',key.task.provider,key.task.id,key.task.revision].join('/');
  return key ? [key.id, key.revision, key.requestId].join('/') : dotBinding;
}

export function assistantPhase(badge: PanelBadge): DeckAssistant['phase'] {
  switch (badge) {
    case 'OPEN': case 'RUN': case 'TEST': return 'ready';
    case 'OPENING': return 'opening';
    case 'WAIT': return 'waiting';
    case 'DONE': return 'answered';
    case 'BLOCKED': return 'blocked';
    case 'TIMEOUT': case 'UNKNOWN': return 'unknown';
    default: return 'error';
  }
}

export function panelColor(badge: PanelBadge): string {
  switch (assistantPhase(badge)) {
    case 'ready': return UI.hudText;
    case 'opening': case 'waiting': return UI.cyan;
    case 'answered': return UI.ok;
    case 'error': return UI.error;
    default: return UI.attn;
  }
}

/** This allow-list is the entire advertisement. Keep prompts, local paths,
 * request ids, configuration revisions and the high-resolution PNG private. */
export function deckAssistants(keys: readonly AgentKey[]): DeckAssistant[] {
  return keys.map(({ id, badge, art }) => ({
    id, phase: assistantPhase(badge),
    ...(art ? { portrait: art.portrait, tile: art.tile,
      ...(art.portrait2x ? { portrait2x: art.portrait2x } : {}) } : {}),
  }));
}

function renderTaskKey(task: ExternalTask, tag?: string) {
  const color = task.state === 'failed' ? UI.error : task.state === 'working' ? UI.cyan
    : task.state === 'input_requested' ? UI.attn : UI.hudSubtext;
  const cli = task.provider === 'copilot-cli';
  return renderAgentFace({
    cli,
    name: TASK_NAMES[task.provider].toUpperCase(),
    portrait: `<image x="50" y="29" width="44" height="44" href="data:image/png;base64,${TASK_ART[task.provider].png}"/>`,
    status: TASK_STATES[task.state].toUpperCase(),
    color,
    detail: task.canCompose && !tag ? 'OPEN · HOLD TO WRITE'
      : (!cli && task.canFocus ? 'OPEN TAB' : 'READ ONLY') + (tag ? ' · ' + tag : ''),
  });
}

export function panelStatus(badge: PanelBadge): string {
  // RUN and TEST are available actions. Neither is evidence of live work.
  if (badge === 'RUN') return 'RUN TASK';
  if (badge === 'TEST') return 'TEST';
  if (badge === 'WAIT') return 'WAITING';
  if (badge === 'DONE') return 'ANSWERED';
  return badge;
}

export function renderAgentKey(key: ConnectorKey) {
  if (key.id === 'task') return renderTaskKey(key.task, key.tag);
  const { id, badge, art } = key;
  const name = agentApps[id].name.toUpperCase();
  const portrait = art && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(art.png) && art.png.length <= 12288
    ? `<image x="47" y="26" width="50" height="50" href="data:image/png;base64,${art.png}"/>`
    : `<text x="72" y="65" font-size="38" font-weight="700" fill="${UI.hudText}">${name[0]}</text>`;
  return renderAgentFace({ name, portrait, status: panelStatus(badge), color: panelColor(badge), detail: panelHint(badge) });
}
