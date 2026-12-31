import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readBoundedRegularFile } from '../private-files.js';
import { buildWav } from '../device-voice.js';
import { transcribeDeviceAudio, type VoiceTranscriptionSettings } from '../device-transcription.js';
import { Endpoint, FRAME_BYTES, measure } from './endpoint.js';

export const MAX_PCM = 30 * 32000;
export function readMono(path: string) {
  const wav = readBoundedRegularFile(path, MAX_PCM + 65536);
  if (wav && wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE') {
    let format = false;
    for (let i = 12; i + 8 <= wav.length;) {
      const type = wav.toString('ascii', i, i + 4);
      const size = wav.readUInt32LE(i + 4);
      i += 8;
      if (size + i > wav.length) break;
      if (type === 'fmt ') {
        format = size >= 16 && wav.readUInt16LE(i) === 1 && wav.readUInt16LE(i + 2) === 1 &&
          wav.readUInt32LE(i + 4) === 16000 && wav.readUInt16LE(i + 14) === 16;
      }
      if (type === 'data' && format && size > 0 && size % 2 === 0 && size <= MAX_PCM) {
        return wav.subarray(i, i + size);
      }
      i += size + (size % 2);
    }
  }
  throw new Error('Expected a 16 kHz mono PCM16 WAV of up to 30 seconds');
}

export async function withRecording<T>(use: (path: string) => Promise<T>) {
  const root = mkdtempSync(join(tmpdir(), 'agentdeck-live-'));
  try { return await use(join(root, 'turn.wav')); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

export async function recognize(pcm: Buffer, settings: VoiceTranscriptionSettings) {
  const features = measure(pcm);
  if (features.voicedMs < 160) return { text: '', ...features };
  return withRecording(async path => {
    writeFileSync(path, buildWav(pcm, 16000), { mode: 0o600 });
    try {
      const text = await transcribeDeviceAudio(path, settings);
      return { text, ...features };
    } catch (e) {
      if (e instanceof Error && e.message === 'No speech detected') return { text: '', ...features };
      throw new Error('Local transcription failed. Check voice settings and permissions.');
    }
  });
}

// A bounded, single request from a live PCM pipe. Preserve original timing and
// initial consonants. Never return a truncated request when hitting the limit.
export async function collectTurn(stream: AsyncIterable<Buffer>, pauseMs: number) {
  const endpoint = new Endpoint(pauseMs);
  const pcm = Buffer.alloc(MAX_PCM);
  let size = 0, next = 0;
  for await (const data of stream) {
    const bytes = data.copy(pcm, size);
    size += bytes;
    while (next + FRAME_BYTES <= size) {
      const done = endpoint.observe(pcm.subarray(next, next + FRAME_BYTES));
      next += FRAME_BYTES;
      if (done) return pcm.subarray(0, next);
    }
    if (size === MAX_PCM) throw new Error('Live input reached the 30 second limit');
  }
  if (!size || size % 2) throw new Error('Incomplete PCM input');
  return pcm.subarray(0, size);
}
