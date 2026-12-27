import { randomUUID } from 'node:crypto';
import {
  type LinkCodeRules,
  MemoryOneTimeCodes,
  type OneTimeCodes,
  type TypedCodeRules,
} from '@hexok/auth';
import {
  describeRedisLifecycle,
  documentedAclRules,
  withAclUser,
} from '@hexok/test-redis';
import { fail, ok } from 'hexok';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { RedisOneTimeCodes } from './redis-one-time-codes.js';

if (process.env.CI && !process.env.REDIS_URL) {
  throw new Error('REDIS_URL is required when CI is set');
}

const targets = [
  ['REDIS_URL', process.env.REDIS_URL],
  ['REDIS62_URL', process.env.REDIS62_URL],
] as const;

const secret = 'a-test-secret-of-at-least-32-characters';
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const typed: TypedCodeRules = {
  purpose: 'sign-in',
  format: { digits: 6 },
  lifetimeMs: 60_000,
  tries: 5,
  resend: { waitMs: 0, max: 3 },
  failures: { max: 10, perMs: 60_000 },
};
const link: LinkCodeRules = {
  purpose: 'sign-in',
  format: 'link',
  lifetimeMs: 60_000,
  tries: 5,
  resend: { waitMs: 0, max: 3 },
};

function wrong(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function issued(
  codes: OneTimeCodes,
  subject: string,
  rules: TypedCodeRules | LinkCodeRules = typed,
) {
  const result = await codes.issue(subject, rules);
  if (!result.ok) throw new Error(result.code);
  return result.value;
}

describeRedisLifecycle('RedisOneTimeCodes', ({ redis, stopTimeoutMs }) => {
  const codes = new RedisOneTimeCodes({
    redis,
    stopTimeoutMs,
    secret,
    keyPrefix: `hexok:one-time-code:it:${randomUUID()}:`,
  });
  return {
    start: () => codes.start(),
    stop: () => codes.stop(),
    operate: () => codes.check('missing', '000000', typed),
  };
});

describe.each(targets)('RedisOneTimeCodes on %s', (_name, url) => {
  const adapters: RedisOneTimeCodes[] = [];
  const admins: { redis: Redis; keyPrefix: string }[] = [];

  afterEach(async () => {
    await Promise.all(adapters.splice(0).map((codes) => codes.stop()));
    for (const { redis, keyPrefix } of admins.splice(0)) {
      const keys = await redis.keys(`${keyPrefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    }
  });

  async function started() {
    const keyPrefix = `hexok:one-time-code:it:${randomUUID()}:`;
    const codes = new RedisOneTimeCodes({
      redis: url ?? '',
      secret,
      keyPrefix,
      logger: quiet,
    });
    adapters.push(codes);
    await codes.start();
    const redis = new Redis(url ?? '');
    admins.push({ redis, keyPrefix });
    return { codes, redis, keyPrefix };
  }

  it.skipIf(!url)(
    'gives the subject to exactly one of 20 racing right codes',
    async () => {
      const { codes } = await started();
      const { challenge, code } = await issued(codes, 'ada');
      const results = await Promise.all(
        Array.from({ length: 20 }, () => codes.check(challenge, code, typed)),
      );
      expect(results.filter((result) => result.ok)).toEqual([
        ok({ subject: 'ada' }),
      ]);
      expect(
        results.filter((result) => !result.ok && result.code === 'invalid'),
      ).toHaveLength(19);
    },
  );

  it.skipIf(!url)(
    'compares at most `tries` codes however many wrong ones race',
    async () => {
      const { codes } = await started();
      const { challenge, code } = await issued(codes, 'ada');
      const results = await Promise.all(
        Array.from({ length: 30 }, () =>
          codes.check(challenge, wrong(code), typed),
        ),
      );
      const refusals = results.map((result) =>
        result.ok ? 'ok' : result.code,
      );
      expect(refusals.filter((each) => each === 'wrong')).toHaveLength(5);
      expect(refusals.filter((each) => each === 'no-tries-left')).toHaveLength(
        25,
      );
    },
  );

  it.skipIf(!url)(
    'compares at most `failures.max` codes for a subject when challenges race',
    async () => {
      const { codes } = await started();
      const open = await Promise.all(
        Array.from({ length: 6 }, () => issued(codes, 'ada')),
      );
      const results = await Promise.all(
        open.flatMap(({ challenge, code }) =>
          Array.from({ length: 5 }, () =>
            codes.check(challenge, wrong(code), typed),
          ),
        ),
      );
      const refusals = results.map((result) =>
        result.ok ? 'ok' : result.code,
      );
      expect(refusals.filter((each) => each === 'wrong')).toHaveLength(10);
      expect(refusals.filter((each) => each === 'paused')).toHaveLength(20);
    },
  );

  it.skipIf(!url)('lets one of two racing resends through', async () => {
    const { codes } = await started();
    const rules = { ...typed, resend: { waitMs: 300, max: 3 } };
    const { challenge } = await issued(codes, 'ada', rules);
    await sleep(350);
    const results = await Promise.all([
      codes.resend(challenge, rules),
      codes.resend(challenge, rules),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual(fail('too-soon'));
  });

  it.skipIf(!url)(
    'stores no code, challenge, or secret, names no subject in a key, and expires every key',
    async () => {
      const { codes, redis, keyPrefix } = await started();
      const { challenge, code } = await issued(codes, 'ada@example.com');
      await codes.check(challenge, wrong(code), typed);
      const keys = await redis.keys(`${keyPrefix}*`);
      expect(keys).toHaveLength(2);
      expect(keys.join()).not.toContain('ada@example.com');
      const record = keys.find((key) => key.startsWith(`${keyPrefix}c:`));
      const fields = await redis.hgetall(record ?? '');
      expect(fields).toMatchObject({ s: 'ada@example.com', t: '1', r: '0' });
      const { h, a: _sentAt, e: _expiresAt, ...rest } = fields;
      expect(h).toHaveLength(43);
      const stored = JSON.stringify([keys, h, rest]);
      for (const hidden of [challenge, code, secret]) {
        expect(stored).not.toContain(hidden);
      }
      for (const key of keys) {
        const ttl = await redis.pttl(key);
        expect(ttl).toBeGreaterThan(50_000);
        expect(ttl).toBeLessThanOrEqual(60_000);
      }
    },
  );

  it.skipIf(!url)(
    'ends a challenge at its lifetime, and a resend does not extend it',
    async () => {
      const { codes } = await started();
      const rules = { ...typed, lifetimeMs: 600 };
      const first = await issued(codes, 'ada', rules);
      await sleep(300);
      const again = await codes.resend(first.challenge, rules);
      if (!again.ok) throw new Error(again.code);
      expect(again.value.expiresAt).toEqual(first.expiresAt);
      await sleep(400);
      expect(
        await codes.check(first.challenge, again.value.code, rules),
      ).toEqual(fail('invalid'));
    },
  );

  it.skipIf(!url)(
    'ends a pause when the wrong codes are old enough',
    async () => {
      const { codes } = await started();
      const rules = { ...typed, failures: { max: 2, perMs: 500 } };
      const { challenge, code } = await issued(codes, 'ada', rules);
      await codes.check(challenge, wrong(code), rules);
      await codes.check(challenge, wrong(code), rules);
      expect(await codes.issue('ada', rules)).toEqual(fail('paused'));
      expect((await codes.issue('ada', link)).ok).toBe(true);
      await sleep(550);
      expect(await codes.check(challenge, code, rules)).toEqual(
        ok({ subject: 'ada' }),
      );
    },
  );

  it.skipIf(!url)(
    'answers a random run of calls as the memory adapter does',
    async () => {
      const { codes } = await started();
      const memory = new MemoryOneTimeCodes({ secret });
      const rules = [
        { ...typed, tries: 2, resend: { waitMs: 0, max: 1 } },
        { ...typed, tries: 3, failures: { max: 4, perMs: 60_000 } },
        { ...link, tries: 2 },
      ];
      // A fixed linear congruential sequence, so a failure repeats.
      let seed = 42;
      const pick = (size: number) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return Math.floor((seed / 2_147_483_648) * size);
      };
      type Live = { challenge: string; code: string };
      const open: { redis: Live; memory: Live; rule: number }[] = [];
      const seen = new Set<string>();
      const same = (
        a: { ok: boolean; code?: string },
        b: { ok: boolean; code?: string },
      ) => {
        const outcome = a.ok ? 'ok' : a.code;
        expect(outcome).toBe(b.ok ? 'ok' : b.code);
        seen.add(String(outcome));
      };
      for (let step = 0; step < 400; step += 1) {
        const action = pick(6);
        const target = open[pick(Math.max(open.length, 1))];
        if (action === 0 || target === undefined) {
          const rule = pick(rules.length);
          const subject = `subject-${pick(8)}`;
          const chosen = rules[rule];
          if (chosen === undefined) throw new Error('no rule');
          const a = await codes.issue(subject, chosen);
          const b = await memory.issue(subject, chosen);
          same(a, b);
          if (a.ok && b.ok) {
            open.push({ redis: a.value, memory: b.value, rule });
          }
          continue;
        }
        const chosen = rules[target.rule];
        if (chosen === undefined) throw new Error('no rule');
        if (action === 1) {
          const a = await codes.resend(target.redis.challenge, chosen);
          const b = await memory.resend(target.memory.challenge, chosen);
          same(a, b);
          if (a.ok && b.ok) {
            expect(a.value.subject).toBe(b.value.subject);
            target.redis = { ...target.redis, code: a.value.code };
            target.memory = { ...target.memory, code: b.value.code };
          }
          continue;
        }
        const right = action === 2;
        const a = await codes.check(
          target.redis.challenge,
          right ? target.redis.code : wrong(target.redis.code),
          chosen,
        );
        const b = await memory.check(
          target.memory.challenge,
          right ? target.memory.code : wrong(target.memory.code),
          chosen,
        );
        same(a, b);
      }
      expect([...seen].sort()).toEqual([
        'invalid',
        'no-sends-left',
        'no-tries-left',
        'ok',
        'paused',
        'wrong',
      ]);
    },
  );
});

describe.skipIf(!process.env.REDIS_URL)('RedisOneTimeCodes ACL', () => {
  it('works as the least-privilege ACL user in the README', async () => {
    const rules = await documentedAclRules(
      new URL('../README.md', import.meta.url),
      'hexok-one-time-code',
    );
    const prefixed = rules.map((rule) =>
      rule === '~hexok:one-time-code:*' ? '~hexok:one-time-code:acl:*' : rule,
    );
    await withAclUser(process.env.REDIS_URL ?? '', prefixed, async (user) => {
      const codes = new RedisOneTimeCodes({
        redis: user.url,
        secret,
        keyPrefix: `hexok:one-time-code:acl:${randomUUID()}:`,
      });
      await codes.start();
      try {
        const { challenge, code } = await issued(codes, 'ada');
        await codes.check(challenge, wrong(code), typed);
        const again = await codes.resend(challenge, typed);
        if (!again.ok) throw new Error(again.code);
        expect(await codes.check(challenge, again.value.code, typed)).toEqual(
          ok({ subject: 'ada' }),
        );
      } finally {
        await codes.stop();
      }
      expect(await user.refusals()).toEqual([]);
    });
  });
});
