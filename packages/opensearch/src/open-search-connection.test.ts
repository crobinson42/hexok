import { once } from 'node:events';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { bulkWrite } from './bulk-write.js';
import { OpenSearchConnection } from './open-search-connection.js';

let server: Server | undefined;
let connection: OpenSearchConnection | undefined;

/** A server that answers like this, and what to put in front of its address. */
async function connect(listener: RequestListener, credentials = '', path = '') {
  server = createServer(listener).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  connection = new OpenSearchConnection({
    url: `http://${credentials}127.0.0.1:${port}${path}`,
  });
  return connection;
}

const answer = (status: number, body: object): RequestListener => {
  return (_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(body));
  };
};

afterEach(async () => {
  await connection?.stop();
  server?.close();
});

describe('OpenSearchConnection', () => {
  it('signs in with the decoded password, under the path of the URL', async () => {
    const seen: unknown[] = [];
    const to = await connect(
      (request, response) => {
        seen.push(request.url, request.headers.authorization);
        answer(200, { version: { number: '3.6.0' } })(request, response);
      },
      'ann:p%40ss@',
      '/search',
    );
    await to.check();
    expect(seen).toEqual([
      '/search/',
      `Basic ${Buffer.from('ann:p@ss').toString('base64')}`,
    ]);
  });

  it.each(['2.18.0', '1.3.20'])('refuses version %s', async (number) => {
    const to = await connect(answer(200, { version: { number } }));
    await expect(to.check()).rejects.toMatchObject({ code: 'Unsupported' });
  });

  it.each([429, 503])('is Unavailable on a %i', async (status) => {
    const to = await connect(answer(status, { error: { type: 'busy' } }));
    await expect(to.check()).rejects.toMatchObject({ code: 'Unavailable' });
  });

  it('leaves an error of the caller as it is', async () => {
    const to = await connect(answer(200, {}));
    const mine = new TypeError('mine');
    await expect(to.ask(() => Promise.reject(mine))).rejects.toBe(mine);
  });
});

describe('bulkWrite', () => {
  const write = { id: 'a', document: { id: 'a' }, over: undefined };

  it('throws when the server is too busy for one document', async () => {
    const to = await connect(
      answer(200, {
        items: [{ create: { status: 429, error: { type: 'rejected' } } }],
      }),
    );
    await expect(bulkWrite(to, 'posts', [write])).rejects.toMatchObject({
      code: 'Unavailable',
    });
  });

  it('blames a request that is too large on its only document', async () => {
    const to = await connect(answer(413, {}));
    const written = await bulkWrite(to, 'posts', [write]);
    expect(written.get('a')).toMatchObject({ code: 'Refused' });
  });
});
