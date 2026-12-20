import type { LogFields } from './logger.js';
import { isError, normalizeError } from './normalize-error.js';

/** What a walk puts in place of an `Error`. */
export type ErrorVisitor = (error: Error) => unknown;

const reserved = new Set(['time', 'level', 'message']);

/** Plain objects and arrays nest this deep below `fields`. A container below that becomes `'[Truncated]'`. */
const MAX_DEPTH = 64;

/** Shallow-merge bindings with per-call fields. Call fields win. Reserved keys are dropped. */
export function mergeFields(
  bindings: LogFields,
  fields?: LogFields,
): LogFields {
  const merged: LogFields = { ...bindings, ...fields };
  for (const key of reserved) {
    delete merged[key];
  }
  return merged;
}

/**
 * `fields` with every `Error` replaced by its `normalizeError` form, at any
 * depth in plain objects and arrays. Class instances, `Date`, and `Map` pass
 * through, so their own serialization still applies. A plain object or array
 * that contains itself becomes `'[Circular]'` at the point of the repeat. One
 * nested 64 levels below `fields` becomes `'[Truncated]'`, so a log call does
 * not throw or grow for its input.
 *
 * A container that holds no `Error` and no cycle is returned as it is, not
 * copied. A copy has string keys only.
 */
export function normalizeFields(fields: LogFields): LogFields {
  return walkFields(fields, normalizeError);
}

/**
 * `fields` with `visit(error)` in place of every `Error`, by the same rules as
 * {@link normalizeFields}: plain objects and arrays, copy on write, a cycle
 * as `'[Circular]'`, a container 64 levels down as `'[Truncated]'`.
 */
export function walkFields(fields: LogFields, visit: ErrorVisitor): LogFields {
  return walk(fields, undefined, visit, 0) as LogFields;
}

/**
 * `path` holds the containers being walked, to find a cycle. It is created
 * when a container first meets a container or an `Error` inside it, so fields
 * of scalars never allocate it.
 */
function walk(
  value: unknown,
  path: Set<object> | undefined,
  visit: ErrorVisitor,
  depth: number,
): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (isError(value)) return visit(value);
  const container = Array.isArray(value) || isPlainObject(value);
  if (!container) return value;
  if (depth >= MAX_DEPTH) return '[Truncated]';
  if (Array.isArray(value)) return walkArray(value, path, visit, depth);
  return walkObject(value as Record<string, unknown>, path, visit, depth);
}

function isNested(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

function walkArray(
  items: unknown[],
  path: Set<object> | undefined,
  visit: ErrorVisitor,
  depth: number,
): unknown {
  if (path?.has(items)) return '[Circular]';
  let seen = path;
  let copy: unknown[] | undefined;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    let next = item;
    if (isNested(item)) {
      seen ??= new Set();
      seen.add(items);
      next = walk(item, seen, visit, depth + 1);
    }
    if (!Object.is(next, item) && copy === undefined) copy = items.slice(0, i);
    if (copy !== undefined) copy.push(next);
  }
  seen?.delete(items);
  return copy ?? items;
}

function walkObject(
  object: Record<string, unknown>,
  path: Set<object> | undefined,
  visit: ErrorVisitor,
  depth: number,
): unknown {
  if (path?.has(object)) return '[Circular]';
  let seen = path;
  const keys = Object.keys(object);
  let copy: Record<string, unknown> | undefined;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as string;
    const item = object[key];
    let next = item;
    if (isNested(item)) {
      seen ??= new Set();
      seen.add(object);
      next = walk(item, seen, visit, depth + 1);
    }
    if (!Object.is(next, item) && copy === undefined) {
      copy = {};
      for (let j = 0; j < i; j += 1) {
        const earlier = keys[j] as string;
        assign(copy, earlier, object[earlier]);
      }
    }
    if (copy !== undefined) assign(copy, key, next);
  }
  seen?.delete(object);
  return copy ?? object;
}

/** `copy.__proto__ = x` would set the prototype. A parsed payload can have that key. */
function assign(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }
  target[key] = value;
}

function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
