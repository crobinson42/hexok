import { Redis, type RedisOptions } from 'ioredis';

/**
 * How an adapter reaches Redis: a URL, ioredis options, or a URL with options.
 * With a URL and options, what the URL states wins, such as host, port, credentials, database, and TLS. The options set the rest.
 */
export type RedisConnection =
  | string
  | RedisOptions
  | { readonly url: string; readonly options: RedisOptions };

// ioredis 6's constructor drops `| undefined` from `replyMapping`. A spread of `RedisOptions` still has it.
type ConstructorOptions = RedisOptions & {
  replyMapping?: 'legacy' | 'resp3';
};

/**
 * Opens an ioredis client with `maxRetriesPerRequest: null`, so a command waits through an outage instead of failing after 20 retries.
 * Options passed in win, including `maxRetriesPerRequest`. `overrides` win over both, for an adapter that needs a setting on one client.
 */
export function openRedis(
  redis: RedisConnection,
  overrides: RedisOptions = {},
): Redis {
  if (typeof redis === 'string') {
    return new Redis(redis, {
      maxRetriesPerRequest: null,
      ...overrides,
    } as ConstructorOptions);
  }
  if (isUrlWithOptions(redis)) {
    return new Redis(redis.url, {
      maxRetriesPerRequest: null,
      ...redis.options,
      ...overrides,
    } as ConstructorOptions);
  }
  return new Redis({
    maxRetriesPerRequest: null,
    ...redis,
    ...overrides,
  } as ConstructorOptions);
}

function isUrlWithOptions(
  redis: Exclude<RedisConnection, string>,
): redis is { readonly url: string; readonly options: RedisOptions } {
  return 'url' in redis && typeof redis.url === 'string';
}
