import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WillAppearEvent, WillDisappearEvent } from '@elgato/streamdeck';
import type { VolumeSettings } from '../system/types.js';

const { getVolumeSettings, isVolumeSupported, send } = vi.hoisted(() => ({
  send: vi.fn(),
  getVolumeSettings: vi.fn<() => Promise<VolumeSettings>>(),
  isVolumeSupported: vi.fn<() => Promise<boolean>>(),
}));
vi.mock('../system/index.js', () => ({ getVolumeSettings, isVolumeSupported }));
vi.mock('../log.js', () => ({ dlog: vi.fn(), dinfo: vi.fn(), dwarn: vi.fn() }));
vi.mock('../runtime-identity.js', () => ({ captureRuntimeIdentity: vi.fn() }));
vi.mock('../connection-manager.js', () => ({
  ConnectionManager: class { on() {} start() {} isConnected() { return false; } send = send; },
}));
// The first connector snapshot is synchronous. Do not read the developer's
// panel configuration, launch an app or poll the filesystem in this test.
vi.mock('@agentdeck/shared/agent-connector-mac', () => ({
  observeConnectors: (update: (keys: []) => void) => update([]),
}));
vi.mock('@agentdeck/shared/dot-panel-mac', () => ({
  panelSupported: false, observePanel: vi.fn(),
}));
vi.mock('@elgato/streamdeck', () => ({
  action: () => () => {},
  SingletonAction: class {},
  default: {
    actions: { registerAction: vi.fn(), getActionById: vi.fn(), onWillAppear: vi.fn() },
    devices: { onDeviceDidConnect: vi.fn(), onDeviceDidDisconnect: vi.fn() },
    ui: { onDidAppear: vi.fn(), onSendToPlugin: vi.fn() },
    settings: { getGlobalSettings: async () => ({}) },
    connect: async () => {},
  },
}));

async function dial() {
  const { UtilityDialAction } = await import('../actions/utility-dial.js');
  const action = new UtilityDialAction();
  return {
    show: (id: string) => action.onWillAppear({ action: { id }, payload: { controller: 'Encoder' } } as WillAppearEvent),
    hide: (id: string) => action.onWillDisappear({ action: { id } } as WillDisappearEvent),
  };
}

describe('Volume dial polling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    isVolumeSupported.mockReset().mockResolvedValue(true);
    getVolumeSettings.mockReset().mockResolvedValue({ outputVolume: 50, outputMuted: false });
  });

  afterEach(() => { vi.useRealTimers(); });

  // This case loads the whole plugin entry point on a cold worker.
  it('starts the plugin on a keypad-only profile without touching system volume', async () => {
    await import('../plugin.js');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
    expect(getVolumeSettings).not.toHaveBeenCalled();
    expect(isVolumeSupported).not.toHaveBeenCalled();
  }, 30_000);

  it('polls once per interval across dials, stops at the last disappearance and resumes on return', async () => {
    const { show, hide } = await dial();
    await show('a');
    await show('b');
    expect(getVolumeSettings).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getVolumeSettings).toHaveBeenCalledTimes(2);
    hide('a');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(getVolumeSettings).toHaveBeenCalledTimes(3);
    hide('b');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getVolumeSettings).toHaveBeenCalledTimes(3);
    await show('a');
    expect(getVolumeSettings).toHaveBeenCalledTimes(4);
  });

  it('skips the first read if the dial disappears during the support check', async () => {
    const { show, hide } = await dial();
    const appearing = show('a');
    hide('a');
    await appearing;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getVolumeSettings).not.toHaveBeenCalled();
  });

  it('does not rearm the timer when the first read finishes after disappearance', async () => {
    const { show, hide } = await dial();
    let finish!: (value: VolumeSettings) => void;
    getVolumeSettings.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const appearing = show('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(getVolumeSettings).toHaveBeenCalledTimes(1);
    hide('a');
    finish({ outputVolume: 40, outputMuted: false });
    await appearing;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(getVolumeSettings).toHaveBeenCalledTimes(1);
  });

  it('stays stopped if the Windows volume helper becomes unavailable on its first read', async () => {
    const { show } = await dial();
    isVolumeSupported.mockResolvedValueOnce(true).mockResolvedValue(false);
    getVolumeSettings.mockRejectedValueOnce(new Error('helper failed'));
    await show('a');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never starts the timer on a system without volume support', async () => {
    const { show } = await dial();
    isVolumeSupported.mockResolvedValue(false);
    await show('a');
    expect(getVolumeSettings).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
