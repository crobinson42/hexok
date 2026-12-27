import { Adapter, fail, ok, type Result } from 'hexok';
import {
  assertOneTimeCodeRules,
  type OneTimeCodeRules,
} from './one-time-code-rules.js';
import { OneTimeCodeSecrets } from './one-time-code-secrets.js';
import {
  type CheckRefusal,
  type IssuedOneTimeCode,
  OneTimeCodes,
  type ResendRefusal,
  type ResentOneTimeCode,
} from './one-time-codes.js';

type Entry = {
  readonly subject: string;
  readonly expiresAt: number;
  codeHash: string;
  tries: number;
  resends: number;
  sentAt: number;
};

/**
 * One-time codes in this process's memory, with the same rules as
 * `RedisOneTimeCodes`. A restart ends every challenge and forgets every wrong
 * code, and another process cannot see them. Use it in tests and in
 * single-process development only.
 *
 * ```ts
 * const codes = new MemoryOneTimeCodes({ secret: 'test-secret-of-32-characters-or-more' })
 * ```
 */
export class MemoryOneTimeCodes extends Adapter(OneTimeCodes) {
  readonly #challenges = new Map<string, Entry>();
  /** Subject id to the times of its wrong codes, oldest first. */
  readonly #failures = new Map<string, number[]>();
  readonly #secrets: OneTimeCodeSecrets;
  readonly #now: () => number;

  constructor(config: {
    /** At least 32 characters. It keys every stored hash. */
    readonly secret: string;
    /** Milliseconds since the epoch. Tests pass a fake clock. */
    readonly now?: () => number;
  }) {
    super();
    this.#secrets = new OneTimeCodeSecrets(config.secret);
    this.#now = config.now ?? Date.now;
  }

  override async issue(
    subject: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<IssuedOneTimeCode, 'paused'>> {
    assertOneTimeCodeRules(rules);
    const now = this.#now();
    if (this.#isPaused(subject, rules, now)) return fail('paused');
    this.#sweep(now);
    const challenge = this.#secrets.newChallenge();
    const code = this.#secrets.newCode(rules);
    const id = this.#secrets.challengeId(challenge, rules);
    const expiresAt = now + rules.lifetimeMs;
    this.#challenges.set(id, {
      subject,
      expiresAt,
      codeHash: this.#secrets.codeHash(id, code),
      tries: 0,
      resends: 0,
      sentAt: now,
    });
    return ok({ challenge, code, expiresAt: new Date(expiresAt) });
  }

  override async resend(
    challenge: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<ResentOneTimeCode, ResendRefusal>> {
    assertOneTimeCodeRules(rules);
    const now = this.#now();
    const id = this.#secrets.challengeId(challenge, rules);
    const entry = this.#live(id, now);
    if (entry === undefined) return fail('invalid');
    if (this.#isPaused(entry.subject, rules, now)) return fail('paused');
    if (entry.resends >= rules.resend.max) return fail('no-sends-left');
    if (now - entry.sentAt < rules.resend.waitMs) return fail('too-soon');
    const code = this.#secrets.newCode(rules);
    entry.codeHash = this.#secrets.codeHash(id, code);
    entry.tries = 0;
    entry.resends += 1;
    entry.sentAt = now;
    return ok({
      subject: entry.subject,
      code,
      expiresAt: new Date(entry.expiresAt),
    });
  }

  override async check(
    challenge: string,
    code: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<{ readonly subject: string }, CheckRefusal>> {
    assertOneTimeCodeRules(rules);
    const now = this.#now();
    const id = this.#secrets.challengeId(challenge, rules);
    const entry = this.#live(id, now);
    if (entry === undefined) return fail('invalid');
    if (this.#isPaused(entry.subject, rules, now)) return fail('paused');
    if (entry.tries >= rules.tries) return fail('no-tries-left');
    entry.tries += 1;
    if (this.#secrets.codeHash(id, code) !== entry.codeHash) {
      this.#recordFailure(entry.subject, rules, now);
      return fail('wrong');
    }
    this.#challenges.delete(id);
    return ok({ subject: entry.subject });
  }

  #live(id: string, now: number): Entry | undefined {
    const entry = this.#challenges.get(id);
    return entry !== undefined && now < entry.expiresAt ? entry : undefined;
  }

  #isPaused(subject: string, rules: OneTimeCodeRules, now: number): boolean {
    if (rules.format === 'link') return false;
    const { max, perMs } = rules.failures;
    const times = this.#failures.get(this.#secrets.subjectId(subject, rules));
    if (times === undefined) return false;
    return times.filter((time) => time > now - perMs).length >= max;
  }

  #recordFailure(subject: string, rules: OneTimeCodeRules, now: number): void {
    if (rules.format === 'link') return;
    const id = this.#secrets.subjectId(subject, rules);
    const times = [...(this.#failures.get(id) ?? []), now];
    this.#failures.set(id, times.slice(-rules.failures.max));
  }

  /** Drops ended challenges, so a long-lived process does not keep them. */
  #sweep(now: number): void {
    for (const [id, entry] of this.#challenges) {
      if (entry.expiresAt <= now) this.#challenges.delete(id);
    }
  }
}
