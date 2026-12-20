import { Adapter } from 'hexok';
import { RateLimiter } from './rate-limiter.js';
import {
  assertRateRule,
  gcra,
  type RateDecision,
  type RateRule,
} from './rule.js';

/** How many takes pass between sweeps of expired keys. */
const SWEEP_EVERY = 1000;

export interface MemoryRateLimiterConfig {
  /** Milliseconds. Default `Date.now`. Pass a fake to test a rule without waiting. */
  readonly now?: () => number;
}

/**
 * Keeps each key's state in the process, so it limits one process and loses its state on restart.
 * It does the same arithmetic as `@hexok/rate-limit-redis`. A key's entry is deleted when read after its bucket is full again, and every 1000 takes the limiter sweeps the rest.
 */
export class MemoryRateLimiter extends Adapter(RateLimiter) {
  readonly #now: () => number;
  /** Key to when its bucket is full again. */
  readonly #full = new Map<string, number>();
  #takes = 0;

  constructor(config: MemoryRateLimiterConfig = {}) {
    super();
    this.#now = config.now ?? Date.now;
  }

  /** How many keys it holds, expired ones that no read or sweep has deleted included. */
  get size(): number {
    return this.#full.size;
  }

  async take(key: string, rule: RateRule): Promise<RateDecision> {
    assertRateRule(rule);
    const now = this.#now();
    const { decision, next } = gcra(this.#read(key, now), now, rule);
    if (next !== undefined) {
      this.#full.set(key, next);
      this.#takes += 1;
      if (this.#takes >= SWEEP_EVERY) this.#sweep(now);
    }
    return decision;
  }

  async peek(key: string, rule: RateRule): Promise<RateDecision> {
    assertRateRule(rule);
    const now = this.#now();
    return gcra(this.#read(key, now), now, rule).decision;
  }

  /** When the key's bucket is full again, on the limiter's clock, or `undefined` for a key that holds nothing. For tests that compare adapters. */
  fullAt(key: string): number | undefined {
    return this.#read(key, this.#now());
  }

  async reset(key: string): Promise<void> {
    this.#full.delete(key);
  }

  /** The stored time, or `undefined` once the bucket is full again, as Redis expires the key. */
  #read(key: string, now: number): number | undefined {
    const stored = this.#full.get(key);
    if (stored === undefined) return undefined;
    if (stored <= now) {
      this.#full.delete(key);
      return undefined;
    }
    return stored;
  }

  #sweep(now: number): void {
    this.#takes = 0;
    for (const [key, full] of this.#full) {
      if (full <= now) this.#full.delete(key);
    }
  }
}
