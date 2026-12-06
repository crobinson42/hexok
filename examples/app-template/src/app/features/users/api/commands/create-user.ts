import type { UseCase } from 'hexok';
import { z } from 'zod';
import { UserEntity } from '#data/entities/user.js';
import { DomainError } from '#data/errors/domain.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import { PublicUseCase } from '#shared/public-use-case.js';

export const createUserInput = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});

export type CreateUserInput = z.infer<typeof createUserInput>;

/** Creates an identity. This does not set a password. */
export class CreateUser extends PublicUseCase('users.create', {
  input: createUserInput,
}) {
  constructor(
    private readonly deps: {
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof PublicUseCase>,
    input: z.output<typeof createUserInput>,
  ): Promise<UserEntity> {
    const existing = await this.deps.users.get(input.id);
    if (existing !== null)
      throw DomainError.UserAlreadyExists({ id: input.id });
    const user = UserEntity.create({
      id: input.id,
      name: input.name,
      organizationIds: [],
    });
    await this.deps.users.save(user);
    return user;
  }
}
