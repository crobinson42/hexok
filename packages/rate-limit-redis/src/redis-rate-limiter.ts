import {
  type LifecycleState,
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
} from '@hexok/ioredis-lifecycle';
import {
  assertRateRule,
  type RateDecision,
  RateLimitError,
  RateLimiter,
  type RateRule,
} from '@hexok/rate-limit';
import { Adapter } from 'hexok';
import type { Redis } from 'ioredis';
import { takeScript } from './script.js';

export interface RedisRateLimiterConfig {
  readonly redis: RedisConnection;
  /** Default `hexok:rate-limit:`. It is put before the key as it is, with no separator added or escaping done. */
  readonly keyPrefix?: string;
  /** How long a command may take before the call rejects with `Unavailable`. Default 1000. */
  readonly commandTimeoutMs?: number;
  /** Rejects `start()` when Redis is not ready in time. Unset, `start()` waits for Redis. */
  readonly startTimeoutMs?: number;
  /** The total time `stop()` may take. Default 5000. */
  readonly stopTimeoutMs?: number;
  /** Receives connection events. It never receives a key. */
  readonly logger?: LogSink;
}

type Clients = { readonly commands: Redis };

const ADAPTER = 'rate-limit';

/**
 * A reply with a bad shape, from a script that ran. It carries no key.
 * `RateLimitError.Unavailable` wraps it, like every other failure of a call.
 */
function badReply(): Error {
  return new Error('rate-limit: the script replied unexpectedly');
}

export class RedisRateLimiter extends Adapter(RateLimiter) {
  readonly #redis: RedisConnection;
  readonly #keyPrefix: string;
  readonly #commandTimeoutMs: number;
  readonly #lifecycle: RedisLifecycle<Clients>;

  constructor(config: RedisRateLimiterConfig) {
    super();
    this.#redis = config.redis;
    this.#keyPrefix = config.keyPrefix ?? 'hexok:rate-limit:';
    this.#commandTimeoutMs = config.commandTimeoutMs ?? 1000;
    if (
      !Number.isSafeInteger(this.#commandTimeoutMs) ||
      this.#commandTimeoutMs < 1
    ) {
      throw new RangeError(
        'rate-limit: commandTimeoutMs must be a positive integer',
      );
    }
    this.#lifecycle = new RedisLifecycle({
      adapter: ADAPTER,
      stopTimeoutMs: config.stopTimeoutMs ?? 5000,
      startTimeoutMs: config.startTimeoutMs,
      logger: config.logger,
    });
  }

  /** `ready` from `start()` until `stop()`, even while Redis is down. Use it to gate traffic, not as a Redis health check. */
  get state(): LifecycleState {
    return this.#lifecycle.state;
  }

  /**
   * A limiter sits on the request path, so no call waits longer than `commandTimeoutMs`. ioredis starts that timer when the command is
   * sent, so it covers a command that waits in the offline queue while the client reconnects, and a write that Redis refused with
   * READONLY and ioredis sends again. `maxRetriesPerRequest: 1` makes ioredis reject the queued commands after a second failed
   * reconnect, so a long outage does not pile them up.
   */
  override start(): Promise<void> {
    return this.#lifecycle.start(() => ({
      commands: openRedis(this.#redis, {
        maxRetriesPerRequest: 1,
        commandTimeout: this.#commandTimeoutMs,
      }),
    }));
  }

  override stop(): Promise<void> {
    return this.#lifecycle.stop();
  }

  take(key: string, rule: RateRule): Promise<RateDecision> {
    return this.#decide('take', key, rule);
  }

  peek(key: string, rule: RateRule): Promise<RateDecision> {
    return this.#decide('peek', key, rule);
  }

  async reset(key: string): Promise<void> {
    try {
      await this.#lifecycle.run('reset', ({ commands }) =>
        commands.del(this.#keyPrefix + key),
      );
    } catch (error) {
      throw unavailable(error);
    }
  }

  async #decide(
    mode: 'take' | 'peek',
    key: string,
    rule: RateRule,
  ): Promise<RateDecision> {
    assertRateRule(rule);
    const interval = Math.ceil(rule.perMs / rule.rate);
    let reply: unknown;
    try {
      reply = await this.#lifecycle.run(mode, ({ commands }) =>
        commands.eval(
          takeScript,
          1,
          this.#keyPrefix + key,
          mode,
          interval,
          rule.burst,
        ),
      );
    } catch (error) {
      throw unavailable(error);
    }
    try {
      return decisionOf(reply);
    } catch (error) {
      throw unavailable(error);
    }
  }
}

function decisionOf(reply: unknown): RateDecision {
  if (!Array.isArray(reply) || reply.length !== 2) throw badReply();
  const [verdict, value] = reply as unknown[];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw badReply();
  }
  if (verdict === 1) return { ok: true, remaining: value };
  if (verdict === 0) return { ok: false, retryAfterMs: value };
  throw badReply();
}

/**
 * `Unavailable`, with what went wrong as `cause`. The lifecycle redacts a Redis error's command arguments, so the key is not in it.
 * The limiter logs nothing for a failed call: the caller gets the error and decides.
 */
function unavailable(cause: unknown): Error {
  return Object.defineProperty(RateLimitError.Unavailable(), 'cause', {
    value: cause,
    enumerable: false,
    configurable: true,
    writable: true,
  });
}
