import { NATIVE_AQUARIUM_LAYOUT } from '@agentdeck/shared';
import { fetchLocalOperator } from '../local-peer.js';
import { reefSky, type ReefSky, type Observation } from '../display-atmosphere.js';
export { reefSky, type ReefSky } from '../display-atmosphere.js';

const rules = NATIVE_AQUARIUM_LAYOUT.atmosphere;

/** Driven by visible frames only. A port change or disconnect retires the old request. */
export class ReefWeather {
  private request?: AbortController;
  private reading: Observation = {};
  private next = 0;

  reset(): void {
    this.request?.abort();
    this.request = undefined;
    this.reading = {};
    this.next = 0;
  }

  current(port: number | undefined, now = new Date()): ReefSky {
    if (port && !this.request && now.getTime() >= this.next) {
      this.next = now.getTime() + rules.refreshMs;
      this.request = new AbortController();
      void this.refresh(port, this.request);
    }
    return reefSky(now, this.reading);
  }

  private async refresh(port: number, request: AbortController): Promise<void> {
    try {
      const response = await fetchLocalOperator(port, rules.path, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(rules.timeoutMs)]),
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      const data = await response.json();
      if (this.request === request && data && typeof data === 'object') this.reading = data;
    } catch {
      // Older daemons and offline hosts still get local light and seasons.
    } finally {
      if (this.request === request) this.request = undefined;
    }
  }
}
