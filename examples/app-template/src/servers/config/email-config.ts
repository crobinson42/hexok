import { ConfigError } from './config-error.js';
import type { Env } from './env.js';
import { read } from './read.js';

export type EmailConfig =
  | {
      readonly provider: 'resend';
      readonly apiKey: string;
      readonly fromEmail: string;
      readonly sandbox: boolean;
    }
  | {
      readonly provider: 'mailgun';
      readonly apiKey: string;
      readonly domain: string;
      readonly fromEmail: string;
    };

/**
 * Mail for the worker. `EMAIL_PROVIDER` defaults to `resend`.
 * `RESEND_SANDBOX=1` is the only sandbox value. The display name is not here.
 */
export function emailConfig(env: Env): EmailConfig {
  const problems: string[] = [];
  const provider = read(env, 'EMAIL_PROVIDER') ?? 'resend';
  const fromEmail = read(env, 'FROM_EMAIL');
  if (fromEmail === undefined) problems.push('FROM_EMAIL: is required.');
  if (provider === 'mailgun') {
    return mailgun(env, fromEmail, problems);
  }
  if (provider !== 'resend') {
    problems.push('EMAIL_PROVIDER: must be resend or mailgun.');
    throw new ConfigError(problems);
  }
  const apiKey = read(env, 'RESEND_API_KEY');
  if (apiKey === undefined) problems.push('RESEND_API_KEY: is required.');
  if (problems.length > 0 || fromEmail === undefined || apiKey === undefined) {
    throw new ConfigError(problems);
  }
  return {
    provider: 'resend',
    apiKey,
    fromEmail,
    sandbox: read(env, 'RESEND_SANDBOX') === '1',
  };
}

function mailgun(
  env: Env,
  fromEmail: string | undefined,
  problems: string[],
): EmailConfig {
  const apiKey = read(env, 'MAILGUN_API_KEY');
  const domain = read(env, 'MAILGUN_DOMAIN');
  if (apiKey === undefined) problems.push('MAILGUN_API_KEY: is required.');
  if (domain === undefined) problems.push('MAILGUN_DOMAIN: is required.');
  if (
    problems.length > 0 ||
    fromEmail === undefined ||
    apiKey === undefined ||
    domain === undefined
  ) {
    throw new ConfigError(problems);
  }
  return { provider: 'mailgun', apiKey, domain, fromEmail };
}
