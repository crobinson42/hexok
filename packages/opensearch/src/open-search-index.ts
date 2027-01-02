import { isDeepStrictEqual } from 'node:util';
import type { API } from '@opensearch-project/opensearch';
import { bulkWrite, type Version, type Write } from './bulk-write.js';
import { OpenSearchError } from './errors.js';
import { bodyOf, hashOf, type IndexShape } from './index-shape.js';
import type { OpenSearchConnection } from './open-search-connection.js';
import type {
  HeldDocument,
  ReadDocuments,
  SearchDocument,
  SyncResult,
  UnsettledDocument,
} from './sync-result.js';

export interface OpenSearchIndexConfig {
  readonly connection: OpenSearchConnection;
  /**
   * What the index is of, with the application's name in front, such as
   * `blog-posts`. A hash of the shape is added to it.
   */
  readonly family: string;
  readonly shape: IndexShape;
}

/** The JSON of a search, as OpenSearch reads it. */
export type SearchBody = API.Search_RequestBody;
/** What OpenSearch answers to a search. */
export type SearchAnswer = API.Search_ResponseBody;

/** How many documents are held in memory at once. */
const batch = 50;
/** How often one document is tried while others write it too. */
const attempts = 5;

type Held = { readonly version: Version; readonly document: HeldDocument };

/**
 * One index of documents that are made from rows. Its name ends in a hash of
 * its shape. A release with another shape makes and fills an index of its own,
 * while the release before goes on using the old one.
 *
 * Writes and searches go through two aliases. `<name>.write` is there as long
 * as the index is, so a write never makes an index. `<name>.filled` is there
 * once every row was copied, so a search never answers from half of them.
 * Both go when the index goes.
 */
export class OpenSearchIndex<D extends SearchDocument> {
  readonly name: string;
  readonly #connection: OpenSearchConnection;
  readonly #family: string;
  readonly #shape: IndexShape;

  constructor({ connection, family, shape }: OpenSearchIndexConfig) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(family)) {
      throw new TypeError(
        `opensearch: "${family}" can't name an index. Use lowercase letters, digits, - and _`,
      );
    }
    this.#connection = connection;
    this.#family = family;
    this.#shape = shape;
    this.name = `${family}-${hashOf(shape)}`;
  }

  /**
   * Makes the index when it is not there. Gives the server's own id of it. An
   * index that was deleted and made again has another id, and holds nothing.
   */
  async prepare(): Promise<string> {
    const there = await this.#uuid();
    if (there !== undefined) return there;
    try {
      await this.#connection.ask((client) =>
        client.indices.create({
          index: this.name,
          // The driver has a type for each field. OpenSearch checks them.
          body: {
            ...bodyOf(this.#shape),
            aliases: { [this.#writeAlias]: {} },
          } as never,
        }),
      );
    } catch (error) {
      if (!(OpenSearchError.is(error) && error.code === 'Refused')) throw error;
      // Another process may have made it since.
      const made = await this.#uuid();
      if (made === undefined) throw error;
      return made;
    }
    return (await this.#uuid()) ?? this.#missing();
  }

  /**
   * Makes the documents of `ids` say what `read` gives. It reads what the index
   * holds, then the rows, and writes only over what it read. When someone else
   * wrote in between, it does that document again. So running it twice, late,
   * or at the same time as another never leaves an older document.
   *
   * One document that can't be copied is `unsettled`, and the others are
   * copied. Throws when the server is away or the index is missing.
   */
  async sync(
    ids: readonly string[],
    read: ReadDocuments<D>,
    { dryRun = false }: { readonly dryRun?: boolean } = {},
  ): Promise<SyncResult> {
    const result = {
      saved: [] as string[],
      removed: [] as string[],
      unchanged: [] as string[],
      unsettled: [] as UnsettledDocument[],
    };
    const all = [...new Set(ids)];
    for (let at = 0; at < all.length; at += batch) {
      let left = all.slice(at, at + batch);
      for (let attempt = 1; left.length > 0; attempt += 1) {
        const again = await this.#syncOnce(left, read, dryRun, result);
        if (attempt === attempts) {
          for (const id of again) {
            result.unsettled.push({
              id,
              error: OpenSearchError.Refused(
                'The document kept changing while it was written',
              ),
            });
          }
          break;
        }
        left = again;
      }
    }
    return result;
  }

  /** Answers the ids that someone else wrote in the meantime. */
  async #syncOnce(
    ids: readonly string[],
    read: ReadDocuments<D>,
    dryRun: boolean,
    result: {
      saved: string[];
      removed: string[];
      unchanged: string[];
      unsettled: UnsettledDocument[];
    },
  ): Promise<string[]> {
    // Before the rows: what is read after it can't be older.
    const held = await this.#held(ids);
    const { documents, failed } = await readEach(ids, read, held);
    result.unsettled.push(...failed);
    const unread = new Set(failed.map(({ id }) => id));

    const writes: Write[] = [];
    for (const id of ids) {
      if (unread.has(id)) continue;
      const document = documents.get(id);
      const before = held.get(id);
      if (document === undefined) {
        if (before === undefined) result.unchanged.push(id);
        else writes.push({ id, over: before.version });
      } else if (isDeepStrictEqual(document, before?.document)) {
        result.unchanged.push(id);
      } else {
        writes.push({ id, document, over: before?.version });
      }
    }

    const written = dryRun
      ? undefined
      : await bulkWrite(this.#connection, this.#writeAlias, writes);
    const again: string[] = [];
    for (const { id, document } of writes) {
      const outcome = written?.get(id) ?? 'done';
      if (outcome === 'conflict') again.push(id);
      else if (outcome !== 'done') {
        result.unsettled.push({ id, error: outcome });
      } else if (document === undefined) result.removed.push(id);
      else result.saved.push(id);
    }
    return again;
  }

  async #held(ids: readonly string[]): Promise<Map<string, Held>> {
    const { docs } = await this.#connection.ask((client) =>
      client.mget({ index: this.name, body: { ids: [...ids] } }),
    );
    const held = new Map<string, Held>();
    for (const doc of docs as readonly StoredDocument[]) {
      if (doc.error?.type === 'index_not_found_exception') this.#missing();
      if (doc.error !== undefined) {
        throw OpenSearchError.Unavailable(
          `OpenSearch does not answer: ${doc.error.type ?? 'unknown'}`,
        );
      }
      if (doc.found !== true) continue;
      held.set(doc._id, {
        version: {
          seqNo: doc._seq_no as number,
          primaryTerm: doc._primary_term as number,
        },
        document: doc._source ?? {},
      });
    }
    return held;
  }

  /**
   * Says that every row was copied, so that `search` answers. `madeAs` is what
   * `prepare` gave before the first of them: an index made since holds less.
   */
  async markFilled(madeAs: string): Promise<void> {
    // What was written in the last second is not found without it.
    await this.refresh();
    if ((await this.#uuid()) !== madeAs) this.#missing();
    await this.#connection.ask((client) =>
      client.indices.putAlias({ index: this.name, name: this.#filledAlias }),
    );
  }

  async isFilled(): Promise<boolean> {
    return this.#connection.ask((client) =>
      client.indices.existsAlias({ name: this.#filledAlias }),
    );
  }

  /**
   * Runs a search. Throws `NotFilled` until `markFilled`. It fails rather than
   * answer from a part of the index.
   */
  async search(body: SearchBody): Promise<SearchAnswer> {
    try {
      return await this.#connection.ask((client) =>
        client.search({
          index: this.#filledAlias,
          allow_partial_search_results: false,
          body,
        }),
      );
    } catch (error) {
      if (OpenSearchError.is(error) && error.code === 'MissingIndex') {
        throw OpenSearchError.NotFilled();
      }
      throw error;
    }
  }

  /**
   * The ids of the documents, in order, also while the index fills. One written
   * in the last second may be missing. Call `refresh` first when it matters.
   */
  async listIds({
    after,
    limit,
  }: {
    readonly after?: string | undefined;
    readonly limit: number;
  }): Promise<string[]> {
    const { hits } = await this.#connection.ask((client) =>
      client.search({
        index: this.name,
        allow_partial_search_results: false,
        body: {
          size: limit,
          _source: false,
          track_total_hits: false,
          sort: [{ id: 'asc' }],
          ...(after === undefined ? {} : { search_after: [after] }),
        },
      }),
    );
    return hits.hits.map(({ _id }) => String(_id));
  }

  /** How many documents there are, also while the index fills. */
  async count(): Promise<number> {
    const { count } = await this.#connection.ask((client) =>
      client.count({ index: this.name }),
    );
    return count;
  }

  /** Makes everything written so far findable. It costs the server work. */
  async refresh(): Promise<void> {
    await this.#connection.ask((client) =>
      client.indices.refresh({ index: this.name }),
    );
  }

  /**
   * Deletes the family's indexes of other shapes but the newest of them, which
   * the release before may still use. Answers their names.
   */
  async removeOld(): Promise<string[]> {
    const found = await this.#connection.ask((client) =>
      client.indices.getSettings({ index: `${this.#family}-*` }),
    );
    // `blog-posts-*` is also the start of `blog-posts-archive-…`.
    const ours = new RegExp(`^${this.#family}-[0-9a-f]{12}$`);
    const old = Object.entries(found)
      .filter(([name]) => ours.test(name) && name !== this.name)
      .map(([name, { settings }]) => {
        const { index } = settings as { index?: { creation_date?: string } };
        return { name, madeAt: Number(index?.creation_date ?? 0) };
      })
      .sort((a, b) => b.madeAt - a.madeAt)
      .slice(1)
      .map(({ name }) => name);
    if (old.length > 0) {
      await this.#connection.ask((client) =>
        client.indices.delete({ index: old }),
      );
    }
    return old;
  }

  async #uuid(): Promise<string | undefined> {
    const found = await this.#connection.ask((client) =>
      client.indices.getSettings({
        index: this.name,
        ignore_unavailable: true,
      }),
    );
    const settings = found[this.name]?.settings as
      | { index?: { uuid?: string } }
      | undefined;
    return settings?.index?.uuid;
  }

  #missing(): never {
    throw OpenSearchError.MissingIndex(
      `The index ${this.name} is not there. Call prepare()`,
    );
  }

  get #writeAlias(): string {
    return `${this.name}.write`;
  }

  get #filledAlias(): string {
    return `${this.name}.filled`;
  }
}

type StoredDocument = {
  readonly _id: string;
  readonly found?: boolean;
  readonly _seq_no?: number;
  readonly _primary_term?: number;
  readonly _source?: HeldDocument;
  readonly error?: { readonly type?: string };
};

/** Reads all at once, or one by one when that fails, to find which one does. */
async function readEach<D extends SearchDocument>(
  ids: readonly string[],
  read: ReadDocuments<D>,
  held: ReadonlyMap<string, Held>,
): Promise<{
  documents: Map<string, HeldDocument>;
  failed: UnsettledDocument[];
}> {
  const documents = new Map<string, HeldDocument>();
  const readSome = async (some: readonly string[]) => {
    const known = new Map(
      some.flatMap((id) => {
        const before = held.get(id);
        return before === undefined ? [] : [[id, before.document] as const];
      }),
    );
    for (const document of await read(some, known)) {
      // As it will be stored, to compare it with what is.
      documents.set(document.id, JSON.parse(JSON.stringify(document)));
    }
  };
  try {
    await readSome(ids);
    return { documents, failed: [] };
  } catch (error) {
    const [only] = ids;
    if (ids.length === 1 && only !== undefined) {
      return { documents: new Map(), failed: [{ id: only, error }] };
    }
  }
  documents.clear();
  const failed: UnsettledDocument[] = [];
  for (const id of ids) {
    try {
      await readSome([id]);
    } catch (error) {
      failed.push({ id, error });
    }
  }
  return { documents, failed };
}
