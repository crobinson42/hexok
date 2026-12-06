import { describe, expect, it } from 'vitest';
import { webhookSendConfig } from './webhook-send-config.js';

describe('webhookSendConfig', () => {
  it('stays https-only unless the flag is 1', () => {
    expect(webhookSendConfig({})).toEqual({
      httpsOnly: true,
      allowPrivate: false,
    });
    expect(webhookSendConfig({ WEBHOOKS_ALLOW_PRIVATE: 'true' })).toEqual({
      httpsOnly: true,
      allowPrivate: false,
    });
    expect(webhookSendConfig({ WEBHOOKS_ALLOW_PRIVATE: '1' })).toEqual({
      httpsOnly: false,
      allowPrivate: true,
    });
  });
});
