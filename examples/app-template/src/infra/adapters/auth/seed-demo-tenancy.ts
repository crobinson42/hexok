import { OrganizationEntity } from '#data/entities/organization.js';
import { UserEntity } from '#data/entities/user.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import { demoOrganization } from './demo-organization.js';
import { demoTenancyUsers } from './demo-tenancy-users.js';

/**
 * Writes ada, bea, and the demo organization when they are missing. HTTP
 * calls this at start. A test can pass the same props to an in-memory
 * store without awaiting this.
 */
export async function seedDemoTenancy(deps: {
  users: UserRepository;
  organizations: OrganizationRepository;
}): Promise<void> {
  if ((await deps.organizations.get(demoOrganization.id)) === null) {
    await deps.organizations.save(OrganizationEntity.create(demoOrganization));
  }
  for (const props of demoTenancyUsers) {
    if ((await deps.users.get(props.id)) === null) {
      await deps.users.save(UserEntity.create(props));
    }
  }
}
