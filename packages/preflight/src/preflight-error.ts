/** One check that did not pass. */
export interface PreflightFailure {
  /** The key of the check. */
  readonly name: string;
  /** Why it failed, with credentials in URLs hidden. */
  readonly reason: string;
  /** What the check threw. It is not redacted. */
  readonly cause: unknown;
}

/** Rejects `preflight`. The message lists every failed check. */
export class PreflightError extends Error {
  readonly failures: readonly PreflightFailure[];

  constructor(failures: readonly PreflightFailure[]) {
    super(
      `preflight: ${failures.length} ${failures.length === 1 ? 'check' : 'checks'} failed\n${failures.map(line).join('\n')}`,
    );
    this.name = 'PreflightError';
    this.failures = failures;
    // The causes can hold a password, and `console.error(error)` prints every enumerable field.
    Object.defineProperty(this, 'failures', { enumerable: false });
  }
}

function line({ name, reason }: PreflightFailure): string {
  return `  ${name}: ${reason.replaceAll('\n', '\n    ')}`;
}
