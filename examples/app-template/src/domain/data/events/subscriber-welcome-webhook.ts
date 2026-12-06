import { Event } from 'hexok';
import { z } from 'zod';

/** What a webhook subscriber receives when they join. One endpoint, not a fan-out. */
export class SubscriberWelcomeWebhook extends Event(
  'subscriber.welcome',
  z.object({ subscriberId: z.string().min(1) }),
) {}
