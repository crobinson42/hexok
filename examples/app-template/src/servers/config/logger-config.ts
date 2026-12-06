import type { Env } from './env.js';
import { read } from './read.js';

export type LoggerConfig = {
  readonly sentryDsn?: string;
  readonly newRelicLicenseKey?: string;
};

/**
 * `SENTRY_DSN` and `NEW_RELIC_LICENSE_KEY`. A missing or blank variable
 * omits that field. Neither is required.
 */
export function loggerConfig(env: Env): LoggerConfig {
  const sentryDsn = read(env, 'SENTRY_DSN');
  const newRelicLicenseKey = read(env, 'NEW_RELIC_LICENSE_KEY');
  return {
    ...(sentryDsn === undefined ? {} : { sentryDsn }),
    ...(newRelicLicenseKey === undefined ? {} : { newRelicLicenseKey }),
  };
}
