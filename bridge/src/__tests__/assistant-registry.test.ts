import { expect, it } from 'vitest';
import { prepareForSerial } from '../esp32-serial.js';
import { AssistantRegistry, assistantRows } from '../assistant-registry.js';

it('limits advertisements to two fixed portraits and inert status, stripping local settings', () => {
  const portrait = Buffer.alloc(1024,1).toString('base64'), tile = Buffer.alloc(64,1).toString('base64');
  const row = {id:'muse',phase:'waiting',portrait,tile};
  expect(assistantRows([{...row, task:'private', requestId:'id', pid:12, file:'/foo' },row])).toEqual([row]);
  expect(assistantRows([row, row, row])).toEqual([]);
  expect(assistantRows([{ ...row, portrait: 'https://example.com', tile: 'no' }])).toEqual([{id:'muse', phase:'waiting'}]);
  expect(assistantRows([{...row, id:'future'}, {...row, phase:'processing'}])).toEqual([]);
});

it('deduplicates two plugins, restores the remaining peer on close and clears on disable', () => {
  const a={}, b={}, reg=new AssistantRegistry<object>();
  const first={id:'muse',phase:'ready'}, other={id:'pickle',phase:'answered'};
  expect(reg.register(a,[other, first])).toBe(true);
  expect(reg.register(a,[other, first])).toBe(false);
  reg.register(b,[{...first,phase:'unknown'}]);
  expect(reg.snapshot()).toEqual([{...first,phase:'unknown'},other]);
  reg.remove(b);
  expect(reg.snapshot()).toEqual([first,other]);
  reg.register(a,[]);
  expect(reg.snapshot()).toEqual([]);
});

it('sends only the small tile over serial and never consumes a session slot', () => {
  const tile = Buffer.alloc(64,1).toString('base64');
  const portrait = Buffer.alloc(1024,1).toString('base64');
  const portrait2x = Buffer.alloc(4096, 255).toString('base64');
  const row = { id:'pickle', phase:'waiting', tile } as const;
  expect(assistantRows([{...row, portrait, portrait2x, png:'local', path:'/local'}]))
    .toEqual([{...row, portrait, portrait2x}]);
  for (const bad of [portrait, portrait2x.slice(1), portrait2x.slice(0, -3) + 'B==', 'https://example.org']) {
    expect(assistantRows([{...row, portrait, portrait2x:bad}])).toEqual([{...row, portrait}]);
  }
  const event = { type:'sessions_list' as const, sessions:[] };
  expect(prepareForSerial({...event, assistants:[{...row, portrait, portrait2x}]}))
    .toEqual({...prepareForSerial(event), assistants:[row]});
});
