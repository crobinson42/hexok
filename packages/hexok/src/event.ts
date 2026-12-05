import { validationError } from './coded-error.js';
import {
  type InferSchema,
  type ResolvedSchema,
  type SchemaSource,
  schemaDefinition,
} from './schema.js';
import { validate } from './validate.js';

/** Type-only mark. Absent at runtime. A plain object is not an event. */
declare const eventBrand: unique symbol;

/**
 * Instance of an {@link Event} class. Two events with the same token and
 * schema have the same instance type. A plain object is not one.
 *
 * A type alias, not an interface. `instanceof` narrows a union by base
 * type, and every instantiation of one generic interface shares a base,
 * so an interface would keep every event in the union.
 */
export type EventObject<Token extends string, S extends SchemaSource> = {
  readonly [eventBrand]: true;
  /** Event name. Same literal as the static token. */
  readonly token: Token;
  /** Typed payload. Not validated in the constructor. */
  readonly payload: InferSchema<S>;
};

/**
 * Class returned by {@link Event}. A declaration that exports an event
 * prints this name instead of the whole class.
 */
export type EventClass<Token extends string, S extends SchemaSource> = {
  /** Event name. Literal type of the string passed to {@link Event}. */
  readonly token: Token;
  /** Payload schema. A Schema class is stored as its definition. */
  readonly schema: ResolvedSchema<S>;
  /**
   * Validate `value` and construct an event.
   * Throws `CodedError` `VALIDATION` when the schema rejects it.
   * A subclass receives its own instance. Override to customize the boundary.
   */
  parse<T extends EventObject<Token, S>>(
    this: new (
      payload: InferSchema<S>,
    ) => T,
    value: unknown,
  ): T;
} & (new (
  payload: InferSchema<S>,
) => EventObject<Token, S>);

/**
 * A fact the domain records. The token and payload schema are arguments.
 * `new` trusts an already-typed payload. `parse` validates unknown input.
 *
 * ```ts
 * class UserCreated extends Event('user.created', userSchema) {}
 * ```
 */
export function Event<const Token extends string, S extends SchemaSource>(
  token: Token,
  schema: S,
): EventClass<Token, S> {
  const definition = schemaDefinition(schema);

  class DomainEvent {
    /** Event name. Literal type of the string passed to {@link Event}. */
    static readonly token: Token = token;
    /** Payload schema. A Schema class is stored as its definition. */
    static readonly schema: ResolvedSchema<S> = definition;

    /** Event name. Same literal as the static token. */
    readonly token: Token = token;
    /** Typed payload. Not validated in the constructor. */
    readonly payload: InferSchema<S>;

    constructor(payload: InferSchema<S>) {
      this.payload = payload;
    }

    /**
     * Validate `value` and construct an event.
     * Throws `CodedError` `VALIDATION` when the schema rejects it.
     * A subclass receives its own instance. Override to customize the boundary.
     */
    static parse<T extends DomainEvent>(
      this: new (
        payload: InferSchema<S>,
      ) => T,
      value: unknown,
    ): T {
      const parsed = validate(definition, value);
      if (!parsed.ok) {
        throw validationError(
          `hexok: ${token} validation failed`,
          parsed.issues,
        );
      }
      return new this(parsed.value as InferSchema<S>);
    }
  }

  return DomainEvent as unknown as EventClass<Token, S>;
}
