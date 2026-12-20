import { describe, expect, it } from 'vitest';
import { normalizeError } from './normalize-error.js';

describe('normalizeError', () => {
  it('maps an Error and omits a non-string stack', () => {
    const error = new Error('boom');
    Object.defineProperty(error, 'stack', { value: 12 });
    expect(normalizeError(error)).toEqual({ name: 'Error', message: 'boom' });
  });

  it('keeps a string stack', () => {
    const error = new Error('boom');
    expect(normalizeError(error)?.stack).toBe(error.stack);
  });

  it('leaves strings as non-errors', () => {
    expect(normalizeError('boom')).toBeUndefined();
    expect(normalizeError(null)).toBeUndefined();
  });
});

describe('normalizeError details', () => {
  it('keeps a numeric code and a constant-like string code', () => {
    const numeric = Object.assign(new Error('x'), { code: 11000 });
    const named = Object.assign(new Error('x'), { code: 'ECONNRESET' });
    expect(normalizeError(numeric)?.code).toBe(11000);
    expect(normalizeError(named)?.code).toBe('ECONNRESET');
  });

  it('drops a code that is not a number or a short constant', () => {
    const samples: unknown[] = [
      'duplicate key for a@b.c',
      'x'.repeat(65),
      '',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { nested: 1 },
      null,
    ];
    for (const code of samples) {
      const error = Object.assign(new Error('x'), { code });
      expect(normalizeError(error)).not.toHaveProperty('code');
    }
  });

  it('never copies other own properties', () => {
    const error = Object.assign(new Error('x'), {
      keyValue: { email: 'a@b.c' },
      errmsg: 'a@b.c',
      response: { body: 'secret' },
    });
    const normalized = normalizeError(error);
    expect(Object.keys(normalized ?? {}).sort()).toEqual([
      'message',
      'name',
      'stack',
    ]);
  });

  it('normalizes an Error cause and ignores a non-Error cause', () => {
    const root = Object.assign(new Error('root'), { code: 'E_ROOT' });
    const wrapper = new Error('wrapper', { cause: root });
    expect(normalizeError(wrapper)?.cause).toMatchObject({
      name: 'Error',
      message: 'root',
      code: 'E_ROOT',
    });
    const text = new Error('x', { cause: 'user a@b.c' });
    const object = new Error('x', { cause: { email: 'a@b.c' } });
    expect(normalizeError(text)).not.toHaveProperty('cause');
    expect(normalizeError(object)).not.toHaveProperty('cause');
  });

  it('caps depth at four levels of errors', () => {
    const e5 = new Error('5');
    const e4 = new Error('4', { cause: e5 });
    const e3 = new Error('3', { cause: e4 });
    const e2 = new Error('2', { cause: e3 });
    const e1 = new Error('1', { cause: e2 });
    const n = normalizeError(e1);
    expect(n?.message).toBe('1');
    expect(n?.cause?.message).toBe('2');
    expect(n?.cause?.cause?.message).toBe('3');
    expect(n?.cause?.cause?.cause?.message).toBe('4');
    expect(n?.cause?.cause?.cause).not.toHaveProperty('cause');
  });

  it('stops at a cycle', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    const n = normalizeError(a);
    expect(n?.cause?.message).toBe('b');
    expect(n?.cause).not.toHaveProperty('cause');
  });

  it('normalizes AggregateError members and skips non-errors', () => {
    const member = Object.assign(new Error('m1'), { keyValue: 'a@b.c' });
    const aggregate = new AggregateError([member, 'text', { a: 1 }], 'many');
    const n = normalizeError(aggregate);
    expect(n?.name).toBe('AggregateError');
    expect(n?.errors).toHaveLength(1);
    expect(n?.errors?.[0]).toMatchObject({ message: 'm1' });
    expect(n?.errors?.[0]).not.toHaveProperty('keyValue');
  });

  it('applies the depth cap and cycle guard to AggregateError', () => {
    const aggregate = new AggregateError([], 'loop');
    aggregate.errors.push(aggregate, new Error('ok'));
    const n = normalizeError(aggregate);
    expect(n?.errors?.map((e) => e.message)).toEqual(['ok']);
  });

  it('applies the depth cap to the members of an AggregateError', () => {
    const deep = new Error('d4', { cause: new Error('d5') });
    const mid = new Error('d3', { cause: deep });
    const aggregate = new AggregateError(
      [new Error('d2', { cause: mid })],
      'top',
    );
    const n = normalizeError(aggregate);
    const d2 = n?.errors?.[0];
    expect(d2?.message).toBe('d2');
    expect(d2?.cause?.message).toBe('d3');
    expect(d2?.cause?.cause?.message).toBe('d4');
    expect(d2?.cause?.cause).not.toHaveProperty('cause');
  });

  it('keeps at most ten members of an AggregateError', () => {
    const members = Array.from({ length: 25 }, (_, i) => new Error(`m${i}`));
    const n = normalizeError(new AggregateError(members, 'many'));
    expect(n?.errors).toHaveLength(10);
    expect(n?.errors?.[9]?.message).toBe('m9');
  });

  it('writes name and message as strings', () => {
    const error = new Error('x');
    Object.assign(error, {
      name: { leak: 'a@b.c' },
      message: { leak: 'a@b.c' },
    });
    const n = normalizeError(error);
    expect(typeof n?.name).toBe('string');
    expect(typeof n?.message).toBe('string');
    expect(n?.message).toBe('[object Object]');
    const bare = new Error('x');
    Object.assign(bare, { message: Object.create(null) });
    expect(typeof normalizeError(bare)?.message).toBe('string');
  });

  it('does not throw when a property getter throws', () => {
    const boom = () => {
      throw new Error('getter');
    };
    for (const key of ['name', 'message', 'code', 'cause', 'stack']) {
      const error = new Error('x');
      Object.defineProperty(error, key, { get: boom });
      const normalized = normalizeError(error);
      expect(normalized).toBeDefined();
      expect(typeof normalized?.name).toBe('string');
      expect(typeof normalized?.message).toBe('string');
      if (key === 'code' || key === 'cause' || key === 'stack') {
        expect(normalized).not.toHaveProperty(key);
      }
    }
    const aggregate = new AggregateError([new Error('m')], 'many');
    Object.defineProperty(aggregate, 'errors', { get: boom });
    expect(normalizeError(aggregate)).not.toHaveProperty('errors');
  });

  it('drops a code, cause, and stack whose getter throws, and keeps the rest', () => {
    const error = new Error('kept');
    Object.defineProperty(error, 'code', {
      get() {
        throw new Error('getter');
      },
    });
    Object.defineProperty(error, 'stack', {
      get() {
        throw new Error('lazy stack');
      },
    });
    expect(normalizeError(error)).toEqual({ name: 'Error', message: 'kept' });
  });
});
