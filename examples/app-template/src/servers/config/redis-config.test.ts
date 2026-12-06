import { describe, expect, it } from 'vitest';
import { redisConfig } from './redis-config.js';

describe('redisConfig', () => {
  it('uses the local Redis when REDIS_URL is unset or blank', () => {
    expect(redisConfig({})).toEqual({ url: 'redis://127.0.0.1:6379' });
    expect(redisConfig({ REDIS_URL: '  ' })).toEqual({
      url: 'redis://127.0.0.1:6379',
    });
  });

  it('keeps an explicit url', () => {
    expect(redisConfig({ REDIS_URL: ' redis://redis:6379 ' })).toEqual({
      url: 'redis://redis:6379',
    });
  });
});
