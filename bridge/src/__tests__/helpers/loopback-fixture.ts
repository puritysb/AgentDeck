import { beforeEach, vi } from 'vitest';
import * as peer from '../../local-peer.js';

/** Only for in-process HTTP/WS protocol fixtures. Keep OS account checks
 * real in daemon-lifecycle, local-operator, auth and packaged daemon tests. */
export function useLoopbackFixture() {
  beforeEach(() => {
    const proof = vi.spyOn(peer, 'isCurrentUserTCPPeer').mockImplementation(async socket =>
      !socket.destroyed && (socket.remoteAddress === '127.0.0.1' || socket.remoteAddress === '::ffff:127.0.0.1'));
    return () => { proof.mockRestore(); };
  });
}
