import { SubscriberPostPublishedWebhook } from './subscriber-post-published-webhook.js';
import { SubscriberPostUnpublishedWebhook } from './subscriber-post-unpublished-webhook.js';
import { SubscriberReminderWebhook } from './subscriber-reminder-webhook.js';
import { SubscriberWelcomeWebhook } from './subscriber-welcome-webhook.js';

/** Event tokens a webhook subscriber receives. The env endpoint is not in this list. */
const subscriberWebhookEventTypes = [
  SubscriberPostPublishedWebhook.token,
  SubscriberPostUnpublishedWebhook.token,
  SubscriberWelcomeWebhook.token,
  SubscriberReminderWebhook.token,
] as const;

export function isSubscriberWebhookEvent(eventType: string): boolean {
  return (subscriberWebhookEventTypes as readonly string[]).includes(eventType);
}
