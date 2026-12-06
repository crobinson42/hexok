import type { UseCase } from 'hexok';
import { z } from 'zod';
import type { UserEntity } from '#data/entities/user.js';
import { DomainError } from '#data/errors/domain.js';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

export const getUserInput = z.object({
  id: z.string().min(1),
});

export type GetUserInput = z.infer<typeof getUserInput>;

/** Loads a user by id. Does not check membership. */
export class GetUser extends AuthenticatedUseCase('users.get', {
  input: getUserInput,
}) {
  constructor(
    private readonly deps: {
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    input: z.output<typeof getUserInput>,
  ): Promise<UserEntity> {
    const user = await this.deps.users.get(input.id);
    if (user === null) throw DomainError.UserNotFound({ id: input.id });
    return user;
  }
}
