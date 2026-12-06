import { Event } from 'hexok';
import { z } from 'zod';

/** What a webhook subscriber receives when a live post is removed. */
export class SubscriberPostUnpublishedWebhook extends Event(
  'subscriber.post.unpublished',
  z.object({ postId: z.string().min(1), title: z.string().min(1) }),
) {}
