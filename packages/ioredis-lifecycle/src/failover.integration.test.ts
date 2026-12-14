import { describeFailover, until } from '@hexok/test-redis';
import type { Redis, RedisOptions } from 'ioredis';
import { afterEach, expect, it } from 'vitest';
import { openRedis } from './open-redis.js';
import { RedisLifecycle } from './redis-lifecycle.js';

interface Warning {
  readonly message: string;
  readonly connection: unknown;
}

describeFailover('RedisLifecycle', (context) => {
  const lifecycles: RedisLifecycle<{ commands: Redis }>[] = [];

  afterEach(async () => {
    await Promise.all(lifecycles.splice(0).map((made) => made.stop()));
  });

  async function started(options: RedisOptions = {}) {
    const { proxy } = context.redis;
    const warnings: Warning[] = [];
    const lifecycle = new RedisLifecycle<{ commands: Redis }>({
      adapter: 'test',
      stopTimeoutMs: 1000,
      logger: {
        debug() {},
        info() {},
        warn: (message, fields) =>
          warnings.push({ message, connection: fields?.connection }),
        error() {},
      },
    });
    lifecycles.push(lifecycle);
    const open = () =>
      openRedis({ host: proxy.host, port: proxy.port, ...options });
    await lifecycle.start(() => ({ commands: open() }));
    const attach = async () => {
      const client = lifecycle.attach({
        operation: 'attach',
        connection: 'reader',
        open,
      });
      await until(() => client.status === 'ready');
      return client;
    };
    const set = (key: string, value = '1') =>
      lifecycle.run('set', ({ commands }) => commands.set(key, value));
    const get = (key: string) =>
      lifecycle.run('get', ({ commands }) => commands.get(key));
    // The role is known once a later command on the same connection is answered.
    await get('ready');
    return { lifecycle, warnings, attach, set, get };
  }

  it('sends writes to the new primary, with none lost and none refused', async () => {
    const { set, warnings } = await started();
    await context.redis.failOver();
    const keys = Array.from({ length: 200 }, (_, index) => `key-${index}`);
    await Promise.all(keys.map((key) => set(key)));
    await set('later');
    expect(await context.redis.primary.exists(...keys, 'later')).toBe(201);
    expect(context.redis.leftBehind).toBe(0);
    expect(warnings).toEqual([
      {
        message:
          'test: Redis refused a write on the commands connection, because the server is a replica. Reconnecting to reach the primary.',
        connection: 'commands',
      },
    ]);
  });

  it('sends a script that writes to the new primary', async () => {
    const { lifecycle } = await started();
    await context.redis.failOver();
    await lifecycle.run('eval', ({ commands }) =>
      commands.eval("return redis.call('SET', KEYS[1], '1')", 1, 'scripted'),
    );
    expect(await context.redis.primary.get('scripted')).toBe('1');
  });

  it('rejects a transaction and applies no part of it', async () => {
    const { lifecycle, set } = await started();
    await context.redis.failOver();
    await expect(
      lifecycle.run('multi', ({ commands }) =>
        commands.multi().set('a', '1').set('b', '1').exec(),
      ),
    ).rejects.toThrow();
    await set('after');
    expect(await context.redis.primary.exists('a', 'b')).toBe(0);
  });

  it('moves the other connections after a write found the new primary', async () => {
    const { set, attach, warnings } = await started();
    const reader = await attach();
    await context.redis.failOver();
    await set('moved', 'yes');
    await until(() => context.redis.leftBehind === 0);
    expect(await reader.get('moved')).toBe('yes');
    expect(warnings.at(-1)).toEqual({
      message:
        'test: the primary changed. Reconnecting the reader connection to follow it.',
      connection: 'reader',
    });
  });

  it('moves every connection at the next check when nothing writes', async () => {
    const { get, set, attach, warnings } = await started();
    await set('value', 'old');
    const reader = await attach();
    await context.redis.failOver();
    await context.redis.primary.set('value', 'new');
    expect(await get('value')).toBe('old');
    expect(await reader.get('value')).toBe('old');
    context.nextCheck();
    await until(() => context.redis.leftBehind === 0);
    expect(await get('value')).toBe('new');
    expect(await reader.get('value')).toBe('new');
    expect(warnings.map(({ connection }) => connection)).toEqual([
      'commands',
      'reader',
    ]);
  });

  it('reports READONLY without a reconnect loop until the address moves', async () => {
    const { set, attach, warnings } = await started();
    await attach();
    let sockets = 0;
    await context.redis.failOver({ moveAddress: false });
    const reset = await context.redis.replica.config('RESETSTAT');
    expect(reset).toBe('OK');
    const refused = await Promise.allSettled(
      Array.from({ length: 50 }, (_, index) => set(`early-${index}`)),
    );
    expect(refused.every(({ status }) => status === 'rejected')).toBe(true);
    for (let index = 0; index < 20; index += 1) {
      await expect(set('early')).rejects.toThrow('READONLY');
    }
    const stats = await context.redis.replica.info('stats');
    sockets = Number(/total_connections_received:(\d+)/.exec(stats)?.[1]);
    expect(sockets).toBe(1);
    expect(warnings).toHaveLength(1);

    context.redis.moveAddress();
    context.nextCheck();
    await until(() => context.redis.leftBehind === 0);
    await set('late');
    expect(await context.redis.primary.exists('late')).toBe(1);
  });

  it('follows a second failover', async () => {
    const { set, attach } = await started();
    await attach();
    for (const key of ['first', 'second']) {
      await context.redis.failOver();
      context.nextCheck();
      await until(() => context.redis.leftBehind === 0);
      await set(key);
      expect(await context.redis.primary.exists(key)).toBe(1);
      const { primary, replica } = context.redis;
      await replica.replicaof('127.0.0.1', await innerPort(primary));
      await until(async () =>
        (await replica.info('replication')).includes('master_link_status:up'),
      );
    }
  });

  it('leaves an application on a replica it chose', async () => {
    context.redis.proxy.target(
      `redis://127.0.0.1:${context.redis.replica.options.port}`,
    );
    const { get, attach, warnings } = await started();
    await attach();
    context.nextCheck();
    await get('anything');
    context.nextCheck();
    await get('anything');
    expect(context.redis.leftBehind).toBe(2);
    expect(warnings).toEqual([]);
  });

  it.each([
    ['null', null],
    ['a function', () => false],
  ])(
    'does nothing when reconnectOnError is %s',
    async (_, reconnectOnError) => {
      const { set, get, warnings } = await started({ reconnectOnError });
      await context.redis.failOver();
      await expect(set('refused')).rejects.toThrow('READONLY');
      context.nextCheck();
      await get('anything');
      expect(context.redis.leftBehind).toBe(1);
      expect(warnings).toEqual([]);
    },
  );

  it('keeps every connection when only the first one reconnects to the same primary', async () => {
    const { lifecycle, get, attach, warnings } = await started();
    const reader = await attach();
    let closed = 0;
    reader.on('close', () => {
      closed += 1;
    });
    await lifecycle.run('drop', async ({ commands }) => {
      commands.disconnect(true);
    });
    await get('anything');
    context.nextCheck();
    await get('anything');
    expect(closed).toBe(0);
    expect(warnings).toEqual([]);
  });
});

/** The port inside the container, which the other server there replicates from. */
async function innerPort(redis: Redis): Promise<number> {
  const server = await redis.info('server');
  return Number(/tcp_port:(\d+)/.exec(server)?.[1]);
}
