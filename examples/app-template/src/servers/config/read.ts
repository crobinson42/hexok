import type { Env } from './env.js';

/** The trimmed value, or `undefined` when the variable is missing or blank. */
export function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  if (value === undefined || value === '') return undefined;
  return value;
}
