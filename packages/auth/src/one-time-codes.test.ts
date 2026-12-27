import { fail, ok } from 'hexok';
import { describe, expect, it } from 'vitest';
import { AuthError } from './errors.js';
import { MemoryOneTimeCodes } from './memory-one-time-codes.js';
import {
  assertOneTimeCodeRules,
  type LinkCodeRules,
  type TypedCodeRules,
} from './one-time-code-rules.js';
import { OneTimeCodeSecrets } from './one-time-code-secrets.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const secret = 'a-test-secret-of-at-least-32-characters';
const email = 'ada@example.com';

const typed: TypedCodeRules = {
  purpose: 'sign-in',
  format: { digits: 6 },
  lifetimeMs: 10 * MINUTE,
  tries: 5,
  resend: { waitMs: MINUTE, max: 3 },
  failures: { max: 10, perMs: DAY },
};
const link: LinkCodeRules = {
  purpose: 'sign-in',
  format: 'link',
  lifetimeMs: 10 * MINUTE,
  tries: 5,
  resend: { waitMs: MINUTE, max: 3 },
};

function setup() {
  let now = Date.UTC(2026, 0, 1);
  const codes = new MemoryOneTimeCodes({ secret, now: () => now });
  return {
    codes,
    advance(ms: number) {
      now += ms;
    },
    now: () => now,
    async issued(rules: TypedCodeRules | LinkCodeRules = typed) {
      const result = await codes.issue(email, rules);
      if (!result.ok) throw new Error(result.code);
      return result.value;
    },
  };
}

function wrong(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

describe('MemoryOneTimeCodes', () => {
  it('gives the subject for the right code, once', async () => {
    const { codes, issued, now } = setup();
    const { challenge, code, expiresAt } = await issued();
    expect(code).toMatch(/^\d{6}$/);
    expect(expiresAt.getTime()).toBe(now() + typed.lifetimeMs);
    expect(await codes.check(challenge, code, typed)).toEqual(
      ok({ subject: email }),
    );
    expect(await codes.check(challenge, code, typed)).toEqual(fail('invalid'));
  });

  it('accepts the right code on the last try and refuses it after', async () => {
    const { codes, issued } = setup();
    const first = await issued();
    const second = await issued();
    for (let i = 0; i < 4; i += 1) {
      expect(
        await codes.check(first.challenge, wrong(first.code), typed),
      ).toEqual(fail('wrong'));
    }
    expect((await codes.check(first.challenge, first.code, typed)).ok).toBe(
      true,
    );
    for (let i = 0; i < 5; i += 1) {
      await codes.check(second.challenge, wrong(second.code), typed);
    }
    expect(await codes.check(second.challenge, second.code, typed)).toEqual(
      fail('no-tries-left'),
    );
  });

  it('accepts a code a moment before the end and refuses it at the end', async () => {
    const { codes, issued, advance } = setup();
    const first = await issued();
    const second = await issued();
    advance(typed.lifetimeMs - 1);
    expect((await codes.check(first.challenge, first.code, typed)).ok).toBe(
      true,
    );
    advance(1);
    expect(await codes.check(second.challenge, second.code, typed)).toEqual(
      fail('invalid'),
    );
    expect(await codes.resend(second.challenge, typed)).toEqual(
      fail('invalid'),
    );
  });

  it('keeps earlier challenges working when the subject starts again', async () => {
    const { codes, issued } = setup();
    const first = await issued();
    await issued();
    expect((await codes.check(first.challenge, first.code, typed)).ok).toBe(
      true,
    );
  });

  it('refuses a challenge under another purpose or format', async () => {
    const { codes, issued } = setup();
    const { challenge, code } = await issued();
    for (const rules of [
      { ...typed, purpose: 'confirm-phone' },
      { ...typed, format: { digits: 8 } },
      link,
    ]) {
      expect(await codes.check(challenge, code, rules)).toEqual(
        fail('invalid'),
      );
      expect(await codes.resend(challenge, rules)).toEqual(fail('invalid'));
    }
  });

  it('resends a new code with new tries and the same end', async () => {
    const { codes, issued, advance } = setup();
    const first = await issued();
    for (let i = 0; i < 5; i += 1) {
      await codes.check(first.challenge, wrong(first.code), typed);
    }
    expect(await codes.resend(first.challenge, typed)).toEqual(
      fail('too-soon'),
    );
    advance(MINUTE);
    const again = await codes.resend(first.challenge, typed);
    if (!again.ok) throw new Error(again.code);
    expect(again.value.subject).toBe(email);
    expect(again.value.expiresAt).toEqual(first.expiresAt);
    // One in a million: the new code can equal the old one.
    if (again.value.code !== first.code) {
      expect(await codes.check(first.challenge, first.code, typed)).toEqual(
        fail('wrong'),
      );
    }
    expect(
      (await codes.check(first.challenge, again.value.code, typed)).ok,
    ).toBe(true);
  });

  it('refuses a resend past the cap', async () => {
    const { codes, issued, advance } = setup();
    const { challenge } = await issued();
    for (let i = 0; i < 3; i += 1) {
      advance(MINUTE);
      expect((await codes.resend(challenge, typed)).ok).toBe(true);
    }
    advance(MINUTE);
    expect(await codes.resend(challenge, typed)).toEqual(fail('no-sends-left'));
  });

  it('pauses typed codes for a subject after too many wrong ones, across challenges', async () => {
    const { codes, issued, advance } = setup();
    const open = await issued();
    for (let i = 0; i < 2; i += 1) {
      const { challenge, code } = await issued();
      for (let j = 0; j < 5; j += 1) {
        await codes.check(challenge, wrong(code), typed);
      }
    }
    expect(await codes.issue(email, typed)).toEqual(fail('paused'));
    expect(await codes.check(open.challenge, open.code, typed)).toEqual(
      fail('paused'),
    );
    expect(await codes.resend(open.challenge, typed)).toEqual(fail('paused'));
    expect((await codes.issue('bea@example.com', typed)).ok).toBe(true);
    expect((await codes.issue(email, { ...typed, purpose: 'other' })).ok).toBe(
      true,
    );
    advance(DAY - 1);
    expect(await codes.issue(email, typed)).toEqual(fail('paused'));
    advance(1);
    expect((await codes.issue(email, typed)).ok).toBe(true);
  });

  it('does not clear the wrong codes on a right one', async () => {
    const { codes, issued } = setup();
    const rules = { ...typed, failures: { max: 2, perMs: DAY } };
    for (let i = 0; i < 2; i += 1) {
      const { challenge, code } = await issued(rules);
      await codes.check(challenge, wrong(code), rules);
      if (i === 0) await codes.check(challenge, code, rules);
    }
    expect(await codes.issue(email, rules)).toEqual(fail('paused'));
  });

  it('lets a link through while typed codes are paused, and wrong links do not pause', async () => {
    const { codes, issued } = setup();
    const rules = { ...typed, failures: { max: 1, perMs: DAY } };
    const other = await issued(link);
    for (let i = 0; i < 5; i += 1) {
      await codes.check(other.challenge, 'nope', link);
    }
    const { challenge, code } = await issued(rules);
    await codes.check(challenge, wrong(code), rules);
    expect(await codes.issue(email, rules)).toEqual(fail('paused'));

    const sent = await issued(link);
    expect(sent.code).toHaveLength(43);
    expect(await codes.check(sent.challenge, sent.code, link)).toEqual(
      ok({ subject: email }),
    );
  });
});

describe('assertOneTimeCodeRules', () => {
  it('names every bad rule at once', () => {
    let caught: unknown;
    try {
      assertOneTimeCodeRules({
        purpose: ' ',
        format: { digits: 4 },
        lifetimeMs: 0,
        tries: 1.5,
        resend: { waitMs: -1, max: -1 },
        failures: { max: 1001, perMs: 0 },
      });
    } catch (error) {
      caught = error;
    }
    if (!AuthError.is(caught) || caught.code !== 'InvalidConfig') {
      throw new Error('expected InvalidConfig');
    }
    expect(caught.data.problems.map((each) => each.split(':')[0])).toEqual([
      'purpose',
      'lifetimeMs',
      'tries',
      'resend.waitMs',
      'resend.max',
      'format.digits',
      'failures.perMs',
      'failures.max',
    ]);
  });

  it('accepts no resends and no wait', () => {
    expect(() =>
      assertOneTimeCodeRules({ ...link, resend: { waitMs: 0, max: 0 } }),
    ).not.toThrow();
  });
});

describe('OneTimeCodeSecrets', () => {
  it('refuses a short secret without repeating it', () => {
    expect(() => new OneTimeCodeSecrets('short-one')).toThrow(
      /at least 32 characters/,
    );
    expect(() => new OneTimeCodeSecrets('short-one')).not.toThrow(/short-one/);
  });

  it('makes hashes that depend on the secret and keep their parts apart', () => {
    const a = new OneTimeCodeSecrets(secret);
    const b = new OneTimeCodeSecrets(`${secret}!`);
    expect(a.codeHash('id', '123456')).not.toBe(b.codeHash('id', '123456'));
    expect(a.codeHash('id1', '23456')).not.toBe(a.codeHash('id', '123456'));
  });

  it('keeps leading zeros', () => {
    const secrets = new OneTimeCodeSecrets(secret);
    for (let i = 0; i < 200; i += 1) {
      expect(secrets.newCode(typed)).toMatch(/^\d{6}$/);
    }
  });
});
