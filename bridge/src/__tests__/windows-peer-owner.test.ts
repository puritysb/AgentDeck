import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { expect, it } from 'vitest';
import { isCurrentUserTCPPeer, tcpPeerOwner } from '../local-peer.js';

it.skipIf(process.platform !== 'win32').each(['127.0.0.1', '::1'])(
  'checks the account behind a separate process socket over %s', async host => {
    const server = createServer();
    server.listen(0, host);
    await once(server, 'listening');
    const connection = once(server, 'connection');
    const { port } = server.address() as AddressInfo;
    const child = spawn(process.execPath, ['-e', `
      const net = require('node:net');
      const socket = net.connect(Number(process.argv[1]), process.argv[2]);
      socket.on('error', () => process.exit(1));
      process.stdin.resume();
      process.stdin.on('end', () => socket.end());
    `, String(port), host], { windowsHide: true });
    let socket: Socket | undefined;
    try {
      const [accepted] = await Promise.race([
        connection,
        once(child, 'exit').then(() => { throw new Error('Loopback fixture did not connect'); }),
      ]);
      socket = accepted as Socket;
      expect(await tcpPeerOwner(socket)).toMatchObject({ pid: child.pid });
      expect(await isCurrentUserTCPPeer(socket)).toBe(true);
      expect(await isCurrentUserTCPPeer({
        remoteAddress: socket.remoteAddress,
        remotePort: socket.localPort,
        localAddress: socket.localAddress,
        localPort: socket.localPort,
        destroyed: false,
      })).toBe(false);
    } finally {
      socket?.destroy();
      child.stdin.end();
      child.kill();
      server.close();
    }
  }, 15_000,
);
