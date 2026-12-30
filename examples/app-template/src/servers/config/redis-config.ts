import { ConfigError } from './config-error.js';
import type { Env } from './env.js';
import { read } from './read.js';

export type RedisConfig = {
  readonly url: string;
};

/** `REDIS_URL`. It is required: a default would send a deploy that forgot it to a Redis that is not there. */
export function redisConfig(env: Env): RedisConfig {
  const url = read(env, 'REDIS_URL');
  if (url === undefined) throw new ConfigError(['REDIS_URL: is required.']);
  return { url };
}
