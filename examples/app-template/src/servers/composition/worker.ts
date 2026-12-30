import { pathToFileURL } from 'node:url';
import type { PausableWork } from '@hexok/maintenance';
import { preflight } from '@hexok/preflight';
import { assertDistinctHandlerGroups } from '#adapters/queue/distinct-handler-groups.js';
import { groupOf } from '#adapters/queue/handler-group.js';
import { subscribeHandler } from '#adapters/queue/subscribe-handler.js';
import { pingRedis } from '#adapters/redis/ping-redis.js';
import { emailConfig } from '#config/email-config.js';
import type { Env } from '#config/env.js';
import { loggerConfig } from '#config/logger-config.js';
import { redisConfig } from '#config/redis-config.js';
import { smsConfig } from '#config/sms-config.js';
import { webhookEndpointConfig } from '#config/webhook-endpoint-config.js';
import { webhookSendConfig } from '#config/webhook-send-config.js';
import { composePosts } from '#features/posts/compose.js';
import { composeSubscribers } from '#features/subscribers/compose.js';
import { Membership } from '#shared/services/membership.js';
import { createChannelDeliveryServices } from './channel-delivery.js';
import { createPublishers } from './domain-event-publishers.js';
import { startMaintenance } from './maintenance.js';
import { createRuntime } from './runtime.js';
import { onShutdown } from './shutdown.js';
import { createWebhooks } from './webhooks.js';

export async function main(env: Env): Promise<void> {
  // Config comes first, so one run names every variable that is wrong.
  const { redis, logs, email, sms, webhookSend, webhookEndpoint } =
    await preflight({
      redis: () => redisConfig(env),
      logs: () => loggerConfig(env),
      email: () => emailConfig(env),
      sms: () => smsConfig(env),
      webhookSend: () => webhookSendConfig(env),
      webhookEndpoint: () => webhookEndpointConfig(env),
    });
  await preflight({ redis: (signal) => pingRedis(redis.url, signal) });
  const runtime = await createRuntime({ redis, logger: logs });
  const webhooks = createWebhooks(runtime, {
    ...webhookSend,
    ...webhookEndpoint,
  });
  // Registered before start, so a signal during startup still stops what has started.
  // Domain handlers publish webhooks, so the webhooks queue stops after them.
  let stopMaintenance: (() => Promise<void>) | undefined;
  onShutdown(runtime.logger, async () => {
    await stopMaintenance?.();
    await runtime.stop();
    await webhooks.stop();
  });
  // Publishing needs a started queue, so both queues stay started through maintenance. Only the work stops.
  await webhooks.queue.start();
  await runtime.domainEventsQueue.start();

  const {
    email: emailSender,
    sms: smsSender,
    from,
  } = await createChannelDeliveryServices(runtime, { email, sms });
  const { domainEvents } = createPublishers(runtime);
  const posts = composePosts({
    posts: runtime.posts,
    membership: new Membership({ users: runtime.users }),
    organizations: runtime.organizations,
    domainEvents,
    logger: runtime.logger,
    delivery: {
      subscribers: runtime.subscribers,
      email: emailSender,
      sms: smsSender,
      from,
      webhooks: webhooks.webhooks,
    },
  });
  const subscribers = composeSubscribers({
    subscribers: runtime.subscribers,
    organizations: runtime.organizations,
    domainEvents,
    checkWebhookUrl: (url) => webhooks.webhooks.checkUrl(url),
    delivery: {
      email: emailSender,
      sms: smsSender,
      from,
      logger: runtime.logger,
      webhooks: webhooks.webhooks,
    },
  });
  const domainQueueHandlers = [
    posts.emailSubscribers,
    posts.emailUnpublished,
    subscribers.welcome,
    posts.postPublishedWebhook,
    posts.subscriberPostPublishedWebhook,
    posts.subscriberPostUnpublishedWebhook,
  ];

  assertDistinctHandlerGroups(domainQueueHandlers);

  /** Domain handlers publish webhooks and scheduled jobs publish domain events, so each starts after what it feeds and pauses before it. */
  const work: PausableWork = {
    async resume() {
      await webhooks.webhooks.start();
      const subscriptions: Array<{ topic: string; group: string }> = [];
      for (const handler of domainQueueHandlers) {
        subscriptions.push(
          await subscribeHandler(runtime.domainEventsQueue, handler, {
            maxDeliveries: 'unlimited',
            quarantine: runtime.quarantine,
            logger: runtime.logger,
          }),
        );
      }
      const schedule = runtime.scheduleCoordinator;
      await schedule.start();
      schedule.register(subscribers.reminder.registration());
      schedule.register(posts.publishDuePosts.registration());
      runtime.logger.info('worker running', { subscriptions });
    },
    async pause() {
      await runtime.scheduleCoordinator.stop();
      await Promise.all(
        domainQueueHandlers.map((handler) =>
          runtime.domainEventsQueue.unsubscribe(handler.event.token, {
            consumerGroup: groupOf(handler),
          }),
        ),
      );
      await webhooks.webhooks.stop();
      runtime.logger.info('worker paused');
    },
  };
  const { maintenance, stop } = await startMaintenance(runtime);
  stopMaintenance = stop;
  await maintenance.pausable(work);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const env = process.env;
  main(env).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
