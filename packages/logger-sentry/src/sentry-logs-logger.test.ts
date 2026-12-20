import { describe, expect, it } from 'vitest';
import { type SentryLogsLike, SentryLogsLogger } from './sentry-logs-logger.js';

/** A `Sentry.logger` that records each call. */
function recording() {
  const calls: Array<[string, string, Record<string, unknown> | undefined]> =
    [];
  const client: SentryLogsLike = {
    info: (message, attributes) =>
      void calls.push(['info', message, attributes]),
    warn: (message, attributes) =>
      void calls.push(['warn', message, attributes]),
    error: (message, attributes) =>
      void calls.push(['error', message, attributes]),
  };
  return { client, calls };
}

describe('SentryLogsLogger', () => {
  it('sends info, warn and error with their fields, and drops debug', () => {
    const { client, calls } = recording();
    const logger = new SentryLogsLogger({ client });

    logger.debug('debug', { a: 1 });
    logger.info('tickets.created', { ticketId: 't1' });
    logger.warn('slow', { ms: 900 });
    logger.error('failed', { step: 'hit' });

    expect(calls).toEqual([
      ['info', 'tickets.created', { ticketId: 't1' }],
      ['warn', 'slow', { ms: 900 }],
      ['error', 'failed', { step: 'hit' }],
    ]);
  });

  it("sends an error's message, with its name as error.type after the fields", () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).error(new TypeError('bad input'), {
      requestId: 'r1',
      'error.type': 'overwritten',
    });

    expect(calls).toEqual([
      ['error', 'bad input', { requestId: 'r1', 'error.type': 'TypeError' }],
    ]);
  });

  it('turns an Error field into its name and message', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).warn('retrying', {
      cause: new RangeError('too far'),
    });

    expect(calls).toEqual([
      ['warn', 'retrying', { cause: 'RangeError: too far' }],
    ]);
  });

  it("adds a child's bindings, and lets a line's fields win", () => {
    const { client, calls } = recording();
    const child = new SentryLogsLogger({ client, bindings: { app: 'web' } })
      .child({ requestId: 'r1' })
      .child({ requestId: 'r2' });

    child.info('done', { app: 'mine' });

    expect(calls).toEqual([['info', 'done', { app: 'mine', requestId: 'r2' }]]);
  });

  it('passes primitives and arrays of primitives, and drops undefined', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).info('x', {
      text: 'a',
      yes: true,
      count: 3,
      tags: ['a', 1, false],
      missing: undefined,
    });

    expect(calls[0]?.[2]).toEqual({
      text: 'a',
      yes: true,
      count: 3,
      tags: ['a', 1, false],
    });
  });

  it('turns a bigint into its string', () => {
    const { client, calls } = recording();
    new SentryLogsLogger({ client }).info('x', { big: 12345678901234567890n });
    expect(calls[0]?.[2]).toEqual({ big: '12345678901234567890' });
  });

  it('sends an object with a value key as JSON text', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).info('x', {
      meta: { value: 5, unit: 'ms' },
      mixed: [1, { a: 2 }],
    });

    expect(calls[0]?.[2]).toEqual({
      meta: '{"value":5,"unit":"ms"}',
      mixed: '[1,{"a":2}]',
    });
  });

  it('sends a Date as its ISO string, and an invalid one as text', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).info('x', {
      when: new Date(0),
      bad: new Date(Number.NaN),
    });

    expect(calls[0]?.[2]).toEqual({
      when: '1970-01-01T00:00:00.000Z',
      bad: 'Invalid Date',
    });
  });

  it('drops null, and sends a number that is not finite as its string', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).info('x', {
      nothing: null,
      nan: Number.NaN,
      up: Number.POSITIVE_INFINITY,
    });

    expect(calls[0]?.[2]).toEqual({ nan: 'NaN', up: 'Infinity' });
  });

  it('normalizes an Error nested in an object, and keeps its data out', () => {
    const { client, calls } = recording();
    const failure = Object.assign(new Error('write failed'), {
      keyValue: { email: 'a@b.c' },
    });

    new SentryLogsLogger({ client }).info('x', { result: { failure } });

    const text = String(calls[0]?.[2]?.result);
    expect(JSON.parse(text).failure).toMatchObject({
      name: 'Error',
      message: 'write failed',
    });
    expect(text).not.toContain('keyValue');
    expect(text).not.toContain('a@b.c');
  });

  it('does not throw on a value JSON cannot hold, and drops a function', () => {
    const { client, calls } = recording();

    new SentryLogsLogger({ client }).info('x', {
      nested: { big: 1n },
      fn: () => 1,
    });

    expect(calls[0]?.[2]).toEqual({ nested: '[unserializable]' });
  });

  it('honors minLevel, and keeps it in a child', () => {
    const { client, calls } = recording();
    const logger = new SentryLogsLogger({ client, minLevel: 'warn' });

    logger.info('hidden');
    logger.child({ a: 1 }).info('hidden too');
    logger.child({ a: 1 }).warn('shown');
    new SentryLogsLogger({ client, minLevel: 'error' }).warn('hidden');
    new SentryLogsLogger({ client, minLevel: 'error' }).error('shown');

    expect(calls.map((call) => [call[0], call[1]])).toEqual([
      ['warn', 'shown'],
      ['error', 'shown'],
    ]);
  });
});
