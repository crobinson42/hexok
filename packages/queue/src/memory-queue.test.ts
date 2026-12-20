import { describe, expect, it } from 'vitest';
import { MemoryQueue } from './memory-queue.js';
import type { QueueMessage, QueueStartFrom } from './queue.js';

function collect<T = unknown>(): {
  seen: Array<QueueMessage<T>>;
  handler: (message: QueueMessage<T>) => Promise<void>;
} {
  const seen: Array<QueueMessage<T>> = [];
  return {
    seen,
    handler: async (message) => {
      seen.push(message);
    },
  };
}

describe('MemoryQueue delivery', () => {
  it('delivers on drain, not on publish, by default', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 3,
      handler,
    });

    const id = await queue.publish('jobs', { n: 1 });
    expect(seen).toEqual([]);
    expect(queue.waiting).toBe(1);
    await queue.drain();

    expect(seen).toEqual([
      { id, topic: 'jobs', payload: { n: 1 }, deliveries: 1, retries: 0 },
    ]);
    expect(queue.waiting).toBe(0);
    expect(queue.published).toEqual([
      { id, topic: 'jobs', payload: { n: 1 }, sensitive: false, delayMs: 0 },
    ]);
    expect(queue.handoffs.map((h) => h.outcome)).toEqual(['ack']);
  });

  it('delivers after a publish when deliver is onPublish, and stop waits for it', async () => {
    const queue = new MemoryQueue({ deliver: 'onPublish' });
    await queue.start();
    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 3,
      handler: async (message) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        await handler(message);
      },
    });

    await queue.publish('jobs', 1);
    await queue.stop();

    expect(seen.map((m) => m.payload)).toEqual([1]);
  });

  it('gives a handler a copy that went through JSON', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const payload = { when: new Date(0), nested: { list: [1, 2] } };
    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      handler,
    });
    await queue.publish('jobs', payload);
    await queue.drain();

    expect(seen[0]?.payload).toEqual({
      when: '1970-01-01T00:00:00.000Z',
      nested: { list: [1, 2] },
    });
    expect(seen[0]?.payload).not.toBe(payload);
  });

  it('rejects a payload JSON cannot hold, and takes undefined as Redis does', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    // The native TypeError, as RedisQueue rejects with.
    await expect(queue.publish('jobs', cycle)).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(queue.publish('jobs', 1n)).rejects.toBeInstanceOf(TypeError);

    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      handler,
    });
    await expect(queue.publish('jobs', undefined)).resolves.toBeTypeOf(
      'string',
    );
    await queue.drain();

    expect(seen).toEqual([]);
    expect(queue.gaveUp).toMatchObject([
      { topic: 'jobs', group: 'a', reason: 'decode-failed', sensitive: false },
    ]);
    expect(queue.waiting).toBe(0);
  });

  it('delivers every message to every group, and a duplicate group rejects', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const first = collect();
    const second = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      handler: first.handler,
    });
    await queue.subscribe('jobs', {
      consumerGroup: 'b',
      maxDeliveries: 1,
      handler: second.handler,
    });
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 1,
        handler: first.handler,
      }),
    ).rejects.toThrow('queue: already subscribed to jobs group a');

    await queue.publish('jobs', 'x');
    await queue.drain();

    expect(first.seen).toHaveLength(1);
    expect(second.seen).toHaveLength(1);
  });

  it('validates what Redis validates', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const { handler } = collect();
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 0,
        handler,
      }),
    ).rejects.toThrow('queue: maxDeliveries must be a positive integer');
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 1,
        concurrency: 0,
        handler,
      }),
    ).rejects.toThrow('queue: concurrency must be a positive integer');
    await expect(queue.publish('jobs', 1, { delayMs: -1 })).rejects.toThrow(
      'queue: delayMs must be a finite number, zero or more',
    );
    expect(() => new MemoryQueue({ visibilityMs: 0 })).toThrow(
      'memory queue: visibilityMs must be a positive number',
    );
  });

  it('stops delivering to a group after unsubscribe, and the group keeps its place', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const { seen, handler } = collect();
    const options = { consumerGroup: 'a', maxDeliveries: 1, handler };
    await queue.subscribe('jobs', options);
    await queue.publish('jobs', 1);
    await queue.drain();
    await queue.unsubscribe('jobs', { consumerGroup: 'a' });
    await queue.publish('jobs', 2);
    await queue.drain();
    expect(seen.map((m) => m.payload)).toEqual([1]);

    await queue.subscribe('jobs', options);
    await queue.drain();
    expect(seen.map((m) => m.payload)).toEqual([1, 2]);
  });
});

describe('MemoryQueue startFrom', () => {
  it('places a new group at the earliest entry, now, a timestamp, or a stream id', async () => {
    const queue = new MemoryQueue({ now: 1000 });
    await queue.start();
    const first = await queue.publish('jobs', 'first');
    await queue.advance(10);
    await queue.publish('jobs', 'second');

    const run = async (
      startFrom: QueueStartFrom | undefined,
    ): Promise<unknown[]> => {
      const group = JSON.stringify(startFrom);
      const { seen, handler } = collect();
      await queue.subscribe('jobs', {
        consumerGroup: group,
        maxDeliveries: 1,
        ...(startFrom === undefined ? {} : { startFrom }),
        handler,
      });
      await queue.drain();
      return seen.map((m) => m.payload);
    };

    expect(await run(undefined)).toEqual(['first', 'second']);
    expect(await run('earliest')).toEqual(['first', 'second']);
    expect(await run('now')).toEqual([]);
    expect(await run({ afterTimestampMs: 1000 })).toEqual(['second']);
    expect(await run({ afterStreamId: first })).toEqual(['second']);
    expect(await run({ afterTimestampMs: 5000 })).toEqual([]);

    await queue.publish('jobs', 'third');
    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'late',
      maxDeliveries: 1,
      startFrom: 'now',
      handler,
    });
    await queue.publish('jobs', 'fourth');
    await queue.drain();
    expect(seen.map((m) => m.payload)).toEqual(['fourth']);
  });
});

describe('MemoryQueue retries and ceilings', () => {
  it('redelivers a retry after visibilityMs, and ends a drain at the ceiling', async () => {
    const queue = new MemoryQueue({ visibilityMs: 100 });
    await queue.start();
    const seen: number[] = [];
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 3,
      handler: async (message) => {
        seen.push(message.deliveries);
        return 'retry';
      },
    });
    await queue.publish('jobs', { secret: 1 }, { sensitive: true });
    await queue.drain();
    expect(seen).toEqual([1]);
    expect(queue.waiting).toBe(1);

    await queue.advance(99);
    expect(seen).toEqual([1]);
    await queue.advance(1);
    expect(seen).toEqual([1, 2]);
    expect(queue.now).toBe(100);

    await queue.advance(1000);
    expect(seen).toEqual([1, 2, 3]);
    expect(queue.waiting).toBe(0);
    expect(queue.handoffs.map((h) => h.outcome)).toEqual([
      'retry',
      'retry',
      'exhausted',
    ]);
    expect(queue.gaveUp).toEqual([
      expect.objectContaining({
        reason: 'deliveries-exhausted',
        deliveries: 3,
        sensitive: true,
      }),
    ]);
    expect(queue.gaveUp[0]).not.toHaveProperty('payload');
  });

  it('uses onError for a throw, and unlimited never gives up', async () => {
    const queue = new MemoryQueue({ visibilityMs: 10 });
    await queue.start();
    let calls = 0;
    await queue.subscribe('retry', {
      consumerGroup: 'a',
      maxDeliveries: 'unlimited',
      handler: async () => {
        calls += 1;
        throw new Error('boom');
      },
    });
    let dropped = 0;
    await queue.subscribe('drop', {
      consumerGroup: 'a',
      maxDeliveries: 5,
      onError: 'drop',
      handler: async () => {
        dropped += 1;
        throw new Error('boom');
      },
    });
    await queue.publish('retry', 1);
    await queue.publish('drop', 1);
    await queue.advance(100);

    expect(calls).toBe(11);
    expect(dropped).toBe(1);
    expect(queue.gaveUp).toEqual([]);
    expect(queue.handoffs.find((h) => h.topic === 'drop')).toMatchObject({
      outcome: 'drop',
      error: new Error('boom'),
    });
  });

  it('honors concurrency', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    let running = 0;
    let peak = 0;
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      concurrency: 3,
      handler: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
      },
    });
    for (let i = 0; i < 10; i += 1) await queue.publish('jobs', i);
    await queue.drain();

    expect(peak).toBe(3);
    expect(queue.handoffs).toHaveLength(10);
  });
});

describe('MemoryQueue delays and replacements', () => {
  it('delivers a delayed publish when the clock reaches it', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const { seen, handler } = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      handler,
    });
    await queue.publish('jobs', 'later', { delayMs: 500 });
    await queue.advance(499);
    expect(seen).toEqual([]);
    expect(queue.waiting).toBe(1);
    await queue.advance(1);
    expect(seen).toMatchObject([
      { payload: 'later', deliveries: 1, retries: 0 },
    ]);
  });

  it('replaces an entry with a retry that counts retries, keeps the payload, and belongs to its group', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const mine: Array<{
      retries: number | undefined;
      deliveries: number;
      payload: unknown;
    }> = [];
    await queue.subscribe<{ n: number }>('jobs', {
      consumerGroup: 'mine',
      maxDeliveries: 2,
      handler: async (message) => {
        mine.push({
          retries: message.retries,
          deliveries: message.deliveries,
          payload: message.payload,
        });
        if ((message.retries ?? 0) >= 2) return 'ack';
        return message.retries === 0
          ? { retryInMs: 1000 }
          : { retryInMs: 2000, payload: { n: message.payload.n + 1 } };
      },
    });
    const other = collect();
    await queue.subscribe('jobs', {
      consumerGroup: 'other',
      maxDeliveries: 1,
      handler: other.handler,
    });
    await queue.publish('jobs', { n: 1 }, { sensitive: true });
    await queue.drain();
    expect(mine).toHaveLength(1);

    await queue.advance(999);
    expect(mine).toHaveLength(1);
    await queue.advance(1);
    expect(mine[1]).toEqual({ retries: 1, deliveries: 1, payload: { n: 1 } });
    await queue.advance(2000);
    expect(mine[2]).toEqual({ retries: 2, deliveries: 1, payload: { n: 2 } });

    expect(other.seen).toHaveLength(1);
    expect(queue.published).toHaveLength(1);
    expect(
      queue.handoffs.filter((h) => h.group === 'mine').map((h) => h.outcome),
    ).toEqual(['retryIn', 'retryIn', 'ack']);
    expect(queue.waiting).toBe(0);
  });

  it('counts a replacement that cannot be built as a handler throw', async () => {
    const queue = new MemoryQueue({ visibilityMs: 10 });
    await queue.start();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 2,
      handler: async () => ({ retryInMs: Number.NaN }),
    });
    await queue.publish('jobs', 1);
    await queue.advance(50);

    expect(queue.handoffs.map((h) => h.outcome)).toEqual([
      'retry',
      'exhausted',
    ]);
    expect(queue.handoffs[0]?.error).toEqual(
      new Error('queue: retryInMs must be a finite number, zero or more'),
    );
  });

  it('delivers a retry that is due now in the same drain', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const retries: number[] = [];
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 1,
      handler: async (message) => {
        retries.push(message.retries ?? -1);
        if (retries.length < 3) return { retryInMs: 0 };
      },
    });
    await queue.publish('jobs', 1);
    await queue.drain();
    expect(retries).toEqual([0, 1, 2]);
  });
});

describe('MemoryQueue drain limit', () => {
  const rounds = 'memory queue: drain did not settle after 10000 rounds';

  it('rejects a drain that a handler keeps alive with { retryInMs: 0 }, and names the likely cause', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    let calls = 0;
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 'unlimited',
      handler: async () => {
        calls += 1;
        return { retryInMs: 0 };
      },
    });
    await queue.publish('jobs', 1);

    const drained = queue.drain();
    await expect(drained).rejects.toThrow(rounds);
    await expect(drained).rejects.toThrow(/retryInMs: 0/);
    expect(calls).toBe(10_000);
  });

  it('rejects an advance that never settles, and still takes the next call', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    let loop = true;
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 'unlimited',
      handler: async () => (loop ? { retryInMs: 1 } : 'ack'),
    });
    await queue.publish('jobs', 1);

    await expect(queue.advance(1_000_000)).rejects.toThrow(rounds);
    loop = false;
    await queue.advance(1);
    await queue.drain();
    expect(queue.waiting).toBe(0);
  });

  it('settles a long run of retries that is under the limit', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    let calls = 0;
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 'unlimited',
      handler: async () => {
        calls += 1;
        return calls < 500 ? { retryInMs: 0 } : 'ack';
      },
    });
    await queue.publish('jobs', 1);
    await queue.drain();
    expect(calls).toBe(500);
  });
});

describe('MemoryQueue lifecycle', () => {
  const handler = async (): Promise<void> => undefined;

  it('rejects publish and subscribe before start(), as RedisQueue does', async () => {
    const queue = new MemoryQueue();
    await expect(queue.publish('jobs', 1)).rejects.toThrow(
      'queue: not started. Call and await start() before publish().',
    );
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 1,
        handler,
      }),
    ).rejects.toThrow(
      'queue: not started. Call and await start() before subscribe().',
    );
    expect(queue.published).toEqual([]);
  });

  it('rejects them after stop(), and takes them again after start()', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    await queue.publish('jobs', 1);
    await queue.stop();
    await expect(queue.publish('jobs', 2)).rejects.toThrow(
      'queue: stop() was called. Call start() again before publish().',
    );
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 1,
        handler,
      }),
    ).rejects.toThrow(
      'queue: stop() was called. Call start() again before subscribe().',
    );
    await queue.start();
    await expect(queue.publish('jobs', 3)).resolves.toBeTypeOf('string');
  });
});

describe('MemoryQueue startFrom', () => {
  it('rejects an id that XGROUP CREATE would refuse, and creates no group', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const handler = async (): Promise<void> => undefined;
    for (const afterStreamId of ['garbage', '1-', '-1', '1-2-3', '', '1.5']) {
      await expect(
        queue.subscribe('jobs', {
          consumerGroup: 'a',
          maxDeliveries: 1,
          startFrom: { afterStreamId },
          handler,
        }),
      ).rejects.toThrow('ERR Invalid stream ID');
    }
    for (const afterTimestampMs of [Number.NaN, -1, 1.5]) {
      await expect(
        queue.subscribe('jobs', {
          consumerGroup: 'a',
          maxDeliveries: 1,
          startFrom: { afterTimestampMs },
          handler,
        }),
      ).rejects.toThrow('ERR Invalid stream ID');
    }
    // The failed calls left nothing subscribed.
    await expect(
      queue.subscribe('jobs', {
        consumerGroup: 'a',
        maxDeliveries: 1,
        startFrom: { afterStreamId: '5' },
        handler,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('MemoryQueue replacement payload', () => {
  it('counts a payload JSON cannot hold as a handler throw, with the native error recorded', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    await queue.subscribe('jobs', {
      consumerGroup: 'a',
      maxDeliveries: 2,
      handler: async () => ({ retryInMs: 10, payload: 1n }),
    });
    await queue.publish('jobs', 1);
    await queue.drain();

    expect(queue.handoffs[0]).toMatchObject({ outcome: 'retry' });
    expect(queue.handoffs[0]?.error).toBeInstanceOf(TypeError);
  });
});
