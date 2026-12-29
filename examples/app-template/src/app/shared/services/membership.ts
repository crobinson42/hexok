import { DomainError } from '#data/errors/domain.js';
import type { UserRepository } from '#shared/ports/user-repository.js';

/**
 * Shared membership policy. Loads the user and runs `User.requireMember`.
 * Post writes and `AddMember` take this on `deps`. It is not a port.
 */
export class Membership {
  constructor(private readonly deps: { users: UserRepository }) {}

  async requireOrgMember(
    userId: string,
    organizationId: string,
  ): Promise<void> {
    const user = await this.deps.users.get(userId);
    if (user === null) throw DomainError.UserNotFound({ id: userId });
    user.requireMember(organizationId);
  }
}
