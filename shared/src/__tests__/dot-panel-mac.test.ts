import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { utimesSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseRunRecovery, currentBadge, invokePanel, observePanel, savePanel } from '../dot-panel-mac.js';
import { panelDefaults } from '../dot-panel.js';

// Run through the deck host boundary without posting input to any real app.
const calls = vi.hoisted(() => ({ answers: [] as string[], inputs: [] as string[], scripts: [] as string[], events: [] as string[] }));
vi.mock('node:child_process', () => ({
  execFile: (file: string, args: string[], _options: object, done: (error: null, output: string) => void) => ({
    stderr: { on(_name: string, callback: (data: string) => void) {
      for (const chunk of calls.events.splice(0)) callback(chunk);
    } },
    stdin: { on() {}, end(input: string) {
      calls.scripts.push(file + args.join(' '));
      calls.inputs.push(input);
      done(null, calls.answers.shift() ?? '');
    } },
  }),
}));
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), release: () => '25.0.0' }));

const session = { id: 'session-secret', alive: true, port: 123, projectName: 'Workbench', state: 'idle' };
const config = { ...panelDefaults, mode: 'launcher' as const };
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('AGENTDECK_DATA_DIR', mkdtempSync(join(tmpdir(), 'agentdeck-panel-')));
  calls.inputs.length = calls.answers.length = calls.scripts.length = calls.events.length = 0;
  savePanel(config);
  observePanel('streamdeck', () => {});
});
afterEach(() => {
  vi.clearAllTimers();
  rmSync(process.env.AGENTDECK_DATA_DIR!, {recursive:true,force:true});
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const mac = it.runIf(process.platform === 'darwin');
mac('one tap sends only the saved task via stdin and stores no chat content', async () => {
  const value = savePanel({ ...config, quick: 'task', task: '이번 주 일정 정리' });
  expect(currentBadge(value)).toBe('RUN');
  calls.answers.push('DONE');
  expect(await invokePanel('tap', [session])).toBe(true);
  expect(calls.inputs).toHaveLength(1);
  expect(JSON.parse(calls.inputs[0]).prompt).toContain('이번 주 일정 정리');
  expect(calls.inputs[0]).not.toMatch(/Workbench|session-secret/);
  expect(calls.scripts[0]).not.toMatch(/이번|pbcopy|pbpaste/);
  expect(currentBadge(value)).toBe('DONE');
  expect(currentBadge(value, Date.now() + 2999)).toBe('DONE');
  expect(currentBadge(value, Date.now() + 3000)).toBe('RUN');
  const log = readFileSync(join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-runtime-streamdeck.json'), 'utf8');
  expect(log).not.toMatch(/이번|Workbench|session-secret/);
  expect(JSON.parse(log).taskId).toMatch(/^[a-f0-9]{16}$/);
});

mac('a test tap never leaks the expected answer or accepts a posted key as a completion', async () => {
  const value = savePanel({ ...config, quick: 'test' });
  calls.answers.push('posted');
  expect(await invokePanel('tap')).toBe(false);
  const input = JSON.parse(calls.inputs[0]);
  expect(input.prompt).not.toContain(input.success);
  expect(input.prompt).not.toMatch(/\b111\b/);
  expect(input.success).toMatch(/^DONE [a-f0-9]{16} 111$/);
  expect(currentBadge(value)).toBe('ERROR');
});

mac('the shared lock excludes the other host, and USB and E4 stay launch-only', async () => {
  savePanel({ ...config, quick: 'test', usb: true, shortcut: 'F13' });
  const path = join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel.lock');
  writeFileSync(path, 'other');
  expect(await invokePanel('tap')).toBe(false);
  expect(calls.inputs).toEqual([]);
  expect(readFileSync(path, 'utf8')).toBe('other');
  unlinkSync(path);
  for (const action of ['usb','open'] as const) {
    vi.advanceTimersByTime(3001);
    calls.answers.push('posted');
    expect(await invokePanel(action)).toBe(true);
    expect(JSON.parse(calls.inputs.at(-1)!)).toEqual({ key: 'F13', request: action !== 'usb' });
  }
});

mac('cancelling session sharing sends nothing and approvers see only the bounded snapshot', async () => {
  calls.answers.push('2', '0', '-1');
  expect(await invokePanel('menu', [session])).toBe(true);
  expect(calls.inputs).toHaveLength(3);
  expect(JSON.parse(calls.inputs[2]).prompt).toContain('Project: Workbench');
  expect(calls.inputs.join('')).not.toContain('session-secret');
});

mac('sends the approved session snapshot as a single line compatible with the Dot editor', async () => {
  calls.answers.push('2','0','0','DONE');
  expect(await invokePanel('menu', [session])).toBe(true);
  const task = JSON.parse(calls.inputs[3]).prompt;
  expect(task).toContain('Project: Workbench');
  expect(task).not.toMatch(/[\r\n]|session-secret/);
});

mac('Appshots has a separate choice and carries the original process to the final check', async () => {
  savePanel({ ...config, appshots: true });
  calls.answers.push('{"pid":42,"name":"Example"}', '2', '0', 'posted');
  expect(await invokePanel('menu')).toBe(true);
  expect(JSON.parse(calls.inputs[2]).prompt).toContain('Example');
  expect(JSON.parse(calls.inputs[3])).toEqual({ key: 'F14', pid: 42, request: true });
});

mac('pairs only after confirmed success, rotates the ID and forgets it when disabled', async () => {
  const path = join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-target.json');
  savePanel({ ...config, quick:'test' });
  calls.answers.push('DONE','DONE');
  calls.events.push('shortcut\nconfirming\ncon','firmed\nverified\nwritten\npressed\ncleared\n');
  expect(await invokePanel('tap')).toBe(true);
  const first = JSON.parse(calls.inputs[0]).success;
  expect(JSON.parse(readFileSync(path,'utf8')).id).toBe(first.split(' ')[1]);
  vi.advanceTimersByTime(3001);
  savePanel({ ...config, quick:'task', task:'private test' });
  calls.events.push('recognized\nverified\nwritten\npressed\ncleared\n');
  expect(await invokePanel('tap')).toBe(true);
  const second = JSON.parse(calls.inputs[1]);
  expect(second.previous).toBe(first);
  expect(second.test).toBe(false);
  const record = readFileSync(path,'utf8');
  expect(JSON.parse(record).id).toBe(second.success.split(' ')[1]);
  expect(record).not.toContain('private test');
  savePanel(panelDefaults);
  expect(JSON.parse(readFileSync(path,'utf8'))).toEqual({});
});

mac('keeps only five terminal receipts through reloading the host', async () => {
  const path = join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-history-streamdeck.json');
  savePanel({ ...config, quick:'test' });
  for (let i=0;i<6;i++) {
    calls.answers.push(i === 5 ? 'DONE' : 'PANEL');
    calls.events.push('shortcut\n');
    await invokePanel('tap');
    vi.advanceTimersByTime(3001);
  }
  observePanel('streamdeck', () => {});
  const history = JSON.parse(readFileSync(path,'utf8'));
  expect(history).toHaveLength(5);
  expect(history[4]).toMatchObject({result:'DONE',stages:{shortcut:expect.any(Number)}});
  expect(JSON.stringify(history)).not.toMatch(/Calculate|Request ID|111 /);
});

mac('rechecks an interrupted test on its originating host just once, even after a later focus failure', async () => {
  const path = join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-history-ulanzi.json');
  observePanel('ulanzi', () => {});
  savePanel({ ...config, quick:'test' });
  vi.advanceTimersByTime(1000);
  const at = Date.now();
  const taskId = '0123456789abcdef';
  writeFileSync(path, JSON.stringify([{action:'tap',result:'UNKNOWN',taskId,at,
    stages:{verified:at-500,written:at-300,pressed:at-200,cleared:at-100}}, {action:'tap',result:'FOCUS',at}]));
  calls.answers.push('DONE','DONE');
  calls.events.push('recheck\n');
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[0])).toMatchObject({recheck:true, success:'DONE '+taskId+' 111'});
  expect(JSON.parse(calls.inputs[0])).not.toHaveProperty('prompt');
  expect(JSON.parse(readFileSync(path,'utf8')).at(-1)).toMatchObject({action:'recheck',taskId,result:'DONE'});
  vi.advanceTimersByTime(3001);
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[1]).prompt).toContain('Calculate');
});

mac('never repeats a submitted test just because the editor did not visibly clear', async () => {
  savePanel({ ...config, quick:'test' });
  vi.advanceTimersByTime(1000);
  calls.answers.push('TIMEOUT','UNKNOWN');
  calls.events.push('verified\nwritten\npressed\n');
  expect(await invokePanel('tap')).toBe(false);
  vi.advanceTimersByTime(3001);
  calls.events.push('recheck\n');
  expect(await invokePanel('tap')).toBe(false);
  const recheck = JSON.parse(calls.inputs[1]);
  expect(recheck.recheck).toBe(true);
  expect(recheck.success).toBe(JSON.parse(calls.inputs[0]).success);
  expect(recheck.prompt).toBeUndefined();
});

mac('treats even legacy button attempts as read-only on a later tap', async () => {
  savePanel({ ...config, quick:'test' });
  vi.advanceTimersByTime(1000);
  calls.answers.push('UNKNOWN','DONE');
  calls.events.push('verified\ninline\nwritten\npressed\n');
  expect(await invokePanel('tap')).toBe(false);
  vi.advanceTimersByTime(3001);
  expect(await invokePanel('tap')).toBe(true);
  const second = JSON.parse(calls.inputs[1]);
  expect(second.recheck).toBe(true);
  expect(second.prompt).toBeUndefined();
});

mac('continues the original Ulanzi tap in a fresh, read-only process after clear', async () => {
  observePanel('ulanzi', () => {});
  const value = savePanel({ ...config, quick:'test' });
  calls.events.push('shortcut\nverified\nwritten\nenter\npressed\ncleared\ndotVisible\n');
  calls.answers.push('REFRESH','DONE');
  expect(await invokePanel('tap')).toBe(true);
  const [submit,read] = calls.inputs.map(line => JSON.parse(line));
  expect(calls.inputs).toHaveLength(2);
  expect(read).toEqual({recheck:true,refresh:true,success:submit.success,failure:submit.failure,waitMs:180000});
  expect(currentBadge(value)).toBe('DONE');
  const log = JSON.parse(readFileSync(join(process.env.AGENTDECK_DATA_DIR!,'dot-panel-runtime-ulanzi.json'),'utf8'));
  expect(log).toMatchObject({result:'DONE',action:'tap',taskId:submit.success.split(' ')[1]});
});

mac('never starts recovery without confirmed composer clearance', async () => {
  savePanel({ ...config, quick:'test' });
  calls.events.push('verified\nwritten\nenter\npressed\n');
  calls.answers.push('REFRESH');
  expect(await invokePanel('tap')).toBe(false);
  expect(calls.inputs).toHaveLength(1);
});

mac('only an unsent TEST input failure can carry its ID to a later tap', async () => {
  observePanel('ulanzi', () => {});
  savePanel({ ...config, quick:'test' });
  vi.advanceTimersByTime(1000);
  calls.answers.push('INPUT','DONE','DONE');
  calls.events.push('verified\ninline\ntyping\n');
  expect(await invokePanel('tap')).toBe(false);
  vi.advanceTimersByTime(3001);
  calls.events.push('verified\npartialMatch\ntyping\nwritten\nenter\npressed\ncleared\n');
  expect(await invokePanel('tap')).toBe(true);
  const first=JSON.parse(calls.inputs[0]);
  expect(JSON.parse(calls.inputs[1])).toMatchObject({partial:true,prompt:first.prompt});
  vi.advanceTimersByTime(3001);
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[2]).success).not.toBe(first.success);
});

mac('never resends on a stale tap from the other host just after DONE', async () => {
  const value = savePanel({ ...config,quick:'task',task:'private saved run' });
  calls.answers.push('DONE','posted','DONE');
  expect(await invokePanel('tap')).toBe(true);
  observePanel('ulanzi', () => {});
  vi.advanceTimersByTime(20);
  expect(currentBadge(value)).toBe('DONE');
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[1])).toEqual({key:'cmd-period',request:true});
  expect(calls.scripts[1]).not.toContain('sendTask');
  vi.advanceTimersByTime(3000);
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[2]).prompt).toContain(value.task);
});

mac('never revives an older warning after the latest success expires', () => {
  const value = savePanel({ ...config,quick:'task',task:'saved' });
  const at=Date.now();
  for (const [host,result,t] of [['ulanzi','TIMEOUT',at-2000],['streamdeck','DONE',at]]) {
    writeFileSync(join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-runtime-'+host+'.json'),
      JSON.stringify({taskId:'test',at:t,result}));
  }
  expect(currentBadge(value,at+2999)).toBe('DONE');
  expect(currentBadge(value,at+3000)).toBe('RUN');
});

mac('offers an unsent RUN draft once, only after a full write on the same deck', async () => {
  savePanel({ ...config,quick:'task',task:'안내문' });
  vi.advanceTimersByTime(1000);
  calls.answers.push('FOCUS','DONE','DONE');
  calls.events.push('verified\nwritten\ndiagnostic submit-field\n');
  expect(await invokePanel('tap')).toBe(false);
  const history = join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-history-streamdeck.json');
  expect(JSON.parse(readFileSync(history,'utf8')).at(-1).diagnostic).toBe('submit-field');
  vi.advanceTimersByTime(31000);
  expect(await invokePanel('tap')).toBe(true);
  const first = JSON.parse(calls.inputs[0]);
  expect(JSON.parse(calls.inputs[1])).toMatchObject({resumeSaved:true, prompt:first.prompt, test:false});
  vi.advanceTimersByTime(3001);
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[2]).prompt).not.toBe(first.prompt);
});

mac('never resumes an attempted RUN submission or one from a changed configuration', async () => {
  for (const attempted of [true,false]) {
    savePanel({...config,quick:'task',task:'안내문'});
    vi.advanceTimersByTime(1000);
    calls.answers.push('FOCUS', attempted ? 'BLOCKED' : 'DRAFT');
    calls.events.push('verified\nwritten\n'+(attempted ? 'enter\n' : ''));
    await invokePanel('tap');
    vi.advanceTimersByTime(1000);
    if (!attempted) {
      savePanel({...config,quick:'task',task:'changed'});
      // Fake timers do not advance the filesystem's modification time.
      utimesSync(join(process.env.AGENTDECK_DATA_DIR!,'dot-panel.json'),new Date(),new Date());
    }
    await invokePanel('tap');
    const second = JSON.parse(calls.inputs.at(-1)!);
    const first = JSON.parse(calls.inputs.at(-2)!);
    expect(second.resumeSaved).toBeFalsy();
    if (attempted) {
      expect(second.recheck).toBe(true);
      expect(second.prompt).toBeUndefined();
      expect(second.success).toBe(first.success);
    } else {
      expect(second.success).not.toBe(first.success);
    }
  }
});

mac('never sends a fresh saved task while checking an unresolved Dot request across decks and edits', async () => {
  const value = savePanel({ ...config, quick:'task', task:'private saved run' });
  calls.events.push('verified\nwritten\nenter\npressed\ncleared\n');
  calls.answers.push('TIMEOUT', 'UNKNOWN', 'DONE');
  expect(await invokePanel('tap')).toBe(false);
  expect(currentBadge(value)).toBe('TIMEOUT');
  expect(await invokePanel('check')).toBe(false);
  vi.advanceTimersByTime(31_000);
  const updated = savePanel({ ...config, quick:'test' });
  observePanel('ulanzi', () => {});
  expect(currentBadge(updated)).toBe('UNKNOWN');
  expect(await invokePanel('tap')).toBe(true);
  const [send, first, second] = calls.inputs.map(raw => JSON.parse(raw));
  for (const check of [first, second]) {
    expect(check).toMatchObject({ recheck: true, success: send.success, failure: send.failure });
    expect(check).not.toHaveProperty('prompt');
  }
  expect(readFileSync(join(process.env.AGENTDECK_DATA_DIR!, 'dot-panel-pending.json'), 'utf8')).not.toContain(value.task);
  vi.advanceTimersByTime(3001);
  expect(currentBadge(updated)).toBe('TEST');
});

mac('cancels a TEST press when a different saved task is set before release or before repaint', async () => {
  savePanel({ ...config, quick:'test' });
  let binding = '';
  observePanel('streamdeck', (_value, _badge, current) => { binding = current; });
  expect(binding).toBeTruthy();
  savePanel({ ...config, quick:'task', task:'new' });
  expect(await invokePanel('tap', [], binding)).toBe(false);
  expect(calls.inputs).toEqual([]);
});

mac('requires a separate confirmation to stop checking; dismissal sends nothing', async () => {
  const value = savePanel({ ...config, quick:'task', task:'private saved run' });
  calls.answers.push('UNKNOWN', '-1', '1', 'DONE');
  await invokePanel('tap');
  expect(await invokePanel('dismiss')).toBe(false);
  expect(currentBadge(value)).toBe('UNKNOWN');
  expect(await invokePanel('dismiss')).toBe(true);
  expect(currentBadge(value)).toBe('RUN');
  expect(await invokePanel('check')).toBe(false);
  expect(calls.inputs.filter(line => line.includes('Request ID:'))).toHaveLength(1);
  expect(await invokePanel('tap')).toBe(true);
  expect(JSON.parse(calls.inputs[3]).success).not.toBe(JSON.parse(calls.inputs[0]).success);
});

mac('limits run-only Studio recovery to reading, confirmed dismissal or cancellation', async () => {
  calls.answers.push('0', '1', '-1', '');
  expect(await chooseRunRecovery()).toBe('check');
  expect(await chooseRunRecovery()).toBe('dismiss');
  expect(await chooseRunRecovery()).toBeUndefined();
  expect(await chooseRunRecovery()).toBeUndefined();
  for (const data of calls.inputs) expect(JSON.parse(data).options).toEqual(['Check reply', 'Stop checking…']);
});
