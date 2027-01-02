# @hexok/opensearch

A toolkit for the search adapters an application writes. Install with `npm i @hexok/opensearch @opensearch-project/opensearch`. The driver is a peer dependency. It supports OpenSearch 2.19 and newer.

The database stays the truth. OpenSearch holds copies of its rows that can be thrown away. This package keeps the copies right. It is not a port: name your own for what you ask, such as `PostSearch.find`, and implement it with this.

```ts
import { OpenSearchConnection, OpenSearchIndex } from '@hexok/opensearch';
import { Adapter } from 'hexok';

const connection = new OpenSearchConnection({ url: config.openSearchUrl });

class OpenSearchPostSearch extends Adapter(PostSearch) {
  readonly #index: OpenSearchIndex<PostDocument>;

  constructor({ connection }: { connection: OpenSearchConnection }) {
    super();
    this.#index = new OpenSearchIndex({
      connection,
      family: 'blog-posts',
      shape: {
        properties: {
          title: { type: 'text' },
          authorId: { type: 'keyword' },
        },
      },
    });
  }

  override async find({ authorId }: AuthorScope, text: string) {
    const { hits } = await this.#index.search({
      _source: false,
      query: {
        bool: {
          filter: [{ term: { authorId } }],
          must: [{ match: { title: { query: text } } }],
        },
      },
    });
    return hits.hits.map(({ _id }) => String(_id));
  }
}
```

A search answers ids. Read those rows from the database again, in the caller's scope, so a late copy shows nobody anything.

## Copying rows

```ts
const { unsettled } = await index.sync(['p1', 'p2'], async (ids) => {
  const posts = await repository.getMany(ids);
  return posts.map(documentOf);
});
```

`sync` makes the documents of these ids say what `read` gives. A document has an `id` and is plain JSON. Leave out a row that is gone or hidden, and its document is removed.

It reads what the index holds, then calls `read`, then writes only over what it read. When someone else wrote in between, it does that document again. Running it twice, late, or beside another never leaves an older document. So an event only has to say which row changed.

| Result | Ids |
| --- | --- |
| `saved` | Written. |
| `removed` | The row is gone, and now the document is too. |
| `unchanged` | The index already said so. Nothing was written. |
| `unsettled` | Not copied, with the `error`. The others were. |

- `unsettled` does not throw. An event handler throws when it is not empty, so that its delivery is tried again.
- `sync` throws when OpenSearch is away or the index is missing. Then no other document would do better.
- `read` gets the held documents as its second argument. Use them for work not worth doing twice, such as a vector of a text that did not change.
- `{ dryRun: true }` writes nothing and says what it would do.
- `read` is called for up to 50 ids, and once for each of them when the call for all fails. It can be called again for an id.

One case leaves a document without a row: the row is deleted after `read`, and the delete is copied before the document was first written. Compare `listIds` with the database now and then, and `sync` the ids that have no row.

## Several kinds of rows in one index

Put the kind in the id, such as `poll:42`, and in a field to filter by. `sync` takes ids of every kind at once, and `read` splits them. `listIds` is in order of id, so `{ after: 'poll:' }` starts at the first poll. Call `markFilled` when every kind was copied, and raise `revision` when you add one.

## One index for each shape

An index is named `<family>-<hash of its shape>`. A release that changes the shape uses a new index, and the release before goes on with its own. There is no step to switch, and going back works.

1. `prepare()` makes the index when it is not there, and gives the server's id of it.
2. `sync` every row.
3. `markFilled(id)`, with that id. Until then `search` throws `NotFilled`.

Do this before a new release takes traffic, or its searches are refused while the index fills. Raise `revision` in the shape when documents are made in another way for the same fields.

An index that was deleted and made again has another id and is not filled. Keep your progress under that id, and filling starts over by itself.

`removeOld()` deletes the family's other indexes but the newest of them, which the last release may still use.

The package adds `id` to the fields. A document with a field that the shape doesn't name is refused.

## Errors

Every failure is an `OpenSearchError`. Match on `code`, and turn it into your own error in the adapter.

| Code | Means |
| --- | --- |
| `Unavailable` | No answer, or too busy. Another try may work. |
| `NotFilled` | The index still has to be filled. |
| `MissingIndex` | The index is gone. Call `prepare()`. |
| `Refused` | The request or the document was wrong. |
| `Unsupported` | The server is too old. Only `check()` throws it. |

No error holds the URL, a query, or a document. The driver's own errors do.

An error that `read` throws is in `unsettled` as it was thrown.

## Connection

`OpenSearchConnection` connects with its first call, so a process starts while OpenSearch is down. The URL may hold a user and a percent-encoded password.

| Option | Default | Does |
| --- | --- | --- |
| `url` | | The server. |
| `requestTimeoutMs` | `5000` | How long a request may take. Writes may take 30 seconds. |

`check()` rejects when the server is away or too old. Use it with `@hexok/preflight`, as `optional` when the application can run without search. `ask(client => …)` runs any other call of the driver's with the same errors. `stop()` closes it.

## Requirements

The user needs the rights to create and delete indexes and aliases whose names start with the family. Aliases `<name>.write` and `<name>.filled` belong to the package. Do not remove them.

## Tests

```ts
import { openTestSearch } from '@hexok/opensearch/testing';

const search = openTestSearch(process.env.OPENSEARCH_URL);
const index = new OpenSearchIndex({
  connection: search.connection,
  family: `${search.prefix}posts`,
  shape,
});
// …
await search.stop();
```

Each call has a prefix of its own, and `stop()` deletes its indexes. Call `refresh()` before a search of what was just written.

## What it leaves to you

- Fields, analyzers, queries, ranking, and counts.
- Who may see what, in the query and when rows are read again.
- Which event changes which document, and when to look for what an event missed.
- What happens while search is away.
