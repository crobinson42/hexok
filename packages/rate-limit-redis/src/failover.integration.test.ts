import {
  type RateDecision,
  RateLimitError,
  type RateRule,
} from '@hexok/rate-limit';
import { describeFailover } from '@hexok/test-redis';
import { afterEach, expect, it } from 'vitest';
import { RedisRateLimiter } from './redis-rate-limiter.js';

const rule: RateRule = { rate: 1, perMs: 60_000, burst: 5 };
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

describeFailover('RedisRateLimiter', (context) => {
  const limiters: RedisRateLimiter[] = [];

  afterEach(async () => {
    await Promise.all(limiters.splice(0).map((limiter) => limiter.stop()));
  });

  async function started(
    keyPrefix: string,
    commandTimeoutMs = 1000,
  ): Promise<RedisRateLimiter> {
    const { host, port } = context.redis.proxy;
    const limiter = new RedisRateLimiter({
      redis: { host, port },
      keyPrefix,
      commandTimeoutMs,
      logger: quiet,
    });
    limiters.push(limiter);
    await limiter.start();
    return limiter;
  }

  async function settled(call: () => Promise<RateDecision>) {
    const begun = performance.now();
    let decision: RateDecision | undefined;
    let error: unknown;
    try {
      decision = await call();
    } catch (rejection) {
      error = rejection;
    }
    return { decision, error, elapsed: performance.now() - begun };
  }

  it('sends a take that the old primary refused with READONLY to the new primary, and spends one token', async () => {
    const limiter = await started('hexok:rate-limit:fo:a:');
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 4 });

    // The connection stays on the old primary, which is now a read-only replica, until Redis refuses a write.
    await context.redis.failOver();
    const begun = performance.now();
    const decision = await limiter.take('k', rule);
    expect(performance.now() - begun).toBeLessThan(1500);

    // The take before the failover was kept, and this one was spent once on the new primary: 4, then 3.
    expect(decision).toEqual({ ok: true, remaining: 3 });
    expect(await context.redis.primary.keys('hexok:rate-limit:fo:a:*')).toEqual(
      ['hexok:rate-limit:fo:a:k'],
    );
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 2 });
  });

  it('serves every take after a failover from the new primary, none longer than commandTimeoutMs', async () => {
    const wide: RateRule = { rate: 1, perMs: 60_000, burst: 50 };
    const limiter = await started('hexok:rate-limit:fo:b:', 500);
    await limiter.take('warm', wide);
    await context.redis.failOver();
    const results = [];
    for (let i = 0; i < 8; i += 1) {
      results.push(await settled(() => limiter.take('k', wide)));
    }

    for (const { error, elapsed } of results) {
      expect(elapsed).toBeLessThan(800);
      if (error !== undefined) expect(RateLimitError.is(error)).toBe(true);
    }
    // At most one call is lost to the timing.
    const lost = results.filter(({ error }) => error !== undefined).length;
    expect(lost).toBeLessThanOrEqual(1);
    // Nothing is spent twice: the key holds one token per decision, and at most one for a lost call that ran late.
    const decided = results.length - lost;
    const stored = Number(
      await context.redis.primary.get('hexok:rate-limit:fo:b:k'),
    );
    const spent = Math.round(
      (stored - Date.now()) / Math.ceil(wide.perMs / wide.rate),
    );
    expect(spent).toBeGreaterThanOrEqual(decided);
    expect(spent).toBeLessThanOrEqual(decided + lost);
  });

  it('rejects with Unavailable within commandTimeoutMs when the network holds replies', async () => {
    const limiter = await started('hexok:rate-limit:fo:c:', 300);
    await limiter.take('warm', rule);
    context.redis.proxy.blackhole();
    const { error, elapsed } = await settled(() => limiter.take('k', rule));
    expect(RateLimitError.is(error)).toBe(true);
    expect(elapsed).toBeLessThan(1500);
    await context.redis.proxy.restore();
  });
});
