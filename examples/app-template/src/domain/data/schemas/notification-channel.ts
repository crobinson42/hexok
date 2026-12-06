import { z } from 'zod';

export const notificationChannels = ['email', 'sms', 'webhook'] as const;

export const notificationChannelSchema = z.enum(notificationChannels);

export type NotificationChannel = z.infer<typeof notificationChannelSchema>;
