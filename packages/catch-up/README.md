# @hexok/catch-up

Repairs copies of data that missed an event. Install with `npm i @hexok/catch-up`.

A copy is a read model, a search index, or anything else made from rows that are the truth. An event keeps it fresh. An event can be lost, and a new copy has to be filled. `CatchUp` does both: it reads what changed since its last run and has it copied again.

```ts
import { CatchUp, changedRows } from '@hexok/catch-up';

const catchUp = new CatchUp({ checkpoints });

const { isComplete, unsettled } = await catchUp.run({
  key: 'post-summaries',
  changes: changedRows((since, page) => posts.listChanged(since, page)),
  apply: (ids) => summarizer.summarize(ids),
  signal: ctx.signal,
});
```

Run it on a schedule, from a scheduled use case. The package knows no schedule, store, or search engine.

## What you give it

| Option | Is |
| --- | --- |
| `key` | Which copy this is. Each key has its own checkpoint. |
| `changes` | Gives the ids of what changed at `since` or later, in pages. |
| `apply` | Makes the copies of these ids say what is true now. Answers the ones it could not, as `{ id }`. |
| `restart` | Starts from the beginning. |
| `dryRun` | Saves no checkpoint. `apply` must write nothing either. |
| `signal` | Stops between two pages. |

`apply` must read the row again and not trust an older copy of it. It runs again for an id that it had already. Answer an id that failed, and throw only when no other would do better, such as in an outage. A throw ends the run, and the next one goes on from the last page.

`changedRows` is for rows with an `updatedAt`. Your query gives those at `since` or later, by `updatedAt` and then id, after the row in `page.after`. Every save that the copy should see must move `updatedAt`, and the field needs an index in the database. For any other source, such as stored events, write `changes` as an async generator of `{ ids, through }`. An id is any text, such as `acme/42`.

## What it guarantees

- A run covers every change since the last checkpoint, less an overlap of 10 minutes. A change gets its time before it is saved, and the overlap catches the one that is saved late. Set `overlapMs` when a write can take longer.
- The checkpoint moves after each page that has a `through`. A run that stops halfway goes on from there.
- An id that fails is set aside and tried on each run. It does not hold back the others.
- With more than 500 set aside, the checkpoint stays, because something else is wrong. Then `isComplete` is `false`. Set `maxUnsettled` to change that.
- Two runs of one key at the same time miss nothing. The last to save may repeat work of the other. A restart that is stopped while another run goes on has to be started again.

Log `unsettled`. An id that stays in it needs a person.

## Filling something new

A key without a checkpoint starts from the beginning. So choose a key that changes when the copy is made anew. With [`@hexok/opensearch`](https://amsof.github.io/hexok/packages/opensearch/), that is the id from `prepare`:

```ts
const key = await index.prepare();
const { isComplete } = await catchUp.run({
  key,
  changes,
  apply: async (ids) => (await index.sync(ids, read)).unsettled,
});
if (isComplete) await index.markFilled(key);
```

## Deleted rows

A deleted row is not among what changed. `removeLeftovers` compares the copies with the rows, and has `apply` look at each copy without one.

```ts
const { leftovers, isTooMany } = await removeLeftovers({
  list: (page) => index.listIds(page),
  existing: (ids) => posts.existing(ids),
  apply,
});
```

When more than 20 copies and more than a tenth of them have no row, it removes none and `isTooMany` is `true`. The rows were more likely not read than deleted. `force` removes them. `dryRun` only looks. Run it each night, or less often.

## Checkpoints

`Checkpoints` is a port with `get` and `save`. `MemoryCheckpoints` is for tests. Write an adapter for your database:

```ts
class MongoCheckpoints extends Adapter(Checkpoints) {
  constructor(private readonly deps: { checkpoints: Collection<CheckpointDoc> }) {
    super();
  }

  override async get(key: string) {
    const doc = await this.deps.checkpoints.findOne({ _id: key });
    return doc && { since: doc.since, unsettled: doc.unsettled };
  }

  override async save(key: string, { since, unsettled }: Checkpoint) {
    await this.deps.checkpoints.replaceOne(
      { _id: key },
      { since, unsettled: [...unsettled] },
      { upsert: true },
    );
  }
}
```

Test it with `verifyCheckpoints` from `@hexok/catch-up/testing`. It rejects when the adapter does not do what the port says, and works in any test runner.

## What it leaves to you

- Which event changes which copy, and the handlers.
- What a copy is made from, and copies that follow from others.
- When it runs, and what is logged.
