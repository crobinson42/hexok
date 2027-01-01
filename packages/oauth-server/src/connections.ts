import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fail, ok, type Result } from 'hexok';
import { appName } from './app-name.js';
import type {
  ConnectedApp,
  Connection,
  ConnectionRequest,
} from './connection.js';
import type { ConnectionStore } from './connection-store.js';
import type { OAuthRecordStore } from './oauth-record-store.js';

const HOUR_MS = 60 * 60 * 1000;
const TICKET_MS = 2 * 60 * 1000;
const REQUEST = 'ConnectionRequest';
const ANSWER = 'ConnectionAnswer';

export interface ConnectionsDeps {
  readonly connections: ConnectionStore;
  readonly records: OAuthRecordStore;
}

export interface ConnectionsConfig<Scope extends string = string> {
  /** Every scope an app can be given, in the order to show them. */
  readonly scopes: readonly Scope[];
  /**
   * Whether the person may still act, and in `accountId` when there is one.
   * Asked on every use of a token. Return false for a deleted or locked user,
   * and for a person who is not in the organization, and their apps stop at
   * once. They work again when it turns true again: see `disconnectAccount`.
   */
  readonly isActive: (owner: {
    readonly userId: string;
    readonly accountId?: string;
  }) => Promise<boolean>;
  /** Milliseconds since the epoch. Tests pass a fake clock. */
  readonly now?: () => number;
}

/** What `approve` and `decline` give: the address the person's browser opens next. */
export interface RecordedAnswer {
  readonly returnUrl: string;
}

export type OpenRefusal =
  /** The person said no. */
  | 'declined'
  /** The ticket was used, has expired, or answers another browser's request. */
  | 'invalid';

/** One app a person connected, however many times. */
export interface ConnectedAppSummary<Scope extends string = string> {
  readonly app: ConnectedApp;
  readonly accountId?: string;
  /** Everything any of its connections may do. */
  readonly scopes: readonly Scope[];
  readonly connectedAt: Date;
  readonly lastUsedAt: Date;
}

interface Answer {
  readonly request: ConnectionRequest;
  readonly userId: string;
  readonly accountId?: string;
  /** Empty when the person said no. */
  readonly scopes: readonly string[];
}

/**
 * The outside apps people let act for them: what an app asks for, what the
 * person answers, and whether it may still go on. An OAuth server issues the
 * tokens. Whether a person let an app in, and still does, is answered here.
 */
export class Connections<Scope extends string = string> {
  /** Every scope an app can be given, in the order to show them. */
  readonly scopes: readonly Scope[];
  readonly #connections: ConnectionStore;
  readonly #records: OAuthRecordStore;
  readonly #isActive: ConnectionsConfig['isActive'];
  readonly #now: () => number;

  constructor(deps: ConnectionsDeps, config: ConnectionsConfig<Scope>) {
    const { scopes } = config;
    if (scopes.length === 0 || new Set(scopes).size !== scopes.length) {
      throw new RangeError(
        'oauth-server: scopes must name each scope once, and at least one',
      );
    }
    // RFC 6749, 3.3: a scope is printable ASCII with no space, quote, or backslash.
    const bad = scopes.filter((scope) => !/^[!#-[\]-~]+$/.test(scope));
    if (bad.length > 0) {
      throw new RangeError(
        `oauth-server: not a valid scope: ${bad.map((each) => JSON.stringify(each)).join(', ')}`,
      );
    }
    this.scopes = [...scopes];
    this.#connections = deps.connections;
    this.#records = deps.records;
    this.#isActive = config.isActive;
    this.#now = config.now ?? Date.now;
  }

  // For the consent page and the account page.

  /** What an app asks for. Null when the request has expired or was answered. */
  async getRequest(
    requestId: string,
  ): Promise<ConnectionRequest<Scope> | null> {
    const found = await this.#records.get(REQUEST, requestId);
    if (found === null) return null;
    const request = found.payload as unknown as ConnectionRequest;
    return { ...request, scopes: this.#known(request.scopes) };
  }

  /**
   * Lets the app in with the scopes the person left ticked. A scope the app
   * did not ask for is ignored. The app is connected only once the person's
   * browser opens `returnUrl`.
   *
   * The app checks that the person may act in `accountId` before it calls this.
   */
  async approve(input: {
    readonly requestId: string;
    readonly userId: string;
    readonly accountId?: string;
    readonly scopes: readonly string[];
  }): Promise<Result<RecordedAnswer, 'expired' | 'no-scopes'>> {
    const request = await this.getRequest(input.requestId);
    if (request === null) return fail('expired');
    const scopes = request.scopes.filter((each) => input.scopes.includes(each));
    if (scopes.length === 0) return fail('no-scopes');
    return this.#answer(input.requestId, {
      userId: input.userId,
      ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
      scopes,
    });
  }

  /** Says no. The app hears it once the person's browser opens `returnUrl`. */
  async decline(input: {
    readonly requestId: string;
    readonly userId: string;
  }): Promise<Result<RecordedAnswer, 'expired'>> {
    return this.#answer(input.requestId, { userId: input.userId, scopes: [] });
  }

  /** The apps a person connected, one entry for each app and account, the last one first. */
  async listApps(
    userId: string,
  ): Promise<readonly ConnectedAppSummary<Scope>[]> {
    const groups = new Map<string, Connection[]>();
    for (const each of await this.#connections.listByUser(userId)) {
      const key = JSON.stringify([each.app.clientId, each.accountId ?? null]);
      groups.set(key, [...(groups.get(key) ?? []), each]);
    }
    return [...groups.values()].flatMap((group) => {
      const [latest] = group;
      if (latest === undefined) return [];
      return {
        app: latest.app,
        ...(latest.accountId === undefined
          ? {}
          : { accountId: latest.accountId }),
        scopes: this.#known(group.flatMap((each) => each.scopes)),
        connectedAt: latest.createdAt,
        lastUsedAt: new Date(
          Math.max(...group.map((each) => each.lastUsedAt.getTime())),
        ),
      };
    });
  }

  /**
   * Ends one entry of `listApps` at once: the person's connections with an app
   * in `accountId`, or those in no account without it. Doing it again succeeds.
   */
  async disconnect(input: {
    readonly userId: string;
    readonly clientId: string;
    readonly accountId?: string;
  }): Promise<void> {
    await this.#connections.deleteByApp(
      input.userId,
      input.clientId,
      input.accountId,
    );
  }

  /** Ends a person's connections in one account, when they leave it for good. */
  async disconnectAccount(input: {
    readonly userId: string;
    readonly accountId: string;
  }): Promise<void> {
    await this.#connections.deleteByAccount(input.userId, input.accountId);
  }

  /** Ends every connection of a person, when the user is deleted. */
  async disconnectUser(userId: string): Promise<void> {
    await this.#connections.deleteByUser(userId);
  }

  // For the adapter of `OAuthServer`.

  /** Keeps what an app asks for until the person answers. */
  async request(input: {
    readonly requestId: string;
    readonly clientId: string;
    readonly name: string | undefined;
    /** The host the app's details were read from, when they were. */
    readonly host: string | undefined;
    readonly returnsTo: string | null;
    readonly scopes: readonly string[];
    readonly finishUrl: string;
    readonly ttlMs: number;
  }): Promise<void> {
    const request: ConnectionRequest = {
      id: input.requestId,
      app: {
        clientId: input.clientId,
        name: appName(input.name),
        ...(input.host === undefined ? {} : { host: input.host }),
      },
      returnsTo: input.returnsTo,
      scopes: this.#known(input.scopes),
      finishUrl: input.finishUrl,
    };
    await this.#records.put(REQUEST, input.requestId, {
      payload: { ...request },
      expiresAt: new Date(this.#now() + input.ttlMs),
    });
  }

  /**
   * Collects a person's answer once, and connects the app when it was yes.
   * `requestId` is the request this browser started, never one it was told.
   */
  async open(input: {
    readonly requestId: string;
    readonly ticket: string;
  }): Promise<Result<Connection, OpenRefusal>> {
    const found = await this.#records.take(ANSWER, hashOf(input.ticket));
    const answer = found?.payload as Answer | undefined;
    if (answer === undefined || answer.request.id !== input.requestId) {
      return fail('invalid');
    }
    if (answer.scopes.length === 0) return fail('declined');
    const now = new Date(this.#now());
    const connection: Connection = {
      id: randomUUID(),
      userId: answer.userId,
      ...(answer.accountId === undefined
        ? {}
        : { accountId: answer.accountId }),
      app: answer.request.app,
      scopes: answer.scopes,
      createdAt: now,
      lastUsedAt: now,
    };
    await this.#connections.add(connection);
    return ok(connection);
  }

  /**
   * The connection behind a token, asked on every use of one. Null once it
   * ended or its person may no longer act. It never holds a scope the app
   * stopped offering.
   */
  async resolve(connectionId: string): Promise<Connection<Scope> | null> {
    const found = await this.#connections.get(connectionId);
    if (found === null) return null;
    const { userId, accountId } = found;
    const active = await this.#isActive({
      userId,
      ...(accountId === undefined ? {} : { accountId }),
    });
    if (!active) return null;
    const now = this.#now();
    await this.#connections.recordUse(
      found.id,
      new Date(now),
      new Date(now - HOUR_MS),
    );
    return { ...found, scopes: this.#known(found.scopes) };
  }

  /** Ends a connection its app gave up, or whose tokens someone else used too. */
  async close(connectionId: string): Promise<void> {
    await this.#connections.delete(connectionId);
  }

  /**
   * Records an answer once. The address carries a one-time ticket, and only
   * the browser the app opened can use it there: a person who is sent someone
   * else's request connects nothing.
   */
  async #answer(
    requestId: string,
    answer: Omit<Answer, 'request'>,
  ): Promise<Result<RecordedAnswer, 'expired'>> {
    const taken = await this.#records.take(REQUEST, requestId);
    if (taken === null) return fail('expired');
    const request = taken.payload as unknown as ConnectionRequest;
    const ticket = randomBytes(32).toString('base64url');
    await this.#records.put(ANSWER, hashOf(ticket), {
      payload: { request, ...answer },
      expiresAt: new Date(this.#now() + TICKET_MS),
    });
    const returnUrl = new URL(request.finishUrl);
    returnUrl.searchParams.set('ticket', ticket);
    return ok({ returnUrl: returnUrl.href });
  }

  /** The scopes still offered, each once, in the configured order. */
  #known(scopes: readonly string[]): readonly Scope[] {
    return this.scopes.filter((each) => scopes.includes(each));
  }
}

function hashOf(ticket: string): string {
  return createHash('sha256').update(ticket).digest('base64url');
}
