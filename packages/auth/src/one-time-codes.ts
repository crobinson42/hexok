import { Port, type Result } from 'hexok';
import type { OneTimeCodeRules } from './one-time-code-rules.js';

/** A code to send, and the challenge the client holds until the code comes back. */
export type IssuedOneTimeCode = {
  /** An opaque token that names this attempt. Give it to the client that asked. */
  readonly challenge: string;
  /** Send it to the subject. Never return it to the client or log it. */
  readonly code: string;
  readonly expiresAt: Date;
};

/** A new code for the same challenge. */
export type ResentOneTimeCode = {
  readonly subject: string;
  readonly code: string;
  readonly expiresAt: Date;
};

/**
 * Why a resend was refused. It is for logs.
 *
 * - `invalid`: no live challenge. It is unknown, expired, already used, or was issued for another purpose or format.
 * - `paused`: the subject has too many wrong codes. Only typed codes pause.
 * - `no-sends-left`: the challenge used every resend.
 * - `too-soon`: `resend.waitMs` has not passed since the last send.
 */
export type ResendRefusal = 'invalid' | 'paused' | 'no-sends-left' | 'too-soon';

/**
 * Why a check was refused. It is for logs.
 *
 * - `invalid`: no live challenge. It is unknown, expired, already used, or was issued for another purpose or format.
 * - `paused`: the subject has too many wrong codes. The right code is refused too.
 * - `no-tries-left`: the code used every try. A resend sends a new one.
 * - `wrong`: the code is not the one sent last.
 */
export type CheckRefusal = 'invalid' | 'paused' | 'no-tries-left' | 'wrong';

/**
 * Codes that prove a person can read an inbox or a phone. It makes, stores,
 * and checks a code. It never sends one: the app owns the wording and picks
 * email or text.
 *
 * `subject` is any string the app sends the code to, such as an email address
 * or a phone number. It need not be a known user, so sign-in and sign-up can
 * share one path.
 *
 * A refusal is a result, for logs. Show one message for all of them. A throw
 * is an infrastructure failure or a bad rule.
 *
 * ```ts
 * const issued = await codes.issue(email, signInCode)
 * if (issued.ok) await mailer.send(email, issued.value.code)
 *
 * const checked = await codes.check(challenge, typed, signInCode)
 * if (checked.ok) await signIn(checked.value.subject)
 * ```
 */
export abstract class OneTimeCodes extends Port('OneTimeCodes') {
  /**
   * Makes a code and a new challenge. Earlier challenges of the subject keep
   * working, so a stranger who types the subject's email cannot cancel its code.
   */
  abstract issue(
    subject: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<IssuedOneTimeCode, 'paused'>>;

  /** Replaces the challenge's code. The old one stops working, and the end does not move. */
  abstract resend(
    challenge: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<ResentOneTimeCode, ResendRefusal>>;

  /**
   * Counts the try, compares, and spends the challenge in one atomic step. Of
   * two calls with the right code, one gets the subject.
   */
  abstract check(
    challenge: string,
    code: string,
    rules: OneTimeCodeRules,
  ): Promise<Result<{ readonly subject: string }, CheckRefusal>>;
}
