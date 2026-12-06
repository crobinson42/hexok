import { JsonLineLogger, TeeLogger } from '@hexok/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from './logger.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createLogger', () => {
  it('stays on stdout when no vendor is configured', async () => {
    const logger = await createLogger(
      {},
      {
        load: async () => {
          throw new Error('load should not run');
        },
      },
    );
    expect(logger).toBeInstanceOf(JsonLineLogger);
  });

  it('initializes Sentry with the dsn from config', async () => {
    vi.stubEnv('SENTRY_DSN', 'https://env.invalid/1');
    const inits: Array<{ dsn: string }> = [];
    const logger = await createLogger(
      { sentryDsn: 'https://config.invalid/1' },
      {
        load: async (name) => {
          expect(name).toBe('@sentry/node');
          return {
            init(options: { dsn: string }) {
              inits.push(options);
            },
            captureException() {
              return 'event';
            },
            captureMessage() {
              return 'event';
            },
          };
        },
      },
    );
    expect(logger).toBeInstanceOf(TeeLogger);
    expect(inits).toEqual([{ dsn: 'https://config.invalid/1' }]);
  });
});
