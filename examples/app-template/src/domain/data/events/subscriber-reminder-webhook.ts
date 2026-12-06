import { Event } from 'hexok';
import { z } from 'zod';

/** What a webhook subscriber receives from the daily reminder. */
export class SubscriberReminderWebhook extends Event(
  'subscriber.reminder',
  z.object({ day: z.string().min(1) }),
) {}
