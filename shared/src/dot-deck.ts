import { DOT_DEFAULT_PNG } from './dot-portrait.generated.js';
import { panelColor, panelStatus } from './agent-connector.js';
import { panelHint, type PanelBadge } from './dot-panel.js';
import type { DotDeckSnapshot } from './protocol.js';
import { validDotAppearance, compactDotAppearance, DOT_PHASES, type DotAppearance, type DotSurfaceRelation } from './dot-appearance.js';
import { DOT_INTERACTION_KINDS, DOT_INTERACTION_STAGES } from './dot-interactions.js';
import { DOT_LIMITS } from './dot-rules.js';
import { Ink, UI } from './design-tokens.js';
import { renderAgentFace } from './svg-renderers/index.js';

/** Reserve a separate first key, retaining room for a session AND NEXT on sparse grids. */
export function dotDeckReservedKeys(dot: DotDeckSnapshot | null | undefined, keys: number, sessions: number): number {
  return dot?.configured === true && keys > 0 && (keys >= 3 || sessions <= keys - 1) ? 1 : 0;
}

export function dotDeckPresentation(dot: DotDeckSnapshot, now = Date.now()): { label: string; color: string } {
  if (!dot.hosting) return { label: 'HOST STOPPED', color: Ink.s300 };
  if (dot.authorized === false) return { label: DOT_PHASES[8], color: Ink.s300 };
  if (!dot.reportState) return { label: DOT_PHASES[0], color: Ink.s300 };
  if (dot.reportedAt === null || !Number.isSafeInteger(dot.reportedAt) || dot.reportedAt > now || dot.reportedAt < 0) return { label: 'UNKNOWN', color: Ink.s300 };
  if (dot.reportState === 'stale') return { label: 'OLD REPORT', color: Ink.s300 };
  if (dot.reportState === 'completed') return { label: 'COMPLETED', color: UI.ok };
  if (dot.reportState === 'failed') return { label: 'FAILED', color: UI.error };
  if ((dot.expiresAt !== null && dot.expiresAt <= now) || now - dot.reportedAt >= DOT_LIMITS.reportFreshMs) return { label: 'OLD REPORT', color: Ink.s300 };
  if (dot.reportState === 'working') return { label: 'WORKING', color: UI.cyan };
  if (dot.reportState === 'needs_attention') return { label: 'NEEDS YOU', color: UI.attn };
  return { label: 'UNKNOWN', color: Ink.s300 };
}

/** Use compact custom glyphs when a peer omits the original PNG. Construct
 * only local pixel rectangles, never treat received bytes as markup. */
function dotPortrait(appearance: unknown): string {
  const custom = validDotAppearance(appearance) ? appearance : undefined;
  if (custom && !custom.png) {
    const px = atob(custom.rgba);
    const rects: string[] = [];
    for (let y = 0, i = 0; y < 16; ++y) for (let x = 0; x < 16; ++x, i += 4) {
      const alpha = px.charCodeAt(i + 3);
      if (alpha === 0) continue;
      const rgb = [0, 1, 2].map(c => px.charCodeAt(i + c)).join(',');
      rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="rgb(${rgb})" opacity="${(alpha / 255).toFixed(3)}"/>`);
    }
    return '<g transform="translate(48 27) scale(3)">' + rects.join('') + '</g>';
  }
  const size = custom ? 48 : 58;
  return `<image x="${72 - size / 2}" y="${51 - size / 2}" width="${size}" height="${size}" href="data:image/png;base64,${custom?.png ?? DOT_DEFAULT_PNG}"/>`;
}

export function renderDotDeckSlot(dot: DotDeckSnapshot, now = Date.now(), launcher = false, badge: PanelBadge = 'OPEN'): string {
  const { label, color } = launcher ? { label: panelStatus(badge), color: panelColor(badge) } : dotDeckPresentation(dot, now);
  const relation = dot.relation?.evidence === 'dot_report' ? dot.relation : null;
  const hint = panelHint(badge, true);
  const edge = launcher ? hint : relation && DOT_INTERACTION_KINDS.some(k => k === relation.kind) && DOT_INTERACTION_STAGES.some(s => s === relation.stage)
    ? (relation.direction === 'dot_to_agent' ? 'D→?' : '?→D') + ' ' + relation.kind.toUpperCase().slice(0, 8) + ' ' + relation.stage.toUpperCase().replace('NEEDS_ATTENTION', 'ATTN').slice(0, 6) + ' report'
    : dot.reportState ? 'Dot report' : 'No activity shared';
  return renderAgentFace({ name: 'DOT', portrait: dotPortrait(dot.appearance), status: label, color, detail: edge });
}

/** Relative age budget is computed at the host; compact boards need no wall clock. */
export function dotSurfaceSnapshot(dot: DotDeckSnapshot, appearance: DotAppearance | null = null, relation: DotSurfaceRelation | null = null, now = Date.now()): DotDeckSnapshot {
  const code = DOT_PHASES.indexOf(dotDeckPresentation(dot, now).label as typeof DOT_PHASES[number]);
  const validForMs = code === 2 || code === 3 ? Math.max(0, Math.min(
    DOT_LIMITS.reportFreshMs - (now - (dot.reportedAt ?? 0)),
    (dot.expiresAt ?? (now + DOT_LIMITS.reportFreshMs)) - now,
  )) : 0;
  return { ...dot, code: Math.max(0, code), validForMs, appearance, relation };
}
export function compactDotSnapshot(dot: DotDeckSnapshot | null | undefined): DotDeckSnapshot | null {
  if (!dot?.configured) return null;
  const value = dotSurfaceSnapshot(dot, null, dot.relation ?? null);
  return { ...value, appearance: compactDotAppearance(dot.appearance) };
}
