// Bakes canonical device renderer output (the same functions the hardware uses)
// into JSON for the intro composer. Run with tsx from the media worktree.
import { writeFileSync } from 'node:fs';
const ROOT = process.argv[2];
const OUT = process.argv[3];
const { renderSessionSlot, renderDetailInfo, renderOptionButton } = await import(`${ROOT}/shared/dist/svg-renderers/session-slot-renderer.js`);
const { renderFrame, resetDirector } = await import(`${ROOT}/bridge/dist/pixoo/pixoo-renderer.js`);
const { renderUsageEncoderBoth } = await import(`${ROOT}/plugin/src/renderers/usage-gauge.ts`);
const { renderLauncher } = await import(`${ROOT}/plugin/src/renderers/launcher-renderer.ts`);

const NOW = Date.UTC(2026, 11, 13, 3, 0, 0);
type S = Record<string, unknown>;
const ses = (id: string, agentType: string, projectName: string, state: string, extra: S = {}): S =>
  ({ id, port: 0, alive: true, agentType, projectName, state, ...extra });

// Eight keys on a Stream Deck+ / MK.2 top row; api-server is the one that asks.
const keysWorking = [
  ses('api', 'claude-code', 'api-server', 'processing', { modelName: 'claude-opus-4-5' }),
  ses('web', 'codex-cli', 'website', 'processing', { modelName: 'gpt-5.2-codex' }),
  ses('docs', 'opencode', 'docs', 'processing', { modelName: 'glm-4.6' }),
  ses('bot', 'openclaw', 'release-bot', 'idle'),
  ses('res', 'hermes', 'research', 'idle'),
  ses('ui', 'kiro-cli', 'design-system', 'processing', { modelName: 'auto' }),
  ses('ag', 'antigravity', 'mobile-app', 'idle'),
  ses('cli', 'claude-code', 'cli-tools', 'idle', { modelName: 'claude-sonnet-4-5' }),
];
const asking = { ...keysWorking[0], state: 'awaiting_permission', question: 'Run the test suite in api-server?', questionDetail: 'npm test -- --runInBand',
  options: [{ index: 0, label: 'Allow once' }, { index: 1, label: 'Always allow' }, { index: 2, label: 'Deny' }] };

const FRAMES = 24; // one orbit/pulse cycle at the composer's frame step
const keys: Record<string, string[][]> = {};
for (const [name, list] of [['working', keysWorking], ['asking', [asking, ...keysWorking.slice(1)]]] as const) {
  keys[name] = list.map((s, i) => Array.from({ length: FRAMES }, (_, f) =>
    renderSessionSlot(s as never, i === 0, f * 3, undefined, { processingStartFrame: i * 7 })));
}
const detail = {
  info: renderDetailInfo(asking as never, 'awaiting_permission' as never),
  options: asking.options.map((o) => renderOptionButton(o as never, o.index)),
};

function pixoo(state: string, size: number, layout: string) {
  resetDirector();
  const sessions = keysWorking.map((s) => (s.id === 'api' ? { ...s, state } : s));
  const event = { state, agentType: 'claude-code', gatewayAvailable: true, gatewayHasError: false };
  const usage = { fiveHourPercent: 42, sevenDayPercent: 18,
    codexRateLimits: { primary: { usedPercent: 27, windowMinutes: 300 }, secondary: { usedPercent: 61, windowMinutes: 10080 } } };
  const out: number[][] = [];
  for (let f = 0; f < 12; f++) {
    const frame = renderFrame(event, usage, sessions, NOW + f * 250, size, layout) as Uint8Array;
    out.push(Array.from(frame));
  }
  return { size, bpp: out[0].length === size * size * 4 ? 4 : 3, frames: out };
}
const matrix = {
  pixooWorking: pixoo('processing', 64, 'standard'),
  pixooAsking: pixoo('awaiting_permission', 64, 'standard'),
  dotWorking: pixoo('processing', 32, 'standard'),
  dotAsking: pixoo('awaiting_permission', 32, 'standard'),
};

const reset = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const strip = [
  renderUsageEncoderBoth({ agent: 'claude', title: 'CLAUDE', fiveHour: { label: '5H', usedPercent: 42, resetsAt: reset(2.5), known: true }, sevenDay: { label: '7D', usedPercent: 18, resetsAt: reset(80), known: true } }),
  renderUsageEncoderBoth({ agent: 'codex', title: 'CODEX', fiveHour: { label: '5H', usedPercent: 27, resetsAt: reset(3), known: true }, sevenDay: { label: '7D', usedPercent: 61, resetsAt: reset(52), known: true } }),
  renderLauncher({ label: 'Claude Code', detail: 'Press to start', position: 1, total: 4 }),
];
writeFileSync(OUT, JSON.stringify({ keys, detail, matrix, strip }));
console.log('baked', Object.keys(keys).length, 'key sets');
