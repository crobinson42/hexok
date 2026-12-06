import { JsonLineLogger, type Logger, TeeLogger } from '@hexok/logger';
import { type NewRelicLike, NewRelicLogger } from '@hexok/logger-newrelic';
import { type SentryLike, SentryLogger } from '@hexok/logger-sentry';
import { load as loadPackage } from '#config/load-package.js';
import type { LoggerConfig } from '#config/logger-config.js';

type Load = (name: string) => Promise<unknown>;

/** Sentry ships warn and error. The SDK loads only when `sentryDsn` is set. */
async function sentryLogger(
  dsn: string | undefined,
  load: Load,
): Promise<Logger | undefined> {
  if (dsn === undefined) return undefined;
  const sentry = (await load('@sentry/node')) as SentryLike & {
    init(options: { dsn: string }): void;
  };
  sentry.init({ dsn });
  return new SentryLogger({ client: sentry });
}

/** New Relic ships error. The agent loads only when `newRelicLicenseKey` is set. */
async function newRelicLogger(
  license: string | undefined,
  load: Load,
): Promise<Logger | undefined> {
  if (license === undefined) return undefined;
  const loaded = (await load('newrelic')) as NewRelicLike & {
    default?: NewRelicLike;
  };
  return new NewRelicLogger({ client: loaded.default ?? loaded });
}

/**
 * Stdout keeps every level. Vendor loggers drop debug and info, so they sit
 * beside the JSON line logger instead of replacing it.
 */
export async function createLogger(
  config: LoggerConfig,
  deps: { load?: Load } = {},
): Promise<Logger> {
  const load = deps.load ?? loadPackage;
  const line = new JsonLineLogger({ bindings: { app: 'blog' } });
  const vendors = await Promise.all([
    sentryLogger(config.sentryDsn, load),
    newRelicLogger(config.newRelicLicenseKey, load),
  ]);
  const extras = vendors.filter((sink): sink is Logger => sink !== undefined);
  if (extras.length === 0) return line;
  return new TeeLogger({ sinks: [line, ...extras] });
}
