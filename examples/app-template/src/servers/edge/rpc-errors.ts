import { type MiddlewareFn, mapStreamErrors } from '@ts-pf/server';
import { toRpcError } from './to-rpc-error.js';

/**
 * Middleware for every procedure. Rethrows with `toRpcError`.
 * `mapStreamErrors` keeps the chain's result type and maps a throw from a
 * stream after the procedure has already returned.
 */
export const rpcErrors: MiddlewareFn = async ({ next }) => {
  try {
    return mapStreamErrors(await next(), toRpcError);
  } catch (error) {
    throw toRpcError(error);
  }
};
