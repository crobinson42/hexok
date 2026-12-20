import type { LogFields } from './logger.js';
import { isError, normalizeError } from './normalize-error.js';

const reserved = new Set(['time', 'level', 'message']);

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
 * that contains itself becomes `'[Circular]'` at the point of the repeat.
 *
 * A container that holds no `Error` and no cycle is returned as it is, not
 * copied. A copy has string keys only.
 */
export function normalizeFields(fields: LogFields): LogFields {
  return walk(fields, new Set()) as LogFields;
}

function walk(value: unknown, path: Set<object>): unknown {
  if (typeof value !== 'object' || value === null) return value;
  if (isError(value)) return normalizeError(value);
  if (Array.isArray(value)) return walkArray(value, path);
  if (!isPlainObject(value)) return value;
  return walkObject(value as Record<string, unknown>, path);
}

function walkArray(items: unknown[], path: Set<object>): unknown {
  if (path.has(items)) return '[Circular]';
  path.add(items);
  let copy: unknown[] | undefined;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const next = walk(item, path);
    if (next !== item && copy === undefined) copy = items.slice(0, i);
    if (copy !== undefined) copy.push(next);
  }
  path.delete(items);
  return copy ?? items;
}

function walkObject(
  object: Record<string, unknown>,
  path: Set<object>,
): unknown {
  if (path.has(object)) return '[Circular]';
  path.add(object);
  const keys = Object.keys(object);
  let copy: Record<string, unknown> | undefined;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as string;
    const item = object[key];
    const next = walk(item, path);
    if (next !== item && copy === undefined) {
      copy = {};
      for (let j = 0; j < i; j += 1) {
        const earlier = keys[j] as string;
        assign(copy, earlier, object[earlier]);
      }
    }
    if (copy !== undefined) assign(copy, key, next);
  }
  path.delete(object);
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
