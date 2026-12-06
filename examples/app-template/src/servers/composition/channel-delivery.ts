import type { EmailAddress, EmailSender } from '@hexok/email';
import type { Logger } from '@hexok/logger';
import type { MemoryQuarantine } from '@hexok/quarantine';
import type { SmsSender } from '@hexok/sms';
import type { EmailConfig } from '#config/email-config.js';
import type { SmsConfig } from '#config/sms-config.js';
import { createEmailService } from './email.js';
import { createSmsService } from './sms.js';

/**
 * Mail and SMS senders. Only the worker sends, so only the worker parses
 * the mail and SMS config and passes it here.
 */
export async function createChannelDeliveryServices(
  runtime: {
    logger: Logger;
    quarantine: MemoryQuarantine;
  },
  config: { email: EmailConfig; sms: SmsConfig },
): Promise<{
  email: EmailSender;
  sms: SmsSender;
  from: EmailAddress;
}> {
  const email = await createEmailService(config.email, {
    logger: runtime.logger,
    quarantine: runtime.quarantine,
  });
  return {
    email: email.email,
    sms: await createSmsService(config.sms, {
      logger: runtime.logger,
      quarantine: runtime.quarantine,
    }),
    from: email.from,
  };
}
