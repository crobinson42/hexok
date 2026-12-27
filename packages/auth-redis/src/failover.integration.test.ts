import type { TypedCodeRules } from '@hexok/auth';
import { describeFailover, until } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { RedisOneTimeCodes } from './redis-one-time-codes.js';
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

describeFailover('RedisOneTimeCodes', (context) => {
  const rules: TypedCodeRules = {
    purpose: 'sign-in',
    format: { digits: 6 },
    lifetimeMs: 60_000,
    tries: 5,
    resend: { waitMs: 0, max: 3 },
    failures: { max: 10, perMs: 60_000 },
  };
  let codes: RedisOneTimeCodes | undefined;

  afterEach(async () => {
    await codes?.stop();
    codes = undefined;
  });

  it('issues and spends a code on the new primary', async () => {
    const { host, port } = context.redis.proxy;
    codes = new RedisOneTimeCodes({
      redis: { host, port },
      secret: 'a-test-secret-of-at-least-32-characters',
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    await codes.start();
    await context.redis.failOver();
    const issued = await codes.issue('ada', rules);
    if (!issued.ok) throw new Error(issued.code);
    const { challenge, code } = issued.value;
    expect(await codes.check(challenge, code, rules)).toMatchObject({
      ok: true,
      value: { subject: 'ada' },
    });
    expect(await codes.check(challenge, code, rules)).toMatchObject({
      ok: false,
      code: 'invalid',
    });
  });
});
