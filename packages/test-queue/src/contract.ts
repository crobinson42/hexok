import { randomUUID } from 'node:crypto';
import type { Queue, QueueMessage } from '@hexok/queue';
import { afterEach, describe, expect, it } from 'vitest';

/** What the suite needs from the adapter under test. */
export interface QueueContractHarness {
  readonly queue: Queue;
  /** Starts the adapter, when it has a lifecycle. Runs once, before the test. */
  start?(): Promise<void>;
  /** How long a retried entry waits before it is delivered again. Short, so a test does not wait long. */
  readonly visibilityMs: number;
  /**
   * How long `until()` may poll after `settle()`. An adapter that delivers inside `settle()` needs 0.
   * One that delivers on its own timers needs seconds.
   */
  readonly patienceMs: number;
  /** Delivers what is ready now, and resolves when the handlers that follow have finished. A queue with timers of its own may only wait a tick. */
  settle(): Promise<void>;
  /** Moves time forward `ms`: a clock steps, or a real queue waits. Everything due by then is delivered. */
  advance(ms: number): Promise<void>;
  /** Stops the queue and cleans up whatever it created. */
  stop(): Promise<void>;
}

export type QueueContractFactory = () =>
  | Promise<QueueContractHarness>
  | QueueContractHarness;

const TEST_TIMEOUT_MS = 30_000;

/**
 * The behavior every `Queue` adapter must show to a handler: delivery, retries, ceilings, delays, replacements, groups, and what it refuses.
 * Run it with an adapter's factory. `MemoryQueue` and `RedisQueue` run the same suite, so the fake cannot drift from production unseen.
 */
export function describeQueueContract(
  name: string,
  factory: QueueContractFactory,
): void {
  describe(`Queue contract: ${name}`, () => {
    const open: QueueContractHarness[] = [];

    afterEach(async () => {
      await Promise.all(open.splice(0).map((harness) => harness.stop()));
    });

    async function begin(options: { started?: boolean } = {}): Promise<{
      harness: QueueContractHarness;
      queue: Queue;
      topic: string;
    }> {
      const harness = await factory();
      open.push(harness);
      if (options.started !== false) await harness.start?.();
      return { harness, queue: harness.queue, topic: `jobs-${randomUUID()}` };
    }

    /** Settles, and polls up to `patienceMs`, until `check` holds. */
    async function until(
      harness: QueueContractHarness,
      check: () => boolean,
    ): Promise<void> {
      const started = Date.now();
      for (;;) {
        await harness.settle();
        if (check()) return;
        if (Date.now() - started >= harness.patienceMs) {
          throw new Error('timed out waiting for the queue to deliver');
        }
      }
    }

    /** Lets the adapter run for `ms` more, then checks nothing else arrived. */
    async function quietFor(
      harness: QueueContractHarness,
      ms: number,
    ): Promise<void> {
      await harness.advance(ms);
      await harness.settle();
    }

    const test = (title: string, run: () => Promise<void>): void => {
      it(title, run, TEST_TIMEOUT_MS);
    };

    test('delivers a payload with its topic, a first delivery, and no retries', async () => {
      const { harness, queue, topic } = await begin();
      const seen: Array<QueueMessage<unknown>> = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 3,
        handler: async (message) => {
          seen.push(message);
        },
      });
      const id = await queue.publish(topic, { n: 1, list: ['a'] });
      await until(harness, () => seen.length === 1);

      expect(id).toBeTypeOf('string');
      expect(seen[0]).toMatchObject({
        topic,
        payload: { n: 1, list: ['a'] },
        deliveries: 1,
        retries: 0,
      });
      expect(seen[0]?.id).toBeTypeOf('string');
    });

    test('gives a handler what JSON gives back, not the object that was published', async () => {
      const { harness, queue, topic } = await begin();
      const seen: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 1,
        handler: async (message) => {
          seen.push(message.payload);
        },
      });
      const payload = { when: new Date(0), nested: { n: Number.NaN } };
      await queue.publish(topic, payload);
      await until(harness, () => seen.length === 1);

      expect(seen[0]).toEqual({
        when: '1970-01-01T00:00:00.000Z',
        nested: { n: null },
      });
      expect(seen[0]).not.toBe(payload);
    });

    test('does not deliver an entry again after ack, void, or drop', async () => {
      const { harness, queue, topic } = await begin();
      const results = ['ack', undefined, 'drop'] as const;
      const seen: unknown[] = [];
      await queue.subscribe<number>(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 5,
        handler: async (message) => {
          seen.push(message.payload);
          return results[message.payload];
        },
      });
      for (let n = 0; n < results.length; n += 1) {
        await queue.publish(topic, n);
      }
      await until(harness, () => seen.length === 3);
      await quietFor(harness, harness.visibilityMs * 3);

      expect(seen).toHaveLength(3);
    });

    test("delivers a 'retry' again after the visibility time, with one more delivery and the same retries, and acks at maxDeliveries", async () => {
      const { harness, queue, topic } = await begin();
      const seen: Array<{ deliveries: number; retries: number | undefined }> =
        [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 3,
        handler: async (message) => {
          seen.push({
            deliveries: message.deliveries,
            retries: message.retries,
          });
          return 'retry';
        },
      });
      await queue.publish(topic, 'x');
      await until(harness, () => seen.length === 1);
      await harness.advance(harness.visibilityMs * 3);
      await until(harness, () => seen.length === 3);
      await quietFor(harness, harness.visibilityMs * 3);

      expect(seen).toEqual([
        { deliveries: 1, retries: 0 },
        { deliveries: 2, retries: 0 },
        { deliveries: 3, retries: 0 },
      ]);
    });

    test('treats a throw as onError says: a retry by default, a drop on request', async () => {
      const { harness, queue, topic } = await begin();
      const retried: number[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'retrying',
        maxDeliveries: 2,
        handler: async (message) => {
          retried.push(message.deliveries);
          throw new Error('boom');
        },
      });
      const dropped: number[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'dropping',
        maxDeliveries: 5,
        onError: 'drop',
        handler: async (message) => {
          dropped.push(message.deliveries);
          throw new Error('boom');
        },
      });
      await queue.publish(topic, 'x');
      await until(harness, () => retried.length === 1 && dropped.length === 1);
      await harness.advance(harness.visibilityMs * 3);
      await until(harness, () => retried.length === 2);
      await quietFor(harness, harness.visibilityMs * 3);

      expect(retried).toEqual([1, 2]);
      expect(dropped).toEqual([1]);
    });

    test('keeps delivering a retry when maxDeliveries is unlimited', async () => {
      const { harness, queue, topic } = await begin();
      const seen: number[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 'unlimited',
        handler: async (message) => {
          seen.push(message.deliveries);
          return seen.length < 4 ? 'retry' : 'ack';
        },
      });
      await queue.publish(topic, 'x');
      await until(harness, () => seen.length === 1);
      for (let round = 0; round < 6 && seen.length < 4; round += 1) {
        await harness.advance(harness.visibilityMs * 2);
        await harness.settle();
      }
      await until(harness, () => seen.length === 4);

      expect(seen).toEqual([1, 2, 3, 4]);
    });

    test('delivers every entry to every group, and refuses a second subscription of one group', async () => {
      const { harness, queue, topic } = await begin();
      const first: unknown[] = [];
      const second: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'a',
        maxDeliveries: 1,
        handler: async (message) => {
          first.push(message.payload);
        },
      });
      await queue.subscribe(topic, {
        consumerGroup: 'b',
        maxDeliveries: 1,
        handler: async (message) => {
          second.push(message.payload);
        },
      });
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'a',
          maxDeliveries: 1,
          handler: async () => undefined,
        }),
      ).rejects.toThrow(/already subscribed/);
      await queue.publish(topic, 1);
      await queue.publish(topic, 2);
      await until(harness, () => first.length === 2 && second.length === 2);

      expect([...first].sort()).toEqual([1, 2]);
      expect([...second].sort()).toEqual([1, 2]);
    });

    test("starts a new group at 'earliest' by default, and at the end with 'now'", async () => {
      const { harness, queue, topic } = await begin();
      await queue.publish(topic, 'before');
      const early: unknown[] = [];
      const late: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'early',
        maxDeliveries: 1,
        handler: async (message) => {
          early.push(message.payload);
        },
      });
      await queue.subscribe(topic, {
        consumerGroup: 'late',
        maxDeliveries: 1,
        startFrom: 'now',
        handler: async (message) => {
          late.push(message.payload);
        },
      });
      await until(harness, () => early.length === 1);
      await queue.publish(topic, 'after');
      await until(harness, () => early.length === 2 && late.length === 1);

      expect(early).toEqual(['before', 'after']);
      expect(late).toEqual(['after']);
    });

    test('runs no more handlers at once than concurrency allows, and that many when entries wait', async () => {
      const { harness, queue, topic } = await begin();
      let running = 0;
      let peak = 0;
      let done = 0;
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 1,
        concurrency: 2,
        handler: async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 40));
          running -= 1;
          done += 1;
        },
      });
      for (let n = 0; n < 6; n += 1) await queue.publish(topic, n);
      await until(harness, () => done === 6);

      expect(peak).toBe(2);
    });

    test('holds a delayed entry until it is due, then delivers it with no retries', async () => {
      const { harness, queue, topic } = await begin();
      const seen: Array<QueueMessage<unknown>> = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 1,
        handler: async (message) => {
          seen.push(message);
        },
      });
      await queue.publish(topic, 'later', { delayMs: 600 });
      await harness.settle();
      expect(seen).toEqual([]);

      await harness.advance(300);
      await harness.settle();
      expect(seen).toEqual([]);

      await harness.advance(600);
      await until(harness, () => seen.length === 1);
      expect(seen[0]).toMatchObject({
        payload: 'later',
        deliveries: 1,
        retries: 0,
      });
    });

    test('replaces an entry with { retryInMs }: one more retry, a first delivery, the same or a new payload, and only for the group that returned it', async () => {
      const { harness, queue, topic } = await begin();
      const mine: Array<{
        payload: unknown;
        deliveries: number;
        retries: number | undefined;
      }> = [];
      await queue.subscribe<{ n: number }>(topic, {
        consumerGroup: 'mine',
        maxDeliveries: 2,
        handler: async (message) => {
          mine.push({
            payload: message.payload,
            deliveries: message.deliveries,
            retries: message.retries,
          });
          if (message.retries === 0) return { retryInMs: 400 };
          if (message.retries === 1) {
            return { retryInMs: 400, payload: { n: message.payload.n + 1 } };
          }
          return 'ack';
        },
      });
      const other: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'other',
        maxDeliveries: 1,
        handler: async (message) => {
          other.push(message.payload);
        },
      });
      await queue.publish(topic, { n: 1 }, { sensitive: true });
      await until(harness, () => mine.length === 1 && other.length === 1);
      await harness.settle();
      expect(mine).toHaveLength(1);

      await harness.advance(500);
      await until(harness, () => mine.length === 2);
      await harness.advance(500);
      await until(harness, () => mine.length === 3);
      await quietFor(harness, 500);

      expect(mine).toEqual([
        { payload: { n: 1 }, deliveries: 1, retries: 0 },
        { payload: { n: 1 }, deliveries: 1, retries: 1 },
        { payload: { n: 2 }, deliveries: 1, retries: 2 },
      ]);
      expect(other).toEqual([{ n: 1 }]);
    });

    test('stops delivering to a group after unsubscribe', async () => {
      const { harness, queue, topic } = await begin();
      const seen: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 1,
        handler: async (message) => {
          seen.push(message.payload);
        },
      });
      await queue.publish(topic, 1);
      await until(harness, () => seen.length === 1);
      await queue.unsubscribe(topic, { consumerGroup: 'workers' });
      await queue.publish(topic, 2);
      await quietFor(harness, harness.visibilityMs);

      expect(seen).toEqual([1]);
    });

    test('takes a publish of undefined, and never calls a handler for it', async () => {
      const { harness, queue, topic } = await begin();
      const seen: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 2,
        handler: async (message) => {
          seen.push(message.payload);
        },
      });
      await expect(queue.publish(topic, undefined)).resolves.toBeTypeOf(
        'string',
      );
      await queue.publish(topic, 'after');
      await until(harness, () => seen.length === 1);
      await quietFor(harness, harness.visibilityMs * 3);

      expect(seen).toEqual(['after']);
    });

    test('rejects a payload that JSON cannot hold with the TypeError JSON.stringify throws', async () => {
      const { queue, topic } = await begin();
      await expect(queue.publish(topic, 1n)).rejects.toBeInstanceOf(TypeError);
      const cycle: Record<string, unknown> = {};
      cycle.self = cycle;
      await expect(queue.publish(topic, cycle)).rejects.toBeInstanceOf(
        TypeError,
      );
    });

    test('rejects publish and subscribe before start()', async () => {
      const { queue, topic } = await begin({ started: false });
      await expect(queue.publish(topic, 1)).rejects.toThrow(/not started/);
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'workers',
          maxDeliveries: 1,
          handler: async () => undefined,
        }),
      ).rejects.toThrow(/not started/);
    });

    test('rejects publish and subscribe after stop()', async () => {
      const { harness, queue, topic } = await begin();
      await harness.stop();
      await expect(queue.publish(topic, 1)).rejects.toThrow(
        /stop\(\) was called/,
      );
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'workers',
          maxDeliveries: 1,
          handler: async () => undefined,
        }),
      ).rejects.toThrow(/stop\(\) was called/);
    });

    test('starts a new group after a timestamp or a stream id, and rejects an id Redis would refuse', async () => {
      const { harness, queue, topic } = await begin();
      const first = await queue.publish(topic, 'a');
      await harness.advance(30);
      const second = await queue.publish(topic, 'b');
      await harness.advance(30);
      await queue.publish(topic, 'c');

      const afterId: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'by-id',
        maxDeliveries: 1,
        startFrom: { afterStreamId: first },
        handler: async (message) => {
          afterId.push(message.payload);
        },
      });
      const afterTime: unknown[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'by-time',
        maxDeliveries: 1,
        startFrom: { afterTimestampMs: Number(second.split('-')[0]) },
        handler: async (message) => {
          afterTime.push(message.payload);
        },
      });
      await until(
        harness,
        () => afterId.length === 2 && afterTime.length === 1,
      );

      expect(afterId).toEqual(['b', 'c']);
      expect(afterTime).toEqual(['c']);
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'garbage',
          maxDeliveries: 1,
          startFrom: { afterStreamId: 'garbage' },
          handler: async () => undefined,
        }),
      ).rejects.toThrow();
    });

    test("keeps a group's place across unsubscribe and subscribe", async () => {
      const { harness, queue, topic } = await begin();
      const seen: unknown[] = [];
      const subscribe = () =>
        queue.subscribe(topic, {
          consumerGroup: 'workers',
          maxDeliveries: 1,
          // Only a new group starts here. This one exists, so it keeps its place.
          startFrom: 'now',
          handler: async (message) => {
            seen.push(message.payload);
          },
        });
      await subscribe();
      await queue.publish(topic, 1);
      await until(harness, () => seen.length === 1);
      await queue.unsubscribe(topic, { consumerGroup: 'workers' });
      await queue.publish(topic, 2);
      await quietFor(harness, harness.visibilityMs);
      expect(seen).toEqual([1]);

      await subscribe();
      await until(harness, () => seen.length === 2);

      expect(seen).toEqual([1, 2]);
    });

    test("acks a throw once with onError 'ack', and acks the entry", async () => {
      const { harness, queue, topic } = await begin();
      const seen: number[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'workers',
        maxDeliveries: 5,
        onError: 'ack',
        handler: async (message) => {
          seen.push(message.deliveries);
          throw new Error('boom');
        },
      });
      await queue.publish(topic, 'x');
      await until(harness, () => seen.length === 1);
      await quietFor(harness, harness.visibilityMs * 3);

      expect(seen).toEqual([1]);
    });

    test('counts an invalid retryInMs as a handler throw: no replacement, and onError picks what happens', async () => {
      const { harness, queue, topic } = await begin();
      const retried: Array<{
        deliveries: number;
        retries: number | undefined;
      }> = [];
      await queue.subscribe(topic, {
        consumerGroup: 'retrying',
        maxDeliveries: 3,
        handler: async (message) => {
          retried.push({
            deliveries: message.deliveries,
            retries: message.retries,
          });
          return message.deliveries === 1 ? { retryInMs: -5 } : 'ack';
        },
      });
      const dropped: number[] = [];
      await queue.subscribe(topic, {
        consumerGroup: 'dropping',
        maxDeliveries: 3,
        onError: 'drop',
        handler: async (message) => {
          dropped.push(message.deliveries);
          return { retryInMs: Number.NaN };
        },
      });
      await queue.publish(topic, 'x');
      await until(harness, () => retried.length === 1 && dropped.length === 1);
      await harness.advance(harness.visibilityMs * 3);
      await until(harness, () => retried.length === 2);
      await quietFor(harness, harness.visibilityMs * 3);

      // Delivery 2 of the same entry, with no retries: a throw, not a replacement.
      expect(retried).toEqual([
        { deliveries: 1, retries: 0 },
        { deliveries: 2, retries: 0 },
      ]);
      expect(dropped).toEqual([1]);
    });

    test('rejects a ceiling, a concurrency, and a delay it cannot honor', async () => {
      const { queue, topic } = await begin();
      const handler = async (): Promise<void> => undefined;
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'a',
          maxDeliveries: 0,
          handler,
        }),
      ).rejects.toThrow(/maxDeliveries/);
      await expect(
        queue.subscribe(topic, {
          consumerGroup: 'a',
          maxDeliveries: 1,
          concurrency: 0,
          handler,
        }),
      ).rejects.toThrow(/concurrency/);
      await expect(queue.publish(topic, 1, { delayMs: -1 })).rejects.toThrow(
        /delayMs/,
      );
      await expect(
        queue.publish(topic, 1, { delayMs: Number.NaN }),
      ).rejects.toThrow(/delayMs/);
    });
  });
}
