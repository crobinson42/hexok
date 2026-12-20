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
  /** Errors discovered and not yet settled. */
  fresh: Error[];
}

export function newRun(redact: Redact): Run {
  return {
    redact,
    nodes: new Map(),
    changed: new Set(),
    results: new Map(),
    building: new Set(),
    fresh: [],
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
  prepareFields(fields, run);
  const visit: ErrorVisitor = (error) => redactWith(error, run);
  return walkFields(fields, visit);
}

/** Discovers every error in `fields`, so one call decides all its originals before it builds any result. */
export function prepareFields(fields: LogFields, run: Run): void {
  walkFields(fields, (error) => {
    discover(error, run);
    return error;
  });
  settle(run);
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
  discover(error, run);
  settle(run);
  return resultOf(error, run);
}

/** Calls the callback for each error not yet seen below `root`, outermost first. */
export function discover(root: Error, run: Run): void {
  const pending: Error[] = [root];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (run.nodes.has(next)) continue;
    const node = decide(next, run.redact);
    run.nodes.set(next, node);
    run.fresh.push(next);
    // A replacement that is the error's own cause or member is an original of the call.
    if (node.source !== next && childrenOf(next).includes(node.source)) {
      pending.push(node.source);
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      pending.push(node.children[i] as Error);
    }
  }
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

/**
 * Marks the errors discovered since the last call that a result must differ
 * for: those whose decision changes them, and every error that reaches one.
 * An error seen before is already final, because everything below it was
 * discovered with it.
 */
function settle(run: Run): void {
  const fresh = run.fresh;
  run.fresh = [];
  const parents = new Map<Error, Error[]>();
  const queue: Error[] = [];
  for (const error of fresh) {
    const node = run.nodes.get(error) as Node;
    if (node.decided) {
      run.changed.add(error);
      queue.push(error);
    }
    for (const child of node.children) {
      const list = parents.get(child);
      if (list) list.push(error);
      else parents.set(child, [error]);
    }
  }
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const parent of parents.get(next) ?? []) {
      if (run.changed.has(parent)) continue;
      run.changed.add(parent);
      queue.push(parent);
    }
  }
}

/** One error being built, with the errors it waits for. */
interface Frame {
  readonly error: Error;
  readonly node: Node;
  /** The original whose result this error takes, when its replacement is another original of the call. */
  readonly alias: Error | undefined;
  readonly waits: readonly Error[];
  next: number;
}

/**
 * The result for `root`. Builds the copies below it before it, with a stack of
 * frames and no recursion, so a chain of any depth is safe.
 */
function resultOf(root: Error, run: Run): Error {
  const frames: Frame[] = [];
  const enter = (error: Error): void => {
    const known = run.results.get(error);
    if (known !== undefined) return;
    const node = run.nodes.get(error) as Node;
    const original = node.source !== error && run.nodes.has(node.source);
    // Replaced by an ancestor that is being built: the link is dropped, as a cycle is.
    if (original && run.building.has(node.source)) return;
    const alias = original ? node.source : undefined;
    if (alias === undefined && !needsCopy(node, run)) {
      run.results.set(error, node.source);
      return;
    }
    run.building.add(error);
    frames.push({
      error,
      node,
      alias,
      waits: alias === undefined ? node.children : [alias],
      next: 0,
    });
  };
  enter(root);
  for (let top = frames.at(-1); top !== undefined; top = frames.at(-1)) {
    const wait = top.waits[top.next];
    if (wait !== undefined) {
      top.next += 1;
      // An error still being built is an ancestor: the edge is dropped.
      if (!run.results.has(wait) && !run.building.has(wait)) enter(wait);
      continue;
    }
    frames.pop();
    run.building.delete(top.error);
    run.results.set(top.error, finish(top, run));
  }
  return run.results.get(root) as Error;
}

function needsCopy(node: Node, run: Run): boolean {
  return (
    (node.message !== undefined &&
      node.message !== text(read(node.source, 'message'))) ||
    node.children.some((child) => run.changed.has(child))
  );
}

function finish(frame: Frame, run: Run): Error {
  const { node } = frame;
  if (frame.alias !== undefined) {
    return run.results.get(frame.alias) ?? circularCopy(node.source);
  }
  const sourceMessage = text(read(node.source, 'message'));
  const messageChanged =
    node.message !== undefined && node.message !== sourceMessage;
  const cause = read(node.source, 'cause');
  const members = aggregateMembers(node.source);
  return copyOf(node.source, {
    message: node.message ?? sourceMessage,
    sourceMessage,
    messageChanged,
    cause: isError(cause) ? run.results.get(cause) : undefined,
    members:
      members === undefined
        ? undefined
        : members
            .filter(isError)
            .map((member) => run.results.get(member))
            .filter((member): member is Error => member !== undefined),
  });
}

/**
 * The result for an error whose replacement resolves back to it. Nothing of
 * the replacement is kept but its name and safe code, because its message
 * could hold what the policy meant to withhold.
 */
function circularCopy(source: Error): Error {
  return copyOf(source, {
    message: '[Circular]',
    sourceMessage: text(read(source, 'message')),
    messageChanged: true,
    cause: undefined,
    members: aggregateMembers(source) === undefined ? undefined : [],
  });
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
 * error is made, so it can name another class than `name` does. The header is
 * whatever comes before `: ` and the old message on the first line, and it is
 * replaced. The old message must end the header: the next character is a line
 * break or the end of the stack. When it is not found, only the call-site
 * lines are kept, because the other lines could hold the old message.
 */
function rebuiltStack(
  stack: string,
  name: string,
  oldMessage: string,
  message: string,
): string {
  const marker = `: ${oldMessage}`;
  let rest: string | undefined;
  if (oldMessage !== '') {
    for (
      let at = stack.indexOf(marker);
      at >= 0 && !stack.slice(0, at).includes('\n');
      at = stack.indexOf(marker, at + 1)
    ) {
      const end = at + marker.length;
      if (end === stack.length || stack[end] === '\n') {
        rest = stack.slice(end);
        break;
      }
    }
  }
  const tail =
    rest ??
    `\n${stack
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .join('\n')}`;
  return `${name}: ${message}${tail}`;
}
