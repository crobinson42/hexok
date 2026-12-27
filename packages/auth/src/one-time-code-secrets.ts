import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { invalidConfig } from './errors.js';
import type { OneTimeCodeRules } from './one-time-code-rules.js';

const MIN_SECRET_LENGTH = 32;
const RANDOM_BYTES = 32;

/**
 * Makes the random values of a one-time code, and the keyed hashes a store
 * keeps in place of them. Both adapters use it, and so can an adapter of your
 * own.
 *
 * The hashes are HMAC-SHA-256 under `secret`. A plain hash of a 6-digit code
 * is reversed by hashing all 1,000,000 of them.
 */
export class OneTimeCodeSecrets {
  readonly #secret: string;

  constructor(secret: string) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
      throw invalidConfig([
        `secret: must be at least ${MIN_SECRET_LENGTH} characters.`,
      ]);
    }
    this.#secret = secret;
  }

  newChallenge(): string {
    return randomToken();
  }

  newCode({ format }: OneTimeCodeRules): string {
    if (format === 'link') return randomToken();
    return String(randomInt(10 ** format.digits)).padStart(format.digits, '0');
  }

  /** The id a challenge is stored under. It holds the purpose and format, so other rules do not find it. */
  challengeId(challenge: string, { purpose, format }: OneTimeCodeRules) {
    const kind = format === 'link' ? 'link' : `digits:${format.digits}`;
    return this.#hash('challenge', purpose, kind, challenge);
  }

  codeHash(challengeId: string, code: string): string {
    return this.#hash('code', challengeId, code);
  }

  /** The id a subject's wrong codes are counted under, for one purpose. */
  subjectId(subject: string, { purpose }: OneTimeCodeRules): string {
    return this.#hash('subject', purpose, subject);
  }

  // JSON keeps the parts apart, so ('a', 'bc') and ('ab', 'c') differ.
  #hash(...parts: readonly string[]): string {
    return createHmac('sha256', this.#secret)
      .update(JSON.stringify(parts))
      .digest('base64url');
  }
}

function randomToken(): string {
  return randomBytes(RANDOM_BYTES).toString('base64url');
}
