import { Adapter, type EventInstance } from 'hexok';
import type { DomainEvents } from '#data/events/domain-events.js';
import { DomainEventPublisher } from '#shared/ports/domain-event-publisher.js';

export class RecordingDomainEvents extends Adapter(DomainEventPublisher) {
  readonly events: EventInstance<typeof DomainEvents>[] = [];

  override async publish(
    event: EventInstance<typeof DomainEvents>,
  ): Promise<void> {
    this.events.push(event);
  }
}
