import type { Env } from './env.js';
import { read } from './read.js';

export type WebhookSendConfig = {
  readonly httpsOnly: boolean;
  readonly allowPrivate: boolean;
};

/**
 * SSRF flags for HTTP and the worker. `WEBHOOKS_ALLOW_PRIVATE=1` allows
 * plain http and private addresses. Any other value keeps both strict.
 */
export function webhookSendConfig(env: Env): WebhookSendConfig {
  const allowPrivate = read(env, 'WEBHOOKS_ALLOW_PRIVATE') === '1';
  return { httpsOnly: !allowPrivate, allowPrivate };
}
