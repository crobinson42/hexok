import type { UserRepository } from '#shared/ports/user-repository.js';
import { Login } from './api/commands/login.js';
import { Logout } from './api/commands/logout.js';
import { WhoAmI } from './api/queries/who-am-i.js';
import type { Credentials } from './ports/credentials.js';

export function composeAuth(deps: {
  credentials: Credentials;
  users: UserRepository;
}) {
  return {
    login: new Login({
      credentials: deps.credentials,
      users: deps.users,
    }),
    logout: new Logout(),
    whoAmI: new WhoAmI({ users: deps.users }),
  };
}
