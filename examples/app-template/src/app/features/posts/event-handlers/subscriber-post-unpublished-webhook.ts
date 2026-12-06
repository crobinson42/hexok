import { EventHandler } from 'hexok';
import { PostUnpublishedEvent } from '#data/events/post-unpublished.js';
import { SubscriberPostUnpublishedWebhook } from '#data/events/subscriber-post-unpublished-webhook.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';

/** One publish. The endpoint port fans out to webhook subscribers. */
export class SubscriberPostUnpublishedWebhookHandler extends EventHandler(
  'posts.subscriberPostUnpublishedWebhook',
  PostUnpublishedEvent,
) {
  constructor(private readonly deps: { webhooks: WebhookPublisher }) {
    super();
  }

  async handle(event: PostUnpublishedEvent): Promise<void> {
    await this.deps.webhooks.publish({
      organizationId: event.payload.organizationId,
      eventId: `${SubscriberPostUnpublishedWebhook.token}:${event.payload.postId}`,
      event: new SubscriberPostUnpublishedWebhook({
        postId: event.payload.postId,
        title: event.payload.title,
      }),
    });
  }
}
