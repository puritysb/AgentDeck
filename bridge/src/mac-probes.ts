import { Worker } from 'node:worker_threads';

export const MAX_CONCURRENT_PROBES = 24;
type Command = '/usr/sbin/lsof' | 'lsof' | 'ps' | 'pmset' | 'ioreg' | 'pgrep';
export type Probe = { id: number; file: Command; args: string[]; deadline: number; maxBuffer: number };
type Answer = { stdout: string; code: number } | undefined;

// execFile waits asynchronously for exit, but posix_spawn itself can stall
// under load. Keep that syscall off the daemon's HTTP and WebSocket loop.
export class MacProbes {
  private worker?: Worker;
  private nextId = 0;
  private pending = new Map<number, (answer: Answer) => void>();

  private start(): Worker {
    const worker = new Worker(new URL('./mac-probe-worker.js', import.meta.url));
    const failed = () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const finish of this.pending.values()) finish(undefined);
      this.pending.clear();
    };
    worker.on('error', failed);
    worker.on('exit', failed);
    worker.on('message', ({ id, answer }: { id: number; answer: Answer }) => {
      if (this.worker !== worker) return;
      this.pending.get(id)?.(answer);
      this.pending.delete(id);
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  // A timed-out probe keeps its slot until the child exits. A stalled spawn
  // must not build an unbounded queue or start extra copies of a display probe.
  run(file: Command, args: string[], timeout: number, maxBuffer: number,
      finish: (answer: Answer) => void): () => void {
    if (this.pending.size >= MAX_CONCURRENT_PROBES) {
      finish(undefined);
      return () => {};
    }
    const probe: Probe = { id: ++this.nextId, file, args, deadline: performance.now() + timeout, maxBuffer };
    this.pending.set(probe.id, answer => finish(performance.now() < probe.deadline ? answer : undefined));
    try {
      (this.worker ?? this.start()).postMessage(probe);
    } catch {
      this.pending.delete(probe.id);
      finish(undefined);
    }
    return () => {
      if (this.pending.has(probe.id)) this.worker?.postMessage({ cancel: probe.id });
    };
  }

  read(file: Command, args: string[], timeout: number, maxBuffer: number): Promise<Answer> {
    return new Promise(resolve => {
      const timer = setTimeout(() => { resolve(undefined); cancel(); }, timeout);
      const cancel = this.run(file, args, timeout, maxBuffer, answer => {
        clearTimeout(timer);
        resolve(answer);
      });
    });
  }
}

// Background scans must not queue ahead of a new connection's identity check.
export let peerProbes: MacProbes | undefined;
export let backgroundProbes: MacProbes | undefined;
export function isolateDaemonProbes(): void {
  if (process.platform !== 'darwin') return;
  peerProbes ??= new MacProbes();
  backgroundProbes ??= new MacProbes();
}
