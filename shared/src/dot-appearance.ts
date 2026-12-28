import { DOT_CONTOUR, DOT_DEFAULT_PIXELS } from './dot-portrait.generated.js';
import { Ink, UI } from './design-tokens.js';
/** Host-authored, bounded assets; never a URL to fetch or executable SVG/model. */
export const DOT_APPEARANCE_RULES = Object.freeze({
  version: 1, portraitSize: 64, glyphSize: 16, sourceBytes: 2 * 1024 * 1024,
  sourcePixels: 4 * 1024 * 1024, portraitBytes: 24 * 1024,
  glyphBytes: 16 * 16 * 4, glyphBase64: 1368, relationBytes: 96,
  pixelSizeDivisor: 6, pixelMinSize: 7, pixelMargin: 3, pixelYDivisor: 4,
  panelGlyphSize: 32, paperGlyphSize: 24, matrixGlyphSize: 7, panelMargin: 8,
});
/** Shell-side layout for ordinary habitat residents. Activity remains evidence-based. */
export const DOT_HABITAT_RULES = Object.freeze({
  homeX: 0.43, homeY: 0.72, travelX: 0.045, travelY: 0.020,
  periodSeconds: 12, sizeFraction: 0.055, minSize: 28, maxSize: 44,
  nativeX: -0.9, nativeY: 1.30, nativeZ: 1.4,
  pixelPeerTurnMs: 4000, microGlyphSize: 9,
  // Opacity of an off-duty Dot in a one-cell beacon slot (Pixoo/matrix).
  restingBeaconAlpha: 0.45,
  nativeTravelX: 0.35, nativeTravelY: 0.12,
  // Body radius anchors the existing shell and hit regions. Screen-space
  // portraits replace the whole body, including its eyes.
  pearlRadius: 0.28, bodyDepth: 0.215, pearlEyeX: 0.052, pearlEyeY: 0.037, pearlEyeZ: 0.209,
  pearlEyeRadius: 0.022, pearlEyeAspect: 1.6, pearlEyeDepth: 0.6,
  pearlDecalSize: 0.56, pearlDecalZ: 0.012,
});
export function dotHabitatOffset(seconds: number, working: boolean, motion: boolean): { x: number; y: number } {
  if (!working || !motion || !Number.isFinite(seconds)) return { x: 0, y: 0 };
  const angle = seconds * Math.PI * 2 / DOT_HABITAT_RULES.periodSeconds;
  return { x: Math.sin(angle), y: Math.sin(angle * 2) };
}
export interface DotAppearance {
  version: number;
  id: string;
  /** Canonical static PNG, authored by the importing host; optional on compact transport. */
  png?: string;
  /** Exactly 16×16 row-major, straight-alpha RGBA8, base64 encoded. */
  rgba: string;
}
export interface DotSurfaceRelation {
  kind: string;
  direction: string;
  stage: string;
  target: string | null;
  receivedAt: number;
  evidence: 'dot_report';
}
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
export function validDotAppearance(value: unknown): value is DotAppearance {
  if (!value || typeof value !== 'object') return false;
  const a = value as DotAppearance;
  return a.version === DOT_APPEARANCE_RULES.version && /^[a-f0-9]{64}$/.test(a.id)
    && typeof a.rgba === 'string' && a.rgba.length === DOT_APPEARANCE_RULES.glyphBase64 && base64.test(a.rgba) && a.rgba.endsWith('==')
    && (a.png === undefined || (typeof a.png === 'string' && a.png.startsWith('iVBORw0KGgo') && base64.test(a.png)
      && a.png.length <= Math.ceil(DOT_APPEARANCE_RULES.portraitBytes / 3) * 4));
}
export function compactDotAppearance(value: unknown): DotAppearance | null {
  return validDotAppearance(value) ? { version: value.version, id: value.id, rgba: value.rgba } : null;
}
export const DOT_PHASES = ['AWAITING ACTIVITY', 'HOST STOPPED', 'WORKING', 'NEEDS YOU', 'COMPLETED', 'FAILED', 'OLD REPORT', 'UNKNOWN', 'NOT LINKED'] as const;
/** A ready endpoint is an idle resident; working still requires an explicit fresh report. */
export const DOT_HABITAT_PHASES: readonly number[] = [0, 2, 3, 4, 5];
export const DOT_COMPACT_LABELS = ['Dot', 'Stopped', 'Working', 'Help', 'Done', 'Failed', 'Old', 'Unknown', 'Unlinked'] as const;
// The staggered silhouette distinguishes Blossie from Pickle on the smallest
// displays. At larger sizes use the same sampled contour as both 3D meshes.
const tinyDot = ['..##.#.', '.#####.', '######.', '#######', '.######', '.#####.', '.#.##..'] as const;
const microDot = [
  '...##....', '..####.#.', '..######.', '########.', '#########',
  '.########', '.######..', '.#.####..', '....##...',
] as const;
function insideDot(x: number, y: number, size: number): boolean {
  if (size <= 10) {
    const mask = size <= 8 ? tinyDot : microDot;
    const unit = mask.length / size;
    return mask[Math.floor((y + 0.5) * unit)][Math.floor((x + 0.5) * unit)] === '#';
  }
  const dx = x + 0.5 - size / 2, dy = size / 2 - y - 0.5;
  const count = DOT_CONTOUR.length;
  const angle = count + Math.atan2(dy, dx) * count / (2 * Math.PI);
  const i = Math.floor(angle), fraction = angle - i;
  const radius = DOT_CONTOUR[i % count] * (1 - fraction) + DOT_CONTOUR[(i + 1) % count] * fraction;
  // Accentuate the shallow gaps between lobes before sampling at pixel centres.
  return Math.hypot(dx, dy) <= (size / 2 + 0.3) * (1 - (1 - radius) * 1.7);
}

export function defaultDotRGBA(size: number = DOT_APPEARANCE_RULES.glyphSize): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const center = (size - 1) / 2;
  // Mirror the rounded position. Rounding the two halves independently
  // shifts ties right and merges the eyes at 6 and 8 pixels.
  const right = Math.round(center + Math.max(1, size * 0.1));
  const left = size - 1 - right;
  const eyeY = Math.round(size * 0.44 - (size < 14 ? 1 : 0.5));
  const eyeRadius = Math.max(0.63, size * 0.038);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (!insideDot(x, y, size)) continue;
    const dx = Math.min(Math.abs(x - left), Math.abs(x - right)) / eyeRadius;
    const dy = (y - eyeY - (size < 14 ? 0.5 : 0)) / Math.max(0.9, size * 0.08);
    const eye = size >= 5 && dx * dx + dy * dy <= 1;
    const source = (Math.floor(2 + (y + 0.5) * 12 / size) * 16 + Math.floor(2 + (x + 0.5) * 12 / size)) * 4;
    const i = (y * size + x) * 4;
    for (let k = 0; k < 3; ++k) {
      const v = DOT_DEFAULT_PIXELS[source + k];
      out[i + k] = eye ? 8 : DOT_DEFAULT_PIXELS[source] < 185 || DOT_DEFAULT_PIXELS[source + 3] < 120 ? 214 : v;
    }
    out[i + 3] = 255;
  }
  return out;
}

export const DOT_PHASE_COLORS = [Ink.s300, Ink.s300, UI.cyan, UI.attn, UI.ok, UI.error, Ink.s300, Ink.s300, Ink.s300] as const;
// Tiny matrices use recognizable punctuation, never provider/status initials.
// Quiet states retain the unobstructed face; detail lives on the host.
export const DOT_STATUS_MARKS = [
  [], [], ['010','101','010'], ['010','010','010','000','010'],
  ['000','001','101','010','000'], ['101','010','101'],
  ['110','001','010','000','010'], ['110','001','010','000','010'], [],
] as const;
