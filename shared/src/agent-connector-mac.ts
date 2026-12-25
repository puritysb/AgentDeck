import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentApps,
  connectorSettings,
  desktopAgents,
  type AgentKey,
  type ConnectorSettings,
  type DesktopAgent,
} from './agent-connector.js';
import { connectorAccessibility } from './agent-connector-ax.js';
import { acquire, directory, invokePanel, panelSupported, prefix, run, writeLocal } from './dot-panel-mac.js';
import { panelRequest, panelResults, type PanelBadge, type PanelResult } from './dot-panel.js';
import type { SessionInfo } from './protocol.js';

type Host = 'streamdeck' | 'ulanzi';
const settingsFile = 'agent-connectors.json';
const timeout = 180_000;
const receiptName = (id: DesktopAgent) => 'agent-' + id + '-runtime.json';
const stages = [
  'signed',
  'opened',
  'window',
  'active',
  'stable',
  'contained',
  'recheck',
  'confirming',
  'confirmed',
  'recognized',
  'verified',
  'written',
  'attempt',
  'pressed',
  'cleared',
  'reply',
] as const;
type Stage = (typeof stages)[number];
type Receipt = {
  id: DesktopAgent;
  revision: string;
  host: Host;
  source: 'inspector' | 'key';
  pid: number;
  at: number;
  startedAt: number;
  taskId: string;
  result: PanelResult | 'OPENING' | 'WAIT' | 'opened';
  stages: Partial<Record<Stage, number>>;
};

function settings() {
  try {
    const data = JSON.parse(readFileSync(join(directory(), settingsFile), 'utf8'));
    if (typeof data.revision !== 'string' || !data.revision) throw new Error('Missing revision');
    return { revision: data.revision as string, agents: connectorSettings(data.agents) };
  } catch {
    return { revision: '', agents: { muse: { mode: 'off' }, pickle: { mode: 'off' } } as ConnectorSettings };
  }
}

export function loadConnectors() {
  return settings().agents;
}
export function saveConnectors(value: unknown) {
  const agents = connectorSettings(value);
  writeLocal(directory(), settingsFile, { revision: randomUUID(), agents });
  return agents;
}

function receipt(id: DesktopAgent): Receipt | undefined {
  try {
    const r = JSON.parse(readFileSync(join(directory(), receiptName(id)), 'utf8'));
    if (r.id === id && Number.isSafeInteger(r.at)) return r;
  } catch {
    /* No local result yet. */
  }
}

function unresolved(row: Receipt) {
  return !!row.stages?.attempt && !['DONE', 'BLOCKED'].includes(row.result);
}

function finalized(row: Receipt) {
  const file = 'agent-' + row.id + '-history.json';
  let list: Receipt[] = [];
  try {
    const prev = JSON.parse(readFileSync(join(directory(), file), 'utf8'));
    if (Array.isArray(prev)) list = prev.slice(0, 4);
  } catch {
    /* First run. */
  }
  writeLocal(directory(), file, [row, ...list]);
}

export function agentKeys(now = Date.now()): AgentKey[] {
  const { revision, agents } = settings();
  const keys: AgentKey[] = [];
  for (const id of desktopAgents) {
    if (agents[id].mode === 'off') continue;
    let badge: PanelBadge = agents[id].mode === 'task' ? 'RUN' : 'OPEN';
    const last = receipt(id);
    if (last && last.revision === revision && last.at <= now) {
      const age = now - last.at;
      const r = last.result;
      if (r === 'OPENING' || r === 'WAIT') badge = age < timeout + 60_000 ? r : 'UNKNOWN';
      else if (unresolved(last)) badge = 'UNKNOWN';
      else if (r !== 'opened' && panelResults.includes(r) && age < (r === 'DONE' ? 3000 : 30000)) badge = r;
    }
    keys.push({ id, revision, badge });
  }
  return keys;
}

export function observeConnectors(update: (keys: AgentKey[]) => void) {
  if (!panelSupported) return;
  let signature = '';
  const check = () => {
    const keys = agentKeys();
    const value = JSON.stringify(keys);
    if (value !== signature) {
      signature = value;
      update(keys);
    }
  };
  check();
  return setInterval(check, 500).unref();
}

function previousReply(id: DesktopAgent) {
  try {
    const data = JSON.parse(readFileSync(join(directory(), 'agent-' + id + '-target.json'), 'utf8'));
    if (data.id === id && /^[0-9a-f]{16}$/.test(data.taskId)) return 'DONE ' + data.taskId;
  } catch {
    /* First use requires the user to identify the conversation. */
  }
}

async function signedApp(id: DesktopAgent) {
  const spec = agentApps[id];
  const path = '/Applications/' + spec.name + '.app';
  // codesign -R treats an unprefixed argument as a file path.
  const requirement =
    '=anchor apple generic and identifier "' +
    spec.bundle +
    '" and certificate leaf[subject.OU] = "' +
    spec.team +
    '"';
  await run('/usr/bin/codesign', ['--verify', '-R', requirement, path], '', 12000);
  return { bundle: spec.bundle, name: spec.name, path };
}

// Property inspectors may check both installations without opening apps,
// taking focus, reading drafts, or creating requests.
export async function checkAgents() {
  const results = await Promise.all(
    desktopAgents.map(async (id) => {
      const name = agentApps[id].name;
      let app;
      try {
        app = await signedApp(id);
      } catch {
        return name + ' · Check installation or signature';
      }
      try {
        const result = await run(
          '/usr/bin/osascript',
          ['-l', 'JavaScript', '-e', prefix + connectorAccessibility],
          JSON.stringify({ ...app, probe: true }),
          10000,
        );
        const status: Record<string, string> = {
          APP: 'Open the installed app',
          ACCESS: 'Allow Accessibility',
          LOGIN: 'Sign in',
          WINDOW: 'Open a chat window',
          FIELD: 'Open your assistant chat',
          FIELD_FOUND: 'Chat field found',
          PRIMARY: 'Primary chat found',
          MULTIPLE: 'Close extra editors',
          UNLABELED: 'Unrecognized editor',
          READ_ONLY: 'Editor is read-only',
        };
        return name + ' · ' + (status[result] ?? 'Could not check');
      } catch {
        return name + ' · Could not check';
      }
    }),
  );
  return results.join(' / ');
}

// Only run the exact local task already displayed by this inspector. Never
// accept a prompt, a shell command or a new destination from a run event.
export async function runFromInspector(host: Host, id: unknown, displayed: unknown) {
  const key = agentKeys().find((k) => k.id === id);
  if (!key || key.badge !== 'RUN') return 'Wait for RUN';
  const pref = loadConnectors()[key.id];
  if (pref.mode !== 'task' || pref.task !== displayed) return 'Check saved task';
  const ok = await invokeAgent({ host, key, action: 'tap', source: 'inspector' });
  return agentApps[key.id].name + ' · ' + (ok ? 'DONE' : (receipt(key.id)?.result ?? 'Not started'));
}

export interface AgentConnector {
  host: Host;
  key?: AgentKey;
  source?: 'inspector' | 'key';
  action: 'tap' | 'open' | 'menu';
  sessions?: readonly SessionInfo[];
}

// Dot keeps its original shortcut, menu, recovery and receipt formats. All
// three use the same inter-process lock while the foreground app is in use.
export async function invokeAgent({
  host,
  key,
  action,
  sessions,
  source = 'key',
}: AgentConnector): Promise<boolean> {
  if (!key) return invokePanel(action, sessions);
  if (!panelSupported || !desktopAgents.includes(key.id)) return false;
  const id = key.id;
  const taskId = randomUUID().replaceAll('-', '').slice(0, 16);
  const unlock = acquire(taskId);
  if (!unlock) return false;
  const row: Receipt = {
    id,
    taskId,
    revision: key.revision,
    pid: process.pid,
    host,
    source,
    startedAt: Date.now(),
    at: Date.now(),
    result: 'OPENING',
    stages: {},
  };
  const record = (result: Receipt['result']) => {
    row.at = Date.now();
    row.result = result;
    writeLocal(directory(), receiptName(id), row);
    if (result !== 'OPENING' && result !== 'WAIT') finalized(row);
  };
  let started = false;
  try {
    const fresh = agentKeys().find((k) => k.id === id);
    const { revision, agents } = settings();
    const pref = agents[id];
    if (
      !fresh ||
      revision !== key.revision ||
      fresh.revision !== revision ||
      pref.mode === 'off' ||
      fresh.badge === 'OPENING' ||
      fresh.badge === 'WAIT'
    )
      return false;
    const send = action === 'tap' && key.badge === 'RUN' && fresh.badge === 'RUN' && pref.mode === 'task';
    const prior = receipt(id);
    const recheck = prior && prior.revision === revision && unresolved(prior);
    if (recheck) {
      // Retain the original ID across both hosts. A retry after submission
      // can read a reply, but must never submit again.
      row.taskId = prior.taskId;
      row.stages = { ...prior.stages, recheck: Date.now() };
      row.startedAt = prior.startedAt;
    }
    record('OPENING');
    started = true;
    const app = await signedApp(id);
    const path = app.path;
    row.stages.signed = Date.now();
    await run('/usr/bin/open', [path], '', 10000);
    row.stages.opened = Date.now();
    if ((!send && !recheck) || pref.mode !== 'task') {
      record('opened');
      return true;
    }
    if (settings().revision !== revision) {
      record('PANEL');
      return false;
    }
    const input = {
      ...app,
      task: pref.task,
      previous: previousReply(id),
      ...panelRequest(pref.task, row.taskId),
      recheck,
      waitMs: recheck ? 8000 : timeout,
    };
    const output = await run(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', prefix + connectorAccessibility],
      JSON.stringify(input),
      timeout + 50_000,
      (line) => {
        const stage = stages.find((s) => s === line);
        if (!stage) return;
        row.stages[stage] = Date.now();
        try {
          record(row.stages.attempt ? 'WAIT' : 'OPENING');
        } catch {
          /* The final receipt write reports storage failure. */
        }
      },
    );
    let outcome = panelResults.find((s) => s === output) ?? 'ERROR';
    if (outcome === 'DONE' || outcome === 'BLOCKED') {
      const s = row.stages;
      if (
        !(s.confirmed || s.recognized) ||
        !s.verified ||
        !s.written ||
        !s.attempt ||
        !s.pressed ||
        !s.cleared ||
        !s.reply
      )
        outcome = 'UNKNOWN';
    }
    record(outcome);
    if (outcome === 'DONE' && settings().revision === revision) {
      writeLocal(directory(), 'agent-' + id + '-target.json', { id, taskId: row.taskId });
    }
    return outcome === 'DONE';
  } catch {
    if (started) {
      try {
        record(row.stages.attempt ? 'UNKNOWN' : row.stages.opened ? 'ERROR' : 'APP');
      } catch {
        /* Refuse further input on storage errors. */
      }
    }
    return false;
  } finally {
    unlock();
  }
}
