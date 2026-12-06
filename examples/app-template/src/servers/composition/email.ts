import type { EmailAddress, EmailSender } from '@hexok/email';
import { MailgunEmailSender, type MailgunLike } from '@hexok/email-mailgun';
import { ResendEmailSender, type ResendLike } from '@hexok/email-resend';
import type { Logger } from '@hexok/logger';
import type { MemoryQuarantine } from '@hexok/quarantine';
import type { EmailConfig } from '#config/email-config.js';
import { load as loadPackage } from '#config/load-package.js';

type Load = (name: string) => Promise<unknown>;

/** Builds the worker's mail sender from parsed config. The display name is Blog. */
export async function createEmailService(
  config: EmailConfig,
  deps: {
    logger: Logger;
    quarantine: MemoryQuarantine;
    load?: Load;
  },
): Promise<{
  email: EmailSender;
  from: EmailAddress;
}> {
  const load = deps.load ?? loadPackage;
  const from = { email: config.fromEmail, name: 'Blog' };
  if (config.provider === 'resend') {
    const mod = (await load('resend')) as {
      Resend: new (key: string) => ResendLike;
    };
    return {
      email: new ResendEmailSender({
        client: new mod.Resend(config.apiKey),
        sandbox: config.sandbox,
        logger: deps.logger,
        quarantine: deps.quarantine,
      }),
      from,
    };
  }
  const mailgunMod = (await load('mailgun.js')) as {
    default: new (
      form: unknown,
    ) => {
      client(options: { username: string; key: string }): MailgunLike;
    };
  };
  const formMod = (await load('form-data')) as { default: new () => unknown };
  const client = new mailgunMod.default(new formMod.default()).client({
    username: 'api',
    key: config.apiKey,
  });
  return {
    email: new MailgunEmailSender({
      client,
      domain: config.domain,
      logger: deps.logger,
      quarantine: deps.quarantine,
    }),
    from,
  };
}
