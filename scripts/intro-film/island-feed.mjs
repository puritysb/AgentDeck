#!/usr/bin/env node
// A one-shot, fictional feed for filming the real Session Island.
//
//   node scripts/intro-film/island-feed.mjs --port 9236 --epoch-ms <ms>
//
// The Debug app is launched with `-AgentDeckScreenshotURL ws://127.0.0.1:<port>`,
// which pins every session, usage and Recent Work read to this process. Nothing
// here comes from a real workspace. The request is answered by the app itself:
// pressing Allow once sends `permission_decision`, and the session resumes then
// (or at the fallback time if no answer arrives).
import process from 'node:process';
import { createServer } from 'node:http';
import { WebSocketServer } from '../../bridge/node_modules/ws/wrapper.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? fallback : Number(process.argv[i + 1]);
};
const PORT = arg('--port', 9236);
const EPOCH = arg('--epoch-ms', Date.now() + 3000);

// Beats, in ms after the epoch. capture-island.sh schedules its clicks against these.
export const BEATS = { ask: 6000, answerFallback: 16000, done: 15500, end: 48000 };

const session = (id, projectName, agentType, state, modelName, extra = {}) =>
  ({ id, port: 0, projectName, agentType, alive: true, state, modelName, ...extra });

const ASK = {
  controlMode: 'managed',
  question: 'npm test -- --runInBand',
  questionSummary: 'Run the test suite in api-server?',
  questionDetail: 'Bash · runs the full suite before the release commit',
  options: [{ index: 0, label: 'Allow once' }, { index: 1, label: 'Always allow' }, { index: 2, label: 'Deny' }],
  liveAnswerable: true,
  requestId: 'intro-req-1',
  currentTool: 'Bash',
};

let answeredAt = null;

function sessionsAt(t) {
  const asking = t >= BEATS.ask && answeredAt === null && t < BEATS.answerFallback;
  const api = asking
    ? session('intro-api', 'api-server', 'claude-code', 'awaiting_permission', 'claude-opus-4-5', ASK)
    : session('intro-api', 'api-server', 'claude-code', 'processing', 'claude-opus-4-5',
      { currentTool: 'Bash', activity: t >= BEATS.ask ? 'Running the test suite' : 'Preparing the release commit' });
  // The done notice needs a known turn end. Over a plain feed only Antigravity
  // reports one (working for 15 s or more, then idle), so it is the one that finishes.
  // The turn must start after the app connects (the first roster is a baseline).
  const mobileDone = t >= BEATS.done;
  const mobileWorking = t >= -3000 && !mobileDone;
  return [
    api,
    session('intro-web', 'website', 'codex-cli', 'processing', 'gpt-5.2-codex',
      { currentTool: 'apply_patch', activity: 'Fixing the pricing page layout' }),
    session('intro-docs', 'docs', 'opencode', 'processing', 'glm-4.6', { currentTool: 'edit', activity: 'Documenting webhook events' }),
    session('intro-bot', 'release-bot', 'openclaw', 'processing', 'claude-sonnet-4-5', { activity: 'Drafting release notes' }),
    session('intro-res', 'research', 'hermes', 'processing', 'hermes-4', { activity: 'Comparing queue libraries' }),
    session('intro-ui', 'design-system', 'kiro-cli', 'processing', 'auto', { activity: 'Unifying state colours' }),
    session('intro-mob', 'mobile-app', 'antigravity', mobileWorking ? 'processing' : 'idle', 'gemini-3-pro',
      { activity: mobileDone ? 'Built the onboarding screens' : mobileWorking ? 'Building the onboarding screens' : 'Ready' }),
  ];
}

function usage() {
  const iso = (ms) => new Date(EPOCH + ms).toISOString();
  return {
    type: 'usage_update',
    fiveHourPercent: 42, fiveHourResetsAt: iso(1.7 * 3600e3),
    sevenDayPercent: 18, sevenDayResetsAt: iso(4.9 * 86400e3),
    usageStale: false,
    codexPlanType: 'plus',
    codexRateLimits: {
      planType: 'plus',
      primary: { usedPercent: 27, windowMinutes: 300, resetsAt: iso(2.2 * 3600e3), stale: false },
      secondary: { usedPercent: 61, windowMinutes: 10080, resetsAt: iso(3.4 * 86400e3), stale: false },
    },
  };
}

function events(t) {
  const sessions = sessionsAt(t);
  const focus = sessions[0];
  return [
    {
      type: 'state_update', state: focus.state, sessionId: focus.id, focusedSessionId: '',
      agentType: focus.agentType, projectName: focus.projectName, modelName: focus.modelName,
      permissionMode: 'default', gatewayAvailable: true, gatewayConnected: true, gatewayHasError: false, daemonPort: 9120,
    },
    { type: 'sessions_list', sessions },
    usage(),
  ];
}

// Recent Work: the island fetches GET /apme/activity?recent=1 from the pinned port.
function activity() {
  const now = Date.now();
  const row = (i, agentType, projectName, task, result, score, mins, tokens) => ({
    originKey: `activity:v1:intro${i}`, agentType, sessionId: `intro-done-${i}`, taskIndex: 0, projectName,
    modelId: null, task, startedAt: now - (i * 47 + mins) * 60e3, endedAt: now - i * 47 * 60e3,
    durationMs: mins * 60e3, turnCount: 3, inputTokens: tokens[0], outputTokens: tokens[1], costUsd: null,
    overallScore: score, provenance: ['demo'], request: task, result, reply: result,
    evaluation: 'done', evaluatedAt: now - i * 46 * 60e3, measuredTurns: 3, turnUsage: null,
  });
  const rows = [
    row(1, 'claude-code', 'api-server', 'Add rate limiting to the public API', 'Tests passed · ready to merge', 0.92, 18, [182000, 9400]),
    row(2, 'codex-cli', 'website', 'Fix the pricing page layout on mobile', 'Layout fixed · one check still failing', 0.58, 9, [64000, 3100]),
    row(3, 'opencode', 'docs', 'Document the new webhook events', 'Tests passed · ready to merge', 0.88, 12, [41000, 5800]),
    row(4, 'claude-code', 'design-system', 'Unify the session state colours', 'Tests passed · ready to merge', 0.95, 26, [240000, 12000]),
  ];
  const agents = [...new Set(rows.map((r) => r.agentType))].map((agentType) => {
    const own = rows.filter((r) => r.agentType === agentType);
    return { agentType, taskCount: own.length, durationMs: own.reduce((a, r) => a + r.durationMs, 0),
      firstAt: Math.min(...own.map((r) => r.startedAt)), lastAt: Math.max(...own.map((r) => r.endedAt)) };
  });
  return { schema: 'agentdeck-activity/v1', capturedAt: now, rows, agents };
}

const http = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const body = url.pathname === '/apme/activity' ? activity()
    : url.pathname === '/apme/tasks' ? { tasks: [] }
      : url.pathname.startsWith('/apme/tasks/') ? { sample: null } : null;
  console.log(`${((Date.now() - EPOCH) / 1000).toFixed(2)}s http ${url.pathname}`);
  if (!body) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); return; }
  const text = JSON.stringify(body);
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
});
const wss = new WebSocketServer({ server: http });
const send = (socket, e) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(e));
const elapsed = () => Date.now() - EPOCH;

wss.on('connection', (socket) => {
  send(socket, { type: 'connection', status: 'connected' });
  for (const e of events(elapsed())) send(socket, e);
  socket.on('message', (data) => {
    const text = data.toString();
    if (text.includes('ping')) { send(socket, { type: 'pong' }); return; }
    console.log(`${(elapsed() / 1000).toFixed(2)}s message ${text.slice(0, 200)}`);
    if (answeredAt === null && /permission_decision|select_option|respond/.test(text) && elapsed() >= BEATS.ask) {
      answeredAt = elapsed();
      for (const client of wss.clients) for (const e of events(elapsed())) send(client, e);
    }
  });
});

let last = '';
let lastSent = 0;
const timer = setInterval(() => {
  const t = elapsed();
  const key = JSON.stringify(sessionsAt(t).map((s) => s.state));
  if (key !== last || t - lastSent >= 5000) {
    if (key !== last) console.log(`${(t / 1000).toFixed(2)}s states ${key}`);
    last = key;
    lastSent = t;
    for (const client of wss.clients) for (const e of events(t)) send(client, e);
  }
  if (t > BEATS.end + 5000) shutdown();
}, 100);

function shutdown() {
  clearInterval(timer);
  for (const s of wss.clients) s.terminate();
  wss.close(() => http.close(() => process.exit(0)));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
http.listen(PORT, '127.0.0.1', () => console.log(`island feed ws://127.0.0.1:${PORT} epoch ${EPOCH}`));
