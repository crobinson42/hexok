import type { Queue } from '@hexok/queue';
import { Adapter, type EventInstance } from 'hexok';
import { DomainEvents } from '#data/events/domain-events.js';
import { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';

export class QueueDomainEventPublisher extends Adapter(DomainEventPublisher) {
  constructor(private readonly deps: { queue: Queue }) {
    super();
  }

  override async publish(
    event: EventInstance<typeof DomainEvents>,
  ): Promise<void> {
    // Reject an event that is not in the catalog. The topic stays the event token.
    const message = DomainEvents.message(event);
    await this.deps.queue.publish(event.token, message.payload);
  }
}
