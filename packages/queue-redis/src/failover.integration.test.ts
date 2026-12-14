import { describeFailover, until } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { RedisQueue } from './redis-queue.js';

describeFailover('RedisQueue', (context) => {
  const queues: RedisQueue[] = [];

  afterEach(async () => {
    await Promise.all(queues.splice(0).map((queue) => queue.stop()));
  });

  async function started(): Promise<RedisQueue> {
    const { host, port } = context.redis.proxy;
    const queue = new RedisQueue({
      redis: { host, port },
      keepUnfinishedFor: 'forever',
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    });
    queues.push(queue);
    await queue.start();
    return queue;
  }

  async function worker(): Promise<{ queue: RedisQueue; seen: unknown[] }> {
    const queue = await started();
    const seen: unknown[] = [];
    await queue.subscribe('orders', {
      consumerGroup: 'billing',
      maxDeliveries: 5,
      handler: async (message) => {
        seen.push(message.payload);
        return 'ack';
      },
    });
    return { queue, seen };
  }

  it('publishes and delivers through the new primary', async () => {
    const { queue, seen } = await worker();
    await queue.publish('orders', 1);
    await until(() => seen.length === 1);
    await context.redis.failOver();
    for (let order = 2; order <= 20; order += 1) {
      await queue.publish('orders', order);
    }
    await until(() => seen.length === 20);
    expect(new Set(seen).size).toBe(20);
    expect(context.redis.leftBehind).toBe(0);
  });

  it('a worker that never publishes gets messages sent after the failover', async () => {
    const { seen } = await worker();
    await context.redis.failOver();
    await (await started()).publish('orders', 'late');
    context.nextCheck();
    await until(() => seen.length === 1);
    expect(seen).toEqual(['late']);
  });
});
