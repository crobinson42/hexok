import { Port } from 'hexok';
import type { Connection } from './connection.js';

/** Where connections are kept. The store deletes one unused for `CONNECTION_IDLE_DAYS`. */
export abstract class ConnectionStore extends Port('ConnectionStore') {
  abstract get(id: string): Promise<Connection | null>;
  /** One person's connections, newest first. */
  abstract listByUser(userId: string): Promise<readonly Connection[]>;
  /** Adds a new connection. Its id is never one that exists. */
  abstract add(connection: Connection): Promise<void>;
  /** Sets `lastUsedAt` to `now` when it is before `unlessSince`, as one conditional update. */
  abstract recordUse(id: string, now: Date, unlessSince: Date): Promise<void>;
  /** A missing id succeeds. */
  abstract delete(id: string): Promise<void>;
  /** Ends the person's connections with one app: those in `accountId`, or only those in no account when it is undefined. */
  abstract deleteByApp(
    userId: string,
    clientId: string,
    accountId: string | undefined,
  ): Promise<void>;
  /** Ends the person's connections in one account, with any app. */
  abstract deleteByAccount(userId: string, accountId: string): Promise<void>;
  /** Ends all of the person's connections, in every account and in none. */
  abstract deleteByUser(userId: string): Promise<void>;
}
