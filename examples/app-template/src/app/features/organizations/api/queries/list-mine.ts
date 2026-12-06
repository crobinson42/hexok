import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { OrganizationEntity } from '#data/entities/organization.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { OrganizationRepository } from '#shared/ports/organization-repository.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

export const listMineInput = z.object({});

/** The organizations the caller belongs to. */
export class ListMine extends AuthenticatedUseCase('organizations.listMine', {
  input: listMineInput,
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
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    _input: z.output<typeof listMineInput>,
  ): Promise<readonly OrganizationEntity[]> {
    const user = await this.deps.users.get(ctx.caller.userId);
    if (user === null) {
      throw DomainError.UserNotFound({ id: ctx.caller.userId });
    }
    return this.deps.organizations.getMany(user.props.organizationIds);
  }
}
