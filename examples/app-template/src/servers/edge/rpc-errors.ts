import { toRpcError } from './to-rpc-error.js';

/** Middleware for every procedure. Rethrows with `toRpcError`. */
export async function rpcErrors({
  next,
}: {
  next: () => Promise<unknown>;
}): Promise<unknown> {
  try {
    return await next();
  } catch (error) {
    throw toRpcError(error);
  }
}
