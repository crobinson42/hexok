import { createHash } from 'node:crypto';
import { type OAuthRecord, OAuthRecordStore } from '@hexok/oauth-server';
import { Adapter } from 'hexok';
import type { Collection, Db } from 'mongodb';

interface OAuthRecordDoc extends OAuthRecord {
  /** SHA-256 of the kind and the record's id, which for a token is the token. */
  readonly _id: string;
  readonly kind: string;
}

export interface MongoOAuthRecordStoreConfig {
  readonly db: Db;
  /** The default is `oauth_records`. */
  readonly collection?: string;
}

/**
 * Tokens, registered apps, and waiting requests in MongoDB, by hash. Call
 * `start()` before the process serves.
 */
export class MongoOAuthRecordStore extends Adapter(OAuthRecordStore) {
  readonly #records: Collection<OAuthRecordDoc>;

  constructor(config: MongoOAuthRecordStoreConfig) {
    super();
    this.#records = config.db.collection(config.collection ?? 'oauth_records');
  }

  /** Creates the missing indexes. One of them deletes expired records. */
  override async start(): Promise<void> {
    await this.#records.createIndexes([
      {
        name: 'oauth_records_grant',
        key: { grantId: 1, kind: 1 },
        partialFilterExpression: { grantId: { $exists: true } },
      },
      {
        name: 'oauth_records_expiration',
        key: { expiresAt: 1 },
        expireAfterSeconds: 0,
      },
    ]);
  }

  override async put(
    kind: string,
    id: string,
    { payload, grantId, expiresAt }: Omit<OAuthRecord, 'consumedAt'>,
  ): Promise<void> {
    await this.#records.replaceOne(
      { _id: keyOf(kind, id) },
      {
        kind,
        payload,
        ...(grantId === undefined ? {} : { grantId }),
        expiresAt,
      },
      { upsert: true },
    );
  }

  override async get(kind: string, id: string): Promise<OAuthRecord | null> {
    return fromDoc(await this.#records.findOne(live(kind, id)));
  }

  override async take(kind: string, id: string): Promise<OAuthRecord | null> {
    return fromDoc(await this.#records.findOneAndDelete(live(kind, id)));
  }

  override async consume(kind: string, id: string): Promise<boolean> {
    const { matchedCount } = await this.#records.updateOne(
      { ...live(kind, id), consumedAt: { $exists: false } },
      { $set: { consumedAt: new Date() } },
    );
    return matchedCount === 1;
  }

  override async extend(
    kind: string,
    id: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.#records.updateOne(live(kind, id), { $max: { expiresAt } });
  }

  override async delete(kind: string, id: string): Promise<void> {
    await this.#records.deleteOne({ _id: keyOf(kind, id) });
  }

  override async deleteByGrant(kind: string, grantId: string): Promise<void> {
    await this.#records.deleteMany({ kind, grantId });
  }
}

/** MongoDB deletes expired records once a minute, so a read looks at the time too. */
function live(kind: string, id: string) {
  return { _id: keyOf(kind, id), expiresAt: { $gt: new Date() } };
}

function keyOf(kind: string, id: string): string {
  return createHash('sha256').update(`${kind}:${id}`).digest('base64url');
}

function fromDoc(doc: OAuthRecordDoc | null): OAuthRecord | null {
  if (doc === null) return null;
  const { payload, grantId, consumedAt, expiresAt } = doc;
  return {
    payload,
    ...(grantId == null ? {} : { grantId }),
    ...(consumedAt == null ? {} : { consumedAt }),
    expiresAt,
  };
}
