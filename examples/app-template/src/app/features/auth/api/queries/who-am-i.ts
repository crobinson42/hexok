import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { UserEntity } from '#data/entities/user.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

export const whoAmIInput = z.object({});

/** The user the session names. */
export class WhoAmI extends AuthenticatedUseCase('auth.whoAmI', {
  input: whoAmIInput,
}) {
  constructor(
    private readonly deps: {
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    _input: z.output<typeof whoAmIInput>,
  ): Promise<UserEntity> {
    const user = await this.deps.users.get(ctx.caller.userId);
    if (user === null) {
      throw DomainError.UserNotFound({ id: ctx.caller.userId });
    }
    return user;
  }
}
