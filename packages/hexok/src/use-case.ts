import { validationError } from './coded-error.js';
import type { StandardSchemaV1 } from './standard-schema.js';
import { validate } from './validate.js';

/**
 * Application service. Pass ports through the constructor.
 * `execute` is required; the compiler errors on the class when it is missing.
 * Declare the input and output on `execute` — those are the types callers see.
 * A refusal throws an {@link Errors} catalog member. The application catches it.
 *
 * ```ts
 * class CreateUser extends UseCase('user.create') {
 *   constructor(private readonly deps: { users: UserRepository }) { super() }
 *   async execute(input: { email: string }): Promise<{ id: string }> {
 *     return { id: input.email }
 *   }
 * }
 * ```
 */
export function UseCase<const Token extends string>(token: Token) {
  abstract class UseCaseClass {
    /** Use-case name. Literal type of the string passed to {@link UseCase}. */
    static readonly token: Token = token;
    /** Nominal marker. Each `UseCase(...)` call is a distinct class. */
    readonly #brand = true;

    constructor() {
      void this.#brand;
    }

    /**
     * Required. Annotate `input` and the return type on the subclass;
     * callers of the subclass see those types.
     */
    abstract execute(input: unknown): Promise<unknown>;
  }

  return UseCaseClass;
}

type ReservedKey = 'token' | 'prototype' | 'name' | 'length';

/** A bag that uses a reserved class static fails on that property. */
type ReservedOk<S> = {
  [K in keyof S]: K extends ReservedKey ? never : S[K];
};

type NoStatics = Record<never, never>;

/** Static bag minus names that would overwrite the class constructor. */
type Statics<S> = Omit<S, ReservedKey>;

const RESERVED_STATICS: ReadonlySet<string> = new Set([
  'token',
  'prototype',
  'name',
  'length',
]);

/**
 * Family of use cases that receive a caller context on `execute`.
 * Returns a factory: a token, or a token and statics when `Spec` has keys.
 * `execute` is required; annotate it on the subclass — callers see those types.
 * A guard and hooks, when set, run around that method. Constructing a member
 * that declares `execute` as a class field then throws.
 * Statics are application data copied onto the class.
 * {@link ContextFactory.parseInput} validates `spec.input` and passes the schema output to `execute`.
 * A guard may return `{ input }` to replace the value later stages see.
 * {@link UseCase.GuardParameters} reads the guard's call off the factory.
 * {@link UseCase.Ctx} reads that call's context type.
 * {@link context} returns that factory. {@link ContextFactory.guard} and
 * {@link ContextFactory.hooks} return it again.
 *
 * ```ts
 * const ApiUseCase = UseCase.context<
 *   ApiContext,
 *   { input: StandardSchemaV1; permission: string }
 * >()
 *   .guard((call) => {
 *     if (call.ctx.sessionId.length < 1 || call.spec.permission.length < 1) {
 *       throw new Error('unauthorized')
 *     }
 *   })
 *   .hooks({
 *     preExecute: () => ({ started: Date.now() }),
 *     postExecute(_call, state) {
 *       void state.started
 *     },
 *   })
 *
 * class FindUsers extends ApiUseCase('user.find', {
 *   input: z.object({ query: z.string() }),
 *   permission: 'users.read',
 * }) {
 *   constructor(private readonly deps: { users: UserRepository }) { super() }
 *   async execute(
 *     ctx: UseCase.Ctx<typeof ApiUseCase>,
 *     input: { query: string },
 *   ): Promise<User[]> {
 *     return this.deps.users.search(input.query)
 *   }
 * }
 * ```
 */
export namespace UseCase {
  /**
   * Call passed to a {@link context} guard.
   * `ctx` is the per-call context. `spec` is the static contract.
   * `token` is the use-case name. `input` is the argument passed to `execute`.
   *
   * ```ts
   * type Call = UseCase.GuardParameters<typeof ApiUseCase>
   * ```
   */
  export type GuardParameters<Factory> =
    Factory extends GuardParametersSlot<infer Ctx, infer Spec>
      ? Call<Ctx, Spec>
      : never;

  /**
   * Context type of a {@link context} factory.
   * Pass the factory. A subclass, and a plain {@link UseCase} class, are `never`.
   *
   * ```ts
   * async execute(
   *   ctx: UseCase.Ctx<typeof ApiUseCase>,
   *   input: { query: string },
   * ): Promise<User[]> {}
   * ```
   */
  export type Ctx<Factory> = GuardParameters<Factory>['ctx'];

  /**
   * Factory returned by {@link context}.
   * An exported const infers this type.
   * `guard` and `hooks` return the same factory.
   */
  export interface ContextFactory<Ctx, Spec = NoStatics>
    extends ReturnType<typeof buildContext<Ctx, Spec>> {
    /**
     * Runs after guards already registered, and before `execute`.
     * Returns the same factory.
     * A returned `{ input }` replaces the value later guards, hooks, and `execute` see.
     * `void` leaves the current input alone.
     */
    guard(
      guard: (call: Call<Ctx, Spec>) => GuardResult | Promise<GuardResult>,
    ): ContextFactory<Ctx, Spec>;
    /**
     * Validates `spec.input` and passes the schema output to `execute`.
     * Appends that check as a guard, so it runs after guards already registered.
     * Requires `Spec` to include `input: StandardSchemaV1`.
     * A second call throws `hexok: UseCase input is already parsed`.
     * Returns the same factory.
     */
    parseInput(
      this: Spec extends { input: StandardSchemaV1 }
        ? ContextFactory<Ctx, Spec>
        : never,
    ): ContextFactory<Ctx, Spec>;
    /**
     * Lifecycle around `execute`. The value returned from `preExecute` is the
     * `state` argument of `postExecute`, `onCatch`, and `onFinally`.
     * A second call throws when this factory already has hooks.
     */
    hooks<State = void>(
      definition: HookDefinition<Ctx, Spec, State>,
    ): ContextFactory<Ctx, Spec>;
  }

  /**
   * Family factory. Pass the context type.
   * The argument is a settings object with no keys yet.
   */
  export function context<Ctx, Spec = NoStatics>(
    config?: ContextConfig,
  ): unknown extends Ctx
    ? 'Pass a type argument: UseCase.context<Ctx>()'
    : ContextFactory<Ctx, Spec> {
    void config;
    return bindFactory<Ctx, Spec>({}) as unknown extends Ctx
      ? 'Pass a type argument: UseCase.context<Ctx>()'
      : ContextFactory<Ctx, Spec>;
  }
}

/** Values a guard and the hooks share for one invocation. */
type Call<Ctx, Spec> = {
  readonly ctx: Ctx;
  readonly spec: Spec;
  readonly token: string;
  /**
   * The current input. A guard that returns `{ input }` replaces it for
   * later guards, hooks, and `execute`.
   */
  readonly input: unknown;
};

/** What a guard may return. `void` keeps the current input. */
type GuardResult = void | { readonly input: unknown };

type Performed<Ctx, Spec> = Call<Ctx, Spec> & {
  readonly result: unknown;
};

type Caught<Ctx, Spec> = Call<Ctx, Spec> & {
  readonly error: unknown;
};

type Settled<Ctx, Spec> =
  | (Call<Ctx, Spec> & {
      readonly status: 'success';
      readonly result: unknown;
    })
  | (Call<Ctx, Spec> & {
      readonly status: 'failure';
      readonly error: unknown;
    });

/** Settings for {@link UseCase.context}. There are none yet. */
type ContextConfig = Record<string, never>;

type ContextGuard<Ctx, Spec> = (
  call: Call<Ctx, Spec>,
) => GuardResult | Promise<GuardResult>;

type HookDefinition<Ctx, Spec, State> = {
  preExecute?: (call: Call<Ctx, Spec>) => State | Promise<State>;
  postExecute?: (
    call: Performed<Ctx, Spec>,
    state: Awaited<State>,
  ) => void | Promise<void>;
  onCatch?: (
    call: Caught<Ctx, Spec>,
    state: Awaited<State> | undefined,
  ) => void | Promise<void>;
  onFinally?: (
    call: Settled<Ctx, Spec>,
    state: Awaited<State> | undefined,
  ) => void | Promise<void>;
};

/** Hooks stored on one factory. State is erased after `.hooks()` checks it. */
type StoredHooks<Ctx, Spec> = {
  preExecute?: (call: Call<Ctx, Spec>) => unknown;
  postExecute?: (
    call: Performed<Ctx, Spec>,
    state: unknown,
  ) => void | Promise<void>;
  onCatch?: (call: Caught<Ctx, Spec>, state: unknown) => void | Promise<void>;
  onFinally?: (
    call: Settled<Ctx, Spec>,
    state: unknown,
  ) => void | Promise<void>;
};

/** Type-only mark. Absent at runtime. Same symbol in {@link UseCase.GuardParameters}. */
declare const guardParameters: unique symbol;

type GuardParametersSlot<Ctx, Spec> = {
  readonly [guardParameters]?: (call: Call<Ctx, Spec>) => void;
};

type Slots<Ctx, Spec> = {
  guard?: ContextGuard<Ctx, Spec>;
  hooks?: StoredHooks<Ctx, Spec>;
  /** Set once {@link UseCase.ContextFactory.parseInput} has been called. */
  parsed?: true;
};

function storedHooks<Ctx, Spec, State>(
  definition: HookDefinition<Ctx, Spec, State>,
): StoredHooks<Ctx, Spec> | undefined {
  if (
    definition.preExecute === undefined &&
    definition.postExecute === undefined &&
    definition.onCatch === undefined &&
    definition.onFinally === undefined
  ) {
    return undefined;
  }
  return definition as unknown as StoredHooks<Ctx, Spec>;
}

const absentInput: unique symbol = Symbol('hexok.absent-input');

function replacedInput(result: unknown): unknown | typeof absentInput {
  if (typeof result !== 'object' || result === null) return absentInput;
  if (!('input' in result)) return absentInput;
  return result.input;
}

function composeGuard<Ctx, Spec>(
  current: ContextGuard<Ctx, Spec> | undefined,
  next: ContextGuard<Ctx, Spec>,
): ContextGuard<Ctx, Spec> {
  if (current === undefined) return next;
  return async (call) => {
    const first = await current(call);
    const firstInput = replacedInput(first);
    const nextCall =
      firstInput === absentInput ? call : { ...call, input: firstInput };
    const second = await next(nextCall);
    const secondInput = replacedInput(second);
    if (secondInput !== absentInput) return { input: secondInput };
    if (firstInput !== absentInput) return { input: firstInput };
  };
}

function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if (typeof value !== 'object' || value === null || !('~standard' in value)) {
    return false;
  }
  const standard: unknown = value['~standard'];
  return (
    typeof standard === 'object' &&
    standard !== null &&
    'validate' in standard &&
    typeof standard.validate === 'function'
  );
}

function parseSpecInput<Ctx, Spec>(
  call: Call<Ctx, Spec>,
): { readonly input: unknown } {
  const spec = call.spec as { input?: unknown };
  if (!isStandardSchema(spec.input)) {
    throw new Error(
      'hexok: parseInput requires spec.input to be a Standard Schema',
    );
  }
  const parsed = validate(spec.input, call.input);
  if (!parsed.ok) {
    throw validationError(`${call.token} input is invalid`, parsed.issues);
  }
  return { input: parsed.value };
}

function bindFactory<Ctx, Spec>(
  slots: Slots<Ctx, Spec>,
): UseCase.ContextFactory<Ctx, Spec> {
  const factory = buildContext(slots) as UseCase.ContextFactory<Ctx, Spec>;
  Object.defineProperty(factory, 'guard', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: (guard: ContextGuard<Ctx, Spec>) =>
      bindFactory({
        ...slots,
        guard: composeGuard(slots.guard, guard),
      }),
  });
  Object.defineProperty(factory, 'hooks', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: <State>(definition: HookDefinition<Ctx, Spec, State>) => {
      const hooks = storedHooks(definition);
      if (slots.hooks !== undefined && hooks !== undefined) {
        throw new Error('hexok: UseCase hooks are already set');
      }
      return bindFactory({
        ...slots,
        ...(hooks !== undefined ? { hooks } : {}),
      });
    },
  });
  Object.defineProperty(factory, 'parseInput', {
    configurable: true,
    enumerable: false,
    writable: true,
    value: () => {
      if (slots.parsed === true) {
        throw new Error('hexok: UseCase input is already parsed');
      }
      return bindFactory({
        ...slots,
        parsed: true,
        guard: composeGuard(slots.guard, parseSpecInput<Ctx, Spec>),
      });
    },
  });
  return factory;
}

function buildContext<Ctx, Spec = NoStatics>(options?: {
  guard?: ContextGuard<Ctx, Spec>;
  hooks?: StoredHooks<Ctx, Spec>;
}) {
  const guard = options?.guard;
  const hooks = options?.hooks;

  const factory = function family<
    const Token extends string,
    const S extends [keyof Spec] extends [never] ? NoStatics : Spec,
  >(
    token: Token,
    // `S extends Spec` enforces the spec. Intersecting with `Spec` again makes
    // TypeScript build each property's intersection, which is costly for wide types.
    ...args: [keyof Spec] extends [never] ? [] : [statics: S & ReservedOk<S>]
  ) {
    // Conditional rest tuple: index 0 is the statics bag, or absent.
    const statics = bagOf(args as readonly unknown[]);
    const spec = (statics ?? {}) as Spec;

    abstract class Runtime {
      /** Use-case name. Literal type of the string passed to the factory. */
      static readonly token: Token = token;
      /** Nominal marker. Each factory call is a distinct class. */
      readonly #brand = true;

      constructor() {
        void this.#brand;
        if (guard === undefined && hooks === undefined) return;
        installExecute(this, token, guard, hooks, spec);
      }

      /**
       * Required. Annotate `ctx`, `input`, and the return type on the subclass.
       * A guard and hooks run around this method when set.
       */
      abstract execute(ctx: Ctx, input: unknown): Promise<unknown>;
    }

    if (statics !== undefined) assignStatics(Runtime, statics);
    return Runtime as typeof Runtime &
      ([keyof Spec] extends [never] ? NoStatics : Statics<S>);
  };

  return factory as typeof factory & GuardParametersSlot<Ctx, Spec>;
}

function bagOf(args: readonly unknown[]): object | undefined {
  const value = args[0];
  if (typeof value !== 'object' || value === null) return undefined;
  return value;
}

function assignStatics(target: object, statics: object): void {
  const copy: Record<string, unknown> = {};
  const record = statics as Record<string, unknown>;
  for (const key of Object.keys(statics)) {
    if (RESERVED_STATICS.has(key)) continue;
    copy[key] = record[key];
  }
  Object.assign(target, copy);
}

function installExecute<Ctx, Spec>(
  instance: object,
  token: string,
  guard: ContextGuard<Ctx, Spec> | undefined,
  hooks: StoredHooks<Ctx, Spec> | undefined,
  spec: Spec,
): void {
  const prototype = Object.getPrototypeOf(instance) as {
    execute: (this: object, ctx: Ctx, input: unknown) => Promise<unknown>;
  };
  // Own property would shadow this and recurse.
  const execute = prototype.execute;
  // A class field is assigned after this constructor and would replace the
  // wrapped method, so the guard and the hooks would never run.
  if (typeof execute !== 'function') {
    throw new Error(
      `hexok: ${token} must declare execute as a method. A class field skips the guard and the hooks`,
    );
  }

  Object.defineProperty(instance, 'execute', {
    configurable: true,
    writable: true,
    value: async (ctx: Ctx, input: unknown): Promise<unknown> => {
      let current = input;
      if (guard !== undefined) {
        const guardResult = await guard({ ctx, spec, token, input: current });
        const next = replacedInput(guardResult);
        if (next !== absentInput) current = next;
      }
      const call: Call<Ctx, Spec> = { ctx, spec, token, input: current };
      // Local to this invocation. Overlapping execute calls must not share it.
      let state: unknown;
      let succeeded = false;
      let result: unknown;
      let caught: unknown;
      let failed = false;
      try {
        if (hooks?.preExecute !== undefined) {
          state = await hooks.preExecute(call);
        }
        result = await execute.call(instance, ctx, current);
        if (hooks?.postExecute !== undefined) {
          await hooks.postExecute({ ...call, result }, state);
        }
        succeeded = true;
        return result;
      } catch (error) {
        failed = true;
        caught = error;
        if (hooks?.onCatch !== undefined) {
          await hooks.onCatch({ ...call, error }, state);
        }
        throw error;
      } finally {
        if (hooks?.onFinally !== undefined) {
          const settled: Settled<Ctx, Spec> = succeeded
            ? { ...call, status: 'success', result }
            : { ...call, status: 'failure', error: caught };
          if (failed || succeeded) await hooks.onFinally(settled, state);
        }
      }
    },
  });
}
