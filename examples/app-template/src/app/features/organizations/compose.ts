import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import { AddMember } from './api/commands/add-member.js';
import { CreateOrganization } from './api/commands/create-organization.js';
import { ListMine } from './api/queries/list-mine.js';

export function composeOrganizations(deps: {
  organizations: OrganizationRepository;
  users: UserRepository;
}) {
  return {
    createOrganization: new CreateOrganization(deps),
    addMember: new AddMember(deps),
    listMine: new ListMine(deps),
  };
}
