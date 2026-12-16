import { Script, createContext, type Context } from 'node:vm';
import type { SessionInfo, SubagentActivityBySession, TimelineEntry } from '@agentdeck/shared';
import type { StateUpdateEvent, UsageEvent } from '../types.js';
import { PIXOO_BAKED_SOURCE } from './pixoo-baked-source.generated.js';
import { PIXOO_LOOP_POLICY as P } from './pixoo-loop-policy.generated.js';

// V8 proxies global lookups through the context on every pixel. Capture the
// sandbox's own built-ins once. The simulation mutates Math.random and Date.now,
// so sharing the host objects or another renderer's context would break isolation.
const script = new Script(`{
  const { Math, Date, Uint8Array, Array, Number, Object, Map, Set, String, JSON,
          Uint8ClampedArray, Float32Array } = globalThis;
  ${PIXOO_BAKED_SOURCE}
}`);
const signatureScript = new Script('agentdeckPixooSignature(inputJSON)');
const bakeScript = new Script('agentdeckPixooBake(inputJSON)');
export interface PixooBakeInput {
  nowMs: number; loop?: boolean; state: StateUpdateEvent | null; usage: UsageEvent | null;
  sessions: SessionInfo[] | null; subagents?: SubagentActivityBySession; timeline?: TimelineEntry[]; dimmed?: boolean;
}

/** One bounded raw loop, shared across devices, isolated from preview simulation.
 * Consumers get copies because their optional overlay mutates pixel buffers. */
export class PixooBakedRenderer {
  private context?: Context;
  private cached?: { key: string; frames: Uint8Array[] };
  clear(): void { this.cached = undefined; this.context = undefined; }
  private run(operation: Script, json: string): string {
    try {
      if (!this.context) {
        this.context = createContext({});
        script.runInContext(this.context, { timeout: 2000 });
      }
      this.context.inputJSON = json;
      return operation.runInContext(this.context, { timeout: 2000 });
    } catch (error) {
      // An interrupted loop may have advanced only part of the simulation.
      this.clear();
      throw error;
    }
  }
  signature(input: PixooBakeInput): string | null {
    try {
      const json = JSON.stringify(input);
      if (!Number.isFinite(input.nowMs) || Buffer.byteLength(json) > P.maxInputBytes || (input.sessions?.length ?? 0) > P.maxSessions) return null;
      return this.run(signatureScript, json);
    } catch { return null; }
  }
  render(input: PixooBakeInput): Uint8Array[] {
    if (!Number.isFinite(input.nowMs) || (input.sessions?.length ?? 0) > P.maxSessions) throw new Error('pixoo_bake_limit');
    const json = JSON.stringify(input);
    if (Buffer.byteLength(json) > P.maxInputBytes) throw new Error('pixoo_bake_limit');
    const key = JSON.stringify({ ...input, nowMs: Math.floor(input.nowMs / P.loopRefreshMs) });
    if (this.cached?.key !== key) {
      const result = this.run(bakeScript, json);
      const frames = (JSON.parse(result) as string[]).map(s => Uint8Array.from(Buffer.from(s, 'base64')));
      if (frames.length !== (input.loop === false ? 1 : P.uniqueFrames * 2 - 2) || frames.some(f => f.length !== P.frameBytes)) throw new Error('pixoo_bake_invalid');
      this.cached = { key, frames };
    }
    return this.cached.frames.map(frame => frame.slice());
  }
}
