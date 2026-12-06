/**
 * Reef canvas — the TUI aquarium's framebuffer.
 *
 * A terminal cell is drawn as two stacked pixels (`▀` with fg = top pixel and
 * bg = bottom pixel), so the canvas is `cols × rows*2` RGB pixels. On top of it
 * sits one optional glyph per cell (bubbles, sparks, name tags) whose own
 * background is the average of the two pixels underneath.
 *
 * Every pixel also carries an owner: 0 is the environment, 1 is a creature
 * body. Glyphs never cover a body unless they ask to — the DESIGN.md §6.4 rule
 * that a tag or a spark never hides a creature is enforced here once, not in
 * every caller.
 *
 * Output is quantized (truecolor channels to steps of 4, or the xterm-256 cube
 * when the terminal has no truecolor) and SGR changes are only emitted when the
 * colour actually differs from the previous cell, which keeps an animated frame
 * small enough to stream at 20 fps over SSH.
 */

export type RGB = [number, number, number];

export interface Glyph {
  ch: string;
  rgb: RGB;
  bold?: boolean;
  /** Cell background override (name-tag pills); otherwise the pixels show through. */
  bg?: RGB;
  z: number;
}

const ESC = '\x1b[';

export function hexRGB(hex: string): RGB {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function scale(a: RGB, k: number): RGB {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** Desaturate toward luminance by `t` (0 = original, 1 = grey). */
export function desaturate(a: RGB, t: number): RGB {
  const l = a[0] * 0.3 + a[1] * 0.59 + a[2] * 0.11;
  return mix(a, [l, l, l], t);
}

export class ReefCanvas {
  readonly width: number;
  readonly rows: number;
  /** Pixel height: two pixels per terminal row. */
  readonly height: number;
  private readonly px: Float32Array;
  private readonly owner: Uint8Array;
  private readonly glyphs: Array<Glyph | undefined>;

  constructor(width: number, rows: number) {
    this.width = width;
    this.rows = rows;
    this.height = rows * 2;
    this.px = new Float32Array(width * this.height * 3);
    this.owner = new Uint8Array(width * this.height);
    this.glyphs = new Array(width * rows);
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  get(x: number, y: number): RGB {
    const i = (y * this.width + x) * 3;
    return [this.px[i]!, this.px[i + 1]!, this.px[i + 2]!];
  }

  set(x: number, y: number, c: RGB, body = false): void {
    x = Math.round(x); y = Math.round(y);
    if (!this.inside(x, y)) return;
    const i = (y * this.width + x) * 3;
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2];
    if (body) this.claim(x, y);
  }

  /** A body drawn later wins over sparks and tags placed earlier (badges stay). */
  private claim(x: number, y: number): void {
    this.owner[y * this.width + x] = 1;
    const gi = (y >> 1) * this.width + x;
    const g = this.glyphs[gi];
    if (g && g.z < 12) this.glyphs[gi] = undefined;
  }

  /** Alpha-blend `c` over the pixel. */
  blend(x: number, y: number, c: RGB, a: number, body = false): void {
    x = Math.round(x); y = Math.round(y);
    if (!this.inside(x, y) || a <= 0) return;
    if (a >= 1) { this.set(x, y, c, body); return; }
    const i = (y * this.width + x) * 3;
    this.px[i] = this.px[i]! + (c[0] - this.px[i]!) * a;
    this.px[i + 1] = this.px[i + 1]! + (c[1] - this.px[i + 1]!) * a;
    this.px[i + 2] = this.px[i + 2]! + (c[2] - this.px[i + 2]!) * a;
    if (body) this.claim(x, y);
  }

  /** Additive light (glow, shafts, caustics). Never marks ownership. */
  add(x: number, y: number, c: RGB, k: number): void {
    x = Math.round(x); y = Math.round(y);
    if (!this.inside(x, y) || k <= 0) return;
    const i = (y * this.width + x) * 3;
    this.px[i] = this.px[i]! + c[0] * k;
    this.px[i + 1] = this.px[i + 1]! + c[1] * k;
    this.px[i + 2] = this.px[i + 2]! + c[2] * k;
  }

  isBody(x: number, y: number): boolean {
    x = Math.round(x); y = Math.round(y);
    return this.inside(x, y) && this.owner[y * this.width + x] === 1;
  }

  /** True when the terminal cell (col,row) shows any creature body pixel. */
  cellHasBody(col: number, row: number): boolean {
    return this.isBody(col, row * 2) || this.isBody(col, row * 2 + 1);
  }

  glyphAt(col: number, row: number): Glyph | undefined {
    if (col < 0 || row < 0 || col >= this.width || row >= this.rows) return undefined;
    return this.glyphs[row * this.width + col];
  }

  /**
   * Put a glyph in a cell. A higher `z` replaces a lower one; a body cell is
   * refused unless `overBody` is set. Returns whether the glyph was placed.
   */
  glyph(col: number, row: number, g: Omit<Glyph, 'z'> & { z?: number }, overBody = false): boolean {
    col = Math.round(col); row = Math.round(row);
    if (col < 0 || row < 0 || col >= this.width || row >= this.rows) return false;
    if (!overBody && this.cellHasBody(col, row)) return false;
    const i = row * this.width + col;
    const z = g.z ?? 0;
    const prev = this.glyphs[i];
    if (prev && prev.z > z) return false;
    this.glyphs[i] = { ...g, z };
    return true;
  }

  /** Glyph at a pixel position (y in pixels). */
  glyphPx(x: number, y: number, g: Omit<Glyph, 'z'> & { z?: number }, overBody = false): boolean {
    return this.glyph(x, Math.floor(Math.round(y) / 2), g, overBody);
  }

  toLines(trueColor = true): string[] {
    const q = trueColor ? quantizeTrue : quantize256;
    const fgCode = trueColor ? (c: RGB) => `38;2;${c[0]};${c[1]};${c[2]}` : (c: RGB) => `38;5;${cube(c)}`;
    const bgCode = trueColor ? (c: RGB) => `48;2;${c[0]};${c[1]};${c[2]}` : (c: RGB) => `48;5;${cube(c)}`;
    const lines: string[] = [];
    for (let row = 0; row < this.rows; row++) {
      let out = '';
      let curFg = '', curBg = '', bold = false;
      for (let x = 0; x < this.width; x++) {
        const top = q(this.get(x, row * 2));
        const bottom = q(this.get(x, row * 2 + 1));
        const g = this.glyphs[row * this.width + x];
        let ch: string, f: string, b: string, wantBold = false;
        if (g) {
          ch = g.ch;
          f = fgCode(q(g.rgb));
          b = bgCode(g.bg ? q(g.bg) : q(mix(top, bottom, 0.5)));
          wantBold = !!g.bold;
        } else if (top[0] === bottom[0] && top[1] === bottom[1] && top[2] === bottom[2]) {
          ch = ' ';
          f = curFg;
          b = bgCode(top);
        } else {
          ch = '▀';
          f = fgCode(top);
          b = bgCode(bottom);
        }
        let sgr = '';
        if (wantBold !== bold) { sgr += wantBold ? '1;' : '22;'; bold = wantBold; }
        if (f !== curFg) { sgr += f + ';'; curFg = f; }
        if (b !== curBg) { sgr += b + ';'; curBg = b; }
        if (sgr) out += ESC + sgr.slice(0, -1) + 'm';
        out += ch;
      }
      lines.push(out + ESC + '0m');
    }
    return lines;
  }
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function quantizeTrue(c: RGB): RGB {
  return [clamp255(Math.round(c[0] / 4) * 4), clamp255(Math.round(c[1] / 4) * 4), clamp255(Math.round(c[2] / 4) * 4)];
}

const CUBE = [0, 95, 135, 175, 215, 255];
function cubeIndex(v: number): number {
  let best = 0;
  for (let i = 1; i < 6; i++) if (Math.abs(CUBE[i]! - v) < Math.abs(CUBE[best]! - v)) best = i;
  return best;
}

function quantize256(c: RGB): RGB {
  const r = clamp255(c[0]), g = clamp255(c[1]), b = clamp255(c[2]);
  return [CUBE[cubeIndex(r)]!, CUBE[cubeIndex(g)]!, CUBE[cubeIndex(b)]!];
}

/** xterm-256 index for an already-quantized colour (cube or greyscale ramp). */
function cube(c: RGB): number {
  return 16 + 36 * cubeIndex(c[0]) + 6 * cubeIndex(c[1]) + cubeIndex(c[2]);
}
