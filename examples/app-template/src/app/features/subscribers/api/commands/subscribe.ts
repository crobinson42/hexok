import { randomUUID } from 'node:crypto';
import { generateSecret, WebhookError } from '@hexok/webhooks';
import type { UseCase } from 'hexok';
import { z } from 'zod';
import { SubscriberEntity } from '#data/entities/subscriber.js';
import { DomainError } from '#data/errors/domain.js';
import { SubscriberJoinedEvent } from '#data/events/subscriber-joined.js';
import {
  type NotificationChannel,
  notificationChannelSchema,
  notificationChannels,
} from '#data/schemas/notification-channel.js';
import type { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { SubscriberRepository } from '#shared/ports/subscriber-repository.js';
import { PublicUseCase } from '#shared/public-use-case.js';
import type { CheckWebhookUrl } from '../../ports/check-webhook-url.js';

/** Omitted `channels` means email. Channel rules are checked in `execute`. */
export const subscribeToPostsInput = z.object({
  organizationId: z.string().min(1),
  email: z.string().email(),
  phone: z.string().trim().optional(),
  url: z.string().trim().optional(),
  channels: z.array(notificationChannelSchema).default(['email']),
});

export type SubscribeToPostsInput = z.infer<typeof subscribeToPostsInput>;

export class SubscribeToPosts extends PublicUseCase('subscribers.subscribe', {
  input: subscribeToPostsInput,
}) {
  constructor(
    private readonly deps: {
      subscribers: SubscriberRepository;
      organizations: OrganizationRepository;
      domainEvents: DomainEventPublisher;
      checkWebhookUrl: CheckWebhookUrl;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof PublicUseCase>,
    input: z.output<typeof subscribeToPostsInput>,
  ): Promise<SubscriberEntity> {
    const organization = await this.deps.organizations.get(
      input.organizationId,
    );
    if (organization === null) {
      throw DomainError.OrganizationNotFound({ id: input.organizationId });
    }
    const existing = await this.deps.subscribers.getByEmail(
      input.organizationId,
      input.email,
    );
    if (existing !== null) {
      return existing;
    }
    const channels = normalizeChannels(input.channels);
    const phone = input.phone;
    if (channels.includes('sms') && (phone === undefined || phone === '')) {
      throw DomainError.SmsRequiresPhone();
    }
    const webhookUrl = webhookUrlOf(channels, input.url);
    if (webhookUrl !== undefined) {
      await rejectUnsafeUrl(this.deps.checkWebhookUrl, webhookUrl);
    }
    const subscriber = SubscriberEntity.create({
      id: randomUUID(),
      organizationId: input.organizationId,
      email: input.email,
      channels,
      ...(phone === undefined || phone === '' ? {} : { phone }),
      ...(webhookUrl === undefined
        ? {}
        : { webhookUrl, webhookSecret: generateSecret() }),
    });
    await this.deps.subscribers.save(subscriber);
    await this.deps.domainEvents.publish(
      new SubscriberJoinedEvent({
        subscriberId: subscriber.props.id,
        organizationId: subscriber.props.organizationId,
        email: subscriber.props.email,
        channels: [...subscriber.props.channels],
        ...(subscriber.props.phone === undefined
          ? {}
          : { phone: subscriber.props.phone }),
      }),
    );
    return subscriber;
  }
}

function webhookUrlOf(
  channels: readonly NotificationChannel[],
  url: string | undefined,
): string | undefined {
  if (!channels.includes('webhook')) return undefined;
  if (url === undefined || url === '') throw DomainError.WebhookRequiresUrl();
  return url;
}

async function rejectUnsafeUrl(
  check: CheckWebhookUrl,
  url: string,
): Promise<void> {
  try {
    await check(url);
  } catch (error) {
    if (WebhookError.is(error) && error.code === 'UnsafeUrl') {
      throw DomainError.WebhookUrlRejected({ reason: error.data.reason });
    }
    throw error;
  }
}

function normalizeChannels(
  channels: readonly NotificationChannel[],
): NotificationChannel[] {
  if (channels.length === 0) throw DomainError.ChannelsRequired();
  if (
    channels.some((channel) => !notificationChannels.includes(channel)) ||
    new Set(channels).size !== channels.length
  ) {
    throw DomainError.ChannelsInvalid();
  }
  return [...channels];
}
