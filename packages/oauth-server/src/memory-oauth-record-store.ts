import { Adapter } from 'hexok';
import { type OAuthRecord, OAuthRecordStore } from './oauth-record-store.js';

interface Entry {
  readonly kind: string;
  readonly record: OAuthRecord;
}

/** Tokens and waiting requests in this process's memory. A restart ends them all. For tests and single-process development. */
export class MemoryOAuthRecordStore extends Adapter(OAuthRecordStore) {
  readonly #entries = new Map<string, Entry>();
  readonly #now: () => number;

  /** `now` is milliseconds since the epoch. Tests pass a fake clock. */
  constructor(config: { readonly now?: () => number } = {}) {
    super();
    this.#now = config.now ?? Date.now;
  }

  override async put(
    kind: string,
    id: string,
    record: Omit<OAuthRecord, 'consumedAt'>,
  ): Promise<void> {
    this.#sweep();
    this.#entries.set(keyOf(kind, id), {
      kind,
      record: {
        // The way a database keeps it, so a test refuses what production does.
        payload: JSON.parse(JSON.stringify(record.payload)),
        ...(record.grantId === undefined ? {} : { grantId: record.grantId }),
        expiresAt: new Date(record.expiresAt),
      },
    });
  }

  override async get(kind: string, id: string): Promise<OAuthRecord | null> {
    return structuredClone(this.#live(kind, id)?.record ?? null);
  }

  override async take(kind: string, id: string): Promise<OAuthRecord | null> {
    const record = this.#live(kind, id)?.record ?? null;
    this.#entries.delete(keyOf(kind, id));
    return record;
  }

  override async consume(kind: string, id: string): Promise<boolean> {
    const entry = this.#live(kind, id);
    if (entry === undefined || entry.record.consumedAt !== undefined) {
      return false;
    }
    this.#change(kind, id, entry, { consumedAt: new Date(this.#now()) });
    return true;
  }

  override async extend(
    kind: string,
    id: string,
    expiresAt: Date,
  ): Promise<void> {
    const entry = this.#live(kind, id);
    if (entry !== undefined && entry.record.expiresAt < expiresAt) {
      this.#change(kind, id, entry, { expiresAt: new Date(expiresAt) });
    }
  }

  override async delete(kind: string, id: string): Promise<void> {
    this.#entries.delete(keyOf(kind, id));
  }

  override async deleteByGrant(kind: string, grantId: string): Promise<void> {
    for (const [key, each] of this.#entries) {
      if (each.kind === kind && each.record.grantId === grantId) {
        this.#entries.delete(key);
      }
    }
  }

  #change(
    kind: string,
    id: string,
    entry: Entry,
    change: Partial<OAuthRecord>,
  ): void {
    this.#entries.set(keyOf(kind, id), {
      kind,
      record: { ...entry.record, ...change },
    });
  }

  #live(kind: string, id: string): Entry | undefined {
    const entry = this.#entries.get(keyOf(kind, id));
    return entry !== undefined && this.#isLive(entry) ? entry : undefined;
  }

  #isLive({ record }: Entry): boolean {
    return record.expiresAt.getTime() > this.#now();
  }

  #sweep(): void {
    for (const [key, each] of this.#entries) {
      if (!this.#isLive(each)) this.#entries.delete(key);
    }
  }
}

function keyOf(kind: string, id: string): string {
  return JSON.stringify([kind, id]);
}
