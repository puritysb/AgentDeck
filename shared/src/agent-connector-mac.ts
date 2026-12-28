import { PORTRAIT_TIMEOUT_MS, readAssistantPortrait } from './assistant-portrait-mac.js';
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
import { acquire, confirmDismiss, directory, invokePanel, panelSupported, prefix, run, writeLocal } from './dot-panel-mac.js';
import { panelRequest, panelResults, type PanelAction, type PanelBadge, type PanelResult } from './dot-panel.js';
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
  result: PanelResult | 'OPENING' | 'WAIT' | 'opened' | 'dismissed';
  stages: Partial<Record<Stage, number>>;
};

function settings() {
  try {
    const data = JSON.parse(readFileSync(join(directory(), settingsFile), 'utf8'));
    const revisions = {} as Record<DesktopAgent, string>;
    for (const id of desktopAgents) {
      const revision = data.revisions?.[id] ?? data.revision; // shared revision on older installations
      if (typeof revision !== 'string' || !revision) throw new Error('Missing revision');
      revisions[id] = revision;
    }
    return { revisions, agents: connectorSettings(data.agents) };
  } catch {
    return { revisions: { muse: '', pickle: '' }, agents: { muse: { mode: 'off' }, pickle: { mode: 'off' } } as ConnectorSettings };
  }
}

export function loadConnectors() {
  return settings().agents;
}
export function saveConnectors(value: unknown) {
  const agents = connectorSettings(value);
  const previous = settings();
  const revisions = previous.revisions;
  for (const id of desktopAgents) {
    if (!revisions[id] || JSON.stringify(previous.agents[id]) !== JSON.stringify(agents[id])) {
      revisions[id] = randomUUID();
    }
  }
  writeLocal(directory(), settingsFile, { revision: randomUUID(), revisions, agents });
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
  if (row.result === 'dismissed' || row.result === 'DONE' || row.result === 'BLOCKED') return false;
  return !!row.stages?.attempt || ['OPENING', 'WAIT', 'UNKNOWN', 'TIMEOUT'].includes(row.result);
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
  const { revisions, agents } = settings();
  const keys: AgentKey[] = [];
  for (const id of desktopAgents) {
    if (agents[id].mode === 'off') continue;
    let badge: PanelBadge = agents[id].mode === 'task' ? 'RUN' : 'OPEN';
    const last = receipt(id);
    const revision = revisions[id];
    if (last) {
      const age = now - last.at;
      const r = last.result;
      if (r === 'OPENING' || r === 'WAIT') badge = age >= 0 && age < timeout + 60_000 ? r : 'UNKNOWN';
      else if (unresolved(last)) badge = 'UNKNOWN';
      else if (last.revision === revision && r !== 'opened' && r !== 'dismissed' && panelResults.includes(r)
          && age >= 0 && age < (r === 'DONE' ? 3000 : 30000)) badge = r;
    }
    keys.push({ id, revision, badge, requestId: last?.taskId });
  }
  return keys;
}

export function observeConnectors(update: (keys: AgentKey[]) => void) {
  if (!panelSupported) return;
  let signature = '';
  type PortraitLoad = { art?: AgentKey['art']; retryAt: number; retryDelay: number };
  const portraits = new Map<DesktopAgent, PortraitLoad>();
  const check = () => {
    const keys = agentKeys();
    for (const id of desktopAgents) {
      const key = keys.find(k => k.id === id);
      if (!key) { portraits.delete(id); continue; }
      const cached = portraits.get(id);
      if (cached?.art) {
        key.art = cached.art;
        continue;
      }
      if (cached && performance.now() < cached.retryAt) continue;

      // Retry only the signed, read-only portrait lookup. Infinity keeps
      // the 500 ms poll from starting overlapping reads. Each load owns
      // its slot so disabling and re-enabling cannot revive an old result.
      const slot: PortraitLoad = {
        retryAt: Infinity,
        retryDelay: cached ? Math.min(cached.retryDelay * 2, 300_000) : 30_000,
      };
      portraits.set(id, slot);
      void signedApp(id, PORTRAIT_TIMEOUT_MS).then(async () => {
        if (portraits.get(id) === slot) slot.art = await readAssistantPortrait(id);
      }).catch(() => {
        slot.retryAt = performance.now() + slot.retryDelay;
      });
    }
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

async function signedApp(id: DesktopAgent, verifyTimeout = 12_000) {
  const spec = agentApps[id];
  const path = '/Applications/' + spec.name + '.app';
  // codesign -R treats an unprefixed argument as a file path.
  const requirement =
    '=anchor apple generic and identifier "' +
    spec.bundle +
    '" and certificate leaf[subject.OU] = "' +
    spec.team +
    '"';
  await run('/usr/bin/codesign', ['--verify', '-R', requirement, path], '', verifyTimeout);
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
  const attempt = await invokeDesktop(host, key, 'tap', 'inspector');
  const status = !attempt.started
    ? (attempt.result === 'busy' ? 'Not started · another action is in progress' : 'Not started · check saved task')
    : attempt.result === 'DONE' ? 'DONE · reply received' : attempt.result;
  return agentApps[key.id].name + ' · ' + status;
}

export interface AgentConnector {
  host: Host;
  key?: AgentKey;
  source?: 'inspector' | 'key';
  action: PanelAction;
  dotBinding?: string;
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
  dotBinding,
}: AgentConnector): Promise<boolean> {
  if (!key) return dotBinding ? invokePanel(action, sessions, dotBinding) : invokePanel(action, sessions);
  const attempt = await invokeDesktop(host, key, action, source);
  return attempt.started && ['DONE', 'opened', 'dismissed'].includes(attempt.result);
}

type Attempt =
  | { taskId: string; started: false; result: 'busy' | 'changed' }
  | { taskId: string; started: true; result: Receipt['result'] };

// Report only the outcome of this invocation. A previous success is never evidence
// that a new inspector request ran, especially if another deck owns the lock.
async function invokeDesktop(host: Host, key: AgentKey, action: PanelAction, source: Receipt['source']): Promise<Attempt> {
  const id = key.id;
  const taskId = randomUUID().replaceAll('-', '').slice(0, 16);
  const changed = { taskId, started: false, result: 'changed' } as const;
  if (!panelSupported || !desktopAgents.includes(id)) return changed;
  const unlock = acquire(taskId);
  if (!unlock) return { taskId, started: false, result: 'busy' };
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
    const { revisions, agents } = settings();
    const revision = revisions[id];
    const pref = agents[id];
    if (
      !fresh ||
      revision !== key.revision ||
      fresh.revision !== revision ||
      fresh.requestId !== key.requestId ||
      pref.mode === 'off' ||
      fresh.badge === 'OPENING' ||
      fresh.badge === 'WAIT'
    )
      return changed;
    const prior = receipt(id);
    const recheck = prior && unresolved(prior);
    if (action === 'dismiss') {
      if (!recheck || !await confirmDismiss(agentApps[id].name, prior.taskId)) return changed;
      if (settings().revisions[id] !== revision || receipt(id)?.taskId !== prior.taskId) return changed;
      Object.assign(row, prior);
      record('dismissed');
      return { taskId: row.taskId, started: true, result: 'dismissed' };
    }
    if (action === 'check' && !recheck) return changed;
    if (action === 'tap' && !recheck && (key.badge !== 'RUN' || fresh.badge !== 'RUN' || pref.mode !== 'task')) return changed;
    if (source === 'inspector' && recheck) return changed;
    if (recheck && (action === 'open' || action === 'menu')) {
      const app = await signedApp(id);
      await run('/usr/bin/open', [app.path], '', 10000);
      return { taskId, started: true, result: 'opened' };
    }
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
    if (action === 'open' || action === 'menu') {
      record('opened');
      return { taskId, started: true, result: 'opened' };
    }
    if (!recheck && (settings().revisions[id] !== revision || pref.mode !== 'task')) {
      record('PANEL');
      return changed;
    }
    // Never send the old or the newly saved prompt to a read-only recheck.
    const task = pref.mode === 'task' ? pref.task : '';
    const job = panelRequest(recheck ? '' : task, row.taskId);
    const input = recheck
      ? { ...app, recheck: true, success: job.success, failure: job.failure, waitMs: 8000 }
      : { ...app, task, previous: previousReply(id), ...job, recheck: false, waitMs: timeout };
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
    if (recheck && outcome !== 'DONE' && outcome !== 'BLOCKED') outcome = 'UNKNOWN';
    record(outcome);
    if (outcome === 'DONE' && settings().revisions[id] === revision) {
      writeLocal(directory(), 'agent-' + id + '-target.json', { id, taskId: row.taskId });
    }
    return { taskId: row.taskId, started: true, result: outcome };
  } catch {
    if (started) {
      try {
        record(row.stages.attempt || row.stages.recheck ? 'UNKNOWN' : row.stages.opened ? 'ERROR' : 'APP');
      } catch {
        /* Refuse further input on storage errors. */
      }
    }
    return started ? { taskId: row.taskId, started: true, result: row.result } : changed;
  } finally {
    unlock();
  }
}
