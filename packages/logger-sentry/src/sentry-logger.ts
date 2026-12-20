import { type LogFields, Logger } from '@hexok/logger';
import { Adapter } from 'hexok';

export type SentrySeverityLevel =
  | 'fatal'
  | 'error'
  | 'warning'
  | 'log'
  | 'info'
  | 'debug';

export interface SentryLike {
  captureException(
    exception: unknown,
    hint?: { extra?: Record<string, unknown> },
  ): string;
  captureMessage(
    message: string,
    captureContext?:
      | SentrySeverityLevel
      | { level?: SentrySeverityLevel; extra?: Record<string, unknown> },
  ): string;
}

export class SentryLogger extends Adapter(Logger) {
  readonly #client: SentryLike;
  readonly #bindings: LogFields;
  readonly #minLevel: 'warn' | 'error';

  constructor(config: {
    client: SentryLike;
    bindings?: LogFields;
    /** `'warn'`, the default, sends `warn` and `error`. `'error'` sends `error` only. */
    minLevel?: 'warn' | 'error';
  }) {
    super();
    this.#client = config.client;
    this.#bindings = config.bindings ?? {};
    this.#minLevel = config.minLevel ?? 'warn';
  }

  debug(_message: string, _fields?: LogFields): void {}

  info(_message: string, _fields?: LogFields): void {}

  warn(message: string, fields?: LogFields): void {
    if (this.#minLevel === 'error') return;
    this.#client.captureMessage(message, {
      level: 'warning',
      extra: { ...this.#bindings, ...fields },
    });
  }

  error(messageOrError: string | Error, fields?: LogFields): void {
    const extra = { ...this.#bindings, ...fields };
    if (messageOrError instanceof Error) {
      this.#client.captureException(messageOrError, { extra });
      return;
    }
    this.#client.captureMessage(messageOrError, { level: 'error', extra });
  }

  child(bindings: LogFields): Logger {
    return new SentryLogger({
      client: this.#client,
      bindings: { ...this.#bindings, ...bindings },
      minLevel: this.#minLevel,
    });
  }
}
