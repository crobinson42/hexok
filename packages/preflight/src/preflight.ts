import { PreflightError, type PreflightFailure } from './preflight-error.js';
import { reasonOf } from './reason.js';

export type { PreflightFailure } from './preflight-error.js';

/**
 * Proves one thing the process needs. It passes when it returns or resolves, and fails when it throws or rejects.
 * `signal` aborts when the check runs out of time. Use it to close what the check opened.
 */
export type Check<T = unknown> = (signal: AbortSignal) => T | Promise<T>;

export type Checks = Readonly<Record<string, Check>>;

/** What each check returned, under its name. */
export type CheckValues<C extends Checks> = {
  readonly [Name in keyof C]: Awaited<ReturnType<C[Name]>>;
};

export interface PreflightOptions {
  /** How long each check may take, in milliseconds. Default 5000. */
  readonly timeoutMs?: number;
  /** Checks that warn instead of failing, for a dependency the process can run without. Their values are not returned. */
  readonly optional?: Checks;
  /** Receives one `warn` for each failed optional check. Default `console`. */
  readonly logger?: {
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}

/** The longest delay a Node timer takes. A longer one fires at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Runs every check at once and resolves with what they returned. When any fails, it waits for the rest and then rejects with a
 * `PreflightError` that names every failure. Await it before the server listens, so a release that is set up wrong never takes traffic.
 *
 * ```ts
 * const { config } = await preflight({
 *   config: () => loadConfig(process.env),
 *   database: () => db.query('select 1'),
 * });
 * ```
 */
export async function preflight<const C extends Checks>(
  checks: C,
  options: PreflightOptions = {},
): Promise<CheckValues<C>> {
  const { timeoutMs = 5000, optional = {}, logger = console } = options;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new RangeError(
      `preflight: timeoutMs must be an integer from 1 to ${MAX_TIMEOUT_MS}`,
    );
  }
  const [required, extra] = await Promise.all([
    runAll(checks, timeoutMs),
    runAll(optional, timeoutMs),
  ]);
  for (const { name, reason } of extra.failures) {
    logger.warn('preflight: optional check failed', { check: name, reason });
  }
  if (required.failures.length > 0) {
    throw new PreflightError(required.failures);
  }
  return Object.fromEntries(required.values) as CheckValues<C>;
}

async function runAll(
  checks: Checks,
  timeoutMs: number,
): Promise<{
  values: [name: string, value: unknown][];
  failures: PreflightFailure[];
}> {
  const values: [string, unknown][] = [];
  const failures: PreflightFailure[] = [];
  const names = Object.keys(checks);
  const settled = await Promise.allSettled(
    Object.values(checks).map((check) => runOne(check, timeoutMs)),
  );
  settled.forEach((result, index) => {
    const name = names[index] ?? '';
    if (result.status === 'fulfilled') values.push([name, result.value]);
    else {
      const cause: unknown = result.reason;
      failures.push({ name, reason: reasonOf(cause), cause });
    }
  });
  return { values, failures };
}

async function runOne(check: Check, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`did not finish in ${timeoutMs} ms`);
      // Reject first: a check that throws its own error on abort must not hide the timeout.
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      deadline,
      (async () => check(controller.signal))(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
