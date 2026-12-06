import { pathToFileURL } from 'node:url';
import { assertDistinctHandlerGroups } from '#adapters/queue/distinct-handler-groups.js';
import { subscribeHandler } from '#adapters/queue/subscribe-handler.js';
import { emailConfig } from '#config/email-config.js';
import type { Env } from '#config/env.js';
import { loggerConfig } from '#config/logger-config.js';
import { redisConfig } from '#config/redis-config.js';
import { smsConfig } from '#config/sms-config.js';
import { webhookEndpointConfig } from '#config/webhook-endpoint-config.js';
import { webhookSendConfig } from '#config/webhook-send-config.js';
import { composePosts } from '#features/posts/compose.js';
import { composeSubscribers } from '#features/subscribers/compose.js';
import { createChannelDeliveryServices } from './channel-delivery.js';
import { createPublishers } from './domain-event-publishers.js';
import { createRuntime } from './runtime.js';
import { onShutdown } from './shutdown.js';
import { createWebhooks } from './webhooks.js';

export async function main(env: Env): Promise<void> {
  const redis = redisConfig(env);
  const logs = loggerConfig(env);
  const email = emailConfig(env);
  const sms = smsConfig(env);
  const webhookSend = webhookSendConfig(env);
  const webhookEndpoint = webhookEndpointConfig(env);
  const runtime = await createRuntime({ redis, logger: logs });
  const webhooks = createWebhooks(runtime, {
    ...webhookSend,
    ...webhookEndpoint,
  });
  // Registered before start, so a signal during startup still stops what has started.
  // Domain handlers publish webhooks, so the webhooks queue stops after them.
  onShutdown(runtime.logger, async () => {
    await runtime.stop();
    await webhooks.stop();
  });
  /** Adapters connect in `start`. `register` and `subscribe` need that connection. Scheduled jobs publish to the queue, so the queue starts first and stops last. */
  await webhooks.queue.start();
  await webhooks.webhooks.start();
  await runtime.domainEventsQueue.start();
  await runtime.scheduleCoordinator.start();

  const {
    email: emailSender,
    sms: smsSender,
    from,
  } = await createChannelDeliveryServices(runtime, { email, sms });
  const { domainEvents } = createPublishers(runtime);
  const posts = composePosts({
    posts: runtime.posts,
    users: runtime.users,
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

  runtime.scheduleCoordinator.register(subscribers.reminder.registration());
  runtime.scheduleCoordinator.register(posts.publishDuePosts.registration());
  runtime.scheduleCoordinator.register({
    name: 'queue.maintain',
    cron: '15 * * * *',
    timezone: 'UTC',
    onTick: async ({ signal }) => {
      if (signal.aborted) return;
      await runtime.domainEventsQueue.maintain({
        dryRun: false,
        idleConsumerMs: 3_600_000,
      });
    },
  });

  assertDistinctHandlerGroups(domainQueueHandlers);

  const subscriptions: Array<{ topic: string; group: string }> = [];
  for (const handler of domainQueueHandlers) {
    subscriptions.push(
      await subscribeHandler(runtime.domainEventsQueue, handler, {
        maxDeliveries: 'unlimited',
      }),
    );
  }

  runtime.logger.info('domain events queue subscriptions', { subscriptions });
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
