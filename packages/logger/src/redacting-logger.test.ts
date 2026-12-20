import { describe, expect, it } from 'vitest';
import {
  MemoryLogger,
  type Redact,
  RedactingLogger,
  redactError,
  redactFields,
} from './index.js';

const EMAIL = 'ana@example.com';

/** A driver error as it is thrown: the message and the properties quote the value. */
function duplicateKey(): Error {
  return Object.assign(
    new Error(`E11000 duplicate key dup key: { email: "${EMAIL}" }`),
    {
      name: 'MongoServerError',
      code: 11000,
      codeName: 'DuplicateKey',
      keyValue: { email: EMAIL },
    },
  );
}

/** A policy that withholds the message of any error with a `keyValue`. */
const withhold: Redact = {
  error: (error) => ('keyValue' in error ? 'message withheld' : undefined),
};

function logged(redact: Redact = withhold) {
  const sink = new MemoryLogger();
  return { sink, logger: new RedactingLogger({ sink, redact }) };
}

const text = (sink: MemoryLogger) => JSON.stringify(sink.records);

describe('RedactingLogger', () => {
  it('redacts the fields of every level and the Error of error()', () => {
    const { sink, logger } = logged();
    logger.debug('d', { err: duplicateKey() });
    logger.info('i', { err: duplicateKey() });
    logger.warn('w', { err: duplicateKey() });
    logger.error(duplicateKey(), { err: duplicateKey() });
    logger.error('text', { err: duplicateKey() });
    expect(sink.records).toHaveLength(5);
    expect(text(sink)).not.toContain(EMAIL);
    for (const record of sink.records) {
      expect(record.fields.err).toMatchObject({
        name: 'MongoServerError',
        message: 'message withheld',
        code: 11000,
      });
    }
    expect(sink.records[3]?.error?.message).toBe('message withheld');
  });

  it('redacts child bindings once, in child(), not on every write', () => {
    let calls = 0;
    const { sink, logger } = logged({
      error: (error) => {
        calls += 1;
        return 'keyValue' in error ? 'message withheld' : undefined;
      },
    });
    const child = logger.child({ err: duplicateKey() });
    expect(calls).toBe(1);
    child.info('a');
    child.info('b');
    expect(calls).toBe(1);
    expect(text(sink)).not.toContain(EMAIL);
    expect(sink.records[0]?.fields.err).toMatchObject({
      message: 'message withheld',
    });
  });

  it('hands the callback the original Error with its own properties', () => {
    const seen: Error[] = [];
    const original = duplicateKey();
    redactError(original, {
      error: (error) => {
        seen.push(error);
        return undefined;
      },
    });
    expect(seen).toEqual([original]);
    expect(seen[0]).toBe(original);
    expect((seen[0] as unknown as { keyValue: unknown }).keyValue).toEqual({
      email: EMAIL,
    });
  });

  it('calls the callback once per original Error in a call, outermost first', () => {
    const order: string[] = [];
    const shared = new Error('shared');
    const outer = new Error('outer', { cause: shared });
    const { logger } = logged({
      error: (error) => {
        order.push(error.message);
        return undefined;
      },
    });
    logger.error(outer, { again: shared, list: [outer, shared] });
    expect(order).toEqual(['outer', 'shared']);
  });

  it('copies an error whose cause was redacted, and leaves the original alone', () => {
    const cause = duplicateKey();
    const outer = new Error('save failed', { cause });
    const safe = redactError(outer, withhold);
    expect(safe).not.toBe(outer);
    expect(safe).toBeInstanceOf(Error);
    expect(safe.message).toBe('save failed');
    expect(safe.cause).toMatchObject({
      name: 'MongoServerError',
      message: 'message withheld',
    });
    expect(safe.cause).not.toBe(cause);
    expect(
      JSON.stringify([safe.message, safe.stack, safe.cause]),
    ).not.toContain(EMAIL);
    expect(outer.cause).toBe(cause);
    expect(cause.message).toContain(EMAIL);
  });

  it('rebuilds the stack header and keeps the frames when a string replaces the message', () => {
    const safe = redactError(duplicateKey(), withhold);
    expect(safe.stack).toMatch(/^MongoServerError: message withheld\n\s+at /);
    expect(safe.stack).not.toContain(EMAIL);
    expect(safe.name).toBe('MongoServerError');
  });

  it('keeps a safe code and drops every other own property of a copy', () => {
    const safe = redactError(duplicateKey(), withhold) as Error & {
      code?: unknown;
    };
    expect(safe.code).toBe(11000);
    expect(Object.keys(safe)).toEqual(['code']);
    const quoting = Object.assign(duplicateKey(), { code: `dup ${EMAIL}` });
    expect(redactError(quoting, withhold)).not.toHaveProperty('code');
  });

  it('redacts the members of an AggregateError and returns an AggregateError', () => {
    const aggregate = new AggregateError(
      [duplicateKey(), new Error('fine'), 'text'],
      'many',
    );
    const safe = redactError(aggregate, withhold) as AggregateError;
    expect(safe).toBeInstanceOf(AggregateError);
    expect(safe).not.toBe(aggregate);
    expect(safe.message).toBe('many');
    expect(safe.errors).toHaveLength(2);
    expect(safe.errors[0]).toMatchObject({ message: 'message withheld' });
    expect(safe.errors[1]).toMatchObject({ message: 'fine' });
    expect(
      JSON.stringify(safe.errors.map((e: Error) => e.stack)),
    ).not.toContain(EMAIL);
  });

  it('stops at a cycle in the causes', () => {
    const a = new Error('a');
    const b = Object.assign(new Error('b'), { keyValue: 1 });
    a.cause = b;
    b.cause = a;
    const safe = redactError(a, withhold);
    expect(safe.message).toBe('a');
    expect((safe.cause as Error).message).toBe('message withheld');
    expect((safe.cause as Error).cause).toBeUndefined();
    expect(a.cause).toBe(b);
  });

  it('returns a cycle with nothing to redact as it is', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(redactError(a, withhold)).toBe(a);
  });

  it('returns the same object when nothing changed', () => {
    const plain = new Error('plain', { cause: new Error('inner') });
    expect(redactError(plain, withhold)).toBe(plain);
    const fields = { a: 1, nested: { list: [plain, 'x'] } };
    expect(redactFields(fields, withhold)).toBe(fields);
    expect(redactFields({}, {})).toEqual({});
  });

  it('keeps an error when the callback returns the same Error or its own message', () => {
    const error = new Error('same');
    expect(redactError(error, { error: (e) => e })).toBe(error);
    expect(redactError(error, { error: () => 'same' })).toBe(error);
  });

  it('uses a replacement Error outright, with its own properties', () => {
    const replacement = Object.assign(new Error('withheld'), {
      name: 'MongoServerError',
      codeName: 'DuplicateKey',
    });
    const safe = redactError(duplicateKey(), { error: () => replacement });
    expect(safe).toBe(replacement);
    expect(safe).toHaveProperty('codeName', 'DuplicateKey');
  });

  it('walks the cause and errors of a replacement, and does not call the callback for it', () => {
    const seen: string[] = [];
    const policy: Redact = {
      error: (error) => {
        seen.push(error.message);
        if (error.message === 'outer') {
          return new Error('replacement', { cause: duplicateKey() });
        }
        return 'keyValue' in error ? 'message withheld' : undefined;
      },
    };
    const safe = redactError(new Error('outer'), policy);
    expect(safe.message).toBe('replacement');
    expect(safe.cause).toMatchObject({ message: 'message withheld' });
    expect(seen).not.toContain('replacement');
  });

  it('does not keep the original through a replacement that points back at it', () => {
    const original = duplicateKey();
    const safe = redactError(original, {
      error: (error) => new Error('withheld', { cause: error }),
    });
    expect(safe.message).toBe('withheld');
    expect(safe.cause).toBeUndefined();
  });

  it('walks plain objects and arrays at any depth, and marks a cycle', () => {
    const loop: Record<string, unknown> = { e: duplicateKey() };
    loop.self = loop;
    const safe = redactFields(
      { a: { b: [{ c: duplicateKey() }] }, loop },
      withhold,
    ) as { a: { b: { c: Error }[] }; loop: Record<string, unknown> };
    expect(safe.a.b[0]?.c.message).toBe('message withheld');
    expect(safe.loop.self).toBe('[Circular]');
    expect((safe.loop.e as Error).message).toBe('message withheld');
  });

  it('passes class instances, Maps, and Dates through unwalked', () => {
    class Holder {
      readonly failure = duplicateKey();
    }
    const holder = new Holder();
    const map = new Map([['e', duplicateKey()]]);
    const when = new Date(0);
    const safe = redactFields({ holder, map, when }, withhold);
    expect(safe.holder).toBe(holder);
    expect(safe.map).toBe(map);
    expect(safe.when).toBe(when);
  });

  it('never changes its input', () => {
    const cause = duplicateKey();
    const outer = new Error('outer', { cause });
    const fields = Object.freeze({ err: outer, list: Object.freeze([cause]) });
    const message = outer.message;
    redactFields(fields, withhold);
    redactError(outer, withhold);
    expect(outer.message).toBe(message);
    expect(outer.cause).toBe(cause);
    expect(cause.message).toContain(EMAIL);
    expect(fields.err).toBe(outer);
  });

  it('propagates a throw from the callback', () => {
    const { logger } = logged({
      error: () => {
        throw new Error('policy failed');
      },
    });
    expect(() => logger.error(new Error('x'))).toThrow('policy failed');
    expect(() => logger.info('x', { err: new Error('y') })).toThrow(
      'policy failed',
    );
  });

  it('refuses a return value that is not an Error, a string, or undefined', () => {
    expect(() =>
      redactError(new Error('x'), { error: (() => 1) as never }),
    ).toThrow(TypeError);
  });

  it('leaves a log with no callback as it is', () => {
    const { sink, logger } = logged({});
    const error = duplicateKey();
    logger.error(error, { err: error });
    expect(sink.records[0]?.error?.message).toBe(error.message);
  });
});
