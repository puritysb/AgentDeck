// The IPS10 chip retains its wake switch. Never assert a desired value on
// startup, reconnect or resume. Only an explicit owner command may change it.
type Info = { enabled: boolean; ready: boolean; detections: number | null };
type Port = { port: string; board?: string; deviceInfoFresh?: boolean };
export class Panel {
  private last?: Info & { port: string; at: number };
  private hit?: { port: string; until: number };
  private listener?: (port: string, info: Info) => void;
  constructor(private readonly ports: () => Port[],
    private readonly send: (port: string, frame: Record<string, unknown>) => boolean,
    private readonly now = Date.now) {}

  info(port: string, frame: unknown) {
    const m = frame as { board?: unknown; wakeReady?: unknown; wakeEnabled?: unknown; wakeDetections?: unknown };
    if (m?.board !== 'ips_10' || typeof m.wakeReady !== 'boolean' || typeof m.wakeEnabled !== 'boolean') return;
    const info = { ready: m.wakeReady, enabled: m.wakeEnabled,
      detections: typeof m.wakeDetections === 'number' && Number.isSafeInteger(m.wakeDetections)
        && m.wakeDetections >= 0 ? m.wakeDetections : null };
    const now = this.now();
    const old = this.last;
    if (!info.ready || !info.enabled || !old || old.port !== port || !old.enabled ||
        now < old.at || now - old.at > 90000 || info.detections === null || old.detections === null ||
        info.detections < old.detections) this.hit = undefined;
    else if (info.detections > old.detections) this.hit = { port, until: now + 35000 };
    this.last = { ...info, port, at: now };
    this.listener?.(port, info);
  }

  private async request(enabled?: boolean, expectedPort?: string): Promise<Info | undefined> {
    const panels = this.ports().filter(p => p.board === 'ips_10');
    const target = panels[0];
    if (this.listener || panels.length !== 1 || !target?.deviceInfoFresh || (expectedPort && target.port !== expectedPort)) return;
    const port = target.port;
    return new Promise(resolve => {
      const finish = (info?: Info) => {
        this.listener = undefined;
        clearTimeout(timer);
        resolve(info);
      };
      const timer = setTimeout(finish, 1800);
      this.listener = (source, info) => {
        if (source === port && (enabled === undefined || enabled === info.enabled)) finish(info);
      };
      try {
        if (!this.send(port, enabled === undefined ? { type: 'device_info_request' }
          : { type: 'wake_word_config', enabled })) finish();
      } catch { finish(); }
    });
  }

  async configure(enabled?: boolean) {
    const port = this.ports().find(p => p.board === 'ips_10')?.port;
    if (!port) return;
    const before = await this.request(undefined, port);
    if (!before || enabled === undefined || before.enabled === enabled) return before;
    if (enabled && !before.ready) return;
    this.hit = undefined;
    return this.request(enabled, port);
  }

  async takeDetection() {
    const info = await this.request();
    const hit = this.hit;
    this.hit = undefined;
    return !!(info?.ready && info.enabled && hit && hit.port === this.last?.port && this.now() < hit.until);
  }
}
