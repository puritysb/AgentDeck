import { createHash } from 'node:crypto';
import { connect } from 'node:net';
import { type Readable } from 'node:stream';
import WebSocket from 'ws';
import { isTabProvider, readExternalTask, taskFocus, type ExternalTask } from '@agentdeck/shared';
import { swiftOwnerSocketPath } from '@agentdeck/shared/mac-owner-socket';
import { findDaemonPort, findDaemonPortAsync, readDaemonInfo } from './session-registry.js';
import { taskSocketPath } from './external-task-socket.js';

interface Update {
  type: 'external_task_update';
  canCompose?: true;
  version: 1;
  id: string;
  provider: ExternalTask['provider'];
  revision: number;
  state: ExternalTask['state'] | 'closed' | 'complete';
}

const HOOKS = ['userPromptSubmitted', 'notification', 'agentStop', 'sessionEnd'];
export function copilotConfig(
  commands: { bash: string; powershell: string },
) {
  return {
    version: 1,
    hooks: Object.fromEntries(HOOKS.map(event => {
      const args = ' hook copilot ' + event;
      // Keep every observer off the CLI's critical path, including agentStop.
      // The child gets only stdin. No prompt in arguments or temporary files.
      // The registry orders asynchronous hooks by their original timestamps.
      const bash = 'exec 3<&0; ' + commands.bash + args + ' <&3 3<&- >/dev/null 2>&1 &';
      return [event, [{
        type: 'command', bash, powershell: commands.powershell + args, timeoutSec: 5,
        ...(event === 'notification' ? { matcher: 'permission_prompt|elicitation_dialog' } : {}),
      }]];
    })),
  };
}

/** Copilot CLI v1 hooks. Keep only an opaque key and the lifecycle event. */
export function copilotUpdate(event: string, data: unknown): Update | undefined {
  if (!data || typeof data !== 'object') return;
  const {sessionId, timestamp, stopReason, reason, notification_type} = data as Record<string,unknown>;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 256 ||
      typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp <= 0) return;
  let state: Update['state'];
  if (event === 'userPromptSubmitted') state = 'working';
  // A receipt of a notification, never a pending decision that we can answer.
  else if (event === 'notification' && (notification_type === 'permission_prompt' ||
      notification_type === 'elicitation_dialog')) state = 'input_requested';
  else if (event === 'agentStop' && stopReason === 'end_turn') state = 'ended';
  else if (event === 'sessionEnd' && typeof reason === 'string' &&
    ['complete','error','abort','timeout','user_exit'].includes(reason)) {
    state = reason === 'complete' ? 'complete'
      : reason === 'error' || reason === 'timeout' ? 'failed' : 'closed';
  } else return;
  const id = createHash('sha256').update('copilot-cli\0' + sessionId).digest('hex').slice(0,16);
  return { type:'external_task_update', version:1, id, provider:'copilot-cli', revision:timestamp, state };
}

// "open" alone also fires on a connection the daemon is about to refuse.
// Wait for the normal welcome on the same local endpoint. macOS can take
// several tries to establish the owner when the private socket is unavailable.
// Stop on a prompt refusal. Never replay a report or reconnect a linked tab.
export async function openTaskChannel(create: () => WebSocket, source: 'hook' | 'tab' = 'hook'): Promise<WebSocket> {
  // The short-lived CLI reporter has a separate 15-second bound. A selected
  // tab can tolerate four slow checks and still meet the 60s freshness limit.
  const attempts = source === 'tab' ? 4 : 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const started = performance.now();
    const socket = create();
    let retryable = false;
    const ready = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => finish(false), 6_000);
      const fail = () => finish(false);
      const closed = (code: number) => {
        retryable = code === 1013;
        finish(false);
      };
      const welcome = (raw: WebSocket.RawData) => {
        try {
          const frame = JSON.parse(raw.toString());
          if (frame.type === 'connection' && frame.status === 'connected') finish(true);
        } catch { /* Not a welcome. */ }
      };
      function finish(ok: boolean) {
        clearTimeout(timer);
        socket.off('message', welcome);
        socket.off('close', closed);
        if (ok) socket.off('error', fail);
        resolve(ok);
      }
      socket.once('error', fail);
      socket.once('close', closed);
      socket.on('message', welcome);
    });
    if (ready && socket.readyState === WebSocket.OPEN) return socket;
    socket.terminate();
    // Older daemons return a late 4001 on owner timeouts. A prompt
    // authentication refusal is final. Neither path replays an update.
    if (!retryable && performance.now() - started < 3_000) break;
  }
  throw new Error('Local task channel unavailable');
}

async function localSocket(source: 'tab' | 'hook'): Promise<WebSocket> {
  const daemon = readDaemonInfo();
  const port = daemon?.port ?? findDaemonPort() ?? (await findDaemonPortAsync())?.port;
  if (!port) throw new Error('AgentDeck is offline');
  const reporter = daemon && taskSocketPath(port, daemon.pid, 'connect');
  const path = reporter || swiftOwnerSocketPath(port);
  const endpoint = 'ws://127.0.0.1:' + port + (reporter ? '/tasks/v1' : '/');
  return openTaskChannel(() => new WebSocket(endpoint, {
    maxPayload: 2 * 1024 * 1024, perMessageDeflate: false,
    ...(path ? { createConnection: () => connect(path) } : {}),
  }), source);
}

/** Dedicated hook subprocess. Never write to Copilot's decision channel.
 * Even if the daemon is down or stdin is malformed, the turn can continue. */
export async function sendHook(event: string, input: Readable = process.stdin): Promise<void> {
  let body = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    body += chunk;
    if (body.length > 1_048_576) return;
  }
  const update = copilotUpdate(event, JSON.parse(body));
  if (!update) return;
  const socket = await localSocket('hook');
  await new Promise<void>(resolve => {
    socket.on('message', raw => {
      try {
        const frame = JSON.parse(raw.toString());
        if (frame.type === 'external_task_ack' && frame.version === 1) {
          // Copilot shares a 1.5 s shutdown budget between all sessionEnd hooks.
          // The daemon has accepted or rejected the event. No need to await EOF.
          socket.close();
          resolve();
        }
      } catch { /* ignore unrelated frames */ }
    });
    socket.on('error', () => resolve());
    socket.on('close', () => resolve());
    socket.send(JSON.stringify(update));
  });
}

// Chrome Native Messaging (little-endian on supported hosts). A missing
// frame, oversized length or invalid state tears down this one tab only.
export function nativeFrame(message: object): Buffer {
  const payload = Buffer.from(JSON.stringify(message));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(payload.length);
  return Buffer.concat([size,payload]);
}

export async function* nativeInput(input: Readable): AsyncGenerator<ExternalTask> {
  let buffer = Buffer.alloc(0);
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (length === 0 || length > 512) throw new Error('Invalid native frame');
      if (buffer.length < length + 4) break;
      const data = JSON.parse(buffer.subarray(4,4+length).toString());
      buffer = buffer.subarray(4 + length);
      const task = readExternalTask({ ...data, canFocus:true });
      if (!task || !isTabProvider(task.provider)) throw new Error('Unsupported tab observation');
      yield task;
    }
  }
  if (buffer.length) throw new Error('Incomplete native frame');
}

export function tabUpdate(task: ExternalTask): Update {
  const { id, provider, revision, state } = task;
  return { type:'external_task_update', version:1, id, provider, revision, state,
    ...(task.canCompose && state !== 'working' && { canCompose: true }) };
}

/** Each native port has a dedicated socket. No general JSON proxy in either
 * direction. Never send dashboard data, names, destinations or input text. */
export async function nativeHost(): Promise<void> {
  const socket = await localSocket('tab');
  let current: ExternalTask | undefined;
  let timer: NodeJS.Timeout;
  const stop = () => process.exit(0);
  const deadline = () => {
    clearTimeout(timer);
    timer = setTimeout(stop, 5_000);
  };
  deadline();
  socket.on('error', stop);
  socket.on('close', stop);
  socket.on('message', raw => {
    if (!current) return;
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.version !== 1) return;
      if (msg.type === 'external_task_ack') {
        if (msg.accepted !== true) return stop();
        if (msg.revision !== current.revision) return;
        clearTimeout(timer);
        process.stdout.write(nativeFrame({ type:'linked', revision:current.revision }));
      } else if (msg.type === 'external_task_focus' && msg.id === current.id && msg.revision === current.revision) {
        const focus = taskFocus(current, msg.intent);
        if (focus) process.stdout.write(nativeFrame(focus));
      }
    } catch { /* unrelated dashboard data */ }
  });
  for await (const next of nativeInput(process.stdin)) {
    if (current && (next.id !== current.id || next.provider !== current.provider || next.revision <= current.revision)) break;
    current = next;
    deadline();
    socket.send(JSON.stringify(tabUpdate(current)));
  }
  stop();
}
