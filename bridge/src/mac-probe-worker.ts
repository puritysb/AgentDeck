import { execFile, type ChildProcess } from 'node:child_process';
import { parentPort } from 'node:worker_threads';
import type { Probe } from './mac-probes.js';

const children = new Map<number, ChildProcess>();
parentPort!.on('message', (request: Probe | { cancel: number }) => {
  if ('cancel' in request) {
    children.get(request.cancel)?.kill('SIGKILL');
    return;
  }
  const { id, file, args, deadline, maxBuffer } = request;
  const timeout = Math.floor(deadline - performance.now());
  if (timeout <= 0) return parentPort!.postMessage({ id });
  try {
    const child = execFile(file, args, { windowsHide: true, timeout, maxBuffer, killSignal: 'SIGKILL', encoding: 'utf8' }, (error, stdout) => {
      children.delete(id);
      const code = !error ? 0 : !error.killed && !error.signal ? error.code : undefined;
      const answer = typeof code === 'number' ? { code, stdout } : undefined;
      parentPort!.postMessage({ id, answer });
    });
    children.set(id, child);
  } catch {
    parentPort!.postMessage({ id });
  }
});
