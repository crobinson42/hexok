import type { Connections, OAuthRecordStore } from '@hexok/oauth-server';
import { type Adapter, type AdapterPayload, errors } from 'oidc-provider';

const DAY_SECONDS = 24 * 60 * 60;
/** A registered app nobody connected yet. */
const UNUSED_APP_SECONDS = 7 * DAY_SECONDS;
/** One that was, after the last thing issued to it ran out. */
const USED_APP_SECONDS = 30 * DAY_SECONDS;

/** Kinds that keep a registered app alive: it is of use while one exists. */
const KEEPS_APP_ALIVE = new Set(['Grant', 'RefreshToken']);

/**
 * `oidc-provider`'s storage for one kind of record. A registered app has no
 * lifetime of its own there, and anyone can register one, so here it gets
 * one: short until a person connects it.
 *
 * A grant has the id of its connection, and they end together.
 */
export class ProviderRecords implements Adapter {
  readonly #records: OAuthRecordStore;
  readonly #connections: Pick<Connections, 'close'>;
  readonly #kind: string;

  constructor(
    records: OAuthRecordStore,
    connections: Pick<Connections, 'close'>,
    kind: string,
  ) {
    this.#records = records;
    this.#connections = connections;
    this.#kind = kind;
  }

  async upsert(
    id: string,
    payload: AdapterPayload,
    expiresIn: number | undefined,
  ): Promise<void> {
    // For a token, `jti` is the token.
    const { jti: _secret, ...rest } = payload;
    const lifetime = expiresIn ?? UNUSED_APP_SECONDS;
    await this.#records.put(this.#kind, id, {
      payload: rest,
      ...(payload.grantId === undefined ? {} : { grantId: payload.grantId }),
      expiresAt: inSeconds(lifetime),
    });
    if (KEEPS_APP_ALIVE.has(this.#kind) && payload.clientId !== undefined) {
      await this.#records.extend(
        'Client',
        payload.clientId,
        inSeconds(lifetime + USED_APP_SECONDS),
      );
    }
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    const record = await this.#records.get(this.#kind, id);
    if (record === null) return undefined;
    return {
      ...record.payload,
      ...(this.#kind === 'Client' ? {} : { jti: id }),
      ...(record.consumedAt === undefined
        ? {}
        : { consumed: Math.floor(record.consumedAt.getTime() / 1000) }),
    };
  }

  /** Two requests with the same code or refresh token: only one gets past here. */
  async consume(id: string): Promise<void> {
    if (!(await this.#records.consume(this.#kind, id))) {
      throw new errors.InvalidGrant('it was used a moment ago');
    }
  }

  async destroy(id: string): Promise<void> {
    if (this.#kind === 'Grant') await this.#connections.close(id);
    await this.#records.delete(this.#kind, id);
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.#records.deleteByGrant(this.#kind, grantId);
  }

  async findByUid(): Promise<undefined> {
    return undefined;
  }

  async findByUserCode(): Promise<undefined> {
    return undefined;
  }
}

function inSeconds(seconds: number): Date {
  return new Date(Date.now() + seconds * 1000);
}
