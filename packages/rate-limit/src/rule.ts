/**
 * A token bucket. `rate` tokens refill every `perMs`, and the bucket holds `burst`.
 * A take spends one token.
 */
export interface RateRule {
  /** Tokens added every `perMs`. A positive integer, and at most `perMs`. */
  readonly rate: number;
  /** The span `rate` tokens take to refill, in milliseconds. A positive integer. */
  readonly perMs: number;
  /** How many tokens the bucket holds, so how many takes can come at once. A positive integer. There is no default. */
  readonly burst: number;
}

export type RateDecision =
  | { readonly ok: true; readonly remaining: number }
  | { readonly ok: false; readonly retryAfterMs: number };

const FIELDS = ['rate', 'perMs', 'burst'] as const;

/**
 * The most `burst * T` may be, in milliseconds, about 71,000 years. A key holds `now + burst * T`, and the arithmetic adds the window twice,
 * so a window of 2^51 keeps every value below 2^53, the last integer a double and a Lua number hold exactly.
 */
const MAX_WINDOW_MS = 2 ** 51;

/**
 * Throws a `RangeError` that names each bad field. `rate`, `perMs`, and `burst` are positive integers, `rate` is at most `perMs`,
 * and `burst` times the refill interval is at most 2^51 ms.
 */
export function assertRateRule(rule: RateRule): void {
  if (typeof rule !== 'object' || rule === null) {
    throw new RangeError('rate-limit: the rule must be an object');
  }
  const bad: string[] = [];
  for (const field of FIELDS) {
    const value = rule[field];
    if (!Number.isSafeInteger(value) || value < 1) {
      bad.push(`${field} must be a positive integer`);
    }
  }
  if (bad.length === 0) {
    if (rule.rate > rule.perMs) {
      bad.push('rate must be at most perMs');
    } else if (rule.burst * intervalOf(rule) > MAX_WINDOW_MS) {
      bad.push('burst times the refill interval is too large');
    }
  }
  if (bad.length > 0) {
    throw new RangeError(`rate-limit: invalid rule: ${bad.join(', ')}`);
  }
}

/** `T`, the time one token takes to refill, in whole milliseconds: `ceil(perMs / rate)`. */
export function intervalOf(rule: RateRule): number {
  return Math.ceil(rule.perMs / rule.rate);
}

/** What one key holds after a take: when its bucket is full again, on the limiter's clock. */
export interface GcraResult {
  readonly decision: RateDecision;
  /** The value to store, and when it expires. Absent for a refusal, which writes nothing. */
  readonly next: number | undefined;
}

/**
 * The generic cell rate algorithm. `stored` is when the key's bucket is full again, or `undefined` for a key that is absent or expired.
 * The Redis script does the same arithmetic. The parity tests hold the two to the same results.
 *
 * `T = ceil(perMs / rate)`, and `W = burst * T`. A take is allowed at `now` when `tat + T - W <= now`, where `tat = min(max(stored, now), now + W)`.
 * It stores `tat + T`. A refusal changes nothing, and says how long until the next take is allowed.
 *
 * A value this rule never writes, one above `now + W`, is read as `now + W`: an empty bucket. It comes from another clock, such as a primary that took
 * over after a failover, or from a key another writer set. The clamp keeps a refusal from lasting longer than the rule's window.
 */
export function gcra(
  stored: number | undefined,
  now: number,
  rule: RateRule,
): GcraResult {
  const interval = intervalOf(rule);
  const window = rule.burst * interval;
  const tat = Math.min(Math.max(stored ?? now, now), now + window);
  const next = tat + interval;
  const allowAt = next - window;
  if (now < allowAt) {
    return {
      decision: { ok: false, retryAfterMs: allowAt - now },
      next: undefined,
    };
  }
  return {
    decision: {
      ok: true,
      remaining: Math.floor((window - (next - now)) / interval),
    },
    next,
  };
}
