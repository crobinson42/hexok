import { describeFailover, until } from '@hexok/test-redis';
import { expect, it } from 'vitest';
import { RedisOrderedQueue } from './redis-ordered-queue.js';

describeFailover('RedisOrderedQueue', (context) => {
  it('resumes at the same head when the address moves to a caught-up replica', async () => {
    const queue = new RedisOrderedQueue({ redis: context.redis.proxy.url });
    try {
      await queue.start();
      await queue.registerGroup('topic', {
        consumerGroup: 'workers',
        maxDeliveries: 5,
      });
      await queue.publish('topic', 'A', { orderingKey: 'key' });
      await context.redis.failOver();
      await queue.publish('topic', 'B', { orderingKey: 'key' });
      const seen: unknown[] = [];
      await queue.subscribe('topic', {
        consumerGroup: 'workers',
        handler: async (message) => {
          seen.push(message.payload);
        },
      });
      await until(() => seen.length >= 2);
      expect(seen).toEqual(['A', 'B']);
      expect(context.redis.leftBehind).toBe(0);
    } finally {
      await queue.stop();
    }
  });
});
