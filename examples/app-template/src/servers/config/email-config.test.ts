import { describe, expect, it } from 'vitest';
import { ConfigError } from './config-error.js';
import { emailConfig } from './email-config.js';

function problems(env: Record<string, string>): readonly string[] {
  try {
    emailConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected ConfigError');
}

describe('emailConfig', () => {
  it('defaults to resend and names every missing variable', () => {
    expect(problems({})).toEqual([
      'FROM_EMAIL: is required.',
      'RESEND_API_KEY: is required.',
    ]);
    expect(problems({ EMAIL_PROVIDER: ' ' })).toEqual([
      'FROM_EMAIL: is required.',
      'RESEND_API_KEY: is required.',
    ]);
  });

  it('reads resend and treats only 1 as sandbox', () => {
    expect(
      emailConfig({
        RESEND_API_KEY: ' rk ',
        FROM_EMAIL: ' ada@example.com ',
        RESEND_SANDBOX: '1',
      }),
    ).toEqual({
      provider: 'resend',
      apiKey: 'rk',
      fromEmail: 'ada@example.com',
      sandbox: true,
    });
    expect(
      emailConfig({
        RESEND_API_KEY: 'rk',
        FROM_EMAIL: 'ada@example.com',
        RESEND_SANDBOX: 'true',
      }),
    ).toEqual({
      provider: 'resend',
      apiKey: 'rk',
      fromEmail: 'ada@example.com',
      sandbox: false,
    });
  });

  it('requires the mailgun pair and FROM_EMAIL', () => {
    expect(problems({ EMAIL_PROVIDER: 'mailgun' })).toEqual([
      'FROM_EMAIL: is required.',
      'MAILGUN_API_KEY: is required.',
      'MAILGUN_DOMAIN: is required.',
    ]);
    expect(
      emailConfig({
        EMAIL_PROVIDER: 'mailgun',
        FROM_EMAIL: 'ada@example.com',
        MAILGUN_API_KEY: 'key',
        MAILGUN_DOMAIN: 'mg.example.com',
      }),
    ).toEqual({
      provider: 'mailgun',
      apiKey: 'key',
      domain: 'mg.example.com',
      fromEmail: 'ada@example.com',
    });
  });

  it('rejects an unknown provider', () => {
    expect(
      problems({ EMAIL_PROVIDER: 'nope', FROM_EMAIL: 'ada@example.com' }),
    ).toEqual(['EMAIL_PROVIDER: must be resend or mailgun.']);
  });
});
