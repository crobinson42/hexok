import type { Logger } from '@hexok/logger';
import { RedisQueue } from '@hexok/queue-redis';
import { Webhooks } from '@hexok/webhooks';
import { MemoryWebhookEndpoints } from '#adapters/webhooks/memory-webhook-endpoints.js';
import type { WebhookSendConfig } from '#config/webhook-send-config.js';
import { WebhookEvents } from '#data/events/webhook-events.js';

/**
 * HTTP checks a subscribe URL with the worker's SSRF options. The queue is not started.
 * `checkUrl` does not use it.
 */
export function createWebhookUrlChecker(
  runtime: {
    redisUrl: string;
    logger: Logger;
  },
  send: WebhookSendConfig,
): (url: string) => Promise<void> {
  const logger = runtime.logger.child({ component: 'webhooks' });
  const webhooks = new Webhooks(
    {
      events: WebhookEvents,
      queue: new RedisQueue({
        redis: runtime.redisUrl,
        keepUnfinishedFor: { days: 7 },
        logger,
      }),
      endpoints: new MemoryWebhookEndpoints(),
      logger,
    },
    { httpsOnly: send.httpsOnly, allowPrivate: send.allowPrivate },
  );
  return (url) => webhooks.checkUrl(url);
}
