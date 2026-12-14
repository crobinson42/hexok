import { Redis, type RedisOptions } from 'ioredis';
import { readOnlyReconnect } from './failover.js';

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
 * What every client gets unless the caller sets it.
 * - `maxRetriesPerRequest: null`: a command waits through an outage instead of failing after 20 retries.
 * - `socketTimeout`: a network can drop a connection without closing it, and Linux can hold such a socket for 15 minutes.
 *   After 30 s without an answer, ioredis reconnects and sends the unanswered commands again. An idle connection is not affected.
 *
 * Each client also gets its own `reconnectOnError`. See {@link readOnlyReconnect}.
 */
const DEFAULTS = {
  maxRetriesPerRequest: null,
  socketTimeout: 30_000,
} as const satisfies RedisOptions;

/**
 * Opens an ioredis client that recovers on its own: a command waits through an outage, a socket that stops answering is replaced after 30 s,
 * and a write refused because the server is now a replica reconnects and is sent again.
 * Options passed in win, including `maxRetriesPerRequest`, `socketTimeout`, and `reconnectOnError`. `overrides` win over both, for an adapter that needs a setting on one client.
 * A URL that does not parse throws a `TypeError` with code `ERR_INVALID_URL` that does not hold the URL.
 */
export function openRedis(
  redis: RedisConnection,
  overrides: RedisOptions = {},
): Redis {
  try {
    return newClient(redis, overrides);
  } catch (error) {
    throw withoutUrl(error);
  }
}

function newClient(redis: RedisConnection, overrides: RedisOptions): Redis {
  const readOnly = readOnlyReconnect();
  const [url, given] = partsOf(redis);
  const options = {
    ...DEFAULTS,
    reconnectOnError: readOnly.reconnectOnError,
    ...given,
    ...overrides,
  } as ConstructorOptions;
  const client =
    url === undefined ? new Redis(options) : new Redis(url, options);
  // A caller's own `reconnectOnError` replaces this one, and then the lifecycle does not look for a failover.
  if (options.reconnectOnError === readOnly.reconnectOnError) {
    readOnly.follow(client);
  }
  return client;
}

function partsOf(
  redis: RedisConnection,
): readonly [url: string | undefined, options: RedisOptions] {
  if (typeof redis === 'string') return [redis, {}];
  if (isUrlWithOptions(redis)) return [redis.url, redis.options];
  return [undefined, redis];
}

/** Node puts the whole URL, password included, on the `input` of its invalid URL error. */
function withoutUrl(error: unknown): unknown {
  if (
    !(error instanceof TypeError) ||
    !('code' in error) ||
    error.code !== 'ERR_INVALID_URL'
  ) {
    return error;
  }
  return Object.assign(
    new TypeError(
      'openRedis: the Redis URL is not valid. Percent-encode special characters in the username and password.',
    ),
    { code: 'ERR_INVALID_URL' },
  );
}

function isUrlWithOptions(
  redis: Exclude<RedisConnection, string>,
): redis is { readonly url: string; readonly options: RedisOptions } {
  return 'url' in redis && typeof redis.url === 'string';
}
