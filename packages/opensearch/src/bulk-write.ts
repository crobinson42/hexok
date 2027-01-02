import { isAway, OpenSearchError } from './errors.js';
import type { OpenSearchConnection } from './open-search-connection.js';

/** The place of a stored document in the order of writes. */
export type Version = { readonly seqNo: number; readonly primaryTerm: number };

/** Saves or removes one document, over `over` alone or where there is none. */
export type Write = {
  readonly id: string;
  /** Left out, the document is removed. */
  readonly document?: object;
  readonly over: Version | undefined;
};

export type Written = 'done' | 'conflict' | OpenSearchError;

/** Under the 10 MB that the smallest hosted servers take. */
const bulkMaxBytes = 8 * 1024 * 1024;
const timeoutMs = 30_000;

/**
 * Does these writes through an alias, and says how each went. Throws when the
 * server is away or the index is gone: then no other write would do better.
 */
export async function bulkWrite(
  connection: OpenSearchConnection,
  alias: string,
  writes: readonly Write[],
): Promise<Map<string, Written>> {
  const written = new Map<string, Written>();
  for (const part of partsOf(writes)) {
    for (const [id, outcome] of await send(connection, alias, part)) {
      written.set(id, outcome);
    }
  }
  return written;
}

type Part = { readonly ids: string[]; lines: string; bytes: number };

/** The writes as requests that are not too large. One that is goes alone. */
function partsOf(writes: readonly Write[]): Part[] {
  const parts: Part[] = [];
  for (const write of writes) {
    const lines = linesOf(write);
    const bytes = Buffer.byteLength(lines);
    const last = parts.at(-1);
    if (last !== undefined && last.bytes + bytes <= bulkMaxBytes) {
      last.ids.push(write.id);
      last.lines += lines;
      last.bytes += bytes;
    } else {
      parts.push({ ids: [write.id], lines, bytes });
    }
  }
  return parts;
}

function linesOf({ id, document, over }: Write): string {
  const to = {
    _id: id,
    ...(over && { if_seq_no: over.seqNo, if_primary_term: over.primaryTerm }),
  };
  if (document === undefined) return `${JSON.stringify({ delete: to })}\n`;
  const action = over === undefined ? { create: to } : { index: to };
  return `${JSON.stringify(action)}\n${JSON.stringify(document)}\n`;
}

async function send(
  connection: OpenSearchConnection,
  alias: string,
  { ids, lines }: Part,
): Promise<[string, Written][]> {
  let items: readonly Item[];
  try {
    const body = await connection.ask((client) =>
      client.bulk(
        // Without the alias, the server would make an index of this name
        // itself, with fields of its own choice.
        {
          index: alias,
          require_alias: true,
          // It takes the finished lines too, which its type leaves out.
          body: lines as never,
        },
        { requestTimeout: timeoutMs },
      ),
    );
    items = body.items.flatMap((item) => Object.values(item));
  } catch (error) {
    const [only] = ids;
    if (
      ids.length === 1 &&
      only !== undefined &&
      OpenSearchError.is(error) &&
      error.code === 'Refused'
    ) {
      // Such as one that is too large for the server.
      return [[only, error]];
    }
    throw error;
  }
  return ids.map((id, at) => [id, outcomeOf(items[at])]);
}

type Item = {
  readonly status?: number;
  readonly error?: { readonly type?: string };
};

function outcomeOf(item: Item | undefined): Written {
  const { status = 0, error } = item ?? {};
  if (status === 409) return 'conflict';
  const type = error?.type ?? 'unknown';
  if (type === 'index_not_found_exception') {
    throw OpenSearchError.MissingIndex();
  }
  if (isAway(status)) {
    throw OpenSearchError.Unavailable(
      `OpenSearch does not answer: ${type} (${status})`,
    );
  }
  // One removed that was not there is a 404 without an error.
  if (error === undefined && status !== 0) return 'done';
  return OpenSearchError.Refused(
    `OpenSearch refused the document: ${type} (${status})`,
  );
}
