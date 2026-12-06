import { bearerToken } from '@hexok/auth';
import type { Logger } from '@hexok/logger';
import { DomainError } from '#data/errors/domain.js';
import type { SessionJwt } from '#features/auth/ports/session-jwt.js';
import type { PublicCtx } from '#shared/public-use-case.js';
import { toRpcError } from './to-rpc-error.js';

/**
 * Each request's facts. `api` is what use cases receive. `token` is the
 * bearer JWT, present only after `fromJwt` accepted it. Use cases do not
 * see it. Login and logout use the injected `SessionJwt`, not this bag.
 */
export type RpcCtx = {
  readonly api: PublicCtx;
  readonly token?: string;
};

/**
 * The request's context from an `Authorization: Bearer <token>` header. No
 * header is an anonymous caller. Another scheme, or a JWT that proves no
 * session, is `Unauthenticated` before any procedure runs. Every refusal
 * looks the same to the client. The refusal code is logged and is not sent.
 */
export function callerContext(sessions: SessionJwt, logger: Logger) {
  return async (authorization: string | null | undefined): Promise<RpcCtx> => {
    if (authorization === null || authorization === undefined) {
      return { api: {} };
    }
    const token = bearerToken(authorization);
    const found = await sessions.fromJwt(token);
    if (!found.ok) {
      logger.warn('authentication refused', { code: found.code });
      throw toRpcError(DomainError.Unauthenticated());
    }
    return token === undefined
      ? { api: { caller: found.value } }
      : { api: { caller: found.value }, token };
  };
}
