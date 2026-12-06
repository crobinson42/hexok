import { UseCase } from 'hexok';
import { DomainError } from '#data/errors/domain.js';

/**
 * Private to this module. In-project callers receive it from
 * `InternalUseCase.call`. A request body cannot construct it.
 */
const internalCaller: unique symbol = Symbol('app-template.internal');

export type InternalCtx = {
  readonly [internalCaller]: true;
  /** Set by a scheduled tick. Absent for a handler or another in-process caller. */
  readonly signal?: AbortSignal;
};

function internalCallerGuard({ ctx }: { ctx: InternalCtx }): void {
  if (ctx[internalCaller] !== true) {
    throw DomainError.InternalCallerRequired();
  }
}

function call(signal?: AbortSignal): InternalCtx {
  return signal === undefined
    ? { [internalCaller]: true }
    : { [internalCaller]: true, signal };
}

const factory = UseCase.context<InternalCtx>().guard(internalCallerGuard);

/** Context for internal and scheduled use cases. `call` builds that context. */
export const InternalUseCase = Object.assign(factory, { call });
