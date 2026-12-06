import type { EmailAddress, EmailSender } from '@hexok/email';
import type { Logger } from '@hexok/logger';
import type { SmsSender } from '@hexok/sms';
import type { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { SubscriberRepository } from '#shared/ports/subscriber-repository.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';
import { SubscribeToPosts } from './api/commands/subscribe.js';
import { WelcomeSubscriberHandler } from './event-handlers/welcome-subscriber.js';
import type { CheckWebhookUrl } from './ports/check-webhook-url.js';
import { SubscriberReminder } from './scheduled/subscriber-reminder.js';

export type SubscribersDeps = {
  subscribers: SubscriberRepository;
  organizations: OrganizationRepository;
  domainEvents: DomainEventPublisher;
  checkWebhookUrl: CheckWebhookUrl;
};

/** Mail, SMS, and webhooks. HTTP omits this, so it never reads the mail env. */
export type SubscriberDelivery = {
  email: EmailSender;
  sms: SmsSender;
  from: EmailAddress;
  logger: Logger;
  webhooks: WebhookPublisher;
};

export type SubscribersCore = ReturnType<typeof subscribersCore>;
export type SubscribersDelivery = ReturnType<typeof subscribersDelivery>;

export function composeSubscribers(deps: SubscribersDeps): SubscribersCore;
export function composeSubscribers(
  deps: SubscribersDeps & { readonly delivery: SubscriberDelivery },
): SubscribersCore & SubscribersDelivery;
export function composeSubscribers(
  deps: SubscribersDeps & { readonly delivery?: SubscriberDelivery },
): SubscribersCore & SubscribersDelivery {
  const core = subscribersCore(deps);
  if (deps.delivery === undefined) {
    return core as SubscribersCore & SubscribersDelivery;
  }
  return { ...core, ...subscribersDelivery(deps.subscribers, deps.delivery) };
}

function subscribersCore(deps: SubscribersDeps) {
  return {
    subscribeToPosts: new SubscribeToPosts({
      subscribers: deps.subscribers,
      organizations: deps.organizations,
      domainEvents: deps.domainEvents,
      checkWebhookUrl: deps.checkWebhookUrl,
    }),
  };
}

function subscribersDelivery(
  subscribers: SubscriberRepository,
  delivery: SubscriberDelivery,
) {
  return {
    welcome: new WelcomeSubscriberHandler({
      email: delivery.email,
      sms: delivery.sms,
      from: delivery.from,
      logger: delivery.logger,
      webhooks: delivery.webhooks,
    }),
    reminder: new SubscriberReminder({
      subscribers,
      email: delivery.email,
      sms: delivery.sms,
      from: delivery.from,
      logger: delivery.logger,
      webhooks: delivery.webhooks,
    }),
  };
}
