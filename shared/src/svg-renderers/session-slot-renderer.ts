import { Ink, UI } from '../design-tokens.js';
import { isPersonalSession, PERSONAL_SESSION_NAMES } from '../external-tasks.js';
import { backgroundCompact } from '../background-work-presentation.js';
import { trimCharacters } from '../text-scanning.js';
import { ciWaitDetail } from '../ci-wait.js';
/**
 * Session slot button SVG renderer for v4 dynamic layout.
 *
 * 144x144 canvas matching Stream Deck key images. Buttons carry their own
 * iconography; Stream Deck titles are treated as optional metadata only.
 */
import type { AgentType } from '../adapter.js';
import type { SessionInfo } from '../protocol.js';
import type { PromptOption } from '../states.js';
import { State } from '../states.js';
import { sessionStateWords } from '../session-state-presentation.js';
import { stateColor } from '../state-colors.js';
import { PASSIVE_OFFLINE_LABEL, OPEN_AGENTDECK_LABEL } from '../connection-status.js';
import { agentLogoIcon, openClawCreatureIcon } from './agent-logos.js';
import { wrapTextByWidth, sliceByPx, escSvgText, measureTextWidth } from './text-utils.js';
import { DEVICE_CONTROLLER_RULES } from '../device-controller.js';

const SIZE = DEVICE_CONTROLLER_RULES.key.canvas;
const BORDER_PERIMETER = 512;

/**
 * Dash travel per `animFrame` unit, shared by EVERY orbiting border on a session
 * slot (the processing state border and the focused-session ring).
 *
 * The single speed is a hard requirement, not a style choice: a surface that
 * pre-bakes the animation into a looping GIF (the D200H / Ulanzi plugin) can only
 * close the loop when every animated element returns to its starting phase at the
 * same frame. Dash phase repeats with period BORDER_PERIMETER, so a ring of speed
 * `v` closes after BORDER_PERIMETER / v units — two different speeds only agree
 * again at their common multiple, which for the old 22/16 pair was 256 units (11
 * dash cycles: far too much travel to sample at a watchable frame count). Keep
 * these in lockstep; if a future ring needs a different tempo it must be an
 * INTEGER multiple of this speed, or the GIF surfaces get a visible jump on wrap.
 */
const ORBIT_SPEED_PX = 22;

/**
 * `animFrame` units in one full animation cycle — after this span every orbiting
 * dash and every pulse is back at its starting value. A pre-baked loop (GIF) MUST
 * span exactly this, sampled at N even steps of `SESSION_SLOT_ANIM_CYCLE / N`.
 * Live tickers (Stream Deck) just keep incrementing and can ignore it.
 */
export const SESSION_SLOT_ANIM_CYCLE = BORDER_PERIMETER / ORBIT_SPEED_PX;

/**
 * Angular frequency of the opacity pulses (processing glow, awaiting breath),
 * chosen so `|sin(PULSE_OMEGA * animFrame)|` runs one full 0→1→0 breath across
 * exactly one `SESSION_SLOT_ANIM_CYCLE` and therefore lands back on 0 at the loop
 * seam. The previous hand-picked 0.12 / 0.14 were close to this value but not
 * commensurate with the cycle, so a baked loop snapped from a lit border back to
 * a dark one on every wrap.
 */
const PULSE_OMEGA = Math.PI / SESSION_SLOT_ANIM_CYCLE;

export type DisconnectedSlotKind = 'open-app' | 'empty';

export type ClusterQuadrant = 'tl' | 'tr' | 'bl' | 'br';

export interface DisconnectedSlotConfig {
  kind: DisconnectedSlotKind;
  label?: string;
  subtitle?: string;
  detail?: string;
  /**
   * When set, render the matching 144×144 quadrant of a 288×288 cluster
   * hero — used by even×even decks (SD+, SD XL) so the OFFLINE card sits
   * on the geometric center 2×2 of the keypad instead of one off-center key.
   */
  quadrant?: ClusterQuadrant;
  col?: number;
  row?: number;
  cols?: number;
  rows?: number;
}

export type StatusIconKind =
  | 'hub'
  | 'no-session'
  | 'agentdeck'
  | 'tool'
  | 'model'
  | 'mode'
  | 'ready'
  | 'activity'
  | 'open-app'
  | 'retry'
  | 'offline'
  | 'back'
  | 'more'
  | 'esc'
  | 'stop'
  | 'play'
  | 'review'
  | 'commit'
  | 'clear'
  | 'gateway'
  | 'status'
  | 'allow'
  | 'deny'
  | 'diff'
  | 'option';

export type StatusCardTone =
  | 'ready'
  | 'idle'
  | 'info'
  | 'warning'
  | 'danger'
  | 'muted'
  | 'agent'
  | 'action'
  | 'brand'
  | 'purple';

export interface StatusCardConfig {
  icon: StatusIconKind;
  label: string;
  subtitle?: string;
  detail?: string;
  tone?: StatusCardTone;
}

// Shared sanitizer: strips ANSI/control chars before entity-escaping (a raw
// control char in interpolated text makes resvg reject the entire SVG).
const escXml = escSvgText;

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '\u2026';
}

/**
 * Fit an approval/permission question onto a narrow key.
 *
 * A head-cut is the WORST cut for this string class. Every one of these
 * questions is a shell command, and a command puts its verb first and its
 * object last \u2014 so `slice(0, 18)` keeps the part that is the same for every
 * request and drops the only part that differs. Measured on real traffic
 * (2026-08-23): `sed -n '20,35p' ~/github/OpenClaw/yt_dubber/config.py` rendered
 * as `sed -n '20,35p' ~\u2026` and a 164-char compound command rendered as
 * `sed -n '1,60p' ~/\u2026`. Both cut at exactly the byte where the path begins, so
 * the deck could not say WHICH file was being read, and 7 of 8 approvals went
 * unanswered.
 *
 * So keep the verb and the object and drop the middle: `sed \u2026 config.py`. The
 * fallbacks descend by how much still fits \u2014 object alone, then a plain head
 * cut \u2014 and a string that already fits is returned untouched, because the
 * elision is a cost and must only be paid when it buys something.
 *
 * Pure and exported so the deck key, the D200H hero cell and their Swift/Kotlin
 * mirrors cannot each invent their own answer.
 */
/**
 * The one supporting line a narrow surface has room for, taken off
 * `SessionInfo.questionDetail` (which is ordered most-decisive-first, so the
 * head is the reason approval was demanded).
 *
 * Strips a leading `Warning:` / `Error:` label because the surface already says
 * that: these lines land on an amber `tone: 'warning'` card whose detail slot is
 * 22 characters, so the label spent 9 of them — 40% of the budget — restating
 * the colour. `Warning: strict inlin…` becomes `strict inline-eval mo…`.
 *
 * Exported so the deck key, the D200H hero cell and the Swift preview mirror
 * cannot each strip differently.
 */
export function approvalReasonHead(detail: string | undefined | null): string | undefined {
  const head = (detail ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!head) return undefined;
  return head.replace(/^(warning|error|note)\s*:\s*/i, '') || undefined;
}

export function summarizeQuestionForKey(question: string, max: number): string {
  const flat = (question || '').replace(/\s+/g, ' ').trim();
  if (max <= 1) return flat.slice(0, Math.max(0, max));
  if (flat.length <= max) return flat;

  const tokens = flat.split(' ');
  const verb = tokens[0] ?? '';
  // The object is the last token that looks like a path or a filename. Options
  // (`-n`), quoted ranges (`'20,35p'`) and shell operators are not objects, so
  // they are skipped rather than being allowed to win by position alone.
  //
  // Scanned FORWARD, not backward: the verb kept above is `tokens[0]`, so the
  // object rendered beside it must be that verb's own object. A compound
  // command (`sed … config.py; echo …; grep … serve.py | head`) ends on a later
  // stage's file, and `sed … serve.py` names a pair that never appeared
  // together — a wrong reading, not a partial one.
  let object = '';
  for (let i = 1; i < tokens.length; i += 1) {
    const t = trimCharacters(tokens[i], '"\'`(', '"\'`);|&');
    if (!t || t.startsWith('-')) continue;
    if (t.includes('/') || /\.[A-Za-z0-9]{1,6}$/.test(t)) {
      object = t.slice(t.lastIndexOf('/') + 1);
      break;
    }
  }

  if (object && object.length <= max) {
    const joined = `${verb} \u2026 ${object}`;
    if (verb && joined.length <= max) return joined;
    return object;
  }
  return truncate(flat, max);
}

/**
 * Accent colour for a session slot — the IDLE label and the drifting particles.
 *
 * Deliberately NOT `agentBrandColor`: these are the brand hues lightened for
 * legibility on an unlit key, which is why the Swift preview mirror carries the
 * same pairs rather than reading StateColors.
 *
 * **The default is a neutral slate, and that polarity is the point.** This was
 * written as a chain ending in OpenCode's cream, so every agent the build had
 * never heard of — Kiro included — wore OpenCode's colour on the hardware while
 * the Swift preview (which had already been given a neutral default) showed it
 * correctly. An unknown agent must read as "some agent", never as a specific
 * other one.
 */
export function agentSlotAccent(agentType: string | undefined | null): string {
  switch (agentType) {
    case 'claude-code':               return '#D97757';
    case 'codex-cli':
    case 'codex-app':                 return '#8BA4FF';
    case 'openclaw':                  return '#FF6B6B';
    case 'kiro-cli':
    case 'kiro-ide':                  return '#A78BFA';
    case 'opencode':                  return '#F1ECEC';
    case 'antigravity':               return '#9AA0A6';
    case 'hermes':                    return '#FFFFFF';
    default:                          return '#B8BEC8';
  }
}

/** Session-name fit on a 144-unit key. The width estimate is 0.55 em per Latin
 *  character, so 97 units is 11 characters at 16 px. */
export const SESSION_NAME_MAX_CHARS = 13;
export const SESSION_NAME_FULL_SIZE_PX = 97;

function wrapSessionName(name: string, maxChars: number, maxLines = 4): string[] {
  if (name.length <= maxChars) return [name];
  const lines: string[] = [];
  let remaining = name.trim();
  while (remaining.length > maxChars && lines.length < maxLines - 1) {
    const breakpoints: number[] = [];
    for (let i = 1; i < remaining.length; i += 1) {
      if (remaining[i] === ' ' || (/[A-Z]/.test(remaining[i]) && /[a-z0-9]/.test(remaining[i - 1]))) {
        breakpoints.push(i);
      }
    }
    const split = breakpoints.filter(index => index <= maxChars).pop() ?? maxChars;
    lines.push(remaining.slice(0, split).trimEnd());
    remaining = remaining.slice(split).trimStart();
  }
  lines.push(remaining.length <= maxChars
    ? remaining
    : `${remaining.slice(0, maxChars - 1).trimEnd()}…`);
  return lines;
}

/**
 * Compact, readable model strings for narrow surfaces (StreamDeck 144\u00d7144 keys).
 * - claude-sonnet-4-6              \u2192 "sonnet 4.6"
 * - claude-opus-4-7                \u2192 "opus 4.7"
 * - claude-haiku-4-5-20251001      \u2192 "haiku 4.5"   (date suffix dropped)
 * - gpt-5-codex / gpt-5 / others   \u2192 unchanged (caller still truncates if needed)
 */
export function aliasModelName(name: string): string {
  const claude = /^claude-([a-z]+)-(\d+)-(\d+)(?:-\d+)?$/i.exec(name);
  if (claude) return `${claude[1].toLowerCase()} ${claude[2]}.${claude[3]}`;
  return name;
}

function stateLabel(state?: string, agentType?: AgentType): string {
  if (!state) return PASSIVE_OFFLINE_LABEL;
  if (agentType === 'openclaw') {
    if (state === 'idle') return 'STANDBY';
    if (state === 'processing') return 'ROUTING';
  }
  switch (state) {
    case 'idle': return 'IDLE';
    case 'processing': return 'WORKING';
    case 'awaiting_option':
    case 'awaiting_permission':
    case 'awaiting_diff':
      return 'AWAITING';
    default: return state.toUpperCase();
  }
}

export function formatModelEffort(modelName?: string, effortLevel?: string, maxLen = 14): string {
  if (!modelName) return '';
  const aliased = aliasModelName(modelName);
  // Effort levels and their defaults differ per agent and per model (#463), so
  // every reported level is shown — only the literal word 'default' (= no
  // explicit level) is omitted.
  const showEffort = effortLevel && effortLevel !== 'default';
  if (!showEffort) return truncate(aliased, maxLen);
  const combined = `${aliased} · ${effortLevel}`;
  if (combined.length <= maxLen) return combined;
  const effortSuffix = ` · ${effortLevel}`;
  const modelBudget = Math.max(4, maxLen - effortSuffix.length);
  return truncate(aliased, modelBudget) + effortSuffix;
}

function toneColors(tone: StatusCardTone = 'info') {
  switch (tone) {
    case 'ready':
      return { bg: '#06160d', panel: '#12331f', icon: '#86efac', accent: '#22c55e', text: '#dcfce7', sub: '#86efac' };
    case 'idle':
      return { bg: '#0b1320', panel: '#172033', icon: '#93c5fd', accent: '#60a5fa', text: '#dbeafe', sub: '#93c5fd' };
    case 'warning':
      return { bg: '#17110a', panel: '#2a1b0c', icon: '#fbbf24', accent: '#f59e0b', text: '#fde68a', sub: '#fbbf24' };
    case 'danger':
      return { bg: '#1c0c0c', panel: '#341312', icon: '#fca5a5', accent: '#ef4444', text: '#fee2e2', sub: '#fca5a5' };
    case 'muted':
      return { bg: '#0a0a0c', panel: '#17171a', icon: '#a1a1aa', accent: '#52525b', text: '#e4e4e7', sub: '#a1a1aa' };
    case 'agent':
      return { bg: '#141016', panel: '#241a2b', icon: '#f0abfc', accent: '#c084fc', text: '#fae8ff', sub: '#d8b4fe' };
    case 'action':
      return { bg: '#07170f', panel: '#12331f', icon: '#bbf7d0', accent: '#22c55e', text: '#dcfce7', sub: '#86efac' };
    case 'brand':
      // Aquarium-tide OFFLINE tone — matches the dark-scrim + cyan AgentDeck mark
      // the macOS/iOS/Android connection overlays and the ESP32 splash draw.
      return { bg: '#071a1e', panel: '#0e2e33', icon: '#3ED6E8', accent: '#3ED6E8', text: '#e6f7fa', sub: '#7fb2bc' };
    case 'purple':
      return { bg: '#120d1d', panel: '#24163a', icon: '#d8b4fe', accent: '#a78bfa', text: '#f3e8ff', sub: '#d8b4fe' };
    case 'info':
    default:
      return { bg: '#0b1626', panel: '#12223a', icon: '#bfdbfe', accent: '#60a5fa', text: '#dbeafe', sub: '#93c5fd' };
  }
}

function orbitOffset(animFrame: number, speedPx: number, phasePx = 0): number {
  return -((animFrame * speedPx + phasePx) % BORDER_PERIMETER);
}

function renderOrbitingRect(params: {
  x: number; y: number; width: number; height: number; rx: number; color: string; animFrame: number;
  speedPx?: number; phasePx?: number; dashPx?: number; gapPx?: number;
  railOpacity?: number; glowOpacity?: number; coreOpacity?: number;
  railWidth?: number; glowWidth?: number; coreWidth?: number; filterId?: string;
}): string {
  const {
    x, y, width, height, rx, color, animFrame,
    speedPx = 18, phasePx = 0, dashPx = 80, gapPx = BORDER_PERIMETER - dashPx,
    railOpacity = 0.18, glowOpacity = 0.58, coreOpacity = 0.96,
    railWidth = 1.2, glowWidth = 4.8, coreWidth = 2.2, filterId,
  } = params;
  const dashOffset = orbitOffset(animFrame, speedPx, phasePx);
  const filterAttr = filterId ? ` filter="url(#${filterId})"` : '';
  const common = `x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="none" stroke="${color}" stroke-linecap="round" stroke-linejoin="round"`;
  return [
    `<rect ${common} stroke-width="${railWidth}" opacity="${railOpacity.toFixed(2)}"/>`,
    `<rect ${common} stroke-width="${glowWidth}" stroke-dasharray="${dashPx} ${gapPx}" stroke-dashoffset="${dashOffset}" opacity="${glowOpacity.toFixed(2)}"${filterAttr}/>`,
    `<rect ${common} stroke-width="${coreWidth}" stroke-dasharray="${dashPx} ${gapPx}" stroke-dashoffset="${dashOffset}" opacity="${coreOpacity.toFixed(2)}"/>`,
  ].join('');
}

/**
 * AgentDeck product mark — the aquarium dome over a hardware deck (glass dome +
 * waterline + highlight + rounded deck base + three keys + two bubbles). Ported
 * unit-for-unit (0..24 space) from the SwiftUI `AgentDeckLogo` / Compose
 * `AgentDeckMark` so the Stream Deck / D200H offline hero shows the SAME brand
 * mark that the macOS/iOS/Android connection overlays and the ESP32 splash draw.
 * Centered on (x,y); `size` is the mark's width in px. `color` draws the dome/deck
 * strokes + keys; `accent` tints the waterline + bubbles.
 */
export function renderAgentDeckMark(x: number, y: number, size: number, color: string, accent = color): string {
  const u = size / 24; // unit-space (0..24) → px
  const ax = (p: number) => +(x + (p - 12) * u).toFixed(2);
  const ay = (p: number) => +(y + (p - 12) * u).toFixed(2);
  const w = (n: number) => +(n * u).toFixed(2);
  const cap = 'stroke-linecap="round" stroke-linejoin="round" fill="none"';
  return [
    // glass dome
    `<path d="M${ax(4.7)} ${ay(12.8)} C${ax(5.3)} ${ay(4.9)} ${ax(18.7)} ${ay(4.9)} ${ax(19.3)} ${ay(12.8)}" stroke="${color}" stroke-width="${w(1.6)}" ${cap}/>`,
    // waterline
    `<path d="M${ax(6.1)} ${ay(11.2)} C${ax(8.8)} ${ay(12.5)} ${ax(15.2)} ${ay(12.5)} ${ax(17.9)} ${ay(11.2)}" stroke="${accent}" stroke-width="${w(1.15)}" opacity="0.6" ${cap}/>`,
    // dome highlight
    `<path d="M${ax(8.0)} ${ay(7.7)} C${ax(10.0)} ${ay(5.7)} ${ax(13.2)} ${ay(5.4)} ${ax(15.8)} ${ay(6.1)}" stroke="${color}" stroke-width="${w(0.9)}" opacity="0.34" ${cap}/>`,
    // deck base
    `<rect x="${ax(3.4)}" y="${ay(12.2)}" width="${w(17.2)}" height="${w(7.8)}" rx="${w(2.2)}" stroke="${color}" stroke-width="${w(1.6)}" opacity="0.88" fill="none"/>`,
    // three deck keys
    `<rect x="${ax(6.5)}" y="${ay(15.4)}" width="${w(3.1)}" height="${w(2.0)}" rx="${w(1.0)}" fill="${color}" opacity="0.70"/>`,
    `<rect x="${ax(10.4)}" y="${ay(15.4)}" width="${w(3.1)}" height="${w(2.0)}" rx="${w(1.0)}" fill="${color}" opacity="0.92"/>`,
    `<rect x="${ax(14.3)}" y="${ay(15.4)}" width="${w(3.1)}" height="${w(2.0)}" rx="${w(1.0)}" fill="${color}" opacity="0.70"/>`,
    // interior bubbles
    `<circle cx="${ax(9.6)}" cy="${ay(9.0)}" r="${w(0.95)}" fill="${accent}" opacity="0.62"/>`,
    `<circle cx="${ax(14.8)}" cy="${ay(8.2)}" r="${w(0.6)}" fill="${accent}" opacity="0.42"/>`,
  ].join('');
}

/**
 * Small-size reduction of {@link renderAgentDeckMark}.
 *
 * The full mark carries a waterline, a dome highlight and interior bubbles at
 * 0.34–0.62 opacity. Those read at 72px+ but collapse into a grey blob by 20px,
 * which is the size Stream Deck draws action-list icons at. This keeps the
 * mark's three identifying features — dome arc, deck body, three keys — at full
 * opacity and drops everything that cannot survive the downsample.
 *
 * Keep the two in sync: if the mark's silhouette changes, change this too.
 */
export function renderAgentDeckMarkCompact(x: number, y: number, size: number, color: string): string {
  const u = size / 24;
  const ax = (p: number) => +(x + (p - 12) * u).toFixed(2);
  const ay = (p: number) => +(y + (p - 12) * u).toFixed(2);
  const w = (n: number) => +(n * u).toFixed(2);
  const cap = 'stroke-linecap="round" stroke-linejoin="round" fill="none"';
  const key = (kx: number) =>
    `<rect x="${ax(kx)}" y="${ay(14.6)}" width="${w(3.4)}" height="${w(2.4)}" rx="${w(1.2)}" fill="${color}"/>`;
  return [
    // dome arc, seated on the deck lip
    `<path d="M${ax(4.6)} ${ay(11.6)} C${ax(5.3)} ${ay(3.9)} ${ax(18.7)} ${ay(3.9)} ${ax(19.4)} ${ay(11.6)}" stroke="${color}" stroke-width="${w(1.7)}" ${cap}/>`,
    // deck body
    `<rect x="${ax(3.2)}" y="${ay(11.6)}" width="${w(17.6)}" height="${w(8.6)}" rx="${w(2.3)}" stroke="${color}" stroke-width="${w(1.7)}" fill="none"/>`,
    key(6.0), key(10.3), key(14.6),
  ].join('');
}

const AGENTDECK_MARK_SIZE = 54;

function renderGlyphIcon(kind: StatusIconKind, color: string, accent: string, x = 72, y = 43, scale = 1): string {
  const s = scale;
  const sx = (n: number) => x + n * s;
  const sy = (n: number) => y + n * s;
  const common = `stroke="${color}" stroke-linecap="round" stroke-linejoin="round"`;
  const accentStroke = `stroke="${accent}" stroke-linecap="round" stroke-linejoin="round"`;

  switch (kind) {
    case 'hub':
      return [
        `<circle cx="${x}" cy="${y}" r="${9 * s}" fill="${accent}" opacity="0.18" stroke="${color}" stroke-width="${2.4 * s}"/>`,
        `<circle cx="${sx(-24)}" cy="${sy(17)}" r="${5 * s}" fill="${color}" opacity="0.9"/>`,
        `<circle cx="${sx(24)}" cy="${sy(17)}" r="${5 * s}" fill="${color}" opacity="0.9"/>`,
        `<circle cx="${x}" cy="${sy(-25)}" r="${5 * s}" fill="${color}" opacity="0.9"/>`,
        `<path d="M${sx(-7)} ${sy(7)} L${sx(-20)} ${sy(14)} M${sx(7)} ${sy(7)} L${sx(20)} ${sy(14)} M${x} ${sy(-9)} L${x} ${sy(-20)}" ${accentStroke} stroke-width="${2.6 * s}" opacity="0.72" fill="none"/>`,
      ].join('');
    case 'no-session':
      return [
        `<path d="M${sx(-25)} ${sy(-3)} H${sx(25)} V${sy(21)} Q${sx(25)} ${sy(27)} ${sx(19)} ${sy(27)} H${sx(-19)} Q${sx(-25)} ${sy(27)} ${sx(-25)} ${sy(21)} Z" fill="${accent}" opacity="0.14" stroke="${color}" stroke-width="${2.4 * s}"/>`,
        `<path d="M${sx(-14)} ${sy(-14)} H${sx(14)} M${sx(-7)} ${sy(-24)} H${sx(7)}" ${common} stroke-width="${2.6 * s}" opacity="0.82"/>`,
        `<circle cx="${sx(-10)}" cy="${sy(13)}" r="${2.8 * s}" fill="${color}" opacity="0.55"/><circle cx="${x}" cy="${sy(13)}" r="${2.8 * s}" fill="${color}" opacity="0.38"/><circle cx="${sx(10)}" cy="${sy(13)}" r="${2.8 * s}" fill="${color}" opacity="0.24"/>`,
      ].join('');
    case 'agentdeck':
      // The canonical dome-over-deck brand mark (parity with the native overlays).
      return renderAgentDeckMark(x, y, AGENTDECK_MARK_SIZE * s, color, accent);
    case 'tool':
      return `<circle cx="${sx(-18)}" cy="${sy(-13)}" r="${7 * s}" fill="none" stroke="${color}" stroke-width="${2.6 * s}"/><path d="M${sx(-12)} ${sy(-7)} L${sx(4)} ${sy(9)}" ${common} stroke-width="${3.8 * s}" fill="none"/><rect x="${sx(4)}" y="${sy(5)}" width="${22 * s}" height="${12 * s}" rx="${5 * s}" transform="rotate(45 ${sx(15)} ${sy(11)})" fill="${accent}" opacity="0.82"/>`;
    case 'model':
      return `<path d="M${x} ${sy(-27)} L${sx(24)} ${sy(-13)} V${sy(15)} L${x} ${sy(29)} L${sx(-24)} ${sy(15)} V${sy(-13)} Z" fill="${accent}" opacity="0.12" stroke="${color}" stroke-width="${2.4 * s}"/><path d="M${sx(-24)} ${sy(-13)} L${x} ${sy(1)} L${sx(24)} ${sy(-13)} M${x} ${sy(1)} V${sy(29)}" ${common} stroke-width="${2 * s}" opacity="0.7" fill="none"/>`;
    case 'mode':
      return `<path d="M${sx(-24)} ${sy(-18)} H${sx(24)} M${sx(-24)} ${y} H${sx(24)} M${sx(-24)} ${sy(18)} H${sx(24)}" ${common} stroke-width="${2.8 * s}" opacity="0.72"/><circle cx="${sx(-8)}" cy="${sy(-18)}" r="${5 * s}" fill="${accent}" stroke="${color}" stroke-width="${2 * s}"/><circle cx="${sx(13)}" cy="${y}" r="${5 * s}" fill="${accent}" stroke="${color}" stroke-width="${2 * s}"/><circle cx="${sx(-15)}" cy="${sy(18)}" r="${5 * s}" fill="${accent}" stroke="${color}" stroke-width="${2 * s}"/>`;
    case 'ready':
    case 'allow':
      return `<circle cx="${x}" cy="${y}" r="${27 * s}" fill="${accent}" opacity="0.15" stroke="${color}" stroke-width="${2.6 * s}"/><path d="M${sx(-13)} ${sy(0)} L${sx(-3)} ${sy(11)} L${sx(16)} ${sy(-12)}" ${common} stroke-width="${5 * s}" fill="none"/>`;
    case 'activity':
      return `<path d="M${sx(-29)} ${y} H${sx(-18)} L${sx(-10)} ${sy(-16)} L${sx(3)} ${sy(18)} L${sx(12)} ${sy(-4)} H${sx(29)}" ${common} stroke-width="${4 * s}" fill="none"/><circle cx="${sx(29)}" cy="${y}" r="${4 * s}" fill="${accent}"/>`;
    case 'open-app':
    case 'play':
      return `<rect x="${sx(-25)}" y="${sy(-22)}" width="${50 * s}" height="${44 * s}" rx="${9 * s}" fill="${accent}" opacity="0.16" stroke="${color}" stroke-width="${2.2 * s}"/><polygon points="${sx(-7)},${sy(-13)} ${sx(-7)},${sy(13)} ${sx(15)},${y}" fill="${color}"/>`;
    case 'retry':
      return `<path d="M${sx(20)} ${sy(-12)} A${26 * s} ${26 * s} 0 1 0 ${sx(23)} ${sy(13)}" fill="none" ${common} stroke-width="${4.5 * s}"/><path d="M${sx(20)} ${sy(-28)} V${sy(-10)} H${sx(2)}" fill="none" ${common} stroke-width="${4.5 * s}"/>`;
    case 'offline':
      return `<circle cx="${x}" cy="${y}" r="${25 * s}" fill="${accent}" opacity="0.14" stroke="${color}" stroke-width="${2.4 * s}"/><circle cx="${x}" cy="${y}" r="${4.5 * s}" fill="${color}"/><path d="M${x} ${sy(5)} V${sy(17)} M${sx(-16)} ${sy(18)} H${sx(16)}" ${accentStroke} stroke-width="${2.6 * s}" opacity="0.68"/>`;
    case 'back':
      return `<path d="M${sx(21)} ${y} H${sx(-18)} M${sx(-18)} ${y} L${sx(-2)} ${sy(-16)} M${sx(-18)} ${y} L${sx(-2)} ${sy(16)}" ${common} stroke-width="${5 * s}" fill="none"/>`;
    case 'more':
      return `<path d="M${sx(-18)} ${sy(-15)} L${sx(0)} ${y} L${sx(-18)} ${sy(15)} M${sx(3)} ${sy(-15)} L${sx(21)} ${y} L${sx(3)} ${sy(15)}" ${common} stroke-width="${4.5 * s}" fill="none"/>`;
    case 'esc':
    case 'deny':
      return `<circle cx="${x}" cy="${y}" r="${27 * s}" fill="${accent}" opacity="0.14" stroke="${color}" stroke-width="${2.2 * s}"/><path d="M${sx(-12)} ${sy(-12)} L${sx(12)} ${sy(12)} M${sx(12)} ${sy(-12)} L${sx(-12)} ${sy(12)}" ${common} stroke-width="${4.8 * s}" fill="none"/>`;
    case 'stop':
      return `<rect x="${sx(-22)}" y="${sy(-22)}" width="${44 * s}" height="${44 * s}" rx="${8 * s}" fill="${accent}" opacity="0.16" stroke="${color}" stroke-width="${2.2 * s}"/><rect x="${sx(-11)}" y="${sy(-11)}" width="${22 * s}" height="${22 * s}" rx="${3 * s}" fill="${color}"/>`;
    case 'review':
    case 'diff':
      return `<rect x="${sx(-18)}" y="${sy(-25)}" width="${36 * s}" height="${50 * s}" rx="${5 * s}" fill="${accent}" opacity="0.13" stroke="${color}" stroke-width="${2.4 * s}"/><path d="M${sx(-9)} ${sy(-10)} H${sx(10)} M${sx(-9)} ${sy(1)} H${sx(6)} M${sx(-9)} ${sy(12)} H${sx(2)}" ${common} stroke-width="${2.2 * s}" opacity="0.76"/>`;
    case 'commit':
      return `<circle cx="${x}" cy="${sy(-15)}" r="${7 * s}" fill="${color}"/><circle cx="${sx(-21)}" cy="${sy(18)}" r="${7 * s}" fill="${color}"/><circle cx="${sx(21)}" cy="${sy(18)}" r="${7 * s}" fill="${color}"/><path d="M${x} ${sy(-8)} V${sy(7)} M${x} ${sy(7)} H${sx(-21)} V${sy(11)} M${x} ${sy(7)} H${sx(21)} V${sy(11)}" ${accentStroke} stroke-width="${3 * s}" fill="none"/>`;
    case 'clear':
      return `<path d="M${sx(-16)} ${sy(-16)} L${sx(16)} ${sy(16)} M${sx(16)} ${sy(-16)} L${sx(-16)} ${sy(16)}" ${common} stroke-width="${4.5 * s}" fill="none"/>`;
    case 'gateway':
      return `<rect x="${sx(-28)}" y="${sy(-21)}" width="${56 * s}" height="${42 * s}" rx="${6 * s}" fill="${accent}" opacity="0.12" stroke="${color}" stroke-width="${2.2 * s}"/><path d="M${sx(-28)} ${sy(-8)} H${sx(28)} M${sx(-12)} ${sy(7)} H${sx(12)} M${x} ${sy(-5)} V${sy(19)}" ${common} stroke-width="${2.2 * s}" opacity="0.72"/>`;
    case 'status':
      return `<circle cx="${x}" cy="${y}" r="${27 * s}" fill="${accent}" opacity="0.14" stroke="${color}" stroke-width="${2.4 * s}"/><path d="M${x} ${sy(-15)} V${sy(4)}" ${common} stroke-width="${4.4 * s}"/><circle cx="${x}" cy="${sy(17)}" r="${4.5 * s}" fill="${color}"/>`;
    case 'option':
    default:
      return `<rect x="${sx(-25)}" y="${sy(-20)}" width="${50 * s}" height="${40 * s}" rx="${8 * s}" fill="${accent}" opacity="0.13" stroke="${color}" stroke-width="${2.2 * s}"/><circle cx="${sx(-12)}" cy="${y}" r="${4 * s}" fill="${color}"/><circle cx="${x}" cy="${y}" r="${4 * s}" fill="${color}"/><circle cx="${sx(12)}" cy="${y}" r="${4 * s}" fill="${color}"/>`;
  }
}

export function renderSessionSlot(
  session: SessionInfo,
  isActive: boolean,
  animFrame: number,
  displayName?: string,
  options?: {
    animated?: boolean;
    processingStartFrame?: number;
    isStale?: boolean;
    /** Use typography tuned for the original 72px Stream Deck keys. */
    lowResolutionKey?: boolean;
  },
): string {
  const isWorking = session.state === 'processing';
  const isAsking = session.state?.startsWith('awaiting') ?? false;
  const isIdle = !isWorking && !isAsking;
  const animated = options?.animated ?? true;
  const agent = (session.agentType as AgentType) || 'claude-code';
  const nameForDisplay = displayName ?? session.projectName;
  const modelText = formatModelEffort(session.modelName, session.effortLevel, 15);
  const p1 = agentSlotAccent(agent);
  const sColor = stateColor(session.state);
  // RUNNING and PERM take their hues from the shared session-state presentation
  // (DESIGN.md §2.7): cyan working, amber needs-you — the same two colours the
  // Dashboard, island, Android and ESP32 draw. RUNNING once used a gold that
  // collided with awaiting's amber, then a key-only teal; neither matched the
  // other screens.
  const signalColor = sColor;
  const fontFam = 'Inter, -apple-system, system-ui, Helvetica Neue, sans-serif';
  const lowResolutionKey = options?.lowResolutionKey === true;
  const waiting = sessionStateWords(session.state);
  const stateLbl = isAsking ? (session.state === State.AWAITING_PERMISSION ? 'PERMIT?' : waiting.short) : session.state === 'error' ? 'ERROR' : session.waitingOn ? `CI ${session.waitingOn.phase === 'unknown' ? 'WAIT' : session.waitingOn.phase.toUpperCase()}` : backgroundCompact(session.backgroundTaskCount, session.backgroundStandbyCount) ?? (isWorking ? 'RUNNING' : 'IDLE');
  const colorText = isWorking || isAsking ? sColor : p1;
  // The 16 px name has room for about 11 Latin characters before the key's
  // border; a 13-character line ("Documentation") ran off the edge. Wrap at 13
  // and step the face down to 14 px when a line needs the extra room.
  const nameLines = wrapSessionName(nameForDisplay, lowResolutionKey ? 11 : SESSION_NAME_MAX_CHARS);
  const nameFontSize = lowResolutionKey ? 20
    : nameLines.some(line => measureTextWidth(line, 16) > SESSION_NAME_FULL_SIZE_PX) ? 14 : 16;
  const nameStartY = nameLines.length === 1 ? (lowResolutionKey ? 60 : 54)
    : nameLines.length === 2 ? (lowResolutionKey ? 56 : 53)
      : nameLines.length === 3 ? (lowResolutionKey ? 53 : 52)
        : (lowResolutionKey ? 52 : 50);
  const nameLineHeight = nameLines.length === 4
    ? (lowResolutionKey ? 18 : 15)
    : (lowResolutionKey ? 20 : 18);
  const nameText = nameLines.map((line, index) =>
    `<text x="20" y="${nameStartY + index * nameLineHeight}" font-size="${nameFontSize}" font-weight="${lowResolutionKey ? '700' : '600'}" text-anchor="start" fill="#E2E8F0" font-family="${fontFam}">${escXml(line)}</text>`,
  ).join('');
  const gradId = `sd-bg-${agent}-${session.state || 'idle'}`;
  const filterId = `pg-${animFrame}`;
  let defs = `<linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#1C1C1E"/><stop offset="100%" stop-color="#0C0C0E"/></linearGradient>`;
  const blurDef = `<filter id="${filterId}" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur in="SourceGraphic" stdDeviation="2.4"/></filter>`;
  let stateBorder = '';
  let activeRing = '';
  let askDot = '';
  let runBadge = '';

  if (isWorking) {
    // RUNNING: a teal border of marching dashes ORBITING the key — motion that
    // reads as "work travelling around", distinct from PERM's steady breath.
    defs += blurDef;
    const pulseOpacity = animated ? 0.72 + 0.20 * Math.abs(Math.sin(animFrame * PULSE_OMEGA)) : 0.9;
    const borderColor = signalColor;
    const orbitSpeedPx = ORBIT_SPEED_PX;
    // Anchor the rotation to when this session entered the animated state so
    // sibling buttons that started later orbit out of phase, not in lockstep.
    // Defaulting to `animFrame` would make the phase cancel the rotation exactly
    // (phase = -animFrame*speed, offset = -(animFrame*speed + phase) = 0), which
    // froze the dashes for every caller that does not track a start frame.
    const startFrame = options?.processingStartFrame ?? 0;
    const processingPhasePx = -((startFrame * orbitSpeedPx) % BORDER_PERIMETER);
    stateBorder = animated
      ? renderOrbitingRect({
          x: 8, y: 8, width: 128, height: 128, rx: 12, color: borderColor, animFrame,
          speedPx: orbitSpeedPx, dashPx: 92,
          phasePx: processingPhasePx,
          glowOpacity: pulseOpacity * 0.72, coreOpacity: Math.min(1, pulseOpacity + 0.06), filterId,
        })
      : `<rect x="8" y="8" width="128" height="128" rx="12" fill="none" stroke="${borderColor}" stroke-width="4.5" opacity="${pulseOpacity.toFixed(2)}" filter="url(#${filterId})"/><rect x="8" y="8" width="128" height="128" rx="12" fill="none" stroke="${borderColor}" stroke-width="1.5" opacity="${(pulseOpacity * 0.9).toFixed(2)}"/>`;
    runBadge = `<rect x="99" y="14" width="30" height="16" rx="8" fill="${signalColor}" opacity="0.9" /><text x="114" y="25" font-size="9" font-weight="800" text-anchor="middle" fill="#0C0C0E" font-family="${fontFam}">RUN</text>`;
  } else if (isAsking) {
    // PERM / AWAITING: a SOLID amber border that BREATHES (full perimeter, no
    // marching dashes) — a deliberately different motion + hue from RUNNING so
    // "needs you" is unmistakable at a glance. The badge names the kind of wait.
    defs += blurDef;
    const amber = sColor; // Session.awaiting (DESIGN.md §2.7)
    const breathe = animated ? 0.45 + 0.55 * Math.abs(Math.sin(animFrame * PULSE_OMEGA)) : 1;
    stateBorder = [
      `<rect x="8" y="8" width="128" height="128" rx="12" fill="none" stroke="${amber}" stroke-width="7" opacity="${(breathe * 0.6).toFixed(2)}" filter="url(#${filterId})"/>`,
      `<rect x="8" y="8" width="128" height="128" rx="12" fill="none" stroke="${amber}" stroke-width="3" opacity="0.97"/>`,
    ].join('');
    // Bold filled amber pill — far more legible than the old 5px dot.
    askDot = `<rect x="90" y="12" width="42" height="19" rx="9.5" fill="${amber}"/><text x="111" y="26" font-size="11" font-weight="800" text-anchor="middle" fill="#221500" font-family="${fontFam}">${waiting.tiny}</text>`;
  }

  if (isActive) {
    if (animated && isIdle) defs += blurDef;
    activeRing = animated
      ? renderOrbitingRect({
          x: 10.5, y: 10.5, width: 123, height: 123, rx: 10.5, color: '#60A5FA', animFrame,
          speedPx: ORBIT_SPEED_PX, phasePx: 170, dashPx: isIdle ? 72 : 52,
          railOpacity: isIdle ? 0.20 : 0.10, glowOpacity: isIdle ? 0.42 : 0.24,
          coreOpacity: isIdle ? 0.95 : 0.58, railWidth: 1, glowWidth: isIdle ? 3.6 : 2.6,
          coreWidth: isIdle ? 1.8 : 1.3, filterId: isIdle ? filterId : undefined,
        })
      : `<rect x="10.5" y="10.5" width="123" height="123" rx="10.5" fill="none" stroke="#60A5FA" stroke-width="1.5" opacity="${isIdle ? '0.72' : '0.36'}"/>`;
  }

  if (isPersonalSession(agent)) {
    const name = PERSONAL_SESSION_NAMES[agent];
    // Retain the gateway's identity, page affordance and attention priority.
    // A quiet session is not proof of a sleeping or disconnected gateway.
    const detail = nameForDisplay && nameForDisplay.toLowerCase() !== name.toLowerCase()
      ? nameForDisplay : (isAsking ? 'Review' : modelText || 'Details');
    return renderAgentFace({
      name: name.toUpperCase(), portrait: agentLogoIcon(agent, 45, 1, 72, 51),
      color: isWorking || isAsking || session.state === 'error' ? sColor : UI.hudSubtext,
      status: stateLbl === 'RUNNING' ? 'WORKING' : stateLbl, detail,
      stale: options?.isStale, edge: '<defs>' + defs + '</defs>' + stateBorder + activeRing,
    });
  }

  const watermark = `<g transform="translate(92, 80)" opacity="${isIdle ? '0.62' : '0.55'}">${agentLogoIcon(agent, 72, 1, 0, 0)}</g>`;
  const badgeObj = isIdle && !session.waitingOn ? `<rect x="100" y="14" width="28" height="16" rx="8" fill="#ffffff" opacity="0.1" /><text x="114" y="25" font-size="10" font-weight="700" text-anchor="middle" fill="#A1A1AA" font-family="${fontFam}">ACT</text>` : '';
  const toolStr = !isAsking && session.waitingOn ? ciWaitDetail(session.waitingOn)! : !isAsking && backgroundCompact(session.backgroundTaskCount, session.backgroundStandbyCount) ? backgroundCompact(session.backgroundTaskCount, session.backgroundStandbyCount)! : isWorking ? 'Running task' : modelText;

  const elements = [
    `<defs>${defs}</defs>`,
    `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="url(#${gradId})"/>`,
    `<rect x="8" y="8" width="128" height="128" rx="12" fill="#2C2C2E" opacity="0.8"/>`,
    // RUNNING already says it in the state row, and the pill sat on the word's
    // last letter. The pill stays for a background count, which does not.
    stateBorder, activeRing, watermark, askDot, session.waitingOn || stateLbl === 'RUNNING' ? '' : runBadge, badgeObj,
    `<text x="20" y="32" font-size="${lowResolutionKey ? '18' : '17'}" font-weight="800" text-anchor="start" fill="${colorText}" font-family="${fontFam}">${escXml(stateLbl)}</text>`,
    nameText,
    `<text x="20" y="${lowResolutionKey ? '128' : '120'}" font-size="${lowResolutionKey ? '15' : (isWorking ? '13' : '14')}" font-weight="500" text-anchor="start" fill="${colorText}" opacity="0.8" font-family="${fontFam}">${escXml(toolStr)}</text>`,
    // Stale overlay: the daemon stopped responding (no pings/state for the
    // stale window) but hasn't yet hit the hard disconnect. Dim the last-known
    // render and flag it so the state on screen isn't mistaken for live.
    options?.isStale
      ? `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="#0C0C0E" opacity="0.5"/>`
        + `<rect x="20" y="62" width="50" height="17" rx="8" fill="#71717A" opacity="0.92"/>`
        + `<text x="45" y="74" font-size="10" font-weight="800" text-anchor="middle" fill="#0C0C0E" font-family="${fontFam}">STALE</text>`
      : '',
  ].join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${elements}</svg>`;
}

export function renderEmptySlot(): string {
  return renderQuietSlot();
}

export function renderQuietSlot(): string {
  return svgFrame('#0a0a0a', '');
}

/** Fit a label to the physical key, preserving larger type for short actions. */
function keyTextSize(text: string, preferred: number): number {
  return Math.min(preferred, Math.floor(125 / Math.max(1, optionTextPx(text, 1))));
}

export function renderStatusCard(config: StatusCardConfig): string {
  const colors = toneColors(config.tone);
  const fontFam = 'Inter, -apple-system, system-ui, Helvetica Neue, sans-serif';
  const label = truncate(config.label, 14);
  const subtitle = truncate(config.subtitle ?? '', 18);
  // 22, not 17: the only detail we ship is the daemon install hint
  // (`npx @agentdeck/setup`, 20 chars) on the D200H offline hero, and a 17-char
  // cap rendered it as `npx @agentdeck/s…` — a truncated command is worse than
  // none. At font-size 9 on the 144-wide canvas, 22 chars is ~99px, still well
  // inside the frame.
  const detail = truncate(config.detail ?? '', 22);
  const elements = [
    `<rect x="25" y="18" width="94" height="58" rx="14" fill="${colors.panel}" opacity="0.68" stroke="${colors.accent}" stroke-width="1.2" stroke-opacity="0.28"/>`,
    renderGlyphIcon(config.icon, colors.icon, colors.accent, 72, 43, 0.94),
    `<text x="72" y="${subtitle ? 101 : 108}" text-anchor="middle" font-family="${fontFam}" font-size="${keyTextSize(label, 24)}" font-weight="800" fill="${colors.text}">${escXml(label)}</text>`,
    subtitle ? `<text x="72" y="${detail ? 117 : 125}" text-anchor="middle" font-family="${fontFam}" font-size="${keyTextSize(subtitle, 18)}" font-weight="650" fill="${colors.text}">${escXml(subtitle)}</text>` : '',
    detail ? `<text x="72" y="132" text-anchor="middle" font-family="${fontFam}" font-size="11" font-weight="600" fill="${colors.sub}" opacity="0.52">${escXml(detail)}</text>` : '',
  ].join('');
  return svgFrame(colors.bg, elements);
}

export function renderDisconnectedSlot(config: DisconnectedSlotConfig): string {
  if (config.kind === 'empty') return renderQuietSlot();
  if (
    config.col !== undefined &&
    config.row !== undefined &&
    config.cols !== undefined &&
    config.rows !== undefined
  ) {
    return renderOpenAppGrid(
      config.col,
      config.row,
      config.cols,
      config.rows,
      config.label ?? PASSIVE_OFFLINE_LABEL,
      config.subtitle ?? OPEN_AGENTDECK_LABEL
    );
  }
  if (config.quadrant) {
    return renderOpenAppQuadrant(config.quadrant, config.label ?? PASSIVE_OFFLINE_LABEL, config.subtitle ?? OPEN_AGENTDECK_LABEL);
  }
  return renderStatusCard({ icon: 'agentdeck', label: config.label ?? PASSIVE_OFFLINE_LABEL, subtitle: config.subtitle ?? OPEN_AGENTDECK_LABEL, detail: config.detail, tone: 'brand' });
}

/**
 * Renders a single 144×144 viewport into a 288×288 cluster hero. Each of the
 * four center keys (tl/tr/bl/br) emits the same logical content offset by its
 * quadrant; viewBox clipping keeps only the relevant 144×144 visible. The
 * cluster reads as one card visually, with the inner panel + glyph + text
 * spanning all four keys while each key keeps its own outer rounded bezel.
 */
export function renderOpenAppQuadrant(quadrant: ClusterQuadrant, label = PASSIVE_OFFLINE_LABEL, subtitle = OPEN_AGENTDECK_LABEL): string {
  const colors = toneColors('brand');
  const fontFam = 'Inter, -apple-system, system-ui, Helvetica Neue, sans-serif';
  const offsetX = (quadrant === 'tr' || quadrant === 'br') ? -SIZE : 0;
  const offsetY = (quadrant === 'bl' || quadrant === 'br') ? -SIZE : 0;
  const gradId = `frame-bg-cluster-${quadrant}`;
  // 288×288 cluster content. All coordinates are in the logical cluster space;
  // the per-key viewBox + transform crops to one quadrant.
  const cluster = [
    `<rect x="16" y="16" width="256" height="256" rx="28" fill="${colors.panel}" opacity="0.68" stroke="${colors.accent}" stroke-width="2.4" stroke-opacity="0.28"/>`,
    renderGlyphIcon('agentdeck', colors.icon, colors.accent, 144, 86, 1.88),
    `<text x="144" y="208" text-anchor="middle" font-family="${fontFam}" font-size="36" font-weight="800" fill="${colors.text}">${escXml(truncate(label, 14))}</text>`,
    `<text x="144" y="240" text-anchor="middle" font-family="${fontFam}" font-size="20" font-weight="650" fill="${colors.sub}" opacity="0.86">${escXml(truncate(subtitle, 18))}</text>`,
  ].join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`,
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${colors.bg}"/><stop offset="100%" stop-color="#0A0A0E"/></linearGradient></defs>`,
    `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="url(#${gradId})"/>`,
    `<g transform="translate(${offsetX} ${offsetY})">${cluster}</g>`,
    `</svg>`,
  ].join('');
}

/** BACK to the session list. `title` names the session whose detail is open. */
export function renderBackButton(title?: string): string {
  return renderStatusCard({ icon: 'back', label: 'BACK', subtitle: title || 'sessions', tone: 'muted' });
}

export function renderNextPageButton(pageLabel: string): string {
  return renderStatusCard({ icon: 'more', label: 'MORE', subtitle: pageLabel, tone: 'info' });
}

export function renderEscButton(active = true): string {
  return renderStatusCard({ icon: 'esc', label: 'ESC', subtitle: active ? 'cancel' : 'idle', tone: active ? 'warning' : 'muted' });
}

export function renderStopButton(active = true): string {
  return renderStatusCard({ icon: 'stop', label: 'STOP', subtitle: active ? 'interrupt' : 'idle', tone: active ? 'danger' : 'muted' });
}

export function renderDetailInfo(
  session: SessionInfo | undefined,
  state: State,
  tool?: string,
  modelName?: string,
  mode?: string,
  displayName?: string,
  effortLevel?: string,
): string {
  if (!session) return renderEmptySlot();
  const agent = (session.agentType as AgentType) || 'claude-code';
  const nameForDisplay = displayName ?? session.projectName;
  const fontFam = 'IBM Plex Sans KR, IBM Plex Sans, -apple-system, system-ui, sans-serif';
  const effectiveState = state || session.state;
  const sColor = stateColor(effectiveState);
  const stateLbl = stateLabel(effectiveState, agent);
  const gradId = `sd-bg-detail-${agent}`;
  // A collision label must keep its ID readable. INFO's corner pill otherwise
  // paints across the suffix; fit the complete label in the 104px title row.
  const taggedTitle = Boolean(displayName?.includes(' #'));
  const titleFit = taggedTitle ? ' textLength="104" lengthAdjust="spacingAndGlyphs"' : '';
  // OpenClaw has no model or mode row here. Give its creature the full space
  // between the title and status, with enough contrast for the physical LCDs.
  const watermark = agent === 'openclaw'
    ? openClawCreatureIcon(74, 1, 72, 72, 'bright')
    : `<g transform="translate(92, 80)" opacity="0.42">${agentLogoIcon(agent, 48, 1, 0, 0)}</g>`;
  // The pill starts at x=100 and the 18 px title at x=20, so a title wider than
  // about seven characters ran under it ("OpenClaw"). The title is the content.
  const titleReachesPill = measureTextWidth(truncate(nameForDisplay, 10), 18) > 72;
  const badgeObj = taggedTitle || titleReachesPill ? '' : `<rect x="100" y="14" width="28" height="16" rx="8" fill="#ffffff" opacity="0.1" /><text x="114" y="25" font-size="10" font-weight="700" text-anchor="middle" fill="#A1A1AA" font-family="${fontFam}">INFO</text>`;
  const toolDisplay = !effectiveState?.startsWith('awaiting') && session.waitingOn
    ? ciWaitDetail(session.waitingOn)! : !effectiveState?.startsWith('awaiting') && backgroundCompact(session.backgroundTaskCount, session.backgroundStandbyCount) ? backgroundCompact(session.backgroundTaskCount, session.backgroundStandbyCount)! : tool ? `▶ ${truncate(tool, 18)}` : stateLbl;
  // An awaiting session's INFO cell must state WHAT is being asked. This cell
  // used to render project + model + state and nothing else, while the D200H —
  // whose whole detail view is this cell plus the option keys — passed the
  // question in only as a press echo. The result was three live buttons
  // (Allow once / Always allow / Deny) over zero pixels of subject: the user
  // could answer, but not know what they were answering. Read off the session
  // rather than through new parameters so every caller and mirror gets it.
  const isAwaiting = effectiveState === State.AWAITING_PERMISSION
    || effectiveState === State.AWAITING_OPTION
    || effectiveState === State.AWAITING_DIFF;
  const awaitingPrompt = isAwaiting
    ? (session.question ?? '').replace(/\s+/g, ' ').trim()
    : '';
  const questionFont = DEVICE_CONTROLLER_RULES.key.questionFont;
  const allPromptLines = awaitingPrompt ? wrapTextByWidth(summarizeQuestionForKey(awaitingPrompt, 38), 112, questionFont) : [];
  const promptLines = allPromptLines.slice(0, 3);
  if (allPromptLines.length > 3) promptLines[2] = sliceByPx(promptLines[2], 112 - questionFont, questionFont)[0] + '…';
  // The reason approval is required is the most decisive supporting line, and
  // `questionDetail` is ordered most-decisive-first, so take its head.
  const promptWhy = awaitingPrompt ? (approvalReasonHead(session.questionDetail) ?? '') : '';
  const promptEls = promptLines.length > 0
    ? promptLines.map((line, i) => `<text x="16" y="${59 + i * 20}" font-size="${questionFont}" font-weight="700" text-anchor="start" fill="${stateColor(State.AWAITING_PERMISSION)}" font-family="${fontFam}">${escXml(line)}</text>`).join('')
      + (promptWhy ? `<text x="16" y="124" font-size="12" font-weight="600" text-anchor="start" fill="#94a3b8" font-family="${fontFam}">${escXml(truncate(promptWhy, 17))}</text>` : '')
    : '';
  const elements = [
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#151720"/><stop offset="100%" stop-color="#0A0B10"/></linearGradient></defs>`,
    `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="url(#${gradId})"/>`,
    `<rect x="8" y="8" width="128" height="128" rx="12" fill="#1C1F2E" opacity="0.8"/>`,
    // The watermark sits at translate(92,80) and the prompt text runs to x≈138,
    // so a pending question would be read over the agent glyph. The glyph is
    // decoration and the question is the decision — drop it while one is up.
    promptEls ? '' : watermark,
    badgeObj,
    `<text x="20" y="34" font-size="18" font-weight="800" text-anchor="start" fill="#ffffff" font-family="${fontFam}"${titleFit}>${escXml(truncate(nameForDisplay, 10))}</text>`,
    // Model and mode yield their rows to the prompt for the same reason.
    (modelName && agent !== 'openclaw' && !promptEls) ? `<text x="20" y="56" font-size="12" font-weight="600" text-anchor="start" fill="#94a3b8" font-family="${fontFam}">${escXml(formatModelEffort(modelName, effortLevel, 17))}</text>` : '',
    (mode && mode !== 'default' && agent !== 'openclaw' && !promptEls) ? `<text x="20" y="74" font-size="11" font-weight="700" text-anchor="start" fill="#a78bfa" font-family="${fontFam}">${escXml(truncate(mode.toUpperCase(), 17))}</text>` : '',
    promptEls,
    promptEls ? '' : `<text x="20" y="120" font-size="12" font-weight="700" text-anchor="start" fill="${sColor}" font-family="${fontFam}">${escXml(toolDisplay)}</text>`,
  ].join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">${elements}</svg>`;
}

function optionVisual(label: string): { icon: StatusIconKind; tone: StatusCardTone } {
  const lower = label.toLowerCase();
  if (lower.includes('diff') || lower.includes('review') || lower.includes('view')) return { icon: 'diff', tone: 'info' };
  if (lower.startsWith('yes') || lower.startsWith('allow') || lower.startsWith('apply') || lower.includes("don't ask") || lower.includes('always')) return { icon: 'allow', tone: 'ready' };
  if (lower.startsWith('no') || lower.startsWith('deny') || lower.startsWith('reject') || lower.includes('cancel')) return { icon: 'deny', tone: 'danger' };
  return { icon: 'option', tone: 'purple' };
}

/** Advance of one glyph in the bold option face, in em. Narrow and wide Latin
 *  letters differ by more than 2x, which a flat average hides. */
function optionGlyphEm(ch: string): number {
  if (measureTextWidth(ch, 1) >= 1) return 1;            // CJK and fullwidth
  if (measureTextWidth(ch, 1) === 0) return 0;           // combining marks
  if ('iljI.,:;!\'|'.includes(ch)) return 0.3;
  if ('ftr()[]- '.includes(ch)) return 0.38;
  // Bundled IBM Plex Sans KR Bold advances: W=0.973 em, ellipsis=0.897 em.
  if (ch === 'W') return 0.98;
  if (ch === '…') return 0.9;
  if ('mwM@%'.includes(ch)) return 0.9;
  return ch >= 'A' && ch <= 'Z' ? 0.66 : 0.56;
}
function optionTextPx(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) em += optionGlyphEm(ch);
  return em * fontSize;
}
/** Split with the same glyph advances used for whole-word wrapping. */
function sliceOptionText(text: string, maxPx: number, fontSize: number): [string, string] {
  let width = 0;
  let end = 0;
  for (const ch of text) {
    const advance = optionGlyphEm(ch) * fontSize;
    if (width + advance > maxPx) break;
    width += advance;
    end += ch.length;
  }
  return [text.slice(0, end), text.slice(end)];
}

/** Greedy whole-word wrap, splitting only words wider than the key. */
function wrapOptionWords(label: string, maxPx: number, fontSize: number): string[] {
  const words = label.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (let word of words) {
    if (current && optionTextPx(`${current} ${word}`, fontSize) <= maxPx) {
      current += ` ${word}`;
      continue;
    }
    if (current) lines.push(current);
    while (optionTextPx(word, fontSize) > maxPx) {
      const [chunk, rest] = sliceOptionText(word, maxPx, fontSize);
      lines.push(chunk);
      word = rest;
    }
    current = word;
  }
  if (current) lines.push(current);
  return lines;
}

export function renderOptionButton(option: PromptOption, index: number): string {
  const label = option.label || `Option ${index + 1}`;
  const { icon, tone } = optionVisual(label);
  const colors = toneColors(tone);
  const fontFam = 'IBM Plex Sans KR, IBM Plex Sans, -apple-system, system-ui, sans-serif';
  const key = DEVICE_CONTROLLER_RULES.key;
  // The option face is a fixed size. The shared width estimate is a flat 0.55 em
  // per Latin character, which calls "verification" wider than the key and
  // broke it inside the word ("verificati" / "on") although it fits as drawn.
  // Use the same per-glyph estimate for whole words, oversized words and
  // ellipsis, so a wide word cannot put the entire label on the old estimate.
  const optionFont = key.optionFont;
  const wrapped = wrapOptionWords(label, key.optionWidth, optionFont);
  const lines = wrapped.slice(0, key.optionLines);
  if (wrapped.length > key.optionLines) {
    const last = lines.length - 1;
    lines[last] = sliceOptionText(lines[last], key.optionWidth - optionTextPx('…', optionFont), optionFont)[0].trimEnd() + '…';
  }
  const startY = lines.length === 1 ? 100 : lines.length === 2 ? 88 : 70;
  const slotNum = `<circle cx="119" cy="23" r="12" fill="${colors.panel}" stroke="${colors.accent}" stroke-width="1" opacity="0.9"/><text x="119" y="28" text-anchor="middle" font-family="${fontFam}" font-size="12" font-weight="800" fill="${colors.text}" opacity="0.8">${index + 1}</text>`;
  const textEls = lines.map((line, i) => `<text x="72" y="${startY + i * key.optionLine}" text-anchor="middle" font-family="${fontFam}" font-size="${optionFont}" font-weight="800" fill="${colors.text}">${escXml(line)}</text>`).join('');
  return svgFrame(
    colors.bg,
    `<rect x="50" y="14" width="44" height="36" rx="10" fill="${colors.panel}" opacity="0.58" stroke="${colors.accent}" stroke-width="1.2" stroke-opacity="0.26"/>`
      + renderGlyphIcon(icon, colors.icon, colors.accent, 72, 30, 0.48)
      + slotNum
      + textEls,
  );
}

export function renderPresetButton(label: string, iconSvg: string, color: string, textColor: string, subtitle?: string, loading?: boolean): string {
  const fontFam = 'IBM Plex Sans KR, IBM Plex Sans, -apple-system, system-ui, sans-serif';
  if (loading) {
    return svgFrame(color, iconSvg + `<text x="72" y="103" text-anchor="middle" font-family="${fontFam}" font-size="13" font-weight="800" fill="${textColor}">SWITCHING</text>`);
  }
  const labelEl = `<text x="72" y="100" text-anchor="middle" font-family="${fontFam}" font-size="${keyTextSize(label, 26)}" font-weight="800" fill="${textColor}">${escXml(label)}</text>`;
  const subEl = subtitle ? `<text x="72" y="125" text-anchor="middle" font-family="${fontFam}" font-size="${keyTextSize(subtitle, 18)}" font-weight="650" fill="#f1f5f9">${escXml(subtitle)}</text>` : '';
  return svgFrame(color, iconSvg + labelEl + subEl);
}

export function renderInfoSlot(label: string, subtitle?: string, icon: StatusIconKind = 'activity', tone: StatusCardTone = 'info', detail?: string): string {
  return renderStatusCard({ icon, label, subtitle, detail, tone });
}

/** One visual family, independent of whether the agent is backed by a
 * gateway session, a local app, or a user-linked browser tab. The caller
 * owns capabilities. A CLI hook deliberately keeps the CLI caption. */
export function renderAgentFace(options: {
  name: string;
  portrait: string;
  status: string;
  color: string;
  detail: string;
  cli?: boolean;
  edge?: string;
  stale?: boolean;
}): string {
  const { name, portrait, status, detail, color, cli, edge, stale } = options;
  const text = (value: string, y: number, ideal: number, weight: number, fill: string) => {
    const width = Math.max(1, measureTextWidth(value, ideal));
    const size = Math.max(10, Math.min(ideal, Math.floor(ideal * 117 / width)));
    const shown = measureTextWidth(value, size) > 119 ? sliceByPx(value, 107, size)[0] + '…' : value;
    return `<text x="72" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}">${escSvgText(shown)}</text>`;
  };
  return svgFrame(Ink.s900, [
    edge ?? '',
    '<g text-anchor="middle" font-family="IBM Plex Sans">',
    `<path d="M26 20h18m56 0h18" stroke="${UI.hudSubtext}" opacity=".5"/>`,
    text(cli ? 'CLI' : 'AGENT', 24, 12, 600, UI.hudSubtext),
    portrait,
    text(name, 91, 18, 700, UI.hudText),
    text(stale ? 'STALE' : status, 110, 16, 600, stale ? UI.attn : color),
    text(stale ? 'Last known state' : detail, 127, 13, 500, UI.hudText),
    '</g>',
  ].join(''));
}

export function svgFrame(bgColor: string, innerElements: string): string {
  // Derived from the only input the gradient depends on, never random. A random
  // id made two renders of an IDENTICAL tile differ as strings, which silently
  // defeated every downstream identity check: the D200H plugin re-pushed
  // unchanged quiet keys to the device on every broadcast, its "does this tile
  // animate?" probe answered yes for every one of them, and the GIF encoded from
  // that answer could never hit its cache. Sibling frames here (cluster, grid)
  // were already keyed off their own parameters — this one was the outlier.
  const gradId = `frame-bg-${bgColor.replace(/[^a-zA-Z0-9]/g, '') || 'default'}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`,
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${bgColor}"/><stop offset="100%" stop-color="#0A0A0E"/></linearGradient></defs>`,
    `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="url(#${gradId})"/>`,
    `<rect x="8" y="8" width="128" height="128" rx="12" fill="#2C2C2E" opacity="0.6"/>`,
    innerElements,
    `</svg>`,
  ].join('');
}

export function renderOpenAppGrid(
  col: number,
  row: number,
  cols: number,
  rows: number,
  label = PASSIVE_OFFLINE_LABEL,
  subtitle = OPEN_AGENTDECK_LABEL,
): string {
  const colors = toneColors('brand');
  const fontFam = 'Inter, -apple-system, system-ui, Helvetica Neue, sans-serif';
  const offsetX = -col * SIZE;
  const offsetY = -row * SIZE;
  const gradId = `frame-bg-grid-${col}-${row}`;

  const minDim = Math.min(cols, rows);
  const baseScale = Math.max(1.0, minDim * 0.8);

  const totalW = cols * SIZE;
  const totalH = rows * SIZE;

  const padX = Math.max(8, 16 * cols / 4);
  const padY = Math.max(8, 16 * rows / 2);
  const rectW = totalW - padX * 2;
  const rectH = totalH - padY * 2;
  const rx = Math.max(12, 28 * minDim / 2);

  const glyphX = totalW / 2;
  const glyphY = totalH / 2 - (24 * baseScale);

  const labelY = totalH / 2 + (20 * baseScale);
  const subY = labelY + (28 * baseScale);

  const fontSizeLabel = Math.max(16, Math.round(36 * (minDim / 2)));
  const fontSizeSub = Math.max(11, Math.round(20 * (minDim / 2)));

  // resvg-wasm can trap on a path wholly outside a key's raster bounds.
  // Cull in grid space, keeping every tile that can contain part of the
  // original artwork. The viewport still clips elements across key seams.
  const intersects = (x: number, y: number, halfWidth: number, halfHeight: number) =>
    x + offsetX + halfWidth >= 0 && x + offsetX - halfWidth <= SIZE &&
    y + offsetY + halfHeight >= 0 && y + offsetY - halfHeight <= SIZE;
  const markSize = AGENTDECK_MARK_SIZE * baseScale;
  const title = truncate(label, 16);
  const hint = truncate(subtitle, 24);
  // Reserve a full em per character and one em either side of the baseline.
  const visibleText = (text: string, y: number, size: number) =>
    intersects(totalW / 2, y, text.length * size / 2, size);

  const cluster = [
    `<rect x="${padX}" y="${padY}" width="${rectW}" height="${rectH}" rx="${rx}" fill="${colors.panel}" opacity="0.68" stroke="${colors.accent}" stroke-width="${(2.4 * baseScale).toFixed(1)}" stroke-opacity="0.28"/>`,
    intersects(glyphX, glyphY, markSize / 2, markSize / 2)
      ? renderAgentDeckMark(glyphX, glyphY, markSize, colors.icon, colors.accent) : '',
    visibleText(title, labelY, fontSizeLabel)
      ? `<text x="${totalW / 2}" y="${labelY}" text-anchor="middle" font-family="${fontFam}" font-size="${fontSizeLabel}" font-weight="800" fill="${colors.text}">${escXml(title)}</text>` : '',
    visibleText(hint, subY, fontSizeSub)
      ? `<text x="${totalW / 2}" y="${subY}" text-anchor="middle" font-family="${fontFam}" font-size="${fontSizeSub}" font-weight="650" fill="${colors.sub}" opacity="0.86">${escXml(hint)}</text>` : '',
  ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`,
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${colors.bg}"/><stop offset="100%" stop-color="#0A0A0E"/></linearGradient></defs>`,
    `<rect width="${SIZE}" height="${SIZE}" rx="16" fill="url(#${gradId})"/>`,
    `<g transform="translate(${offsetX} ${offsetY})">${cluster}</g>`,
    `</svg>`,
  ].join('');
}

export function renderOfflineTouchStrip(index: number): string {
  const fontFam = 'Inter, -apple-system, system-ui, Helvetica Neue, sans-serif';
  const colors = toneColors('brand');
  const W_total = 800;
  const H_total = 100;

  const offsetX = -index * 200;
  const gradId = `touchstrip-offline-bg-${index}`;

  // Entire 800x100 content
  const content = [
    // Background card panel
    `<rect x="15" y="10" width="770" height="80" rx="16" fill="${colors.panel}" opacity="0.68" stroke="${colors.accent}" stroke-width="2" stroke-opacity="0.28"/>`,

    // Left side: AgentDeck brand mark (x=120, y=50)
    renderGlyphIcon('agentdeck', colors.icon, colors.accent, 120, 50, 1.2),

    // Center: Offline text and helper instruction
    `<text x="400" y="44" text-anchor="middle" font-family="${fontFam}" font-size="22" font-weight="800" fill="${colors.text}">AGENTDECK OFFLINE</text>`,
    `<text x="400" y="70" text-anchor="middle" font-family="${fontFam}" font-size="12" font-weight="650" fill="${colors.sub}" opacity="0.86">Open the AgentDeck app — or install:  npx @agentdeck/setup</text>`,

    // Right side: offline icon (x=680, y=50)
    renderGlyphIcon('offline', colors.icon, colors.accent, 680, 50, 1.2),
  ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">`,
    `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="${colors.bg}"/><stop offset="100%" stop-color="#0A0A0E"/></linearGradient></defs>`,
    `<rect width="200" height="100" fill="url(#${gradId})"/>`,
    `<g transform="translate(${offsetX} 0)">${content}</g>`,
    `</svg>`
  ].join('');
}
