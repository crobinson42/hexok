import { Event } from 'hexok';
import { z } from 'zod';

/** What a webhook subscriber receives when a post goes live. Not the product event: a shared `eventId` would make a receiver dedupe one against the other. */
export class SubscriberPostPublishedWebhook extends Event(
  'subscriber.post.published',
  z.object({ postId: z.string().min(1), title: z.string().min(1) }),
) {}
