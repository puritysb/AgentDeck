import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PanelPress, panelGesture, deckDot, panelDefaults, panelSettings, sessionDraft } from '../dot-panel.js';
import { loadPanel, panelPortraitReader, savePanel } from '../dot-panel-mac.js';
import { buildSessionDeck } from '../d200h-layout.js';

describe('Mac menu bar panel', () => {
  it('requires local opt-in, rejects arbitrary keys and never uses Command-period for USB', () => {
    const dir = mkdtempSync(join(tmpdir(), 'panel-'));
    try {
      expect(loadPanel(dir)).toEqual(panelDefaults);
      const input = { ...panelDefaults, mode: 'launcher', shortcut: 'F13', usb: true };
      savePanel(input, dir);
      expect(loadPanel(dir)).toEqual(input);
      expect(() => savePanel({ ...input, shortcut: 'cmd-period' }, dir)).toThrow();
      expect(() => panelSettings({ ...input, shortcut: 'F14' })).toThrow();
      expect(() => panelSettings({ ...input, usb: 'true' })).toThrow();
      writeFileSync(join(dir, 'dot-panel.json'), '{');
      expect(loadPanel(dir)).toEqual(panelDefaults);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps the launcher reachable offline without claiming activity or accepting a remote opt-in', () => {
    const key = (mode: Parameters<typeof deckDot>[0], online: boolean) =>
      buildSessionDeck({ daemonConnected: online, dot: { configured: true, hosting: false, panelMode: 'launcher' } },
        { mode: 'list', panelMode: mode }, ['0_0', '1_0', '2_0']).get('0_0')!;
    for (const online of [true, false]) {
      expect(key('launcher', online).svg).toContain('OPEN');
      expect(key('launcher', online).svg).not.toContain('STOPPED');
      expect(key('launcher', online).action).toEqual({ kind: 'open-panel' });
      expect(key('off', online).action?.kind).not.toBe('open-panel');
      expect(key('off', online).svg).not.toContain('HOST STOPPED');
    }
    expect(() => panelSettings({ ...panelDefaults, mode: 'connected' })).toThrow();
    expect(deckDot('launcher')?.reportState).toBeNull();
  });

  it('consumes a hold once per physical context, ignoring repeats and lost releases', () => {
    const presses = new PanelPress();
    presses.begin('a', 'OPEN', 0);
    presses.begin('a', 'OPEN', 400);
    presses.begin('b', 'OPEN', 300);
    expect(presses.release('a', 600)).toBe('menu');
    expect(presses.release('a', 610)).toBeUndefined();
    expect(presses.release('b', 650)).toBe('open');
    presses.begin('b', 'OPEN', 700);
    presses.cancel('b');
    expect(presses.release('b', 1400)).toBeUndefined();
    presses.begin('b', 'OPEN', 0);
    expect(presses.release('b', 60000)).toBeUndefined();
  });

  it('binds the action to the visible label at key-down on both decks', () => {
    const presses = new PanelPress();
    presses.begin('a','DONE',2900);
    presses.begin('a','RUN',3001);
    expect(presses.release('a',3100)).toBe('open');
    presses.begin('a','RUN',4000);
    expect(presses.release('a',4599)).toBe('tap');
    presses.begin('a','RUN',5000);
    expect(presses.release('a',5600)).toBe('open');
    expect(panelGesture('DONE')).toBe('open');
    expect(panelGesture('RUN')).toBe('tap');
    expect(panelGesture('TEST',true)).toBe('menu');
    for (const busy of ['WAIT','OPENING'] as const) {
      expect(panelGesture(busy)).toBeUndefined();
      expect(panelGesture(busy,true)).toBeUndefined();
    }
  });

  it('uses only bounded project, agent, status and elapsed fields', () => {
    const draft = sessionDraft({ id: 'private-id', port: 1234, projectName: '개발\n\u202eproject',
      agentType: 'codex-cli', state: 'processing', elapsedSec: 23, alive: true, question: 'private-prompt' });
    expect(draft).toContain('개발  project');
    expect(draft).toContain('Elapsed: 23s');
    expect(draft).not.toMatch(/private|1234/);
  });
});

it('never promotes a press on a non-run badge into a new task or a second Studio run', () => {
  const presses = new PanelPress();
  expect(presses.acceptsRun('key')).toBe(true);
  presses.begin('key', 'BLOCKED', 29900, 'muse/1/old');
  expect(presses.acceptsRun('key')).toBe(false);
  expect(presses.release('key', 30150, 'muse/1/old')).toBe('open');
  expect(presses.acceptsRun('key')).toBe(false);
  presses.cancel('key');
  expect(presses.acceptsRun('key')).toBe(true);
  for (const badge of ['UNKNOWN', 'TIMEOUT'] as const) {
    expect(panelGesture(badge)).toBe('check');
    expect(panelGesture(badge, true)).toBe('dismiss');
  }
  presses.begin('key', 'TEST', 0, 'dot/a');
  expect(presses.release('key', 50, 'dot/b')).toBeUndefined();
  presses.begin('key', 'RUN', 0, 'muse/1/old');
  expect(presses.release('key', 50, 'muse/1/new')).toBeUndefined();
});

it('prefers the local user portrait on connected and offline keys, including reset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portrait-'));
  const file = join(dir, 'dot-appearance.json');
  try {
    const read = panelPortraitReader();
    const user = { version: 1, id:'a'.repeat(64), rgba:Buffer.alloc(1024).toString('base64'), png:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
    expect(read(dir)).toBeUndefined();
    writeFileSync(file, JSON.stringify(user));
    for (const daemonConnected of [false,true]) {
      const slot = buildSessionDeck({daemonConnected}, {
        mode:'list', panelMode:'launcher', panelAppearance:read(dir), panelBadge:'UNKNOWN',
      }, ['0_0', '1_0']).get('0_0')!;
      expect(slot.svg).toContain('data:image/png;base64,' + user.png);
      expect(slot.svg).not.toContain('id="pearl"');
      expect(slot.svg).toContain('Check / hold to clear');
    }
    writeFileSync(file, 'null');
    expect(read(dir)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ ...user, png:'javascript:bad' }));
    expect(read(dir)).toBeUndefined();
  } finally { rmSync(dir, {recursive:true,force:true}); }
});
