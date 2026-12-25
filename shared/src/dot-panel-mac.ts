import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { join } from 'node:path';
import { dotAccessibility } from './dot-panel-ax.js';
import { panelRequest, panelResults, type PanelBadge, type PanelResult, panelActive, panelDefaults, panelSettings, sessionDraft, type PanelSettings } from './dot-panel.js';
import type { SessionInfo } from './protocol.js';

export const directory = () => process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck');
export const panelSupported = process.platform === 'darwin' && parseInt(release()) >= 25;

export function loadPanel(dir = directory()): PanelSettings {
  try { return panelSettings(JSON.parse(readFileSync(join(dir, 'dot-panel.json'), 'utf8'))); }
  catch { return { ...panelDefaults }; }
}

export function savePanel(input: unknown, dir = directory()) {
  const value = panelSettings(input);
  if (value.mode === 'off' || loadPanel(dir).shortcut !== value.shortcut) {
    writeLocal(dir, 'dot-panel-target.json', {});
  }
  writeLocal(dir, 'dot-panel.json', value);
  return value;
}

export function writeLocal(dir: string, name: string, value: unknown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, name);
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(tmp, file);
}

// Keep the live badge separate from five final receipts. Never record message or clipboard contents.
type Host = 'streamdeck' | 'ulanzi';
let host: Host | undefined;
const actionDeadline = 180_000;
const doneDuration = 3_000;
const runFile = (source: Host) => 'dot-panel-runtime-' + source + '.json';
const milestones = [
  'inputLag', 'inputRepair', 'partialMatch', 'draftMatch', 'recheck', 'detached', 'resumed', 'inline', 'typing', 'enter', 'shortcut', 'confirming',
  'confirmed', 'recognized', 'verified', 'written', 'pressed', 'cleared', 'replyFocused', 'replyMain',
  'replyOriginal', 'dotVisible', 'dotUnverified', 'reopened', 'refresh', 'requestVisible', 'markerMismatch',
] as const;
type Milestone = typeof milestones[number];
type Milestones = Partial<Record<Milestone, number>>;
function isMilestone(line: string): line is Milestone { return milestones.some(name => name === line); }
function record(result: string, action?: string, taskId?: string, diagnostic?: string, stages?: Milestones) {
  if (!host) return;
  try {
    const row = { pid: process.pid, at: Date.now(), result, action, taskId, diagnostic, stages };
    writeLocal(directory(), runFile(host), row);
    if (taskId && panelResults.some(value => value === result)) {
      const name = 'dot-panel-history-' + host + '.json';
      let recent: unknown[] = [];
      try {
        const prior = JSON.parse(readFileSync(join(directory(), name), 'utf8'));
        if (Array.isArray(prior)) recent = prior.slice(-4);
      } catch { /* First receipt. */ }
      writeLocal(directory(), name, [...recent, row]);
    }
  } catch { /* A diagnostic write must not prevent input. */ }
}

export function currentBadge(config: PanelSettings, now = Date.now()): PanelBadge {
  const idle = config.quick === 'task' ? 'RUN' : config.quick === 'test' ? 'TEST' : 'OPEN';
  if (!panelActive(config.mode)) return 'OPEN';
  let last = 0;
  let badge: PanelBadge = idle;
  for (const source of ['streamdeck','ulanzi'] as const) {
    try {
      const row = JSON.parse(readFileSync(join(directory(), runFile(source)), 'utf8'));
      const age = now - row.at;
      if (!Number.isSafeInteger(row.at) || row.at <= last || age < 0 || row.result === 'loaded') continue;
      // Even an expired result supersedes older warnings on the other deck.
      last = row.at;
      badge = idle;
      if (!row.taskId) continue;
      if (row.result === 'OPENING' || row.result === 'WAIT') {
        if (age <= actionDeadline + 20_000) badge = row.result;
      } else if (panelResults.includes(row.result) && age < (row.result === 'DONE' ? doneDuration : 30_000)) {
        badge = row.result;
      }
    } catch { /* No action from this host. */ }
  }
  return badge;
}

export function observePanel(source: Host, onChange: (value: PanelSettings, badge: PanelBadge) => void) {
  if (!panelSupported) return;
  host = source;
  let last = '';
  const update = () => {
    const value = loadPanel();
    const badge = currentBadge(value);
    const key = JSON.stringify([value, badge]);
    if (last !== key) {
      last = key;
      onChange(value, badge);
    }
  };
  record('loaded');
  update();
  setInterval(update, 750).unref();
}

// All user data travels on stdin. Never interpolate session names or settings into code.
export function run(file: string, args: string[], input: string, timeout = 5000, progress?: (line: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, maxBuffer: 16384 }, (err, out) => {
      if (err) reject(new Error('Mac action failed or timed out'));
      else resolve(out.trim());
    });
    let pending = '';
    if (progress) child.stderr?.on('data', data => {
      const lines = (pending + String(data)).split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) progress(line);
    });
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

export const prefix = `
ObjC.import('AppKit')
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))
const app = Application.currentApplication()
app.includeStandardAdditions = true
`;
function jxa(script: string, data: unknown, timeout = 5000) {
  return run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', prefix + script], JSON.stringify(data), timeout);
}

const keyboard = `
ObjC.import('CoreGraphics')
ObjC.bindFunction('CGPreflightPostEventAccess', ['bool', []])
function postPermission() {
  if (!$.CGPreflightPostEventAccess() && input.request) {
    ObjC.bindFunction('CGRequestPostEventAccess', ['bool', []])
    $.CGRequestPostEventAccess()
  }
  return $.CGPreflightPostEventAccess()
}
function post(expectedPid) {
  if (!postPermission()) return 'Allow Accessibility for the calling app in System Settings.'
  if (!Number($.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.openai.codex').count))
    return 'Start ChatGPT and enable Show in menu bar for your primary dot.'
  if (input.check) return 'ready'
  if (input.pid && $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== input.pid)
    return 'Frontmost app changed. Appshot cancelled.'
  const code = input.key === 'F13' ? 105 : input.key === 'F14' ? 107 : 47
  const events = [true, false].map(down => $.CGEventCreateKeyboardEvent(null, code, down))
  for (const event of events) $.CGEventSetFlags(event, code === 47 ? 1048576 : 0)
  if (expectedPid && $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== expectedPid) return 'focus changed'
  for (const event of events) $.CGEventPost(0, event)
  return 'posted'
}`;

export async function panelCheck() {
  if (!panelSupported) return 'Requires macOS 26 or newer';
  return jxa(keyboard + '\npost()', { check: true });
}

async function choose(prompt: string, options: string[]) {
  const result = await jxa(`
    const answer = app.chooseFromList(input.options, { withPrompt: input.prompt, withTitle: 'AgentDeck' })
    answer ? input.options.indexOf(answer[0]) : -1`, { prompt, options }, 90000);
  return result === '' ? -1 : Number(result);
}

type Choice = { key: 'F14' | PanelSettings['shortcut']; pid?: number } | { task: string | undefined };
async function menu(config: PanelSettings, sessions: readonly SessionInfo[]): Promise<Choice | undefined> {
  const drafts = sessions.filter(s => s.alive).map(sessionDraft);
  const window = config.appshots ? JSON.parse(await jxa(`
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication
    JSON.stringify({ pid: front.processIdentifier, name: ObjC.unwrap(front.localizedName) })`, {})) : null;
  const actions = ['Open primary dot', 'Run calculation test'];
  if (config.task) actions.push('Run saved task');
  if (drafts.length) actions.push('Ask about a session');
  if (window) actions.push('Share front window via Appshots');
  const action = actions[await choose('Choose an action. Run sends directly to your primary dot.', actions)];
  if (!action) return;
  if (action === actions[0]) return { key: config.shortcut };
  if (action === 'Run calculation test') return { task: undefined };
  if (action === 'Run saved task') return { task: config.task };
  if (action === 'Share front window via Appshots') {
    if (await choose('Check the front window in ' + window.name + ' and your ChatGPT Appshots destination. This may share sensitive content.', ['Send F14']) !== 0) return;
    return { key: 'F14', pid: window.pid };
  }
  const task = drafts[await choose('Choose a session', drafts.map((d, i) => (i + 1) + '. ' + d.split('\n').slice(1).join(' · ')))];
  if (task && await choose(task, ['Send to my primary dot']) === 0) return { task: task.replaceAll('\n', ' · ') };
}

// Both hosts share the same composer. A second press must never toggle it
// closed or send a duplicate while the other deck is waiting.
export function acquire(id: string): (() => void) | undefined {
  const path = join(directory(), 'dot-panel.lock');
  const take = () => writeFileSync(path, id, { flag: 'wx', mode: 0o600 });
  try { take(); }
  catch {
    try {
      if (Date.now() - statSync(path).mtimeMs <= actionDeadline + 60_000) return;
      unlinkSync(path);
      take();
    } catch { return; }
  }
  return () => {
    try { if (readFileSync(path, 'utf8') === id) unlinkSync(path); } catch { /* Already expired. */ }
  };
}

// Persist only the nonce of the last successful reply in a confirmed chat.
// Never use a generic composer as evidence for sending a saved task.
function lastTarget(key: PanelSettings['shortcut']) {
  try {
    const row = JSON.parse(readFileSync(join(directory(), 'dot-panel-target.json'), 'utf8'));
    if (row.key === key && typeof row.id === 'string' && /^[0-9a-f]{16}$/.test(row.id) && typeof row.test === 'boolean')
      return panelRequest(row.test ? undefined : 'task', row.id).success;
  } catch { /* No confirmed reply yet. */ }
  return undefined;
}

// A saved task can only resume on another explicit tap with its entire
// unsent draft intact. Only a calculation test may complete a partial prefix.
function interruptedTap(config: PanelSettings) {
  if (!host || !config.quick) return;
  const saved = config.quick === 'task';
  try {
    const dir = directory();
    const rows = JSON.parse(readFileSync(join(dir, 'dot-panel-history-' + host + '.json'), 'utf8'));
    // A later focus failure did not submit anything and cannot supersede a reply.
    if (!Array.isArray(rows)) return;
    const last = saved ? rows.at(-1) : rows.slice().reverse().find(row => row?.action === 'recheck' || row?.action === 'resume' || row?.result === 'INPUT' || row?.stages?.pressed);
    if (!last || last.action !== 'tap' || typeof last.taskId !== 'string' || !/^[a-f0-9]{16}$/.test(last.taskId)) return;
    const s = last.stages;
    const draft = saved && last.result === 'FOCUS' && !!s?.written && !s.enter && !s.pressed && !s.cleared;
    if (saved && !draft) return;
    const partial = last.result === 'INPUT' && !!s?.inline && !s.written && !s.enter && !s.pressed && !s.cleared;
    if (!draft && !partial && !['UNKNOWN','TIMEOUT'].includes(last.result)) return;
    const times = draft ? [s.verified, s.written, last.at] : partial ? [s.verified, s.inline, s.typing, last.at] : [s?.verified, s?.written, s?.pressed, last.at];
    if (times.some((t,i) => !Number.isSafeInteger(t) || (i && t < times[i-1]))) return;
    const age = Date.now() - last.at;
    if (age < 0 || age > 60 * 60_000 || statSync(join(dir, 'dot-panel.json')).mtimeMs > times[0]) return;
    // Once a submission has been attempted, only look for its reply.
    return { id: last.taskId as string, partial, draft };
  } catch { return; }
}

async function delegate(action: string, config: PanelSettings, task?: string) {
  const interrupted = action === 'tap' ? interruptedTap(config) : undefined;
  const id = interrupted?.id ?? randomUUID().replaceAll('-', '').slice(0, 16);
  const recheck = interrupted && !interrupted.partial && !interrupted.draft;
  if (interrupted) action = recheck ? 'recheck' : 'resume';
  record(recheck ? 'WAIT' : 'OPENING', action, id);
  let result: PanelResult = 'ERROR';
  let diagnostic: string | undefined;
  const stages: Milestones = {};
  try {
    const job = panelRequest(task, id);
    const input = recheck
      ? { key: config.shortcut, request: true, recheck: true, success: job.success, failure: job.failure, waitMs: 15_000 }
      : { key: config.shortcut, request: true, ...job, allowRefresh: true, waitMs: actionDeadline,
          test: task === undefined, partial: interrupted?.partial, resumeSaved: interrupted?.draft, previous: lastTarget(config.shortcut) };
    const execute = (data: object, timeout: number) => run('/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', prefix + keyboard + '\n' + dotAccessibility], JSON.stringify(data), timeout, line => {
        if (isMilestone(line)) {
          stages[line] = Date.now();
          record(recheck || stages.pressed ? 'WAIT' : 'OPENING', action, id, diagnostic, stages);
        }
        if (/^diagnostic (input-(access|focus|changed|timeout)|draft-(absent|type|hint|text)|submit-(front|window|field|value|selection|editor)|line-\d+)$/.test(line)) {
          diagnostic = line.slice(11);
        }
      });
    let reply = await execute(input, recheck ? 25_000 : actionDeadline + 50_000);
    if (reply === 'REFRESH' && !recheck && stages.pressed && stages.cleared) {
      const waitMs = Math.min(actionDeadline, actionDeadline - (Date.now() - stages.pressed));
      reply = waitMs <= 0 ? 'TIMEOUT' : await execute({
        recheck: true, refresh: true, success: job.success, failure: job.failure, waitMs,
      }, waitMs + 5000);
    }
    result = panelResults.find(value => value === reply) ?? 'ERROR';
    if (result === 'DONE' && (stages.confirmed || stages.recognized) &&
        JSON.stringify(loadPanel()) === JSON.stringify(config)) {
      try { writeLocal(directory(), 'dot-panel-target.json', { key: config.shortcut, id, test: task === undefined }); }
      catch { /* Keep the completion, require a new confirmation next time. */ }
    }
  } finally {
    record(result, action, id, diagnostic, stages);
  }
  return result === 'DONE';
}

let busy = false;
export async function invokePanel(action: 'open' | 'tap' | 'menu' | 'usb', sessions: readonly SessionInfo[] = []) {
  if (!panelSupported || busy) return false;
  const config = loadPanel();
  if (!panelActive(config.mode) || (action === 'usb' && !config.usb)) return false;
  let release: (() => void) | undefined;
  busy = true;
  try {
    const choice = action === 'menu' ? await menu(config, sessions) : undefined;
    if (action === 'menu' && !choice) return true;
    release = acquire(randomUUID());
    if (!release || JSON.stringify(loadPanel()) !== JSON.stringify(config)) return false;
    // The other host can finish between two display updates. Check again
    // under the shared lock before allowing a tap to submit anything.
    if (action === 'tap' && currentBadge(config) === 'DONE') action = 'open';
    const input = choice ?? (action === 'tap' && config.quick ? { task: config.task } : { key: config.shortcut });
    if ('task' in input) return await delegate(action, config, input.task);
    const result = await jxa(keyboard + '\npost()', { ...input, request: action !== 'usb' });
    record(result === 'posted' ? 'posted' : 'unavailable', action);
    if (result === 'posted') return true;
    if (action !== 'usb') await jxa('app.displayAlert("AgentDeck", {message: input})', result, 30000);
    return false;
  } catch {
    return false;
  } finally {
    release?.();
    busy = false;
  }
}
