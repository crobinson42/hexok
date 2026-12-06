import { UseCase } from 'hexok';
import type { Caller } from '#data/schemas/caller.js';
import type { InputSpec } from './authenticated-use-case.js';

/**
 * Context for `PublicUseCase`. HTTP builds this from the request. No
 * `caller` is an anonymous request.
 */
export type PublicCtx = {
  caller?: Caller;
};

/** Login, create user, and subscribe. `caller` is optional. */
export const PublicUseCase = UseCase.context<
  PublicCtx,
  InputSpec
>().parseInput();
