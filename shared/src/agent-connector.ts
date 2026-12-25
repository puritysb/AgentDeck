import type { PanelBadge } from './dot-panel.js';
import { escSvgText, svgFrame } from './svg-renderers/index.js';
import { Ink, UI } from './design-tokens.js';

// Desktop targets are fixed by the plugin. No incoming session, PI message or
// user prompt can select an executable or supply automation code.
export const desktopAgents = ['muse', 'pickle'] as const;
export type DesktopAgent = (typeof desktopAgents)[number];
export type AgentId = 'dot' | DesktopAgent;
export type AgentPreference = { mode: 'off' | 'open' } | { mode: 'task'; task: string };
export type ConnectorSettings = Record<DesktopAgent, AgentPreference>;
export interface AgentKey {
  id: DesktopAgent;
  badge: PanelBadge;
  revision: string;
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
export function connectorKeys(keys: readonly AgentKey[], available: number, sessions: number) {
  const keep = sessions > 1 ? 2 : sessions;
  return keys.slice(0, Math.max(0, available - keep));
}

export function agentBinding(key: AgentKey | undefined): string {
  return key ? key.id + '/' + key.revision : 'dot';
}

export function renderAgentKey({ id, badge }: AgentKey) {
  const busy = badge === 'OPENING' || badge === 'WAIT';
  const ready = badge === 'OPEN' || badge === 'RUN';
  const color = badge === 'DONE' ? UI.ok : busy || ready ? UI.cyan : UI.attn;
  const hint =
    badge === 'DONE'
      ? 'Tap to chat'
      : busy
        ? 'Working'
        : badge === 'OPEN'
          ? 'Open app'
          : badge === 'RUN'
            ? 'Hold to chat'
            : 'Tap to check';
  const name = agentApps[id].name.toUpperCase();
  return svgFrame(
    Ink.s900,
    `<g text-anchor="middle" font-family="IBM Plex Sans">
    <rect x="49" y="12" width="46" height="46" rx="15" fill="${color}"/>
    <text x="72" y="44" font-size="26" font-weight="700" fill="${Ink.s900}">${name[0]}</text>
    <text x="72" y="82" font-size="18" fill="${UI.hudText}">${name}</text>
    <text x="72" y="105" font-size="15" fill="${color}">${escSvgText(badge)}</text>
    <text x="72" y="125" font-size="11" fill="${UI.hudText}">${hint}</text></g>`,
  );
}
