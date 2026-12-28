import { type StandardSchemaV1, UseCase } from 'hexok';
import { DomainError } from '#data/errors/domain.js';
import type { Caller } from '#data/schemas/caller.js';

/**
 * Context for `AuthenticatedUseCase`. The family guard requires `caller`.
 * `execute` treats it as present.
 */
export type AuthenticatedCtx = {
  caller: Caller;
};

/** Each API use case declares the schema of its `execute` input. */
export type InputSpec = {
  input: StandardSchemaV1;
};

function requireCaller({ ctx }: { ctx: AuthenticatedCtx }): void {
  if (ctx.caller === undefined) throw DomainError.SignInRequired();
}

/**
 * Every signed-in call. The caller guard runs before `.parseInput()`, so an
 * anonymous caller gets `SignInRequired` and never the input's schema issues.
 */
export const AuthenticatedUseCase = UseCase.context<
  AuthenticatedCtx,
  InputSpec
>()
  .guard(requireCaller)
  .parseInput();
