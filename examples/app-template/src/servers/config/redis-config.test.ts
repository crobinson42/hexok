import { describe, expect, it } from 'vitest';
import { redisConfig } from './redis-config.js';

describe('redisConfig', () => {
  it('requires REDIS_URL', () => {
    expect(() => redisConfig({})).toThrow('REDIS_URL: is required.');
    expect(() => redisConfig({ REDIS_URL: '  ' })).toThrow(
      'REDIS_URL: is required.',
    );
  });

  it('keeps an explicit url', () => {
    expect(redisConfig({ REDIS_URL: ' redis://redis:6379 ' })).toEqual({
      url: 'redis://redis:6379',
    });
  });
});
