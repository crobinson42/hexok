import { ConfigError } from './config-error.js';
import type { Env } from './env.js';
import { read } from './read.js';

const DEFAULT_PORT = 3000;

export type HttpConfig = {
  readonly port: number;
};

/** `PORT`, or 3000 when that variable is unset or blank. */
export function httpConfig(env: Env): HttpConfig {
  const raw = read(env, 'PORT');
  if (raw === undefined) return { port: DEFAULT_PORT };
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(['PORT: must be a whole number from 1 to 65535.']);
  }
  return { port };
}
