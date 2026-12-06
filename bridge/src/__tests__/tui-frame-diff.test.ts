import { describe, it, expect } from 'vitest';
import { FrameDiff, parseRow } from '../tui/frame-diff.js';
import { tuiFps } from '../tui/dashboard.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

describe('FrameDiff', () => {
  it('paints the first frame whole and sends nothing for an identical frame', () => {
    const d = new FrameDiff();
    const rows = ['\x1b[31mhello\x1b[0m     ', 'world     '];
    expect(strip(d.render(rows, 10))).toContain('hello');
    expect(d.render(rows, 10)).toBe('');
  });

  it('sends only the changed run, from a reset style, inside synchronized output', () => {
    const d = new FrameDiff();
    d.render(['\x1b[38;2;1;2;3mabcdefghij'], 10);
    const out = d.render(['\x1b[38;2;1;2;3mabcdeXghij'], 10);
    expect(out.startsWith('\x1b[?2026h')).toBe(true);
    expect(out.endsWith('\x1b[?2026l')).toBe(true);
    expect(out).toContain('\x1b[1;6H');
    expect(out).toContain('\x1b[0;38;2;1;2;3mX');
    expect(strip(out)).toBe('X');
  });

  it('treats a colour-only change as a change', () => {
    const d = new FrameDiff();
    d.render(['\x1b[48;2;0;0;0m  '], 2);
    expect(strip(d.render(['\x1b[48;2;0;0;9m  '], 2))).toBe('  ');
  });

  it('keeps wide characters whole and pads short rows', () => {
    const cells = parseRow('가a', 5);
    expect(cells.map(c => c.ch)).toEqual(['가', '', 'a', ' ', ' ']);
    const d = new FrameDiff();
    d.render(['가나다  '], 8);
    const out = d.render(['가너다  '], 8);
    expect(out).toContain('\x1b[1;3H');
    expect(strip(out)).toBe('너');
  });

  it('repaints everything after invalidate or a width change', () => {
    const d = new FrameDiff();
    d.render(['abc'], 3);
    d.invalidate();
    expect(strip(d.render(['abc'], 3))).toBe('abc');
    expect(strip(d.render(['abcd'], 4))).toBe('abcd');
  });
});

describe('tuiFps', () => {
  it('runs 20 fps locally, 10 over SSH, and honours a bounded override', () => {
    expect(tuiFps({})).toBe(20);
    expect(tuiFps({ SSH_CONNECTION: '1 2 3 4' })).toBe(10);
    expect(tuiFps({ AGENTDECK_TUI_FPS: '30', SSH_TTY: '/dev/ttys1' })).toBe(30);
    expect(tuiFps({ AGENTDECK_TUI_FPS: '500' })).toBe(60);
    expect(tuiFps({ AGENTDECK_TUI_FPS: 'fast' })).toBe(20);
  });
});
