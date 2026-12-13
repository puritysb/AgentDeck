import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { fetchLocalOperator } from '../local-peer.js';

it('sends the request over an account-checked loopback connection and refuses redirects', async () => {
  const handled: string[] = [];
  const server = createServer(async (request, response) => {
    handled.push(request.url ?? '');
    if (request.url === '/redirect') {
      response.writeHead(307, { Location: '/operator' }).end();
      return;
    }
    let body = '';
    for await (const chunk of request) body += String(chunk);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const options = {
      method: 'POST',
      body: JSON.stringify({ fixture: true }),
      redirect: 'error' as const,
    };
    const result = await fetchLocalOperator(port, '/operator', {
      ...options, signal: AbortSignal.timeout(4_000),
    });
    expect(await result.json()).toEqual({ fixture: true });
    await expect(fetchLocalOperator(port, '/redirect', {
      ...options, signal: AbortSignal.timeout(4_000),
    })).rejects.toThrow('cannot follow a redirect');
    expect(handled).toEqual(['/operator', '/redirect']);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 10_000);

it.runIf(process.platform === 'darwin')('publishes only an owned private health socket and never replaces a file', async () => {
  const fs = await import('node:fs');
  const { publishNodeHealthSocket } = await import('../local-peer.js');
  const root = fs.mkdtempSync('/tmp/adk-');
  const dirs = [root + '/node', root + '/app'];
  for (const dir of dirs) fs.mkdirSync(dir, { mode: 0o700 });
  const server = createServer((_req, res) => res.end('ok'));
  const socket = dirs[0] + '/n-9120-' + process.pid + '.sock.handoff';
  const alias = dirs[1] + '/n-9120-supervised.sock';
  try {
    server.listen(socket);
    await once(server, 'listening');
    const publish = () => publishNodeHealthSocket(9120, process.pid, dirs);
    fs.writeFileSync(alias, 'keep');
    expect(publish()).toBe(false);
    expect(fs.readFileSync(alias, 'utf8')).toBe('keep');
    fs.unlinkSync(alias);
    fs.chmodSync(dirs[1], 0o755);
    expect(publish()).toBe(false);
    fs.chmodSync(dirs[1], 0o700);
    const inode = fs.statSync(socket).ino;
    expect(publish()).toBe(true);
    expect(fs.statSync(alias).ino).toBe(inode);
    expect(fs.existsSync(socket)).toBe(false);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
