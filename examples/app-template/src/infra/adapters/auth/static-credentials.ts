import { timingSafeEqual } from 'node:crypto';
import { Adapter } from 'hexok';
import { Credentials } from '#features/auth/ports/credentials.js';

/**
 * Passwords are compared as given. A product replaces this adapter and
 * stores a hash.
 */
export class StaticCredentials extends Adapter(Credentials) {
  readonly #users: ReadonlyMap<string, string>;

  constructor(users: ReadonlyMap<string, string>) {
    super();
    this.#users = users;
  }

  override async check(input: {
    userId: string;
    password: string;
  }): Promise<boolean> {
    const expected = this.#users.get(input.userId);
    if (expected === undefined) return false;
    const actual = Buffer.from(input.password);
    const target = Buffer.from(expected);
    if (actual.length !== target.length) return false;
    return timingSafeEqual(actual, target);
  }
}
