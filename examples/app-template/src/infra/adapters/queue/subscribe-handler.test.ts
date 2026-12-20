import { MemoryLogger } from '@hexok/logger';
import { MemoryQuarantine } from '@hexok/quarantine';
import { MemoryQueue, type QueueMaxDeliveries } from '@hexok/queue';
import { CodedError, EventHandler } from 'hexok';
import { describe, expect, it } from 'vitest';
import { PostPublishedEvent } from '#data/events/post-published.js';
import { subscribeHandler } from './subscribe-handler.js';

const payload = {
  postId: 'post-1',
  organizationId: 'hexok',
  title: 'Hello',
  emailSubscribers: true,
};

class CountingHandler extends EventHandler(
  'count.published',
  PostPublishedEvent,
) {
  calls = 0;
  handle(event: PostPublishedEvent): void {
    this.calls += 1;
    expect(event.payload.postId).toBe('post-1');
  }
}

class ThrowingHandler extends EventHandler(
  'throw.published',
  PostPublishedEvent,
) {
  handle(_event: PostPublishedEvent): void {
    throw new Error('handler failed');
  }
}

class GroupedHandler extends EventHandler(
  'grouped.published',
  PostPublishedEvent,
) {
  static readonly group = 'shared';
  handle(_event: PostPublishedEvent): void {}
}

function deps(maxDeliveries: QueueMaxDeliveries = 20) {
  return {
    maxDeliveries,
    quarantine: new MemoryQuarantine(),
    logger: new MemoryLogger(),
  };
}

describe('subscribeHandler', () => {
  it('subscribes the event token and defaults the group to the handler token', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const handler = new CountingHandler();
    const subscription = await subscribeHandler(queue, handler, deps());
    expect(subscription).toEqual({
      topic: 'posts.published',
      group: 'count.published',
    });
    await queue.publish('posts.published', payload);
    await queue.drain();
    expect(queue.handoffs).toMatchObject([
      { topic: 'posts.published', group: 'count.published', outcome: 'ack' },
    ]);
  });

  it('uses a static group when the handler class sets one', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const subscription = await subscribeHandler(
      queue,
      new GroupedHandler(),
      deps('unlimited'),
    );
    expect(subscription.group).toBe('shared');
  });

  it('gives the queue the maxDeliveries it was given', async () => {
    const queue = new MemoryQueue({ visibilityMs: 100 });
    await queue.start();
    await subscribeHandler(queue, new ThrowingHandler(), deps(2));
    await queue.publish('posts.published', payload);
    await queue.advance(1000);
    expect(queue.handoffs.map((handoff) => handoff.outcome)).toEqual([
      'retry',
      'exhausted',
    ]);
    expect(queue.gaveUp).toMatchObject([
      { reason: 'deliveries-exhausted', deliveries: 2 },
    ]);
  });
});

describe('deliver', () => {
  it('acks a valid payload and calls handle', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const handler = new CountingHandler();
    const options = deps();
    await subscribeHandler(queue, handler, options);
    expect(await deliver(queue, payload)).toMatchObject({ outcome: 'ack' });
    expect(handler.calls).toBe(1);
    await expect(options.quarantine.list()).resolves.toEqual([]);
  });

  it('parks a payload the event schema rejects and drops it', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const handler = new CountingHandler();
    const options = deps();
    await subscribeHandler(queue, handler, options);
    expect(await deliver(queue, { postId: 1 })).toMatchObject({
      outcome: 'drop',
    });
    expect(handler.calls).toBe(0);
    const parked = await options.quarantine.list();
    expect(parked).toEqual([
      expect.objectContaining({
        source: 'domain-events',
        operation: 'deliver',
        subject: 'posts.published:0-0',
        payload: { postId: 1 },
        error: expect.objectContaining({ code: 'VALIDATION' }),
        attempts: 1,
        context: { group: 'count.published' },
        status: 'open',
      }),
    ]);
    expect(options.logger.records).toEqual([
      expect.objectContaining({
        level: 'error',
        fields: {
          topic: 'posts.published',
          group: 'count.published',
          id: '0-0',
        },
      }),
    ]);
  });

  it('parks any error that parse throws, not only a schema rejection', async () => {
    class StrictEvent extends PostPublishedEvent {
      static override parse(): never {
        throw new CodedError({ code: 'UNSUPPORTED', message: 'no way' });
      }
    }
    class StrictHandler extends EventHandler('strict.published', StrictEvent) {
      handle(): void {}
    }
    const queue = new MemoryQueue();
    await queue.start();
    const options = deps();
    await subscribeHandler(queue, new StrictHandler(), options);
    expect(await deliver(queue, payload)).toMatchObject({ outcome: 'drop' });
    expect(await options.quarantine.list()).toEqual([
      expect.objectContaining({
        error: { name: 'CodedError', message: 'no way', code: 'UNSUPPORTED' },
      }),
    ]);
  });

  it('throws when the park fails, so the queue delivers the payload again', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const options = deps();
    const failing = {
      park: async () => {
        throw new Error('quarantine is down');
      },
    };
    await subscribeHandler(queue, new CountingHandler(), {
      ...options,
      quarantine: failing,
    });
    expect(await deliver(queue, { postId: 1 })).toMatchObject({
      outcome: 'retry',
      error: new Error('quarantine is down'),
    });
  });

  it('lets a handler throw so the queue can retry', async () => {
    const queue = new MemoryQueue();
    await queue.start();
    const options = deps();
    await subscribeHandler(queue, new ThrowingHandler(), options);
    expect(await deliver(queue, payload)).toMatchObject({
      outcome: 'retry',
      error: new Error('handler failed'),
    });
    await expect(options.quarantine.list()).resolves.toEqual([]);
  });
});

/** Publishes to the topic of the handler subscribed first, delivers it, and returns what the handler did. */
async function deliver(queue: MemoryQueue, payload: unknown) {
  await queue.publish('posts.published', payload);
  await queue.drain();
  const handoff = queue.handoffs.at(-1);
  if (handoff === undefined) throw new Error('expected a handler call');
  return handoff;
}
