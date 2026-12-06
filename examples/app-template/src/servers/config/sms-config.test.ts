import { describe, expect, it } from 'vitest';
import { ConfigError } from './config-error.js';
import { smsConfig } from './sms-config.js';

function problems(env: Record<string, string>): readonly string[] {
  try {
    smsConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected ConfigError');
}

describe('smsConfig', () => {
  it('selects the console when the sid is unset, even with a leftover token', () => {
    expect(smsConfig({})).toEqual({ provider: 'console' });
    expect(smsConfig({ TWILIO_ACCOUNT_SID: ' ' })).toEqual({
      provider: 'console',
    });
    expect(
      smsConfig({ TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15550001111' }),
    ).toEqual({ provider: 'console' });
  });

  it('names both missing twilio variables', () => {
    expect(problems({ TWILIO_ACCOUNT_SID: 'AC1' })).toEqual([
      'TWILIO_AUTH_TOKEN: is required.',
      'TWILIO_FROM: is required.',
    ]);
  });

  it('reads a complete twilio triple', () => {
    expect(
      smsConfig({
        TWILIO_ACCOUNT_SID: ' AC1 ',
        TWILIO_AUTH_TOKEN: 'tok',
        TWILIO_FROM: ' +15550001111 ',
      }),
    ).toEqual({
      provider: 'twilio',
      accountSid: 'AC1',
      authToken: 'tok',
      from: '+15550001111',
    });
  });
});
