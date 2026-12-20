import { Adapter } from 'hexok';
import type { LogFields } from './logger.js';
import { Logger } from './logger.js';
import { isError } from './normalize-error.js';
import {
  discover,
  newRun,
  prepareFields,
  type Redact,
  redactFields,
  redactFieldsWith,
  redactWith,
} from './redact.js';

/**
 * Applies a {@link Redact} policy to every log call before the sink sees it:
 * the fields of every level, the child bindings, and the `Error` of
 * `error()`. A message logged as text is not redacted. Log the error itself.
 */
export class RedactingLogger extends Adapter(Logger) {
  readonly #sink: Logger;
  readonly #redact: Redact;

  constructor(config: { sink: Logger; redact: Redact }) {
    super();
    this.#sink = config.sink;
    this.#redact = config.redact;
  }

  debug(message: string, fields?: LogFields): void {
    this.#sink.debug(message, this.#fields(fields));
  }

  info(message: string, fields?: LogFields): void {
    this.#sink.info(message, this.#fields(fields));
  }

  warn(message: string, fields?: LogFields): void {
    this.#sink.warn(message, this.#fields(fields));
  }

  error(messageOrError: string | Error, fields?: LogFields): void {
    // One run, so the callback sees each original Error once for the whole call.
    const run = newRun(this.#redact);
    // Decide every original, in the error and in the fields, before any result is built.
    if (isError(messageOrError)) discover(messageOrError, run);
    if (fields) prepareFields(fields, run);
    const subject = isError(messageOrError)
      ? redactWith(messageOrError, run)
      : messageOrError;
    this.#sink.error(subject, fields && redactFieldsWith(fields, run));
  }

  child(bindings: LogFields): Logger {
    return new RedactingLogger({
      sink: this.#sink.child(redactFields(bindings, this.#redact)),
      redact: this.#redact,
    });
  }

  #fields(fields: LogFields | undefined): LogFields | undefined {
    return fields && redactFields(fields, this.#redact);
  }
}
