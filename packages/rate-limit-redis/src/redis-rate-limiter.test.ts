import { RateLimitError } from '@hexok/rate-limit';
import { describe, expect, it } from 'vitest';
import { LifecycleError } from './index.js';
import { RedisRateLimiter } from './redis-rate-limiter.js';

const rule = { rate: 1, perMs: 1000, burst: 3 };

describe('RedisRateLimiter without Redis', () => {
  it('rejects with Unavailable before start(), and the cause says NotStarted', async () => {
    const limiter = new RedisRateLimiter({ redis: 'redis://127.0.0.1:1' });
    for (const call of [
      () => limiter.take('k', rule),
      () => limiter.peek('k', rule),
      () => limiter.reset('k'),
    ]) {
      const error = await call().then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
      expect(RateLimitError.is(error)).toBe(true);
      expect((error as RateLimitError).code).toBe('Unavailable');
      const cause = (error as Error).cause;
      expect(LifecycleError.is(cause)).toBe(true);
      expect((cause as LifecycleError).code).toBe('NotStarted');
    }
  });

  it('rejects a bad rule with a RangeError, even before start()', async () => {
    const limiter = new RedisRateLimiter({ redis: 'redis://127.0.0.1:1' });
    await expect(
      limiter.take('k', { rate: 0, perMs: 1000, burst: 1 }),
    ).rejects.toThrow(RangeError);
  });

  it('rejects a commandTimeoutMs that is not a positive integer', () => {
    for (const commandTimeoutMs of [0, -1, 1.5, Number.NaN]) {
      expect(
        () =>
          new RedisRateLimiter({
            redis: 'redis://127.0.0.1:1',
            commandTimeoutMs,
          }),
      ).toThrow('rate-limit: commandTimeoutMs must be a positive integer');
    }
  });

  it('is idle until start()', () => {
    expect(new RedisRateLimiter({ redis: 'redis://127.0.0.1:1' }).state).toBe(
      'idle',
    );
  });
});
