import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import type { Membership } from '#shared/services/membership.js';
import { AddMember } from './api/commands/add-member.js';
import { CreateOrganization } from './api/commands/create-organization.js';
import { ListMine } from './api/queries/list-mine.js';

export function composeOrganizations(deps: {
  organizations: OrganizationRepository;
  users: UserRepository;
  membership: Membership;
}) {
  return {
    createOrganization: new CreateOrganization({
      organizations: deps.organizations,
      users: deps.users,
    }),
    addMember: new AddMember(deps),
    listMine: new ListMine({
      organizations: deps.organizations,
      users: deps.users,
    }),
  };
}
