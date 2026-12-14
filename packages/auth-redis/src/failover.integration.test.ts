import { describeFailover, until } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { RedisSessionStore } from './redis-session-store.js';

describeFailover('RedisSessionStore', (context) => {
  const identity = z.object({ userId: z.string() });
  const ada = { userId: 'usr_ada' };
  const stores: RedisSessionStore<typeof identity>[] = [];

  afterEach(async () => {
    await Promise.all(stores.splice(0).map((store) => store.stop()));
  });

  async function started(): Promise<RedisSessionStore<typeof identity>> {
    const { host, port } = context.redis.proxy;
    const store = new RedisSessionStore({
      redis: { host, port },
      identity,
      idleSeconds: 60,
      absoluteSeconds: 600,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    stores.push(store);
    await store.start();
    return store;
  }

  it('opens a session on the new primary', async () => {
    const store = await started();
    await context.redis.failOver();
    const { id } = await store.open(ada);
    expect(await (await started()).resolve(id)).toMatchObject({
      ok: true,
      value: ada,
    });
  });

  it('ends a session that another process closed after the failover', async () => {
    const before = await started();
    const { id } = await before.open(ada);
    await context.redis.failOver();
    await (await started()).close(id);
    expect(await before.resolve(id)).toMatchObject({ ok: false });
  });

  it('finds a session that another process opened after the failover', async () => {
    const before = await started();
    await before.resolve('missing');
    await context.redis.failOver();
    const { id } = await (await started()).open(ada);
    context.nextCheck();
    await until(() => context.redis.leftBehind === 0);
    expect(await before.resolve(id)).toMatchObject({ ok: true, value: ada });
  });
});
