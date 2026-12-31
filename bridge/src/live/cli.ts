import type { Command } from 'commander';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fetchLocalOperator } from '../local-peer.js';
import { readDaemonInfo, getDataDir } from '../session-registry.js';
import { loadDaemonSettings } from '../daemon-settings.js';
import { recordWithHelper, speakWithHelper, stopFoundationModelsHelper, stopHelperRecording } from '../foundation-models-helper.js';
import { readBoundedRegularFile } from '../private-files.js';
import type { VoiceTranscriptionSettings } from '../device-transcription.js';
import { Desk, directed, summary, type Row } from './desk.js';
import { Evidence, sources } from './evidence.js';
import { collectTurn, readMono, recognize, withRecording } from './audio.js';
import { converse, type Provider } from './provider.js';

interface Photo { id: string; path: string; target: string; digest: string; expires: number }
async function owner(action: string, selection?: { id: string; target: string } | { enabled?: boolean }) {
  // Use a registered daemon even on a custom port. Do not scan for a fallback.
  const daemon = readDaemonInfo();
  if (!daemon) throw new Error('A local AgentDeck daemon is required');
  const response = await fetchLocalOperator(daemon.httpPort ?? daemon.port, '/local/live', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...selection }), signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!response.ok) throw new Error(`Local Live request failed (HTTP ${response.status}). Check the Node daemon build and target.`);
  return await response.json() as { roster: Row[]; photo?: Photo | null; boards: string; hostPtt: string; presence?: unknown; wake?: unknown; wakePolicy?: string; adaptation?: unknown; reviewConfigured?: boolean };
}

async function approvedPhoto(id: string, target: string) {
  const photo = (await owner('preview')).photo;
  if (!photo || photo.id !== id || !target || photo.target !== target) throw new Error('Stale or mismatched photo');
  const bytes = readBoundedRegularFile(photo.path, 1024 * 1024);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== photo.digest) throw new Error('Photo changed or too large');
  const consumed = (await owner('consume', { id, target })).photo;
  if (consumed?.digest !== photo.digest) throw new Error('Photo approval expired');
  return bytes;
}

async function manualRecording() {
  if (!process.stdin.isTTY) throw new Error('Interactive input required for microphone capture');
  return withRecording(async path => {
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    const recording = recordWithHelper(path, { maxMs: 30000 });
    const prompt = new AbortController();
    const cancel = () => { void stopHelperRecording({ cancel: true }).catch(() => {}); };
    terminal.once('SIGINT', cancel);
    try {
      const released = terminal.question('Recording locally. Enter stops, Ctrl-C cancels.\n', { signal: prompt.signal })
        .then(() => stopHelperRecording()).catch(() => false);
      const result = await recording;
      terminal.close();
      if (result.stopReason !== 'stopped' || !await released) throw new Error('Incomplete microphone capture');
      return { pcm: readMono(path), manual: true };
    } finally { prompt.abort(); terminal.close(); }
  });
}

interface Input { mic?: boolean; wav?: string; pcm?: boolean; speak?: boolean; shadow?: boolean }
async function ask(question: string | undefined, opts: Input) {
  if ([question, opts.mic, opts.wav, opts.pcm].filter(Boolean).length !== 1) {
    throw new Error('Choose one question, --mic, --wav or --pcm');
  }
  const evidence = new Evidence(getDataDir(), 'mac');
  const settings = loadDaemonSettings().voice as VoiceTranscriptionSettings | undefined;
  let start = performance.now();
  let gap: number | undefined;
  try {
    let text = question ?? '';
    if (!question) {
      const input = opts.mic ? await manualRecording()
        : { pcm: opts.wav ? readMono(opts.wav) : await readPipe(evidence.report().endpoint.selectedMs), manual: false };
      start = performance.now();
      const result = await recognize(input.pcm, settings ?? {});
      text = result.text;
      if (input.manual && result.voicedMs >= 160) gap = result.gapMs;
    }
    if (opts.shadow) {
      const candidate = directed(text);
      evidence.record(candidate ? 'shadow' : 'rejected', performance.now() - start);
      console.log(JSON.stringify({ candidate, dispatched: false }));
      return;
    }
    const { roster } = await owner('roster');
    const answer = new Desk().answer(text, roster);
    if (!answer) {
      evidence.record('rejected', performance.now() - start);
      console.error('No supported status question detected. Nothing sent.');
      process.exitCode = 2;
      return;
    }
    console.log(answer);
    if (opts.speak) await speakWithHelper(answer, { locale: settings?.locale });
    evidence.record('answered', performance.now() - start, gap);
  } catch (err) {
    evidence.record('failed', performance.now() - start);
    throw err;
  } finally { stopFoundationModelsHelper(); }
}

async function readPipe(pause: number) {
  if (process.stdin.isTTY) throw new Error('Pipe raw 16 kHz mono PCM16 on stdin');
  const timeout = setTimeout(() => process.stdin.destroy(new Error('PCM input timeout')), 35000);
  try { return await collectTurn(process.stdin, pause); }
  finally { clearTimeout(timeout); }
}

async function cloud(provider: Provider, opts: {
  seconds: string; shareStatus?: boolean; photo?: string; target?: string; wav?: string;
}) {
  if (provider !== 'openai' && provider !== 'gemini') throw new Error('Choose openai or gemini');
  if (process.stdout.isTTY || (!opts.wav && process.stdin.isTTY)) throw new Error('Pipe PCM16 input and redirect raw audio output');
  if (!!opts.photo !== !!opts.target || (opts.photo && provider !== 'gemini')) {
    throw new Error('A still requires gemini, --photo <id> and --target <session>');
  }
  const seconds = Number(opts.seconds);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 120) throw new Error('Choose 1–120 seconds');
  if (!(provider === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY)?.trim()) {
    throw new Error('Missing credentials for ' + provider);
  }
  const wav = opts.wav && readMono(opts.wav);
  const counts = opts.shareStatus ? summary((await owner('roster')).roster) : undefined;
  const photo = opts.photo ? await approvedPhoto(opts.photo, opts.target!) : undefined;
  const evidence = new Evidence(getDataDir(), provider);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.once('error', stop);
  const start = performance.now();
  console.error(`Live • ${provider} • up to ${seconds}s • audio${counts ? ' + aggregate counts' : ''}${photo ? ' + one JPEG' : ''}. Ctrl-C stops transmission.`);
  try {
    const result = await converse({
      provider, seconds, signal: controller.signal, counts, photo,
      input: wav ? (async function* () { yield wav; })() : process.stdin,
      ready: () => console.error('Streaming. Output PCM16 mono at ' + (provider === 'openai' ? '16000' : '24000') + ' Hz.'),
      play: bytes => {
        if (process.stdout.writableLength > 96000) throw new Error('Output stalled');
        process.stdout.write(bytes);
      },
    });
    evidence.record('closed', performance.now() - start);
    console.error(JSON.stringify(result));
  } catch (err) {
    evidence.record(controller.signal.aborted ? 'interrupted' : 'failed', performance.now() - start);
    throw err;
  } finally {
    if (!wav) process.stdin.destroy();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.stdout.off('error', stop);
  }
}

function handled<T extends unknown[]>(run: (...args: T) => Promise<void>) {
  return async (...args: T) => {
    try { await run(...args); }
    catch (error) {
      console.error('Live • ' + (error instanceof Error ? error.message : 'Request failed'));
      process.exitCode = 1;
    }
  };
}

export function registerLive(program: Command) {
  const live = program.command('live').description('Read-only desk voice, private evaluation and opt-in audio streaming');
  live.command('ask [question]').description('Ask for session status in English or Korean, without dispatching a prompt')
    .option('--wav <file>', 'Local mono 16 kHz PCM16 WAV')
    .option('--mic', 'Record locally until Enter (macOS)')
    .option('--pcm', 'End one raw PCM16 turn on learned silence (stdin)')
    .option('--shadow', 'Only check the wake phrase locally, with no speech or agent requests')
    .option('--speak', 'Speak the local answer on macOS')
    .action(handled(ask));
  live.command('status').description('Check active Live modes and aggregate counts on the local Node daemon')
    .action(handled(async () => {
      const { roster, boards, hostPtt, presence, adaptation, wakePolicy, reviewConfigured } = await owner('roster');
      console.log(JSON.stringify({ boards, hostPtt, presence, adaptation, wakePolicy, reviewConfigured, ...summary(roster) }));
    }));
  live.command('wake <mode>').description('Read or explicitly change the USB IPS10 wake switch (status, on, off)')
    .action(handled(async (mode: string) => {
      if (!['on', 'off', 'status'].includes(mode)) throw new Error('Choose on, off or status');
      const { wake } = await owner('wake', mode === 'status' ? {} : { enabled: mode === 'on' });
      console.log(JSON.stringify(wake));
    }));
  live.command('photo').description('Inspect the pending local still and pinned target without sharing it')
    .action(handled(async () => { console.log(JSON.stringify((await owner('preview')).photo ?? null, null, 2)); }));
  live.command('connect <provider>').description('Stream PCM16 to openai or gemini. Raw reply audio goes to stdout.')
    .option('--seconds <n>', 'Absolute connection budget in seconds (1–120)', '30')
    .option('--share-status', 'Attach only aggregate session counts at startup')
    .option('--wav <file>', 'Pace a local mono 16 kHz PCM16 WAV instead of reading stdin')
    .option('--photo <id>', 'Explicitly share one staged still with Gemini')
    .option('--target <session>', 'Confirm the exact session shown by live photo')
    .action(handled(cloud));
  live.command('report').description('Show local measurements and endpoint selection')
    .option('--detail', 'Include counterfactual cuts at every candidate threshold')
    .action(handled(async (options: { detail?: boolean }) => {
      const reports = sources.map(s => new Evidence(getDataDir(), s).report());
      console.log(JSON.stringify(reports, options.detail ? undefined : (key, value) => key === 'candidates' ? undefined : value, 2));
    }));
  live.command('reset <source>').description('Forget the measurements for one source')
    .action(handled(async (source: typeof sources[number]) => { new Evidence(getDataDir(), source).reset(); }));
}
