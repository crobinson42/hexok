import { Adapter, fail, ok, type Result, type StandardSchemaV1 } from 'hexok';
import { describe, expect, it } from 'vitest';
import { MemorySessionStore } from './memory-session-store.js';
import { OpaqueSessionToken } from './opaque-session-token.js';
import { Sessions, SessionToken } from './sessions.js';

type Actor = { readonly organizationId: string; readonly userId: string };
const ada: Actor = { organizationId: 'org_1', userId: 'usr_ada' };

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(seconds: number) {
      now += seconds * 1000;
    },
  };
}

function setup(lifetimes = { idleSeconds: 60, absoluteSeconds: 600 }) {
  const time = clock();
  const store = new MemorySessionStore<Actor>({ ...lifetimes, now: time.now });
  const sessions = new Sessions({ store, token: new OpaqueSessionToken() });
  return { time, store, sessions };
}

describe('Sessions', () => {
  it('authenticates the identity a session was opened for', async () => {
    const { sessions } = setup();
    const token = await sessions.open(ada);
    expect(await sessions.authenticate(token)).toEqual(ok(ada));
  });

  it('opens a new session id on every open', async () => {
    const { sessions } = setup();
    const first = await sessions.open(ada);
    const second = await sessions.open(ada);
    expect(first).not.toBe(second);
  });

  it('refuses no credential as missing', async () => {
    const { sessions } = setup();
    expect(await sessions.authenticate(undefined)).toEqual(fail('missing'));
    expect(await sessions.authenticate('')).toEqual(fail('missing'));
  });

  it('refuses a token that names no session as ended', async () => {
    const { sessions } = setup();
    expect(await sessions.authenticate('not-a-session')).toEqual(fail('ended'));
  });

  it('ends the session the credential names on close', async () => {
    const { sessions } = setup();
    const token = await sessions.open(ada);
    const other = await sessions.open(ada);
    await sessions.close(token);
    expect(await sessions.authenticate(token)).toEqual(fail('ended'));
    expect(await sessions.authenticate(other)).toEqual(ok(ada));
  });

  it('treats closing a missing or unreadable credential as already closed', async () => {
    const { sessions } = setup();
    await expect(sessions.close(undefined)).resolves.toBeUndefined();
    await expect(sessions.close('')).resolves.toBeUndefined();
    await expect(sessions.close('x'.repeat(1000))).resolves.toBeUndefined();
  });

  it('passes the token refusal through without asking the store', async () => {
    class ExpiredToken extends Adapter(SessionToken) {
      override async issue(id: string): Promise<string> {
        return id;
      }
      override async read(): Promise<Result<string, 'invalid' | 'expired'>> {
        return fail('expired');
      }
    }
    const store = new MemorySessionStore<Actor>({
      idleSeconds: 60,
      absoluteSeconds: 600,
    });
    const sessions = new Sessions({ store, token: new ExpiredToken() });
    const token = await sessions.open(ada);
    expect(await sessions.authenticate(token)).toEqual(fail('expired'));
  });

  it('hands the store absolute end to the token', async () => {
    const issued: Date[] = [];
    class Recording extends Adapter(SessionToken) {
      override async issue(id: string, expiresAt: Date): Promise<string> {
        issued.push(expiresAt);
        return id;
      }
      override async read(
        token: string,
      ): Promise<Result<string, 'invalid' | 'expired'>> {
        return ok(token);
      }
    }
    const time = clock(5_000);
    const store = new MemorySessionStore<Actor>({
      idleSeconds: 60,
      absoluteSeconds: 600,
      now: time.now,
    });
    await new Sessions({ store, token: new Recording() }).open(ada);
    expect(issued).toEqual([new Date(5_000 + 600_000)]);
  });
});

describe('MemorySessionStore', () => {
  it('ends a session left idle', async () => {
    const { time, sessions } = setup();
    const token = await sessions.open(ada);
    time.advance(60);
    expect(await sessions.authenticate(token)).toEqual(fail('ended'));
  });

  it('slides the idle window on every resolve', async () => {
    const { time, sessions } = setup();
    const token = await sessions.open(ada);
    for (let i = 0; i < 5; i++) {
      time.advance(59);
      expect(await sessions.authenticate(token)).toEqual(ok(ada));
    }
  });

  it('never slides past the absolute end', async () => {
    const { time, sessions } = setup({ idleSeconds: 60, absoluteSeconds: 100 });
    const token = await sessions.open(ada);
    time.advance(50);
    expect(await sessions.authenticate(token)).toEqual(ok(ada));
    time.advance(49);
    expect(await sessions.authenticate(token)).toEqual(ok(ada));
    time.advance(1);
    expect(await sessions.authenticate(token)).toEqual(fail('ended'));
  });

  it('refuses lifetimes that cannot work', () => {
    expect(
      () => new MemorySessionStore({ idleSeconds: 0, absoluteSeconds: 10 }),
    ).toThrow(/idleSeconds/);
    expect(
      () => new MemorySessionStore({ idleSeconds: 20, absoluteSeconds: 10 }),
    ).toThrow(/greater than absoluteSeconds/);
    expect(
      () => new MemorySessionStore({ idleSeconds: 1.5, absoluteSeconds: 10 }),
    ).toThrow(/whole number/);
  });
});

/** A Standard Schema from a check. It returns the value, or the issue messages. */
function schemaOf<Out>(
  check: (value: unknown) => { value: Out } | { issues: string[] },
): StandardSchemaV1<unknown, Out> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value) => {
        const result = check(value);
        if ('issues' in result) {
          return { issues: result.issues.map((message) => ({ message })) };
        }
        return { value: result.value };
      },
    },
  };
}

const actorSchema = schemaOf<Actor>((value) => {
  const actor = value as Partial<Actor> | null;
  if (
    typeof actor?.organizationId === 'string' &&
    typeof actor.userId === 'string'
  ) {
    return {
      value: { organizationId: actor.organizationId, userId: actor.userId },
    };
  }
  return { issues: ['organizationId and userId are strings'] };
});

describe('MemorySessionStore identity', () => {
  const lifetimes = { idleSeconds: 60, absoluteSeconds: 600 };

  it('refuses an identity its schema refuses, as RedisSessionStore does', async () => {
    const store = new MemorySessionStore({
      ...lifetimes,
      identity: actorSchema,
    });
    const refused = await store
      .open({ organizationId: 'org_1' } as never)
      .catch((error) => error);
    expect(refused).toMatchObject({
      code: 'VALIDATION',
      message: 'auth-session: the identity does not match its schema',
      data: { issues: [{ message: 'organizationId and userId are strings' }] },
    });
  });

  it('refuses a schema that accepts a Date, because the JSON form holds a string', async () => {
    const when = schemaOf<{ at: Date }>((value) => {
      const at = (value as { at?: unknown }).at;
      return at instanceof Date
        ? { value: { at } }
        : { issues: ['at is a Date'] };
    });
    const store = new MemorySessionStore({ ...lifetimes, identity: when });
    await expect(store.open({ at: new Date(0) })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('refuses an identity the live check refuses, even when its JSON form would pass', async () => {
    // A schema that turns a string into a Date. Redis refuses the live Date at open.
    const parsedDate = schemaOf<{ at: Date }>((value) => {
      const at = (value as { at?: unknown }).at;
      return typeof at === 'string'
        ? { value: { at: new Date(at) } }
        : { issues: ['at is a string'] };
    });
    const store = new MemorySessionStore({
      ...lifetimes,
      identity: parsedDate,
    });
    await expect(store.open({ at: new Date(0) })).rejects.toMatchObject({
      code: 'VALIDATION',
      message: 'auth-session: the identity does not match its schema',
    });
  });

  it('returns the output of the schema, transforms included', async () => {
    const lower = schemaOf<Actor>((value) => {
      const actor = value as Actor;
      return {
        value: { ...actor, userId: actor.userId.toLowerCase() },
      };
    });
    const store = new MemorySessionStore({ ...lifetimes, identity: lower });
    const { id } = await store.open({ ...ada, userId: 'USR_ADA' });
    expect(await store.resolve(id)).toEqual(ok(ada));
  });

  it('ends a session whose stored identity no longer passes its schema, and deletes it', async () => {
    let calls = 0;
    const flaky = schemaOf<Actor>((value) => {
      calls += 1;
      // The two checks at open pass. Every read after that fails.
      return calls <= 2 ? { value: value as Actor } : { issues: ['gone bad'] };
    });
    const store = new MemorySessionStore({ ...lifetimes, identity: flaky });
    const { id } = await store.open(ada);
    expect(await store.resolve(id)).toEqual(fail('ended'));
    calls = 0;
    expect(await store.resolve(id)).toEqual(fail('ended'));
    expect(calls).toBe(0);
  });

  it('keeps the JSON form without a schema: a Date comes back as a string', async () => {
    const store = new MemorySessionStore<{ at: Date }>(lifetimes);
    const { id } = await store.open({ at: new Date(0) });
    expect(await store.resolve(id)).toEqual(
      ok({ at: '1970-01-01T00:00:00.000Z' }),
    );
  });

  it('throws at open for an identity with no JSON form', async () => {
    const store = new MemorySessionStore<unknown>(lifetimes);
    await expect(store.open({ id: 1n })).rejects.toThrow(TypeError);
    await expect(store.open(undefined)).rejects.toThrow(
      'auth-session: the identity has no JSON form',
    );
  });

  it('returns a new object on every resolve, and a change to it does not reach the store', async () => {
    const store = new MemorySessionStore<Actor>(lifetimes);
    const opened = { ...ada };
    const { id } = await store.open(opened);
    const first = await store.resolve(id);
    const second = await store.resolve(id);
    if (!first.ok || !second.ok) throw new Error('expected live sessions');
    expect(first.value).toEqual(ada);
    expect(first.value).not.toBe(opened);
    expect(first.value).not.toBe(second.value);
    (first.value as { userId: string }).userId = 'changed';
    opened.userId = 'changed';
    expect(await store.resolve(id)).toEqual(ok(ada));
  });
});

describe('OpaqueSessionToken', () => {
  it('is the session id', async () => {
    const token = new OpaqueSessionToken();
    expect(await token.issue('abc', new Date())).toBe('abc');
    expect(await token.read('abc')).toEqual(ok('abc'));
  });

  it('refuses a blank or oversized token before the store', async () => {
    const token = new OpaqueSessionToken();
    expect(await token.read('')).toEqual(fail('invalid'));
    expect(await token.read('x'.repeat(513))).toEqual(fail('invalid'));
  });
});
