import { runInNewContext } from 'node:vm';
import { Errors } from 'hexok';
import { describe, expect, it } from 'vitest';
import { ConsoleLogger } from './console-logger.js';
import { JsonLineLogger } from './json-line-logger.js';
import { MemoryLogger } from './memory-logger.js';
import { normalizeError } from './normalize-error.js';

class MongoServerError extends Error {
  override name = 'MongoServerError';
  code = 11000;
  keyValue = { email: 'a@b.c' };
}

function capture(method: 'log' | 'error' | 'warn', run: () => void): string[] {
  const lines: string[] = [];
  const original = console[method];
  console[method] = (line: unknown) => {
    lines.push(String(line));
  };
  try {
    run();
  } finally {
    console[method] = original;
  }
  return lines;
}

describe('error fields', () => {
  const error = new MongoServerError('E11000 duplicate key');

  it('JsonLineLogger writes message and stack and no keyValue', () => {
    const [line] = capture('error', () =>
      new JsonLineLogger().warn('x', { err: error }),
    );
    const written = JSON.parse(line ?? '');
    expect(written.err.name).toBe('MongoServerError');
    expect(written.err.message).toBe('E11000 duplicate key');
    expect(written.err.code).toBe(11000);
    expect(typeof written.err.stack).toBe('string');
    expect(line).not.toContain('keyValue');
    expect(line).not.toContain('a@b.c');
  });

  it('ConsoleLogger writes message and no keyValue', () => {
    const [line] = capture('warn', () =>
      new ConsoleLogger().warn('x', { err: error }),
    );
    expect(line).toContain('E11000 duplicate key');
    expect(line).not.toContain('keyValue');
    expect(line).not.toContain('a@b.c');
  });

  it('MemoryLogger records what the other adapters write', () => {
    const logger = new MemoryLogger();
    logger.warn('x', { err: error });
    expect(logger.records[0]?.fields.err).toEqual(normalizeError(error));
    expect(logger.records[0]?.fields.err).not.toBeInstanceOf(Error);
    const [line] = capture('error', () =>
      new JsonLineLogger().warn('x', { err: error }),
    );
    expect(JSON.parse(line ?? '').err).toEqual(
      JSON.parse(JSON.stringify(logger.records[0]?.fields.err)),
    );
  });

  it('normalizes errors nested in objects and arrays', () => {
    const logger = new MemoryLogger();
    logger.info('x', {
      outer: { inner: [{ failure: new Error('deep') }] },
      list: [new Error('a'), 'text', 3],
    });
    const fields = logger.records[0]?.fields as {
      outer: { inner: { failure: unknown }[] };
      list: unknown[];
    };
    expect(fields.outer.inner[0]?.failure).toMatchObject({
      name: 'Error',
      message: 'deep',
    });
    expect(fields.list[0]).toMatchObject({ message: 'a' });
    expect(fields.list.slice(1)).toEqual(['text', 3]);
  });

  it('normalizes errors in child bindings in every adapter', () => {
    const memory = new MemoryLogger();
    memory.child({ err: error }).info('x');
    expect(memory.records[0]?.fields.err).toEqual(normalizeError(error));

    const [json] = capture('log', () =>
      new JsonLineLogger().child({ err: error }).info('x'),
    );
    expect(JSON.parse(json ?? '').err.message).toBe('E11000 duplicate key');
    expect(json).not.toContain('keyValue');

    const [consoleLine] = capture('log', () =>
      new ConsoleLogger().child({ err: error }).info('x'),
    );
    expect(consoleLine).toContain('E11000 duplicate key');
    expect(consoleLine).not.toContain('keyValue');
  });

  it('leaves class instances and other values alone', () => {
    const logger = new MemoryLogger();
    const when = new Date(0);
    logger.info('x', { when, n: null });
    expect(logger.records[0]?.fields.when).toBe(when);
    expect(logger.records[0]?.fields.n).toBeNull();
  });

  it('replaces a circular plain object instead of throwing', () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    const [line] = capture('log', () =>
      new JsonLineLogger().info('x', { loop }),
    );
    expect(JSON.parse(line ?? '').loop).toEqual({ a: 1, self: '[Circular]' });
  });

  it('logs the same object twice without calling it circular', () => {
    const shared = { a: 1 };
    const logger = new MemoryLogger();
    logger.info('x', { one: shared, two: shared });
    expect(logger.records[0]?.fields).toEqual({
      one: { a: 1 },
      two: { a: 1 },
    });
  });

  it('keeps the top-level error record for logger.error(err)', () => {
    const logger = new MemoryLogger();
    logger.error(error, { id: '1' });
    expect(logger.records[0]?.error).toEqual(normalizeError(error));
    expect(logger.records[0]?.message).toBe('E11000 duplicate key');
  });

  it('passes a class instance through, with an Error inside it as it serializes', () => {
    class Holder {
      readonly failure = new Error('inside');
      toJSON() {
        return { kind: 'holder' };
      }
    }
    const holder = new Holder();
    const logger = new MemoryLogger();
    logger.info('x', { holder, list: [holder] });
    expect(logger.records[0]?.fields.holder).toBe(holder);
    const [line] = capture('log', () =>
      new JsonLineLogger().info('x', { holder }),
    );
    expect(JSON.parse(line ?? '').holder).toEqual({ kind: 'holder' });
  });

  it('keeps name, message, and a safe code of a catalog error, and drops catalog and data', () => {
    const schema = {
      '~standard': {
        version: 1 as const,
        vendor: 'test',
        validate: (value: unknown) => ({ value }),
      },
    };
    class UserError extends Errors('users', {
      Exists: { message: 'User exists', data: schema },
    }) {}
    const failure = UserError.Exists({ email: 'a@b.c' });
    const logger = new MemoryLogger();
    logger.warn('x', { err: failure });
    const logged = logger.records[0]?.fields.err as Record<string, unknown>;
    expect(logged).toMatchObject({
      name: 'users.Exists',
      message: 'User exists',
      code: 'Exists',
    });
    expect(logged).not.toHaveProperty('catalog');
    expect(logged).not.toHaveProperty('data');
    expect(JSON.stringify(logged)).not.toContain('a@b.c');
  });

  it('normalizes an error from another realm', () => {
    const foreign = runInNewContext('new Error("elsewhere")') as Error;
    expect(foreign instanceof Error).toBe(false);
    const logger = new MemoryLogger();
    logger.warn('x', { err: foreign });
    expect(logger.records[0]?.fields.err).toMatchObject({
      name: 'Error',
      message: 'elsewhere',
    });
  });

  it('walks null-prototype and frozen containers without changing them', () => {
    const bare = Object.assign(Object.create(null), {
      failure: new Error('bare'),
    });
    const frozen = Object.freeze({
      list: Object.freeze([new Error('frozen')]),
    });
    const logger = new MemoryLogger();
    logger.info('x', { bare, frozen });
    const fields = logger.records[0]?.fields as {
      bare: { failure: unknown };
      frozen: { list: unknown[] };
    };
    expect(fields.bare.failure).toMatchObject({ message: 'bare' });
    expect(fields.frozen.list[0]).toMatchObject({ message: 'frozen' });
    expect(bare.failure).toBeInstanceOf(Error);
    expect(Object.isFrozen(frozen)).toBe(true);
  });

  it('returns a container that holds no Error as it is', () => {
    const clean = { a: { b: [1, 2, { c: 3 }] } };
    const logger = new MemoryLogger();
    logger.info('x', { clean });
    expect(logger.records[0]?.fields.clean).toBe(clean);
  });

  it('copies a container that holds an Error and leaves the original alone', () => {
    const failure = new Error('x');
    const original = { keep: 1, failure };
    const logger = new MemoryLogger();
    logger.info('x', { original });
    expect(logger.records[0]?.fields.original).not.toBe(original);
    expect(original.failure).toBe(failure);
  });

  it('keeps a __proto__ key as data in a copy', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true},"e":null}');
    parsed.e = new Error('x');
    const logger = new MemoryLogger();
    logger.info('x', { parsed });
    const copy = logger.records[0]?.fields.parsed as object;
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.keys(copy)).toEqual(['__proto__', 'e']);
  });

  it('ConsoleLogger and JsonLineLogger log error(err) for an error from another realm', () => {
    const [consoleLine] = capture('error', () =>
      new ConsoleLogger().error(foreign()),
    );
    expect(consoleLine).toContain('"message":"elsewhere"');
    const [jsonLine] = capture('error', () =>
      new JsonLineLogger().error(foreign()),
    );
    expect(JSON.parse(jsonLine ?? '').error).toMatchObject({
      name: 'Error',
      message: 'elsewhere',
    });
  });

  it('MemoryLogger records error(err) for an error from another realm', () => {
    const logger = new MemoryLogger();
    logger.error(foreign(), { id: '1' });
    expect(logger.records[0]?.message).toBe('elsewhere');
    expect(logger.records[0]?.error).toMatchObject({
      name: 'Error',
      message: 'elsewhere',
    });
  });

  it('returns a container with a NaN as it is', () => {
    const numbers = { value: Number.NaN, list: [Number.NaN, 0] };
    const logger = new MemoryLogger();
    logger.info('x', { numbers });
    expect(logger.records[0]?.fields.numbers).toBe(numbers);
  });

  it('finds a cycle through a nested container and a shared child', () => {
    const child: Record<string, unknown> = { name: 'child' };
    const parent: Record<string, unknown> = { child, again: child };
    child.parent = parent;
    const [line] = capture('log', () =>
      new JsonLineLogger().info('x', { parent }),
    );
    expect(JSON.parse(line ?? '').parent).toEqual({
      child: { name: 'child', parent: '[Circular]' },
      again: { name: 'child', parent: '[Circular]' },
    });
  });
});

function foreign(): Error {
  return runInNewContext('new Error("elsewhere")') as Error;
}
