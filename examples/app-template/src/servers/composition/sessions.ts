import type { SessionConfig } from '@hexok/auth';
import {
  JoseSessionToken,
  type JoseSessionTokenConfig,
} from '@hexok/auth-jose';
import { RedisSessionStore } from '@hexok/auth-redis';
import type { Logger } from '@hexok/logger';
import { JwtSessions } from '#adapters/auth/jwt-sessions.js';
import { callerSchema } from '#data/schemas/caller.js';

/**
 * The session infra HTTP injects. Redis keeps the caller under a session id.
 * Jose signs that id into a JWT. Start `store` before the first call and
 * stop it on shutdown.
 *
 * `sessionConfig` and `joseConfig` read the two configs from the environment.
 */
export function createSessions(options: {
  session: SessionConfig;
  token: JoseSessionTokenConfig;
  redisUrl: string;
  logger: Logger;
}): {
  sessions: JwtSessions;
  store: RedisSessionStore<typeof callerSchema>;
} {
  const store = new RedisSessionStore({
    redis: options.redisUrl,
    identity: callerSchema,
    keyPrefix: 'app-template:session:',
    logger: options.logger,
    ...options.session,
  });
  const token = new JoseSessionToken(options.token);
  return { sessions: new JwtSessions({ store, token }), store };
}
