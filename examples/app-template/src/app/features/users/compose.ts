import type { UserRepository } from '#shared/ports/user-repository.js';
import { CreateUser } from './api/commands/create-user.js';
import { GetUser } from './api/queries/get-user.js';

export function composeUsers(deps: { users: UserRepository }) {
  return {
    createUser: new CreateUser(deps),
    getUser: new GetUser(deps),
  };
}
