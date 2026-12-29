import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  capabilityPackages,
  isTechnologyLibrary,
} from './technology-library.js';

describe('isTechnologyLibrary', () => {
  it('knows the capability packages in the catalog', async () => {
    const entry = await readFile(
      new URL('../../agent/hexok.md', import.meta.url),
      'utf8',
    );
    const catalog = [...entry.matchAll(/^\| `(@hexok\/[a-z-]+)` \|/gm)]
      .map(([, name]) => name)
      // It is for adapters only.
      .filter((name) => name !== '@hexok/ioredis-lifecycle');

    expect([...capabilityPackages].sort()).toEqual(catalog.sort());
  });

  it.each([
    ['mongodb', true],
    ['@aws-sdk/client-s3', true],
    ['node:net', true],
    ['fs/promises', true],
    ['@hexok/queue-redis', true],
    ['@hexok/ioredis-lifecycle', true],
    ['@hexok/queue', false],
    ['@hexok/email/testing', false],
    ['node:crypto', false],
    ['pg-types', false],
    ['zod', false],
    ['hexok', false],
  ])('%s: %s', (specifier, expected) => {
    expect(isTechnologyLibrary(specifier)).toBe(expected);
  });
});
