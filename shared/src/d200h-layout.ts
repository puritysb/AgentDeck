import { deckWaitHint, emptyDeckStatus, type DeckDecisionReceipt } from './deck-prompts.js';
import { connectorKeys, renderAgentKey, type ConnectorKey as AgentKey } from './agent-connector.js';
import { deckDot, panelActive, type PanelMode, type PanelBadge } from './dot-panel.js';
import { buildVoicePreset } from './voice-ptt.js';
import { OPENCODE_PERMISSION_CHOICES } from './opencode-question.js';
import { hasControllerInput, hasControllerAnswer } from './device-controller.js';
import { dotDeckReservedKeys, renderDotDeckSlot } from './dot-deck.js';
import type { DotDeckSnapshot } from './protocol.js';
import { claudeWeeklyReadings, type ClaudeWeeklyMode } from './claude-weekly-view.js';
import { zaiPairReadings, type ZaiPairMode } from './zai-pair-view.js';
import { usageColor } from './usage-severity.js';
import { selectedLunaReserve, selectedCodexCredits, formatCreditBalance } from './usage-presentation.js';
import type { SelectedCodexCredits } from './usage-presentation.js';
import { remainingPercentSvgText, creditCoinSvg } from './svg-renderers/usage-reserve-marks.js';
/**
 * D200H / deck layout engine used by the Ulanzi Studio plugin
 * (plugin-ulanzi) and Apple device previews. Given the current agent state it
 * computes (`buildSessionDeck`), for a 5×3 key grid, what each key shows (SVG)
 * and does (`DeckAction`) — a session list, and a per-session detail view that
 * reflows to its options + ESC while awaiting and STOP while processing, plus
 * the usage tiles.
 *
 * Key position is addressed as `col_row` (e.g. "0_0", "3_2") — the same scheme
 * the D200H firmware and Ulanzi Studio both use for keys.
 */
import {
  renderSessionSlot,
  renderEmptySlot,
  renderOptionButton,
  renderStopButton,
  renderEscButton,
  renderDetailInfo,
  renderPresetButton,
  renderBackButton,
  renderNextPageButton,
  renderInfoSlot,
  renderDisconnectedSlot,
  svgFrame,
  escSvgText,
  renderStatusCard,
  aliasModelName,
  type StatusIconKind,
} from './svg-renderers/index.js';
import { sessionNowSummary, sessionSettingOptionLabel } from './session-settings.js';
import { State, type PromptOption } from './states.js';
import { sortSessions, foldCodexSessionsForDisplay, sessionWeight } from './session-utils.js';
import { sessionDeckLabels, sessionLabelText } from './session-labels.js';
import type { SessionInfo, SessionSetting, SubscriptionInfo, CodexRateLimits, CodexRateLimitWindow, CodexLunaReserve, ScopedUsageLimit, ZaiRateLimits, ZaiWindow } from './protocol.js';
import { Brand, Tide, UI } from './design-tokens.js';
import { PASSIVE_OFFLINE_LABEL, OPEN_AGENTDECK_LABEL } from './connection-status.js';
import { CLAUDE_LOGO_PATH, CODEX_LOGO_PATH, OPENCLAW_LOGO_PATHS, ZAI_LOGO_PATHS, ZAI_LOGO_VIEWBOX } from './svg-renderers/agent-logos.js';
import { formatScopedLabel, codexUsageFootnote, scopedLimitClaimsUsageKey, codexWindowsBeside } from './format-utils.js';

/** Command dispatched when a key is pressed. `null` = inert tile (info/empty). */
export type ButtonCommand = { type: string; [k: string]: unknown };

/**
 * D200H usage placement: the three bottom-row keys immediately LEFT of the wide
 * bottom-right clock widget (0_2, 1_2, 2_2) — a single horizontal quota strip
 * along the bottom edge, so the whole upper grid stays session tiles.
 *
 * The strip is filled from its RIGHT end (see `buildList`), keeping the gauges
 * flush against the clock: with the usual three tiles (Claude 5H, Claude 7D,
 * Codex) it fills exactly; when a tile is absent — Codex now commonly reports
 * only its weekly window, and an unlinked Claude reports none — the LEFTMOST
 * key falls out of the strip and flows back to sessions instead of leaving a
 * hole in the middle of the row.
 *
 * Its length caps usage at three physical keys. When four or five readings are
 * present, `buildUsageTiles` pairs two of them onto one key as a dual readout so
 * no real limit is dropped — the Codex 5H+7D pair first, then the two WEEKLY
 * Claude readings (7D + the per-model cap), which leaves the fast-moving 5H
 * gauge whole. Scoped per-model caps still contribute at most one tile.
 */
const USAGE_PREFERRED_POS = ['0_2', '1_2', '2_2'];

export interface DashState {
  state: string;
  /** Explicit plugin↔daemon transport state. The daemon's aggregate
   *  `state:'disconnected'` also means "connected, but no active session", so
   *  it is not sufficient to select the OFFLINE surface. */
  daemonConnected?: boolean;
  projectName: string;
  modelName: string;
  mode: string;
  agentType: string;
  /** Claude 5h window used%. **Absent means the window was not reported**, which
   *  is not the same as 0% — the API can carry one window and not the other, and
   *  folding that into a number draws a confident empty gauge for a quota that
   *  does not exist. Every consumer is hide-if-absent. */
  fiveHourPercent?: number;
  /** Claude 7d window used%. Absent = not reported (see `fiveHourPercent`). */
  sevenDayPercent?: number;
  totalTokens: number;
  totalCost: number;
  options: PromptOption[];
  currentTool: string;
  allSessions: SessionInfo[];
  dot?: DotDeckSnapshot | null;
  /** Question the live `options` belong to. Echoed back on a press so the
   *  daemon can reject an answer aimed at a question the prompt has moved past
   *  (a multi-question AskUserQuestion advances between its groups). */
  question?: string;
  /** Live PTY option cursor is navigable (❯) — drives select_option vs respond. */
  navigable?: boolean;
  /**
   * True when the 5H/7D quota is actually known (subscription data present), so a
   * read-only surface can distinguish "0% used" from "no data" instead of drawing
   * a confident empty gauge. Absent/false on surfaces that don't supply it.
   */
  usageKnown?: boolean;
  /** ISO timestamp when the 5-hour quota window resets (for a countdown). */
  fiveHourResetsAt?: string;
  /** ISO timestamp when the 7-day quota window resets (for a countdown). */
  sevenDayResetsAt?: string;
  /**
   * Per-model scoped weekly caps (e.g. the "Fable" cap) — distinct from the
   * account-wide 5H/7D. Each renders as its own tile beneath 7D; an inactive cap
   * is shown muted (never the critical ramp).
   */
  scopedLimits?: ScopedUsageLimit[];
  /** Active subscriptions (Claude / ChatGPT plan) with optional expiry. */
  subscriptions?: SubscriptionInfo[];
  /**
   * Codex (ChatGPT) rolling-window usage parsed from local rollout files.
   * `primary` ≈ the 5h window, `secondary` ≈ the weekly window — mirrors the
   * Claude 5H/7D gauges. Absent when the user runs no Codex session.
   */
  codexRateLimits?: CodexRateLimits;
  /**
   * z.ai GLM Coding Plan usage, fetched directly from the provider account.
   * Same slot grammar as `codexRateLimits`; the long window is whatever the
   * plan reports (weekly credits or the monthly MCP quota — labeled by its own
   * length, e.g. "30D"). Absent when no z.ai key is configured.
   */
  zaiRateLimits?: ZaiRateLimits;
}

export function parseState(evt: any): DashState {
  return {
    state: evt?.state ?? 'DISCONNECTED',
    daemonConnected: typeof evt?.daemonConnected === 'boolean' ? evt.daemonConnected : undefined,
    projectName: evt?.projectName ?? '',
    modelName: evt?.modelName ?? '',
    mode: evt?.mode ?? 'default',
    agentType: evt?.agentType ?? 'claude-code',
    // NOT `?? 0`: an absent window is unknown, and a zero here is indistinguishable
    // from "0% used" to every reader downstream — which is how a subscription that
    // reports only the weekly window drew a phantom "5H 0%" tile on the strip.
    fiveHourPercent: typeof evt?.fiveHourPercent === 'number' && Number.isFinite(evt.fiveHourPercent) ? evt.fiveHourPercent : undefined,
    sevenDayPercent: typeof evt?.sevenDayPercent === 'number' && Number.isFinite(evt.sevenDayPercent) ? evt.sevenDayPercent : undefined,
    totalTokens: evt?.totalTokens ?? 0,
    totalCost: evt?.totalCost ?? 0,
    // Keep the server-assigned `index`: it is what a press must send back, and
    // it is not always the array position (the PTY parser can drop entries).
    options: (evt?.options ?? []).map((o: any, i: number) =>
      typeof o === 'string'
        ? { index: i, label: o }
        : { index: typeof o?.index === 'number' ? o.index : i, label: o?.label ?? '', shortcut: o?.shortcut ?? '' },
    ),
    currentTool: evt?.currentTool ?? '',
    question: typeof evt?.question === 'string' && evt.question ? evt.question : undefined,
    dot: evt?.dot ?? null,
    allSessions: Array.isArray(evt?.allSessions) ? evt.allSessions : [],
    navigable: Boolean(evt?.navigable),
    // Prefer an explicit flag; otherwise infer from the presence of a real percent.
    usageKnown:
      evt?.usageStale === true ? false : typeof evt?.usageKnown === 'boolean'
        ? evt.usageKnown
        : evt?.fiveHourPercent != null || evt?.sevenDayPercent != null || (Array.isArray(evt?.scopedLimits) && evt.scopedLimits.length > 0),
    fiveHourResetsAt: typeof evt?.fiveHourResetsAt === 'string' ? evt.fiveHourResetsAt : undefined,
    sevenDayResetsAt: typeof evt?.sevenDayResetsAt === 'string' ? evt.sevenDayResetsAt : undefined,
    scopedLimits: Array.isArray(evt?.scopedLimits) ? (evt.scopedLimits as ScopedUsageLimit[]) : undefined,
    subscriptions: Array.isArray(evt?.subscriptions) ? evt.subscriptions : undefined,
    codexRateLimits:
      evt?.codexRateLimits && typeof evt.codexRateLimits === 'object'
        ? (evt.codexRateLimits as CodexRateLimits)
        : undefined,
    zaiRateLimits:
      evt?.zaiRateLimits && typeof evt.zaiRateLimits === 'object'
        ? (evt.zaiRateLimits as ZaiRateLimits)
        : undefined,
  };
}

// --- SVG helpers for info / usage / mode / offline tiles ---

// Shared sanitizer: strips ANSI/control chars (resvg rejects the whole SVG on
// any raw control char → blank tile) before entity-escaping.
const escXml = escSvgText;

/** Bound a label to `max` characters with an ellipsis. */
function truncateLabel(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

function gaugeBar(pct: number, width = 8): string {
  const filled = Math.round(Math.min(pct, 100) / 100 * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function gaugeColor(pct: number): string {
  return usageColor(pct);
}

export function renderUsageButton(label: string, percent: number | undefined, color: string, known = true): string {
  // When the subscription quota is unknown (no OAuth data / stale hub / a window
  // the API did not report at all), draw a muted "—" instead of a confident 0%
  // that would read as "fully available". An absent percent IS unknown, whatever
  // the caller passed for `known` — the two can only disagree by mistake.
  if (!known || percent == null) {
    const dim = '#475569';
    const elements = [
      `<text x="72" y="36" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" fill="#94a3b8">${escXml(label)}</text>`,
      `<text x="72" y="60" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="14" fill="${dim}">${escXml('░'.repeat(8))}</text>`,
      `<text x="72" y="90" text-anchor="middle" font-family="Arial,sans-serif" font-size="28" font-weight="bold" fill="${dim}">—</text>`,
      `<rect x="16" y="110" width="112" height="2" rx="1" fill="#1e293b"/>`,
    ].join('');
    return svgFrame('#0f172a', elements);
  }
  const gBar = gaugeBar(percent, 8);
  const elements = [
    `<text x="72" y="36" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" fill="#94a3b8">${escXml(label)}</text>`,
    `<text x="72" y="60" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="14" fill="${color}">${escXml(gBar)}</text>`,
    `<text x="72" y="90" text-anchor="middle" font-family="Arial,sans-serif" font-size="28" font-weight="bold" fill="#ffffff">${Math.round(percent)}%</text>`,
    `<rect x="16" y="110" width="112" height="2" rx="1" fill="#1e293b"/>`,
    `<rect x="16" y="110" width="${Math.round(112 * Math.min(percent, 100) / 100)}" height="2" rx="1" fill="${color}"/>`,
  ].join('');
  return svgFrame('#0f172a', elements);
}

/** Wide merged slot (3_2) — 288×144 SVG. Two columns: 5H | 7D. Direct-HID only. */
export function renderUsageWideSlot(fiveHourPct: number, sevenDayPct: number, known = true): string {
  const c5 = gaugeColor(fiveHourPct);
  const c7 = gaugeColor(sevenDayPct);
  // Unknown quota → "—" instead of a confident 0% (mirrors renderUsageButton).
  const pct5 = known ? `${Math.round(fiveHourPct)}%` : '—';
  const pct7 = known ? `${Math.round(sevenDayPct)}%` : '—';
  const w5 = known ? Math.round(120 * Math.min(fiveHourPct, 100) / 100) : 0;
  const w7 = known ? Math.round(120 * Math.min(sevenDayPct, 100) / 100) : 0;
  const valColor = known ? '#ffffff' : '#475569';
  const elements = [
    `<rect x="0" y="0" width="144" height="144" fill="#0f172a"/>`,
    `<rect x="144" y="0" width="144" height="144" fill="#0f172a"/>`,
    `<rect x="8" y="8" width="128" height="128" rx="8" fill="#1e293b" opacity="0.3"/>`,
    `<rect x="152" y="8" width="128" height="128" rx="8" fill="#1e293b" opacity="0.3"/>`,
    `<text x="72" y="26" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" font-weight="bold" fill="#94a3b8">5H</text>`,
    `<text x="216" y="26" text-anchor="middle" font-family="Arial,sans-serif" font-size="12" font-weight="bold" fill="#94a3b8">7D</text>`,
    `<text x="72" y="70" text-anchor="middle" font-family="Arial,sans-serif" font-size="32" font-weight="bold" fill="${valColor}">${pct5}</text>`,
    `<text x="216" y="70" text-anchor="middle" font-family="Arial,sans-serif" font-size="32" font-weight="bold" fill="${valColor}">${pct7}</text>`,
    `<rect x="12" y="132" width="120" height="2" rx="1" fill="#1e293b"/>`,
    `<rect x="156" y="132" width="120" height="2" rx="1" fill="#1e293b"/>`,
    `<rect x="12" y="132" width="${w5}" height="2" rx="1" fill="${c5}"/>`,
    `<rect x="156" y="132" width="${w7}" height="2" rx="1" fill="${c7}"/>`,
  ].join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="288" height="144" viewBox="0 0 288 144">${elements}</svg>`;
}

// --- Full-bleed level-fill usage gauge (canonical D200H/Ulanzi usage tile) -----
// Mirrors the Stream Deck redesign (plugin/src/renderers/usage-gauge.ts)
// replicated here so shared has no plugin/ dependency. The ENTIRE tile is the
// gauge: a full-width band rises from the bottom by `usedPercent` so the tile
// fills as the agent burns its window. The fill colour is a vivid SEVERITY ramp
// (green → amber → red); agent identity rides the provider's BRAND LOGO (Claude
// terracotta / Codex blue) in the top-right corner, NOT the fill colour. The
// headline used% + reset countdown sit on a solid dark chip (painted over the
// fill) so they stay legible at any fill height — no reliance on a halo.

/** Reset countdown ("2h13m" / "6d4h") from an ISO instant; "" when unknown. */
function formatResetCountdown(iso?: string): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diff = t - Date.now();
  if (diff <= 0) return 'now';
  const totalH = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  if (totalH >= 24) {
    const days = Math.floor(totalH / 24);
    const remainH = totalH % 24;
    return remainH > 0 ? `${days}d${remainH}h` : `${days}d`;
  }
  return totalH > 0 ? `${totalH}h${m}m` : `${m}m`;
}

/** Large, unmistakable Luna state tile used in place of the Codex gauge. */
export function renderLunaReserveTile(reserve: CodexLunaReserve): string {
  const W = 144, H = 144, BG = UI.popupBgDeep, MOON = UI.attn, DIM = UI.idleDark;
  const used = Math.max(0, Math.min(100, reserve.usedPercent));
  const remaining = Math.round(100 - used);
  const active = reserve.available !== false && remaining > 0;
  const moon = active ? MOON : DIM;
  const reset = formatResetCountdown(reserve.regularResetsAt ?? reserve.resetsAt);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<rect width="${W}" height="${H}" rx="12" fill="${BG}"/>`
    + `<text x="12" y="17" font-family="JetBrains Mono, monospace" font-size="11" font-weight="bold" fill="${Tide.s50}">CODEX</text>`
    + `<circle cx="126" cy="13" r="9" fill="${UI.popupBgMid}" opacity="0.8"/>`
    + `<g transform="translate(117,4) scale(0.75) translate(0,0)"><path d="${CODEX_LOGO_PATH}" fill="${Brand.codex}" fill-rule="evenodd"/></g>`
    + `<circle cx="72" cy="57" r="29" fill="${moon}"/>`
    + `<circle cx="60" cy="51" r="29" fill="${BG}"/>`
    + (active
      ? remainingPercentSvgText({ x: 72, y: 103, size: 27, fill: usageColor(used), remaining })
      : `<text x="72" y="103" text-anchor="middle" font-family="Arial,sans-serif" font-size="27" font-weight="bold" fill="${usageColor(used)}">EMPTY</text>`)
    + `<text x="72" y="121" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10" font-weight="bold" fill="${DIM}">LUNA RESERVE</text>`
    + (reset ? `<text x="72" y="138" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10" fill="${DIM}">RESET IN ${escXml(reset)}</text>` : '')
    + `</svg>`;
}

/**
 * Purchased-credit tile used in place of the Codex gauges once a plan window
 * is exhausted and a balance remains (`selectedCodexCredits`). A balance is a
 * count with no cap, so no severity ramp and no fill; the reset line says when
 * the plan window returns and credits stop being spent.
 */
export function renderCodexCreditsTile(credits: SelectedCodexCredits): string {
  const W = 144, H = 144, BG = UI.popupBgDeep, DIM = UI.idleDark;
  const reset = formatResetCountdown(credits.regularResetsAt);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<rect width="${W}" height="${H}" rx="12" fill="${BG}"/>`
    + `<text x="12" y="17" font-family="JetBrains Mono, monospace" font-size="11" font-weight="bold" fill="${Tide.s50}">CODEX</text>`
    + `<circle cx="126" cy="13" r="9" fill="${UI.popupBgMid}" opacity="0.8"/>`
    + `<g transform="translate(117,4) scale(0.75) translate(0,0)"><path d="${CODEX_LOGO_PATH}" fill="${Brand.codex}" fill-rule="evenodd"/></g>`
    + creditCoinSvg(72, 57, 26, UI.attn, BG)
    + `<text x="72" y="104" text-anchor="middle" font-family="Arial,sans-serif" font-size="29" font-weight="bold" fill="${Tide.s50}">${escXml(formatCreditBalance(credits.balance))}</text>`
    + `<text x="72" y="121" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10" font-weight="bold" fill="${Tide.s50}">CREDITS LEFT</text>`
    + (reset ? `<text x="72" y="138" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10" fill="${DIM}">RESET IN ${escXml(reset)}</text>` : '')
    + `</svg>`;
}

/** Agent brand colours (Brand tokens) used to tint the provider logo. */
const USAGE_BRAND_COLOR: Partial<Record<'claude' | 'codex' | 'zai', string>> = {
  claude: Brand.claudeCode,
  codex: Brand.codex,
  zai: Brand.zai,
};

/** Canonical provider brand mark paths per agent. viewBox is 24 except z.ai,
 *  whose upstream mark (design/brand/zai.svg) carries its own 30-unit box. */
const USAGE_BRAND_LOGO: Partial<Record<'claude' | 'codex' | 'zai', string[]>> = {
  claude: [CLAUDE_LOGO_PATH],
  codex: [CODEX_LOGO_PATH],
  zai: ZAI_LOGO_PATHS,
};

const USAGE_BRAND_VIEWBOX: Record<'claude' | 'codex' | 'zai', number> = {
  claude: 24,
  codex: 24,
  zai: ZAI_LOGO_VIEWBOX,
};

/**
 * Provider brand mark for the top-right corner (the agent identity). Path set
 * scaled to `size`, centred on (cx,cy), filled with the brand colour, over
 * a subtle dark scrim circle so it survives a ~100% fill. `dim` greys it.
 * Every mark is the upstream geometry (design/brand/*.svg) — never redrawn.
 */
function usageBrandLogo(agent: 'claude' | 'codex' | 'zai', cx: number, cy: number, size: number, dim: boolean): string {
  const logoPaths = USAGE_BRAND_LOGO[agent];
  const brandColor = USAGE_BRAND_COLOR[agent];
  if (!logoPaths || !brandColor) return '';
  const box = USAGE_BRAND_VIEWBOX[agent];
  const s = size / box;
  const color = dim ? '#64748b' : brandColor;
  return `<circle cx="${cx}" cy="${cy}" r="${(size / 2 + 3).toFixed(1)}" fill="#0b1220" opacity="0.55"/>`
    + `<g transform="translate(${cx},${cy}) scale(${s.toFixed(3)}) translate(${-box / 2},${-box / 2})">`
    + logoPaths.map((p) => `<path d="${p}" fill="${color}"/>`).join('')
    + `</g>`;
}

/** Severity ramp by USED percent: <70 green, 70–<90 amber, ≥90 red. */
function usageRampColor(used: number, stale = false, inactive = false): { fill: string; hi: string } {
  const fill = usageColor(used, { muted: stale, inactive });
  return { fill, hi: fill };
}

/**
 * Compact label for a rolling-window length in minutes, mirroring the Swift
 * `TopologyRail.windowLabel`: whole days → "Nd" (10080 → "7D"), whole hours →
 * "Nh" (300 → "5H"), else "Nm". Codex now sometimes reports the weekly window
 * in the `primary` slot with `secondary` null, so usage gauges MUST label by a
 * window's own length, never by its slot position — otherwise the 7D gauge
 * silently vanishes and the weekly window is mislabelled "5H".
 */
export function usageWindowLabel(windowMinutes: number | undefined): string {
  if (!windowMinutes || windowMinutes <= 0) return '';
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440}D`;
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60}H`;
  return `${windowMinutes}M`;
}

/**
 * Which gauge bucket ('5h' short vs '7d' long) a rolling window belongs to,
 * derived from its length (≥ a day → long) so the clip id / styling is right
 * regardless of whether the window arrived in the primary or secondary slot.
 */
export function usageWindowKind(windowMinutes: number | undefined): '5h' | '7d' {
  return (windowMinutes ?? 0) >= 1440 ? '7d' : '5h';
}

export interface UsageTankData {
  agent: 'claude' | 'codex' | 'zai';
  /** Rolling window this tile represents (drives the clip id + label fallback). */
  window: '5h' | '7d';
  /** Tile label, e.g. "5H", "7D". Agent identity rides the brand dot, not a prefix. */
  label: string;
  /** Percent of the window already CONSUMED (0–100). Fill rises with this. */
  usedPercent: number;
  /** ISO-8601 reset instant for the countdown. */
  resetsAt?: string;
  /** False → no live quota: dark tile + dim label + "—" instead of a gauge. */
  known?: boolean;
  /** Codex snapshot expired: keep last-known % but desaturate the fill and show
   *  a "stale" marker instead of a (misleading) "now" countdown. */
  stale?: boolean;
  /** Replaces the countdown and dims the tile. Carries the Codex freshness note
   *  ("stale" for an ended window, "3h ago" for an aged-but-live snapshot) from
   *  `codexUsageFootnote`, so an old reading can't pass for a live one. */
  footnote?: string;
  /** Non-binding per-model scoped cap: fill drops to the informational cyan,
   *  never the critical ramp, regardless of percent (issue #99). */
  inactive?: boolean;
}

export function renderUsageGauge(data: UsageTankData): string {
  const W = 144, H = 144, RX = 12;
  const known = data.known !== false;
  const agent = data.agent;
  const label = data.label || data.window.toUpperCase();
  const BG = '#0f172a', LABEL_DIM = '#64748b', TEXT_DIM = '#475569';
  const HEADLINE = '#ffffff', COUNTDOWN = '#ffffff';
  const clipId = `ugauge-${agent}-${data.window}`;
  const clip = `<defs><clipPath id="${clipId}"><rect x="0" y="0" width="${W}" height="${H}" rx="${RX}"/></clipPath></defs>`;
  const bg = `<rect width="${W}" height="${H}" rx="${RX}" fill="${BG}"/>`;
  const logo = usageBrandLogo(agent, 124, 22, 26, !known);

  if (!known) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
      + clip + bg
      + `<text x="14" y="36" font-family="JetBrains Mono, monospace" font-size="26" font-weight="bold" fill="${LABEL_DIM}">${escXml(label)}</text>`
      + logo
      + `<text x="72" y="94" text-anchor="middle" font-family="Arial,sans-serif" font-size="44" font-weight="bold" fill="${TEXT_DIM}">—</text></svg>`;
  }

  const stale = data.stale === true;
  // An aged snapshot is dimmed exactly like an expired one — the number is not
  // current either way — but it keeps its own footnote ("3h ago") rather than
  // claiming the window ended, and it is never dropped by the caller.
  const dim = stale || (data.footnote != null && data.footnote !== '');
  const used = Math.max(0, Math.min(100, data.usedPercent));
  const ramp = usageRampColor(used, dim, data.inactive === true);
  const fillH = Math.round((H * used) / 100);
  const fillY = H - fillH;
  // Subtle level tint (low opacity) + crisp 3px level line — no dark overlay.
  // Stale = extra-faint tint so it reads as "not current".
  const fillOpacity = dim ? 0.22 : 0.38;
  const fill = fillH > 0
    ? `<g clip-path="url(#${clipId})">`
        + `<rect x="0" y="${fillY}" width="${W}" height="${fillH}" fill="${ramp.fill}" opacity="${fillOpacity}"/>`
        + `<rect x="0" y="${fillY}" width="${W}" height="3" fill="${ramp.fill}"/>`
      + `</g>`
    : '';
  // Expired window: muted "stale" marker instead of the (absent) countdown; the
  // % stays last-known but dims so it doesn't read as live.
  const reset = data.footnote || (stale ? 'stale' : formatResetCountdown(data.resetsAt));
  const pctColor = dim ? LABEL_DIM : HEADLINE;
  const resetColor = dim ? LABEL_DIM : COUNTDOWN;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + clip + bg + fill
    + `<text x="14" y="36" font-family="JetBrains Mono, monospace" font-size="26" font-weight="bold" fill="${dim ? LABEL_DIM : HEADLINE}">${escXml(label)}</text>`
    + logo
    + `<text x="72" y="92" text-anchor="middle" font-family="Arial,sans-serif" font-size="46" font-weight="bold" fill="${pctColor}">${Math.round(used)}<tspan font-size="24">%</tspan></text>`
    + (reset ? `<text x="72" y="122" text-anchor="middle" font-family="Arial,sans-serif" font-size="17" font-weight="bold" fill="${resetColor}">${escXml(reset)}</text>` : '')
    + `</svg>`;
}

/**
 * Two rolling windows compacted into one physical key. The D200H reserves only
 * the three keys left of its wide clock, so Claude 5H/7D + Codex 5H/7D cannot
 * be represented as four independent tiles. Compacting a provider pair keeps
 * every real window visible without stealing the clock or dropping a limit.
 */
export function renderUsagePairGauge(agent: 'claude' | 'codex' | 'zai', windows: [UsageTankData, UsageTankData] | [UsageTankData, UsageTankData, UsageTankData]): string {
  const W = 144, H = 144, RX = 12;
  const bg = `<rect width="${W}" height="${H}" rx="${RX}" fill="${UI.popupBgMid}"/>`;
  const logo = usageBrandLogo(agent, 128, 16, 16, false);
  const rows = windows.map((window, index) => {
    const used = Math.max(0, Math.min(100, window.usedPercent));
    const dim = window.stale === true || Boolean(window.footnote);
    const ramp = usageRampColor(used, dim, window.inactive === true);
    const dense = windows.length === 3;
    const y = index * (H / windows.length);
    const headlineY = dense ? 20 : 29;
    const resetY = dense ? 34 : 51;
    const barY = dense ? 41 : 62;
    const reset = window.footnote || (window.stale ? 'stale' : formatResetCountdown(window.resetsAt));
    const textColor = dim ? UI.ttyDim : Tide.s50;
    const barW = Math.round(120 * used / 100);
    // The label and the right-aligned value share one 144px row, so a long label
    // beside a 3-digit percent collides ("FABLE100%"). Window labels are 2 chars
    // ("5H"/"7D") and never hit this; a scoped cap's name (up to 6) does, and it
    // is exactly the pairing this renderer now carries. Shrink the label rather
    // than truncate a name the user has to recognise.
    const labelSize = window.label.length >= 5 ? 14 : (dense ? 16 : 18);
    return `<text x="12" y="${y + headlineY}" font-family="JetBrains Mono, monospace" font-size="${labelSize}" font-weight="bold" fill="${textColor}">${escXml(window.label)}</text>`
      + `<text x="100" y="${y + headlineY}" text-anchor="end" font-family="IBM Plex Sans, sans-serif" font-size="20" font-weight="bold" fill="${textColor}">${Math.round(used)}</text>`
      + `<text x="102" y="${y + headlineY}" font-family="IBM Plex Sans, sans-serif" font-size="12" font-weight="bold" fill="${textColor}">%</text>`
      + (reset ? `<text x="12" y="${y + resetY}" font-family="JetBrains Mono, monospace" font-size="11" font-weight="bold" fill="${textColor}">${escXml(reset)}</text>` : '')
      + `<rect x="12" y="${y + barY}" width="120" height="3" rx="1.5" fill="${UI.ttyFaint}"/>`
      + (barW > 0 ? `<rect x="12" y="${y + barY}" width="${barW}" height="3" rx="1.5" fill="${ramp.fill}" opacity="${dim ? 0.55 : 1}"/>` : '');
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + bg + windows.slice(1).map((_, i) => `<rect x="8" y="${(i + 1) * H / windows.length - 1}" width="128" height="1" fill="${UI.ttyFaint}"/>`).join('') + rows + logo + `</svg>`;
}

/**
 * Codex credit-based plans (e.g. `limit_id: "premium"`) report null 5h/7d
 * windows and convey usage via a credits balance instead. Render a flat readout
 * tile — limit label + balance (or ∞ when unlimited) — matching the gauge frame
 * so it sits alongside the Claude gauges without a false "%" affordance.
 */
export function renderCreditsTile(data: { limitId?: string; balance?: string; unlimited?: boolean }): string {
  const W = 144, H = 144, RX = 12;
  const BG = '#0f172a', HEADLINE = '#ffffff';
  const label = (data.limitId || 'CREDITS').toUpperCase();
  const value = data.unlimited ? '∞' : (data.balance ?? '—');
  const valueSize = value.length > 5 ? 32 : value.length > 3 ? 40 : 50;
  const logo = usageBrandLogo('codex', 124, 22, 26, false);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`
    + `<rect width="${W}" height="${H}" rx="${RX}" fill="${BG}"/>`
    + `<text x="14" y="36" font-family="JetBrains Mono, monospace" font-size="20" font-weight="bold" fill="${HEADLINE}">${escXml(label)}</text>`
    + logo
    + `<text x="72" y="100" text-anchor="middle" font-family="Arial,sans-serif" font-size="${valueSize}" font-weight="bold" fill="${HEADLINE}">${escXml(value)}</text>`
    + `<text x="72" y="126" text-anchor="middle" font-family="Arial,sans-serif" font-size="14" font-weight="bold" fill="#94a3b8">CREDITS</text>`
    + `</svg>`;
}

/**
 * Usage tiles for the session deck, in placement order. Every tile is
 * hide-if-absent: Claude 5H/7D appear only when that window's quota is actually
 * known, and each present Codex window (labelled by its own length, not its
 * primary/secondary slot) only when present in
 * `codexRateLimits`. An unlinked or partial usage state therefore emits fewer
 * (or zero) tiles, so `buildList` reserves fewer keys and the freed slots flow
 * to session tiles instead of leaving reserved "—" ghost gauges behind.
 * Credit-based plans (null windows) get a single credits readout tile instead.
 * Each tile re-fetches quota on press.
 *
 * `budget` is how many keys usage may occupy: the strip's three, plus — when
 * the session roster leaves keys free — the leftover keys (#349: remaining
 * button space hosts usage efficiently, one window per key instead of
 * compacted pairs).
 */
function buildUsageTiles(state: DashState, budget: number = USAGE_PREFERRED_POS.length, weeklyMode: ClaudeWeeklyMode = 'both', zaiMode: ZaiPairMode = 'both'): SessionDeckCell[] {
  const action: DeckAction = { kind: 'command', command: { type: 'query_usage' } };
  const known = state.usageKnown !== false;
  const claudeWindows: UsageTankData[] = [];
  if (known && state.fiveHourPercent != null) {
    claudeWindows.push({ agent: 'claude', window: '5h', label: '5H', usedPercent: state.fiveHourPercent, resetsAt: state.fiveHourResetsAt, known: true });
  }
  if (known && state.sevenDayPercent != null) {
    claudeWindows.push({ agent: 'claude', window: '7d', label: '7D', usedPercent: state.sevenDayPercent, resetsAt: state.sevenDayResetsAt, known: true });
  }
  // Only the worst scoped cap reaches the keypad. It always shares the weekly
  // key; the SD+ encoder can zoom into additional scoped caps separately.
  const cx = state.codexRateLimits;
  const luna = selectedLunaReserve(cx);
  // Purchased credits being spent once a plan window is exhausted. Like the
  // Luna reserve it replaces the Codex windows; when both are live they are
  // separate keys, and the reserve is the one that yields if the strip is full.
  const spending = selectedCodexCredits(cx);
  const spendingTile: SessionDeckCell | undefined = spending
    ? { svg: renderCodexCreditsTile(spending), action }
    : undefined;
  let lunaTile: SessionDeckCell | undefined = luna
    ? { svg: renderLunaReserveTile(luna), action }
    : undefined;
  const allCodexWindows = [cx?.primary, cx?.secondary].filter((w): w is CodexRateLimitWindow => w != null);
  const worstScoped = known ? state.scopedLimits?.[0] : undefined;
  const scopedClaims = scopedLimitClaimsUsageKey(worstScoped, allCodexWindows.length);
  const codexWindows = luna || spending ? [] : codexWindowsBeside(allCodexWindows, scopedClaims);
  // Keep the cap as data so every mode uses the same renderer and severity.
  const scopedTank: UsageTankData | undefined = scopedClaims && worstScoped
    ? {
        agent: 'claude', window: '7d', label: formatScopedLabel(worstScoped.label, 6),
        usedPercent: worstScoped.percent, resetsAt: worstScoped.resetsAt, known: true,
        inactive: worstScoped.active !== true,
      }
    : undefined;
  // Codex windows carry the same short "5H"/"7D" labels — the brand dot conveys
  // the agent, not a "CX " prefix. Label each present window by its own length
  // (windowMinutes), never by slot: Codex now sometimes reports the weekly
  // (10080-min) window as `primary` with `secondary` null, so a slot-based "7D
  // = secondary" would drop the gauge entirely.
  const codexWindowData: UsageTankData[] = codexWindows.map((w) => ({
    agent: 'codex',
    window: usageWindowKind(w.windowMinutes),
    label: usageWindowLabel(w.windowMinutes) || '5H',
    usedPercent: w.usedPercent,
    resetsAt: w.resetsAt,
    known: true,
    stale: w.stale === true,
    footnote: codexUsageFootnote(w, cx?.capturedAt)?.text,
  }));

  // z.ai windows ride the same tank grammar — the MCP tool-call quota is
  // labeled by its QUANTITY ("MCP"), never by its length, so it can never
  // read as token usage; token windows label by their own length ("5H"/"7D").
  const zr = state.zaiRateLimits;
  const zaiWindowData: UsageTankData[] = [zr?.primary, zr?.secondary]
    .filter((w): w is ZaiWindow => w != null)
    .map((w) => ({
      agent: 'zai' as const,
      window: usageWindowKind(w.windowMinutes),
      label: w.quantity === 'mcp' ? 'MCP' : (usageWindowLabel(w.windowMinutes) || '5H'),
      usedPercent: w.usedPercent,
      resetsAt: w.resetsAt,
      known: true,
      stale: w.stale === true,
      footnote: codexUsageFootnote(w, zr?.capturedAt)?.text,
    }));

  // Compact only as much as the fixed three-key strip requires. In the common
  // Plus shape, Claude keeps its two familiar tiles and Codex 5H+7D share one.
  // If a binding scoped cap also exists, Claude compacts too, preserving all
  // five readings in three physical keys.
  // A credits readout needs a reading. A windowless block that carries only a
  // limit id (a voided or not-yet-read Codex snapshot, `{ limitId: 'codex' }`)
  // rendered as "CODEX —" — a key that looked like a broken Codex control and
  // said nothing (Ulanzi QA, 2026-10-19). No balance and no unlimited flag is no
  // data, so the provider takes no key; retain-on-absent still holds upstream,
  // because a block whose later frame brings a balance draws it again.
  const creditsTile: SessionDeckCell | undefined = !cx?.primary && !cx?.secondary
    && (cx?.credits?.balance != null || cx?.credits?.unlimited === true)
    ? { svg: renderCreditsTile({ limitId: cx.limitId, balance: cx.credits?.balance, unlimited: cx.credits?.unlimited }), action }
    : undefined;
  const pairedWeekly = scopedTank != null && claudeWindows.some(w => w.window === '7d');
  const baseCount = claudeWindows.length + codexWindowData.length + zaiWindowData.length
    + (scopedTank ? 1 : 0) - (pairedWeekly ? 1 : 0) + (creditsTile ? 1 : 0) + (spendingTile ? 1 : 0);
  // Credits outrank the reserve: they are what the account is spending.
  if (spendingTile && lunaTile && baseCount + 1 > budget) lunaTile = undefined;
  const logicalCount = baseCount + (lunaTile ? 1 : 0);
  const compactCodex = logicalCount > budget && codexWindowData.length === 2;
  const afterCodex = logicalCount - (compactCodex ? 1 : 0);
  // z.ai folds next, ahead of Claude: Claude's 5H is the reading a user
  // glances at mid-session, while z.ai's 5H and MCP quota read fine on one
  // key whose press cycles both → 5H → MCP (like the weekly key below).
  const compactZai = afterCodex > budget && zaiWindowData.length === 2;
  const afterZai = afterCodex - (compactZai ? 1 : 0);
  const stillOverflows = afterZai > budget;
  // Weekly readings always share one key. 5H is the
  // window that actually moves during a session — it is the reading a user
  // glances at — while 7D and the per-model weekly cap are both weekly and are
  // read together anyway. So the cap pairs with 7D and 5H keeps its full gauge,
  // rather than 5H+7D pairing and the cap taking a whole key to itself.
  const pairScopedWith7D = pairedWeekly;
  const compactClaude = stillOverflows && !pairScopedWith7D && claudeWindows.length === 2;
  // Third step of the same cascade: with all three providers live the strip is
  // 6 logical readings on 3 keys, and every provider compacts to one pair tile
  // — nothing is dropped, each key keeps one provider's two windows.
  const afterClaude = afterZai - (compactClaude ? 1 : 0);
  // Seven readings (Claude + its scoped cap, Codex, z.ai) need one
  // three-row Claude tile at the tightest budget; never truncate a provider.
  const compactAllClaude = scopedTank != null && claudeWindows.length > 0
    && afterClaude > budget;
  const cellsFor = (agent: 'claude' | 'codex' | 'zai', windows: UsageTankData[], compact: boolean): SessionDeckCell[] => {
    if (compact && windows.length === 2) {
      return [{ svg: renderUsagePairGauge(agent, [windows[0], windows[1]]), action }];
    }
    return windows.map((window) => ({ svg: renderUsageGauge(window), action }));
  };

  // Order is `USAGE_STRIP_ORDER` (Claude → scoped cap → Codex → z.ai →
  // credits) and is the same whether or not the cap is currently binding:
  // `active` drives the ramp, never the seat. See `scopedLimitClaimsUsageKey`.
  const weekly = claudeWindows.find(w => w.window === '7d');
  const selectedWeekly = claudeWeeklyReadings(weekly, scopedTank, weeklyMode);
  const weeklyAction: DeckAction = scopedTank && weekly ? { kind: 'weekly-mode' } : action;
  const renderReadings = (windows: UsageTankData[], press: DeckAction): SessionDeckCell => ({
    svg: windows.length === 3 ? renderUsagePairGauge('claude', [windows[0], windows[1], windows[2]])
      : windows.length === 2 ? renderUsagePairGauge('claude', [windows[0], windows[1]])
      : renderUsageGauge(windows[0]),
    action: press,
  });
  const five = claudeWindows.find(w => w.window === '5h');
  const tiles: SessionDeckCell[] = [];
  if (compactAllClaude || compactClaude) {
    const readings = [...(five ? [five] : []), ...selectedWeekly];
    if (readings.length) tiles.push(renderReadings(readings, weeklyAction));
  } else {
    if (five) tiles.push({ svg: renderUsageGauge(five), action });
    if (selectedWeekly.length) tiles.push(renderReadings(selectedWeekly, weeklyAction));
  }
  tiles.push(...cellsFor('codex', codexWindowData, compactCodex));
  if (compactZai) {
    const readings = zaiPairReadings(zaiWindowData[0], zaiWindowData[1], zaiMode);
    tiles.push({
      svg: readings.length === 2 ? renderUsagePairGauge('zai', [readings[0], readings[1]]) : renderUsageGauge(readings[0]),
      action: { kind: 'zai-mode' },
    });
  } else {
    tiles.push(...cellsFor('zai', zaiWindowData, false));
  }
  if (spendingTile) tiles.push(spendingTile);
  if (lunaTile) tiles.push(lunaTile);
  if (creditsTile) tiles.push(creditsTile);
  return tiles;
}

// ============================================================================
// Session-centric two-level deck (v4) — the canonical AgentDeck layout.
// List view: one session per key (fixed position, awaiting emphasized).
// Detail view: press a session → keys reflow to its options / permission /
// quick-actions + BACK + STOP. Stateless; the caller tracks the DeckView.
// Addresses keys by `col_row`, laid out over whatever positions the device has.
// ============================================================================

/** A press resolves to a daemon command and/or a local view change. */
export type DeckAction =
  | { kind: 'open-panel'; agent?: AgentKey }
  | { kind: 'open'; sessionId: string }   // enter detail (+ focus_session)
  | { kind: 'locate' }
  | { kind: 'open-gateway' }
  | { kind: 'back' }                      // return to list
  | { kind: 'weekly-mode' }              // cycle 7D + scoped / 7D / scoped
  | { kind: 'zai-mode' }                 // cycle z.ai 5H + MCP / 5H / MCP
  | { kind: 'page'; delta: number }       // paginate current view
  | { kind: 'command'; command: ButtonCommand }
  | { kind: 'decision'; sessionId: string; promptInstanceId: string; question: string; index: number }
  | { kind: 'launch' }                    // daemon down → open the companion app locally
  | { kind: 'picker-open'; key: SessionSetting['key'] }  // open an agent-native setting picker (#463)
  | { kind: 'setting-select'; sessionId: string; key: SessionSetting['key']; value: string | null }
  | { kind: 'picker-close' }              // leave the picker, stay on the session
  | null;

export interface SessionDeckCell { svg: string; action: DeckAction; }

export interface DeckView {
  decision?: DeckDecisionReceipt;
  agentKeys?: readonly AgentKey[];
  panelMode?: PanelMode;
  panelBadge?: PanelBadge;
  panelAppearance?: import('./dot-appearance.js').DotAppearance;
  mode: 'list' | 'detail';
  openSessionId?: string;
  canReveal?: boolean;
  revealStatus?: string;
  page?: number;
  /** Open agent-native setting picker on the detail view (#463). */
  picker?: SessionSetting['key'];
  /** The open session's latest `session_settings` answer — the agent's own values. */
  settings?: import('./session-settings-client.js').SessionSettingsSnapshot;
  animFrame?: number;
  animated?: boolean;
  /**
   * Host push-to-talk capture state (daemon `voice_state` events). Drives the
   * detail-view VOICE tile: idle → "hold to talk", recording → "● listening",
   * transcribing → inert. Purely cosmetic on the D200H: the capture is started
   * and stopped by the key's own keydown/keyUp, so a tile that has not caught
   * up cannot strand a recording.
   */
  voiceState?: 'idle' | 'recording' | 'transcribing' | 'error';
  voiceDeliveryStatus?: import('./protocol.js').VoiceDeliveryStatus;
  voiceDeliverySessionId?: string;
  /**
   * Opt-in: pin the last two list-view positions to 5H/7D subscription-usage
   * tiles (the global quota gauges). Used by surfaces with no encoder LCD to
   * carry usage (Ulanzi D200H, classic Stream Deck). Off by default so other
   * consumers keep the full grid for sessions.
   */
  showUsage?: boolean;
  /**
   * Caller-held list order: session ids in the order their keys should appear
   * (an explicit `weight` still outranks it). The Ulanzi plugin passes the order
   * in which it first saw each session, so a new session appends instead of
   * jumping ahead of an older one by agent kind. Omitted, the list uses
   * `sortSessions` exactly as every other surface does.
   */
  sessionOrder?: string[];
  claudeWeeklyMode?: ClaudeWeeklyMode;
  /** Which z.ai reading a folded z.ai key shows (`buildUsageTiles`). */
  zaiPairMode?: ZaiPairMode;
}

/** Row-major position order ("0_0","1_0",…,"4_2"). */
function sortPositions(positions: string[]): string[] {
  // One key, one cell: the deck is a Map keyed by position, so a position listed
  // twice (two Studio instances reporting the same key) would be written twice
  // and the later, emptier cell would win — a blank row on the device.
  return [...new Set(positions)].sort((a, b) => {
    const [ac, ar] = a.split('_').map(Number);
    const [bc, br] = b.split('_').map(Number);
    return ar !== br ? ar - br : ac - bc;
  });
}

const awaitingState = (s?: string) => !!s && s.toLowerCase().startsWith('awaiting');
const processingState = (s?: string) => s?.toLowerCase() === 'processing';

/** Small colored action tile (Allow/Deny/Always/quick-action). */
/**
 * Host push-to-talk tile. The deck contributes the button; the daemon owns
 * mic, on-device STT and spoken reply (host speakers), and delivery reuses
 * the device-voice ladder.
 *
 * HOLD to talk, like the Stream Deck key: the plugin drives this from the
 * device's keydown/keyUp pair, not from `run`. It was a tap toggle until
 * 2026-08-08, which meant the stop lived on a tile that had to be repainted
 * first — a user who held the key never stopped the capture and it ran to the
 * daemon's 30 s cap. The commands below stay on the cells so the layout still
 * declares what the key does; the press path no longer needs the tile to have
 * flipped.
 */
function voiceTile(view: DeckView, sid: string, session?: SessionInfo): SessionDeckCell {
  const state = view.voiceState ?? 'idle';
  const preset = buildVoicePreset(state,
    view.voiceDeliverySessionId === sid ? view.voiceDeliveryStatus : undefined, session);
  return {
    svg: renderPresetButton(preset.label, preset.iconSvg, preset.color, preset.textColor, preset.subtitle),
    action: state === 'transcribing' ? null : { kind: 'command', command: {
      type: 'voice', action: state === 'recording' ? 'stop' : 'start', sessionId: sid,
    } },
  };
}

/** "What is it doing right now" readout (#463) from row facts; null when the row says nothing. */
function nowTile(sess: SessionInfo | undefined, processing = false): SessionDeckCell | null {
  const now = sessionNowSummary(sess, processing);
  if (!now) return null;
  return {
    svg: renderInfoSlot(now.label, now.subtitle ? truncateLabel(now.subtitle, 22) : undefined, 'activity', 'info', now.detail),
    action: null,
  };
}

/** The value in effect for `key`, in the agent's own words. */
function settingCurrentLabel(key: SessionSetting['key'], settings: DeckView['settings']): string | undefined {
  const setting = settings?.settings.find((x) => x.key === key);
  if (!setting?.current) return undefined;
  return sessionSettingOptionLabel(setting.options.find((o) => o.id === setting.current) ?? { id: setting.current });
}

const GATEWAY_ICON_SVG = [
  `<rect x="30" y="16" width="84" height="64" rx="6" fill="none" stroke="#94a3b8" stroke-width="2"/>`,
  `<line x1="30" y1="30" x2="114" y2="30" stroke="#94a3b8" stroke-width="1.5"/>`,
  `<circle cx="40" cy="23" r="2.5" fill="#ef4444"/>`,
  `<circle cx="48" cy="23" r="2.5" fill="#fbbf24"/>`,
  `<circle cx="56" cy="23" r="2.5" fill="#4ade80"/>`,
  `<g transform="translate(52,34) scale(1.65)" fill="#ff4d4d" fill-rule="evenodd" clip-rule="evenodd">`,
  `<defs><linearGradient id="oc-btn-g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ff4d4d"/><stop offset="100%" stop-color="#991b1b"/></linearGradient></defs>`,
  ...OPENCLAW_LOGO_PATHS.map((path) => `<path d="${path}" fill="url(#oc-btn-g)"/>`),
  `</g>`,
].join('');

export function renderGatewayButton(): string {
  return renderPresetButton('GATEWAY', GATEWAY_ICON_SVG, '#1a0f2e', '#c084fc');
}

function openClawControls(view: DeckView, session: SessionInfo): SessionDeckCell[] {
  return [
    settingOpenTile('model', view.settings, session.modelName),
    { svg: renderGatewayButton(), action: { kind: 'open-gateway' } },
    settingOpenTile('effort', view.settings),
  ];
}

function settingOpenTile(key: SessionSetting['key'], settings: DeckView['settings'], fallbackModel?: string): SessionDeckCell {
  const current = settingCurrentLabel(key, settings) ?? (key === 'model' ? fallbackModel : undefined);
  const subtitle = current ? truncateLabel(key === 'model' ? aliasModelName(current) : current, 16) : 'choose';
  return {
    svg: renderStatusCard({ icon: key === 'model' ? 'model' : 'mode', label: key === 'model' ? 'MODEL' : 'THINKING', subtitle, tone: 'action' }),
    action: { kind: 'picker-open', key },
  };
}

/** Picker cells: LOADING until the agent answers; then DEFAULT (clears the
 *  override) when the agent names a default, and every option it offers. */
function settingPickerCells(key: SessionSetting['key'], settings: DeckView['settings'], sid: string): SessionDeckCell[] {
  const icon: StatusIconKind = key === 'model' ? 'model' : 'mode';
  const setting = settings?.settings.find((x) => x.key === key);
  if (settings?.pending) return [{ svg: renderInfoSlot(settings.pending === 'set' ? 'SAVING' : 'LOADING', 'waiting for daemon', icon, 'info'), action: null }];
  if (!setting) {
    return [{
      svg: settings
        ? renderInfoSlot('UNAVAILABLE', settings.error ? truncateLabel(settings.error, 22) : 'not offered', icon, 'muted')
        : renderInfoSlot('LOADING', key === 'model' ? 'models' : 'levels', icon, 'info'),
      action: null,
    }];
  }
  const labelOf = (id: string) => sessionSettingOptionLabel(setting.options.find((o) => o.id === id) ?? { id });
  const choose = (value: string | null): DeckAction => ({
    kind: 'setting-select', sessionId: sid, key, value,
  });
  const cells: SessionDeckCell[] = [];
  if (settings?.error) {
    cells.push({ svg: renderInfoSlot('REFUSED', truncateLabel(settings.error, 22), icon, 'warning'), action: null });
  }
  if (setting.default) {
    cells.push({ svg: renderStatusCard({ icon, label: 'DEFAULT', subtitle: truncateLabel(labelOf(setting.default), 18), tone: 'idle' }), action: choose(null) });
  }
  for (const option of setting.options) {
    const isCurrent = option.id === setting.current;
    const raw = sessionSettingOptionLabel(option);
    cells.push({
      svg: renderStatusCard({
        icon,
        label: truncateLabel(key === 'model' ? aliasModelName(raw) : raw, 14),
        subtitle: isCurrent ? 'current' : option.id === setting.default ? 'default' : undefined,
        tone: isCurrent ? 'ready' : 'info',
      }),
      action: choose(option.id),
    });
  }
  return cells;
}

function actionTile(label: string, color: string, subtitle?: string): string {
  const els = [
    `<text x="72" y="${subtitle ? 70 : 80}" text-anchor="middle" font-family="Arial,sans-serif" font-size="22" font-weight="bold" fill="${color}">${label}</text>`,
    subtitle ? `<text x="72" y="98" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" fill="#94a3b8">${subtitle}</text>` : '',
  ].join('');
  return svgFrame('#16181d', els);
}

/**
 * Non-pressable review status for the PROCESSING branch: REVIEWING while the
 * judge runs, or the last verdict as an inert badge. Null when there is
 * nothing to show. Mid-turn the tile must not fire review_run — the work is
 * not complete yet (the Swift daemon judges the session trajectory, which
 * mid-turn has no assistant response and systematically reads as
 * "incomplete/unverified"; the Node daemon would judge a half-written diff).
 */
function reviewBadgeTile(sess: SessionInfo | undefined): SessionDeckCell | null {
  if (sess?.reviewStatus === 'running') {
    return { svg: renderInfoSlot('EVALUATING', 'judge running', 'activity', 'info'), action: null };
  }
  const risk = sess?.reviewRisk;
  if (!risk) return null;
  const subtitle = `risk ${risk}${sess?.reviewFindings != null ? ` · ${sess.reviewFindings}` : ''}`;
  const color = risk === 'high' ? '#f87171' : risk === 'medium' ? '#fbbf24' : '#93c5fd';
  return { svg: actionTile('EVAL', color, subtitle), action: null };
}

export function buildSessionDeck(stateEvt: any, view: DeckView, positions: string[]): Map<string, SessionDeckCell> {
  const state = parseState(stateEvt);
  const slots = sortPositions(positions);
  const out = new Map<string, SessionDeckCell>();
  const animFrame = view.animFrame ?? 0;
  const animated = view.animated ?? false;
  if (slots.length === 0) return out;

  // Daemon down → one deck-spanning OFFLINE card. Every key launches the
  // companion app on press (parity with the SD/SD+ keypad). The Ulanzi plugin
  // supplies `daemonConnected`; the legacy state+empty fallback remains for
  // direct callers and older previews.
  //
  // Gate on an EMPTY session list, not the top-level state alone: the daemon
  // reports `state:'disconnected'` whenever no managed/focused session is active
  // — which is the normal case when only passively-observed sessions exist (e.g.
  // after a managed PTY session ends on sleep). Those still arrive via
  // `sessions_list`, so showing OFFLINE while sessions are present would hide a
  // live deck. Genuine link-down funnels through the store as DISCONNECTED with
  // an empty list, so this still fires for a truly absent daemon.
  const daemonOffline = state.daemonConnected === false
    || (state.daemonConnected == null
      && (state.state === 'DISCONNECTED' || state.state === 'disconnected')
      && state.allSessions.length === 0);
  if (daemonOffline) {
    const coordinates = slots.map((pos) => {
      const [col = 0, row = 0] = pos.split('_').map(Number);
      return { pos, col, row };
    });
    const cols = Math.max(1, ...coordinates.map((p) => p.col + 1));
    const rows = Math.max(1, ...coordinates.map((p) => p.row + 1));
    coordinates.forEach(({ pos, col, row }) => out.set(pos, {
      svg: renderDisconnectedSlot({
        kind: 'open-app',
        label: PASSIVE_OFFLINE_LABEL,
        subtitle: OPEN_AGENTDECK_LABEL,
        col, row, cols, rows,
      }),
      action: { kind: 'launch' },
    }));
    if (view.panelMode && panelActive(view.panelMode)) {
      out.set(slots[0], { svg: renderDotDeckSlot(deckDot(view.panelMode, view.panelAppearance)!, Date.now(), true, view.panelBadge), action: { kind: 'open-panel' } });
    }
    const first = view.panelMode === 'launcher' ? 1 : 0;
    connectorKeys((view.agentKeys ?? []).filter(key => key.id !== 'task'), slots.length - first, 0).forEach((agent, i) => {
      out.set(slots[i + first], { svg: renderAgentKey(agent), action: { kind: 'open-panel', agent } });
    });
    return out;
  }

  if (view.mode === 'detail' && view.openSessionId) {
    return buildDetail(state, stateEvt, view, slots, animFrame, animated, out);
  }
  return buildList(state, view, slots, animFrame, animated, out);
}

/**
 * List order for a caller that keeps its own (`DeckView.sessionOrder`): explicit
 * weight first, exactly as `sortSessions` ranks it, then the caller's order. A
 * folded Codex row takes the earliest position of any member, since the member
 * that represents the fold changes with which one is waiting. Rows the caller
 * has not placed yet follow in `sortSessions` order, which is also the tie-break.
 */
function orderSessionsByCaller<T extends { id: string; weight?: number; foldedSessionIds?: string[] }>(rows: T[], order: string[]): T[] {
  const position = new Map<string, number>();
  order.forEach((id, i) => { if (!position.has(id)) position.set(id, i); });
  const fallback = new Map(sortSessions(rows).map((row, i) => [row, i] as const));
  const rank = (row: T) => Math.min(
    ...[row.id, ...(row.foldedSessionIds ?? [])].map((id) => position.get(id) ?? Number.POSITIVE_INFINITY),
  );
  return [...rows].sort((a, b) => {
    const wa = sessionWeight(a.weight);
    const wb = sessionWeight(b.weight);
    if (wa !== wb) return wa < wb ? -1 : 1;
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return fallback.get(a)! - fallback.get(b)!;
  });
}

/** A session key wraps its name over up to four lines; a tagged label is held
 *  to this length so the id tag never lands in the wrapper's ellipsis. */
const SESSION_KEY_LABEL_CHARS = 28;
/** `renderDetailInfo` draws the name on one 10-character line. */
const DETAIL_INFO_LABEL_CHARS = 10;
/** BACK's subtitle line (`renderStatusCard` holds a subtitle to 18 characters). */
const BACK_TITLE_CHARS = 18;

function buildList(
  state: DashState, view: DeckView, slots: string[], animFrame: number, animated: boolean,
  out: Map<string, SessionDeckCell>,
): Map<string, SessionDeckCell> {
  const folded = foldCodexSessionsForDisplay(state.allSessions);
  const sessions = view.sessionOrder ? orderSessionsByCaller(folded, view.sessionOrder) : sortSessions(folded);
  // Same project + same agent would render as identical keys (#544); label the
  // whole roster, not one page, so siblings on different pages differ too.
  const labels = sessionDeckLabels(sessions);

  // The standalone preview can still render historical snapshots. Deck hosts always specify a local mode.
  const mode = view.panelMode;
  const dot = mode === undefined ? state.dot : deckDot(mode, view.panelAppearance);
  const dotKeys = dotDeckReservedKeys(dot, slots.length, sessions.length);
  if (dotKeys) {
    const launcher = mode === 'launcher';
    out.set(slots[0], { svg: renderDotDeckSlot(dot!, Date.now(), launcher, view.panelBadge), action: launcher ? { kind: 'open-panel' } : null });
    slots = slots.slice(1);
    if (!slots.length) return out;
  }

  const agents = connectorKeys(view.agentKeys ?? [], slots.length, sessions.length);
  agents.forEach((agent, i) => {
    const readOnly = agent.id === 'task' && !agent.task.canFocus;
    out.set(slots[i], { svg: renderAgentKey(agent), action: readOnly ? null : { kind: 'open-panel', agent } });
  });
  slots = slots.slice(agents.length);
  if (!slots.length) return out;

  // Pin the bottom-row usage strip to the global quota gauges (opt-in,
  // water-tank style). On the D200H the strip sits just left of the native clock
  // widget; on classic Stream Deck it replaces the encoder LCD this surface
  // lacks. We reserve as many keys as we have usage tiles (same-provider pairs
  // compact when necessary), but never more than the strip is wide or more than
  // `slots.length - 1` so at least one key stays for sessions — the latter is
  // the fix for the old `slots.length >= 6` gate that silently dropped ALL usage
  // when the user placed only a few AgentDeck keys. Reserved keys are pinned on
  // EVERY page (usage is global), and paging math below treats them as
  // unavailable for sessions.
  const usageHere = new Map<string, SessionDeckCell>();
  if (view.showUsage) {
    // Stage 1 — the compacted strip tiles, to learn how many keys the roster
    // leaves free. Stage 2 (#349) grows the budget into those free keys: one
    // window per key instead of compacted pairs. The growth never takes a key
    // from a session — `spare` is computed AFTER the roster, and when sessions
    // overflow there is no spare by construction.
    const stripTiles = buildUsageTiles(state, undefined, view.claudeWeeklyMode, view.zaiPairMode);
    // Usage can never take the only session key or the key needed to page.
    const sessionFloor = sessions.length > 1 ? 2 : 1;
    const maxReserve = Math.max(0, slots.length - sessionFloor);
    const preferred = sortPositions(USAGE_PREFERRED_POS.filter((p) => slots.includes(p)));
    const stripCount = Math.min(stripTiles.length, USAGE_PREFERRED_POS.length, maxReserve);
    const afterStrip = slots.length - stripCount;
    const spare = sessions.length > afterStrip ? 0 : afterStrip - sessions.length;
    const budget = spare > 0
      ? Math.min(stripTiles.length + spare, maxReserve)
      : USAGE_PREFERRED_POS.length;
    const usageTiles = spare > 0 ? buildUsageTiles(state, budget, view.claudeWeeklyMode, view.zaiPairMode) : stripTiles;
    const reserveCount = Math.min(usageTiles.length, budget, maxReserve);
    // Fill the strip from its RIGHT end so a missing tile frees the LEFTMOST key
    // (which flows back to sessions) and the gauges stay flush against the clock
    // — never a hole mid-strip. Expansion keys prefer positions CONTIGUOUS with
    // the strip (the key right of its end), so the gauges read as one row —
    // a tile at the far end with a session sandwiched between is the
    // "strange" layout the D200H showed when the fallback took trailing keys.
    const pinned = preferred.slice(Math.max(0, preferred.length - Math.min(reserveCount, preferred.length)));
    const rest = slots.filter((p) => !pinned.includes(p));
    const need = Math.max(0, reserveCount - pinned.length);
    // Adjacent expansion: from the strip's right edge, claim the next key in
    // the same row if it exists in `rest`; only then fall back to trailing.
    const fallback: string[] = [];
    if (need > 0 && pinned.length > 0) {
      const lastPinned = sortPositions(pinned)[pinned.length - 1];
      const [lc, lr] = lastPinned.split('_').map(Number);
      const adjacent = `${lc + 1}_${lr}`;
      if (rest.includes(adjacent)) { fallback.push(adjacent); rest.splice(rest.indexOf(adjacent), 1); }
    }
    for (const p of rest.slice(rest.length - Math.max(0, need - fallback.length))) fallback.push(p);
    const reserved = sortPositions([...pinned, ...fallback]).slice(0, reserveCount);
    reserved.forEach((pos, i) => usageHere.set(pos, usageTiles[i]));
  }
  // Positions left for sessions / NEXT after carving out usage.
  const freeSlots = slots.filter((pos) => !usageHere.has(pos));

  if (sessions.length === 0) {
    const { label, subtitle, icon, tone } = emptyDeckStatus;
    freeSlots.forEach((pos, i) => out.set(pos, {
      svg: i === 0 ? renderInfoSlot(label, subtitle, icon, tone) : renderOpenSlot(),
      action: null,
    }));
    for (const [pos, cell] of usageHere) out.set(pos, cell);
    return out;
  }

  const overflow = sessions.length > freeSlots.length;
  // A single key cannot simultaneously open a session and change pages.
  // Show a real session with an explicit NEXT hint. It never issues a command.
  const cycle = overflow && freeSlots.length === 1;
  const sessionSlots = overflow && !cycle ? freeSlots.length - 1 : freeSlots.length;
  const pages = Math.max(1, Math.ceil(sessions.length / Math.max(1, sessionSlots)));
  const page = ((view.page ?? 0) % pages + pages) % pages;
  const pageSessions = sessions.slice(page * sessionSlots, page * sessionSlots + sessionSlots);

  freeSlots.forEach((pos, i) => {
    if (overflow && !cycle && i === freeSlots.length - 1) {
      out.set(pos, { svg: renderNextPageButton(`${page + 1}/${pages}`), action: { kind: 'page', delta: 1 } });
      return;
    }
    const sess = pageSessions[i];
    if (sess) {
      const name = sessionLabelText(labels.get(sess.id), cycle ? BACK_TITLE_CHARS : SESSION_KEY_LABEL_CHARS);
      out.set(pos, {
        svg: renderSessionSlot(sess, false, animFrame, cycle ? `NEXT ${page + 1}/${pages} · ${name ?? sess.projectName}` : name, { animated }),
        action: cycle ? { kind: 'page', delta: 1 } : { kind: 'open', sessionId: sess.id },
      });
    } else {
      out.set(pos, { svg: renderOpenSlot(), action: null });
    }
  });
  for (const [pos, cell] of usageHere) out.set(pos, cell);
  return out;
}

/**
 * A list-view key with no session to show. It used to be the near-black quiet
 * tile, which on a deck where the user had just dropped AgentDeck onto more keys
 * than there are sessions read as "the plugin icon is missing" — Ulanzi QA
 * reported exactly that on a two-session Mac (2026-11-05). The key is working
 * and waiting for a session, so it says so.
 */
export function renderOpenSlot(): string {
  return renderInfoSlot('OPEN SLOT', 'next session', 'no-session', 'muted');
}

function buildDetail(
  state: DashState, stateEvt: any, view: DeckView, slots: string[], animFrame: number, animated: boolean,
  out: Map<string, SessionDeckCell>,
): Map<string, SessionDeckCell> {
  const sid = view.openSessionId!;
  const sess = state.allSessions.find((s) => s.id === sid);
  // Focused-session detail comes from the top-level state_update when it relays
  // this session (focusedSessionId/sessionId match); else fall back to SessionInfo.
  const focusedEvent = stateEvt?.focusedSessionId === sid || stateEvt?.sessionId === sid;
  // `focusedSessionId` proves the daemon RELAYED this event while the session
  // was focused — not that the state in it came from this session. The daemon's
  // machine is fed by every observed hook session and by the Gateway alike, so
  // an unrelated agent going idle overwrites it and the relay still carries our
  // id. When the session's OWN row asserts a live prompt and the relayed event
  // does not, the row wins: a row that says "awaiting, here are the options" is
  // information about this session; a global "idle" is not.
  //
  // Only ever an upgrade — where the relayed event does present a prompt it
  // stays authoritative, because it is the fresher copy and the only one that
  // carries a PTY's navigable cursor.
  const rowOptions = sess?.options ?? [];
  const eventPresentsPrompt = focusedEvent
    && awaitingState(String(state.state).toLowerCase())
    && (state.options?.length ?? 0) > 0;
  const rowPresentsPrompt = awaitingState(String(sess?.state ?? '').toLowerCase())
    && rowOptions.length > 0;
  // An identified prompt and its options must come from the same roster row.
  // A focused relay has no instance ID and can still describe the last question.
  const bound = !!sess?.promptInstanceId || (sess?.agentType === 'openclaw' && stateEvt?.requireGatewayInstance === true);
  const focused = focusedEvent && !bound && !(rowPresentsPrompt && !eventPresentsPrompt);
  const sState = (focused ? state.state : (sess?.state ?? 'idle')).toLowerCase();
  const options = (focused ? state.options : rowOptions) ?? [];
  // Whatever question these options belong to, echoed back on a press so the
  // daemon can tell an answer apart from one aimed at a superseded question.
  const question = (focused ? (state.question ?? sess?.question) : sess?.question) || undefined;
  const tool = focused ? state.currentTool : sess?.currentTool;
  // A selected session with no model is UNKNOWN, not an invitation to borrow
  // the daemon-global model from another agent. Only a matching focused event
  // may override the sessions_list row.
  const model = focused ? (state.modelName || sess?.modelName || '') : (sess?.modelName || '');

  const baseHero: SessionInfo = sess ?? {
    id: sid, port: 0, alive: true, projectName: state.projectName,
    agentType: state.agentType as any, state: sState, modelName: model,
  };
  // The hero cell is the ONLY place this view can say what is being asked — the
  // option keys below carry labels ("Allow once"), never a subject. `question`
  // was resolved above for the press echo alone, so the detail view rendered
  // three live buttons over no statement of what they applied to. Hand the
  // resolved prompt to the renderer, and take the supporting lines from the
  // sessions_list row, which is the SSOT for an observed/virtual session's
  // prompt (a focused `state_update` is the daemon's global snapshot and would
  // blank them).
  const heroSess: SessionInfo = (question || sess?.questionDetail)
    ? {
      ...baseHero,
      state: sState,
      ...(question ? { question } : {}),
      ...(sess?.questionDetail ? { questionDetail: sess.questionDetail } : {}),
    }
    : baseHero;

  const first = slots[0];
  const last = slots[slots.length - 1];
  const deckLabels = sessionDeckLabels(foldCodexSessionsForDisplay(state.allSessions));
  // BACK carries the session's name: the detail view replaces every key at once,
  // and without a title it did not read as ONE session's page (Ulanzi QA,
  // 2026-10-19). The INFO tile keeps its own 10-character name beside it.
  const backTitle = sessionLabelText(deckLabels.get(sid), BACK_TITLE_CHARS)
    ?? (sess?.projectName || state.projectName || undefined);
  out.set(first, { svg: renderBackButton(backTitle), action: { kind: 'back' } });
  if (slots.length === 1) return out;
  out.set(slots[1], {
    // Mode and effort come from the session's own row (#463). The global
    // `state.mode` belongs to whichever session last drove the state machine,
    // so it is only a fallback for a focused session that reports none.
    svg: renderDetailInfo(
      heroSess, sState as State, tool, model,
      sess?.permissionMode ?? (focused && sess?.controlMode !== 'observed' ? state.mode || undefined : undefined),
      sessionLabelText(deckLabels.get(sid), DETAIL_INFO_LABEL_CHARS),
      sess?.effortLevel),
    action: view.canReveal ? { kind: 'locate' } : null,
  });

  if (slots.length === 2) return out;

  // Observed (hook-only, no PTY) sessions steer through hook primitives, so
  // every actionable cell must map to something the daemon can actually
  // deliver: STOP → soft stop (deny at next tool call), quick actions →
  // queued for turn end, ALLOW/DENY → held PreToolUse gate. Anything
  // undeliverable renders inert instead of pretending to work.
  const isObserved = sess?.controlMode === 'observed';
  // Which observed agents actually have a delivery path: Claude = hook RPC
  // (soft stop / turn-end queue / gate), OpenCode = observer-plugin command
  // queue (immediate abort / prompt injection). Codex hooks are notify-only —
  // no steering exists, so its buttons must stay inert.
  const observedSteerable = isObserved
    && (sess?.agentType === 'claude-code' || sess?.agentType === 'opencode');
  const stopRequested = Boolean(sess?.stopRequested);
  const gateRequestId = sess?.requestId;

  if (processingState(sState)) {
    if (isObserved && !observedSteerable) {
      out.set(last, { svg: renderStopButton(false), action: null });
    } else if (isObserved && stopRequested) {
      // Soft stop already requested — pressing again does nothing new.
      out.set(last, { svg: renderInfoSlot('STOPPING', 'at next tool', 'status', 'warning'), action: null });
    } else {
      const command: ButtonCommand = isObserved
        ? { type: 'session_command', sessionId: sid, command: { type: 'interrupt' } }
        : { type: 'interrupt' };
      out.set(last, { svg: renderStopButton(true), action: { kind: 'command', command } });
    }
  } else if (awaitingState(sState)) {
    if (sess?.agentType === 'openclaw') {
      // Gateway ESC aborts a chat. Only explicit options can resolve an approval.
      out.set(last, { svg: renderEmptySlot(), action: null });
    } else if (isObserved) {
      // ESC can't reach an observed terminal; the gate (if any) is answered
      // by the ALLOW/DENY content cells below.
      out.set(last, { svg: renderEscButton(false), action: null });
    } else {
      out.set(last, { svg: renderEscButton(true), action: { kind: 'command', command: { type: 'escape' } } });
    }
  } else {
    // Idle: an observed session has nothing to interrupt — render STOP inert
    // (the old always-armed interrupt here was a silent-drop trap).
    out.set(last, {
      svg: renderStopButton(false),
      action: null,
    });
  }

  if (view.canReveal && !out.get(last)?.action && !sess?.stopRequested) {
    out.set(last, {
      svg: renderStatusCard({ icon: 'open-app', label: 'LOCATE', subtitle: view.revealStatus ?? 'show window', tone: 'action' }),
      action: { kind: 'locate' },
    });
  }

  // Content slots between INFO and STOP.
  let content = slots.slice(2, slots.length - 1);
  const cells: SessionDeckCell[] = [];

  if (view.picker) {
    // BACK leaves the picker, not the session.
    out.set(first, { svg: renderBackButton(backTitle), action: { kind: 'picker-close' } });
    cells.push(...settingPickerCells(view.picker, view.settings, sid));
  } else if (awaitingState(sState)) {
    // A focused PTY session reports `navigable` on the live state_update; a
    // non-focused SessionInfo never carries it (and rarely carries options).
    const navigable = Boolean(focused ? stateEvt?.navigable : false);
    if (bound && view.decision && view.decision.instance === sess?.promptInstanceId) {
      const status = view.decision.status;
      cells.push({ svg: renderInfoSlot(status?.toUpperCase() ?? 'SENT',
        status === 'recorded' ? 'by AgentDeck' : 'check session', 'option', 'warning'), action: null });
    } else if (bound && (!sess?.promptInstanceId || !sess.liveAnswerable || !sess.alive || !question || !options.length)) {
      const hint = deckWaitHint(sess?.agentType, sState);
      cells.push({ svg: renderInfoSlot(hint.label, hint.subtitle, 'status', 'warning'), action: null });
    } else if (gateRequestId) {
      const replyable = hasControllerAnswer(heroSess);
      OPENCODE_PERMISSION_CHOICES.forEach(choice => cells.push({
        svg: renderOptionButton({ label: choice.label, index: choice.index }, choice.index),
        action: replyable ? { kind: 'command', command: {
          type: 'permission_decision', requestId: gateRequestId, decision: choice.decision, sessionId: sid,
        } } : null,
      }));
    } else if (options.length > 0) {
      // Render the REAL option set (permission OR multi-select) regardless of
      // promptType — the parser already extracted the actual labels (e.g.
      // "Yes" / "Yes, and don't ask again" / "No, tell Claude"). Navigable TUI
      // (❯ cursor) → select_option so the daemon drives arrows+Enter;
      // non-navigable inline prompts → respond with the option's shortcut.
      // Hook-observed AskUserQuestion has no PTY/requestId response path, but
      // the daemon may still be able to deliver the answer — by typing it into
      // the session's own terminal, or by holding the question's hook open and
      // resolving it with our choice. `liveAnswerable` covers both; without it
      // the cells stay display-only. Always select_option when answerable (the
      // observed route acts on that command only); a shortcut-`respond` has no
      // observed meaning.
      // `liveAnswerable` means "the daemon can deliver this answer" — it is not
      // an observed-only concept. The OpenClaw Gateway row sets it too (the
      // daemon resolves the approval over the Gateway RPC), and it has no
      // terminal, so gating the live path on `isObserved` left its options
      // rendering as an inert mirror of a prompt nobody could reach.
      const answerable = Boolean(sess?.liveAnswerable);
      options.forEach((opt, i) => {
        if (bound) {
          const index = opt.index;
          cells.push({
            svg: renderOptionButton(opt, i),
            action: sess?.promptInstanceId && question && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
              ? { kind: 'decision', sessionId: sid, promptInstanceId: sess.promptInstanceId, question, index }
              : null,
          });
          return;
        }
        const command: ButtonCommand = (navigable || answerable)
          // The question echo lets the daemon drop a press aimed at a question
          // a multi-group AskUserQuestion has already moved past, instead of
          // applying its index to the new option list.
          ? {
            type: 'select_option',
            index: typeof opt.index === 'number' ? opt.index : i,
            sessionId: sid,
            ...(question ? { question } : {}),
          }
          : { type: 'respond', value: opt.shortcut || opt.label?.charAt(0)?.toLowerCase() || String(i + 1) };
        cells.push({
          svg: renderOptionButton(opt, i),
          action: ((isObserved || sess?.agentType === 'openclaw') && !answerable) ? null : { kind: 'command', command },
        });
      });
    } else {
      // Awaiting but no real options to render — only PTY-managed sessions expose
      // Claude's actual choices. Don't fabricate Allow/Deny that may not match the
      // real prompt; guide the user to the terminal instead.
      const hint = deckWaitHint(sess?.agentType, sState);
      cells.push({ svg: renderInfoSlot(hint.label, hint.subtitle, 'status', 'warning'), action: null });
    }
  } else if (processingState(sState)) {
    const gateway = !isObserved && sess?.agentType === 'openclaw';
    if (gateway) {
      cells.push(...openClawControls(view, sess));
      if (hasControllerInput(sess)) cells.push(voiceTile(view, sid, sess));
    }
    const queued = sess?.queuedDirectives ?? 0;
    if (!gateway || queued > 0) cells.push({
      svg: renderInfoSlot('RUNNING', queued > 0 ? `${queued} queued` : (tool || 'working'), 'activity', 'info'),
      action: null,
    });
    // No queued task buttons mid-turn: PROCESSING is deliberately limited to
    // live status + STOP so users cannot mistake a future directive for the
    // agent's current work. Keep the
    // REVIEWING spinner / last-verdict badge visible as inert status.
    const now = nowTile(sess, true);
    if (now) cells.push(now);
    const badge = reviewBadgeTile(sess);
    if (badge) cells.push(badge);
  } else {
    // Real controls only: user-authored voice input and Gateway-native settings.
    if (!isObserved && sess?.agentType === 'openclaw') {
      cells.push(...openClawControls(view, sess));
    }
    if (hasControllerInput(sess)) cells.push(voiceTile(view, sid, sess));
    cells.push(nowTile(sess) ?? {
      svg: renderInfoSlot('IDLE', 'no pending request', 'status', 'info'), action: null,
    });
  }

  // Never present an approval without its subject. With three keys, keep
  // BACK and INFO and show a read-only handoff when the choices won't fit.
  // For other three-key views BACK already carries the session name.
  if (slots.length === 3 && awaitingState(sState) && !view.picker) {
    const hint = deckWaitHint(sess?.agentType, sState);
    out.set(last, cells.length === 1 ? cells[0] : {
      svg: renderInfoSlot(hint.label, hint.subtitle, 'status', 'warning'), action: null,
    });
    return out;
  }
  if (slots.length === 3 || (slots.length === 4 && cells.length > 1)) {
    // Use the last key for paging and move live controls onto reachable pages.
    const tail = out.get(last);
    if (tail?.action && !view.picker) {
      if (processingState(sState)) cells.unshift(tail);
      else cells.push(tail);
    }
    content = slots.slice(slots.length === 3 ? 1 : 2);
  }

  // Paginate cells into content slots; reserve last content slot for MORE if overflow.
  const cap = content.length;
  const overflow = cells.length > cap;
  const perPage = overflow ? cap - 1 : cap;
  const pages = Math.max(1, Math.ceil(cells.length / Math.max(1, perPage)));
  const page = ((view.page ?? 0) % pages + pages) % pages;
  const pageCells = cells.slice(page * perPage, page * perPage + perPage);
  content.forEach((pos, i) => {
    if (overflow && i === content.length - 1) {
      out.set(pos, { svg: renderNextPageButton(`${page + 1}/${pages}`), action: { kind: 'page', delta: 1 } });
      return;
    }
    out.set(pos, pageCells[i] ?? { svg: renderEmptySlot(), action: null });
  });
  return out;
}
