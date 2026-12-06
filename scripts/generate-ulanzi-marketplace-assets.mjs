#!/usr/bin/env node

// Ulanzi Studio Marketplace media, per the asset requirements stated in the
// upload form at https://ugc.ulanzistudio.com (작품 업로드):
//
//   - Cover image  — REQUIRED, 1:1 for plugins (the form advertises 2:1 until it
//                    recognises the main file as a plugin, then flips the rule)
//   - Banner 01    — REQUIRED, 3:2   (detail-page carousel + featured slots)
//   - Banner 02/03 — optional, 3:2
//   - Main file    — .zip, max 50 MB per file
//
// RESOLUTION RULE: every raster source is DOWNscaled, never up. The earlier
// banner-01 composed docs/media/d200h-app.png (964x590) at 1020px — a 1.06x
// upscale that also filled only 53% of the 1920 canvas, so it read as the soft
// one in the carousel. The deck face is now rendered from the canonical
// renderers instead of screenshotted, which removes the ceiling entirely: the
// slots are viewBox SVG, so they rasterise crisp at any size (also DESIGN.md R7
// — real renderer output, never hand-drawn application UI). The device shell
// follows the D200H's physical 5 + 5 + 3 keys and wide clock widget instead of
// presenting the simulator's generic 5x3 grid as hardware.

import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { buildSessionDeck } from '../shared/dist/d200h-layout.js';

const root = resolve(import.meta.dirname, '..');
// One folder per plugin release, named from the version being shipped.
const pluginVersion = JSON.parse(await readFile(resolve(root, 'plugin-ulanzi/package.json'), 'utf8')).version;
const out = resolve(root, `marketplace/ulanzi/${pluginVersion}`);
const media = resolve(root, 'docs/media');
const brand = resolve(root, 'design/brand');

// design/tokens.css — ink-900 canvas, tide-50 type, kelp-300 accent.
const INK_900 = '#0e1f1f';
const INK_800 = '#15302f';
const TIDE_50 = '#f5f3ec';
const KELP_300 = '#6fb6a8';

await mkdir(out, { recursive: true });

const FONT = 'IBM Plex Sans, -apple-system, BlinkMacSystemFont, sans-serif';
const svg = (s) => Buffer.from(s);

/** Ink-tide backdrop with a soft radial lift behind the subject. */
const backdrop = (w, h, cx = 0.5, cy = 0.55, r = 0.72) =>
  svg(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    <defs><radialGradient id="lift" cx="${cx}" cy="${cy}" r="${r}">
      <stop offset="0" stop-color="${INK_800}"/><stop offset="1" stop-color="${INK_900}"/>
    </radialGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#lift)"/>
  </svg>`);

// ---------------------------------------------------------------- deck render
// A representative live deck: one agent working, one waiting on the user, two
// idle, plus the pinned 5H/7D quota gauges on the bottom-left strip. Mirrors the
// fixture shape used by scripts/render-device-previews.mjs.
// Ten sessions fill every key the usage strip leaves free — one page, no MORE
// key — and the set spans all six agents the plugin renders, so the marks row
// below the deck and the deck itself describe the same product.
const SESSIONS = [
  { id: 's01', alive: true, agentType: 'openclaw', state: 'idle', projectName: 'gateway', modelName: 'OPENCLAW' },
  { id: 's02', alive: true, agentType: 'claude-code', state: 'processing', projectName: 'AgentDeck', modelName: 'opus-4' },
  { id: 's03', alive: true, agentType: 'claude-code', state: 'awaiting_permission', projectName: 'shared', modelName: 'opus-4' },
  { id: 's04', alive: true, agentType: 'codex-cli', state: 'processing', projectName: 'bridge', modelName: 'gpt-5-codex' },
  { id: 's05', alive: true, agentType: 'codex-cli', state: 'idle', projectName: 'plugin', modelName: 'gpt-5-codex' },
  { id: 's06', alive: true, agentType: 'opencode', state: 'processing', projectName: 'esp32', modelName: 'opencode' },
  { id: 's07', alive: true, agentType: 'antigravity', state: 'idle', projectName: 'android', modelName: 'gemini' },
  { id: 's08', alive: true, agentType: 'antigravity', state: 'processing', projectName: 'docs', modelName: 'gemini' },
  { id: 's09', alive: true, agentType: 'kiro-cli', state: 'awaiting_option', projectName: 'apple', modelName: 'kiro' },
  { id: 's10', alive: true, agentType: 'kiro-cli', state: 'idle', projectName: 'setup', modelName: 'kiro' },
];

// parseState reads the quota fields off the event ROOT, not a nested `usage`
// object — nesting them silently yielded zero tiles and three blank keys.
const STATE_EVENT = {
  state: 'processing',
  agentType: 'claude-code',
  sessions: SESSIONS,
  allSessions: SESSIONS,
  fiveHourPercent: 46,
  sevenDayPercent: 72,
  fiveHourResetsAt: new Date(Date.now() + 2.3 * 3_600_000).toISOString(),
  sevenDayResetsAt: new Date(Date.now() + 53 * 3_600_000).toISOString(),
  codexRateLimits: {
    primary: { usedPercent: 38, windowMinutes: 300 },
    secondary: { usedPercent: 64, windowMinutes: 10080 },
  },
};

/**
 * An accurate D200H face as a single PNG, rasterised at `key` px per square
 * slot. The upper rows contain five keys each; the bottom row contains three
 * AgentDeck keys followed by the device-owned wide clock widget.
 * `density` is scaled off the slots' intrinsic 144px viewBox so the vector art
 * is rendered at target size rather than resampled up from 144.
 */
async function deckFace(key, gap, pad, openSessionId) {
  const positions = [];
  for (let r = 0; r < 2; r++) for (let c = 0; c < 5; c++) positions.push(`${c}_${r}`);
  for (let c = 0; c < 3; c++) positions.push(`${c}_2`);
  const deck = buildSessionDeck(STATE_EVENT, { mode: openSessionId ? 'detail' : 'list', openSessionId, showUsage: true, animFrame: 0 }, positions);

  const labelH = Math.round(key * 0.22);
  const W = 5 * key + 4 * gap + 2 * pad;
  const H = labelH + 3 * key + 2 * gap + 2 * pad;
  const density = Math.round(72 * (key / 144));

  const body = svg(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${W}" height="${H}" rx="${Math.round(pad * 0.9)}" fill="#0a1616"
          stroke="${KELP_300}" stroke-opacity="0.22" stroke-width="2"/>
    <text x="${W / 2}" y="${pad + Math.round(labelH * 0.55)}" fill="${TIDE_50}"
          font-family="${FONT}" font-size="${Math.round(key * 0.12)}" font-weight="700"
          letter-spacing="${Math.max(1, Math.round(key * 0.012))}" text-anchor="middle" opacity="0.78">U·STUDIO</text>
  </svg>`);

  const tiles = [];
  for (const [pos, cell] of deck) {
    const [c, r] = pos.split('_').map(Number);
    tiles.push({
      input: await sharp(Buffer.from(cell.svg), { density })
        .resize(key, key)
        .png()
        .toBuffer(),
      left: pad + c * (key + gap),
      top: pad + labelH + r * (key + gap),
    });
  }

  const clockW = 2 * key + gap;
  const clock = svg(`<svg width="${clockW}" height="${key}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${clockW}" height="${key}" rx="${Math.round(key * 0.09)}" fill="#050909"
          stroke="#334746" stroke-width="${Math.max(2, Math.round(key * 0.012))}"/>
    <text x="${clockW * 0.47}" y="${key * 0.66}" fill="${TIDE_50}" font-family="${FONT}"
          font-size="${Math.round(key * 0.42)}" font-weight="500" text-anchor="middle">02:12</text>
    <text x="${clockW * 0.83}" y="${key * 0.66}" fill="${TIDE_50}" font-family="${FONT}"
          font-size="${Math.round(key * 0.12)}" font-weight="600">PM</text>
  </svg>`);
  tiles.push({
    input: clock,
    left: pad + 3 * (key + gap),
    top: pad + labelH + 2 * (key + gap),
  });
  return { buf: await sharp(body).composite(tiles).png().toBuffer(), W, H };
}

/**
 * Upstream agent marks (DESIGN.md R6 — never redrawn, only recoloured).
 * Every mark paints with `fill="currentColor"`, which resolves to BLACK when the
 * SVG is rasterised standalone — invisible on the ink canvas. Setting `color` on
 * the root element is the intended way to tint them; opencode's own #3a3a3a
 * would be just as invisible here, so the row is monochrome tide instead.
 */
async function agentMarks(size, gap) {
  const names = ['claudecode', 'codex', 'opencode', 'openclaw', 'kiro', 'antigravity'];
  const marks = [];
  for (const n of names) {
    const raw = await readFile(resolve(brand, `${n}.svg`), 'utf8');
    const tinted = raw.replace(/<svg\b/, `<svg color="${TIDE_50}"`);
    marks.push(await sharp(Buffer.from(tinted), { density: 300 })
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png().toBuffer());
  }
  const W = names.length * size + (names.length - 1) * gap;
  const row = await sharp({ create: { width: W, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(marks.map((input, i) => ({ input, left: i * (size + gap), top: 0 })))
    .png().toBuffer();
  return { buf: row, W, H: size };
}

// ------------------------------------------------------- cover square (1:1)
// Composed from three canonical sources rather than one photo: the brand mark,
// a live deck face straight out of the renderers, and the upstream agent marks.
{
  const S = 1024;
  const deck = await deckFace(132, 10, 24);
  const marks = await agentMarks(46, 44);
  const deckX = Math.round((S - deck.W) / 2);
  const deckY = 366;

  const icon = await sharp(resolve(brand, 'agentdeck-icon.png')).resize(112, 112).png().toBuffer();

  const text = svg(`<svg width="${S}" height="${S}" xmlns="http://www.w3.org/2000/svg">
    <text x="${S / 2}" y="256" fill="${TIDE_50}" font-family="${FONT}" font-size="82" font-weight="700" text-anchor="middle">AgentDeck</text>
    <text x="${S / 2}" y="312" fill="${KELP_300}" font-family="${FONT}" font-size="30" font-weight="500" text-anchor="middle">Live session keys for Ulanzi Studio</text>
  </svg>`);

  await sharp(backdrop(S, S, 0.5, 0.58, 0.75))
    .composite([
      { input: icon, left: Math.round((S - 112) / 2), top: 78 },
      { input: text },
      { input: deck.buf, left: deckX, top: deckY },
      { input: marks.buf, left: Math.round((S - marks.W) / 2), top: deckY + deck.H + 42 },
    ])
    .jpeg({ quality: 92, mozjpeg: true })
    .toFile(resolve(out, 'cover-1024x1024.jpg'));
  console.log(`cover     deck ${deck.W}x${deck.H} @132px/key (vector, no upscale)`);
}


// Keep the entire control surface visible, even on the detail page.
const W = 1920;
const H = 1280;
async function banner(file, title, subtitle, openSessionId) {
  const deck = await deckFace(250, 15, 36, openSessionId);
  const text = svg(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    <text x="960" y="139" fill="${TIDE_50}" font-family="${FONT}" font-size="80" font-weight="700" text-anchor="middle">${title}</text>
    <text x="960" y="223" fill="${KELP_300}" font-family="${FONT}" font-size="46" text-anchor="middle">${subtitle}</text>
  </svg>`);
  await sharp(backdrop(W, H))
    .composite([{ input: deck.buf, left: Math.round((W - deck.W) / 2), top: 295 }, { input: text }])
    .jpeg({ quality: 94, mozjpeg: true }).toFile(resolve(out, file));
}

await banner('banner-01-sessions.jpg', 'Which session needs you?',
  'Find the waiting project on your D200H and press its key.');
await banner('banner-02-openclaw.jpg', 'Talk to OpenClaw',
  'Hold VOICE to speak on Mac. Press GATEWAY to open the dashboard.', 's01');

const photo = await sharp(resolve(root, 'marketplace/references/2026-12-05-deck-controls/d200h-desk.jpg'))
  .resize({ height: H }).png().toBuffer();
const label = svg(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <g x="0" font-family="${FONT}">
    <text x="80" y="470" fill="${KELP_300}" font-size="42" font-weight="600">ULANZI D200H</text>
    <text x="76" y="604" fill="${TIDE_50}" font-size="88" font-weight="700">OpenClaw</text>
    <text x="76" y="704" fill="${TIDE_50}" font-size="88" font-weight="700">on your desk</text>
    <text x="80" y="818" fill="${KELP_300}" font-size="42">Press BACK to return</text>
    <text x="80" y="875" fill="${KELP_300}" font-size="42">to your sessions.</text>
  </g>
</svg>`);
await sharp(backdrop(W, H)).composite([{ input: photo, gravity: 'east' }, { input: label }])
  .jpeg({ quality: 94, mozjpeg: true }).toFile(resolve(out, 'banner-03-desk.jpg'));
