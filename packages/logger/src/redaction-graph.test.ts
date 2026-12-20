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

describe('redaction of an error that replaces another original', () => {
  const unwrap = (wrapper: Error): Redact => ({
    error: (error) => {
      if (error === wrapper) return wrapper.cause as Error;
      return error.message.includes(SECRET) ? 'withheld' : undefined;
    },
  });

  it('gives the original one result when it is logged and in the fields', () => {
    const driver = new Error(`driver ${SECRET}`);
    const wrapper = new Error('wrap', { cause: driver });
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: unwrap(wrapper) }).error(wrapper, {
      driver,
    });
    const { subject, fields } = sink.calls[0] ?? {};
    expectNoSecret(subject);
    expectNoSecret(fields?.driver);
    expect(subject).toBe(fields?.driver);
    expect((subject as Error).message).toBe('withheld');
  });

  it('gives the same result when the fields come first in the call', () => {
    const driver = new Error(`driver ${SECRET}`);
    const wrapper = new Error('wrap', { cause: driver });
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: unwrap(wrapper) }).error(driver, {
      wrapper,
    });
    const { subject, fields } = sink.calls[0] ?? {};
    expectNoSecret(subject);
    expectNoSecret(fields?.wrapper);
    expect(fields?.wrapper).toBe(subject);
  });

  it('applies the policy to the cause that replaces its wrapper', () => {
    const driver = new Error(`driver ${SECRET}`);
    const wrapper = new Error('wrap', { cause: driver });
    const safe = redactError(wrapper, unwrap(wrapper));
    expectNoSecret(safe);
    expect(safe.message).toBe('withheld');
  });

  it('leaves out the link when the replacement points back at the original', () => {
    const driver = new Error(`driver ${SECRET}`);
    const wrapper = new Error('wrap', { cause: driver });
    driver.cause = wrapper;
    const sink = new RawSink();
    new RedactingLogger({ sink, redact: unwrap(wrapper) }).error(wrapper, {
      driver,
    });
    const { subject, fields } = sink.calls[0] ?? {};
    expectNoSecret(subject);
    expectNoSecret(fields?.driver);
  });

  it('does not loop when two errors replace each other', () => {
    const a = new Error('a');
    const b = new Error('b');
    const safe = redactError(a, {
      error: (error) => (error === a ? b : a),
    });
    expect(safe).toBeInstanceOf(Error);
  });
});

describe('redaction of a replacement that is an ancestor being built', () => {
  it('leaves out the link when the cause is replaced by its parent', () => {
    const b = new Error(`B ${SECRET}`);
    const a = new Error(`A ${SECRET}`, { cause: b });
    const safe = redactError(a, {
      error: (error) => (error === a ? 'w' : a),
    });
    expectNoSecret(safe);
    expect(safe.message).toBe('w');
    expect(safe.cause).toBeUndefined();
  });

  it('leaves out the link when a cause two levels down is replaced by the grandparent', () => {
    const c = new Error(`C ${SECRET}`);
    const b = new Error('B', { cause: c });
    const a = new Error(`A ${SECRET}`, { cause: b });
    const safe = redactError(a, {
      error: (error) => {
        if (error === a) return 'w';
        return error === c ? a : undefined;
      },
    });
    expectNoSecret(safe);
    expect((safe.cause as Error).message).toBe('B');
    expect((safe.cause as Error).cause).toBeUndefined();
  });

  it('writes no secret when two errors in a cycle replace each other', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error(`B ${SECRET}`, { cause: a });
    a.cause = b;
    const calls: string[] = [];
    const safe = redactError(a, {
      error: (error) => {
        calls.push(error.message);
        return error === a ? b : a;
      },
    });
    expectNoSecret(safe);
    expect(safe.message).toBe('[Circular]');
    expect(calls).toHaveLength(2);
  });

  it('writes no secret when two members of an AggregateError replace each other', () => {
    const a = new Error(`A ${SECRET}`);
    const b = new Error(`B ${SECRET}`);
    a.cause = b;
    b.cause = a;
    const aggregate = new AggregateError([a, b], 'many');
    const safe = redactError(aggregate, {
      error: (error) => {
        if (error === a) return b;
        return error === b ? a : undefined;
      },
    });
    expectNoSecret(safe);
  });
});

describe('redaction of a chain of any depth', () => {
  it('builds a chain of 10,000 errors with the deepest one withheld', () => {
    let error = new Error(`deepest ${SECRET}`);
    for (let level = 0; level < 10_000; level += 1) {
      error = new Error(`level ${level}`, { cause: error });
    }
    const safe = redactError(error, policy());
    let depth = 0;
    let last = safe;
    while (last.cause instanceof Error) {
      last = last.cause;
      depth += 1;
    }
    expect(depth).toBe(10_000);
    expect(last.message).toBe('withheld');
    expect(reachableText(safe)).not.toContain(SECRET);
  });

  it('keeps the same object for a deep chain with nothing to redact', () => {
    let error = new Error('deepest');
    for (let level = 0; level < 10_000; level += 1) {
      error = new Error(`level ${level}`, { cause: error });
    }
    expect(redactError(error, policy())).toBe(error);
  });
});

describe('redaction of a rebuilt stack', () => {
  it('replaces a header whose message is the name of the class', () => {
    const safe = redactError(new Error('Error'), {
      error: () => 'NEW',
    });
    expect(safe.stack).toMatch(/^Error: NEW\n\s+at /);
    expect(safe.stack).not.toContain('NEW: Error');
  });

  it('replaces a header whose message is a prefix of the class name', () => {
    const safe = redactError(new Error('E'), { error: () => 'NEW' });
    expect(safe.stack).toMatch(/^Error: NEW\n\s+at /);
    expect(safe.stack).not.toContain('NEWrror');
  });

  it('does not take a match that is only the start of a longer first line', () => {
    const error = new Error('abc');
    error.stack = `Error: abcdef ${SECRET}\n    at one (a.js:1:1)`;
    const safe = redactError(error, { error: () => 'NEW' });
    expect(safe.stack).toBe('Error: NEW\n    at one (a.js:1:1)');
  });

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
