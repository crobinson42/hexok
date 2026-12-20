import { MemoryLogger } from '@hexok/logger';
import { MemoryQuarantine } from '@hexok/quarantine';
import type {
  QueueHandler,
  QueueMaxDeliveries,
  QueueMessage,
  QueuePublishOptions,
  QueueSubscribeOptions,
} from '@hexok/queue';
import { Queue } from '@hexok/queue';
import { Adapter, CodedError, EventHandler } from 'hexok';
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

class MemoryQueue extends Adapter(Queue) {
  readonly subscriptions: Array<{
    topic: string;
    consumerGroup: string;
    maxDeliveries: QueueSubscribeOptions<unknown>['maxDeliveries'];
    handler: QueueHandler<unknown>;
  }> = [];

  /** Cannot delay, so it throws on `delayMs`, as the port requires. */
  async publish(
    _topic: string,
    _payload: unknown,
    options: QueuePublishOptions = {},
  ): Promise<string> {
    if (options.delayMs) throw new Error('memory queue: cannot delay');
    return '1';
  }

  async subscribe<T>(
    topic: string,
    options: QueueSubscribeOptions<T>,
  ): Promise<void> {
    this.subscriptions.push({
      topic,
      consumerGroup: options.consumerGroup,
      maxDeliveries: options.maxDeliveries,
      handler: options.handler as QueueHandler<unknown>,
    });
  }

  async unsubscribe(): Promise<void> {
    this.subscriptions.length = 0;
  }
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
    const handler = new CountingHandler();
    const subscription = await subscribeHandler(queue, handler, deps());
    expect(subscription).toEqual({
      topic: 'posts.published',
      group: 'count.published',
    });
    expect(queue.subscriptions).toEqual([
      expect.objectContaining({
        topic: 'posts.published',
        consumerGroup: 'count.published',
        maxDeliveries: 20,
      }),
    ]);
  });

  it('uses a static group when the handler class sets one', async () => {
    const queue = new MemoryQueue();
    const subscription = await subscribeHandler(
      queue,
      new GroupedHandler(),
      deps('unlimited'),
    );
    expect(subscription.group).toBe('shared');
  });
});

describe('deliver', () => {
  it('acks a valid payload and calls handle', async () => {
    const queue = new MemoryQueue();
    const handler = new CountingHandler();
    const options = deps();
    await subscribeHandler(queue, handler, options);
    await expect(deliver(queue, payload)).resolves.toBe('ack');
    expect(handler.calls).toBe(1);
    await expect(options.quarantine.list()).resolves.toEqual([]);
  });

  it('parks a payload the event schema rejects and drops it', async () => {
    const queue = new MemoryQueue();
    const handler = new CountingHandler();
    const options = deps();
    await subscribeHandler(queue, handler, options);
    await expect(deliver(queue, { postId: 1 })).resolves.toBe('drop');
    expect(handler.calls).toBe(0);
    const parked = await options.quarantine.list();
    expect(parked).toEqual([
      expect.objectContaining({
        source: 'domain-events',
        operation: 'deliver',
        subject: 'posts.published:1',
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
          id: '1',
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
    const options = deps();
    await subscribeHandler(queue, new StrictHandler(), options);
    await expect(deliver(queue, payload)).resolves.toBe('drop');
    expect(await options.quarantine.list()).toEqual([
      expect.objectContaining({
        error: { name: 'CodedError', message: 'no way', code: 'UNSUPPORTED' },
      }),
    ]);
  });

  it('throws when the park fails, so the queue delivers the payload again', async () => {
    const queue = new MemoryQueue();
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
    await expect(deliver(queue, { postId: 1 })).rejects.toThrow(
      'quarantine is down',
    );
  });

  it('lets a handler throw so the queue can retry', async () => {
    const queue = new MemoryQueue();
    const options = deps();
    await subscribeHandler(queue, new ThrowingHandler(), options);
    await expect(deliver(queue, payload)).rejects.toThrow('handler failed');
    await expect(options.quarantine.list()).resolves.toEqual([]);
  });
});

function deliver(queue: MemoryQueue, payload: unknown) {
  const subscription = queue.subscriptions[0];
  if (subscription === undefined) throw new Error('expected a subscription');
  const message: QueueMessage<unknown> = {
    id: '1',
    topic: subscription.topic,
    payload,
    deliveries: 1,
  };
  return subscription.handler(message);
}
