import { EventHandler } from 'hexok';
import { PostPublishedEvent } from '#data/events/post-published.js';
import { SubscriberPostPublishedWebhook } from '#data/events/subscriber-post-published-webhook.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';

/**
 * One publish when subscribers should be told. The endpoint port fans out to webhook subscribers.
 * The `eventId` is not the product webhook's id, so a receiver does not dedupe one against the other.
 */
export class SubscriberPostPublishedWebhookHandler extends EventHandler(
  'posts.subscriberPostPublishedWebhook',
  PostPublishedEvent,
) {
  constructor(private readonly deps: { webhooks: WebhookPublisher }) {
    super();
  }

  async handle(event: PostPublishedEvent): Promise<void> {
    if (!event.payload.emailSubscribers) return;
    await this.deps.webhooks.publish({
      organizationId: event.payload.organizationId,
      eventId: `${SubscriberPostPublishedWebhook.token}:${event.payload.postId}`,
      event: new SubscriberPostPublishedWebhook({
        postId: event.payload.postId,
        title: event.payload.title,
      }),
    });
  }
}
