import type { EmailAddress, EmailSender } from '@hexok/email';
import { EmailError } from '@hexok/email';
import type { Logger } from '@hexok/logger';
import { SmsError, type SmsSender } from '@hexok/sms';
import type { UseCase } from 'hexok';
import type { SubscriberEntity } from '#data/entities/subscriber.js';
import { SubscriberReminderWebhook } from '#data/events/subscriber-reminder-webhook.js';
import type { InternalUseCase } from '#shared/internal-use-case.js';
import type { SubscriberRepository } from '#shared/ports/subscriber-repository.js';
import type { WebhookPublisher } from '#shared/ports/webhook-publisher.js';
import { ScheduledUseCase } from '#shared/scheduled-use-case.js';

const REMINDER = {
  subject: 'Posts you follow',
  body: 'A published post is waiting.',
};

/**
 * Daily UTC job. Register the instance: `schedule.register(reminder.registration())`.
 * `execute` accepts only `InternalUseCase.call()`, which `registration()` supplies.
 */
export class SubscriberReminder extends ScheduledUseCase('subscribers.remind', {
  name: 'subscriber-reminder',
  cron: '0 0 * * *',
  timezone: 'UTC',
}) {
  constructor(
    private readonly deps: {
      subscribers: SubscriberRepository;
      email: EmailSender;
      sms: SmsSender;
      from: EmailAddress;
      logger: Logger;
      webhooks: WebhookPublisher;
    },
  ) {
    super();
  }

  async execute(ctx: UseCase.Ctx<typeof InternalUseCase>): Promise<number> {
    if (ctx.signal?.aborted) return 0;
    const day = new Date().toISOString().slice(0, 10);
    const listed = await this.deps.subscribers.list();
    const organizationIds = [
      ...new Set(listed.map((subscriber) => subscriber.props.organizationId)),
    ];
    // One publish per tenant. The endpoint port fans out. A throw fails the tick, and a missed day is not replayed.
    for (const organizationId of organizationIds) {
      await this.deps.webhooks.publish({
        organizationId,
        eventId: `${SubscriberReminderWebhook.token}:${day}:${organizationId}`,
        event: new SubscriberReminderWebhook({ day }),
      });
    }
    let delivered = 0;
    for (const subscriber of listed) {
      if (ctx.signal?.aborted) break;
      await this.#send(
        subscriber,
        {
          subject: REMINDER.subject,
          text: REMINDER.body,
          idempotencyKey: `subscribers.remind:${day}:${subscriber.props.id}`,
        },
        ctx.signal,
      );
      delivered += 1;
    }
    return delivered;
  }

  /**
   * Email when this subscriber chose email. SMS when they chose SMS.
   * A rejected email or any SMS error is logged. `Unavailable` and
   * `RateLimited` from mail still throw, so the queue retries.
   */
  async #send(
    subscriber: SubscriberEntity,
    message: { subject: string; text: string; idempotencyKey: string },
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const log = { subscriberId: subscriber.props.id };
    const email = subscriber.props.email;
    if (subscriber.props.channels.includes('email') && email !== '') {
      try {
        await this.deps.email.send({
          to: [email],
          from: this.deps.from,
          subject: message.subject,
          text: message.text,
          idempotencyKey: message.idempotencyKey,
        });
      } catch (error) {
        if (!EmailError.is(error)) throw error;
        if (error.code === 'RateLimited' || error.code === 'Unavailable') {
          throw error;
        }
        this.deps.logger.error(error, log);
      }
    }
    if (signal?.aborted) return;
    const phone = subscriber.props.phone;
    if (subscriber.props.channels.includes('sms') && phone !== undefined) {
      try {
        await this.deps.sms.send({ to: phone, body: message.text });
      } catch (error) {
        if (!SmsError.is(error)) throw error;
        this.deps.logger.error(error, log);
      }
    }
  }
}
