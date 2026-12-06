import type { AuthRefusal } from '@hexok/auth';
import type { Result } from 'hexok';
import type { Caller } from '#data/schemas/caller.js';

/**
 * What a gateway uses to turn a caller into a JWT and back.
 * The server injects one. A product can replace it.
 */
export type SessionJwt = {
  /** Caller to a new session id, then that id to a JWT. */
  toJwt(caller: Caller): Promise<string>;
  /** JWT to its session id, then that id to the caller. */
  fromJwt(jwt: string | undefined): Promise<Result<Caller, AuthRefusal>>;
  /** JWT to its session id, then delete that session. */
  revoke(jwt: string | undefined): Promise<void>;
};
