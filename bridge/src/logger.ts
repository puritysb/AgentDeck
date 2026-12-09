import { constants, createWriteStream, ftruncateSync, closeSync, type WriteStream } from 'fs';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { ensurePrivateDirectory, openPrivateFile } from './private-files.js';

let debugStream: WriteStream | null = null;
let debugEnabled = false;
let ptyMode = false;

/** Enable PTY-safe debug logging under the daemon's private data directory. */
export function enableDebugLog(path?: string): void {
  const defaultPath = join(process.env.AGENTDECK_DATA_DIR || join(homedir(), '.agentdeck'), 'logs', 'agentdeck-debug.log');
  const file = path ?? defaultPath;
  try {
    if (path === undefined) ensurePrivateDirectory(dirname(file));
    const fd = openPrivateFile(file, constants.O_CREAT | constants.O_WRONLY);
    try {
      ftruncateSync(fd, 0);
    } catch (error) {
      closeSync(fd);
      throw error;
    }
    debugStream?.end();
    debugStream = createWriteStream(file, { fd });
    const stream = debugStream;
    stream.on('error', (error) => {
      if (stream === debugStream) debugStream = null;
      logError('Debug log write failed:', error.message);
    });
    debugEnabled = true;
    debugStream.write(`[agentdeck] Debug log started at ${new Date().toISOString()}\n`);
  } catch (error) {
    logError('Debug log unavailable:', error);
  }
}

/**
 * Suppress stderr logging after PTY is active (bridge shares terminal with PTY).
 * When enabled, log() redirects to debug file only (if --debug). Daemon/CLI never call this.
 */
export function setPtyMode(enabled: boolean): void {
  ptyMode = enabled;
}

/**
 * Wall-clock stamp for stderr lines. Daemon/CLI stderr goes to long-lived log
 * files (~/.agentdeck/daemon-stderr.log); without a timestamp a restart or a
 * device incident can't be placed in time, which repeatedly blocked root-cause
 * work on intermittent device (TRMNL/D200H) outages.
 */
function stamp(): string {
  return new Date().toISOString();
}

/** Standard logging to stderr (suppressed in PTY mode to avoid terminal noise) */
export function log(...args: unknown[]): void {
  if (ptyMode) {
    if (debugEnabled && debugStream) {
      const ts = new Date().toISOString().slice(11, 23);
      debugStream.write(`${ts} [log] ${args.map(String).join(' ')}\n`);
    }
    return;
  }
  process.stderr.write(`${stamp()} [agentdeck] ${args.map(String).join(' ')}\n`);
}

export function logTagged(tag: string, ...args: unknown[]): void {
  if (ptyMode) {
    if (debugEnabled && debugStream) {
      const ts = new Date().toISOString().slice(11, 23);
      debugStream.write(`${ts} [${tag}] ${args.map(String).join(' ')}\n`);
    }
    return;
  }
  process.stderr.write(`${stamp()} [${tag}] ${args.map(String).join(' ')}\n`);
}

/** Critical errors — always shown even in PTY mode (user action required) */
export function logError(...args: unknown[]): void {
  const msg = `${stamp()} [agentdeck] ERROR: ${args.map(String).join(' ')}\n`;
  process.stderr.write(msg);
  if (debugEnabled && debugStream) {
    const ts = new Date().toISOString().slice(11, 23);
    debugStream.write(`${ts} [ERROR] ${args.map(String).join(' ')}\n`);
  }
}

/** Debug logging — only goes to file when --debug is enabled */
export function debug(tag: string, ...args: unknown[]): void {
  if (!debugEnabled || !debugStream) return;
  const ts = new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
  debugStream.write(`${ts} [${tag}] ${args.map(String).join(' ')}\n`);
}

const throttledDebugAt = new Map<string, number>();

/**
 * Debug logging for events that repeat on a timer — an unrecognized OTel span
 * batch, a periodic probe failure. Emits at most once per `minIntervalMs` per
 * `key`, so `--debug` stays readable instead of thousands of lines a minute.
 */
export function debugThrottled(
  tag: string,
  key: string,
  minIntervalMs: number,
  ...args: unknown[]
): void {
  if (!debugEnabled || !debugStream) return;
  const now = Date.now();
  if (now - (throttledDebugAt.get(key) ?? 0) < minIntervalMs) return;
  throttledDebugAt.set(key, now);
  debug(tag, ...args);
}
