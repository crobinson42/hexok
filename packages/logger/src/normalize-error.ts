export interface NormalizedError {
  name: string;
  message: string;
  stack?: string;
  code?: string | number;
  cause?: NormalizedError;
  errors?: NormalizedError[];
}

/** The most levels of errors kept: the error, its cause, that cause's cause, and so on. */
const maxDepth = 4;

/** The most members of an `AggregateError` kept. `Promise.allSettled` fan-out has no bound. */
const maxAggregateMembers = 10;

const safeCode = /^[A-Za-z0-9_.-]{1,64}$/;

const nativeIsError = (Error as { isError?: (value: unknown) => boolean })
  .isError;

/**
 * True for an `Error`, including one made in another realm, such as a `vm` context.
 * Uses `Error.isError` where the runtime has it, and `instanceof` where it does not.
 */
export function isError(value: unknown): value is Error {
  return typeof nativeIsError === 'function'
    ? nativeIsError(value)
    : value instanceof Error;
}

/**
 * Maps an `Error` to a plain object. Non-errors, including strings, return
 * `undefined` so callers leave them as strings.
 *
 * Keeps `name`, `message`, `stack`, a numeric or constant-like string `code`,
 * an `Error` `cause`, and up to 10 `Error` members of an `AggregateError`.
 * Other own properties are never copied, because they can quote data such as
 * the offending value of a failed write.
 */
export function normalizeError(value: unknown): NormalizedError | undefined {
  if (!isError(value)) return undefined;
  return normalize(value, 0, new Set());
}

function normalize(
  error: Error,
  depth: number,
  ancestors: Set<Error>,
): NormalizedError {
  const normalized: NormalizedError = {
    name: text(read(error, 'name')),
    message: text(read(error, 'message')),
  };
  const stack = read(error, 'stack');
  if (typeof stack === 'string') {
    normalized.stack = stack;
  }
  const code = safeCodeOf(error);
  if (code !== undefined) normalized.code = code;
  if (depth + 1 >= maxDepth) return normalized;
  ancestors.add(error);
  const cause = read(error, 'cause');
  if (isError(cause) && !ancestors.has(cause)) {
    normalized.cause = normalize(cause, depth + 1, ancestors);
  }
  const members = aggregateMembers(error);
  if (members !== undefined) {
    const kept: NormalizedError[] = [];
    for (const member of members) {
      if (kept.length >= maxAggregateMembers) break;
      if (isError(member) && !ancestors.has(member)) {
        kept.push(normalize(member, depth + 1, ancestors));
      }
    }
    if (kept.length > 0) normalized.errors = kept;
  }
  ancestors.delete(error);
  return normalized;
}

/** The `errors` of an `AggregateError`, whatever realm made it, and `undefined` for any other error. */
export function aggregateMembers(error: Error): unknown[] | undefined {
  const members = read(error, 'errors');
  if (!Array.isArray(members)) return undefined;
  const aggregate =
    error instanceof AggregateError ||
    text(read(error, 'name')) === 'AggregateError';
  return aggregate ? members : undefined;
}

/** The `code` of an error when it is a finite number or a short constant, and `undefined` when it could quote data. */
export function safeCodeOf(error: Error): string | number | undefined {
  const code = read(error, 'code');
  if (typeof code === 'number' && Number.isFinite(code)) return code;
  if (typeof code === 'string' && safeCode.test(code)) return code;
  return undefined;
}

/** A `name` or `message` someone assigned an object to would log as that object. */
export function text(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

/** A getter or a lazy `stack` can throw. A logger must not. */
export function read(error: Error, key: string): unknown {
  try {
    return (error as unknown as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}
