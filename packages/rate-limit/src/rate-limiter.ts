import { Errors, Port } from 'hexok';
import type { RateDecision, RateRule } from './rule.js';

export class RateLimitError extends Errors('rate-limit', {
  Unavailable: { message: 'The rate limit could not be checked' },
}) {}

/**
 * Counts takes per key with a token bucket. A refusal says how long to wait. An adapter that cannot reach its store rejects with `RateLimitError.Unavailable`.
 * The caller decides what that means: let the request through, or refuse it.
 */
export abstract class RateLimiter extends Port('RateLimiter') {
  /** Spends one token from the key's bucket, when it has one. A refusal changes nothing. */
  abstract take(key: string, rule: RateRule): Promise<RateDecision>;
  /** What `take` would decide, and writes nothing. */
  abstract peek(key: string, rule: RateRule): Promise<RateDecision>;
  /** Fills the key's bucket again. A key that holds nothing is left as it is. */
  abstract reset(key: string): Promise<void>;
}
