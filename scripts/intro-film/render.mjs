// AgentDeck intro — motion-graphics composer.
// The island is a screen recording of the real app (capture-island.sh): a Debug
// build pinned to a fictional feed, filmed on a neutral wallpaper. Devices are
// real photographs from docs/media; keys and pixel matrices in the states and
// Stream Deck scenes are the canonical TS renderers (bake-devices.mts). Only the
// laptop body, camera moves, transitions and captions are drawn here.
//
// usage: node render.mjs <locale> <from> <to> <out.mp4> [--still t1,t2,...]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = dirname(fileURLToPath(import.meta.url));
// Generated inputs (stills/, devices.json, assets/) and outputs live outside git.
const HERE = process.env.INTRO_WORK ?? resolve(ROOT, 'dist/intro-film');
const [LOCALE = 'en', FROM = '0', TO = '76', OUT = `${HERE}/out/part.mp4`] = process.argv.slice(2);
const STILLS = process.argv.includes('--still') ? process.argv[process.argv.indexOf('--still') + 1].split(',').map(Number) : null;
mkdirSync(`${HERE}/out`, { recursive: true });

// Native resvg (the bridge's dependency); the WASM build traps on zoomed frames.
const { Resvg } = createRequire(resolve(ROOT, 'bridge/package.json'))('@resvg/resvg-js');
const FACE = LOCALE === 'ja' ? 'JP' : 'KR';
const fontFiles = [`IBMPlexSans${FACE}-Regular.ttf`, `IBMPlexSans${FACE}-Bold.ttf`].map((f) => resolve(ROOT, 'design/fonts', f))
  .concat(['/System/Library/Fonts/Menlo.ttc']);
const SANS = `IBM Plex Sans ${FACE}`;
const MONO = 'Menlo';

const css = readFileSync(resolve(ROOT, 'design/tokens.css'), 'utf8');
const tk = (n) => { const m = css.match(new RegExp(`--${n}:\\s*(#[0-9a-fA-F]+)`)); if (!m) throw new Error(n); return m[1]; };
const C = {
  deep: tk('ui-water-deep'), mid: tk('ui-water-mid'), shallow: tk('ui-water-shallow'),
  hud: tk('ui-hud-text'), sub: tk('ui-hud-subtext'), faint: tk('ui-hud-faint'),
  kelp: tk('kelp-300'), ink: tk('ink-900'), ink7: tk('ink-700'), tide: tk('tide-50'),
  cyan: tk('ui-cyan'), amber: tk('ui-attn'),
};

const W = 1920, H = 1080, FPS = 30, DUR = 77;
const b64 = (p, mime = 'image/png') => `data:${mime};base64,` + readFileSync(p).toString('base64');
// The recording: 1664x1080 frames of the whole laptop crop and full-resolution
// 1440x1152 frames of the band around the island (capture px = 1.6 x points).
const CAP = { fps: 30, frames: 1322 };
const capFrame = (kind, rec) => b64(`${HERE}/cap/${kind}/${String(clamp(Math.round(rec * CAP.fps) + 1, 1, CAP.frames)).padStart(5, '0')}.jpg`, 'image/jpeg');
const PH = Object.fromEntries(['ipad', 'android', 'crema', 'xteink', 'box86', 'round', 'ttgo', 'pixoo', 'idot', 'ips10', 'trmnl',
  'tc001', 'tembed', 'sdplus', 'd200h'].map((n) => [n, b64(`${HERE}/photos/${n}.jpg`, 'image/jpeg')]));
const IMG = {
  aquarium: b64(`${HERE}/assets/aquarium.jpg`, 'image/jpeg'), icon: b64(`${ROOT}/design/brand/agentdeck-icon.png`),
};
const DEV = JSON.parse(readFileSync(`${HERE}/devices.json`, 'utf8'));

const L = JSON.parse(readFileSync(`${SRC}/copy.json`, 'utf8'))[LOCALE];

// ── helpers ────────────────────────────────────────────────────────────────
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, s) => a + (b - a) * s;
const prog = (t, a, d) => clamp((t - a) / d);
const eio = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const eout = (x) => 1 - Math.pow(1 - x, 3);
const spring = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-6 * x) * Math.cos(8 * x));
const win = (t, a, b, f = 0.45) => Math.min(prog(t, a, f), 1 - prog(t, b - f, f));
const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
const vb = (svg) => (svg.match(/viewBox="([^"]+)"/) || [, '0 0 144 144'])[1];
let uid = 0;
const nest = (svg, x, y, w, h, extra = '') => {
  // Renderer SVGs reuse ids (gradients, filters); prefix them per placement.
  const p = `u${uid++}_`;
  const body = inner(svg).replace(/id="([^"]+)"/g, `id="${p}$1"`).replace(/url\(#([^)]+)\)/g, `url(#${p}$1)`).replace(/href="#([^"]+)"/g, `href="#${p}$1"`);
  return `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${vb(svg)}"${extra}>${body}</svg>`;
};
const text = (x, y, s, size, fill, o = {}) =>
  `<text x="${x}" y="${y}" font-family="${o.mono ? MONO : SANS}" font-size="${size}" fill="${fill}"${o.bold ? ' font-weight="700"' : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''}${o.ls ? ` letter-spacing="${o.ls}"` : ''}${o.op != null ? ` opacity="${o.op}"` : ''} xml:space="preserve">${esc(s)}</text>`;

function matrix(m, frame, x, y, cell, gap = 0.12) {
  const f = m.frames[frame % m.frames.length];
  let r = `<rect x="${x - cell}" y="${y - cell}" width="${m.size * cell + 2 * cell}" height="${m.size * cell + 2 * cell}" rx="${cell * 1.5}" fill="${C.ink}"/>`;
  for (let j = 0; j < m.size; j++) for (let i = 0; i < m.size; i++) {
    const k = (j * m.size + i) * m.bpp;
    if (f[k] + f[k + 1] + f[k + 2] < 24) continue;
    r += `<rect x="${(x + i * cell).toFixed(1)}" y="${(y + j * cell).toFixed(1)}" width="${(cell * (1 - gap)).toFixed(2)}" height="${(cell * (1 - gap)).toFixed(2)}" rx="${(cell * 0.18).toFixed(2)}" fill="rgb(${f[k]},${f[k + 1]},${f[k + 2]})"/>`;
  }
  return r;
}

// Caption card, lower left, in the house style (mono kicker + Plex title).
function caption(t, a, b, key) {
  const o = win(t, a, b, 0.5);
  if (o <= 0 || !L[key]) return '';
  const [kicker, title, sub] = L[key];
  const dy = (1 - eout(prog(t, a, 0.6))) * 18;
  const w = Math.max(title.length * (LOCALE === 'en' ? 25 : 46), (sub ?? '').length * (LOCALE === 'en' ? 13.4 : 25)) + 88;
  return `<g opacity="${o.toFixed(3)}" transform="translate(0 ${dy.toFixed(1)})">
    <rect x="72" y="${H - 236}" width="${Math.min(w, 1180)}" height="${sub ? 164 : 120}" rx="16" fill="${C.ink}" opacity="0.86"/>
    <rect x="96" y="${H - 202}" width="18" height="2" fill="${C.kelp}"/>
    ${text(124, H - 195, kicker.toUpperCase(), 17, C.kelp, { mono: true, ls: 3.2 })}
    ${text(96, H - 142, title, 44, C.tide, { bold: true })}
    ${sub ? text(96, H - 98, sub, 24, C.sub) : ''}
  </g>`;
}
const badge = (t, a, b) => {
  const o = win(t, a, b, 0.5);
  return o > 0 ? `<g opacity="${(o * 0.9).toFixed(2)}"><rect x="${W - 260}" y="${H - 76}" width="196" height="40" rx="20" fill="${C.ink}" opacity="0.8"/><circle cx="${W - 236}" cy="${H - 56}" r="6" fill="${C.kelp}"/>${text(W - 220, H - 49, L.example, 18, C.sub)}</g>` : '';
};
function cursor(x, y, press = 0, o = 1) {
  if (o <= 0) return '';
  const s = 1.25 * (1 - press * 0.12);
  const ring = press > 0 ? `<circle cx="${x}" cy="${y}" r="${18 + press * 40}" fill="none" stroke="${C.tide}" stroke-width="3" opacity="${(0.7 * (1 - press)).toFixed(2)}"/>` : '';
  return `<g opacity="${o.toFixed(2)}">${ring}<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 0 L0 30 L8 23 L13 35 L18 33 L13 21 L23 21 Z" fill="${C.ink}" stroke="${C.tide}" stroke-width="2" stroke-linejoin="round"/></g></g>`;
}

// ── world: the recorded display, cropped to a MacBook's 1.54 aspect, in points ──
// Recording: 2560x1440 pt at 1.6 px/pt; the crop starts 171 pt from the left.
const SCR = { w: 2218, h: 1440 };
const ISX = 1109;                       // island centre in world points
const TOP = { x: 659, y: 0, w: 900, h: 720 };
// The open list sits right of centre so the caption card never covers it.
const LIST = ISX - 520 / 1.2;

// Film time → recording time. Quiet stretches of the compact island are cut.
const SEGS = [[0, 1.5, () => 0], [1.5, 15.0, (t) => t - 1.5], [15.0, 19.6, (t) => t + 0.6], [19.6, 26.6, (t) => t + 1.9],
  [26.6, 40, (t) => t + 2.6]];
const recAt = (t) => (SEGS.find(([a, b]) => t >= a && t < b) ?? SEGS.at(-1))[2](t);

const camKeys = [
  // t, scale (video px per point), cx, cy
  [0, 0.5, ISX, 960], [4.4, 0.5, ISX, 960], [7.4, 2.6, ISX, 150],
  [8.3, 2.6, ISX, 150], [9.1, 2.25, ISX, 190], [13.5, 2.25, ISX, 190], [14.3, 2.6, ISX, 150],
  [20.3, 2.6, ISX, 150], [21.3, 1.2, LIST, 448], [26.9, 1.2, LIST, 448], [27.9, 2.0, ISX, 230],
  [33.5, 2.0, ISX, 230], [34.3, 1.2, LIST, 448], [36.6, 1.2, LIST, 448], [38.6, 0.5, ISX, 960],
];
function cam(t) {
  let i = camKeys.findIndex((k) => k[0] > t);
  if (i === -1) return camKeys.at(-1).slice(1);
  if (i === 0) return camKeys[0].slice(1);
  const [t0, s0, x0, y0] = camKeys[i - 1], [t1, s1, x1, y1] = camKeys[i];
  const e = eio(prog(t, t0, t1 - t0));
  // Interpolate scale geometrically so zooms feel even.
  return [Math.exp(lerp(Math.log(s0), Math.log(s1), e)), lerp(x0, x1, e), lerp(y0, y1, e)];
}

function macWorld(t, s) {
  const rec = recAt(t);
  // The full-resolution band only matters once the camera is close.
  const top = s > 0.9 ? `<image href="${capFrame('top', rec)}" x="${TOP.x}" y="${TOP.y}" width="${TOP.w}" height="${TOP.h}" preserveAspectRatio="none"/>` : '';
  return `<image href="${capFrame('full', rec)}" x="0" y="0" width="${SCR.w}" height="${SCR.h}" preserveAspectRatio="none"/>${top}`;
}
function laptop(t, s, cx, cy) {
  const tx = W / 2 - cx * s, ty = H / 2 - cy * s;
  const bez = 30;
  return `<g transform="translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(4)})">
    <rect x="${-bez}" y="${-bez}" width="${SCR.w + 2 * bez}" height="${SCR.h + 2 * bez + 10}" rx="46" fill="${C.ink}"/>
    <rect x="${-bez - 3}" y="${-bez - 3}" width="${SCR.w + 2 * bez + 6}" height="${SCR.h + 2 * bez + 16}" rx="49" fill="none" stroke="${C.ink7}" stroke-width="4"/>
    ${macWorld(t, s)}
    <path d="M${-bez - 220} ${SCR.h + bez + 18} H${SCR.w + bez + 220} L${SCR.w + bez + 165} ${SCR.h + bez + 62} H${-bez - 165} Z" fill="${C.ink7}"/>
    <rect x="${SCR.w / 2 - 180}" y="${SCR.h + bez + 18}" width="360" height="14" rx="7" fill="${C.ink}" opacity="0.6"/>
  </g>`;
}
// Clip each scene to the frame: an opacity layer over a magnified laptop
// otherwise allocates the whole off-screen bounding box. The recording fills the
// screen exactly, so it needs no clip of its own (resvg mis-clips a nested <svg>
// several thousand pixels wide).
const layer = (o, body) => o <= 0 ? '' : `<svg x="0" y="0" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${o >= 1 ? body : `<g opacity="${o.toFixed(3)}">${body}</g>`}</svg>`;

// ── scenes ─────────────────────────────────────────────────────────────────
function bg() {
  return `<defs><radialGradient id="bgr" cx="0.5" cy="0.3" r="0.9"><stop offset="0" stop-color="${C.mid}"/><stop offset="1" stop-color="${C.deep}"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#bgr)"/>`;
}
function sceneMac(t) {
  const [s, cx, cy] = cam(t);
  const o = prog(t, 0, 0.6) * (1 - prog(t, 38.0, 0.8));
  const hero = win(t, 0.4, 5.0, 0.6);
  const heroText = hero > 0 ? `<g opacity="${hero.toFixed(3)}">
      ${text(W / 2, 916, 'AGENTDECK', 20, C.kelp, { mono: true, ls: 6, anchor: 'middle' })}
      ${text(W / 2, 986, L.hero[0], 56, C.tide, { bold: true, anchor: 'middle' })}
      ${text(W / 2, 1036, L.hero[1], 28, C.hud, { anchor: 'middle' })}</g>` : '';
  return layer(o, laptop(t, s, cx, cy) + heroText);
}

const KEY_ORDER = [0, 1, 2, 3, 4, 5, 6, 7];
function keyFrame(set, i, t) { const fr = DEV.keys[set][i]; return fr[Math.floor(t * 12) % fr.length]; }
const SHIFT = 1.8;   // the states scene and everything after start this much later than in the first cut
function sceneStates(t0) {
  const t = t0 - SHIFT;
  const o = win(t, 36.6, 44.4, 0.7);
  if (o <= 0) return '';
  const size = 196, gap = 22, total = 8 * size + 7 * gap, x0 = (W - total) / 2, y0 = 300;
  let s = '';
  KEY_ORDER.forEach((i, n) => {
    const appear = eout(prog(t, 37.0 + n * 0.12, 0.55));
    const set = i === 0 && t > 40.2 ? 'asking' : 'working';
    const y = y0 + (1 - appear) * 50;
    s += `<g opacity="${appear.toFixed(2)}">${nest(keyFrame(set, i, t), x0 + n * (size + gap), y, size, size)}</g>`;
  });
  const lg = [[C.cyan, L.legend[0]], [C.amber, L.legend[1]], [C.sub, L.legend[2]]];
  const lgo = prog(t, 38.4, 0.6);
  lg.forEach(([c, label], i) => {
    const x = W / 2 - 420 + i * 300;
    s += `<g opacity="${lgo.toFixed(2)}"><circle cx="${x}" cy="${y0 + size + 74}" r="10" fill="${c}"/>${text(x + 22, y0 + size + 83, label, 26, C.hud)}</g>`;
  });
  s += `<g opacity="${prog(t, 37.2, 0.6).toFixed(2)}">${text(W / 2, 196, L.statesTitle, 52, C.tide, { bold: true, anchor: 'middle' })}${text(W / 2, 246, L.statesSub, 26, C.sub, { anchor: 'middle' })}</g>`;
  return `<g opacity="${o.toFixed(3)}">${s}</g>`;
}

// Surfaces: photographs of the real devices around the Mac Dashboard capture.
const CARDS = [
  // id, cx, cy, w, h, label — clear of the caption (x<1010, y>830)
  ['mac', 960, 400, 520, 330, 'Mac'],
  ['ipad', 200, 200, 270, 196, 'iPad'],
  ['android', 470, 170, 230, 154, 'Android'],
  ['crema', 470, 420, 150, 200, 'Crema e-ink'],
  ['box86', 200, 450, 190, 172, 'Box86'],
  ['round', 230, 690, 170, 163, 'Round AMOLED'],
  ['ttgo', 520, 690, 220, 126, 'T-Display'],
  ['xteink', 790, 730, 220, 126, 'XTeink'],
  ['pixoo', 1440, 180, 180, 187, 'Pixoo 64'],
  ['idot', 1710, 180, 160, 183, 'iDotMatrix'],
  ['ips10', 1460, 440, 260, 149, 'ESP32 · 10.1"'],
  ['trmnl', 1740, 440, 240, 137, 'TRMNL e-ink'],
  ['tc001', 1460, 700, 300, 121, 'TC001'],
  ['tembed', 1740, 700, 220, 126, 'T-Embed'],
  ['sdplus', 1300, 920, 200, 150, 'Stream Deck+'],
  ['d200h', 1600, 920, 200, 150, 'Ulanzi D200H'],
];
function sceneSurfaces(t0) {
  const t = t0 - SHIFT;
  const o = win(t, 44.0, 56.4, 0.7);
  if (o <= 0) return '';
  const asking = t > 50.6;
  const z = lerp(1.05, 0.97, eio(prog(t, 44, 12)));
  let s = `<g transform="translate(${W / 2} ${H / 2 - 20}) scale(${z.toFixed(4)}) translate(${-W / 2} ${-H / 2})">`;
  CARDS.slice(1).forEach(([, x, y], n) => {
    const a = prog(t, 45.0 + n * 0.1, 0.6);
    s += `<line x1="960" y1="400" x2="${lerp(960, x, a)}" y2="${lerp(400, y, a)}" stroke="${asking ? C.amber : C.cyan}" stroke-width="2" stroke-dasharray="4 8" opacity="${(0.4 * a).toFixed(2)}"/>`;
  });
  const wv = prog(t, 50.6, 1.6);
  if (wv > 0 && wv < 1) s += `<circle cx="960" cy="400" r="${80 + wv * 1000}" fill="none" stroke="${C.amber}" stroke-width="${8 * (1 - wv) + 1}" opacity="${(0.8 * (1 - wv)).toFixed(2)}"/>`;
  CARDS.forEach(([id, x, y, w, h, label], n) => {
    const a = eout(prog(t, 44.2 + n * 0.11, 0.6));
    if (a <= 0) return;
    const sc = lerp(0.7, 1, a);
    const cid = `cc${uid++}`;
    const src = id === 'mac' ? IMG.aquarium : PH[id];
    const body = `<defs><clipPath id="${cid}"><rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${id === 'mac' ? 6 : 10}"/></clipPath></defs>
      <image href="${src}" x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${cid})"/>`;
    const frame = id === 'mac'
      ? `<rect x="${-w / 2 - 14}" y="${-h / 2 - 14}" width="${w + 28}" height="${h + 28}" rx="22" fill="${C.ink}"/><path d="M${-w / 2 - 70} ${h / 2 + 14} H${w / 2 + 70} L${w / 2 + 50} ${h / 2 + 34} H${-w / 2 - 50} Z" fill="${C.ink7}"/>`
      : `<rect x="${-w / 2 - 5}" y="${-h / 2 - 5}" width="${w + 10}" height="${h + 10}" rx="14" fill="${C.ink}"/>`;
    // The amber wave reaches each device in turn.
    const reach = prog(t, 50.6 + Math.hypot(x - 960, y - 400) / 700, 0.3);
    const glow = reach > 0
      ? `<rect x="${-w / 2 - 9}" y="${-h / 2 - 9}" width="${w + 18}" height="${h + 18}" rx="16" fill="none" stroke="${C.amber}" stroke-width="3.5" opacity="${(reach * (0.55 + 0.35 * Math.abs(Math.sin(t * 3.2)))).toFixed(2)}"/>` : '';
    s += `<g transform="translate(${x} ${y}) scale(${sc.toFixed(3)})" opacity="${a.toFixed(2)}">${frame}${body}${glow}
      ${text(0, h / 2 + (id === 'mac' ? 64 : 30), label.toUpperCase(), 14, C.kelp, { mono: true, anchor: 'middle', ls: 2.2 })}</g>`;
  });
  s += `</g>`;
  return `<g opacity="${o.toFixed(3)}">${s}</g>`;
}

// Stream Deck+ and D200H photographs, with the key sequence the renderer draws.
function deckKeys(t, x0, y0, k, g) {
  // Four keys: the asking session, then its options, then back to work.
  const page = t < 61.0 ? 'grid' : t < 63.6 ? 'detail' : 'grid2';
  const pressAt = page === 'grid' ? 60.5 : 63.1;
  let s = '';
  for (let i = 0; i < 4; i++) {
    const x = x0 + i * (k + g);
    let svg;
    if (page === 'detail') svg = i === 0 ? DEV.detail.info : DEV.detail.options[i - 1];
    else svg = keyFrame(page === 'grid' && t > 58.6 && i === 0 ? 'asking' : 'working', i, t);
    const pressed = (page === 'grid' && i === 0) || (page === 'detail' && i === 1) ? prog(t, pressAt, 0.35) : 0;
    const p = pressed > 0 && pressed < 1 ? Math.sin(pressed * Math.PI) : 0;
    s += `<rect x="${x - 6}" y="${y0 - 6}" width="${k + 12}" height="${k + 12}" rx="20" fill="${C.ink7}"/>`;
    s += `<g transform="translate(${x + k / 2} ${y0 + k / 2}) scale(${(1 - p * 0.07).toFixed(3)}) translate(${-k / 2} ${-k / 2})">${nest(svg, 0, 0, k, k)}</g>`;
    if (p > 0) s += `<circle cx="${x + k / 2}" cy="${y0 + k / 2}" r="${k * (0.3 + pressed * 0.5)}" fill="none" stroke="${C.tide}" stroke-width="3" opacity="${(0.7 * (1 - pressed)).toFixed(2)}"/>`;
  }
  return s;
}
function sceneDeck(t0) {
  const t = t0 - SHIFT;
  const o = win(t, 56.0, 68.4, 0.7);
  if (o <= 0) return '';
  const T = t + SHIFT;   // key timing is written in film time
  const swap = prog(t, 63.6, 0.9);
  const kb = (a) => lerp(1.0, 1.07, prog(t, a, 9));
  const photo = (src, op, z, label) => op <= 0 ? '' : `<g opacity="${op.toFixed(3)}">
      <rect x="100" y="104" width="1000" height="750" rx="26" fill="${C.ink}"/>
      <svg x="110" y="114" width="980" height="730" viewBox="0 0 980 730"><image href="${src}" x="${490 - 490 * z}" y="${365 - 365 * z}" width="${980 * z}" height="${730 * z}" preserveAspectRatio="xMidYMid slice"/></svg>
      ${text(600, 900, label, 16, C.kelp, { mono: true, anchor: 'middle', ls: 2.6 })}</g>`;
  let s = photo(PH.sdplus, 1 - swap, kb(56), 'STREAM DECK+') + photo(PH.d200h, swap, kb(63.6), 'ULANZI D200H');
  const ko = prog(t, 57.0, 0.7);
  s += `<g opacity="${ko.toFixed(3)}">${text(1210, 330, 'ON THE KEYS', 16, C.kelp, { mono: true, ls: 3 })}
    ${deckKeys(T, 1210, 360, 148, 22)}
    ${text(1210, 590, L.c7[1], 30, C.tide, { bold: true })}
    ${text(1210, 632, L.c7[2], 22, C.sub)}</g>`;
  return `<g opacity="${o.toFixed(3)}">${s}</g>`;
}

function sceneEnd(t0) {
  const t = t0 - SHIFT;
  const o = prog(t, 68.0, 0.9);
  if (o <= 0) return '';
  const z = lerp(1.08, 1.0, eout(prog(t, 68, 8)));
  return `<g opacity="${o.toFixed(3)}"><image href="${IMG.aquarium}" x="${W / 2 - (W * z) / 2}" y="${H / 2 - (H * z) / 2}" width="${W * z}" height="${H * z}" preserveAspectRatio="xMidYMid slice"/>
    <rect width="${W}" height="${H}" fill="${C.ink}" opacity="0.74"/>
    <image href="${IMG.icon}" x="${W / 2 - 80}" y="250" width="160" height="160"/>
    ${text(W / 2, 520, 'AgentDeck', 88, C.tide, { bold: true, anchor: 'middle' })}
    ${text(W / 2, 584, L.end[0], 32, C.hud, { anchor: 'middle' })}
    ${text(W / 2, 680, L.end[1], 24, C.kelp, { mono: true, anchor: 'middle', ls: 2 })}
    ${text(W / 2, 730, 'puritysb.github.io/AgentDeck', 26, C.sub, { anchor: 'middle' })}</g>`;
}

// resvg panics on an opacity layer whose element lies wholly off-canvas (a
// zoomed laptop pushes most of the desktop out of frame). Shapes carry their
// transparency as fill/stroke opacity instead, which needs no layer.
function shapeOpacity(svg) {
  return svg.replace(/<(rect|path|circle|line)\b([^>]*?)\sopacity="([^"]+)"([^>]*)\/>/g, (m, tag, a, o, b) => {
    const attrs = a + b;
    const stroke = /stroke="(?!none)/.test(attrs), fill = !/fill="none"/.test(attrs) && tag !== 'line';
    const fo = fill && !/fill-opacity=/.test(attrs), so = stroke && !/stroke-opacity=/.test(attrs);
    if ((fill && !fo) || (stroke && !so)) return m; // already explicit; leave as drawn
    return `<${tag}${a}${fo ? ` fill-opacity="${o}"` : ''}${so ? ` stroke-opacity="${o}"` : ''}${b}/>`;
  });
}
function frame(t) {
  uid = 0;
  const body = [
    bg(),
    t < 39 ? sceneMac(t) : '',
    sceneStates(t), sceneSurfaces(t), sceneDeck(t), sceneEnd(t),
    caption(t, 5.6, 8.4, 'c1'), caption(t, 8.9, 14.6, 'c2'), caption(t, 15.4, 19.4, 'c3'),
    caption(t, 20.8, 27.2, 'c4'), caption(t, 27.8, 33.6, 'c5'),
    caption(t, 44.6 + SHIFT, 56.0 + SHIFT, 'c6'),
    badge(t, 5.0, 44.0 + SHIFT),   // the photographs that follow are real devices, not the example feed
  ].join('');
  const fade = Math.min(prog(t, 0, 0.6), 1 - prog(t, DUR - 0.9, 0.9));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${shapeOpacity(body)}<rect width="${W}" height="${H}" fill="${C.ink}" opacity="${(1 - fade).toFixed(3)}"/></svg>`;
}

const opts = { fitTo: { mode: 'width', value: W }, font: { fontFiles, loadSystemFonts: false, defaultFontFamily: SANS } };
if (process.env.DUMP) { writeFileSync(`${HERE}/out/dump.svg`, frame(Number(process.env.DUMP))); process.exit(0); }
if (STILLS) {
  for (const t of STILLS) writeFileSync(`${HERE}/out/still-${LOCALE}-${t}.png`, new Resvg(frame(t), opts).render().asPng());
  process.exit(0);
}
const from = Math.round(Number(FROM) * FPS), to = Math.round(Number(TO) * FPS);
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', OUT], { stdio: ['pipe', 'inherit', 'inherit'] });
for (let f = from; f < to; f++) {
  const img = new Resvg(frame(f / FPS), opts).render();
  if (!ff.stdin.write(Buffer.from(img.pixels))) await new Promise((r) => ff.stdin.once('drain', r));
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
