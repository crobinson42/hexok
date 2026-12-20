import type { Logger } from '@hexok/logger';
import { normalizeFailure, type Quarantine } from '@hexok/quarantine';
import type {
  Queue,
  QueueDisposition,
  QueueMaxDeliveries,
  QueueMessage,
} from '@hexok/queue';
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
 * a static `group` on the class, or the handler token. A payload that
 * `event.parse` throws on is logged, parked, and dropped. A parse failure
 * is permanent, so it is never retried. When the park fails, the throw lets
 * the queue retry the delivery, as `@hexok/integration-events` does. A throw
 * from `handle` propagates so the queue can retry until `maxDeliveries`.
 *
 * The caller's `quarantine` decides whether a parked payload survives a
 * restart. The worker passes an in-process `MemoryQuarantine`.
 */
export async function subscribeHandler(
  queue: Queue,
  handler: QueueEventHandler,
  options: {
    readonly maxDeliveries: QueueMaxDeliveries;
    readonly quarantine: Pick<Quarantine, 'park'>;
    readonly logger: Logger;
  },
): Promise<{ topic: string; group: string }> {
  const topic = handler.event.token;
  const group = groupOf(handler);
  await queue.subscribe(topic, {
    consumerGroup: group,
    maxDeliveries: options.maxDeliveries,
    handler: (message) => deliver(handler, group, message, options),
  });
  return { topic, group };
}

async function deliver(
  handler: QueueEventHandler,
  group: string,
  message: QueueMessage<unknown>,
  deps: {
    readonly quarantine: Pick<Quarantine, 'park'>;
    readonly logger: Logger;
  },
): Promise<QueueDisposition> {
  let event: object;
  try {
    event = parseEvent(handler, message.payload);
  } catch (error) {
    await reject(handler, group, message, error, deps);
    return 'drop';
  }
  await handler.handle(event as never);
  return 'ack';
}

/** Logs and parks a payload that `event.parse` threw on. A failed park throws, so the queue delivers it again. */
async function reject(
  handler: QueueEventHandler,
  group: string,
  message: QueueMessage<unknown>,
  error: unknown,
  deps: {
    readonly quarantine: Pick<Quarantine, 'park'>;
    readonly logger: Logger;
  },
): Promise<void> {
  const topic = handler.event.token;
  deps.logger.error(
    error instanceof Error ? error : new Error('queue: payload did not parse'),
    { topic, group, id: message.id },
  );
  try {
    await deps.quarantine.park({
      source: 'domain-events',
      operation: 'deliver',
      subject: `${topic}:${message.id}`,
      payload: message.payload,
      error: normalizeFailure(error),
      attempts: message.deliveries,
      occurredAt: new Date(),
      context: { group },
    });
  } catch (parkError) {
    deps.logger.error(
      parkError instanceof Error ? parkError : new Error('park failed'),
      { topic, group, id: message.id },
    );
    throw parkError;
  }
}

function parseEvent(handler: QueueEventHandler, payload: unknown): object {
  const event = handler.event as unknown as {
    parse(value: unknown): object;
  };
  return event.parse(payload);
}
