import { describe, expect, it } from 'vitest';
import { MemoryRateLimiter } from './memory-rate-limiter.js';
import { RateLimitError, RateLimiter } from './rate-limiter.js';
import { assertRateRule, gcra, intervalOf, type RateRule } from './rule.js';

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

function setup() {
  const time = clock();
  return { time, limiter: new MemoryRateLimiter({ now: time.now }) };
}

const perSecond: RateRule = { rate: 1, perMs: 1000, burst: 3 };

describe('MemoryRateLimiter take', () => {
  it('allows burst takes from a fresh key, counts remaining, and then refuses', async () => {
    const { limiter } = setup();
    const decisions = [];
    for (let i = 0; i < 4; i += 1) {
      decisions.push(await limiter.take('ip:1', perSecond));
    }
    expect(decisions).toEqual([
      { ok: true, remaining: 2 },
      { ok: true, remaining: 1 },
      { ok: true, remaining: 0 },
      { ok: false, retryAfterMs: 1000 },
    ]);
  });

  it('refills one token every interval, and retryAfterMs is exact', async () => {
    const { limiter, time } = setup();
    for (let i = 0; i < 3; i += 1) await limiter.take('k', perSecond);

    time.advance(999);
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: false,
      retryAfterMs: 1,
    });
    time.advance(1);
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: true,
      remaining: 0,
    });
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: false,
      retryAfterMs: 1000,
    });

    time.advance(10_000);
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
  });

  it('keeps one bucket for each key', async () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i += 1) await limiter.take('a', perSecond);
    expect(await limiter.take('a', perSecond)).toMatchObject({ ok: false });
    expect(await limiter.take('b', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
  });

  it('a refusal changes nothing: the same retryAfterMs, the same peek, the same size', async () => {
    const { limiter, time } = setup();
    for (let i = 0; i < 3; i += 1) await limiter.take('k', perSecond);
    const size = limiter.size;

    time.advance(400);
    const first = await limiter.take('k', perSecond);
    const second = await limiter.take('k', perSecond);
    const peeked = await limiter.peek('k', perSecond);

    expect(first).toEqual({ ok: false, retryAfterMs: 600 });
    expect(second).toEqual(first);
    expect(peeked).toEqual(first);
    expect(limiter.size).toBe(size);
    time.advance(600);
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: true,
      remaining: 0,
    });
  });

  it('rejects a bad rule before it reads the key', async () => {
    const { limiter } = setup();
    await expect(
      limiter.take('k', { rate: 0, perMs: 1000, burst: 1 }),
    ).rejects.toThrow(RangeError);
    await expect(
      limiter.peek('k', { rate: 1, perMs: 1000, burst: 0.5 }),
    ).rejects.toThrow(RangeError);
    expect(limiter.size).toBe(0);
  });
});

describe('MemoryRateLimiter peek and reset', () => {
  it('peek decides as take would, and writes nothing', async () => {
    const { limiter } = setup();
    expect(await limiter.peek('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
    expect(await limiter.peek('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
    expect(limiter.size).toBe(0);

    for (let i = 0; i < 3; i += 1) {
      const peeked = await limiter.peek('k', perSecond);
      expect(await limiter.take('k', perSecond)).toEqual(peeked);
    }
    expect(await limiter.peek('k', perSecond)).toEqual({
      ok: false,
      retryAfterMs: 1000,
    });
  });

  it('reset fills the bucket again, and a key that holds nothing is left alone', async () => {
    const { limiter } = setup();
    for (let i = 0; i < 3; i += 1) await limiter.take('k', perSecond);
    await limiter.reset('k');
    expect(limiter.size).toBe(0);
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
    await expect(limiter.reset('never-seen')).resolves.toBeUndefined();
  });
});

describe('rules', () => {
  it('a burst below the rate: ten a second, two at once', async () => {
    const { limiter, time } = setup();
    const rule = { rate: 10, perMs: 1000, burst: 2 };
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 1 });
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 0 });
    expect(await limiter.take('k', rule)).toEqual({
      ok: false,
      retryAfterMs: 100,
    });
    time.advance(100);
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 0 });
  });

  it('a burst above the rate: one a minute, five at once', async () => {
    const { limiter, time } = setup();
    const rule = { rate: 1, perMs: 60_000, burst: 5 };
    for (let i = 0; i < 5; i += 1) {
      expect(await limiter.take('k', rule)).toMatchObject({ ok: true });
    }
    expect(await limiter.take('k', rule)).toEqual({
      ok: false,
      retryAfterMs: 60_000,
    });
    time.advance(60_000);
    expect(await limiter.take('k', rule)).toMatchObject({ ok: true });
    expect(await limiter.take('k', rule)).toMatchObject({ ok: false });
  });

  it('a rate that does not divide perMs refills one token every ceil(perMs / rate)', async () => {
    const { limiter, time } = setup();
    const rule = { rate: 3, perMs: 1000, burst: 1 };
    expect(intervalOf(rule)).toBe(334);
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 0 });
    expect(await limiter.take('k', rule)).toEqual({
      ok: false,
      retryAfterMs: 334,
    });
    time.advance(334);
    expect(await limiter.take('k', rule)).toEqual({ ok: true, remaining: 0 });
  });

  it('never allows more than burst + floor(d / T) takes in any span d', async () => {
    const rule = { rate: 7, perMs: 1000, burst: 4 };
    const interval = intervalOf(rule);
    let seed = 12345;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const { limiter, time } = setup();
    const allowed: number[] = [];
    for (let i = 0; i < 400; i += 1) {
      time.advance(Math.floor(random() * 120));
      const decision = await limiter.take('k', rule);
      if (decision.ok) allowed.push(time.now());
    }
    expect(allowed.length).toBeGreaterThan(rule.burst);
    for (let from = 0; from < allowed.length; from += 1) {
      for (let to = from; to < allowed.length; to += 1) {
        const span = (allowed[to] as number) - (allowed[from] as number);
        const count = to - from + 1;
        expect(count).toBeLessThanOrEqual(
          rule.burst + Math.floor(span / interval),
        );
      }
    }
  });

  it('assertRateRule names each bad field', () => {
    expect(() => assertRateRule(perSecond)).not.toThrow();
    expect(() => assertRateRule({ rate: 0, perMs: 1.5, burst: -1 })).toThrow(
      new RangeError(
        'rate-limit: invalid rule: rate must be a positive integer, perMs must be a positive integer, burst must be a positive integer',
      ),
    );
    expect(() =>
      assertRateRule({ rate: 5, perMs: 1000 } as unknown as RateRule),
    ).toThrow('burst must be a positive integer');
    expect(() => assertRateRule({ rate: 2000, perMs: 1000, burst: 1 })).toThrow(
      'rate must be at most perMs',
    );
    expect(() =>
      assertRateRule({ rate: 1, perMs: Number.MAX_SAFE_INTEGER, burst: 10 }),
    ).toThrow('burst times the refill interval is too large');
    expect(() => assertRateRule(null as unknown as RateRule)).toThrow(
      RangeError,
    );
  });
});

describe('expiry', () => {
  it('deletes a key read after its bucket is full again', async () => {
    const { limiter, time } = setup();
    await limiter.take('k', perSecond);
    expect(limiter.size).toBe(1);
    time.advance(1000);
    expect(await limiter.peek('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
    expect(limiter.size).toBe(0);
  });

  it('sweeps expired keys every 1000 takes', async () => {
    const { limiter, time } = setup();
    for (let i = 0; i < 999; i += 1) await limiter.take(`old:${i}`, perSecond);
    expect(limiter.size).toBe(999);
    time.advance(5000);
    await limiter.take('new:0', perSecond);

    expect(limiter.size).toBe(1);
    await limiter.take('new:1', perSecond);
    expect(limiter.size).toBe(2);
  });
});

describe('the port', () => {
  it('is a RateLimiter, and the error catalog names Unavailable', () => {
    const limiter = new MemoryRateLimiter();
    expect(limiter).toBeInstanceOf(RateLimiter);
    expect(RateLimitError.is(RateLimitError.Unavailable())).toBe(true);
    expect(RateLimitError.Unavailable().code).toBe('Unavailable');
  });

  it('uses Date.now by default', async () => {
    const limiter = new MemoryRateLimiter();
    expect(await limiter.take('k', perSecond)).toEqual({
      ok: true,
      remaining: 2,
    });
  });

  it('gcra stores tat + T on a take and nothing on a refusal', () => {
    const rule = { rate: 1, perMs: 1000, burst: 1 };
    expect(gcra(undefined, 5000, rule)).toEqual({
      decision: { ok: true, remaining: 0 },
      next: 6000,
    });
    expect(gcra(6000, 5100, rule)).toEqual({
      decision: { ok: false, retryAfterMs: 900 },
      next: undefined,
    });
  });
});

describe('the window cap and the clamp', () => {
  it('accepts a window of 2^51 ms, takes from a fresh key, and refuses a larger one', async () => {
    const { limiter, time } = setup();
    const widest = { rate: 1, perMs: 2 ** 51, burst: 1 };
    expect(() => assertRateRule(widest)).not.toThrow();
    expect(await limiter.take('k', widest)).toEqual({ ok: true, remaining: 0 });
    expect(limiter.fullAt('k')).toBe(time.now() + 2 ** 51);
    expect(Number.isSafeInteger((limiter.fullAt('k') ?? 0) + 2 ** 51)).toBe(
      true,
    );

    for (const rule of [
      { rate: 1, perMs: Number.MAX_SAFE_INTEGER, burst: 1 },
      { rate: 1, perMs: 2 ** 51 + 1, burst: 1 },
      { rate: 1, perMs: 2 ** 40, burst: 2 ** 12 },
    ]) {
      expect(() => assertRateRule(rule)).toThrow(RangeError);
      await expect(limiter.take('other', rule)).rejects.toThrow(
        'burst times the refill interval is too large',
      );
    }
  });

  it('reads a stored time above now + burst * T as an empty bucket, so a refusal is never longer than T', () => {
    const rule = { rate: 1, perMs: 1000, burst: 3 };
    const now = 1_000_000;
    for (const stored of [
      now + 3000,
      now + 3001,
      now + 60_000,
      now + 2 ** 50,
      1e300,
      Number.POSITIVE_INFINITY,
    ]) {
      expect(gcra(stored, now, rule), String(stored)).toEqual({
        decision: { ok: false, retryAfterMs: 1000 },
        next: undefined,
      });
    }
    // At the edge of the window, it is allowed once its time comes: one token short of full.
    expect(gcra(now + 2000, now, rule)).toEqual({
      decision: { ok: true, remaining: 0 },
      next: now + 3000,
    });
  });

  it('a key written under a wider rule reads as empty under a narrower one, and refills as time passes', async () => {
    const { limiter, time } = setup();
    for (let i = 0; i < 10; i += 1) {
      await limiter.take('k', { rate: 1, perMs: 1000, burst: 10 });
    }
    const narrow = { rate: 1, perMs: 1000, burst: 2 };
    expect(await limiter.take('k', narrow)).toEqual({
      ok: false,
      retryAfterMs: 1000,
    });
    // The wide key held 10 s. It is allowed again when what is left fits the narrow window less one token.
    time.advance(9000);
    expect(await limiter.take('k', narrow)).toEqual({ ok: true, remaining: 0 });
  });

  it('fullAt is the stored time, and undefined for a key that holds nothing', async () => {
    const { limiter, time } = setup();
    expect(limiter.fullAt('k')).toBeUndefined();
    await limiter.take('k', perSecond);
    expect(limiter.fullAt('k')).toBe(time.now() + 1000);
    time.advance(1000);
    expect(limiter.fullAt('k')).toBeUndefined();
  });
});
