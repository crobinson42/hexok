import { channel } from '@hexok/broadcast';
import { describeFailover, until } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { RedisBroadcast } from './redis-broadcast.js';

describeFailover('RedisBroadcast', (context) => {
  const news = channel<string>('news');
  const buses: RedisBroadcast[] = [];

  afterEach(async () => {
    await Promise.all(buses.splice(0).map((bus) => bus.stop()));
  });

  async function started(): Promise<RedisBroadcast> {
    const { host, port } = context.redis.proxy;
    const bus = new RedisBroadcast({
      redis: { host, port },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    buses.push(bus);
    await bus.start();
    return bus;
  }

  it('hears a process that connected after the failover, and is heard by it', async () => {
    const before = await started();
    const heardBefore: string[] = [];
    await before.subscribe(news, ({ payload }) => {
      heardBefore.push(payload);
    });
    await context.redis.failOver();
    const after = await started();
    const heardAfter: string[] = [];
    await after.subscribe(news, ({ payload }) => {
      heardAfter.push(payload);
    });

    context.nextCheck();
    await until(() => context.redis.leftBehind === 0);
    const { primary } = context.redis;
    await until(async () => {
      const [, count] = await primary.pubsub('NUMSUB', 'hexok:broadcast:news');
      return Number(count) === 2;
    });
    await after.publish(news, 'from after');
    await before.publish(news, 'from before');
    await until(() => heardBefore.length >= 2 && heardAfter.length >= 2);
    expect(heardBefore).toEqual(['from after', 'from before']);
    expect(heardAfter).toEqual(['from after', 'from before']);
  });
});
