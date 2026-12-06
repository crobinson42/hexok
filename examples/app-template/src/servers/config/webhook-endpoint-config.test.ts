import { describe, expect, it } from 'vitest';
import { ConfigError } from './config-error.js';
import { webhookEndpointConfig } from './webhook-endpoint-config.js';

function problems(env: Record<string, string>): readonly string[] {
  try {
    webhookEndpointConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected ConfigError');
}

describe('webhookEndpointConfig', () => {
  it('registers nothing when the url is unset', () => {
    expect(webhookEndpointConfig({})).toEqual({});
    expect(webhookEndpointConfig({ WEBHOOK_SECRET: 'whsec_secret' })).toEqual(
      {},
    );
  });

  it('requires a secret when the url is set', () => {
    expect(problems({ WEBHOOK_URL: 'https://example.com/hook' })).toEqual([
      'WEBHOOK_SECRET: is required.',
    ]);
  });

  it('returns the product endpoint', () => {
    expect(
      webhookEndpointConfig({
        WEBHOOK_URL: ' https://example.com/hook ',
        WEBHOOK_SECRET: ' whsec_secret ',
      }),
    ).toEqual({
      productEndpoint: {
        url: 'https://example.com/hook',
        secret: 'whsec_secret',
      },
    });
  });
});
