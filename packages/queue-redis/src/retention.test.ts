import { describe, expect, it } from 'vitest';
import { encodeRetention, type KeepUnfinishedFor } from './retention.js';

describe('encodeRetention', () => {
  it.each([
    [{ days: 7 }, undefined, '604800000:0'],
    [{ hours: 2 }, 5000, '7200000:5000'],
    [{ days: 0.5 }, undefined, '43200000:0'],
    ['forever', undefined, 'forever:0'],
  ] as const)('stores %j with maxLen %j as %s', (keep, maxLen, stored) => {
    expect(encodeRetention(keep, maxLen)).toBe(stored);
  });

  it.each([
    { days: 0 },
    { days: -1 },
    { days: Number.NaN },
    { hours: Number.POSITIVE_INFINITY },
    { days: 1, hours: 1 },
    {},
    'never',
    7,
  ])('refuses %j and lists the choices', (keep) => {
    expect(() => encodeRetention(keep as KeepUnfinishedFor, undefined)).toThrow(
      "queue: keepUnfinishedFor is not valid. Pass { days: 7 }, { hours: 2 }, or 'forever'.",
    );
  });
});
