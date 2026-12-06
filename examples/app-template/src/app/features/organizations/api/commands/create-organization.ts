import { randomUUID } from 'node:crypto';
import type { UseCase } from 'hexok';
import { z } from 'zod';
import { OrganizationEntity } from '#data/entities/organization.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

export const createOrganizationInput = z.object({
  name: z.string().min(1),
});

export type CreateOrganizationInput = z.infer<typeof createOrganizationInput>;

/** Creates an organization and adds the caller as a member. */
export class CreateOrganization extends AuthenticatedUseCase(
  'organizations.create',
  {
    input: createOrganizationInput,
  },
) {
  constructor(
    private readonly deps: {
      organizations: OrganizationRepository;
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: z.output<typeof createOrganizationInput>,
  ): Promise<OrganizationEntity> {
    const user = await this.deps.users.get(ctx.caller.userId);
    if (user === null) {
      throw DomainError.UserNotFound({ id: ctx.caller.userId });
    }
    const organization = OrganizationEntity.create({
      id: randomUUID(),
      name: input.name,
    });
    user.addMembership(organization.props.id);
    await this.deps.organizations.save(organization);
    await this.deps.users.save(user);
    return organization;
  }
}
