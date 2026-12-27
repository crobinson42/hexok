import {
  assertOneTimeCodeRules,
  type CheckRefusal,
  type IssuedOneTimeCode,
  type OneTimeCodeRules,
  OneTimeCodeSecrets,
  OneTimeCodes,
  type ResendRefusal,
  type ResentOneTimeCode,
} from '@hexok/auth';
import {
  type LifecycleState,
  type LogSink,
  openRedis,
  type RedisConnection,
  RedisLifecycle,
} from '@hexok/ioredis-lifecycle';
import { Adapter, fail, ok, type Result } from 'hexok';
import type { Redis } from 'ioredis';

type Clients = { readonly commands: Redis };

const ADAPTER = 'auth-one-time-codes';
const DEFAULT_KEY_PREFIX = 'hexok:one-time-code:';

// Every script starts with this. KEYS[1] is the challenge and KEYS[2] the subject's wrong codes.
// ARGV[1] is failures.max, or 0 for a link, which is never paused. ARGV[2] is failures.perMs.
// replicate_commands first: Redis 6.2 rejects a write after TIME in a script that replicates by its source.
const prelude = `
redis.replicate_commands()
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local maxFailures, perMs = tonumber(ARGV[1]), tonumber(ARGV[2])
local function paused()
  if maxFailures == 0 then return false end
  local recent = 0
  for _, at in ipairs(redis.call('LRANGE', KEYS[2], 0, -1)) do
    if tonumber(at) > now - perMs then recent = recent + 1 end
  end
  return recent >= maxFailures
end
`;

// ARGV[3] the subject, ARGV[4] the code hash, ARGV[5] the lifetime in ms.
const issueScript = `${prelude}
if paused() then return {'paused'} end
local lifetime = tonumber(ARGV[5])
local expiresAt = string.format('%d', now + lifetime)
redis.call('HSET', KEYS[1], 's', ARGV[3], 'h', ARGV[4], 't', 0, 'r', 0, 'a', string.format('%d', now), 'e', expiresAt)
redis.call('PEXPIRE', KEYS[1], lifetime)
return {'ok', expiresAt}
`;

// ARGV[3] the new code hash, ARGV[4] resend.max, ARGV[5] resend.waitMs.
const resendScript = `${prelude}
local fields = redis.call('HMGET', KEYS[1], 'r', 'a', 'e')
local resends, sentAt, expiresAt = tonumber(fields[1]), tonumber(fields[2]), tonumber(fields[3])
if not resends or not sentAt or not expiresAt or expiresAt <= now then return {'invalid'} end
if paused() then return {'paused'} end
if resends >= tonumber(ARGV[4]) then return {'no-sends-left'} end
if now - sentAt < tonumber(ARGV[5]) then return {'too-soon'} end
redis.call('HSET', KEYS[1], 'h', ARGV[3], 't', 0, 'r', resends + 1, 'a', string.format('%d', now))
return {'ok', fields[3]}
`;

// ARGV[3] the hash of the code given, ARGV[4] tries.
const checkScript = `${prelude}
local fields = redis.call('HMGET', KEYS[1], 'h', 't', 'e')
local hash, tries, expiresAt = fields[1], tonumber(fields[2]), tonumber(fields[3])
if not hash or not tries or not expiresAt or expiresAt <= now then return {'invalid'} end
if paused() then return {'paused'} end
if tries >= tonumber(ARGV[4]) then return {'no-tries-left'} end
if hash == ARGV[3] then
  redis.call('DEL', KEYS[1])
  return {'ok'}
end
redis.call('HINCRBY', KEYS[1], 't', 1)
if maxFailures > 0 then
  redis.call('RPUSH', KEYS[2], string.format('%d', now))
  redis.call('LTRIM', KEYS[2], -maxFailures, -1)
  redis.call('PEXPIRE', KEYS[2], perMs)
end
return {'wrong'}
`;

export interface RedisOneTimeCodesConfig {
  /** A Redis URL, ioredis options, or `{ url, options }`. The adapter opens its own client. */
  readonly redis: RedisConnection;
  /**
   * At least 32 characters, the same in every process. It keys every stored
   * hash. A new secret ends every live challenge and forgets every wrong code.
   */
  readonly secret: string;
  /** Default `hexok:one-time-code:`. */
  readonly keyPrefix?: string | undefined;
  readonly logger?: LogSink | undefined;
  /** Rejects `start()` when Redis is not ready in time. Unset, `start()` waits. */
  readonly startTimeoutMs?: number | undefined;
  /** The total time `stop()` may take. Default 5000. */
  readonly stopTimeoutMs?: number | undefined;
}

/**
 * One-time codes in Redis. One hash per challenge holds the subject, the code's
 * keyed hash, and the counts. One list per subject holds the times of its wrong
 * codes. Each call decides and writes in one script, on the Redis clock, so
 * racing calls cannot make more guesses than the rules allow.
 *
 * ```ts
 * const codes = new RedisOneTimeCodes({
 *   redis: process.env.REDIS_URL,
 *   secret: process.env.ONE_TIME_CODE_SECRET,
 * })
 * await codes.start()
 * ```
 */
export class RedisOneTimeCodes extends Adapter(OneTimeCodes) {
  readonly #redis: RedisConnection;
  readonly #secrets: OneTimeCodeSecrets;
  readonly #keyPrefix: string;
  readonly #lifecycle: RedisLifecycle<Clients>;

  constructor(config: RedisOneTimeCodesConfig) {
    super();
    this.#redis = config.redis;
    this.#secrets = new OneTimeCodeSecrets(config.secret);
    this.#keyPrefix = config.keyPrefix ?? DEFAULT_KEY_PREFIX;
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

  override start(): Promise<void> {
    return this.#lifecycle.start(() => ({ commands: openRedis(this.#redis) }));
  }

  override stop(): Promise<void> {
    return this.#lifecycle.stop();
  }

  override async issue(
    subject: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<IssuedOneTimeCode, 'paused'>> {
    assertOneTimeCodeRules(rules);
    const challenge = this.#secrets.newChallenge();
    const code = this.#secrets.newCode(rules);
    const id = this.#secrets.challengeId(challenge, rules);
    const reply = await this.#run('issue', issueScript, id, subject, rules, [
      subject,
      this.#secrets.codeHash(id, code),
      rules.lifetimeMs,
    ]);
    if (reply.status === 'paused') return fail('paused');
    if (reply.status !== 'ok') throw badReply();
    return ok({ challenge, code, expiresAt: reply.expiresAt() });
  }

  override async resend(
    challenge: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<ResentOneTimeCode, ResendRefusal>> {
    assertOneTimeCodeRules(rules);
    const id = this.#secrets.challengeId(challenge, rules);
    const subject = await this.#subjectOf('resend', id);
    if (subject === null) return fail('invalid');
    const code = this.#secrets.newCode(rules);
    const reply = await this.#run('resend', resendScript, id, subject, rules, [
      this.#secrets.codeHash(id, code),
      rules.resend.max,
      rules.resend.waitMs,
    ]);
    switch (reply.status) {
      case 'ok':
        return ok({ subject, code, expiresAt: reply.expiresAt() });
      case 'invalid':
      case 'paused':
      case 'no-sends-left':
      case 'too-soon':
        return fail(reply.status);
      default:
        throw badReply();
    }
  }

  override async check(
    challenge: string,
    code: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<{ readonly subject: string }, CheckRefusal>> {
    assertOneTimeCodeRules(rules);
    const id = this.#secrets.challengeId(challenge, rules);
    const subject = await this.#subjectOf('check', id);
    if (subject === null) return fail('invalid');
    const reply = await this.#run('check', checkScript, id, subject, rules, [
      this.#secrets.codeHash(id, code),
      rules.tries,
    ]);
    switch (reply.status) {
      case 'ok':
        return ok({ subject });
      case 'invalid':
      case 'paused':
      case 'no-tries-left':
      case 'wrong':
        return fail(reply.status);
      default:
        throw badReply();
    }
  }

  /**
   * The subject names the list of wrong codes, and a script must be given its
   * keys. A challenge's subject never changes, so reading it first is safe.
   */
  #subjectOf(operation: string, id: string): Promise<string | null> {
    return this.#lifecycle.run(operation, ({ commands }) =>
      commands.hget(this.#challengeKey(id), 's'),
    );
  }

  async #run(
    operation: string,
    script: string,
    id: string,
    subject: string,
    rules: OneTimeCodeRules,
    args: readonly (string | number)[],
  ): Promise<{ status: unknown; expiresAt: () => Date }> {
    const failures =
      rules.format === 'link' ? { max: 0, perMs: 0 } : rules.failures;
    const reply = await this.#lifecycle.run(operation, ({ commands }) =>
      commands.eval(
        script,
        2,
        this.#challengeKey(id),
        `${this.#keyPrefix}f:${this.#secrets.subjectId(subject, rules)}`,
        failures.max,
        failures.perMs,
        ...args,
      ),
    );
    const [status, expiresAt] = Array.isArray(reply) ? reply : [];
    return { status, expiresAt: () => new Date(Number(expiresAt)) };
  }

  #challengeKey(id: string): string {
    return `${this.#keyPrefix}c:${id}`;
  }
}

/** A reply no script makes. It carries nothing from the call. */
function badReply(): Error {
  return new Error(`${ADAPTER}: the script replied unexpectedly`);
}
