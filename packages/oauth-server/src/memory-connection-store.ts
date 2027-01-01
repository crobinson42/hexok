import { Adapter } from 'hexok';
import type { Connection } from './connection.js';
import { ConnectionStore } from './connection-store.js';

/** Connections in this process's memory. A restart ends them all, and idle ones stay. For tests and single-process development. */
export class MemoryConnectionStore extends Adapter(ConnectionStore) {
  readonly #connections = new Map<string, Connection>();

  override async get(id: string): Promise<Connection | null> {
    return copy(this.#connections.get(id) ?? null);
  }

  override async listByUser(userId: string): Promise<readonly Connection[]> {
    return [...this.#connections.values()]
      .filter((each) => each.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(copy);
  }

  override async add(connection: Connection): Promise<void> {
    if (this.#connections.has(connection.id)) {
      throw new Error('oauth-server: a connection with this id exists');
    }
    this.#connections.set(connection.id, copy(connection));
  }

  override async recordUse(
    id: string,
    now: Date,
    unlessSince: Date,
  ): Promise<void> {
    const found = this.#connections.get(id);
    if (found !== undefined && found.lastUsedAt < unlessSince) {
      this.#connections.set(id, { ...found, lastUsedAt: new Date(now) });
    }
  }

  override async delete(id: string): Promise<void> {
    this.#connections.delete(id);
  }

  override async deleteByApp(
    userId: string,
    clientId: string,
    accountId: string | undefined,
  ): Promise<void> {
    this.#deleteWhere(
      (each) =>
        each.userId === userId &&
        each.app.clientId === clientId &&
        each.accountId === accountId,
    );
  }

  override async deleteByAccount(
    userId: string,
    accountId: string,
  ): Promise<void> {
    this.#deleteWhere(
      (each) => each.userId === userId && each.accountId === accountId,
    );
  }

  override async deleteByUser(userId: string): Promise<void> {
    this.#deleteWhere((each) => each.userId === userId);
  }

  #deleteWhere(matches: (connection: Connection) => boolean): void {
    for (const [id, each] of this.#connections) {
      if (matches(each)) this.#connections.delete(id);
    }
  }
}

function copy<T>(value: T): T {
  return structuredClone(value);
}
