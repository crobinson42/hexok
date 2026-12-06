import { Adapter } from 'hexok';
import { SubscriberEntity } from '#data/entities/subscriber.js';
import { SubscriberRepository } from '#shared/ports/subscriber-repository.js';

type SubscriberProps = ConstructorParameters<typeof SubscriberEntity>[0];

export class InMemorySubscribers extends Adapter(SubscriberRepository) {
  readonly #rows = new Map<string, SubscriberProps>();

  override async getByEmail(
    organizationId: string,
    email: string,
  ): Promise<SubscriberEntity | null> {
    const props = this.#rows.get(`${organizationId}:${email}`);
    return props === undefined
      ? null
      : SubscriberEntity.restore(structuredClone(props));
  }

  override async getById(id: string): Promise<SubscriberEntity | null> {
    for (const props of this.#rows.values()) {
      if (props.id === id) {
        return SubscriberEntity.restore(structuredClone(props));
      }
    }
    return null;
  }

  override async list(): Promise<readonly SubscriberEntity[]> {
    return [...this.#rows.values()].map((props) =>
      SubscriberEntity.restore(structuredClone(props)),
    );
  }

  override async listByOrganization(
    organizationId: string,
  ): Promise<readonly SubscriberEntity[]> {
    return [...this.#rows.values()]
      .filter((props) => props.organizationId === organizationId)
      .map((props) => SubscriberEntity.restore(structuredClone(props)));
  }

  override async save(subscriber: SubscriberEntity): Promise<void> {
    this.#rows.set(
      `${subscriber.props.organizationId}:${subscriber.props.email}`,
      structuredClone(subscriber.toProps()),
    );
    subscriber.commit();
  }
}
