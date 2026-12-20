import { randomUUID } from 'node:crypto';
import { describeQueueContract } from '@hexok/test-queue';
import { Redis } from 'ioredis';
import { describe } from 'vitest';
import { RedisQueue } from './redis-queue.js';

/** The same suite `MemoryQueue` runs, over each Redis this repository tests: 7.x on `REDIS_URL`, and 6.2 on `REDIS62_URL`. */
const targets = [
  ['REDIS_URL', process.env.REDIS_URL],
  ['REDIS62_URL', process.env.REDIS62_URL],
] as const;

const VISIBILITY_MS = 200;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

for (const [name, url] of targets) {
  describe.skipIf(!url)(`RedisQueue contract on ${name}`, () => {
    describeQueueContract('RedisQueue', () => {
      const keyPrefix = `hexok:queue:it:${randomUUID()}:`;
      const delayedPrefix = `hexok:queue-delayed:it:${randomUUID()}:`;
      const queue = new RedisQueue({
        keepUnfinishedFor: 'forever',
        redis: url ?? '',
        keyPrefix,
        delayedPrefix,
        visibilityMs: VISIBILITY_MS,
        promoteMs: 30,
        blockMs: 50,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      });
      return {
        queue,
        start: () => queue.start(),
        visibilityMs: VISIBILITY_MS,
        patienceMs: 10_000,
        settle: () => sleep(25),
        advance: (ms) => sleep(ms + 100),
        stop: async () => {
          await queue.stop();
          const admin = new Redis(url ?? '');
          try {
            const keys = [
              ...(await admin.keys(`${keyPrefix}*`)),
              ...(await admin.keys(`${delayedPrefix}*`)),
            ];
            if (keys.length > 0) await admin.del(...keys);
          } finally {
            await admin.quit();
          }
        },
      };
    });
  });
}
