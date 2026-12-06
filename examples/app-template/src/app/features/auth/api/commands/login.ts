import type { UseCase } from 'hexok';
import { z } from 'zod';
import { DomainError } from '#data/errors/domain.js';
import type { Caller } from '#data/schemas/caller.js';
import type { UserRepository } from '#shared/ports/user-repository.js';
import { PublicUseCase } from '#shared/public-use-case.js';
import type { Credentials } from '../../ports/credentials.js';

export const loginInput = z.object({
  userId: z.string().min(1),
  password: z.string().min(1),
});

export type LoginInput = z.infer<typeof loginInput>;

/**
 * Checks the password and loads the user. The gateway turns that caller
 * into a JWT. This use case does not see it. A missing user is the same
 * refusal as a wrong password.
 */
export class Login extends PublicUseCase('auth.login', {
  input: loginInput,
}) {
  constructor(
    private readonly deps: {
      credentials: Credentials;
      users: UserRepository;
    },
  ) {
    super();
  }

  async execute(
    _ctx: UseCase.Ctx<typeof PublicUseCase>,
    input: z.output<typeof loginInput>,
  ): Promise<Caller> {
    const accepted = await this.deps.credentials.check(input);
    if (!accepted) throw DomainError.InvalidCredentials();
    const user = await this.deps.users.get(input.userId);
    if (user === null) throw DomainError.InvalidCredentials();
    return { userId: user.props.id };
  }
}
