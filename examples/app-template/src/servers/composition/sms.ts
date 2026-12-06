import type { Logger } from '@hexok/logger';
import type { MemoryQuarantine } from '@hexok/quarantine';
import type { SmsSender } from '@hexok/sms';
import { type TwilioLike, TwilioSmsSender } from '@hexok/sms-twilio';
import { ConsoleSms } from '#adapters/sms/console-sms.js';
import { load as loadPackage } from '#config/load-package.js';
import type { SmsConfig } from '#config/sms-config.js';

type Load = (name: string) => Promise<unknown>;

/** Builds the worker's SMS sender from parsed config. Console needs no SDK. */
export async function createSmsService(
  config: SmsConfig,
  deps: {
    logger: Logger;
    quarantine: MemoryQuarantine;
    load?: Load;
  },
): Promise<SmsSender> {
  if (config.provider === 'console') return new ConsoleSms();
  const load = deps.load ?? loadPackage;
  const twilioMod = (await load('twilio')) as {
    default: (accountSid: string, authToken: string) => TwilioLike;
  };
  return new TwilioSmsSender({
    client: twilioMod.default(config.accountSid, config.authToken),
    from: config.from,
    logger: deps.logger,
    quarantine: deps.quarantine,
  });
}
