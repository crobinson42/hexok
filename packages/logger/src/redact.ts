import { type ErrorVisitor, walkFields } from './fields.js';
import type { LogFields } from './logger.js';
import {
  aggregateMembers,
  isError,
  read,
  safeCodeOf,
  text,
} from './normalize-error.js';

/** The application's policy for what a log may quote. hexok walks. The callback decides. */
export interface Redact {
  /**
   * Called once for each original `Error` in a log call, outermost first, with
   * the `Error` as it was thrown, own properties included. A driver's
   * `keyValue` is there to read.
   *
   * - `undefined`, or the same `Error`: keep it.
   * - A string: the same error with that message. hexok builds the copy.
   * - Another `Error`: it replaces the original. hexok does not call the
   *   callback for the replacement, and still walks its `cause` and `errors`.
   *
   * A throw propagates to the caller of the log method.
   */
  error?(error: Error): Error | string | undefined;
}

/** What one log call has already decided. */
interface Run {
  readonly redact: Redact;
  /** The result for each original `Error`, so the callback sees each one once. */
  readonly done: Map<Error, Error>;
  /** The errors above the one being walked, to find a cycle. */
  readonly path: Set<Error>;
}

export function newRun(redact: Redact): Run {
  return { redact, done: new Map(), path: new Set() };
}

/**
 * `error` with the policy applied to it, its `cause`, and the members of an
 * `AggregateError`, at any depth. It returns `error` itself when nothing
 * changed. Otherwise it returns a plain `Error`, or an `AggregateError` when
 * the original is one, with the original `name`, the new message, and the
 * redacted `cause` or `errors`. A copy keeps a safe `code` and no other own
 * property. The input is never changed. Each level calls the callback, so the
 * cost grows with the length of the chain.
 */
export function redactError(error: Error, redact: Redact): Error {
  return redactWith(error, newRun(redact));
}

/**
 * `fields` with the policy applied to every `Error` in plain objects and
 * arrays, at any depth. A class instance, a `Map`, and a `Date` pass through.
 * It returns `fields` itself when nothing changed. A plain object or array
 * that contains itself becomes `'[Circular]'` in a copy.
 */
export function redactFields(fields: LogFields, redact: Redact): LogFields {
  return redactFieldsWith(fields, newRun(redact));
}

export function redactFieldsWith(fields: LogFields, run: Run): LogFields {
  const visit: ErrorVisitor = (error) => redactWith(error, run);
  return walkFields(fields, visit);
}

export function redactWith(error: Error, run: Run): Error {
  const known = run.done.get(error);
  if (known !== undefined) return known;
  const result = redactOne(error, run);
  run.done.set(error, result);
  return result;
}

function redactOne(error: Error, run: Run): Error {
  const decision = run.redact.error?.(error);
  let source = error;
  let message: string | undefined;
  if (typeof decision === 'string') {
    message = decision;
  } else if (isError(decision)) {
    source = decision;
  } else if (decision !== undefined) {
    throw new TypeError(
      'logger: redact.error returns an Error, a string, or undefined',
    );
  }
  const replaced = source !== error;
  const sourceMessage = text(read(source, 'message'));
  const messageChanged = message !== undefined && message !== sourceMessage;

  run.path.add(error);
  run.path.add(source);
  let changed = false;
  const causeOf = read(source, 'cause');
  let cause: Error | undefined;
  if (isError(causeOf)) {
    if (run.path.has(causeOf)) {
      // A replacement that points back at the original would keep what the policy removed.
      if (replaced) changed = true;
    } else {
      cause = redactWith(causeOf, run);
      if (cause !== causeOf) changed = true;
    }
  }
  const memberList = aggregateMembers(source);
  const members: Error[] = [];
  if (memberList !== undefined) {
    for (const member of memberList) {
      if (!isError(member)) {
        if (replaced) changed = true;
        continue;
      }
      if (run.path.has(member)) {
        if (replaced) changed = true;
        continue;
      }
      const safe = redactWith(member, run);
      if (safe !== member) changed = true;
      members.push(safe);
    }
  }
  run.path.delete(error);
  run.path.delete(source);

  if (!changed && !messageChanged) return source;
  return copyOf(source, {
    message: message ?? sourceMessage,
    messageChanged,
    cause,
    members: memberList === undefined ? undefined : members,
  });
}

function copyOf(
  source: Error,
  parts: {
    message: string;
    messageChanged: boolean;
    cause: Error | undefined;
    members: Error[] | undefined;
  },
): Error {
  const options =
    parts.cause === undefined ? undefined : { cause: parts.cause };
  const copy =
    parts.members === undefined
      ? new Error(parts.message, options)
      : new AggregateError(parts.members, parts.message, options);
  const name = text(read(source, 'name'));
  if (copy.name !== name) {
    Object.defineProperty(copy, 'name', {
      value: name,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
  const stack = read(source, 'stack');
  if (typeof stack === 'string') {
    copy.stack = parts.messageChanged
      ? [`${name}: ${parts.message}`, ...frames(stack)].join('\n')
      : stack;
  }
  const code = safeCodeOf(source);
  if (code !== undefined) (copy as { code?: string | number }).code = code;
  return copy;
}

/** The lines of a stack that are call sites. The header holds the message. */
function frames(stack: string): string[] {
  return stack.split('\n').filter((line) => /^\s+at /.test(line));
}
