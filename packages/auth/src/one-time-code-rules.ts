import { invalidConfig } from './errors.js';

type SharedRules = {
  /**
   * What the code is for, such as `sign-in`. A challenge works only with the
   * purpose and format it was issued with, so a code sent to confirm a phone
   * number cannot sign anyone in.
   */
  readonly purpose: string;
  /** How long a challenge lives. A resend does not extend it. */
  readonly lifetimeMs: number;
  /** Checks of one code, right or wrong. A resend sends a new code with new tries. */
  readonly tries: number;
  readonly resend: {
    /** The least time between two sends. `0` is no wait. */
    readonly waitMs: number;
    /** Resends after the first send, per challenge. `0` is none. */
    readonly max: number;
  };
};

/** A code a person types. It is short enough to guess, so `failures` is required. */
export type TypedCodeRules = SharedRules & {
  /** 6 to 10 digits. */
  readonly format: { readonly digits: number };
  /**
   * Wrong codes one subject may have in any span of `perMs`, across every
   * challenge of the purpose. At `max`, typed codes for the subject are
   * paused. A new code, a resend, and a right code do not clear the count.
   */
  readonly failures: { readonly max: number; readonly perMs: number };
};

/** A long random code for a link. It cannot be guessed, so it is never paused. */
export type LinkCodeRules = SharedRules & {
  readonly format: 'link';
  readonly failures?: never;
};

export type OneTimeCodeRules = TypedCodeRules | LinkCodeRules;

const MIN_DIGITS = 6;
const MAX_DIGITS = 10;
/** Each failure is stored, so the count has a ceiling. */
const MAX_FAILURES = 1000;

/**
 * Throws `AuthError.InvalidConfig` naming every bad rule. Adapters call it on
 * every call that takes rules.
 */
export function assertOneTimeCodeRules(rules: OneTimeCodeRules): void {
  const problems: string[] = [];
  const whole = (name: string, value: number, least: number) => {
    if (!Number.isSafeInteger(value) || value < least) {
      problems.push(`${name}: must be a whole number of ${least} or more.`);
    }
  };
  if (typeof rules.purpose !== 'string' || rules.purpose.trim() === '') {
    problems.push('purpose: is blank.');
  }
  whole('lifetimeMs', rules.lifetimeMs, 1);
  whole('tries', rules.tries, 1);
  whole('resend.waitMs', rules.resend.waitMs, 0);
  whole('resend.max', rules.resend.max, 0);
  if (rules.format !== 'link') {
    const { digits } = rules.format;
    if (
      !Number.isSafeInteger(digits) ||
      digits < MIN_DIGITS ||
      digits > MAX_DIGITS
    ) {
      problems.push(
        `format.digits: must be a whole number from ${MIN_DIGITS} to ${MAX_DIGITS}.`,
      );
    }
    whole('failures.max', rules.failures.max, 1);
    whole('failures.perMs', rules.failures.perMs, 1);
    if (rules.failures.max > MAX_FAILURES) {
      problems.push(`failures.max: must not be greater than ${MAX_FAILURES}.`);
    }
  }
  if (problems.length > 0) throw invalidConfig(problems);
}
