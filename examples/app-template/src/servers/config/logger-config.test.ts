import { describe, expect, it } from 'vitest';
import { loggerConfig } from './logger-config.js';

describe('loggerConfig', () => {
  it('omits both fields when they are unset or blank', () => {
    expect(loggerConfig({})).toEqual({});
    expect(
      loggerConfig({ SENTRY_DSN: ' ', NEW_RELIC_LICENSE_KEY: '' }),
    ).toEqual({});
  });

  it('keeps a dsn and a license key', () => {
    expect(
      loggerConfig({
        SENTRY_DSN: ' https://example.invalid/1 ',
        NEW_RELIC_LICENSE_KEY: 'license',
      }),
    ).toEqual({
      sentryDsn: 'https://example.invalid/1',
      newRelicLicenseKey: 'license',
    });
  });
});
