import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { readdir, open, stat, lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { rawSessionId } from './session-utils.js';
import type { SessionInfo } from './protocol.js';

const exec = promisify(execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const openCodeId = /^ses_[a-zA-Z0-9]{1,96}$/;
const terminalTty = /^(?:\/dev\/)?(ttys[0-9]+)$/;
const missing = 'Window unknown';

export function canRevealSession(s?: SessionInfo): boolean {
  return process.platform === 'darwin' && s?.alive === true && s.controlMode === 'observed'
    && ['claude-code', 'codex-cli', 'codex-app', 'antigravity', 'opencode', 'kiro-cli', 'kiro-ide'].includes(s.agentType ?? '');
}

async function run(file: string, args: string[]): Promise<string> {
  const { stdout } = await exec(file, args, { timeout: 2500, maxBuffer: 2 * 1024 * 1024 });
  return stdout.trim();
}

interface Proc { pid: number; parent: number; tty: string; executable: string }

function processes(output: string): Map<number, Proc> {
  const rows = new Map<number, Proc>();
  for (const line of output.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (m) rows.set(+m[1], { pid: +m[1], parent: +m[2], tty: m[3], executable: m[4] });
  }
  return rows;
}

/** Persistent iTerm logins can descend from launchd without a GUI ancestor. */
export function isItermSessionServer(executable: string): boolean {
  const prefix = join(homedir(), 'Library/Application Support/iTerm2/iTermServer-');
  return executable.startsWith(prefix) && /^\d+(?:\.\d+){1,3}$/.test(executable.slice(prefix.length));
}

function enclosingApp(proc: Proc, rows: Map<number, Proc>): string | undefined {
  let at: Proc | undefined = proc;
  let host: string | undefined;
  for (let depth = 0; at && depth < 32; depth++) {
    // A tmux server owns the inner pty. Resolve its attached client even if
    // the CLI binary itself lives inside a desktop application bundle.
    if (at.pid !== proc.pid && basename(at.executable) === 'tmux') return undefined;
    if (isItermSessionServer(at.executable)) return 'iTerm2';
    const app = /(?:^|\/)([^/]+)\.app\/Contents\//.exec(at.executable)?.[1];
    // A standalone CLI may be distributed inside ChatGPT.app or another
    // application bundle. Its terminal launcher is further up the tree.
    if (app) host = app;
    at = rows.get(at.parent);
  }
  return host;
}

// Inspect and read the same inode even if the session writer replaces the path.
async function readSessionRecord(path: string, maxBytes: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > maxBytes) return;
    const bytes = Buffer.alloc(info.size);
    const result = await file.read(bytes, 0, bytes.length, 0);
    if (result.bytesRead !== bytes.length) return;
    return JSON.parse(bytes.toString('utf8'));
  } finally {
    await file.close();
  }
}

async function claudeOwners(id: string, rows: Map<number, Proc>): Promise<number[]> {
  const found = new Set<number>();
  for (const dir of new Set([join(homedir(), '.claude'), process.env.CLAUDE_CONFIG_DIR].filter(Boolean))) {
    const sessions = join(dir!, 'sessions');
    for (const name of await readdir(sessions).catch(() => [] as string[])) {
      if (!/^\d+\.json$/.test(name)) continue;
      const pid = Number.parseInt(name);
      const proc = rows.get(pid);
      if (!proc || !/claude|(?:^|\/)node$/i.test(proc.executable)) continue;
      try {
        const path = join(sessions, name);
        const data = await readSessionRecord(path, 64 * 1024);
        if (data?.pid === pid && data.sessionId === id && !data.parkedJobId) found.add(pid);
      } catch { /* Session ended during lookup. */ }
    }
  }
  return [...found];
}

// Claude Desktop keeps its local_ conversation ID separate from the CLI UUID
// in hooks. Only Desktop's own explicit mapping is suitable for /continue.
export async function claudeDesktopSession(id: string): Promise<string | undefined> {
  const root = join(homedir(), 'Library/Application Support/Claude/claude-code-sessions');
  const dirs = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isDirectory() && uuid.test(e.name)).map(e => join(dir, e.name));
  const matches = new Set<string>();
  for (const account of await dirs(root)) {
    for (const profile of await dirs(account)) {
      const files = await readdir(profile, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile() || !/^local_[a-zA-Z0-9-]{1,64}\.json$/.test(file.name)) continue;
        const path = join(profile, file.name);
        try {
          const record = await readSessionRecord(path, 256 * 1024);
          if (record && !record.isArchived && record.cliSessionId === id && file.name === record.sessionId + '.json') {
            matches.add(record.sessionId);
          }
        } catch { /* A session can disappear during the scan. */ }
      }
    }
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

// A 2.x server PID can own many chats. Query the terminal plugin's live
// router on demand. No prompt contents, terminal input, or cached tab titles.
async function openCodeTerminalOwners(id: string, rows: Map<number, Proc>): Promise<number[]> {
  const directory = join(tmpdir(), 'ad-oc-' + process.getuid?.());
  const st = await lstat(directory).catch(() => undefined);
  if (!st?.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077)) return [];
  const candidates = [...rows.values()].filter(p => terminalTty.test(p.tty)
    && basename(p.executable).toLowerCase() === 'opencode');
  const matches = await Promise.all(candidates.map(async proc => {
    const socketPath = join(directory, proc.pid + '.sock');
    if (!(await lstat(socketPath).catch(() => undefined))?.isSocket()) return false;
    return new Promise<boolean>(resolve => {
      const socket = createConnection(socketPath);
      let response = '';
      const done = (match: boolean) => { clearTimeout(timer); socket.destroy(); resolve(match); };
      const timer = setTimeout(() => done(false), 600);
      socket.setEncoding('utf8');
      socket.on('data', chunk => { response += chunk; if (response.length > 100) done(false); });
      socket.on('error', () => done(false));
      socket.on('end', () => done(response === id));
      socket.on('close', () => done(false));
    });
  }));
  return candidates.filter((_, i) => matches[i]).map(proc => proc.pid);
}

export function rolloutOwners(output: string, id: string): number[] {
  const owners = new Set<number>();
  let pid = 0;
  for (const line of output.split('\n')) {
    if (/^p\d+$/.test(line)) pid = Number(line.slice(1));
    if (pid && line.startsWith('n/') && basename(line).startsWith('rollout-')
      && line.endsWith('-' + id + '.jsonl')) owners.add(pid);
  }
  return [...owners];
}

// Match the device of the actual interactive process, never the title of a tab.
async function revealTab(host: string | undefined, tty: string): Promise<string> {
  const device = terminalTty.exec(tty)?.[1];
  if (!device) return missing;
  const scripts: Record<string, string> = {
    iTerm2: `tell application id "com.googlecode.iterm2"
      repeat with w in windows
        repeat with t in tabs of w
          repeat with s in sessions of t
            if tty of s is "/dev/${device}" then
              select s
              select t
              select w
              activate
              return "Tab selected"
            end if
          end repeat
        end repeat
      end repeat
    end tell`,
    Terminal: `tell application id "com.apple.Terminal"
      repeat with w in windows
        repeat with t in tabs of w
          if tty of t is "/dev/${device}" then
            set selected of t to true
            set index of w to 1
            activate
            return "Tab selected"
          end if
        end repeat
      end repeat
    end tell`,
  };
  const script = scripts[host === 'iTerm' ? 'iTerm2' : host ?? ''];
  if (!script) return 'Host unsupported';
  return await run('/usr/bin/osascript', ['-e', script]) || missing;
}

async function revealTerminal(proc: Proc, rows: Map<number, Proc>, current: () => boolean): Promise<string> {
  const host = enclosingApp(proc, rows);
  if (host) return revealTab(host, proc.tty);
  const device = terminalTty.exec(proc.tty)?.[1];
  if (!device) return missing;
  // tmux detaches from its terminal parent. Resolve the outer client only
  // when exactly one display is attached to the pane's session.
  const tmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'];
  const binary = (await Promise.all(tmux.map(async p => await stat(p).catch(() => null) ? p : null))).find(Boolean);
  if (!binary) return missing;
  const panes = await run(binary, ['list-panes', '-a', '-F', '#{pane_tty} #{session_id} #{window_id} #{pane_id}']);
  const matches = panes.split('\n').map(s => s.split(' ')).filter(p => p[0] === '/dev/' + device);
  if (matches.length !== 1) return missing;
  const [, session, win, pane] = matches[0];
  const clients = await run(binary, ['list-clients', '-F', '#{session_id} #{client_pid} #{client_tty}']);
  const visible = clients.split('\n').map(s => s.split(' ')).filter(c => c[0] === session);
  if (visible.length !== 1) return missing;
  const [, clientPid, clientTty] = visible[0];
  const client = rows.get(Number(clientPid));
  if (!client) return missing;
  if (!current()) return missing;
  const result = await revealTab(enclosingApp(client, rows), clientTty);
  if (!current() || result !== 'Tab selected') return result;
  await run(binary, ['select-window', '-t', session + ':' + win]);
  await run(binary, ['select-pane', '-t', pane]);
  return result;
}

/** Resolve on the physical key press, on the plugin host. Only the selected
 * session identity is accepted. No text, keys, or commands go to the agent. */
export async function revealSession(session: SessionInfo, current: () => boolean = () => true): Promise<string> {
  if (!current() || !canRevealSession(session)) return missing;
  const id = rawSessionId(session.id);
  try {
    if (session.agentType === 'codex-app' && uuid.test(id)) {
      await run('/usr/bin/open', ['-b', 'com.openai.codex', 'codex://threads/' + id]);
      return 'Link requested';
    }
    const rows = processes(await run('/bin/ps', ['-ax', '-o', 'pid=,ppid=,tty=,comm=']));
    let owners: number[] = [];
    if (session.agentType === 'claude-code' && uuid.test(id)) {
      owners = await claudeOwners(id, rows);
      if (!owners.length || (owners.length === 1 && !terminalTty.test(rows.get(owners[0])?.tty ?? ''))) {
        const desktop = await claudeDesktopSession(id);
        if (current() && desktop) {
          await run('/usr/bin/open', ['-b', 'com.anthropic.claudefordesktop', 'claude://code/continue?session=' + desktop]);
          return 'Chat requested';
        }
      }
    } else if (session.agentType === 'codex-cli' && uuid.test(id)) {
      const files = await run('/usr/sbin/lsof', ['-nP', '-c', 'codex', '-Fpn']);
      owners = rolloutOwners(files, id).filter(pid => terminalTty.test(rows.get(pid)?.tty ?? ''));
    } else if (session.agentType === 'antigravity' && uuid.test(id)) {
      const lock = join(homedir(), '.gemini', 'antigravity-cli', 'presence', id + '.lock');
      const holders = await run('/usr/sbin/lsof', ['-nP', '-t', lock]).catch(() => '');
      owners = holders.split('\n').map(Number).filter(pid => basename(rows.get(pid)?.executable ?? '') === 'agy');
      if (!owners.length && current()) {
        // A transcript may outlive the CLI. Only an independently recorded
        // desktop conversation can justify bringing the desktop app forward.
        const desktop = join(homedir(), '.gemini/antigravity/brain', id, '.system_generated/logs/transcript.jsonl');
        if ((await stat(desktop).catch(() => undefined))?.isFile() && current()
          && [...rows.values()].some(p => p.executable.endsWith('/Antigravity.app/Contents/MacOS/Antigravity'))) {
          await run('/usr/bin/open', ['-b', 'com.google.antigravity']);
          return 'App only';
        }
      }
    } else if (session.agentType === 'opencode' || session.agentType?.startsWith('kiro-')) {
      const proc = rows.get(session.pid ?? Number(id));
      const binary = basename(proc?.executable ?? '').toLowerCase();
      if (proc && (session.agentType === 'opencode' ? binary === 'opencode' : /^kiro(?:-cli)?$/.test(binary))
        && terminalTty.test(proc.tty) && String(proc.pid) === id) owners = [proc.pid];
      else if (current() && session.agentType === 'opencode' && openCodeId.test(id)) {
        owners = await openCodeTerminalOwners(id, rows);
        if (!owners.length && current()) {
          await run('/usr/bin/open', ['-b', 'ai.opencode.desktop', 'opencode://session/' + id]);
          return 'Link requested';
        }
      }
    }
    if (!current() || owners.length !== 1) return missing;
    const proc = rows.get(owners[0]);
    if (!proc) return missing;
    if (terminalTty.test(proc.tty)) return await revealTerminal(proc, rows, current);
    if (session.agentType === 'claude-code' && enclosingApp(proc, rows) === 'Claude') {
      await run('/usr/bin/open', ['-b', 'com.anthropic.claudefordesktop']);
      return 'Claude app only';
    }
    return missing;
  } catch { return 'Focus unavailable'; }
}
