import type { Queue, QueueDisposition, QueueMaxDeliveries } from '@hexok/queue';
import { CodedError } from 'hexok';
import { groupOf } from './handler-group.js';

/**
 * One constructed event handler. `handle` is typed `never` so a mixed array
 * still passes. The cast stays in {@link subscribeHandler}.
 */
export type QueueEventHandler = {
  readonly token: string;
  readonly event: {
    readonly token: string;
  };
  handle(event: never): Promise<void> | void;
};

/**
 * Subscribe one handler. The topic is the event token. The consumer group is
 * a static `group` on the class, or the handler token. A payload the event
 * schema rejects is `drop`. A throw from `handle` propagates so the queue
 * can retry until `maxDeliveries`.
 */
export async function subscribeHandler(
  queue: Queue,
  handler: QueueEventHandler,
  options: { readonly maxDeliveries: QueueMaxDeliveries },
): Promise<{ topic: string; group: string }> {
  const topic = handler.event.token;
  const group = groupOf(handler);
  await queue.subscribe(topic, {
    consumerGroup: group,
    maxDeliveries: options.maxDeliveries,
    handler: (message) => deliver(handler, message.payload),
  });
  return { topic, group };
}

async function deliver(
  handler: QueueEventHandler,
  payload: unknown,
): Promise<QueueDisposition> {
  let event: object;
  try {
    event = parseEvent(handler, payload);
  } catch (error) {
    if (error instanceof CodedError) return 'drop';
    throw error;
  }
  await handler.handle(event as never);
  return 'ack';
}

function parseEvent(handler: QueueEventHandler, payload: unknown): object {
  const event = handler.event as unknown as {
    parse(value: unknown): object;
  };
  return event.parse(payload);
}
