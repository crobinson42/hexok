import { Adapter } from 'hexok';
import { describe, expect, it } from 'vitest';
import {
  type LogFields,
  Logger,
  normalizeError,
  type Redact,
  RedactingLogger,
  redactError,
} from './index.js';

/** Keeps what it is given, as a vendor SDK reads it: the objects themselves. */
class RawSink extends Adapter(Logger) {
  readonly calls: Array<{ subject: unknown; fields: LogFields | undefined }> =
    [];
  debug(message: string, fields?: LogFields): void {
    this.calls.push({ subject: message, fields });
  }
  info(message: string, fields?: LogFields): void {
    this.calls.push({ subject: message, fields });
  }
  warn(message: string, fields?: LogFields): void {
    this.calls.push({ subject: message, fields });
  }
  error(messageOrError: string | Error, fields?: LogFields): void {
    this.calls.push({ subject: messageOrError, fields });
  }
  child(): Logger {
    return this;
  }
}

const SECRET = 'SECRET';

/** Withholds the message of any error that holds the secret. */
function policy(calls: string[] = []): Redact {
  return {
    error: (error) => {
      calls.push(error.message);
      return error.message.includes(SECRET) ? 'withheld' : undefined;
    },
  };
}

/** Everything a vendor SDK could read: name, message, and stack of each error reachable by `cause` and `errors`. */
function reachableText(root: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  const stack: unknown[] = [root];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (!(next instanceof Error) || seen.has(next)) continue;
    seen.add(next);
    parts.push(next.name, next.message, next.stack ?? '');
    stack.push(next.cause);
    if (next instanceof AggregateError) stack.push(...next.errors);
  }
  return parts.join('\n');
}

/** Both reads: hexok's normalization, and the walk an SDK does. */
function expectNoSecret(result: unknown): void {
  expect(JSON.stringify(normalizeError(result))).not.toContain(SECRET);
  expect(reachableText(result)).not.toContain(SECRET);
}

describe('redaction of a back-reference to a redacted ancestor', () => {
  it('a cycle of two: A.cause is B and B.cause is A, with A withheld', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error('B', { cause: a });
    a.cause = b;
    const safe = redactError(a, policy());
    expectNoSecret(safe);
    expect(safe.message).toBe('withheld');
    expect((safe.cause as Error).message).toBe('B');
    expect(a.message).toContain(SECRET);
    expect(a.cause).toBe(b);
  });

  it('a cycle of two, entered at the error that holds nothing', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error('B', { cause: a });
    a.cause = b;
    const safe = redactError(b, policy());
    expectNoSecret(safe);
    expect(safe).not.toBe(b);
  });

  it('a cycle of three', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error('B');
    const c = new Error('C');
    a.cause = b;
    b.cause = c;
    c.cause = a;
    expectNoSecret(redactError(a, policy()));
    expectNoSecret(redactError(b, policy()));
    expectNoSecret(redactError(c, policy()));
  });

  it('an AggregateError member that is the parent', () => {
    const a = new Error(`A ${SECRET}`);
    const aggregate = new AggregateError([a], 'many');
    a.cause = aggregate;
    expectNoSecret(redactError(a, policy()));
    expectNoSecret(redactError(aggregate, policy()));
  });

  it('a replacement whose cause has the original as its cause', () => {
    const original = new Error(`E ${SECRET}`);
    const middle = new Error('X', { cause: original });
    const replacement = new Error('R', { cause: middle });
    const safe = redactError(original, {
      error: (error) => (error === original ? replacement : undefined),
    });
    expectNoSecret(safe);
    expect(safe.message).toBe('R');
  });

  it('a replacement whose cause is the original', () => {
    const original = new Error(`E ${SECRET}`);
    const safe = redactError(original, {
      error: (error) => new Error('R', { cause: error }),
    });
    expectNoSecret(safe);
    expect(safe.cause).toBeUndefined();
  });

  it('the logged error and a field in one cycle share the decisions', () => {
    const calls: string[] = [];
    const a = new Error(`A ${SECRET}`);
    const b = new Error('B', { cause: a });
    a.cause = b;
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: policy(calls) }).error(a, {
      other: b,
      list: [a, b],
    });
    const { subject, fields } = sink.calls[0] ?? {};
    expectNoSecret(subject);
    expectNoSecret(fields?.other);
    for (const item of (fields?.list ?? []) as unknown[]) {
      expectNoSecret(item);
    }
    expect([...calls].sort()).toEqual(['A SECRET', 'B']);
  });

  it('the field is walked first and the logged error shares its results', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error('B', { cause: a });
    a.cause = b;
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: policy() }).error(b, { other: a });
    const { subject, fields } = sink.calls[0] ?? {};
    expectNoSecret(subject);
    expectNoSecret(fields?.other);
  });

  it('returns a cycle with nothing to redact as the same object', () => {
    const a = new Error('A');
    const b = new Error('B', { cause: a });
    a.cause = b;
    expect(redactError(a, policy())).toBe(a);
    expect(redactError(b, policy())).toBe(b);
  });

  it('calls the callback once for each original, even at two depths', () => {
    const calls: string[] = [];
    const shared = new Error(`S ${SECRET}`);
    const aggregate = new AggregateError(
      [shared, new Error('m', { cause: shared })],
      'many',
    );
    const safe = redactError(aggregate, policy(calls));
    expectNoSecret(safe);
    expect(calls.filter((message) => message.startsWith('S'))).toHaveLength(1);
    expect(calls).toHaveLength(3);
  });

  it('shares one result for an error found in two places', () => {
    const shared = new Error(`S ${SECRET}`);
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: policy() }).info('x', {
      a: shared,
      b: [shared],
    });
    const fields = sink.calls[0]?.fields as { a: unknown; b: unknown[] };
    expect(fields.a).toBe(fields.b[0]);
    expectNoSecret(fields.a);
  });
});

describe('redaction of a rebuilt stack', () => {
  it('drops a call-site line that sits in the message', () => {
    const error = new Error(
      `first ${SECRET}\nsecond ${SECRET}\n    at fake (${SECRET}.js:1:1)`,
    );
    const safe = redactError(error, policy());
    expectNoSecret(safe);
    expect(safe.stack).toMatch(/^Error: withheld\n\s+at /);
    expect(safe.stack?.split('\n').length).toBeGreaterThan(1);
  });

  it('keeps the frames when the class name changed after the stack was made', () => {
    const error = Object.assign(new Error(`first ${SECRET}\n    at fake (x)`), {
      name: 'MongoServerError',
    });
    const safe = redactError(error, policy());
    expectNoSecret(safe);
    expect(safe.name).toBe('MongoServerError');
    expect(safe.stack).toMatch(/^MongoServerError: withheld\n\s+at /);
    expect(safe.stack).not.toContain('fake');
  });

  it('keeps only the call sites when the stack does not hold the message', () => {
    const error = new Error(`gone ${SECRET}`);
    error.stack = `Something else\n    at one (a.js:1:1)\n${SECRET} here`;
    const safe = redactError(error, policy());
    expect(safe.stack).toBe('Error: withheld\n    at one (a.js:1:1)');
  });
});

describe('a callback that returns null', () => {
  it('keeps the error, as it does for undefined', () => {
    const error = new Error('kept');
    expect(redactError(error, { error: () => null as never })).toBe(error);
  });
});
