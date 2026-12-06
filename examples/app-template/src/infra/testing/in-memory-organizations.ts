import { Adapter } from 'hexok';
import { OrganizationEntity } from '#data/entities/organization.js';
import { OrganizationRepository } from '#shared/ports/organization-repository.js';

type OrganizationProps = ConstructorParameters<typeof OrganizationEntity>[0];

export class InMemoryOrganizations extends Adapter(OrganizationRepository) {
  readonly #rows = new Map<string, OrganizationProps>();

  constructor(rows: readonly OrganizationProps[] = []) {
    super();
    for (const row of rows) {
      this.#rows.set(row.id, structuredClone(row));
    }
  }

  override async get(id: string): Promise<OrganizationEntity | null> {
    const props = this.#rows.get(id);
    return props === undefined
      ? null
      : OrganizationEntity.restore(structuredClone(props));
  }

  override async getMany(
    ids: readonly string[],
  ): Promise<readonly OrganizationEntity[]> {
    const found: OrganizationEntity[] = [];
    for (const id of ids) {
      const organization = await this.get(id);
      if (organization !== null) found.push(organization);
    }
    return found;
  }

  override async save(organization: OrganizationEntity): Promise<void> {
    this.#rows.set(
      organization.props.id,
      structuredClone(organization.toProps()),
    );
    organization.commit();
  }
}
