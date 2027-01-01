import { type Connection, ConnectionStore } from '@hexok/oauth-server';
import { Adapter } from 'hexok';
import type { Collection, Db } from 'mongodb';
import { type ConnectionDoc, fromDoc, toDoc } from './connection-doc.js';
import { connectionIndexes } from './indexes.js';

export interface MongoConnectionStoreConfig {
  readonly db: Db;
  /** The default is `connections`. */
  readonly collection?: string;
}

/** Connections in MongoDB. Call `start()` before the process serves. */
export class MongoConnectionStore extends Adapter(ConnectionStore) {
  readonly #connections: Collection<ConnectionDoc>;

  constructor(config: MongoConnectionStoreConfig) {
    super();
    this.#connections = config.db.collection(
      config.collection ?? 'connections',
    );
  }

  /** Creates the missing indexes. One of them deletes unused connections. */
  override async start(): Promise<void> {
    await this.#connections.createIndexes([...connectionIndexes]);
  }

  override async get(id: string): Promise<Connection | null> {
    const doc = await this.#connections.findOne({ _id: id });
    return doc === null ? null : fromDoc(doc);
  }

  override async listByUser(userId: string): Promise<readonly Connection[]> {
    const docs = await this.#connections
      .find({ userId })
      .sort({ createdAt: -1, _id: -1 })
      .toArray();
    return docs.map(fromDoc);
  }

  override async add(connection: Connection): Promise<void> {
    await this.#connections.insertOne(toDoc(connection));
  }

  override async recordUse(
    id: string,
    now: Date,
    unlessSince: Date,
  ): Promise<void> {
    await this.#connections.updateOne(
      { _id: id, lastUsedAt: { $lt: unlessSince } },
      { $set: { lastUsedAt: now } },
    );
  }

  override async delete(id: string): Promise<void> {
    await this.#connections.deleteOne({ _id: id });
  }

  override async deleteByApp(
    userId: string,
    clientId: string,
    accountId: string | undefined,
  ): Promise<void> {
    await this.#connections.deleteMany({
      userId,
      'app.clientId': clientId,
      accountId: accountId ?? { $exists: false },
    });
  }

  override async deleteByAccount(
    userId: string,
    accountId: string,
  ): Promise<void> {
    await this.#connections.deleteMany({ userId, accountId });
  }

  override async deleteByUser(userId: string): Promise<void> {
    await this.#connections.deleteMany({ userId });
  }
}
