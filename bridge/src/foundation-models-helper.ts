import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'fs';
import { dirname, join } from 'path';
import { homedir, release } from 'os';
import { fileURLToPath } from 'url';
import { promisify } from 'node:util';
import { debug } from './logger.js';

export interface FoundationModelsHelperStatus {
  available: boolean;
  reason?: string;
  path?: string;
}

type Pending = {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

let helperPathCache: FoundationModelsHelperStatus | null = null;
let helperBuild: { controller: AbortController; result: Promise<FoundationModelsHelperStatus> } | undefined;
let generation = 0;

type HelperWorker = {
  process: ChildProcessWithoutNullStreams | null;
  stdout: string;
  pending: Map<number, Pending>;
};
const modelWorker: HelperWorker = { process: null, stdout: '', pending: new Map() };
// A separate process keeps the Swift helper's FIFO speech jobs out of the
// potentially slow Foundation Models queue. Its deadline can restart just
// this worker, including a stuck AVSpeech callback, without cancelling a judge.
const speechWorker: HelperWorker = { process: null, stdout: '', pending: new Map() };
let nextRequestId = 1;

const HELPER_REQUEST_TIMEOUT_MS = 60_000;
// Short-command transcription is sub-second once the model is warm; the
// generous ceiling covers the OS finishing its one-time dictation download.
const TRANSCRIBE_TIMEOUT_MS = 45_000;
// Host playback lasts as long as the utterance. WAV synthesis should not.
const SPEAK_TIMEOUT_MS = 120_000;
const SYNTHESIZE_TIMEOUT_MS = 10_000;

function dataDir(): string {
  return process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck');
}

function packageRoot(): string {
  // src/foundation-models-helper.ts in dev, dist/foundation-models-helper.js in npm.
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

function isExecutable(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

const CPU_TYPE_X86_64 = 0x01000007;
const CPU_TYPE_ARM64 = 0x0100000c;

/**
 * True when this Mach-O header carries a slice that runs natively on `arch`.
 * The npm tarball ships no helper binary (it compiles on demand), but a dev
 * tree, an `AGENTDECK_FM_HELPER` override, or a `~/.agentdeck` cache migrated
 * from another Mac can still present one built for the other CPU — and spawn()
 * fails with EBADARCH only *after* resolution has committed to that path, so
 * without this check the source-compile fallback never runs. Rosetta translates
 * x86_64 → arm64 only; an arm64 binary on an Intel Mac is simply dead.
 */
export function machoMatchesArch(header: Buffer, arch: string = process.arch): boolean {
  const want = arch === 'arm64' ? CPU_TYPE_ARM64 : arch === 'x64' ? CPU_TYPE_X86_64 : null;
  if (want == null || header.length < 8) return false;
  const leMagic = header.readUInt32LE(0);
  if (leMagic === 0xfeedfacf || leMagic === 0xfeedface) {
    return header.readUInt32LE(4) === want;
  }
  const beMagic = header.readUInt32BE(0);
  if (beMagic === 0xcafebabe || beMagic === 0xcafebabf) {
    const entrySize = beMagic === 0xcafebabe ? 20 : 32;
    const count = header.readUInt32BE(4);
    for (let i = 0; i < count; i += 1) {
      const offset = 8 + i * entrySize;
      if (offset + 4 > header.length) return false;
      if (header.readUInt32BE(offset) === want) return true;
    }
  }
  return false;
}

function helperMatchesArch(path: string): boolean {
  try {
    return machoMatchesArch(readFileSync(path));
  } catch {
    return false;
  }
}

function supportsFoundationModelsRuntime(): boolean {
  if (process.platform !== 'darwin') return false;
  const darwinMajor = Number(release().split('.')[0] ?? '0');
  // macOS 26 is Darwin 25.x. This is a cheap guard before trying a macOS 26 binary.
  return Number.isFinite(darwinMajor) && darwinMajor >= 25;
}

function sourcePath(): string {
  return join(packageRoot(), 'fm-helper', 'AgentDeckFMHelper.swift');
}

function bundledHelperPath(): string {
  return join(packageRoot(), 'assets', 'fm-helper', 'agentdeck-fm-helper');
}

function cachedHelperPath(): string {
  return join(dataDir(), 'fm-helper', 'agentdeck-fm-helper');
}

function sourceIsNewer(source: string, output: string): boolean {
  try {
    return statSync(source).mtimeMs > statSync(output).mtimeMs;
  } catch {
    return true;
  }
}

function buildScriptPath(): string {
  return join(packageRoot(), 'scripts', 'build-fm-helper.mjs');
}

/**
 * Compile the helper through the packaged build script rather than invoking
 * swiftc here: the script owns the `__info_plist` embedding and the ad-hoc
 * signature, and a second copy of those flags would drift into a binary that
 * TCC kills on the first mic or speech request.
 */
async function compileHelper(output: string, signal: AbortSignal): Promise<FoundationModelsHelperStatus> {
  let staging: string | undefined;
  try {
    mkdirSync(dirname(output), { recursive: true });
    const script = buildScriptPath();
    if (!existsSync(script)) {
      return { available: false, reason: `Foundation Models helper build script missing: ${script}` };
    }
    // A cold Swift build can outlast a complete roster/heartbeat interval.
    // Keep the daemon responsive and publish only a finished binary, even
    // when a second CLI process shares this cache.
    staging = mkdtempSync(join(dirname(output), '.build-'));
    const binary = join(staging, 'agentdeck-fm-helper');
    await promisify(execFile)(process.execPath, [script, '--out', binary], {
      windowsHide: true, timeout: 60_000, signal, killSignal: 'SIGKILL',
    });
    signal.throwIfAborted();
    if (!isExecutable(binary)) {
      return { available: false, reason: 'Foundation Models helper build produced no binary' };
    }
    chmodSync(binary, 0o755);
    renameSync(binary, output);
    return { available: true, path: output };
  } catch (err) {
    return {
      available: false,
      reason:
        `failed to build Foundation Models helper: ${String(err).slice(0, 160)} — ` +
        'the helper compiles on demand and needs the Swift toolchain; install Xcode Command Line Tools (xcode-select --install) and retry',
    };
  } finally {
    if (staging) {
      try { rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
}

/**
 * True when the binary carries the usage descriptions TCC demands before it will
 * prompt for the microphone or speech recognition. A binary built by an older
 * build script has none, and the failure mode is not a denied request but a
 * SIGABRT the moment voice is used — so a plist-less bundled binary is worth
 * rebuilding from source even though it serves the judge path perfectly well.
 */
function hasVoiceUsageDescriptions(path: string): boolean {
  try {
    return readFileSync(path).includes('NSSpeechRecognitionUsageDescription');
  } catch {
    return false;
  }
}

export function clearFoundationModelsHelperForTests(): void {
  helperPathCache = null;
  stopFoundationModelsHelper();
}

/** Warm paths resolve inline so a speech command can be issued immediately.
 * All callers share the same promise during an on-demand Swift build. */
export function resolveFoundationModelsHelper(): FoundationModelsHelperStatus | Promise<FoundationModelsHelperStatus> {
  if (helperBuild) return helperBuild.result;
  if (helperPathCache) return helperPathCache;
  if (!supportsFoundationModelsRuntime()) {
    helperPathCache = { available: false, reason: 'macOS 26+ required for Foundation Models helper' };
    return helperPathCache;
  }

  const envPath = process.env.AGENTDECK_FM_HELPER;
  if (envPath) {
    if (!isExecutable(envPath)) {
      helperPathCache = { available: false, reason: `AGENTDECK_FM_HELPER is not executable: ${envPath}` };
    } else if (!helperMatchesArch(envPath)) {
      // An explicit override is a statement of intent — refuse loudly rather
      // than silently falling back to a different binary than the one named.
      helperPathCache = { available: false, reason: `AGENTDECK_FM_HELPER is built for a different CPU architecture (need ${process.arch}): ${envPath}` };
    } else {
      helperPathCache = { available: true, path: envPath };
    }
    return helperPathCache;
  }

  const bundled = bundledHelperPath();
  const bundledUsable = isExecutable(bundled) && helperMatchesArch(bundled);
  if (bundledUsable && hasVoiceUsageDescriptions(bundled)) {
    helperPathCache = { available: true, path: bundled };
    return helperPathCache;
  }

  const source = sourcePath();
  if (!existsSync(source)) {
    helperPathCache = bundledUsable
      ? { available: true, path: bundled }
      : { available: false, reason: 'Foundation Models helper source not packaged' };
    return helperPathCache;
  }

  const cached = cachedHelperPath();
  if (isExecutable(cached) && helperMatchesArch(cached) && hasVoiceUsageDescriptions(cached) && !sourceIsNewer(source, cached)) {
    helperPathCache = { available: true, path: cached };
    return helperPathCache;
  }

  const controller = new AbortController();
  const result = compileHelper(cached, controller.signal).then(compiled => {
    if (controller.signal.aborted) return { available: false, reason: 'Foundation Models helper stopped' };
    // A bundled binary predating the voice plist can still run the judge.
    helperPathCache = compiled.available || !bundledUsable ? compiled : { available: true, path: bundled };
    return helperPathCache;
  }).finally(() => {
    if (helperBuild?.controller === controller) helperBuild = undefined;
  });
  helperBuild = { controller, result };
  return result;
}

function rejectAllPending(worker: HelperWorker, reason: string): void {
  for (const [id, item] of worker.pending.entries()) {
    clearTimeout(item.timer);
    item.reject(new Error(reason));
    worker.pending.delete(id);
  }
}

function ensureHelperProcess(worker: HelperWorker, resolved: FoundationModelsHelperStatus): ChildProcessWithoutNullStreams {
  if (!resolved.available || !resolved.path) {
    throw new Error(resolved.reason ?? 'Foundation Models helper unavailable');
  }
  if (worker.process && !worker.process.killed) return worker.process;

  worker.stdout = '';
  // windows-hide-exempt: the helper is a Swift binary for macOS 26+ Foundation
  // Models; `foundationModelsSupported()` gates every path here on darwin.
  const proc = spawn(resolved.path, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
  });
  worker.process = proc;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk: string) => {
    if (worker.process !== proc) return;
    worker.stdout += chunk;
    let newline = worker.stdout.indexOf('\n');
    while (newline >= 0) {
      const line = worker.stdout.slice(0, newline).trim();
      worker.stdout = worker.stdout.slice(newline + 1);
      if (line) handleHelperLine(worker, line);
      newline = worker.stdout.indexOf('\n');
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk: string) => {
    const text = chunk.trim();
    if (text) debug('APME', `Foundation Models helper stderr: ${text.slice(0, 300)}`);
  });
  proc.on('exit', (code, signal) => {
    if (worker.process !== proc) return;
    worker.process = null;
    rejectAllPending(worker, `Foundation Models helper exited (${code ?? signal ?? 'unknown'})`);
  });
  proc.on('error', (err) => {
    if (worker.process !== proc) return;
    worker.process = null;
    rejectAllPending(worker, `Foundation Models helper error: ${String(err)}`);
  });
  return proc;
}

function handleHelperLine(worker: HelperWorker, line: string): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    debug('APME', `Foundation Models helper emitted non-JSON line: ${line.slice(0, 160)}`);
    return;
  }
  const id = typeof parsed.id === 'number' ? parsed.id : null;
  if (id == null) return;
  const item = worker.pending.get(id);
  if (!item) return;
  clearTimeout(item.timer);
  worker.pending.delete(id);
  item.resolve(parsed);
}

async function requestHelper(payload: Record<string, unknown>, timeoutMs = HELPER_REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const worker = payload.type === 'synthesize' || payload.type === 'speak' ? speechWorker : modelWorker;
  const started = generation;
  const status = resolveFoundationModelsHelper();
  const resolved = status instanceof Promise ? await status : status;
  if (started !== generation) throw new Error('Foundation Models helper stopped');
  const proc = ensureHelperProcess(worker, resolved);
  const id = nextRequestId++;
  const message = { id, ...payload };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.pending.delete(id);
      reject(new Error('Foundation Models helper request timed out'));
      if (worker === speechWorker && worker.process === proc) {
        worker.process = null;
        rejectAllPending(worker, 'Speech helper restarted after timeout');
        proc.kill('SIGKILL');
      }
    }, timeoutMs);
    worker.pending.set(id, { resolve, reject, timer });
    proc.stdin.write(`${JSON.stringify(message)}\n`, (err) => {
      if (err) {
        clearTimeout(timer);
        worker.pending.delete(id);
        reject(err);
      }
    });
  });
}

export async function probeFoundationModelsHelper(): Promise<FoundationModelsHelperStatus> {
  const started = generation;
  const resolved = await resolveFoundationModelsHelper();
  if (started !== generation) return { available: false, reason: 'Foundation Models helper stopped' };
  if (!resolved.available) return resolved;
  try {
    const response = await requestHelper({ type: 'health' }, 8_000);
    if (response.status === 'ready') return { available: true, path: resolved.path };
    return {
      available: false,
      path: resolved.path,
      reason: typeof response.reason === 'string' ? response.reason : 'Foundation Models helper unavailable',
    };
  } catch (err) {
    return { available: false, path: resolved.path, reason: String(err) };
  }
}

export async function callFoundationModelsHelper(
  prompt: string,
  instructions?: string,
  opts: { maxTokens?: number; timeoutMs?: number } = {},
): Promise<string> {
  const response = await requestHelper(
    {
      type: 'generate',
      prompt,
      instructions,
      temperature: 0,
      ...(opts.maxTokens ? { maximumResponseTokens: opts.maxTokens } : {}),
    },
    opts.timeoutMs,
  );
  if (typeof response.text === 'string' && response.text.length > 0) return response.text;
  const reason = typeof response.reason === 'string' ? response.reason : 'no reason';
  const code = typeof response.error === 'string' ? response.error : 'unavailable';
  throw new Error(`Foundation Models helper ${code}: ${reason}`);
}

export function stopFoundationModelsHelper(): void {
  generation++;
  helperBuild?.controller.abort();
  helperBuild = undefined;
  for (const worker of [modelWorker, speechWorker]) {
    const proc = worker.process;
    worker.process = null;
    if (proc) { try { proc.kill('SIGTERM'); } catch { /* ignore */ } }
    rejectAllPending(worker, 'Foundation Models helper stopped');
  }
}

/**
 * Transcribe a WAV with Apple's on-device speech recognizer through the same
 * bundled Swift helper the judge uses. This is the CLI daemon's *only* STT
 * path: whisper.cpp was retired because it demanded arm64 Homebrew, a
 * ~1.5 GB model download and a second server process (docs/voice-setup.md).
 * Same engine, same privacy posture (`requiresOnDeviceRecognition`) as the
 * Swift daemon's native path, with nothing for the user to install.
 */
export async function transcribeWithHelper(
  wavPath: string,
  locale?: string,
): Promise<string> {
  const response = await requestHelper(
    { type: 'transcribe', wav: wavPath, ...(locale ? { locale } : {}) },
    TRANSCRIBE_TIMEOUT_MS,
  );
  if (typeof response.error === 'string') {
    throw new Error(`${response.error}: ${String(response.reason ?? '')}`.trim());
  }
  const text = typeof response.text === 'string' ? response.text.trim() : '';
  return text;
}

/** Hard ceiling on one push-to-talk hold; matches the helper's own clamp. */
export const RECORD_MAX_MS = 30_000;

/**
 * Capture the host microphone into a 16 kHz mono PCM16 WAV. Resolves when the
 * capture ends — either `stopHelperRecording()` was called (PTT release) or
 * `maxMs` elapsed. This replaces the sox/iTerm2-grant capture that got the
 * original Stream Deck Voice dial pulled before the Marketplace submission:
 * the mic TCC grant now belongs to the daemon's own bundled helper.
 */
export async function recordWithHelper(
  outPath: string,
  opts: { maxMs?: number } = {},
): Promise<{ wav: string; durationMs: number; stopReason: string }> {
  const maxMs = Math.min(opts.maxMs ?? RECORD_MAX_MS, 120_000);
  let response: Record<string, unknown>;
  try {
    response = await requestHelper({ type: 'record', wav: outPath, maxMs }, maxMs + 15_000);
  } catch (err) {
    // Peer silence is the signal, not the end of it: the helper allows one
    // capture at a time, so a timed-out record leaves its slot armed and every
    // later press answers `busy`. Release it before surfacing the failure.
    await stopHelperRecording({ cancel: true }).catch(() => false);
    throw err;
  }
  if (response.cancelled === true) {
    throw new Error('record_cancelled');
  }
  if (typeof response.error === 'string') {
    throw new Error(`${response.error}: ${String(response.reason ?? '')}`.trim());
  }
  return {
    wav: typeof response.wav === 'string' ? response.wav : outPath,
    durationMs: typeof response.durationMs === 'number' ? response.durationMs : 0,
    stopReason: typeof response.stopReason === 'string' ? response.stopReason : 'stopped',
  };
}

/**
 * End (or abandon) the in-flight `recordWithHelper` capture. Returns false when
 * nothing was recording — a release that raced the max-duration stop.
 */
export async function stopHelperRecording(opts: { cancel?: boolean } = {}): Promise<boolean> {
  const response = await requestHelper(
    { type: opts.cancel ? 'record_cancel' : 'record_stop' },
    10_000,
  );
  return response.stopped === true;
}

/** Speak a reply through the host's audio output (AVSpeechSynthesizer). */
export async function speakWithHelper(
  text: string,
  opts: { locale?: string; voice?: string; rate?: number } = {},
): Promise<void> {
  const response = await requestHelper(
    { type: 'speak', text, ...opts },
    SPEAK_TIMEOUT_MS,
  );
  if (typeof response.error === 'string') {
    throw new Error(`${response.error}: ${String(response.reason ?? '')}`.trim());
  }
}

/**
 * Synthesize to a 16 kHz mono PCM16 WAV instead of the host speakers, for
 * streaming to a board that has its own amplifier. The host is the wrong
 * output when the user carried the device to another room — which is the whole
 * point of a battery-powered pager.
 */
export async function synthesizeWavWithHelper(
  text: string,
  outPath: string,
  opts: { locale?: string; voice?: string; rate?: number } = {},
): Promise<{ wav: string; sampleRate: number; durationMs: number }> {
  const response = await requestHelper(
    { type: 'synthesize', text, wav: outPath, ...opts },
    SYNTHESIZE_TIMEOUT_MS,
  );
  if (typeof response.error === 'string') {
    throw new Error(`${response.error}: ${String(response.reason ?? '')}`.trim());
  }
  return {
    wav: typeof response.wav === 'string' ? response.wav : outPath,
    sampleRate: typeof response.sampleRate === 'number' ? response.sampleRate : 16000,
    durationMs: typeof response.durationMs === 'number' ? response.durationMs : 0,
  };
}
