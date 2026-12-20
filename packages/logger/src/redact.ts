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

/** The decision for one original `Error`, and the errors below it. */
interface Node {
  /** The error whose properties a result is made from: the original, or a replacement. */
  readonly source: Error;
  /** The message a string decision gave. */
  readonly message: string | undefined;
  /** What `source` points at with `cause` and `errors`, in that order. */
  readonly children: readonly Error[];
  /** The decision alone makes the result differ from the original. */
  readonly decided: boolean;
}

/** What one log call has already decided. */
interface Run {
  readonly redact: Redact;
  /** The decision for each original `Error`, so the callback sees each one once. */
  readonly nodes: Map<Error, Node>;
  /** Errors whose result is not the error itself: decided, or reaching one that is. */
  readonly changed: Set<Error>;
  /** The result for each error already built. */
  readonly results: Map<Error, Error>;
  /** Errors being built, to drop an edge that closes a cycle of copies. */
  readonly building: Set<Error>;
}

export function newRun(redact: Redact): Run {
  return {
    redact,
    nodes: new Map(),
    changed: new Set(),
    results: new Map(),
    building: new Set(),
  };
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

/**
 * Three steps. First, walk the `cause` and `errors` graph from `error` and
 * call the callback once for each original, recording its decision. Second,
 * find every error that needs a copy: one whose decision changes it, and every
 * error that reaches such an error, through a cycle too. Third, build the
 * copies. A copy never points at an original that a copy replaces, so an edge
 * that would close a cycle of copies is dropped.
 */
export function redactWith(error: Error, run: Run): Error {
  settle(discover(error, run), run);
  return resultOf(error, run);
}

/** Calls the callback for each error not yet seen below `root`, outermost first. Resolves the new ones. */
function discover(root: Error, run: Run): Error[] {
  const fresh: Error[] = [];
  const pending: Error[] = [root];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (run.nodes.has(next)) continue;
    const node = decide(next, run.redact);
    run.nodes.set(next, node);
    fresh.push(next);
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      pending.push(node.children[i] as Error);
    }
  }
  return fresh;
}

function decide(error: Error, redact: Redact): Node {
  const decision = redact.error?.(error);
  let source = error;
  let message: string | undefined;
  if (typeof decision === 'string') {
    message = decision;
  } else if (isError(decision)) {
    source = decision;
  } else if (decision !== undefined && decision !== null) {
    throw new TypeError(
      'logger: redact.error returns an Error, a string, or undefined',
    );
  }
  const decided =
    source !== error ||
    (message !== undefined && message !== text(read(source, 'message')));
  return { source, message, children: childrenOf(source), decided };
}

function childrenOf(source: Error): Error[] {
  const children: Error[] = [];
  const cause = read(source, 'cause');
  if (isError(cause)) children.push(cause);
  for (const member of aggregateMembers(source) ?? []) {
    if (isError(member)) children.push(member);
  }
  return children;
}

/** Marks the errors in `fresh` that a result must differ for. An error seen before is already final. */
function settle(fresh: readonly Error[], run: Run): void {
  for (const error of fresh) {
    if ((run.nodes.get(error) as Node).decided) run.changed.add(error);
  }
  let moved = true;
  while (moved) {
    moved = false;
    for (const error of fresh) {
      if (run.changed.has(error)) continue;
      const node = run.nodes.get(error) as Node;
      if (node.children.some((child) => run.changed.has(child))) {
        run.changed.add(error);
        moved = true;
      }
    }
  }
}

function resultOf(error: Error, run: Run): Error {
  const known = run.results.get(error);
  if (known !== undefined) return known;
  const node = run.nodes.get(error) as Node;
  const sourceMessage = text(read(node.source, 'message'));
  const messageChanged =
    node.message !== undefined && node.message !== sourceMessage;
  if (!messageChanged && !node.children.some((c) => run.changed.has(c))) {
    run.results.set(error, node.source);
    return node.source;
  }
  run.building.add(error);
  const children = new Map<Error, Error>();
  for (const child of node.children) {
    if (!run.building.has(child)) children.set(child, resultOf(child, run));
  }
  run.building.delete(error);
  const cause = read(node.source, 'cause');
  const members = aggregateMembers(node.source);
  const copy = copyOf(node.source, {
    message: node.message ?? sourceMessage,
    sourceMessage,
    messageChanged,
    cause: isError(cause) ? children.get(cause) : undefined,
    members:
      members === undefined
        ? undefined
        : members
            .filter(isError)
            .map((member) => children.get(member))
            .filter((member): member is Error => member !== undefined),
  });
  run.results.set(error, copy);
  return copy;
}

function copyOf(
  source: Error,
  parts: {
    message: string;
    sourceMessage: string;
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
      ? rebuiltStack(stack, name, parts.sourceMessage, parts.message)
      : stack;
  }
  const code = safeCodeOf(source);
  if (code !== undefined) (copy as { code?: string | number }).code = code;
  return copy;
}

/**
 * The stack with the new message in its header. V8 writes the header when the
 * error is made, so it can name another class than `name` does. The old
 * message is found on the first line, the header before it is replaced, and
 * the rest is kept. When it is not there, only the call-site lines are kept,
 * because the other lines could hold the old message.
 */
function rebuiltStack(
  stack: string,
  name: string,
  oldMessage: string,
  message: string,
): string {
  const at = oldMessage === '' ? -1 : stack.indexOf(oldMessage);
  const rest =
    at >= 0 && !stack.slice(0, at).includes('\n')
      ? stack.slice(at + oldMessage.length)
      : `\n${stack
          .split('\n')
          .filter((line) => /^\s+at /.test(line))
          .join('\n')}`;
  return `${name}: ${message}${rest}`;
}
