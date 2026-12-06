import { ConfigError } from './config-error.js';
import type { Env } from './env.js';
import { read } from './read.js';

export type SmsConfig =
  | { readonly provider: 'console' }
  | {
      readonly provider: 'twilio';
      readonly accountSid: string;
      readonly authToken: string;
      readonly from: string;
    };

/**
 * SMS for the worker. No `TWILIO_ACCOUNT_SID` selects the console.
 * A sid requires `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`.
 */
export function smsConfig(env: Env): SmsConfig {
  const accountSid = read(env, 'TWILIO_ACCOUNT_SID');
  if (accountSid === undefined) return { provider: 'console' };
  const problems: string[] = [];
  const authToken = read(env, 'TWILIO_AUTH_TOKEN');
  const from = read(env, 'TWILIO_FROM');
  if (authToken === undefined) problems.push('TWILIO_AUTH_TOKEN: is required.');
  if (from === undefined) problems.push('TWILIO_FROM: is required.');
  if (problems.length > 0 || authToken === undefined || from === undefined) {
    throw new ConfigError(problems);
  }
  return { provider: 'twilio', accountSid, authToken, from };
}
