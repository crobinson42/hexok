import { Event } from 'hexok';
import { z } from 'zod';

/** What a customer's endpoint receives when a post goes live. */
export class PostPublishedWebhook extends Event(
  'post.published',
  z.object({ postId: z.string().min(1), title: z.string().min(1) }),
) {}
