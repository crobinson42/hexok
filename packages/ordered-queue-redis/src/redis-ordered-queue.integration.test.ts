import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { BlockedMessage } from '@hexok/ordered-queue';
import {
  describeRedisLifecycle,
  documentedAclRules,
  RedisProxy,
  runNode,
  until,
  withAclUser,
} from '@hexok/test-redis';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RedisOrderedQueue,
  type RedisOrderedQueueConfig,
} from './redis-ordered-queue.js';
import { blocked, claim, publish, register, renew, settle } from './store.js';

const logger = { debug() {}, info() {}, warn() {}, error() {} };
const group = { consumerGroup: 'workers' };
const registration = { ...group, maxDeliveries: 3 };
const x = { orderingKey: 'X' };

describeRedisLifecycle('RedisOrderedQueue', ({ redis, stopTimeoutMs }) => {
  const queue = new RedisOrderedQueue({ redis, stopTimeoutMs, logger });
  const topic = randomUUID();
  const operate = () => queue.registerGroup(topic, registration);
  return {
    start: () => queue.start(),
    stop: () => queue.stop(),
    operate,
    inFlight: operate,
  };
});

describe.skipIf(!process.env.REDIS_URL)('RedisOrderedQueue', () => {
  const queues: RedisOrderedQueue[] = [];
  const redis = process.env.REDIS_URL ?? '';
  async function start(options: Partial<RedisOrderedQueueConfig> = {}) {
    const queue = new RedisOrderedQueue({ redis, logger, ...options });
    queues.push(queue);
    await queue.start();
    return queue;
  }

  afterEach(async () => {
    await Promise.all(queues.splice(0).map((q) => q.stop()));
  });

  it('serializes registration with publish and fences a retired generation', async () => {
    const topic = randomUUID();
    const queue = await start();
    await expect(queue.publish(topic, 0, x)).rejects.toMatchObject({
      code: 'NoConsumerGroups',
    });
    await expect(
      queue.subscribe(topic, { ...group, handler: async () => {} }),
    ).rejects.toMatchObject({ code: 'UnknownGroup' });
    const generations = await Promise.all(
      Array.from({ length: 6 }, () => queue.registerGroup(topic, registration)),
    );
    expect(new Set(generations).size).toBe(1);
    const generation = generations[0] ?? '';
    await expect(
      queue.registerGroup(topic, { ...group, maxDeliveries: 4 }),
    ).rejects.toMatchObject({ code: 'GroupConflict' });
    const later = { consumerGroup: 'later' };
    await queue.publish(topic, 'before', x);
    await Promise.all([
      queue.registerGroup(topic, { ...later, maxDeliveries: 2 }),
      queue.publish(topic, 'racing', x),
    ]);
    await queue.publish(topic, 'after', x);
    await expect(
      queue.removeGroup(topic, { ...group, generation }),
    ).rejects.toMatchObject({ code: 'GroupBusy' });
    const a: unknown[] = [];
    const b: unknown[] = [];
    await queue.subscribe(topic, {
      ...group,
      handler: async (m) => {
        a.push(m.payload);
      },
    });
    await queue.subscribe(topic, {
      ...later,
      handler: async (m) => {
        b.push(m.payload);
      },
    });
    await until(() => a.includes('after') && b.includes('after'));
    expect(a).toEqual(['before', 'racing', 'after']);
    expect([['racing', 'after'], ['after']]).toContainEqual(b);
    await queue.unsubscribe(topic, group);
    await queue.removeGroup(topic, { ...group, generation });
    expect(await queue.registerGroup(topic, registration)).not.toBe(generation);
    await expect(
      queue.removeGroup(topic, { ...group, generation }),
    ).rejects.toMatchObject({ code: 'StaleGroup' });
  });

  it('does not resend an accepted publish when the reply is lost', async () => {
    const topic = randomUUID();
    const prefix = `hexok:ordered:lost:${topic}:`;
    const root = `${prefix}{${Buffer.from(topic).toString('base64url')}}:`;
    const queue = await start({ keyPrefix: prefix });
    const generation = await queue.registerGroup(topic, registration);
    const admin = new Redis(redis);
    const send = Redis.prototype.sendCommand;
    const socket = Promise.withResolvers<Redis['stream']>();
    // Hold replies on the client side only. Drop the connection after an
    // independent reader proves the publish has already committed.
    const spy = vi
      .spyOn(Redis.prototype, 'sendCommand')
      .mockImplementation(function (this: Redis, command, stream) {
        if (command.name === 'eval' && command.args.includes(`${root}data`)) {
          this.stream.pause();
          socket.resolve(this.stream);
        }
        return send.call(this, command, stream);
      });
    try {
      const result = queue.publish(topic, 'once', x);
      const connection = await socket.promise;
      spy.mockRestore();
      await until(async () => (await admin.hlen(`${root}data`)) === 2);
      connection.destroy();
      await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      expect(await admin.hlen(`${root}data`)).toBe(2);
    } finally {
      spy.mockRestore();
      await admin.del(
        `${root}data`,
        `${root}groups`,
        `${root}due:${generation}`,
      );
      await admin.quit();
    }
  });

  it('renews one key while a second worker runs a different key, then retries the head before its successor', async () => {
    const topic = randomUUID();
    const a = await start({ leaseMs: 450 });
    const b = await start({ leaseMs: 450 });
    await a.registerGroup(topic, registration);
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const attempts: string[] = [];
    const handler = async (m: { payload: string; deliveries: number }) => {
      attempts.push(`${m.payload}${m.deliveries}`);
      if (m.payload === 'A' && m.deliveries === 1) {
        started.resolve();
        await release.promise;
        return { retryInMs: 80 };
      }
    };
    await a.subscribe(topic, { ...group, handler });
    await a.publish(topic, 'A', x);
    await started.promise;
    try {
      await b.subscribe(topic, { ...group, concurrency: 3, handler });
      await a.publish(topic, 'B', x);
      await a.publish(topic, 'C', { orderingKey: 'Y' });
      await until(() => attempts.includes('C1'));
      await delay(650);
      expect(attempts).toEqual(['A1', 'C1']);
    } finally {
      release.resolve();
    }
    await until(() => attempts.includes('B1'));
    expect(attempts).toEqual(['A1', 'C1', 'A2', 'B1']);
  });

  it('blocks only one group, races two operators, and rejects an old token for the same message', async () => {
    const topic = randomUUID();
    const queue = await start();
    await queue.registerGroup(topic, { ...group, maxDeliveries: 1 });
    await queue.registerGroup(topic, {
      consumerGroup: 'observer',
      maxDeliveries: 1,
    });
    const id = await queue.publish(topic, 'A', x);
    await queue.publish(topic, 'B', x);
    const seen: unknown[] = [];
    const other: unknown[] = [];
    await queue.subscribe(topic, {
      ...group,
      handler: async (m) => {
        seen.push(m.payload);
        if (m.payload === 'A') throw new Error('fail');
      },
    });
    await queue.subscribe(topic, {
      consumerGroup: 'observer',
      handler: async (m) => {
        other.push(m.payload);
      },
    });
    const current = async (): Promise<BlockedMessage> => {
      await until(
        async () => (await queue.blocked(topic, group)).items.length === 1,
      );
      const item = (await queue.blocked(topic, group)).items[0];
      if (!item) throw new Error('missing block');
      expect(item).toMatchObject({
        ...group,
        ...x,
        deliveries: 1,
        id,
        reason: 'exhausted',
        blockedAt: expect.any(Date),
      });
      return item;
    };
    const first = await current();
    await until(() => other.length === 2);
    expect(other).toEqual(['A', 'B']);
    expect(seen).toEqual(['A']);
    const results = await Promise.allSettled(
      [1, 2].map(() => queue.resolve(topic, { ...first, action: 'retry' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const second = await current();
    expect(second.token).not.toBe(first.token);
    await expect(
      queue.resolve(topic, { ...first, action: 'skip' }),
    ).rejects.toMatchObject({ code: 'StaleResolution' });
    await queue.resolve(topic, { ...second, action: 'skip' });
    await until(() => seen.length === 3);
    expect(seen).toEqual(['A', 'A', 'B']);
  });

  it('counts a killed process as a handoff and recovers the head first', async () => {
    const topic = randomUUID();
    const queue = await start();
    await queue.registerGroup(topic, registration);
    await queue.publish(topic, 'first', x);
    await queue.publish(topic, 'next', x);
    const entry = new URL('./redis-ordered-queue.ts', import.meta.url).href;
    const child = await runNode(`
      const { RedisOrderedQueue } = await import(${JSON.stringify(entry)});
      const worker = new RedisOrderedQueue({ redis: process.env.REDIS_URL, leaseMs: 200 });
      await worker.start();
      await worker.subscribe(${JSON.stringify(topic)}, {
        consumerGroup: 'workers',
        handler: async () => process.kill(process.pid, 'SIGKILL'),
      });
    `);
    expect(child.signal, child.stderr).toBe('SIGKILL');
    expect(child.ms).toBeLessThan(9000);
    const attempts: unknown[] = [];
    await queue.subscribe(topic, {
      ...group,
      handler: async (m) => {
        attempts.push([m.payload, m.deliveries]);
      },
    });
    await until(() => attempts.length === 2);
    expect(attempts).toEqual([
      ['first', 2],
      ['next', 1],
    ]);
  });

  it('does not let a stuck attempt renew forever or settle over a replacement', async () => {
    const topic = randomUUID();
    const worker = await start({
      leaseMs: 300,
      attemptTimeoutMs: 120,
      stopTimeoutMs: 300,
    });
    await worker.registerGroup(topic, registration);
    const aborted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await worker.subscribe(topic, {
      ...group,
      handler: async (m) => {
        m.signal.addEventListener('abort', () => aborted.resolve(), {
          once: true,
        });
        await release.promise;
      },
    });
    await worker.publish(topic, 1, x);
    await aborted.promise;
    const other = await start();
    const delivered: number[] = [];
    await other.subscribe(topic, {
      ...group,
      handler: async (m) => {
        delivered.push(m.deliveries);
      },
    });
    await until(() => delivered.length === 1);
    release.resolve();
    expect(delivered).toEqual([2]);
  });

  it('does not wait for or ack a handler that calls stop itself', async () => {
    const topic = randomUUID();
    const queue = await start({ leaseMs: 250 });
    await queue.registerGroup(topic, registration);
    await queue.publish(topic, 1, x);
    await queue.subscribe(topic, { ...group, handler: () => queue.stop() });
    await until(() => queue.state === 'stopped');
    await queue.start();
    const received: number[] = [];
    await queue.subscribe(topic, {
      ...group,
      handler: async (m) => {
        received.push(m.deliveries);
      },
    });
    await until(() => received.length > 0);
    expect(received).toEqual([2]);
  });

  it('aborts a partitioned worker and keeps a stale completion from advancing the group', async () => {
    const proxy = await RedisProxy.start();
    const release = Promise.withResolvers<void>();
    try {
      const queue = await start({
        redis: proxy.url,
        leaseMs: 300,
        stopTimeoutMs: 500,
      });
      const topic = randomUUID();
      await queue.registerGroup(topic, { ...group, maxDeliveries: 1 });
      await queue.publish(topic, 'A', x);
      const aborted = Promise.withResolvers<void>();
      await queue.subscribe(topic, {
        ...group,
        handler: async (m) => {
          proxy.strand();
          m.signal.addEventListener('abort', () => aborted.resolve(), {
            once: true,
          });
          await release.promise;
        },
      });
      await aborted.promise;
      const second = await start();
      await second.subscribe(topic, { ...group, handler: async () => {} });
      await until(
        async () => (await second.blocked(topic, group)).items.length > 0,
      );
      release.resolve();
      proxy.drop();
      await queue.stop();
      expect((await second.blocked(topic, group)).items).toHaveLength(1);
    } finally {
      release.resolve();
      await proxy.close();
    }
  });
});

describe.each([process.env.REDIS_URL, process.env.REDIS62_URL])(
  'ordered scripts %#',
  (url) => {
    it.skipIf(!url)(
      'fences late acks, retries, and renewals before and after ownership changes',
      async () => {
        const admin = new Redis(url ?? '');
        const root = `hexok:ordered:it:${randomUUID()}:`;
        const g = await register(admin, root, registration);
        try {
          await publish(admin, root, 'X', '1');
          const old = await claim(admin, g, 100);
          if (typeof old !== 'object') throw new Error('missing grant');
          await delay(150);
          expect(await settle(admin, g, old, 'ack')).toBe('stale');
          const next = await claim(admin, g, 5000);
          if (typeof next !== 'object') throw new Error('missing replacement');
          expect(next.id).toBe(old.id);
          expect(await renew(admin, g, [old, next], 5000)).toEqual([
            false,
            true,
          ]);
          expect(await settle(admin, g, old, 0)).toBe('stale');
          expect(await settle(admin, g, next, 'ack')).toBe('ok');
        } finally {
          await admin.del(
            `${root}groups`,
            `${root}data`,
            `${root}due:${g.generation}`,
          );
          await admin.quit();
        }
      },
    );

    it.skipIf(!url)(
      'repairs a partial schedule write without exposing a failed publish to any group',
      async () => {
        const admin = new Redis(url ?? '');
        const root = `hexok:ordered:it:${randomUUID()}:`;
        const first = await register(admin, root, registration);
        const second = await register(admin, root, {
          ...registration,
          consumerGroup: 'second',
        });
        const bad = `${root}due:${second.generation}`;
        try {
          await admin.set(bad, 'not a schedule');
          await expect(publish(admin, root, 'X', '1')).rejects.toThrow(
            'WRONGTYPE',
          );
          expect(await claim(admin, first, 5000)).toBe('repaired');
          expect(await admin.hlen(`${root}data`)).toBe(0);
          await admin.del(bad);
          const id = await publish(admin, root, 'X', '2');
          for (const g of [first, second]) {
            expect(await claim(admin, g, 5000)).toMatchObject({
              id,
              payload: '2',
              deliveries: 1,
            });
          }
        } finally {
          await admin.del(
            `${root}groups`,
            `${root}data`,
            `${root}due:${first.generation}`,
            bad,
          );
          await admin.quit();
        }
      },
    );

    it.skipIf(!url)(
      'pages blocked keys without payloads or the next ready key',
      async () => {
        const admin = new Redis(url ?? '');
        const root = `hexok:ordered:it:${randomUUID()}:`;
        const g = await register(admin, root, { ...group, maxDeliveries: 1 });
        try {
          await Promise.all(
            Array.from({ length: 102 }, (_, n) =>
              publish(admin, root, `k:${n}`, '"private"'),
            ),
          );
          for (let i = 0; i < 101; i++) {
            const grant = await claim(admin, g, 5000);
            if (typeof grant !== 'object') throw new Error('missing grant');
            await settle(admin, g, grant, 0);
          }
          const page = await blocked(admin, g);
          expect(page.items).toHaveLength(100);
          const last = await blocked(admin, g, page.cursor);
          expect(last.items).toHaveLength(1);
          expect(last.cursor).toBeUndefined();
          const items = [...page.items, ...last.items];
          expect(new Set(items.map((item) => item.id)).size).toBe(101);
          expect(JSON.stringify(items)).not.toContain('private');
        } finally {
          await admin.del(
            `${root}groups`,
            `${root}data`,
            `${root}due:${g.generation}`,
          );
          await admin.quit();
        }
      },
    );

    it.skipIf(!url)(
      'runs a block and skip under the documented ACL',
      async () => {
        const rules = await documentedAclRules(
          new URL('../README.md', import.meta.url),
        );
        await withAclUser(url ?? '', rules, async (user) => {
          const queue = new RedisOrderedQueue({
            redis: {
              url: user.url,
              options: { maintNotifications: 'disabled' },
            },
            logger,
          });
          const topic = randomUUID();
          try {
            await queue.start();
            const generation = await queue.registerGroup(topic, {
              ...group,
              maxDeliveries: 1,
            });
            await queue.publish(topic, 1, x);
            await queue.subscribe(topic, {
              ...group,
              handler: async () => 'retry',
            });
            await until(
              async () => (await queue.blocked(topic, group)).items.length > 0,
            );
            const item = (await queue.blocked(topic, group)).items[0];
            if (!item) throw new Error('missing block');
            await queue.resolve(topic, { ...item, action: 'skip' });
            await queue.unsubscribe(topic, group);
            await queue.removeGroup(topic, { ...group, generation });
            await queue.stop();
            expect(await user.refusals()).toEqual([]);
          } finally {
            await queue.stop();
          }
        });
      },
    );
  },
);
