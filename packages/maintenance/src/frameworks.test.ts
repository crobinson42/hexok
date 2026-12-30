import { once } from 'node:events';
import http, { type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Fastify from 'fastify';
import { Hono } from 'hono';
import Koa from 'koa';
import { describe, expect, it } from 'vitest';
import { Maintenance, MemoryMaintenanceSwitch } from './index.js';

type App = {
  get(path: string): Promise<number>;
  close(): Promise<unknown> | unknown;
};

async function listening(server: Server): Promise<App> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    get: async (path) =>
      (await fetch(`http://127.0.0.1:${port}${path}`)).status,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Each application counts its calls with `hit`, wrapped the way the README shows. */
const frameworks: Record<
  string,
  (maintenance: Maintenance, hit: () => void) => Promise<App>
> = {
  node: (maintenance, hit) => {
    const handler: RequestListener = (_request, response) => {
      hit();
      response.end();
    };
    return listening(http.createServer(maintenance.node(handler)));
  },
  express: (maintenance, hit) => {
    const app = express();
    app.use((_request, response) => {
      hit();
      response.end();
    });
    return listening(http.createServer(maintenance.node(app)));
  },
  koa: (maintenance, hit) => {
    const app = new Koa();
    app.use((context) => {
      hit();
      context.body = 'ok';
    });
    return listening(http.createServer(maintenance.node(app.callback())));
  },
  fastify: async (maintenance, hit) => {
    const app = Fastify({
      serverFactory: (handler) => http.createServer(maintenance.node(handler)),
    });
    app.get('/*', async () => {
      hit();
      return 'ok';
    });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    return {
      get: async (path) => (await fetch(`${url}${path}`)).status,
      close: () => app.close(),
    };
  },
  hono: async (maintenance, hit) => {
    const app = new Hono();
    app.get('*', (context) => {
      hit();
      return context.text('ok');
    });
    const handle = maintenance.fetch((request) => app.fetch(request));
    return {
      get: async (path) =>
        (await handle(new Request(`http://localhost${path}`))).status,
      close: () => {},
    };
  },
};

describe.each(Object.entries(frameworks))('%s', (_name, open) => {
  it('answers 503 without running the application, and still answers the health check', async () => {
    const maintenance = new Maintenance({
      switch: new MemoryMaintenanceSwitch({ active: true, notice: {} }),
      allow: ['/healthz'],
      logger: { info() {}, warn() {}, error() {} },
    });
    await maintenance.start();
    let hits = 0;
    const app = await open(maintenance, () => {
      hits += 1;
    });
    try {
      expect(await app.get('/posts')).toBe(503);
      expect(hits).toBe(0);
      expect(await app.get('/healthz')).toBe(200);
      expect(hits).toBe(1);
    } finally {
      await app.close();
      await maintenance.stop();
    }
  });
});
