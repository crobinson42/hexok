import type { UseCase } from 'hexok';
import { z } from 'zod';
import { AuthenticatedUseCase } from '#shared/authenticated-use-case.js';

export const logoutInput = z.object({});

/**
 * Requires a signed-in caller. The gateway deletes the session. This use
 * case does not see the token.
 */
export class Logout extends AuthenticatedUseCase('auth.logout', {
  input: logoutInput,
}) {
  async execute(
    _ctx: UseCase.Ctx<typeof AuthenticatedUseCase>,
    _input: z.output<typeof logoutInput>,
  ): Promise<null> {
    // placeholder - the logic for logging out would be implemented in this use-case.
    return null;
  }
}
