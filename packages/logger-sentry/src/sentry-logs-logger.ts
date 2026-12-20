import {
  allows,
  type LogFields,
  Logger,
  normalizeError,
  normalizeFields,
} from '@hexok/logger';
import { Adapter } from 'hexok';

/** The part of `Sentry.logger` this uses. `@sentry/node` 11 has it. */
export interface SentryLogsLike {
  info(message: string, attributes?: Record<string, unknown>): void;
  warn(message: string, attributes?: Record<string, unknown>): void;
  error(message: string, attributes?: Record<string, unknown>): void;
}

type Primitive = string | boolean | number;

function isPrimitive(value: unknown): value is Primitive {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/** `undefined` when the value has no attribute form. */
function attribute(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (isPrimitive(value)) return value;
  if (typeof value === 'number') return String(value);
  const error = normalizeError(value);
  if (error) return `${error.name}: ${error.message}`;
  if (value instanceof Date) return dateText(value);
  if (Array.isArray(value) && value.every(isPrimitive)) return value;
  if (typeof value === 'bigint') return String(value);
  return json(value);
}

function dateText(date: Date): string | undefined {
  return Number.isNaN(date.getTime()) ? String(date) : date.toISOString();
}

/** Sentry reads an object with a `value` key as a typed attribute, so an object goes as JSON text. */
function json(value: unknown): string | undefined {
  try {
    return JSON.stringify(normalizeFields({ value }).value);
  } catch {
    return '[unserializable]';
  }
}

/**
 * Sends `info`, `warn`, and `error` lines to Sentry Logs, with the bindings
 * and fields as attributes. `SentryLogger` sends `warn` and `error` as issues
 * instead, and the two can sit side by side. `debug` is never sent.
 *
 * An attribute is a string, a boolean, a finite number, or an array of those,
 * as they are. An `Error` is `name: message`, a `Date` is its ISO string, and a
 * `bigint` or a number that is not finite is its string. `undefined` and `null`
 * are dropped. Anything else is JSON text, with every `Error` in it
 * normalized, or `[unserializable]` when JSON throws. Redaction is the application's. Wrap the logger in
 * `RedactingLogger`.
 */
export class SentryLogsLogger extends Adapter(Logger) {
  readonly #client: SentryLogsLike;
  readonly #bindings: LogFields;
  readonly #minLevel: 'info' | 'warn' | 'error';

  constructor(config: {
    client: SentryLogsLike;
    bindings?: LogFields;
    /** Default `'info'`. */
    minLevel?: 'info' | 'warn' | 'error';
  }) {
    super();
    this.#client = config.client;
    this.#bindings = config.bindings ?? {};
    this.#minLevel = config.minLevel ?? 'info';
  }

  debug(_message: string, _fields?: LogFields): void {}

  info(message: string, fields?: LogFields): void {
    if (!allows('info', this.#minLevel)) return;
    this.#client.info(message, this.#attributes(fields));
  }

  warn(message: string, fields?: LogFields): void {
    if (!allows('warn', this.#minLevel)) return;
    this.#client.warn(message, this.#attributes(fields));
  }

  error(messageOrError: string | Error, fields?: LogFields): void {
    const error = normalizeError(messageOrError);
    if (error) {
      this.#client.error(error.message, {
        ...this.#attributes(fields),
        'error.type': error.name,
      });
      return;
    }
    this.#client.error(String(messageOrError), this.#attributes(fields));
  }

  child(bindings: LogFields): Logger {
    return new SentryLogsLogger({
      client: this.#client,
      bindings: { ...this.#bindings, ...bindings },
      minLevel: this.#minLevel,
    });
  }

  #attributes(fields: LogFields | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries({
      ...this.#bindings,
      ...fields,
    })) {
      const converted = attribute(value);
      if (converted !== undefined) out[key] = converted;
    }
    return out;
  }
}
