import { randomUUID } from 'node:crypto';
import {
  intervalOf,
  MemoryRateLimiter,
  RateLimitError,
  type RateRule,
} from '@hexok/rate-limit';
import { documentedAclRules, RedisProxy, withAclUser } from '@hexok/test-redis';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { RedisRateLimiter } from './redis-rate-limiter.js';
import { takeScript } from './script.js';

const targets = [
  ['REDIS_URL', process.env.REDIS_URL],
  ['REDIS62_URL', process.env.REDIS62_URL],
] as const;

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const burstFive: RateRule = { rate: 1, perMs: 1000, burst: 5 };

function prefix(): string {
  return `hexok:rate-limit:it:${randomUUID()}:`;
}

describe.each(targets)('RedisRateLimiter on %s', (name, url) => {
  const limiters: RedisRateLimiter[] = [];
  const clients: Redis[] = [];
  const proxies: RedisProxy[] = [];
  const keys: string[] = [];

  afterEach(async () => {
    await Promise.all(limiters.splice(0).map((limiter) => limiter.stop()));
    await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
    const admin = new Redis(url ?? '');
    if (keys.length > 0) await admin.del(...keys.splice(0));
    await admin.quit();
    await Promise.all(clients.splice(0).map((client) => client.quit()));
  });

  async function started(
    config: Partial<ConstructorParameters<typeof RedisRateLimiter>[0]> = {},
  ): Promise<{ limiter: RedisRateLimiter; keyPrefix: string; redis: Redis }> {
    const keyPrefix = prefix();
    const limiter = new RedisRateLimiter({
      redis: url ?? '',
      keyPrefix,
      logger: quiet,
      ...config,
    });
    limiters.push(limiter);
    await limiter.start();
    const redis = new Redis(url ?? '');
    clients.push(redis);
    return { limiter, keyPrefix, redis };
  }

  function track(key: string): string {
    keys.push(key);
    return key;
  }

  it.skipIf(!url)(
    'lets exactly burst of 20 concurrent takes through',
    async () => {
      const { limiter } = await started();
      const decisions = await Promise.all(
        Array.from({ length: 20 }, () => limiter.take('shared', burstFive)),
      );
      expect(decisions.filter((decision) => decision.ok)).toHaveLength(5);
      const refused = decisions.filter((decision) => !decision.ok);
      expect(refused).toHaveLength(15);
      for (const decision of refused) {
        expect(decision).toMatchObject({ ok: false });
      }
      expect(
        decisions
          .flatMap((decision) => (decision.ok ? [decision.remaining] : []))
          .sort(),
      ).toEqual([0, 1, 2, 3, 4]);
    },
  );

  it.skipIf(!url)(
    'stores tat + T under the prefix, and expires it when the bucket is full again',
    async () => {
      const { limiter, keyPrefix, redis } = await started();
      const key = track(`${keyPrefix}ip:1`);
      const before = Date.now();
      await limiter.take('ip:1', burstFive);
      await limiter.take('ip:1', burstFive);

      const stored = Number(await redis.get(key));
      expect(stored).toBeGreaterThanOrEqual(before + 2000 - 50);
      expect(stored).toBeLessThanOrEqual(Date.now() + 2000 + 50);
      expect(await redis.type(key)).toBe('string');
      const ttl = await redis.pttl(key);
      expect(ttl).toBeGreaterThan(1800);
      expect(ttl).toBeLessThanOrEqual(2000);
    },
  );

  it.skipIf(!url)(
    'a refusal changes neither the value nor the TTL',
    async () => {
      const { limiter, keyPrefix, redis } = await started();
      const key = track(`${keyPrefix}k`);
      const rule = { rate: 1, perMs: 60_000, burst: 2 };
      await limiter.take('k', rule);
      await limiter.take('k', rule);
      const value = await redis.get(key);
      const ttl = await redis.pttl(key);

      const refusal = await limiter.take('k', rule);
      const peeked = await limiter.peek('k', rule);

      expect(refusal).toMatchObject({ ok: false });
      expect(peeked).toMatchObject({ ok: false });
      expect(await redis.get(key)).toBe(value);
      expect(await redis.pttl(key)).toBeLessThanOrEqual(ttl);
      expect(await redis.pttl(key)).toBeGreaterThan(ttl - 500);
    },
  );

  it.skipIf(!url)(
    'peek writes nothing, and reset deletes the key',
    async () => {
      const { limiter, keyPrefix, redis } = await started();
      const key = track(`${keyPrefix}k`);
      expect(await limiter.peek('k', burstFive)).toEqual({
        ok: true,
        remaining: 4,
      });
      expect(await redis.exists(key)).toBe(0);

      await limiter.take('k', burstFive);
      expect(await redis.exists(key)).toBe(1);
      await limiter.reset('k');
      expect(await redis.exists(key)).toBe(0);
      await expect(limiter.reset('never')).resolves.toBeUndefined();
      expect(await limiter.take('k', burstFive)).toEqual({
        ok: true,
        remaining: 4,
      });
    },
  );

  it.skipIf(!url)(
    'uses hexok:rate-limit: unless keyPrefix is set',
    async () => {
      const limiter = new RedisRateLimiter({ redis: url ?? '', logger: quiet });
      limiters.push(limiter);
      await limiter.start();
      const redis = new Redis(url ?? '');
      clients.push(redis);
      const name = `it:${randomUUID()}`;
      track(`hexok:rate-limit:${name}`);
      await limiter.take(name, burstFive);
      expect(await redis.exists(`hexok:rate-limit:${name}`)).toBe(1);
    },
  );

  it.skipIf(!url)('overwrites a key of another type', async () => {
    const { limiter, keyPrefix, redis } = await started();
    const key = track(`${keyPrefix}wrong`);
    await redis.rpush(key, 'not', 'a', 'string');

    expect(await limiter.peek('wrong', burstFive)).toEqual({
      ok: true,
      remaining: 4,
    });
    expect(await limiter.take('wrong', burstFive)).toEqual({
      ok: true,
      remaining: 4,
    });
    expect(await redis.type(key)).toBe('string');
  });

  it.skipIf(!url)(
    'reads a number above now + burst * T as an empty bucket, never refuses longer than T, and never rejects',
    async () => {
      const { limiter, keyPrefix, redis } = await started();
      const rule = { rate: 1, perMs: 1000, burst: 3 };
      for (const [name, set] of [
        ['garbage', (key: string) => redis.set(key, '1e300')],
        ['infinity', (key: string) => redis.set(key, 'inf')],
        [
          'skewed clock',
          (key: string) =>
            redis.set(key, String(Date.now() + 3600_000), 'PX', 60_000),
        ],
      ] as const) {
        const key = track(`${keyPrefix}${name}`);
        await set(key);
        const value = await redis.get(key);
        const ttl = await redis.pttl(key);

        expect(await limiter.take(name, rule), name).toEqual({
          ok: false,
          retryAfterMs: 1000,
        });
        expect(await limiter.peek(name, rule), name).toEqual({
          ok: false,
          retryAfterMs: 1000,
        });
        expect(await redis.get(key), name).toBe(value);
        expect(await redis.pttl(key), name).toBeLessThanOrEqual(ttl);

        // A refusal writes nothing, so a key with no expiry stays until it is reset.
        await limiter.reset(name);
        expect(await limiter.take(name, rule), name).toEqual({
          ok: true,
          remaining: 2,
        });
      }
    },
  );

  it.skipIf(!url)('reads NaN as a key that holds nothing', async () => {
    const { limiter, keyPrefix, redis } = await started();
    const key = track(`${keyPrefix}nan`);
    await redis.set(key, 'nan');
    expect(await limiter.take('nan', burstFive)).toEqual({
      ok: true,
      remaining: 4,
    });
  });

  it.skipIf(!url)(
    'takes from a fresh key under the widest window, 2^51 ms',
    async () => {
      const { limiter, keyPrefix, redis } = await started();
      const key = track(`${keyPrefix}wide`);
      const widest = { rate: 1, perMs: 2 ** 51, burst: 1 };
      const before = Date.now();
      expect(await limiter.take('wide', widest)).toEqual({
        ok: true,
        remaining: 0,
      });
      expect(Number(await redis.get(key))).toBeGreaterThanOrEqual(
        before + 2 ** 51 - 1000,
      );
      expect(await redis.pttl(key)).toBeGreaterThan(2 ** 51 - 5000);
      expect(await limiter.take('wide', widest)).toMatchObject({ ok: false });
      await expect(
        limiter.take('wide', {
          rate: 1,
          perMs: Number.MAX_SAFE_INTEGER,
          burst: 1,
        }),
      ).rejects.toThrow(RangeError);
    },
  );

  it.skipIf(!url)('reads a key that holds text as a full bucket', async () => {
    const { limiter, keyPrefix, redis } = await started();
    const key = track(`${keyPrefix}text`);
    await redis.set(key, 'not a number');
    expect(await limiter.take('text', burstFive)).toEqual({
      ok: true,
      remaining: 4,
    });
  });

  it.skipIf(!url)(
    'rejects with Unavailable within commandTimeoutMs while Redis holds its replies, and the cause holds no key',
    async () => {
      const proxy = await RedisProxy.start(url);
      proxies.push(proxy);
      const logs: unknown[] = [];
      const { limiter } = await started({
        redis: { host: proxy.host, port: proxy.port },
        commandTimeoutMs: 300,
        logger: {
          debug: (...args) => logs.push(args),
          info: (...args) => logs.push(args),
          warn: (...args) => logs.push(args),
          error: (...args) => logs.push(args),
        },
      });
      expect(await limiter.take('warm', burstFive)).toMatchObject({ ok: true });

      proxy.blackhole();
      const secret = `ip:203.0.113.${Date.now()}`;
      const started_ = performance.now();
      const error = await limiter.take(secret, burstFive).then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
      const elapsed = performance.now() - started_;

      expect(RateLimitError.is(error)).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(250);
      expect(elapsed).toBeLessThan(1500);
      expect(
        JSON.stringify([error, (error as Error).cause, logs]),
      ).not.toContain(secret);
      expect(String((error as Error).stack)).not.toContain(secret);
      expect(String(((error as Error).cause as Error).stack)).not.toContain(
        secret,
      );
      await proxy.restore();
    },
  );

  it.skipIf(!url)(
    'rejects every call within commandTimeoutMs while Redis refuses connections, and works again when it is back',
    async () => {
      const proxy = await RedisProxy.start(url);
      proxies.push(proxy);
      const commandTimeoutMs = 400;
      const { limiter } = await started({
        redis: { host: proxy.host, port: proxy.port },
        commandTimeoutMs,
      });
      await limiter.take('warm', burstFive);

      await proxy.refuse();
      proxy.drop();
      // Some of these wait in ioredis's offline queue while it reconnects. The timer covers them, and none may hang.
      const calls = Array.from({ length: 40 }, async (_, index) => {
        await new Promise((resolve) => setTimeout(resolve, index * 15));
        const begun = performance.now();
        const error = await limiter.take(`k:${index}`, burstFive).then(
          () => undefined,
          (rejection: unknown) => rejection,
        );
        return { error, elapsed: performance.now() - begun };
      });
      const results = await Promise.all(calls);
      for (const { error, elapsed } of results) {
        expect(RateLimitError.is(error)).toBe(true);
        expect(elapsed).toBeLessThan(commandTimeoutMs + 300);
      }

      await proxy.restore();
      const reachable = async () => {
        try {
          await limiter.reset(`ping:${randomUUID()}`);
          return true;
        } catch {
          return false;
        }
      };
      const deadline = Date.now() + 8000;
      while (!(await reachable())) {
        if (Date.now() > deadline) throw new Error('did not reconnect');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(await limiter.take('k', burstFive)).toMatchObject({ ok: true });
    },
  );

  it.skipIf(!url)(
    'bounds a call that waits for a client that is reconnecting, not only one sent to a silent server',
    async () => {
      const proxy = await RedisProxy.start(url);
      proxies.push(proxy);
      const { limiter } = await started({
        redis: { host: proxy.host, port: proxy.port },
        commandTimeoutMs: 300,
      });
      await limiter.take('warm', burstFive);
      // The new connection is accepted and never answers, so the client stays in its handshake while the call waits.
      proxy.blackhole();
      proxy.drop();
      const begun = performance.now();
      const error = await limiter.take('k', burstFive).then(
        () => undefined,
        (rejection: unknown) => rejection,
      );
      expect(RateLimitError.is(error)).toBe(true);
      expect(performance.now() - begun).toBeLessThan(900);
      await proxy.restore();
    },
  );

  it.skipIf(!url)(
    'the script and MemoryRateLimiter decide alike, store the same value, and set the same TTL',
    async () => {
      const redis = new Redis(url ?? '');
      clients.push(redis);
      const constant = (rule: RateRule): RateRule[] =>
        Array.from({ length: 18 }, () => rule);
      const wide = { rate: 1, perMs: 1000, burst: 10 };
      const narrow = { rate: 1, perMs: 1000, burst: 2 };
      // One rule for each step. Two runs change rule on a key that holds state, so the clamp is in the comparison.
      const runs: RateRule[][] = [
        constant({ rate: 1, perMs: 1000, burst: 3 }),
        constant({ rate: 10, perMs: 1000, burst: 2 }),
        constant({ rate: 1, perMs: 60_000, burst: 5 }),
        constant({ rate: 3, perMs: 1000, burst: 1 }),
        constant({ rate: 7, perMs: 1000, burst: 4 }),
        constant({ rate: 100, perMs: 60_000, burst: 1 }),
        [...constant(wide).slice(0, 9), ...constant(narrow).slice(9)],
        [...constant(narrow).slice(0, 9), ...constant(wide).slice(9)],
      ];
      // Moves in milliseconds before each step: bursts, pauses, and a full refill.
      const gaps = [
        0, 0, 0, 0, 1, 40, 0, 143, 0, 999, 0, 0, 7, 0, 5000, 0, 0, 0,
      ];
      const base = Date.now();
      for (const [run, steps] of runs.entries()) {
        const key = track(`${prefix()}parity`);
        let now = base;
        let wroteAt = base;
        // The reference model: what the key holds, and nothing from the adapters.
        let held: number | undefined;
        const memory = new MemoryRateLimiter({ now: () => now });
        for (const [index, gap] of gaps.entries()) {
          const rule = steps[index] as RateRule;
          const where = `run ${run} step ${index} ${JSON.stringify(rule)}`;
          now += gap;
          const mode = index % 4 === 3 ? 'peek' : 'take';

          const model = reference(held, now, rule);
          if (mode === 'take' && model.stored !== undefined) {
            held = model.stored;
            wroteAt = now;
          }

          const reply = (await redis.eval(
            takeScript,
            1,
            key,
            mode,
            intervalOf(rule),
            rule.burst,
            now,
          )) as [number, number];
          const decision =
            reply[0] === 1
              ? { ok: true, remaining: reply[1] }
              : { ok: false, retryAfterMs: reply[1] };
          expect(decision, `redis, ${where}`).toEqual(model.decision);
          expect(
            await memory[mode]('parity', rule),
            `memory, ${where}`,
          ).toEqual(model.decision);

          // The value in Redis is when the bucket is full again. Redis expires it by its own clock, and this run moves a fake one,
          // so a value that is not after `now` stands for a key that holds nothing.
          const raw = await redis.get(key);
          const stored =
            raw !== null && Number(raw) > now ? Number(raw) : undefined;
          expect(stored, where).toBe(
            held !== undefined && held > now ? held : undefined,
          );
        }
        // The TTL was set against the time of the last write, and has run down in real time since.
        const stored = await redis.get(key);
        if (stored !== null) {
          const expectedTtl = Number(stored) - wroteAt;
          const ttl = await redis.pttl(key);
          expect(ttl).toBeLessThanOrEqual(expectedTtl);
          expect(ttl).toBeGreaterThan(expectedTtl - 1000);
        }
      }
    },
  );

  // The ACL line names `client|setinfo`, which Redis 6.2 does not have. The sibling ACL tests run on 7.x only.
  it.skipIf(!url || name !== 'REDIS_URL')(
    'runs as the documented least-privilege user without an ACL refusal',
    async () => {
      const rules = await documentedAclRules(
        new URL('../README.md', import.meta.url),
      );
      const keyPrefix = `hexok:rate-limit:acl:${randomUUID()}:`;
      const scoped = rules.map((rule) =>
        rule === '~hexok:rate-limit:*' ? '~hexok:rate-limit:acl:*' : rule,
      );
      await withAclUser(url ?? '', scoped, async (user) => {
        const limiter = new RedisRateLimiter({
          redis: user.url,
          keyPrefix,
          logger: quiet,
        });
        await limiter.start();
        try {
          expect(await limiter.take('k', burstFive)).toEqual({
            ok: true,
            remaining: 4,
          });
          expect(await limiter.peek('k', burstFive)).toEqual({
            ok: true,
            remaining: 3,
          });
          await limiter.reset('k');
          expect(await limiter.take('k', burstFive)).toEqual({
            ok: true,
            remaining: 4,
          });
          await limiter.reset('k');
        } finally {
          await limiter.stop();
        }
        expect(await user.refusals()).toEqual([]);
      });
    },
  );
});

/**
 * A reference model of the generic cell rate algorithm, written out so the two adapters are checked against it and not against each other.
 * `held` is when the bucket is full again, or `undefined`. `stored` is what a take writes, and is `undefined` for a refusal.
 */
function reference(
  held: number | undefined,
  now: number,
  rule: RateRule,
): {
  decision:
    | { ok: true; remaining: number }
    | { ok: false; retryAfterMs: number };
  stored: number | undefined;
} {
  const interval = Math.ceil(rule.perMs / rule.rate);
  const window = rule.burst * interval;
  const tat = Math.min(Math.max(held ?? now, now), now + window);
  const allowAt = tat + interval - window;
  if (now < allowAt) {
    return {
      decision: { ok: false, retryAfterMs: allowAt - now },
      stored: undefined,
    };
  }
  const stored = tat + interval;
  return {
    decision: {
      ok: true,
      remaining: Math.floor((window - (stored - now)) / interval),
    },
    stored,
  };
}
