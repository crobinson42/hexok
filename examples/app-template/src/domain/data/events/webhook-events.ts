import { EventCatalog } from 'hexok';
import { PostPublishedWebhook } from './post-published-webhook.js';
import { SubscriberPostPublishedWebhook } from './subscriber-post-published-webhook.js';
import { SubscriberPostUnpublishedWebhook } from './subscriber-post-unpublished-webhook.js';
import { SubscriberReminderWebhook } from './subscriber-reminder-webhook.js';
import { SubscriberWelcomeWebhook } from './subscriber-welcome-webhook.js';

/**
 * Events the blog offers to customer endpoints. Kept apart from `DomainEvents`, so internal fields such as `emailSubscribers` never leave.
 * Subscriber events are the notification channel. `post.published` is the product endpoint, registered from the environment.
 */
export class WebhookEvents extends EventCatalog('webhooks', {
  postPublished: PostPublishedWebhook,
  subscriberPostPublished: SubscriberPostPublishedWebhook,
  subscriberPostUnpublished: SubscriberPostUnpublishedWebhook,
  subscriberWelcome: SubscriberWelcomeWebhook,
  subscriberReminder: SubscriberReminderWebhook,
}) {}
