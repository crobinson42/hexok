import { randomBytes } from 'node:crypto';
import {
  Adapter,
  fail,
  ok,
  type Result,
  type StandardSchemaV1,
  validate,
  validationError,
} from 'hexok';
import { assertSessionConfig, type SessionConfig } from './config.js';
import { type OpenedSession, SessionStore } from './sessions.js';

type Entry = {
  /** The identity's JSON form. Every `resolve` parses it again. */
  readonly json: string;
  readonly absoluteEnd: number;
  idleUntil: number;
};

/**
 * Sessions in this process's memory, with the same two clocks as a shared
 * store. A restart ends every session, and another process cannot see them.
 * Use it in tests and in single-process development only.
 *
 * A record vanishes at the earlier of its idle and absolute ends, the way a
 * Redis key with a TTL does, so `resolve` reports both as `ended`.
 *
 * Like the Redis store, it keeps an identity as JSON. When you pass an
 * `identity` schema, `open` checks the identity you pass and then its JSON
 * form, which are the two checks `RedisSessionStore` makes at `open` and at
 * read. A refusal throws what `RedisSessionStore` throws: `VALIDATION` with
 * the issues. An
 * identity that does not survive JSON fails there, in a test, and not in
 * production. A `Date` becomes a string, a `bigint` throws, and a `Map` becomes
 * `{}`. Each `resolve` returns a new object, so a caller cannot change the
 * stored identity. With a schema it is the schema's output, transforms
 * included.
 *
 * ```ts
 * const store = new MemorySessionStore({
 *   identity: z.object({ organizationId: z.string(), userId: z.string() }),
 *   idleSeconds: 3600,
 *   absoluteSeconds: 86400,
 * })
 * ```
 */
export class MemorySessionStore<I> extends Adapter(SessionStore)<I> {
  readonly #sessions = new Map<string, Entry>();
  readonly #identity: StandardSchemaV1<unknown, I> | undefined;
  readonly #idleMs: number;
  readonly #absoluteMs: number;
  readonly #now: () => number;

  constructor(
    config: SessionConfig & {
      /**
       * The identity a session holds, as its JSON form. It checks every
       * identity on `open`, as `RedisSessionStoreConfig.identity` does. It
       * types the store. Without it, the store takes the type argument `I`.
       */
      readonly identity?: StandardSchemaV1<unknown, I>;
      /** Milliseconds since the epoch. Tests pass a fake clock. */
      readonly now?: () => number;
    },
  ) {
    super();
    assertSessionConfig(config);
    this.#identity = config.identity;
    this.#idleMs = config.idleSeconds * 1000;
    this.#absoluteMs = config.absoluteSeconds * 1000;
    this.#now = config.now ?? Date.now;
  }

  override async open(identity: I): Promise<OpenedSession> {
    // The two checks Redis makes: the live object at `open`, and its JSON form at every read. This store makes both at `open`.
    if (this.#identity !== undefined) this.#check(this.#identity, identity);
    const json: string | undefined = JSON.stringify(identity);
    if (json === undefined) {
      throw new TypeError('auth-session: the identity has no JSON form');
    }
    if (this.#identity !== undefined) {
      this.#check(this.#identity, JSON.parse(json));
    }
    const id = randomBytes(32).toString('base64url');
    const now = this.#now();
    const absoluteEnd = now + this.#absoluteMs;
    this.#sessions.set(id, {
      json,
      absoluteEnd,
      idleUntil: Math.min(now + this.#idleMs, absoluteEnd),
    });
    return { id, expiresAt: new Date(absoluteEnd) };
  }

  override async resolve(id: string): Promise<Result<I, 'ended' | 'expired'>> {
    const entry = this.#sessions.get(id);
    if (entry === undefined) return fail('ended');
    const now = this.#now();
    if (now >= entry.idleUntil) {
      this.#sessions.delete(id);
      return fail('ended');
    }
    const identity = this.#read(entry.json);
    if (!identity.ok) {
      this.#sessions.delete(id);
      return fail('ended');
    }
    entry.idleUntil = Math.min(now + this.#idleMs, entry.absoluteEnd);
    return ok(identity.value);
  }

  override async close(id: string): Promise<void> {
    this.#sessions.delete(id);
  }

  #check(schema: StandardSchemaV1<unknown, I>, value: unknown): void {
    const checked = validate(schema, value);
    if (!checked.ok) {
      throw validationError(
        'auth-session: the identity does not match its schema',
        checked.issues,
      );
    }
  }

  /** A new object on every call, so a caller never holds the stored one. */
  #read(json: string): Result<I, 'VALIDATION'> {
    const value: unknown = JSON.parse(json);
    if (this.#identity === undefined) return ok(value as I);
    return validate(this.#identity, value);
  }
}
