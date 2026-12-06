import type { RedisQueue } from '@hexok/queue-redis';
import { QueueDomainEventPublisher } from '#adapters/redis/queue-domain-event-publisher.js';

/** The port use cases publish domain events through. */
export function createPublishers(runtime: { domainEventsQueue: RedisQueue }): {
  domainEvents: QueueDomainEventPublisher;
} {
  return {
    domainEvents: new QueueDomainEventPublisher({
      queue: runtime.domainEventsQueue,
    }),
  };
}
