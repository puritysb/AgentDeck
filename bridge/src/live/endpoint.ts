// Both live capture and counterfactual replay use these exact 20 ms decisions.
// Keep the signal detector fixed. Only the amount of trailing silence may adapt.
export const FRAME_BYTES = 640;
export const DEFAULT_PAUSE = 1200;
export const PAUSES = [600, 800, 1000, DEFAULT_PAUSE, 1500, 1800, 2200] as const;

export class Endpoint {
  private run = 0;
  private quiet = 0;
  private speech = 0;
  private frames = 0;
  private lastSpeech = 0;
  private gap = 0;
  constructor(readonly pauseMs: number) {}

  observe(frame: Buffer): boolean {
    if (frame.length !== FRAME_BYTES) throw new Error('Expected 20 ms of mono PCM16');
    let energy = 0;
    for (let i = 0; i < frame.length; i += 2) energy += frame.readInt16LE(i) ** 2;
    this.frames++;
    if (energy / (FRAME_BYTES / 2) >= 220 ** 2) {
      this.run++;
      if (this.run >= 3) {
        if (this.lastSpeech) this.gap = Math.max(this.gap, this.frames - this.lastSpeech - this.run);
        this.speech += this.run === 3 ? 3 : 1;
        this.lastSpeech = this.frames;
        this.quiet = 0;
      }
    } else {
      this.run = 0;
      this.quiet = this.frames - this.lastSpeech;
    }
    return this.speech >= 8 && this.run === 0 && this.quiet * 20 >= this.pauseMs;
  }

  get summary() {
    return { voicedMs: this.speech * 20, gapMs: this.gap * 20, durationMs: this.frames * 20 };
  }
}

export function measure(pcm: Buffer) {
  const endpoint = new Endpoint(DEFAULT_PAUSE);
  for (let i = 0; i + FRAME_BYTES <= pcm.length; i += FRAME_BYTES) {
    // Continue to the manual release even if an automatic endpoint would fire.
    endpoint.observe(pcm.subarray(i, i + FRAME_BYTES));
  }
  return endpoint.summary;
}

export function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1];
}

// A hold-to-talk recording supplies the missing counterfactual: did the speaker
// resume after a gap? Never learn from auto-ended clips (right-censored), wake
// candidates, or ASR guesses about whether someone addressed the device.
export function evaluatePauses(gaps: number[]) {
  const train = gaps.slice(0, -4);
  const validation = gaps.slice(-4);
  const candidates = PAUSES.map(ms => ({
    ms, trainCuts: train.filter(g => g >= ms).length,
    validationCuts: validation.filter(g => g >= ms).length,
  }));
  const proposal = candidates.find(c => train.every(g => g + 160 <= c.ms));
  const baselineCuts = gaps.filter(g => g >= DEFAULT_PAUSE).length;
  let selected = DEFAULT_PAUSE;
  let reason = 'collecting';
  if (gaps.length >= 16) {
    if (proposal && !proposal.validationCuts && proposal.ms <= DEFAULT_PAUSE) {
      selected = proposal.ms;
      reason = selected < DEFAULT_PAUSE ? 'validated' : 'baseline';
    } else {
      // A single held-out miss vetoes a shorter endpoint. Extend conservatively
      // when even the baseline would have cut through a witnessed pause.
      selected = baselineCuts ? PAUSES.find(ms => gaps.every(g => g < ms)) ?? 2200 : DEFAULT_PAUSE;
      reason = baselineCuts ? 'protect-long-pauses' : 'holdout-veto';
    }
  }
  return { samples: gaps.length, validationSamples: validation.length, selectedMs: selected,
    reason, baselineCuts, selectedCuts: gaps.filter(g => g >= selected).length, candidates };
}
