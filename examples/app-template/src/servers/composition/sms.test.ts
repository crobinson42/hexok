import { NoopLogger } from '@hexok/logger';
import { MemoryQuarantine } from '@hexok/quarantine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleSms } from '#adapters/sms/console-sms.js';
import { createSmsService } from './sms.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createSmsService', () => {
  it('builds the console sender from config and ignores the environment', async () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC_from_env');
    vi.stubEnv('TWILIO_AUTH_TOKEN', 'tok_from_env');
    vi.stubEnv('TWILIO_FROM', '+1999');
    const sms = await createSmsService(
      { provider: 'console' },
      { logger: new NoopLogger(), quarantine: new MemoryQuarantine() },
    );
    expect(sms).toBeInstanceOf(ConsoleSms);
  });

  it('builds Twilio from the config object', async () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', 'AC_from_env');
    const opened: Array<{ sid: string; token: string }> = [];
    const sent: Array<{ to: string; from: string; body: string }> = [];
    const sms = await createSmsService(
      {
        provider: 'twilio',
        accountSid: 'AC_config',
        authToken: 'tok_config',
        from: '+15550001111',
      },
      {
        logger: new NoopLogger(),
        quarantine: new MemoryQuarantine(),
        load: async () => ({
          default(sid: string, token: string) {
            opened.push({ sid, token });
            return {
              messages: {
                create: async (body: {
                  to: string;
                  from: string;
                  body: string;
                }) => {
                  sent.push(body);
                  return { sid: 'SM1', dateCreated: new Date('2020-01-01') };
                },
              },
            };
          },
        }),
      },
    );
    await sms.send({ to: '+15550002222', body: 'hello' });
    expect(opened).toEqual([{ sid: 'AC_config', token: 'tok_config' }]);
    expect(sent).toEqual([
      { to: '+15550002222', from: '+15550001111', body: 'hello' },
    ]);
  });
});
