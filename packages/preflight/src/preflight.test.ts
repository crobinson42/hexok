import { inspect } from 'node:util';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { PreflightError, preflight } from './index.js';

async function failureOf(run: Promise<unknown>): Promise<PreflightError> {
  try {
    await run;
  } catch (error) {
    if (error instanceof PreflightError) return error;
    throw error;
  }
  throw new Error('expected PreflightError');
}

describe('preflight', () => {
  it('resolves with what each check returned, typed by name', async () => {
    const values = await preflight({
      port: () => 3000,
      database: async () => 'connected',
    });
    expect(values).toEqual({ port: 3000, database: 'connected' });
    expectTypeOf(values.port).toEqualTypeOf<number>();
    expectTypeOf(values.database).toEqualTypeOf<string>();
  });

  it('runs the checks at once', async () => {
    const order: string[] = [];
    await preflight({
      slow: async () => {
        order.push('slow starts');
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push('slow ends');
      },
      fast: () => {
        order.push('fast');
      },
    });
    expect(order).toEqual(['slow starts', 'fast', 'slow ends']);
  });

  it('names every failure, sync and async, in the order the checks were given', async () => {
    const error = await failureOf(
      preflight({
        database: async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          throw new Error('refused');
        },
        fine: () => 1,
        config: () => {
          throw new Error('PORT: is required.\nREDIS_URL: is required.');
        },
      }),
    );
    expect(error.failures.map(({ name }) => name)).toEqual([
      'database',
      'config',
    ]);
    expect(error.message).toBe(
      [
        'preflight: 2 checks failed',
        '  database: refused',
        '  config: PORT: is required.',
        '    REDIS_URL: is required.',
      ].join('\n'),
    );
  });

  it('fails a check that never settles, and aborts its signal', async () => {
    let signal: AbortSignal | undefined;
    const error = await failureOf(
      preflight(
        {
          database: (given) => {
            signal = given;
            return new Promise(() => {});
          },
        },
        { timeoutMs: 20 },
      ),
    );
    expect(error.failures[0]?.reason).toBe('did not finish in 20 ms');
    expect(signal?.aborted).toBe(true);
  });

  it('reports the timeout when the check throws its own error on abort', async () => {
    const error = await failureOf(
      preflight(
        {
          database: (signal) =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () =>
                reject(new Error('connection closed')),
              );
            }),
        },
        { timeoutMs: 20 },
      ),
    );
    expect(error.failures[0]?.reason).toBe('did not finish in 20 ms');
  });

  it('does not abort a check that passed', async () => {
    let signal: AbortSignal | undefined;
    await preflight({
      ok: (given) => {
        signal = given;
      },
    });
    expect(signal?.aborted).toBe(false);
  });

  it('warns about a failed optional check and still resolves', async () => {
    const warn = vi.fn();
    const values = await preflight(
      { config: () => 'ok' },
      {
        optional: {
          mail: () => {
            throw new Error('401');
          },
        },
        logger: { warn },
      },
    );
    expect(values).toEqual({ config: 'ok' });
    expect(warn.mock.calls).toEqual([
      ['preflight: optional check failed', { check: 'mail', reason: '401' }],
    ]);
  });

  it('hides credentials in the message, and keeps the raw cause out of console output', async () => {
    const error = await failureOf(
      preflight({
        database: () => {
          throw new Error('cannot reach postgres://app:s3cr@et@db:5432/app');
        },
      }),
    );
    expect(error.failures[0]?.reason).toBe(
      'cannot reach postgres://***@db:5432/app',
    );
    expect(inspect(error)).not.toContain('s3cr');
  });

  it('adds the code and the cause, where drivers put the real failure', async () => {
    const error = await failureOf(
      preflight({
        cause: () => {
          throw new Error('Connection is closed.', {
            cause: Object.assign(new Error('bad password'), {
              code: 'WRONGPASS',
            }),
          });
        },
        aggregate: () => {
          throw new AggregateError([
            new Error('connect ECONNREFUSED ::1:5432'),
            new Error('connect ECONNREFUSED 127.0.0.1:5432'),
          ]);
        },
        text: () => {
          throw 'plain';
        },
      }),
    );
    expect(error.failures.map(({ reason }) => reason)).toEqual([
      'Connection is closed.: bad password (WRONGPASS)',
      'connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432',
      'plain',
    ]);
  });

  it('rejects a timeoutMs a timer cannot hold', async () => {
    for (const timeoutMs of [0, 1.5, Number.NaN, 2 ** 31]) {
      await expect(preflight({}, { timeoutMs })).rejects.toThrow(RangeError);
    }
  });
});
