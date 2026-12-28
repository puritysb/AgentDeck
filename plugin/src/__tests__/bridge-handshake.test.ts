import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { BridgeClient } from '../bridge-client.js';
import { swiftOwnerSocketPath } from '@agentdeck/shared/mac-owner-socket';

vi.mock('ws', () => ({ default: vi.fn(function () {
  return Object.assign(new EventEmitter(), { terminate: vi.fn(), close: vi.fn() });
}) }));
vi.mock('@agentdeck/shared/mac-owner-socket', async original => ({
  ...await original<object>(), swiftOwnerSocketPath: vi.fn(),
}));

it('allows the Mac TCP owner check to finish without extending private-socket or injected timeouts', () => {
  for (const [path, override, expected] of [
    [undefined, undefined, process.platform === 'darwin' ? 6_750 : 5_000],
    ['/local.sock', undefined, 5_000],
    [undefined, 300, 300],
  ] as const) {
    vi.mocked(swiftOwnerSocketPath).mockReturnValue(path);
    const client = new BridgeClient(override);
    try {
      client.connect(9120);
      expect(WebSocket).toHaveBeenLastCalledWith('ws://127.0.0.1:9120', expect.objectContaining({
        handshakeTimeout: expected,
      }));
    } finally {
      client.disconnect();
    }
  }
});
