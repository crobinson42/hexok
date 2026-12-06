import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { UserEntity } from '#data/entities/user.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

export const addMemberInput = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
});

export type AddMemberInput = z.infer<typeof addMemberInput>;

/**
 * Adds a user to an organization. Does not check that the caller belongs
 * to the organization.
 */
export class AddMember extends AuthenticatedUseCase('organizations.addMember', {
  input: addMemberInput,
}) {
  constructor(
    private readonly deps: {
      organizations: OrganizationRepository;
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: z.output<typeof addMemberInput>,
  ): Promise<UserEntity> {
    const organization = await this.deps.organizations.get(
      input.organizationId,
    );
    if (organization === null) {
      throw DomainError.OrganizationNotFound({ id: input.organizationId });
    }
    const user = await this.deps.users.get(input.userId);
    if (user === null) throw DomainError.UserNotFound({ id: input.userId });
    user.addMembership(organization.props.id);
    await this.deps.users.save(user);
    return user;
  }
}
