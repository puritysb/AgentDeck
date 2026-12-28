import { expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { runInNewContext } from 'node:vm';
import { openTaskChannel, copilotConfig, copilotUpdate, nativeFrame, nativeInput, tabUpdate } from '../external-task-transport.js';
import { installTaskHost, installCopilotHook, taskHookConfig } from '../external-tasks-cli.js';

function pendingChannel() {
  return Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN, send: vi.fn(), terminate: vi.fn(),
  }) as unknown as WebSocket;
}

it('keeps a delayed local ownership check private and retries before the first report only', async () => {
  vi.useFakeTimers();
  try {
    const first = pendingChannel(), second = pendingChannel();
    const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const channel = openTaskChannel(create);
    first.emit('open');
    first.emit('message', Buffer.from('{"type":"connection","status":"disconnected"}'));
    await vi.advanceTimersByTimeAsync(4250);
    first.emit('close', 4001);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.send).not.toHaveBeenCalled();
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledTimes(2);
    second.emit('message', Buffer.from('{"type":"connection","status":"connected"}'));
    expect(await channel).toBe(second);
    second.emit('close', 4001);
    await vi.advanceTimersByTimeAsync(16000);
    expect(create).toHaveBeenCalledTimes(2);
    expect(second.terminate).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('can retry a temporary local admission failure but never a connected tab', async () => {
  const first = pendingChannel(), second = pendingChannel();
  const create = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const channel = openTaskChannel(create, 'tab');
  first.emit('close', 1013);
  await Promise.resolve();
  expect(first.send).not.toHaveBeenCalled();
  expect(first.terminate).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledTimes(2);
  second.emit('message', Buffer.from('{"type":"connection","status":"connected"}'));
  expect(await channel).toBe(second);
  second.emit('close', 1013);
  await Promise.resolve();
  expect(create).toHaveBeenCalledTimes(2);
});

it('stops on a prompt refusal and bounds a silent local endpoint', async () => {
  vi.useFakeTimers();
  try {
    const socket = pendingChannel();
    const create = vi.fn(() => socket);
    const channel = openTaskChannel(create);
    socket.emit('close', 4001);
    await expect(channel).rejects.toThrow('unavailable');
    expect(create).toHaveBeenCalledOnce();
    const silent = vi.fn(pendingChannel);
    const refused = expect(openTaskChannel(silent)).rejects.toThrow('unavailable');
    await vi.advanceTimersByTimeAsync(12000);
    await refused;
    expect(silent).toHaveBeenCalledTimes(2);
    for (const call of silent.mock.results) expect(call.value.send).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('accepts Copilot CLI v1 event shapes without echoing prompt, session, cwd or transcriptPath', () => {
  const input = { timestamp:1800000000001,sessionId:'private-session',cwd:'private-dir',
    prompt:'private-prompt',transcriptPath:'private-transcript',stopReason:'end_turn',reason:'complete' };
  const events = Object.keys(taskHookConfig(process.execPath).hooks);
  const frames = events.map(e => copilotUpdate(e,{...input,notification_type:'permission_prompt'})!);
  expect(frames.map(f => f.state)).toEqual(['working','input_requested','ended','complete']);
  expect(new Set(frames.map(f => f.id)).size).toBe(1);
  expect(JSON.stringify(frames)).not.toMatch(/private|prompt|transcript|cwd|sessionId/);
  expect(copilotUpdate('sessionEnd',{...input,reason:'error'})?.state).toBe('failed');
  for (const reason of ['abort','user_exit'])
    expect(copilotUpdate('sessionEnd',{...input,reason})?.state).toBe('closed');
  expect(copilotUpdate('agentStop',{...input,stopReason:'other'})).toBeUndefined();
  expect(copilotUpdate('userPromptSubmitted',{...input,timestamp:'today'})).toBeUndefined();
  expect(copilotUpdate('userPromptSubmitted',{...input,sessionId:''})).toBeUndefined();
  expect(copilotUpdate('preToolUse',input)).toBeUndefined();
});

it('only presents explicit Copilot input requests and never reads notification text as a decision', () => {
  const input = { timestamp: 1800000000001, sessionId: 'private-session', title: 'private', message: 'private' };
  const hook = taskHookConfig(process.execPath).hooks.notification[0];
  expect(hook.matcher).toBe('permission_prompt|elicitation_dialog');
  for (const kind of ['permission_prompt', 'elicitation_dialog']) {
    const row = copilotUpdate('notification', { ...input, notification_type: kind });
    expect(row?.state).toBe('input_requested');
    expect(JSON.stringify(row)).not.toMatch(/private|message|title|decision/);
  }
  for (const kind of ['agent_completed', 'agent_idle', 'shell_completed', '', 'unknown']) {
    expect(copilotUpdate('notification',{ ...input, notification_type: kind })).toBeUndefined();
  }
});

const frame = {id:'abcdef0123456789',revision:1,state:'working',provider:'gemini'};
async function read(chunks: Buffer[]) {
  const frames = [];
  for await (const task of nativeInput(Readable.from(chunks))) frames.push(tabUpdate(task));
  return frames;
}
it('bounds native input, handles split/coalesced frames and rejects hook impersonation', async () => {
  const buffer = nativeFrame({...frame,url:'sensitive',title:'private'});
  const out = await read([buffer.subarray(0,2),buffer.subarray(2,7),Buffer.concat([buffer.subarray(7),buffer])]);
  expect(out).toHaveLength(2);
  expect(out[0]).toEqual({...frame,type:'external_task_update',version:1});
  for (const bad of [buffer.subarray(0,6), Buffer.from([1,2,0,0]),nativeFrame({...frame,provider:'copilot-cli'})])
    await expect(read([bad])).rejects.toThrow();
});

it('installs user hooks in one dedicated file and safely quotes program paths', () => {
  const dir = mkdtempSync(join(tmpdir(), "deck's test-"));
  try {
    const entry = join(dir, 'task host.mjs');
    writeFileSync(entry, '');
    const file = installCopilotHook(entry, dir);
    const config = JSON.parse(readFileSync(file,'utf8'));
    expect(config).toEqual(taskHookConfig(entry));
    expect(config.hooks.agentStop[0].bash).toContain(process.execPath);
    expect(config.hooks.agentStop[0].bash).toContain("task host.mjs'");
    expect(config.hooks.sessionEnd[0].powershell).toContain("deck''s test-");
    expect(config.hooks.agentStop[0].bash).toContain(' hook copilot agentStop');
    expect(config.hooks.sessionEnd[0].powershell).toMatch(/^& '/);
    expect(() => installCopilotHook(process.execPath, dir)).toThrow();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it.skipIf(process.platform === 'win32').each(['userPromptSubmitted','notification','agentStop','sessionEnd'])(
  'hands off %s stdin without holding the CLI output pipes', async (event) => {
  const dir = mkdtempSync(join(tmpdir(), 'hook-handoff-'));
  try {
    // The mock reporter cannot finish until the calling shell has exited.
    // A foreground launch, inherited output pipe or closed stdin breaks this.
    const input = JSON.stringify({ sessionId:'test-id',timestamp:100,reason:'complete' });
    const ready = join(dir, 'cli-exited');
    const done = join(dir, 'delivered');
    const bash = copilotConfig({ bash: 'report', powershell: 'report' }).hooks[event][0].bash;
    const mock = [
      'report() {',
      '  for i in {1..120}; do test -f cli-exited && break; sleep 0.1; done',
      '  test -f cli-exited && cat > delivered',
      '}',
      bash,
    ].join('\n');
    const result = spawnSync('/bin/bash', ['-c', mock], { cwd:dir, encoding:'utf8', input, timeout: 8000 });
    writeFileSync(ready, '');
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toBe('');
    await vi.waitFor(() => expect(existsSync(done) && readFileSync(done,'utf8')).toBe(input), {timeout: 12000});
  } finally { rmSync(dir,{ recursive:true,force:true }); }
}, 25000);

it('only registers an explicit extension ID and refuses to overwrite user files', () => {
  const dir = mkdtempSync(join(tmpdir(),'agentdeck-browser-'));
  const id = 'a'.repeat(32);
  try {
    expect(() => installTaskHost('../../unsafe',process.execPath,dir)).toThrow();
    const {manifest,host} = installTaskHost(id,process.execPath,dir);
    expect(JSON.parse(readFileSync(manifest,'utf8'))).toMatchObject({
      allowed_origins:['chrome-extension://' + id + '/'],path:host,type:'stdio',
    });
    expect(() => installTaskHost(id,process.execPath,dir)).toThrow();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it.skipIf(process.platform === 'win32')('does not leave a launcher behind when the Chrome manifest is a dangling link', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentdeck-browser-link-'));
  const manifest = join(dir, 'dev.agentdeck.task_tabs.json');
  try {
    symlinkSync('missing-owner-config', manifest);
    expect(() => installTaskHost('a'.repeat(32), process.execPath, dir)).toThrow(/host and manifest/);
    expect(readlinkSync(manifest)).toBe('missing-owner-config');
    expect(existsSync(join(dir, 'missing-owner-config'))).toBe(false);
    expect(existsSync(join(dir, 'dev.agentdeck.task_tabs.sh'))).toBe(false);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});


it('recovers only the browser handshake after consecutive slow owner checks, without sending reports twice', async () => {
  vi.useFakeTimers();
  try {
    const sockets = [pendingChannel(),pendingChannel(),pendingChannel()];
    let index = 0;
    const opened = openTaskChannel(() => sockets[index++], 'tab').catch(() => undefined);
    for (const socket of sockets.slice(0,2)) {
      await vi.advanceTimersByTimeAsync(4260);
      socket.emit('close',4001);
      await Promise.resolve();
      expect(socket.send).not.toHaveBeenCalled();
      expect(socket.terminate).toHaveBeenCalledOnce();
    }
    sockets[2].emit('message', Buffer.from('{"type":"connection","status":"connected"}'));
    expect(await opened).toBe(sockets[2]);
    await vi.advanceTimersByTimeAsync(26000);
    expect(index).toBe(3);
    expect(sockets[2].terminate).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('does not retry a prompt refusal or reconnect a linked browser channel', async () => {
  vi.useFakeTimers();
  try {
    const socket = pendingChannel();
    const create = vi.fn(() => socket);
    const opening = openTaskChannel(create, 'tab');
    socket.emit('close',4001);
    await expect(opening).rejects.toThrow('unavailable');
    expect(create).toHaveBeenCalledOnce();
    const createSilent = vi.fn(pendingChannel);
    const closed = expect(openTaskChannel(createSilent,'tab')).rejects.toThrow('unavailable');
    await vi.advanceTimersByTimeAsync(26000);
    await closed;
    expect(createSilent).toHaveBeenCalledTimes(4);
  } finally { vi.useRealTimers(); }
});

const asset = (name:string) => readFileSync(new URL('../../assets/task-tabs/'+name, import.meta.url),'utf8');
function browser(url = 'https://gemini.google.com/app/private', frameId = 0) {
  const channel = () => {
    type Listener = (...args:any[]) => unknown;
    const listeners = new Set<Listener>();
    return {
      addListener: (fn:Listener) => listeners.add(fn),
      removeListener: (fn:Listener) => listeners.delete(fn),
      emit: (...args:any[]) => Array.from(listeners, fn => fn(...args)).find(value => value !== undefined),
    };
  };
  const tab = {id:11,url,windowId:22,incognito:false,active:true};
  const port = { onMessage:channel(), onDisconnect:channel(),postMessage:vi.fn(),disconnect:vi.fn() };
  const doc = 'page-A';
  const onConnect = channel(), pageStopped = channel(), navigation = channel();
  const documentPort = {
    onMessage:channel(),onDisconnect:channel(),disconnect:vi.fn(()=>pageStopped.emit()),
  };
  const readings = vi.fn((message:unknown) => documentPort.onMessage.emit(message));
  let elapsed = 0;
  const chrome = {
    runtime:{id:'extension',connectNative:vi.fn(() => port),onConnect,
      getURL:(name:string) => 'chrome-extension://extension/' + name},
    tabs:{get:async () => tab,sendMessage:vi.fn(),
      connect:vi.fn((id:number, options:{name:string, documentId:string}) => {
        if (id !== tab.id || options.documentId !== doc) throw Error('unknown document');
        queueMicrotask(() => {
          onConnect.emit({
            name:options.name,sender:{id:'extension'},postMessage:readings,onDisconnect:pageStopped,
            disconnect:()=>documentPort.onDisconnect.emit(),
          });
          // Subsequent calls measure transitions after the initial reading.
          readings.mockClear();
        });
        return documentPort;
      }),
      update:vi.fn(async () => tab),onUpdated:channel(),onActivated:channel(),onRemoved:channel(),onReplaced:channel()},
    windows:{onFocusChanged:channel(), update:vi.fn(async () => {}),
      create:vi.fn(async (_args:{url:string}) => ({id:66, tabs:[{id:77}]})),
      getLastFocused:vi.fn(async () => ({id:66, focused:true})),
    },
    action:{onClicked:channel(),setBadgeText:vi.fn(async () => {}),setTitle:vi.fn(async () => {})},
    scripting:{executeScript:vi.fn(async ({func,args}:any) => [{
      frameId, documentId:doc,
      result:func.name === 'writeInTab' && args[2] === null ? 'empty' : await func(...args??[]),
    }])},
  };
  const button = {
    hiddenBy:'', active:true, width:24,
    closest:(selector:string) => button.hiddenBy && selector.includes(button.hiddenBy),
    getBoundingClientRect:() => ({width:button.width, height:24}),
    checkVisibility:({checkOpacity,checkVisibilityCSS}:{checkOpacity:boolean;checkVisibilityCSS:boolean}) =>
      checkOpacity && checkVisibilityCSS && button.active,
  };
  let control = '', indicator = '', kind = 'status', changed = () => {};
  const typing = {
    ...button, childElementCount:0, getAttribute:() => null,
    get firstChild() { return {nodeType:3, nodeValue:indicator}; },
  };
  const disconnect = vi.fn();
  const sandbox = {
    navigation:{
      addEventListener: (_event:string,cb:()=>void) => navigation.addListener(cb),
      removeEventListener: (_event:string,cb:()=>void) => navigation.removeListener(cb),
    },
    chrome,crypto,URL,performance:{now:() => elapsed},location:{href:url},addEventListener:vi.fn(),removeEventListener:vi.fn(),
    document:{ documentElement:{},querySelectorAll:(selectors:string) => {
      if (indicator && kind === 'status' && selectors.includes('[role="status"]')) return [typing];
      return control && selectors.includes(control) ? [button] : [];
    } },
    getComputedStyle:() => ({visibility:'visible'}),clearTimeout,
    setTimeout:(fn:() => void) => { fn(); },
    MutationObserver:class { constructor(cb:() => void){changed=cb;} observe(){} disconnect(){disconnect();} },
  };
  runInNewContext(asset('worker.js'),sandbox);
  function writer(windowId = 66) {
    const url = chrome.windows.create.mock.lastCall![0].url;
    const name = url.split('#')[1]!;
    const editor = {name, sender:{id:'extension',url,frameId:0,tab:{id:77,windowId}},
      onMessage:channel(), onDisconnect:channel(), postMessage:vi.fn()};
    onConnect.emit(editor);
    return editor;
  }
  return { tab,chrome,port,doc,documentPort,readings,button,disconnect,writer,click:() => chrome.action.onClicked.emit(tab),
    navigate(href:string){sandbox.location.href=href;navigation.emit();},
    advance(ms:number){elapsed+=ms;},
    setControl(label:string){control=label;changed();},
    setIndicator(text:string,source='status'){indicator=text;kind=source;changed();},
    latest:() => port.postMessage.mock.lastCall![0],
    focus:(data:any) => port.onMessage.emit({...data,type:'external_task_focus',version:1}),
    ack:(data:any) => port.onMessage.emit({...data,type:'linked'}),
  };
}

it('releases a partially injected observer on a quick second click', async () => {
  const b = browser();
  const first = b.click();
  await b.click();
  await first;
  expect(b.chrome.runtime.connectNative).not.toHaveBeenCalled();
  expect(b.disconnect).toHaveBeenCalledOnce();
});

it('only links a regular Gemini or Duet document by explicit click', async () => {
  const manifest = JSON.parse(asset('manifest.json'));
  expect(manifest.permissions.sort()).toEqual(['activeTab','nativeMessaging','scripting']);
  expect(manifest.host_permissions).toBeUndefined();
  for (const url of ['https://claude.ai/chat/a','https://claude.ai/duet-other','https://gemini.google.com.evil/app',
      'https://gemini.google.com/settings','http://claude.ai/duet','https://claude.ai:8888/duet']) {
    const b = browser(url);
    await b.click();
    expect(b.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(b.chrome.runtime.connectNative).not.toHaveBeenCalled();
  }
  const b = browser('https://claude.ai/duet');
  b.tab.incognito = true;
  await b.click();
  expect(b.chrome.runtime.connectNative).not.toHaveBeenCalled();
  b.tab.incognito = false;
  await b.click();
  expect(b.latest()).toMatchObject({state:'watching',provider:'claude-duet'});
  expect(Object.keys(b.latest()).sort()).toEqual(['canCompose','id','provider','revision','state']);
  expect(b.latest().canCompose).toBe(true);
  await b.click();
  expect(b.port.disconnect).toHaveBeenCalledOnce();
});

it('ignores hidden, zero-size and unavailable copies of a generation control', async () => {
  const b = browser();
  const label = 'Stop generating';
  b.button.active = false;
  b.setControl(label);
  await b.click();
  expect(b.latest().state).toBe('watching');
  b.button.active = true;
  b.button.width = 0;
  b.setControl(label);
  b.button.width = 24;
  for (const attr of [':disabled', '[hidden]', '[inert]', '[aria-disabled="true"]', '[aria-hidden="true"]']) {
    b.button.hiddenBy = attr;
    b.setControl(label);
  }
  expect(b.readings).not.toHaveBeenCalled();
  b.button.hiddenBy = '';
  b.setControl(label);
  expect(b.readings).toHaveBeenCalledTimes(1);
  expect(b.readings).toHaveBeenCalledWith(expect.objectContaining({ running:true }));
});

it('does not treat absence of a generation button, dialog or wrong frame as progress', async () => {
  const b = browser('https://gemini.google.com/u/0/app/123');
  await b.click();
  expect(b.latest().state).toBe('watching');
  b.setControl('Cancel');
  expect(b.readings).not.toHaveBeenCalled();
  b.setControl('응답 생성 중지');
  expect(b.readings).toHaveBeenCalledWith({running:true});
  expect(b.latest().state).toBe('working');
  b.setControl('');
  expect(b.latest().state).toBe('ended');
  const frame = browser(b.tab.url, 2);
  await frame.click();
  expect(frame.chrome.tabs.connect).not.toHaveBeenCalled();
  expect(frame.chrome.runtime.connectNative).not.toHaveBeenCalled();
});

it('shows linked, working and ended badges without a success claim or single-tab code', async () => {
  for (const url of ['https://gemini.google.com/app/2', 'https://claude.ai/duet']) {
    const b = browser(url);
    await b.click();
    const verify = async (text: string, label: string) => {
      await b.ack(b.latest());
      expect(b.chrome.action.setBadgeText).toHaveBeenLastCalledWith({tabId:b.tab.id, text});
      expect(b.chrome.action.setTitle).toHaveBeenLastCalledWith({
        tabId:b.tab.id, title:label+' · Click to unlink from AgentDeck',
      });
    };
    await verify('ON','Tab linked');
    if (url.includes('duet')) b.setIndicator('Claude 입력 중');
    else b.setControl('대답 생성 중지');
    await verify('…','Working');
    if (url.includes('duet')) b.setIndicator('');
    else b.setControl('');
    await verify('END','Turn ended');
  }
});

it('ships the shared dashboard palette with the offline composer', () => {
  const css = asset('compose.css');
  expect(css).toContain("@import './generated/tokens.css'");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  const sheet = asset('generated/tokens.css');
  for (const [, key] of css.matchAll(/var\((--[\w-]+)\)/g)) {
    expect(sheet).toContain(key + ':');
  }
  expect(sheet).not.toMatch(/url\(|@import/i);
  expect(css).toContain('[hidden] { display: none }');
});

it('losing the pinned document revokes return even on same-URL replacement', async () => {
  const b = browser();
  await b.click();
  const first = b.latest();
  await b.ack(first);
  b.documentPort.onDisconnect.emit();
  await b.focus(first);
  b.documentPort.onMessage.emit({running:true});
  expect(b.port.disconnect).toHaveBeenCalledOnce();
  expect(b.chrome.tabs.update).not.toHaveBeenCalled();
  expect(b.port.postMessage).toHaveBeenCalledOnce();
});

it('requires a matching ack, revision, tab and document to return to the tab', async () => {
  const b = browser();
  await b.click();
  const first = b.latest();
  await b.focus(first);
  expect(b.chrome.tabs.update).not.toHaveBeenCalled();
  await b.ack(first);
  await b.focus(first);
  expect(b.chrome.tabs.update).toHaveBeenCalledWith(11,{active:true});
  expect(b.chrome.windows.update).toHaveBeenCalledWith(22,{focused:true});
  b.setControl('Stop generating');
  await b.ack(b.latest());
  await b.focus(first);
  await b.focus({...b.latest(),id:'wrong'});
  b.tab.url = 'https://gemini.google.com/app/another';
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  expect(b.port.disconnect).toHaveBeenCalledOnce();
});

it('checks the original background document without injecting another script', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  await b.focus(b.latest());
  expect(b.chrome.scripting.executeScript).toHaveBeenCalledOnce();
  expect(b.chrome.tabs.connect).toHaveBeenCalledWith(b.tab.id,
    { name:b.latest().id, documentId:b.doc });
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  // A new history entry can exist before Chrome updates the tab URL.
  b.navigate('https://gemini.google.com/app/moved');
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  expect(b.port.disconnect).toHaveBeenCalledOnce();
});

it('allows a busy Chrome process to finish an unchanged selection but respects a different foreground window', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  // Measured independently of the page: tabs.get alone needed 12.2s.
  b.chrome.tabs.get = async () => { b.advance(12_300); return b.tab; };
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  expect(b.chrome.windows.update).toHaveBeenCalledOnce();
  b.chrome.tabs.get = async () => {
    b.chrome.windows.onFocusChanged.emit(89);
    return b.tab;
  };
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  expect(b.chrome.windows.update).toHaveBeenCalledOnce();
});

it('a slow background document cannot take focus minutes after the request', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  b.chrome.tabs.get = async () => {
    b.advance(60_000);
    return b.tab;
  };
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).not.toHaveBeenCalled();
  expect(b.chrome.windows.update).not.toHaveBeenCalled();
  expect(b.port.disconnect).not.toHaveBeenCalled();
});

it('only the latest selection may activate a tab when document replies reorder', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  const get = b.chrome.tabs.get;
  b.chrome.tabs.get = async () => { await hold; return b.tab; };
  const previous = b.focus(b.latest());
  b.chrome.tabs.get = get;
  await b.focus(b.latest());
  finish();
  await previous;
  expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  expect(b.chrome.windows.update).toHaveBeenCalledOnce();
});

it('abandons a delayed switch after the user chooses another tab', async () => {
  const b = browser('https://claude.ai/duet');
  await b.click();
  await b.ack(b.latest());
  let resume!: () => void;
  const delayed = new Promise<void>(resolve => { resume = resolve; });
  b.chrome.tabs.get = async () => { await delayed; return b.tab; };
  const pending = b.focus(b.latest());
  expect(b.chrome.tabs.sendMessage).not.toHaveBeenCalled();
  b.chrome.tabs.onActivated.emit({ tabId: 72, windowId: b.tab.windowId });
  resume();
  await pending;
  expect(b.chrome.tabs.update).not.toHaveBeenCalled();
  expect(b.chrome.windows.update).not.toHaveBeenCalled();
});

it('a Duet selection supersedes a delayed Gemini check in the same worker', async () => {
  const event = () => {
    let handle: (...args:any[]) => unknown = () => {};
    return { addListener(fn:typeof handle){ handle = fn; }, emit:(...args:any[]) => handle(...args) };
  };
  const tabs = [
    { id: 18, windowId: 9, url:'https://gemini.google.com/app/one' },
    { id: 19, windowId: 6, url:'https://claude.ai/duet' },
  ];
  const ports = tabs.map(() => ({
    postMessage:vi.fn(),disconnect:vi.fn(),onDisconnect:event(),onMessage:event(),
  }));
  const tab = (id:number) => tabs.find(x => x.id === id)!;
  let resume!: (matches:boolean) => void;
  const slow = new Promise<boolean>(resolve => { resume = resolve; });
  const chrome = {
    runtime:{ onMessage:event(),connectNative:vi.fn().mockReturnValueOnce(ports[0]).mockReturnValueOnce(ports[1]) },
    action:{ onClicked:event(), setBadgeText:async()=>{}, setTitle:async()=>{} },
    tabs:{
      onUpdated:event(),onActivated:event(),onRemoved:event(),onReplaced:event(),
      get:async (id:number) => { if (id===18) await slow; return tab(id); },
      update:vi.fn(async (id:number)=>tab(id)),
      connect:(id:number, options:{documentId:string}) => {
        expect(options.documentId).toBe('doc-'+id);
        const pin = {onMessage:event(),onDisconnect:event(),disconnect:vi.fn()};
        queueMicrotask(()=>pin.onMessage.emit({running:false}));
        return pin;
      },
    },
    windows:{onFocusChanged:event(),update:vi.fn(async()=>{})},
    scripting:{executeScript:async ({target}:{target:{tabId:number}}) => [
      {frameId:0,documentId:'doc-'+target.tabId, result:{here:tab(target.tabId).url}},
    ]},
  };
  runInNewContext(asset('worker.js'),{chrome,crypto,URL,performance});
  for (const t of tabs) await chrome.action.onClicked.emit(t);
  const select = (i:number) => {
    const report = ports[i].postMessage.mock.lastCall![0];
    ports[i].onMessage.emit({type:'linked',revision:report.revision});
    return ports[i].onMessage.emit({type:'external_task_focus',version:1,id:report.id,revision:report.revision});
  };
  const g = select(0);
  await select(1);
  resume(true);
  await g;
  expect(chrome.tabs.update.mock.calls).toEqual([[19,{active:true}]]);
  expect(chrome.windows.update.mock.calls).toEqual([[6,{focused:true}]]);
  expect(ports.every(p=>p.disconnect.mock.calls.length===0)).toBe(true);
});

it('rejects a frozen tab even if the lifecycle notification has not arrived', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  Object.assign(b.tab, { frozen: true });
  await b.focus({ ...b.latest(), version: 1 });
  expect(b.chrome.tabs.update).not.toHaveBeenCalled();
  expect(b.port.disconnect).toHaveBeenCalledOnce();
  await b.click();
  expect(b.chrome.runtime.connectNative).toHaveBeenCalledOnce();
});

it('disconnects the native port on reload, freeze, tab discard or replacement', async () => {
  for (const op of ['reload','freeze','discard','replace','close']) {
    const b = browser();
    await b.click();
    if (op === 'reload') b.chrome.tabs.onUpdated.emit(11,{status:'loading'});
    if (op === 'freeze') b.chrome.tabs.onUpdated.emit(11,{frozen:true});
    if (op === 'discard') b.chrome.tabs.onUpdated.emit(11,{discarded:true});
    if (op === 'replace') b.chrome.tabs.onReplaced.emit(12,11);
    if (op === 'close') b.chrome.tabs.onRemoved.emit(11);
    expect(b.port.disconnect).toHaveBeenCalledOnce();
  }
});

it('tracks simultaneous Korean Gemini and Claude Duet turns independently, including a background completion', async () => {
  const g = browser('https://gemini.google.com/app');
  const d = browser('https://claude.ai/duet');
  await Promise.all([g.click(), d.click()]);
  const g0 = g.latest(), d0 = d.latest();
  g.setControl('대답 생성 중지');
  d.setIndicator('Claude 입력 중');
  expect(g.readings.mock.lastCall).toEqual([{running:true}]);
  expect(d.readings.mock.lastCall).toEqual([{running:true}]);
  expect(g.latest()).toMatchObject({id:g0.id,provider:'gemini',state:'working'});
  expect(d.latest()).toMatchObject({id:d0.id,provider:'claude-duet',state:'working'});
  g.setControl('');
  expect(g.readings.mock.lastCall).toEqual([{running:false}]);
  expect(g.latest().state).toBe('ended');
  expect(d.latest().state).toBe('working');
  d.setIndicator('');
  expect(d.readings.mock.lastCall).toEqual([{running:false}]);
  expect(d.latest().state).toBe('ended');
  expect(g.latest().id).not.toBe(d.latest().id);
  for (const b of [g,d]) {
    expect(b.port.postMessage.mock.calls.map(row=>row[0].state)).toEqual(['watching','working','ended']);
    for (const [payload] of b.port.postMessage.mock.calls) {
      const canCompose = payload.state !== 'working';
      expect(Object.keys(payload).sort()).toEqual([...(canCompose ? ['canCompose'] : []),'id','provider','revision','state']);
      expect(payload.canCompose).toBe(canCompose ? true : undefined);
    }
    await b.ack(b.latest());
    await b.focus(b.latest());
    expect(b.chrome.tabs.update).toHaveBeenCalledOnce();
  }
});

it('limits typing detection to a Duet status, excluding conversation content, editors and hidden labels', async () => {
  const g = browser('https://gemini.google.com/app');
  const d = browser('https://claude.ai/duet');
  await Promise.all([g.click(),d.click()]);
  g.setIndicator('Claude 입력 중');
  expect(g.readings).not.toHaveBeenCalled();
  d.setIndicator('Claude 입력 중', 'message');
  d.setIndicator('Claude 입력 중입니다');
  d.button.hiddenBy = '[contenteditable]';
  d.setIndicator('Claude 입력 중');
  d.button.hiddenBy = '[aria-hidden="true"]';
  d.setIndicator('Claude 입력 중');
  d.button.hiddenBy = '';
  d.button.active = false;
  d.setIndicator('Claude 입력 중');
  expect(d.readings).not.toHaveBeenCalled();
  d.button.active = true;
  d.setIndicator('Claude is typing');
  expect(d.readings).toHaveBeenCalledTimes(1);
  d.setIndicator('Claude 입력 중');
  expect(d.readings).toHaveBeenCalledTimes(1);
  d.setIndicator('');
  expect(d.readings).toHaveBeenLastCalledWith(expect.objectContaining({running:false}));
});

it('focuses the original Duet tab even when its background event loop is throttled', async () => {
  const b = browser('https://claude.ai/duet');
  await b.click();
  await b.ack(b.latest());
  // Chrome delayed a request to this inactive Duet document by 14 seconds.
  // A live pin held by the browser does not require a new page round trip.
  b.chrome.tabs.sendMessage.mockImplementationOnce(async () => { b.advance(14_000); return true; });
  await b.focus(b.latest());
  expect(b.chrome.tabs.update).toHaveBeenCalledWith(11,{active:true});
  expect(b.chrome.tabs.sendMessage).not.toHaveBeenCalled();
});

it('opens a blank editor only for an accepted idle tab and never copies command text into it', async () => {
  const b = browser();
  await b.click();
  const request = {...b.latest(), intent:'compose', text:'untrusted', model:'private'};
  await b.focus(request);
  expect(b.chrome.windows.create).not.toHaveBeenCalled();
  await b.ack(b.latest());
  await b.focus({...request,intent:'send'});
  expect(b.chrome.windows.create).not.toHaveBeenCalled();
  await b.focus(request);
  expect(b.chrome.windows.create).toHaveBeenCalledOnce();
  const w = b.writer();
  expect(w.postMessage).toHaveBeenCalledWith({status:'ready', provider:'gemini', tag:''});
  expect(JSON.stringify(b.chrome.windows.create.mock.calls)).not.toContain('untrusted');
  expect(b.chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  const probe = b.chrome.scripting.executeScript.mock.lastCall![0];
  expect(probe.args.slice(0,3)).toEqual([b.latest().id,'gemini',null]);
  expect(probe.target).toEqual({tabId:b.tab.id,documentIds:[b.doc]});
  b.setControl('Stop generating');
  expect(w.postMessage).toHaveBeenLastCalledWith({status:'changed'});
  await b.ack(b.latest());
  await b.focus({...b.latest(),intent:'compose'});
  expect(b.chrome.windows.create).toHaveBeenCalledOnce();
});

it('keeps a blocked original draft out of the popup and rejects a late attempt', async () => {
  const b = browser('https://claude.ai/duet');
  await b.click();
  await b.ack(b.latest());
  b.chrome.scripting.executeScript.mockResolvedValueOnce([{frameId:0, documentId:b.doc, result:'draft'}]);
  await b.focus({...b.latest(), intent:'compose'});
  const w = b.writer();
  expect(w.postMessage).toHaveBeenCalledExactlyOnceWith({status:'draft'});
  await w.onMessage.emit({type:'submit', text:'never'});
  expect(b.chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(b.port.postMessage.mock.calls)).not.toContain('never');
});

it('does not launch a pending composer after another tab takes focus', async () => {
  const b = browser();
  await b.click();
  await b.ack(b.latest());
  b.chrome.scripting.executeScript.mockImplementationOnce(async () => {
    b.chrome.tabs.onActivated.emit({tabId:b.tab.id+1,windowId:b.tab.windowId});
    return [{frameId:0,documentId:b.doc,result:'empty'}];
  });
  await b.focus({...b.latest(), intent:'compose'});
  expect(b.chrome.windows.create).not.toHaveBeenCalled();
});

it('never sends if the original tab, conversation, popup, foreground window or current revision changed', async () => {
  for (const reason of ['tab','href','window','popup','revoked','revision','newline','empty','long']) {
    const b = browser('https://claude.ai/duet');
    await b.click();
    await b.ack(b.latest());
    await b.focus({...b.latest(),intent:'compose'});
    const w = b.writer(reason === 'popup' ? 18 : 66);
    if (reason === 'tab') b.tab.active = false;
    if (reason === 'href') b.tab.url += '/elsewhere';
    if (reason === 'window') b.chrome.windows.getLastFocused.mockResolvedValue({id:99,focused:true});
    if (reason === 'revoked') b.documentPort.onDisconnect.emit();
    if (reason === 'revision') b.setIndicator('Claude is typing');
    const text = reason === 'newline' ? 'x\ny' : reason === 'empty' ? ' ' : reason === 'long' ? 'x'.repeat(501) : 'test';
    await w.onMessage.emit({type:'submit',text});
    expect(b.chrome.scripting.executeScript, reason).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(b.port.postMessage.mock.calls), reason).not.toContain(text === ' ' ? '" "' : 'test');
  }
});

it('allows one confirmed message in the original top document and never forwards it to the host', async () => {
  for (const url of ['https://claude.ai/duet','https://gemini.google.com/app/selected']) {
    const b = browser(url);
    await b.click();
    await b.ack(b.latest());
    await b.focus({...b.latest(),intent:'compose'});
    const w = b.writer();
    b.chrome.scripting.executeScript.mockResolvedValue([{frameId:0,documentId:b.doc,result:'attempted'}]);
    const body = {type:'submit',text:'local phrase'};
    await Promise.all([w.onMessage.emit(body),w.onMessage.emit(body)]);
    const sent = b.chrome.scripting.executeScript.mock.lastCall![0];
    expect(sent.target).toEqual({tabId:b.tab.id,documentIds:[b.doc]});
    expect(sent.args.slice(0,3)).toEqual([b.latest().id,b.latest().provider,body.text]);
    expect(b.chrome.scripting.executeScript).toHaveBeenCalledTimes(3);
    expect(w.postMessage).toHaveBeenLastCalledWith({status:'attempted'});
    expect(JSON.stringify(b.port.postMessage.mock.calls)).not.toContain(body.text);
  }
});

// Standalone isolated-world writer with a synthetic editor. Never load a
// service page, a logged-in profile, or an external network in this suite.
function writerPage() {
  const state = {draft:'', ready:true, focused:true, attached:false, secondFile:false, replace:false, occluded:false, buttons:1, fields:1};
  const visible = {isConnected:true, closest:()=>null,checkVisibility:()=>true,
    getBoundingClientRect:()=>({top:100,left:100,bottom:150,right:150,height:50,width:50})};
  const editor = {...visible,tagName:'DIV', querySelector:()=>state.attached, focus:vi.fn(),
    get textContent() {return state.draft;}};
  const send = {...visible, contains:() => !state.occluded, click:vi.fn()};
  const page = {
    agentDeckStop:{id:'ticket',canWrite:()=>state.ready}, innerHeight:600, innerWidth:800,
    setTimeout:(fn:()=>void) => fn(), chrome:{runtime:{},tabs:{onActivated:{addListener:vi.fn()},
      onUpdated:{addListener:vi.fn()},onRemoved:{addListener:vi.fn()},onReplaced:{addListener:vi.fn()}},
      action:{onClicked:{addListener:vi.fn()}},windows:{onFocusChanged:{addListener:vi.fn()}}},
    document:{ visibilityState:'visible',hasFocus:()=>state.focused, activeElement:editor, elementFromPoint:()=>send,
      querySelector:()=>null,
      querySelectorAll:(selector:string) => selector.startsWith('button[aria-label="Send') ? Array(state.buttons).fill(send)
        : selector === 'input[type="file"]' ? [{files:[]}, {files: state.secondFile ? [{}] : []}]
        : selector.includes('contenteditable') ? Array(state.fields).fill(editor) : [],
      execCommand:vi.fn((_cmd:string,_ui:boolean,value:string) => {state.draft = state.replace ? 'changed' : value;return true;}),
    },
  };
  const submit = runInNewContext(asset('worker.js')+'\nwriteInTab;',page);
  return {state,send,editor,write:page.document.execCommand,submit:(id='ticket') => submit(id,'gemini','hello',Date.now()),
    check:() => submit('ticket','gemini',null,Date.now())};
}

it('checks for existing drafts before typing and rechecks all attachment inputs at send', async () => {
  const b = writerPage();
  expect(await b.check()).toBe('empty');
  b.state.draft = '가';
  expect(await b.check()).toBe('draft');
  b.state.draft = '';
  b.state.secondFile = true;
  expect(await b.check()).toBe('draft');
  expect(await b.submit()).toBe('draft');
  expect(b.editor.focus).not.toHaveBeenCalled();
  expect(b.write).not.toHaveBeenCalled();
  expect(b.send.click).not.toHaveBeenCalled();
});

it('respects drafts, attachments, focus, active turns and the pinned document before inserting any text', async () => {
  for (const patch of [{draft:'unsent'}, {draft:' '}, {attached:true}, {focused:false}, {ready:false}, {fields:2}]) {
    const b = writerPage();
    Object.assign(b.state, patch);
    expect(await b.submit()).not.toBe('attempted');
    expect(b.write).not.toHaveBeenCalled();
    expect(b.send.click).not.toHaveBeenCalled();
  }
  const old = writerPage();
  expect(await old.submit('wrong')).toBe('changed');
  expect(old.write).not.toHaveBeenCalled();
});

it('checks exact draft and a single unobscured Send before clicking once', async () => {
  for (const patch of [{replace:true},{buttons:2},{buttons:0},{occluded:true}]) {
    const b = writerPage();
    Object.assign(b.state,patch);
    expect(await b.submit()).toBe('review');
    expect(b.write).toHaveBeenCalledOnce();
    expect(b.send.click).not.toHaveBeenCalled();
  }
  const b = writerPage();
  expect(await b.submit()).toBe('attempted');
  expect(b.send.click).toHaveBeenCalledOnce();
  expect(await b.submit()).toBe('draft');
  expect(b.send.click).toHaveBeenCalledOnce();
});

function popup() {
  type Click = {isTrusted:boolean};
  const controls = new Map<string, {
    value:string;textContent:string;disabled:boolean;hidden:boolean;readOnly:boolean;
    focus:()=>void;addEventListener:(type:string, action:(ev:Click)=>void)=>void;
  }>();
  const actions = new Map<string, (ev:Click)=>void>();
  function control(id:string) {
    if (!controls.has(id)) controls.set(id,{
      value:'',textContent:'',disabled:true,hidden:false,readOnly:false,focus:vi.fn(),
      addEventListener:(type, action) => { actions.set(id+'/'+type,action); },
    });
    return controls.get(id)!;
  }
  let focused = true;
  let reply!: (result:{status:string; provider?: string; tag?: string}) => void;
  const port = {
    postMessage:vi.fn(),onDisconnect:{addListener:vi.fn()},
    onMessage:{addListener:(fn:typeof reply) => { reply=fn; }},
  };
  const win = {addEventListener:vi.fn(),close:vi.fn()};
  runInNewContext(asset('compose.js'),{
    location:{hash:'#once'},chrome:{runtime:{connect:()=>port}},window:win,
    document:{getElementById:control,hasFocus:()=>focused},
  });
  return {
    control, sent:port.postMessage, close:win.close, reply, focus:(ok:boolean) => { focused=ok; },
    type:(text:string) => { control('text').value=text; actions.get('text/input')!({isTrusted:true}); },
    click:(isTrusted=true) => actions.get('send/click')!({isTrusted}),
  };
}

it('the composer requires a trusted click in the active popup for exactly one single-line message', () => {
  const p = popup();
  expect(p.control('send').disabled).toBe(true);
  p.reply({status:'ready',provider:'gemini',tag:''});
  expect(p.control('to').textContent).toBe('Write to Gemini');
  expect(p.control('site').textContent).toBe('gemini.google.com');
  for (const invalid of ['', '  ', 'line\nbreak','a\u2028b','a\u0000b','x'.repeat(501)]) {
    p.type(invalid);
    p.click();
    expect(p.control('send').disabled).toBe(true);
  }
  p.type('확인 메시지');
  p.click(false);
  p.focus(false);
  p.click();
  expect(p.sent).not.toHaveBeenCalled();
  p.focus(true);
  p.click();
  p.click();
  expect(p.sent).toHaveBeenCalledExactlyOnceWith({type:'submit',text:'확인 메시지'});
  expect(p.control('send').disabled).toBe(true);
  p.reply({status:'attempted'});
  expect(p.close).toHaveBeenCalledOnce();
});

it('a pre-existing draft blocks entry and a later conflict leaves a copyable unsent message', () => {
  const blocked = popup();
  blocked.reply({status:'draft'});
  expect(blocked.control('text').hidden).toBe(true);
  expect(blocked.control('send').hidden).toBe(true);
  expect(blocked.control('cancel').textContent).toBe('Close');
  const race = popup();
  race.reply({status:'ready',provider:'claude-duet',tag:'A111'});
  expect(race.control('site').textContent).toBe('claude.ai · A111');
  race.type('new text');
  race.click();
  race.reply({status:'draft'});
  expect(race.control('text')).toMatchObject({disabled:false,readOnly:true,value:'new text'});
  expect(race.control('send').disabled).toBe(true);
  race.click();
  expect(race.sent).toHaveBeenCalledOnce();
  expect(race.close).not.toHaveBeenCalled();
});
