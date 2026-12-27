import { moonPhase, NATIVE_AQUARIUM_LAYOUT, skyOrbit } from '@agentdeck/shared';

const rules = NATIVE_AQUARIUM_LAYOUT.atmosphere;
const conditions = new Map<number, string>();
for (const [name, codes] of Object.entries(rules.conditions)) {
  for (const code of codes) conditions.set(code, name);
}

export interface Observation {
  southern?: boolean;
  source?: string;
  code?: number;
  issuedAt?: number;
  validUntil?: number;
}

export function reefSky(date: Date, reading: Observation = {}) {
  const now = date.getTime();
  const hour = date.getHours();
  const fraction = date.getMinutes() / 60;
  const sample = (curve: readonly number[]) =>
    curve[hour]! * (1 - fraction) + curve[(hour + 1) % 24]! * fraction;
  const { source, issuedAt, validUntil, code } = reading;
  const condition = source === 'met-no' && typeof issuedAt === 'number' && typeof validUntil === 'number'
    && issuedAt <= now && now - issuedAt < rules.maxAgeMs && now < validUntil && typeof code === 'number'
    ? conditions.get(code) : undefined;
  return {
    daylight: sample(rules.day),
    twilight: sample(rules.glow),
    ...skyOrbit(hour + fraction),
    moon: moonPhase(now, reading.southern),
    season: rules.seasons[(date.getMonth() + (reading.southern === true ? 6 : 0)) % 12]!,
    condition,
  };
}

export type ReefSky = ReturnType<typeof reefSky>;


export function displaySky(date: Date, reading: Observation = {}): string {
  const sky = reefSky(date, reading);
  const phase = sky.twilight >= rules.nightLevel ? (date.getHours() < 12 ? 'dawn' : 'dusk')
    : sky.daylight < rules.nightLevel ? 'night' : 'day';
  return [rules.phases.indexOf(phase), rules.seasonNames.indexOf(sky.season),
    rules.weatherNames.findIndex(name => name === (sky.condition ?? 'none'))].join('');
}

/** A quiet three-part rim. Only unlit or deep-water cells are eligible.
 * Copy on write: baked animation frames may be reused across scene changes. */
export function matrixSky(frame: Uint8Array, width: number, stamp: string): Uint8Array {
  if (!stamp || frame.length !== width * width * 3) return frame;
  const out = new Uint8Array(frame);
  const span = Math.max(1, Math.floor(width / rules.rimScale));
  const palettes = [rules.phaseInk, rules.seasonInk, rules.weatherInk];
  const marks = [rules.rimPhase, rules.rimSeason, rules.rimWeather];
  for (const [i, palette] of palettes.entries()) {
    const color = parseInt(palette[Number(stamp[i])] ?? '0', 16);
    if (!color) continue;
    const mark = width === 64 ? marks[i]?.[Number(stamp[i])] : undefined;
    for (let cell = 0; cell < (mark?.length ?? span); cell++) {
      if (mark && mark[cell] !== '#') continue;
      const offset = (Math.floor(cell / span) * width + i * (span + 1) + cell % span) * 3;
      if (frame[offset]! > rules.rimRed || frame[offset + 1]! > rules.rimGreen || frame[offset + 2]! > rules.rimBlue) continue;
      for (let c = 0; c < 3; c++) out[offset + c] = (color >> (16 - 8 * c)) & 255;
    }
  }
  return out;
}
