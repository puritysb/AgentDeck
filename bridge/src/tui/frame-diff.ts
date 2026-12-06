/**
 * Cell-level frame differ for the TUI.
 *
 * The dashboard renders whole rows of styled text. Sending every row every
 * frame was fine at 4 fps; the animated reef draws at up to 20 fps, where a
 * full truecolor frame is tens of kilobytes. This parses each row into cells
 * (character + resolved SGR style), compares them with the previous frame and
 * emits only the changed runs, each starting from a reset style so a run never
 * inherits colour from whatever the terminal drew last. The whole update is
 * wrapped in synchronized output (DEC mode 2026) so terminals that support it
 * present it atomically; others ignore the mode.
 */
import { codePointWidth } from './width.js';

interface Style { fg: string; bg: string; attrs: string; }
interface Cell { ch: string; style: string; }

const CSI = '\x1b[';
const SGR = /\x1b\[([0-9;]*)m/y;
const OTHER = /\x1b\[[0-9;?]*[A-Za-z]/y;

function styleKey(s: Style): string {
  return [s.attrs, s.fg, s.bg].filter(Boolean).join(';');
}

function applySgr(s: Style, params: string): void {
  const p = params === '' ? ['0'] : params.split(';');
  const attrs = new Set(s.attrs ? s.attrs.split(';') : []);
  for (let i = 0; i < p.length; i++) {
    const n = Number(p[i]);
    if (n === 0) { s.fg = ''; s.bg = ''; attrs.clear(); }
    else if (n === 22) { attrs.delete('1'); attrs.delete('2'); }
    else if (n === 23 || n === 24 || n === 27) attrs.delete(String(n - 20));
    else if (n === 38 || n === 48) {
      const mode = p[i + 1];
      const len = mode === '2' ? 5 : mode === '5' ? 3 : 1;
      const code = p.slice(i, i + len).join(';');
      if (n === 38) s.fg = code; else s.bg = code;
      i += len - 1;
    } else if (n === 39) s.fg = '';
    else if (n === 49) s.bg = '';
    else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) s.fg = String(n);
    else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) s.bg = String(n);
    else if (n >= 1 && n <= 9) attrs.add(String(n));
  }
  s.attrs = [...attrs].sort().join(';');
}

/** Parse one styled row into exactly `cols` cells (wide chars take two). */
export function parseRow(row: string, cols: number): Cell[] {
  const cells: Cell[] = [];
  const style: Style = { fg: '', bg: '', attrs: '' };
  let i = 0;
  while (i < row.length && cells.length < cols) {
    if (row.charCodeAt(i) === 0x1b) {
      SGR.lastIndex = i;
      const m = SGR.exec(row);
      if (m) { applySgr(style, m[1]!); i = SGR.lastIndex; continue; }
      OTHER.lastIndex = i;
      if (OTHER.exec(row)) { i = OTHER.lastIndex; continue; }
      i++;
      continue;
    }
    const cp = row.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    const w = codePointWidth(cp);
    if (w === 0) {
      if (cells.length) cells[cells.length - 1]!.ch += ch;
      continue;
    }
    const key = styleKey(style);
    if (w === 2 && cells.length + 2 > cols) { cells.push({ ch: ' ', style: key }); break; }
    cells.push({ ch, style: key });
    if (w === 2) cells.push({ ch: '', style: key });
  }
  while (cells.length < cols) cells.push({ ch: ' ', style: '' });
  return cells;
}

export class FrameDiff {
  private prev: Cell[][] = [];
  private cols = 0;

  /** Forget the previous frame (after a resize or a full-screen overlay). */
  invalidate(): void { this.prev = []; }

  /** Escape sequence that turns the previous frame into `rows`. */
  render(rows: string[], cols: number): string {
    const full = cols !== this.cols || this.prev.length !== rows.length;
    this.cols = cols;
    const next = rows.map(r => parseRow(r, cols));
    let out = '';
    for (let y = 0; y < next.length; y++) {
      const cur = next[y]!, old = full ? undefined : this.prev[y];
      let x = 0;
      while (x < cols) {
        if (old && same(cur[x]!, old[x]!)) { x++; continue; }
        // A changed run: extend while cells differ (or are cheap to repeat).
        let end = x + 1;
        while (end < cols && !(old && same(cur[end]!, old[end]!) && runOfSame(cur, old, end, 4))) end++;
        // Never start on the second half of a wide char.
        let start = x;
        while (start > 0 && cur[start]!.ch === '') start--;
        out += `${CSI}${y + 1};${start + 1}H`;
        let style: string | null = null;
        for (let k = start; k < end; k++) {
          const c = cur[k]!;
          if (c.ch === '') continue;
          if (c.style !== style) { out += `${CSI}0${c.style ? ';' + c.style : ''}m`; style = c.style; }
          out += c.ch;
        }
        x = end;
      }
    }
    this.prev = next;
    return out ? `${CSI}?2026h${out}${CSI}0m${CSI}?2026l` : '';
  }
}

function same(a: Cell, b: Cell): boolean {
  return a.ch === b.ch && a.style === b.style;
}

/** True when `n` cells from `at` are unchanged — worth a cursor jump. */
function runOfSame(cur: Cell[], old: Cell[], at: number, n: number): boolean {
  for (let k = at; k < Math.min(cur.length, at + n); k++) if (!same(cur[k]!, old[k]!)) return false;
  return true;
}
