import { Adapter } from 'hexok';
import { UserEntity } from '#data/entities/user.js';
import { UserRepository } from '#shared/ports/user-repository.js';

type UserProps = ConstructorParameters<typeof UserEntity>[0];

export class InMemoryUsers extends Adapter(UserRepository) {
  readonly #rows = new Map<string, UserProps>();

  constructor(rows: readonly UserProps[] = []) {
    super();
    for (const row of rows) {
      this.#rows.set(row.id, structuredClone(row));
    }
  }

  override async get(id: string): Promise<UserEntity | null> {
    const props = this.#rows.get(id);
    return props === undefined
      ? null
      : UserEntity.restore(structuredClone(props));
  }

  override async save(user: UserEntity): Promise<void> {
    this.#rows.set(user.props.id, structuredClone(user.toProps()));
    user.commit();
  }
}
