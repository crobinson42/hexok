import type { Logger } from '@hexok/logger';
import { RedisQueue } from '@hexok/queue-redis';
import { Webhooks } from '@hexok/webhooks';
import type { EventInstance } from 'hexok';
import { demoOrganization } from '#adapters/auth/demo-organization.js';
import { BlogWebhookEndpoints } from '#adapters/webhooks/blog-webhook-endpoints.js';
import { MemoryWebhookEndpoints } from '#adapters/webhooks/memory-webhook-endpoints.js';
import type { WebhookEndpointConfig } from '#config/webhook-endpoint-config.js';
import type { WebhookSendConfig } from '#config/webhook-send-config.js';
import { WebhookEvents } from '#data/events/webhook-events.js';
import type { SubscriberRepository } from '#shared/ports/subscriber-repository.js';

export interface WebhooksRuntime {
  readonly queue: RedisQueue;
  readonly endpoints: BlogWebhookEndpoints;
  readonly webhooks: Webhooks<EventInstance<typeof WebhookEvents>>;
  /** Stops the sender, then its queue. */
  stop(): Promise<void>;
}

/**
 * The webhook sender on its own queue. Only the worker sends.
 * `productEndpoint` registers one product endpoint for `post.published`.
 * Webhook subscribers are read from the subscriber store, not from that endpoint.
 * `allowPrivate` allows plain http and private addresses, for a receiver on this machine.
 */
export function createWebhooks(
  runtime: {
    redisUrl: string;
    logger: Logger;
    subscribers: SubscriberRepository;
  },
  config: WebhookSendConfig & WebhookEndpointConfig,
): WebhooksRuntime {
  const logger = runtime.logger.child({ component: 'webhooks' });
  const queue = new RedisQueue({
    redis: runtime.redisUrl,
    keyPrefix: 'webhooks:',
    delayedPrefix: 'webhooks-delayed:',
    // Acknowledged entries count against maxLen until the age trim. Size maxLen as peak entries per second times retention.
    retentionMs: 3_600_000,
    maxLen: 100_000,
    // The 15 s send deadline plus two 10 s hooks.
    stopTimeoutMs: 35_000,
    logger,
  });
  const product = new MemoryWebhookEndpoints();
  const endpoint = config.productEndpoint;
  if (endpoint !== undefined) {
    product.add(
      demoOrganization.id,
      { id: 'env', url: endpoint.url, secrets: [endpoint.secret] },
      ['post.published'],
    );
  }
  const endpoints = new BlogWebhookEndpoints({
    product,
    subscribers: runtime.subscribers,
  });
  const webhooks = new Webhooks(
    {
      events: WebhookEvents,
      queue,
      endpoints,
      logger,
      hooks: {
        onWebhookSuccess: (call, result) => {
          logger.info('webhook delivered', {
            deliveryId: call.deliveryId,
            endpointId: call.endpoint.id,
            attempt: call.attempt,
            status: result.status,
            durationMs: result.durationMs,
          });
        },
        onWebhookFailure: async (call, result, info) => {
          logger.warn('webhook failed', {
            deliveryId: call.deliveryId,
            endpointId: call.endpoint.id,
            attempt: info.attempt,
            status: result.status,
            error: result.error,
            exhausted: info.exhausted,
            nextAttemptAt: info.nextAttemptAt?.toISOString(),
          });
          if (info.gone) {
            await endpoints.disable(call.organizationId, call.endpoint.id);
          }
        },
      },
    },
    { httpsOnly: config.httpsOnly, allowPrivate: config.allowPrivate },
  );
  return {
    queue,
    endpoints,
    webhooks,
    async stop() {
      await webhooks.stop();
      await queue.stop();
    },
  };
}
