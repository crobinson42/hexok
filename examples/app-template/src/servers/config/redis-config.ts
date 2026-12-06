import type { Env } from './env.js';
import { read } from './read.js';

const DEFAULT_REDIS_URL = 'redis://127.0.0.1:6379';

export type RedisConfig = {
  readonly url: string;
};

/** `REDIS_URL`, or the local Redis when that variable is unset or blank. */
export function redisConfig(env: Env): RedisConfig {
  return { url: read(env, 'REDIS_URL') ?? DEFAULT_REDIS_URL };
}
