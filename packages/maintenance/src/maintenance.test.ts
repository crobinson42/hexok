import { once } from 'node:events';
import http, { type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Maintenance,
  type MaintenanceConfig,
  MaintenanceError,
  type MaintenanceState,
  MaintenanceSwitch,
  MemoryMaintenanceSwitch,
} from './index.js';

const quiet = { info() {}, warn() {}, error() {} };
const running: Maintenance[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((one) => one.stop()));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function started(config: MaintenanceConfig): Promise<Maintenance> {
  const maintenance = new Maintenance({
    refreshMs: 5,
    logger: quiet,
    ...config,
  });
  running.push(maintenance);
  await maintenance.start();
  return maintenance;
}

/** On, with a notice. */
function on(notice = {}): MemoryMaintenanceSwitch {
  return new MemoryMaintenanceSwitch({ active: true, notice });
}

async function listen(handler: RequestListener): Promise<Server> {
  const server = http.createServer(handler);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

function urlOf(server: Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Fails its reads until `up` is set. */
class FlakySwitch extends MaintenanceSwitch {
  up = true;
  state: MaintenanceState = { active: false };
  async read() {
    if (!this.up) throw MaintenanceError.Unavailable();
    return this.state;
  }
  async turnOn() {}
  async turnOff() {}
}

describe('the 503', () => {
  it('replaces the application while on, and follows the switch without a restart', async () => {
    const memory = new MemoryMaintenanceSwitch();
    const app = vi.fn(() => new Response('app'));
    const maintenance = await started({ switch: memory });
    const handle = maintenance.fetch(app);
    const get = async () => (await handle(new Request('http://x/a'))).status;

    expect(await get()).toBe(200);
    await memory.turnOn();
    await vi.waitFor(async () => expect(await get()).toBe(503));
    app.mockClear();
    expect(await get()).toBe(503);
    expect(app).not.toHaveBeenCalled();
    await memory.turnOff();
    await vi.waitFor(async () => expect(await get()).toBe(200));
  });

  it('is problem JSON that no cache keeps, with Retry-After', async () => {
    const maintenance = await started({
      switch: on({ message: 'Back at 10:00', retryAfterSeconds: 120 }),
    });
    const response = await maintenance.fetch(() => new Response())(
      new Request('http://x/'),
    );
    expect(Object.fromEntries(response.headers)).toEqual({
      'cache-control': 'no-store',
      'content-type': 'application/problem+json',
      'retry-after': '120',
    });
    expect(await response.json()).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: 'Back at 10:00',
    });
  });

  it('is a page for a browser, with the message escaped', async () => {
    const maintenance = await started({
      switch: on({ message: '<script>&' }),
    });
    const response = await maintenance.fetch(() => new Response())(
      new Request('http://x/', { headers: { accept: 'text/html,*/*' } }),
    );
    expect(response.headers.get('content-type')).toBe(
      'text/html; charset=utf-8',
    );
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await response.text()).toContain('<p>&lt;script&gt;&amp;</p>');
  });

  it('uses render and headers when given', async () => {
    const maintenance = await started({
      switch: on({ message: 'm' }),
      render: ({ message }, { path }) => ({
        contentType: 'text/plain',
        body: `${message} ${path}`,
      }),
      headers: ({ header }) => ({
        'access-control-allow-origin': header('Origin') ?? '',
      }),
    });
    const request = new Request('http://x/a?b=1', {
      headers: { origin: 'https://app.test' },
    });
    const response = await maintenance.fetch(() => new Response())(request);
    expect(await response.text()).toBe('m /a');
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://app.test',
    );
  });

  it('lets allowed paths and CORS preflights through, and nothing near them', async () => {
    const maintenance = await started({ switch: on(), allow: ['/healthz'] });
    const handle = maintenance.fetch(() => new Response());
    const status = async (path: string, init?: RequestInit) =>
      (await handle(new Request(`http://x${path}`, init))).status;
    expect(await status('/healthz')).toBe(200);
    expect(await status('/healthz?full=1')).toBe(200);
    expect(await status('/healthz/secret')).toBe(503);
    expect(await status('/a', { method: 'OPTIONS' })).toBe(503);
    expect(
      await status('/a', {
        method: 'OPTIONS',
        headers: { 'access-control-request-method': 'POST' },
      }),
    ).toBe(200);
  });

  it('passes extra fetch arguments to the application', async () => {
    const maintenance = await started({
      switch: new MemoryMaintenanceSwitch(),
    });
    const handle = maintenance.fetch(
      (_request, env: { name: string }) => new Response(env.name),
    );
    const response = await handle(new Request('http://x/'), { name: 'env' });
    expect(await response.text()).toBe('env');
  });
});

describe('on a Node server', () => {
  it('answers GET, HEAD, and an upload it never reads', async () => {
    const app = vi.fn();
    const maintenance = await started({ switch: on(), allow: ['/healthz'] });
    const url = urlOf(await listen(maintenance.node(app)));
    expect((await fetch(url)).status).toBe(503);
    const head = await fetch(url, { method: 'HEAD' });
    expect(head.status).toBe(503);
    const body = 'x'.repeat(5_000_000);
    expect((await fetch(url, { method: 'POST', body })).status).toBe(503);
    expect(app).not.toHaveBeenCalled();
  });

  it('refuses an upgrade only while on', async () => {
    const memory = on({ retryAfterSeconds: 5 });
    const maintenance = await started({ switch: memory });
    const server = await listen(() => {});
    server.on(
      'upgrade',
      maintenance.upgrade((_request, socket) => {
        socket.end(
          'HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n',
        );
      }),
    );
    const upgrade = () =>
      new Promise<[number | undefined, string | undefined]>(
        (resolve, reject) => {
          const request = http.request(urlOf(server), {
            headers: { connection: 'Upgrade', upgrade: 'x' },
          });
          request.on('response', (response) => {
            response.resume();
            resolve([response.statusCode, response.headers['retry-after']]);
          });
          request.on('upgrade', (response, socket) => {
            socket.destroy();
            resolve([response.statusCode, undefined]);
          });
          request.on('error', reject);
          request.end();
        },
      );
    expect(await upgrade()).toEqual([503, '5']);
    await memory.turnOff();
    await vi.waitFor(() => expect(maintenance.state.active).toBe(false));
    expect((await upgrade())[0]).toBe(101);
  });
});

describe('the switch', () => {
  it('is on before start()', () => {
    const maintenance = new Maintenance({
      switch: new MemoryMaintenanceSwitch(),
    });
    expect(maintenance.state.active).toBe(true);
  });

  it('rejects start() when the first read fails, and can start later', async () => {
    const flaky = new FlakySwitch();
    flaky.up = false;
    const maintenance = new Maintenance({ switch: flaky, logger: quiet });
    running.push(maintenance);
    await expect(maintenance.start()).rejects.toThrow(MaintenanceError);
    flaky.up = true;
    await maintenance.start();
    expect(maintenance.state).toEqual({ active: false });
  });

  it('keeps the last state while unreachable, and logs the outage once', async () => {
    const flaky = new FlakySwitch();
    flaky.state = { active: true, notice: {} };
    const read = vi.spyOn(flaky, 'read');
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const maintenance = await started({ switch: flaky, logger });
    logger.warn.mockClear();
    flaky.up = false;
    flaky.state = { active: false };
    const before = read.mock.calls.length;
    await vi.waitFor(() =>
      expect(read.mock.calls.length).toBeGreaterThan(before + 3),
    );
    expect(maintenance.state.active).toBe(true);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    flaky.up = true;
    await vi.waitFor(() => expect(maintenance.state.active).toBe(false));
  });

  it('reads no more after stop()', async () => {
    const flaky = new FlakySwitch();
    const read = vi.spyOn(flaky, 'read');
    const maintenance = await started({ switch: flaky });
    await maintenance.stop();
    const calls = read.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(read.mock.calls.length).toBe(calls);
  });

  it('rejects a bad refreshMs and a bad notice', async () => {
    const memory = new MemoryMaintenanceSwitch();
    for (const refreshMs of [0, 1.5, 2 ** 31]) {
      expect(() => new Maintenance({ switch: memory, refreshMs })).toThrow(
        RangeError,
      );
    }
    await expect(memory.turnOn({ retryAfterSeconds: 0 })).rejects.toThrow(
      'retryAfterSeconds must be a positive integer',
    );
  });
});

describe('pausable work', () => {
  let calls: string[];
  let failResume: boolean;
  const work = {
    async resume() {
      if (failResume) throw new Error('resume failed');
      calls.push('resume');
    },
    async pause() {
      calls.push('pause');
    },
  };
  beforeEach(() => {
    calls = [];
    failResume = false;
  });

  it('runs only while maintenance is off', async () => {
    const memory = new MemoryMaintenanceSwitch();
    const maintenance = await started({ switch: memory });
    await maintenance.pausable(work);
    expect(calls).toEqual(['resume']);
    await memory.turnOn();
    await vi.waitFor(() => expect(calls).toEqual(['resume', 'pause']));
    await memory.turnOff();
    await vi.waitFor(() =>
      expect(calls).toEqual(['resume', 'pause', 'resume']),
    );
  });

  it('does not begin in a process that starts during maintenance', async () => {
    const memory = on();
    const maintenance = await started({ switch: memory });
    await maintenance.pausable(work);
    expect(calls).toEqual([]);
    await memory.turnOff();
    await vi.waitFor(() => expect(calls).toEqual(['resume']));
  });

  it('rejects when the first resume fails', async () => {
    failResume = true;
    const maintenance = await started({
      switch: new MemoryMaintenanceSwitch(),
    });
    await expect(maintenance.pausable(work)).rejects.toThrow('resume failed');
  });

  it('logs a later failure, cleans up with pause, and tries again', async () => {
    const memory = on();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const maintenance = await started({ switch: memory, logger });
    await maintenance.pausable(work);
    failResume = true;
    await memory.turnOff();
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalled());
    failResume = false;
    await vi.waitFor(() =>
      expect(calls.slice(-2)).toEqual(['pause', 'resume']),
    );
    const settled = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls.length).toBe(settled);
  });

  it('never overlaps a pause and a resume, and keeps answering 503 while a pause is slow', async () => {
    const memory = new MemoryMaintenanceSwitch();
    const maintenance = await started({ switch: memory });
    let finish: () => void = () => {};
    const pausing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await maintenance.pausable({
      resume: work.resume,
      pause: async () => {
        calls.push('pause begins');
        await pausing;
        calls.push('pause ends');
      },
    });
    await memory.turnOn();
    await vi.waitFor(() => expect(calls).toContain('pause begins'));
    expect(maintenance.state.active).toBe(true);
    await memory.turnOff();
    await vi.waitFor(() => expect(maintenance.state.active).toBe(false));
    expect(calls).toEqual(['resume', 'pause begins']);
    finish();
    await vi.waitFor(() =>
      expect(calls).toEqual(['resume', 'pause begins', 'pause ends', 'resume']),
    );
  });

  it('stop() waits for a pause in progress', async () => {
    const memory = new MemoryMaintenanceSwitch();
    const maintenance = await started({ switch: memory });
    await maintenance.pausable({
      resume: work.resume,
      pause: async () => {
        calls.push('pause begins');
        await new Promise((resolve) => setTimeout(resolve, 30));
        calls.push('pause ends');
      },
    });
    await memory.turnOn();
    await vi.waitFor(() => expect(calls).toContain('pause begins'));
    await maintenance.stop();
    expect(calls.at(-1)).toBe('pause ends');
  });

  it('needs start() first', async () => {
    const maintenance = new Maintenance({
      switch: new MemoryMaintenanceSwitch(),
    });
    await expect(maintenance.pausable(work)).rejects.toThrow('start()');
  });
});
