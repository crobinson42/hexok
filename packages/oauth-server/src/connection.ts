/** The app at the other end of a connection. */
export interface ConnectedApp {
  /** Its OAuth client id. An `https:` address for an app that publishes its own details. */
  readonly clientId: string;
  /** What the app calls itself. Anyone can write any name here. */
  readonly name: string;
  /**
   * The site that vouches for the app: the host its details were read from.
   * Absent for an app that registered itself, whose name nobody vouches for.
   */
  readonly host?: string;
}

/**
 * An outside app a person let in. Its tokens work only while this exists:
 * deleting it stops the app at once, whatever tokens it still holds.
 */
export interface Connection<Scope extends string = string> {
  readonly id: string;
  /** The person who approved it. */
  readonly userId: string;
  /** What the person let the app into, when a person can be in several: an organization, a workspace. */
  readonly accountId?: string;
  readonly app: ConnectedApp;
  readonly scopes: readonly Scope[];
  readonly createdAt: Date;
  /** To the hour. */
  readonly lastUsedAt: Date;
}

/** An app asking to be connected, waiting for a person's answer. */
export interface ConnectionRequest<Scope extends string = string> {
  readonly id: string;
  readonly app: ConnectedApp;
  /** Where the person ends up after: a host, or null for an app on their own computer. */
  readonly returnsTo: string | null;
  readonly scopes: readonly Scope[];
  /** Where the answer is taken, by the browser that asked. */
  readonly finishUrl: string;
}

/** A connection nobody used for this many days ends by itself. */
export const CONNECTION_IDLE_DAYS = 90;
