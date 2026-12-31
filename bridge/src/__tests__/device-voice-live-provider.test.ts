import { once } from 'node:events';
import { describe, it, expect } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { converse, type Conversation } from '../live/provider.js';

async function simulate(
  config: Partial<Conversation>,
  respond: (socket: WebSocket, frame: any) => void,
) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  server.on('connection', socket => {
    socket.on('message', data => respond(socket, JSON.parse(data.toString())));
  });
  try {
    return await converse({
      provider: 'openai', seconds: 1, signal: new AbortController().signal,
      input: (async function* () { yield Buffer.alloc(11, 1); yield Buffer.alloc(629, 1); })(),
      play: () => {}, ...config,
    }, () => new WebSocket('ws://127.0.0.1:' + address.port));
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe('Live provider adapters over isolated sockets', () => {
  it('paces complete samples after startup, plays audio and waits for final close', async () => {
    const received: any[] = [];
    const output: number[] = [];
    const result = await simulate({
      counts: { total: 3, waiting: 1, working: 2 },
      play: (pcm, hz) => output.push(pcm.length, hz),
    }, (socket, event) => {
      received.push(event);
      if (event.type === 'session.start') socket.send('{"type":"session.started"}');
      if (received.length === 2) {
        socket.send('{"type":"session.output_audio.delta","delta":"AAA="}');
        socket.send('{"type":"session.delegation.created","delegation":{"id":"r1"}}');
      }
      if (event.type === 'session.close') socket.send('{"type":"session.closed"}');
    });
    expect(result).toEqual({ receivedBytes: 2, finalized: true });
    expect(received[0].session.instructions).toContain('3 agent sessions');
    expect(received[0].session.audio.format.rate).toBe(16000);
    expect(received[1].audio).toBe(Buffer.alloc(640, 1).toString('base64'));
    expect(received.find(e => e.type === 'session.commentary.append')?.delegation_id).toBe('r1');
    expect(output).toEqual([2,16000]);
  });
  it('sends one approved still, handles 24 kHz PCM and discards interrupted output', async () => {
    const inputs: any[] = [];
    const output: number[] = [];
    let interrupts = 0;
    await simulate({ provider: 'gemini', photo: Buffer.from([1,2]), play: (_, hz) => output.push(hz),
      interrupt: () => { interrupts++; },
    }, (socket, event) => {
      if (event.setup) socket.send('{"setupComplete":{}}');
      else inputs.push(event.realtimeInput);
      if (event.realtimeInput?.audio) {
        const part = { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } };
        for (const interrupted of [false,true]) socket.send(JSON.stringify({
          serverContent: { interrupted, modelTurn: { parts: [part] } },
        }));
      }
    });
    expect(inputs.filter(e => e.video)).toHaveLength(1);
    expect(inputs[0].video.data).toBe('AQI=');
    expect(output).toEqual([24000]);
    expect(interrupts).toBe(1);
  });
  it('aborts before any microphone read and never leaks errors', async () => {
    const controller = new AbortController();
    let sent = false;
    await expect(simulate({ signal: controller.signal, ready: () => controller.abort() },
      (socket, event) => {
        if (event.type === 'session.start') socket.send('{"type":"session.started"}');
        else sent = true;
      })).rejects.toThrow('interrupted');
    expect(sent).toBe(false);
    await expect(simulate({}, socket => socket.send('{"error":{"message":"private"}}')))
      .rejects.toThrow(/^Provider rejected Live request$/);
  });
});
