// Run against the built CLI. No account, microphone, attached board or shared
// daemon. Optional speech run uses local macOS synthesis and whisper.cpp.
import { execFileSync, execFile, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { BoardDesk } from '../dist/live/boards.js';
import { buildWav } from '../dist/device-voice.js';
import { readMono, collectTurn } from '../dist/live/audio.js';
import { Evidence } from '../dist/live/evidence.js';
import { measure, FRAME_BYTES } from '../dist/live/endpoint.js';
import { Readable } from 'node:stream';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'agentdeck-live-bench-'));
const data = join(home, '.agentdeck');
const env = {
  PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home,
  AGENTDECK_DATA_DIR: data, AGENTDECK_LOOPBACK_ONLY: '1', AGENTDECK_DAEMON_NO_SERIAL: '1',
  AGENTDECK_DAEMON_NO_GATEWAY: '1', AGENTDECK_CODEX_LIVE_USAGE: '0',
  AGENTDECK_FM_HELPER: join(home, 'no-helper'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
};
const options = { env, cwd: home, timeout: 90000, windowsHide: true };
const vad = process.argv.includes('--vad');
const speech = vad || process.argv.includes('--speech');
const voice = { liveBoards: 'shadow' };
let child;
const report = { fixture: 'synthetic', cloud: false, speech, vad };
try {
  mkdirSync(data, { mode: 0o700 });
  if (speech) {
    const base = join(process.env.HOME, '.local/share/whisper-cpp');
    Object.assign(voice, {
      locale: 'ko-KR', transcriber: 'whisper-cpp',
      whisperCli: process.env.LIVE_WHISPER_CLI ?? '/opt/homebrew/bin/whisper-cli',
      whisperModel: process.env.LIVE_WHISPER_MODEL ?? join(base, 'ggml-base.bin'),
    });
    if (vad) Object.assign(voice, {
      whisperVadCli: process.env.LIVE_VAD_CLI ?? '/opt/homebrew/bin/whisper-vad-speech-segments',
      whisperVadModel: process.env.LIVE_VAD_MODEL ?? join(base, 'ggml-silero-v5.1.2.bin'),
    });
    for (const path of [voice.whisperCli, voice.whisperModel, voice.whisperVadCli, voice.whisperVadModel].filter(Boolean)) {
      assert.ok(existsSync(path), 'Missing local Whisper or VAD prerequisite');
    }
  }
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ voice, llm: { mlx: { endpoint: 'http://127.0.0.1:9' } } }));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const url = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, [cli, 'daemon', 'start', '--foreground', '--loopback', '--local', '--no-build',
    '--port-window', port + '-' + port, '--port', String(port)], {
    env, cwd: home, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', b => { errors = (errors + b).slice(-1000); });
  const wait = async (probe, message) => {
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      if (child.exitCode !== null || child.signalCode) throw new Error('Test daemon exited. ' + errors);
      if (await probe()) return;
      await delay(150);
    }
    throw new Error(message);
  };
  await wait(async () => {
    try {
      const r = await fetch(url + '/health', { signal: AbortSignal.timeout(3000) });
      return (await r.json()).pid === child.pid && existsSync(join(data, 'daemon.json'));
    } catch { return false; }
  }, 'Isolated daemon startup failed');
  const origin = await fetch(url + '/local/live', { method: 'POST', headers: { origin: 'https://example.org' },
    body: '{"action":"roster"}', signal: AbortSignal.timeout(9000) });
  assert.ok([401,403].includes(origin.status));
  report.browserDenied = origin.status;
  async function ask(...args) {
    const { stdout } = await run(process.execPath, [cli, 'live', 'ask', ...args], options);
    return stdout.trim();
  }
  const modes = JSON.parse((await run(process.execPath, [cli, 'live', 'status'], options)).stdout);
  assert.equal(modes.boards, 'shadow');
  assert.equal(modes.hostPtt, 'off');
  const photo = await fetch(url + '/esp32/photo?board=t_display_pro&sessionId=bench-unavailable', {
    method: 'POST', body: Buffer.from([255, 216, 255, 217]), signal: AbortSignal.timeout(10000),
  });
  assert.equal(photo.status, 200);
  const pending = JSON.parse((await run(process.execPath, [cli, 'live', 'photo'], options)).stdout);
  assert.equal(pending.target, 'bench-unavailable');
  assert.ok(pending.path.startsWith(home));
  assert.ok(pending.id && pending.digest);
  report.camera = 'staged locally';
  report.local = await ask('status');
  assert.match(report.local, /sessions, \d+ working, \d+ waiting/);
  if (speech) {
    const wav = join(home, 'question.wav');
    execFileSync('/usr/bin/say', ['-v', 'Yuna', '-o', wav, '--data-format=LEI16@16000', '지금 작업 상태 알려줘.'],
      { timeout: 60000, windowsHide: true });
    report.korean = await ask('--wav', wav);
    assert.match(report.korean, /세션 .*응답을 기다립니다/);
    // The same question is intentional on a held control and incidental on
    // the automatic path. Compare both decisions on the same ASR output.
    const manifest = join(home, 'manifest.json');
    const variants = join(home, 'variants.json');
    const results = join(home, 'results.json');
    writeFileSync(manifest, JSON.stringify({ cases: [
      { id: 'manual-status', kind: 'synthetic', audio: wav, commandExpected: true, liveExpected: false },
    ] }));
    writeFileSync(variants, JSON.stringify({ variants: { local: voice } }));
    const evaluator = fileURLToPath(new URL('./evaluate-device-voice.mjs', import.meta.url));
    await run(process.execPath, [evaluator, manifest, variants, results, 'local'], options);
    report.replay = JSON.parse(readFileSync(results, 'utf8')).summary[0].live;
    assert.deepEqual(report.replay, { cases: 1, positives: 0, falseAccepts: 0, falseRejects: 0 });
    const pcm = readMono(wav);
    const upload = await fetch(url + '/esp32/voice?board=ips_10&sessionId=openclaw-personal&rate=16000', {
      method: 'POST', body: pcm, signal: AbortSignal.timeout(10000),
    });
    assert.equal(upload.status, 200);
    const trace = new Evidence(data, 'ips_10');
    await wait(() => trace.report().retained === 1, 'Voice outcome missing');
    if (trace.report().counts.failed) throw new Error('Board transcription failed before wake verification. ' + errors);
    assert.equal(trace.report().wake.counts.rejected, 1, 'A non-addressed phrase must be rejected');
    report.ips10NonAddressed = 'rejected';
    assert.doesNotMatch(readFileSync(join(data, 'live-ips_10.json'), 'utf8'), /작업|상태|openclaw/);
    report.speechMs = new Evidence(data, 'mac').report().localAnswerMs;
  }
  const board = new BoardDesk(data);
  const voiced = Buffer.alloc(FRAME_BYTES * 15, 4);
  const sample = pause => Buffer.concat([voiced, Buffer.alloc(FRAME_BYTES * pause), voiced, Buffer.alloc(FRAME_BYTES * 120)]);
  const experiment = async () => {
    const ms = new Evidence(data, 't_embed').report().endpoint.selectedMs;
    const result = await collectTurn(Readable.from([sample(18)]), ms);
    assert.equal(measure(result).voicedMs, 600);
    return ms;
  };
  report.beforeMs = await experiment();
  async function hold(pause) {
    const path = join(home, 'hold.wav');
    writeFileSync(path, buildWav(sample(pause), 16000));
    const reply = await board.begin('desk', 't_embed', false).answer('status', path, async () => []);
    assert.match(reply, /0 sessions/);
  }
  for (let i = 0; i < 16; i++) await hold(10 + (i % 8));
  report.promotedMs = await experiment();
  await hold(41);
  report.afterDriftMs = await experiment();
  assert.deepEqual([report.beforeMs, report.promotedMs, report.afterDriftMs], [1200, 600, 1200]);
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (child && child.exitCode === null && !child.signalCode) {
    const done = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    await done;
    clearTimeout(timer);
  }
  rmSync(home, { recursive: true, force: true });
}
