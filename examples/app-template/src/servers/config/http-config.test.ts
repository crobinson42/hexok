import { describe, expect, it } from 'vitest';
import { ConfigError } from './config-error.js';
import { httpConfig } from './http-config.js';

function problems(env: Record<string, string>): readonly string[] {
  try {
    httpConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error('expected ConfigError');
}

describe('httpConfig', () => {
  it('defaults to 3000 when PORT is unset or blank', () => {
    expect(httpConfig({})).toEqual({ port: 3000 });
    expect(httpConfig({ PORT: ' ' })).toEqual({ port: 3000 });
  });

  it('reads a port', () => {
    expect(httpConfig({ PORT: ' 8080 ' })).toEqual({ port: 8080 });
  });

  it('rejects a port outside 1 to 65535', () => {
    const message = ['PORT: must be a whole number from 1 to 65535.'];
    expect(problems({ PORT: '0' })).toEqual(message);
    expect(problems({ PORT: '65536' })).toEqual(message);
    expect(problems({ PORT: 'abc' })).toEqual(message);
  });
});
