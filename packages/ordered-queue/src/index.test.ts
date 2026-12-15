import { describe, expect, it } from 'vitest';
import {
  OrderedQueueError,
  type OrderedResult,
  orderedRetryDelay,
} from './index.js';

describe('ordered dispositions', () => {
  it('distinguishes immediate retry from ack and caps the default backoff', () => {
    expect(orderedRetryDelay(undefined, 1)).toBeUndefined();
    expect(orderedRetryDelay('ack', 3)).toBeUndefined();
    expect(orderedRetryDelay({ retryInMs: 0 }, 5)).toBe(0);
    expect(orderedRetryDelay({ retryInMs: 0.1 }, 1)).toBe(1);
    expect(
      [1, 2, 5, 6, 2000].map((n) => orderedRetryDelay('retry', n)),
    ).toEqual([1000, 2000, 16000, 30000, 30000]);
  });

  it('never treats a drop, replacement, or invalid delay as success', () => {
    for (const result of [
      'drop',
      null,
      { retryInMs: -1 },
      { retryInMs: Infinity },
      { retryInMs: 1, payload: 1 },
    ]) {
      expect(() => orderedRetryDelay(result as OrderedResult, 1)).toThrow(
        OrderedQueueError,
      );
    }
  });
});
