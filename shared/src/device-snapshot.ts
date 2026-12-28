import { DEVICE_CONTROL, type DeviceScope } from './device-credentials.js';

/** The only state exported by the scoped TLS endpoint. No history or controls. */
export const DEVICE_SNAPSHOT = {
  version: 1, maxBytes: 32768, headerBytes: 8192, maxRows: 64, maxString: 256, timeoutMs: 5000, maxConnections: 16,
  sessionFields: ['id', 'agentType', 'projectName', 'displayName', 'state', 'alive'],
  usageFields: ['fiveHourPercent', 'sevenDayPercent', 'usageStale'],
  windowFields: ['usedPercent', 'windowMinutes', 'resetsAt', 'stale', 'regularResetsAt', 'available'],
  creditFields: ['hasCredits', 'unlimited', 'balance'],
} as const;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function pick(input: unknown, fields: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!object(input)) return result;
  for (const key of fields) {
    const value = input[key];
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
    else if (typeof value === 'string' && new TextEncoder().encode(value).length <= DEVICE_SNAPSHOT.maxString) result[key] = value;
  }
  return result;
}
// Only an independently authorized control socket receives actionable prompts.
// Suppress the whole action if truncation could change the meaning of a choice.
function controlRow(input: unknown, row: Record<string, unknown>): Record<string, unknown> {
  if (!object(input)) return row;
  const base = { ...row, port: 0, liveAnswerable: false, ...pick(input, ['controlMode']) };
  // An approval whose context includes a private working directory, reason
  // or session cannot be answered safely from just its command/title.
  if (input.questionDetail != null && input.questionDetail !== '') return base;
  const fields = ['promptType', 'requestId'];
  const info = pick(input, fields);
  for (const key of fields) {
    if (input[key] != null && typeof info[key] !== 'string') return base;
  }
  if (input.question != null) {
    if (typeof input.question !== 'string' || new TextEncoder().encode(input.question).length > DEVICE_CONTROL.questionBytes) return base;
    info.question = input.question;
  }
  if (input.options != null) {
    if (!Array.isArray(input.options) || input.options.length > DEVICE_CONTROL.maxOptions) return base;
    const options = [];
    for (const raw of input.options) {
      const option = pick(raw, ['label', 'index', 'description', 'kind', 'recommended', 'selected']);
      if (!object(raw) || typeof option.label !== 'string' || !option.label.trim() ||
        ['description','kind'].some(k => raw[k] != null && typeof option[k] !== 'string') ||
        (raw.index != null && (typeof raw.index !== 'number' || !Number.isInteger(raw.index)
          || raw.index < 0 || raw.index > DEVICE_CONTROL.maxIndex))) return base;
      options.push(option);
    }
    info.options = options;
  }
  return { ...base, ...info, liveAnswerable: input.liveAnswerable === true };
}

// A single WSS event must fit the smallest supported firmware parser.
// Account for actual UTF-8 JSON, including escaping and array separators.
// Preserve complete choices in roster order or make the whole row read-only.
const encoder = new TextEncoder();
const wireSize = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
function boundedControlEvent(event: Record<string, unknown>): Record<string, unknown>[] {
  const key = event.type === 'sessions_list' ? 'sessions' : 'scopedLimits';
  const rows = event[key];
  if (!Array.isArray(rows)) return wireSize(event) <= DEVICE_CONTROL.frameBytes ? [event] : [];
  const kept: Record<string, unknown>[] = [];
  const result = { ...event, [key]: kept };
  let left = DEVICE_CONTROL.frameBytes - wireSize(result);
  if (left < 0) return [];
  for (let row of rows) {
    if (kept.length) left--;
    let bytes = wireSize(row);
    if (bytes > left && key === 'sessions') {
      row = { ...pick(row, [...DEVICE_SNAPSHOT.sessionFields, 'controlMode']), port: 0, liveAnswerable: false };
      bytes = wireSize(row);
    }
    if (bytes > left) break;
    kept.push(row);
    left -= bytes;
  }
  return [result];
}

export function buildDeviceSnapshot(scopes: readonly DeviceScope[], sessions: unknown, usage: unknown, display?: unknown, control = false) {
  const events: Record<string, unknown>[] = [{type:'surface_welcome', protocol:1, profile:'display-only/v1', capabilities:scopes.filter(scope => scope.endsWith('.read'))}];
  if (scopes.includes('sessions.read')) {
    const rows = Array.isArray(sessions) ? sessions.slice(0, DEVICE_SNAPSHOT.maxRows).map(row => {
      const safe = pick(row, DEVICE_SNAPSHOT.sessionFields);
      return control && scopes.includes(DEVICE_CONTROL.scope) ? controlRow(row, safe) : safe;
    })
      .filter(row => typeof row.id === 'string' && typeof row.state === 'string' && typeof row.alive === 'boolean') : [];
    events.push({type:'sessions_list', sessions:rows});
  }
  if (scopes.includes('usage.read')) {
    const event = {type:'usage_update', claudeUsageSnapshot:true, ...pick(usage, DEVICE_SNAPSHOT.usageFields)} as Record<string, unknown>;
    if (object(usage)) {
      event.scopedLimits = Array.isArray(usage.scopedLimits) ? usage.scopedLimits.slice(0, DEVICE_SNAPSHOT.maxRows).map(row => pick(row, ['label','percent'])) : [];
      const input = usage.codexRateLimits;
      if (object(input)) {
        const codex = pick(input, ['capturedAt']);
        for (const name of ['primary','secondary','lunaReserve']) if (object(input[name])) codex[name] = pick(input[name], DEVICE_SNAPSHOT.windowFields);
        if (object(input.credits)) codex.credits = pick(input.credits, DEVICE_SNAPSHOT.creditFields);
        event.codexRateLimits = codex;
      } else event.codexRateLimits = null;
    }
    events.push(event);
  }
  if (scopes.includes('display-state.read') && object(display)) {
    const event: Record<string, unknown> = {type: 'display_state'};
    if (typeof display.displayOn === 'boolean') event.displayOn = display.displayOn;
    if (object(display.dim)) event.dim = pick(display.dim, ['enabled', 'mode', 'level']);
    events.push(event);
  }
  return {version:DEVICE_SNAPSHOT.version, events: control ? events.flatMap(boundedControlEvent) : events};
}
