/** A structural logger. `@hexok/logger` fits it, and so does `console`. */
export interface LogSink {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string | Error, fields?: Record<string, unknown>): void;
}

/** The default logger. A failure is never silent. */
export const consoleSink: LogSink = {
  info() {},
  warn: (...args) => console.warn(...args),
  error: (...args) => console.error(...args),
};
