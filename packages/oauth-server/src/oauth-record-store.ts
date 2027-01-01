import { Port } from 'hexok';

/** One short-lived thing the OAuth server keeps: a token, a grant, a registered app, a waiting request. */
export interface OAuthRecord {
  /** JSON, never the record's id. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** The connection it belongs to, to end all of them together. */
  readonly grantId?: string;
  /** When it was used. A code or a refresh token can be used once. */
  readonly consumedAt?: Date;
  readonly expiresAt: Date;
}

/**
 * What the OAuth server keeps, by kind and id.
 *
 * The id of a token is the token. An adapter stores a hash of it, never the
 * id, so a copy of the data holds no token that works. A record past its
 * `expiresAt` is absent to every method, whether or not it was deleted yet.
 */
export abstract class OAuthRecordStore extends Port('OAuthRecordStore') {
  /** Adds the record, or replaces it. */
  abstract put(
    kind: string,
    id: string,
    record: Omit<OAuthRecord, 'consumedAt'>,
  ): Promise<void>;
  abstract get(kind: string, id: string): Promise<OAuthRecord | null>;
  /** Reads and deletes the record in one step. Of two calls at once, one gets it. */
  abstract take(kind: string, id: string): Promise<OAuthRecord | null>;
  /** Marks the record as used in one step. False when it already was, or is gone. */
  abstract consume(kind: string, id: string): Promise<boolean>;
  /** Moves `expiresAt` later, never earlier. A missing record succeeds. */
  abstract extend(kind: string, id: string, expiresAt: Date): Promise<void>;
  /** A missing record succeeds. */
  abstract delete(kind: string, id: string): Promise<void>;
  /** Deletes every record of this kind that belongs to the connection. */
  abstract deleteByGrant(kind: string, grantId: string): Promise<void>;
}
