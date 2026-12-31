import { directed, intentOf } from './desk.js';

export const REVIEW_CANDIDATES = [3000, 4000];
export const REVIEW_LIMIT_MS = 5000;
export const reviews = ['confirmed', 'disagreed', 'unavailable'] as const;
export type Review = typeof reviews[number];

// A near match can buy one more local transcription, never an activation.
// Do not retry generic speech, a missing keyword, quoted commands or bare wakes.
// Only a fresh serial detection can make the short, post-tone form
// eligible. Both local recognizers must independently hear the direct ask.
function postTone(text: string) {
  return /^(?:지금\s*)?(?:작업|세션|에이전트)\s*(?:상태|현황)\s*(?:알려\s*줘(?:요)?|말해\s*줘(?:요)?)[.!?]*$/u.test(text.trim());
}

export function reviewIntent(text: string, panelHit = false) {
  if (panelHit && postTone(text)) return 'summary';
  const parts = /^\s*(?:오픈\s*(?:글로|크로|클라우|클루)|open\s+(?:glow|crow|close))[\s,.!?:，-]+(.+)$/iu.exec(text);
  if (!parts || !directed('OpenClaw ' + parts[1])) return;
  const intent = intentOf(parts[1]);
  return intent === 'followup' ? undefined : intent;
}

export async function secondLook(text: string, transcribe: () => Promise<string>, panelHit = false) {
  const intent = reviewIntent(text, panelHit);
  if (!intent) return { text, review: undefined };
  try {
    const checked = await transcribe();
    if (panelHit && postTone(text) && postTone(checked)) {
      return { text: '오픈클로 ' + checked, review: 'confirmed' as const };
    }
    if (directed(checked) && intentOf(checked) === intent) return { text: checked, review: 'confirmed' as const };
    return { text: '', review: 'disagreed' as const };
  } catch {
    return { text: '', review: 'unavailable' as const };
  }
}

// Reuse the operator's warm whisper.cpp worker. Its slower CLI fallback is
// unsuitable here: the panel has already been waiting for a first pass.
export async function localReview(bytes: Buffer | undefined, endpoint: string, limitMs = REVIEW_LIMIT_MS) {
  const url = new URL(endpoint);
  if (url.origin !== 'http://127.0.0.1:' + url.port || !url.port ||
      url.username || url.password || url.pathname !== '/inference' || url.search || url.hash) {
    throw new Error('Invalid Live review endpoint');
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Live review endpoint');
  if (!bytes || bytes.length <= 44 || bytes.length > 1024 * 1024) throw new Error('Invalid Live review audio');
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }), 'capture.wav');
  form.set('language', 'ko');
  form.set('response_format', 'json');
  const response = await fetch('http://127.0.0.1:' + port + '/inference', {
    method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(limitMs),
  });
  if (!response.ok) throw new Error('Live review unavailable');
  const result = await response.json() as { text?: unknown };
  if (typeof result.text !== 'string' || result.text.length > 2000) throw new Error('Invalid Live review');
  return result.text.trim();
}
