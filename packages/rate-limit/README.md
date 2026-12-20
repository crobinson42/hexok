# @hexok/rate-limit

Rate limiter port with an in-memory adapter. Install with `npm i @hexok/rate-limit`. A Redis adapter is `@hexok/rate-limit-redis`.

```ts
import { MemoryRateLimiter, RateLimiter } from '@hexok/rate-limit';

const limiter: RateLimiter = new MemoryRateLimiter();

const decision = await limiter.take(`login:${ip}`, {
  rate: 5,
  perMs: 60_000,
  burst: 5,
});
if (!decision.ok) {
  throw new Error(`Try again in ${Math.ceil(decision.retryAfterMs / 1000)} s`);
}
```

## Port

| Method | Does |
| --- | --- |
| `take(key, rule)` | Spends one token from the key's bucket when it has one. |
| `peek(key, rule)` | Decides as `take` would and writes nothing. |
| `reset(key)` | Fills the key's bucket again. A key that holds nothing is left as it is. |

A decision is `{ ok: true, remaining }` or `{ ok: false, retryAfterMs }`. `remaining` is how many more takes the key allows right now. `retryAfterMs` is how long until the next take is allowed. A refusal changes nothing, so a caller that retries early gets a shorter wait, not a longer one.

The key is any string. The limiter does not parse it. Build it from what you limit, such as `login:${ip}`. An adapter can store the key as it is, and `@hexok/rate-limit-redis` puts it in the Redis key name, where `SLOWLOG` and `MONITOR` show it. Hash a key that holds personal data, such as an email.

## Rule

```ts
interface RateRule {
  rate: number; // tokens added every perMs
  perMs: number;
  burst: number; // tokens the bucket holds
}
```

`rate` tokens refill every `perMs`, and the bucket holds `burst`. A key that has not been used holds a full bucket. `burst` has no default, because a wrong guess either blocks real users or lets a flood through. The rule is an argument, so one limiter serves any number of rules, and a key can change rules between calls.

`rate`, `perMs`, and `burst` are positive integers, `rate` is at most `perMs`, and `burst` times the refill interval is at most 2^51 ms, about 71,000 years. `take` and `peek` throw a `RangeError` that names each bad field.

The limiter refills one token every `T = ceil(perMs / rate)` ms. It uses the generic cell rate algorithm. In any span of `d` ms, a key allows at most `burst + floor(d / T)` takes. When `rate` divides `perMs`, `T` is exact. Otherwise `T` is rounded up, so the limiter never allows more than the rule says.

| Rule | Means |
| --- | --- |
| `{ rate: 60, perMs: 60_000, burst: 30 }` | One a second, with 30 at once. |
| `{ rate: 10, perMs: 1000, burst: 2 }` | Ten a second, but only 2 at once. |
| `{ rate: 1, perMs: 60_000, burst: 5 }` | One a minute, with 5 at once. |

## Errors

`RateLimitError` is the error catalog. An adapter that cannot reach its store rejects with `RateLimitError.Unavailable`. The caller decides what that means: fail closed and refuse the request, or fail open and allow it.

After `Unavailable`, the spend is unknown. The store may have run the take late, after the call gave up. A call that returns a decision spent exactly one token, or none when it was refused. A caller that retries on `Unavailable` can spend twice, so it should not.

```ts
async function allowLogin(ip: string): Promise<void> {
  try {
    const decision = await limiter.take(`login:${ip}`, loginRule);
    if (!decision.ok) throw TooManyAttempts(decision.retryAfterMs);
  } catch (error) {
    if (!RateLimitError.is(error)) throw error;
    // Fail closed: a login limiter that cannot count refuses, as the app's own error.
    throw TooManyAttempts(1000);
    // Fail open instead for a read that is safe to serve: `return;`
  }
}
```

## MemoryRateLimiter

Keeps each key in the process. It limits one process, so two replicas allow twice the rate. It loses its state on restart. Use it in tests, and where one process is the whole system.

| Option | Default | Does |
| --- | --- | --- |
| `now` | `Date.now` | The clock in milliseconds. Pass a fake to test a rule without waiting. |

`fullAt(key)` returns when a key's bucket is full again on that clock, or `undefined` for a key that holds nothing. Use it to compare an adapter with this one.

It deletes a key when a read finds its bucket full again, and sweeps the rest every 1000 takes. Memory grows with the number of keys in use, not the number ever seen.

## What the port leaves to you

- Which key to limit by, and what a refusal means to the caller. The port does not know about HTTP.
- More than one token per call, and taking from several keys at once. Take twice, or build that in your application.
- Choosing `burst`.
