import { describe, expect, it } from 'vitest';
import { DOT_LIMITS, externalWork, readExternalTasks, readOnlyTask, taskFocus, type ExternalTask } from '@agentdeck/shared';
import { prepareForSerial } from '../esp32-serial.js';
import { AssistantRegistry } from '../assistant-registry.js';
import { ExternalTaskRegistry } from '../external-task-registry.js';

const now = 1_800_000_000_000;
const id = '0123456789abcdef';
const event = { type: 'external_task_update', version: 1, id, provider: 'gemini', revision: now, state: 'working' };
const hook = { ...event, provider: 'copilot-cli' };
const row = { id, revision: now, provider: 'gemini', state: 'working', canFocus: true } as const;
const batch = (...items: unknown[]) => ({ version: 1, items });

it('keeps valid receipts when an oversized or corrupt update arrives, then clears on disable', () => {
  const client = {}, registry = new AssistantRegistry();
  const items = [{id:'muse',phase:'ready'}, {id:'pickle',phase:'waiting'}];
  registry.register(client, items);
  for (const bad of [[...items, {id:'gemini'}], [items[0], items[0]], null, {}, [null]]) {
    expect(registry.register(client, bad)).toBe(false);
    expect(registry.snapshot()).toEqual(items);
  }
  expect(registry.register(client, [])).toBe(true);
  expect(registry.snapshot()).toEqual([]);
});

describe('private task protocol', () => {
  it('routes the current revision only to its original owner, even with two Gemini tabs', () => {
    const tasks = new ExternalTaskRegistry(), a = {}, b = {};
    const focus = taskFocus(row)!;
    expect(tasks.update(a, {...event, url:'secret', title:'private', callback:'http:'}, now)).toBe(true);
    expect(tasks.snapshot()).toEqual(batch(row));
    expect(tasks.update(b, {...event, revision:now+1}, now)).toBe(false);
    const second = { ...event, id:'2222222222222222' };
    expect(tasks.update(a, second, now)).toBe(false);
    expect(tasks.update(b, second, now)).toBe(true);
    expect(tasks.snapshot().items).toHaveLength(2);
    expect(tasks.target({...focus, url:'file:'})?.frame).toEqual(focus);
    expect(tasks.target(focus)?.client).toBe(a);
    expect(tasks.target({...focus,id:second.id})?.client).toBe(b);
    expect(tasks.update(a, {...event,state:'ended',revision:now+1}, now)).toBe(true);
    expect(tasks.target(focus)).toBeUndefined();
    expect(tasks.update(a, event, now)).toBe(false);
    tasks.remove(a);
    expect(tasks.target({...focus,revision:now+1})).toBeUndefined();
    expect(tasks.snapshot().items.map(t => t.id)).toEqual([second.id]);
  });

  it('rejects malformed, late, over-capacity and unsupported reports', () => {
    const tasks = new ExternalTaskRegistry();
    for (const bad of [{version:2},{revision:now+5_001},{revision:now-60_001},{revision:1.5},
      {id:'url'}, {state:'needs_attention'}, {state:'unknown'}, {provider:'muse'}, {provider:'toString'}]) {
      expect(tasks.update({}, {...event,...bad}, now)).toBe(false);
    }
    for (let i = 0; i < 8; i++) expect(tasks.update({}, {...event, id:String(i).repeat(16)},now)).toBe(true);
    expect(tasks.update({},hook,now)).toBe(false);
    expect(tasks.snapshot().items).toHaveLength(8);
  });

  it('prioritizes a genuine input notification without creating an approval or a sticky wait', () => {
    const tasks = new ExternalTaskRegistry();
    const input = { ...hook, state: 'input_requested' };
    expect(tasks.update({}, { ...input, provider:'gemini' }, now)).toBe(false);
    expect(tasks.update({}, { ...event, id:'1111111111111111' }, now)).toBe(true);
    expect(tasks.update({}, input, now)).toBe(true);
    const first = tasks.snapshot().items[0];
    expect(first).toMatchObject({ provider:'copilot-cli', state:'input_requested', canFocus:false });
    expect(taskFocus(first)).toBeUndefined();
    expect(tasks.sweep(now + 180_000)).toBe(true);
    expect(tasks.snapshot().items.map(t => t.provider)).toEqual(['gemini']);
  });

  it('retains one-shot hooks without enabling actions, degrades stalled turns and expires receipts', () => {
    const tasks = new ExternalTaskRegistry(), client = {};
    tasks.update(client,{...hook,canFocus:true},now);
    tasks.remove(client);
    expect(tasks.target(taskFocus(row))).toBeUndefined();
    expect(tasks.snapshot().items[0].canFocus).toBe(false);
    expect(tasks.sweep(now + 30*60_000)).toBe(true);
    expect(tasks.snapshot().items[0].state).toBe('unknown');
    expect(tasks.sweep(now + 33*60_000)).toBe(true);
    expect(tasks.snapshot().items).toHaveLength(0);
    tasks.update({},hook,now);
    tasks.update({},{...hook,revision:now+1,state:'closed'},now);
    expect(tasks.update({},hook,now)).toBe(false);
    expect(tasks.snapshot().items).toHaveLength(0);
    tasks.update({},{...hook,state:'ended',revision:now+2},now);
    tasks.update({},{...hook,state:'closed',revision:now+3},now);
    expect(tasks.snapshot().items[0].state).toBe('ended');
    expect(tasks.sweep(now + 180_002)).toBe(true);
    expect(tasks.snapshot().items).toHaveLength(0);
  });

  it('evicts the same receipt for a tied timestamp in either delivery order', () => {
    const ids = Array.from({length: 8}, (_, i) => String(i).repeat(16));
    for (const order of [ids, [...ids].reverse()]) {
      const tasks = new ExternalTaskRegistry();
      for (const key of order) expect(tasks.update({}, {...hook, id:key, state:'ended'}, now)).toBe(true);
      expect(tasks.update({}, {...event, revision:now+1}, now)).toBe(true);
      expect(tasks.snapshot().items.map(t => t.id)).toEqual([id, ...ids.slice(0, 7)]);
    }
  });

  it('keeps the session close time when an older turn receipt is evicted', () => {
    for (const close of ['closed', 'complete']) {
      const tasks = new ExternalTaskRegistry();
      expect(tasks.update({}, { ...hook, state: 'ended', revision: now - 800 }, now)).toBe(true);
      expect(tasks.update({}, { ...hook, state: close, revision: now - 100 }, now)).toBe(true);
      // The eighth new receipt evicts this session's original turn.
      for (let n = 0; n < 8; n++) {
        expect(tasks.update({}, {
          ...hook, id: String(n).repeat(16), state: 'ended', revision: now - 500 + n,
        }, now)).toBe(true);
      }
      const before = tasks.snapshot();
      expect(before.items.some(task => task.id === id)).toBe(false);
      expect(tasks.update({}, { ...hook, revision: now - 300 }, now)).toBe(false);
      expect(tasks.snapshot()).toEqual(before);
      expect(tasks.update({}, hook, now)).toBe(true);
      expect(tasks.snapshot().items[0]).toMatchObject({ id, state: 'working' });
    }
  });

  it('blocks late submissions after the close history fills without blocking an open tab', () => {
    const tasks = new ExternalTaskRegistry(), client = {};
    const key = (n: number) => n.toString(16).padStart(16, '0');
    expect(tasks.update(client, {...event, revision:now-90}, now)).toBe(true);
    for (let n = 0; n < 65; n++) {
      expect(tasks.update({}, {...hook, id:key(n), state:'closed', revision:now-n}, now)).toBe(true);
    }
    expect(tasks.update({}, {...hook, id:key(0), revision:now-1}, now)).toBe(false);
    expect(tasks.update({}, {...hook, id:key(64), revision:now-65}, now)).toBe(false);
    expect(tasks.update(client, {...event, revision:now-80}, now)).toBe(true);
    expect(tasks.update({}, {...hook, id:key(64), revision:now+1}, now)).toBe(true);
    expect(tasks.snapshot().items).toHaveLength(2);
  });

  it('does not resurrect a turn when a detached submission arrives after stop, close or the next turn', () => {
    const tasks = new ExternalTaskRegistry();
    expect(tasks.update({}, { ...hook, state: 'ended', revision: now + 1 }, now + 2)).toBe(true);
    expect(tasks.update({}, hook, now + 2)).toBe(false);
    expect(tasks.update({}, { ...hook, state: 'closed', revision: now + 2 }, now + 3)).toBe(true);
    expect(tasks.update({}, hook, now + 3)).toBe(false);
    expect(tasks.snapshot().items[0].state).toBe('ended');
    expect(tasks.update({}, { ...hook, revision: now + 3 }, now + 4)).toBe(true);
    expect(tasks.update({}, { ...hook, state: 'closed', revision: now + 2 }, now + 4)).toBe(false);
    expect(tasks.snapshot().items[0].state).toBe('working');
  });

  it('settles prompt-mode turns when agentStop is late or lost, without renewing old receipts', () => {
    for (const { order, revision } of [
      { order: [0, 1, 2], revision: now + 1 },
      { order: [0, 2], revision: now + 2 },
      { order: [0, 2, 1], revision: now + 2 },
      { order: [2, 1, 0], revision: now + 2 },
    ]) {
      const tasks = new ExternalTaskRegistry();
      const signals = ['working', 'ended', 'complete'];
      for (const step of order)
        tasks.update({}, { ...hook, state: signals[step], revision: now + step }, now + 3);
      expect(tasks.snapshot().items).toEqual([expect.objectContaining({
        provider: 'copilot-cli', state: 'ended', revision, canFocus: false,
      })]);
      expect(tasks.update({}, { ...hook, revision: now + 2 }, now + 4)).toBe(false);
      expect(tasks.update({}, { ...hook, revision: now + 4 }, now + 4)).toBe(true);
    }
    const tasks = new ExternalTaskRegistry();
    expect(tasks.update({}, { ...hook, state: 'failed' }, now)).toBe(true);
    expect(tasks.update({}, { ...hook, state: 'complete', revision: now + 1 }, now + 1)).toBe(true);
    expect(tasks.snapshot().items[0].state).toBe('failed');
    expect(tasks.update({}, { ...hook, id: '0000000000001234', provider: 'gemini', state: 'complete' }, now)).toBe(false);
  });

  it('projects only fresh, authorized Dot activity and actual legacy receipts alongside tasks', () => {
    const dot = {configured:true,hosting:true,reportedAt:now,expiresAt:now+50,reportState:'working',authorized:true};
    const work = externalWork({ dot, assistants:[{id:'muse',phase:'waiting'}, {id:'pickle',phase:'ready'}],
      externalTasks:{version:1,items:[row]} },now);
    expect(work.map(x => x.source)).toEqual(['tab','report','receipt']);
    expect(work.filter(x=>x.focus)).toHaveLength(1);
    expect(work[2].state).toBe('waiting');
    expect(externalWork({dot},now+50)).toEqual([]);
    expect(externalWork({dot:{...dot,authorized:false}},now)).toEqual([]);
    expect(externalWork({dot:{...dot,hosting:false}},now)).toEqual([]);
    expect(externalWork({dot:{...dot,expiresAt:null}},now)[0]).toMatchObject({revision:now,source:'report'});
    expect(externalWork({dot:{...dot,expiresAt:null}},now+DOT_LIMITS.reportFreshMs)).toEqual([]);
    expect(externalWork({dot:{...dot,reportedAt:now+1}},now)).toEqual([]);
    expect(externalWork({})).toEqual([]);
  });

  it('skips unreadable rows individually but applies the limit before filtering', () => {
    expect(readExternalTasks(batch(null,row,{...row,canFocus:'true'}))).toEqual([row]);
    expect(readExternalTasks(batch(...Array(8).fill(null),row))).toEqual([]);
    expect(readExternalTasks(batch(row,null,row))).toEqual([]);
  });

  it('clears omitted, ambiguous or future snapshots and never grants focus to a hook', () => {
    for (const bad of [undefined,[],{...batch(row),version:2},batch(row,row),batch(...Array(9).fill(row)),
      batch({...row,provider:'copilot-cli'}),batch({...row,provider:'other'}),batch({...row,canFocus:1})]) {
      expect(readExternalTasks(bad)).toEqual([]);
    }
    expect(taskFocus({...row,provider:'copilot-cli'} as ExternalTask)).toBeUndefined();
  });
});

it('retains the legacy pair and all eight handles on an empty serial board without any action or URL', () => {
  const items = Array.from({length:8},(_,i) => ({...row,id:String(i).repeat(16),url:'private'}));
  const packet = prepareForSerial({type:'sessions_list',sessions:[],assistants:[{id:'muse',phase:'ready'},
    {id:'pickle',phase:'waiting'}],externalTasks:{version:1,items}}) as any;
  expect(packet.assistants).toHaveLength(2);
  expect(packet.sessions).toEqual([]);
  expect(packet.externalTasks.items).toHaveLength(8);
  expect(JSON.stringify(packet)).not.toMatch(/private|"canFocus":true/);
});

it('permits only a local composer for a current, idle, opted-in tab and never relays text', () => {
  const registry = new ExternalTaskRegistry(), owner = {};
  const item = {...event, state:'watching', canCompose:true};
  const request = {type:'external_task_focus', version:1, id, revision:now, intent:'compose'};
  expect(registry.update(owner, item, now)).toBe(true);
  const live = registry.snapshot().items[0]!;
  expect(live.canCompose).toBe(true);
  expect(taskFocus(live, 'compose')).toEqual(request);
  expect(registry.target({...request, text:'private', url:'https://invalid', model:'untrusted'})?.frame).toEqual(request);
  expect(registry.target({...request, intent:'send'})).toBeUndefined();
  expect(registry.target({...request, intent:null})).toBeUndefined();
  expect(taskFocus(readOnlyTask(live), 'compose')).toBeUndefined();
  expect(readOnlyTask(live)).not.toHaveProperty('canCompose');
  expect(registry.update(owner, {...item, state:'working', revision:now+1}, now)).toBe(true);
  expect(registry.target(request)).toBeUndefined();
  expect(registry.target({...request, revision:now+1})).toBeUndefined();
  expect(registry.snapshot().items[0]).not.toHaveProperty('canCompose');
  expect(registry.update(owner, {...event, state:'ended', revision:now+2}, now)).toBe(true);
  expect(registry.target({...request, revision:now+2})).toBeUndefined();
  expect(registry.target({...request, intent:undefined, revision:now+2})?.client).toBe(owner);
  expect(readExternalTasks(batch({...live, canCompose:'true'}))[0]).not.toHaveProperty('canCompose');
  expect(readExternalTasks(batch({...live, provider:'copilot-cli', canFocus:false,
      state:'ended'}))[0]).not.toHaveProperty('canCompose');
});
