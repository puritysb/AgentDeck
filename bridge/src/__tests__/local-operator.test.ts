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
