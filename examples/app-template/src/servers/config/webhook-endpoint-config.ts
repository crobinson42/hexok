import { ConfigError } from './config-error.js';
import type { Env } from './env.js';
import { read } from './read.js';

export type WebhookEndpointConfig = {
  readonly productEndpoint?: {
    readonly url: string;
    readonly secret: string;
  };
};

/**
 * The worker's product endpoint for `post.published`. No `WEBHOOK_URL`
 * registers nothing. A url requires `WEBHOOK_SECRET`. A secret alone is ignored.
 */
export function webhookEndpointConfig(env: Env): WebhookEndpointConfig {
  const url = read(env, 'WEBHOOK_URL');
  if (url === undefined) return {};
  const secret = read(env, 'WEBHOOK_SECRET');
  if (secret === undefined) {
    throw new ConfigError(['WEBHOOK_SECRET: is required.']);
  }
  return { productEndpoint: { url, secret } };
}
