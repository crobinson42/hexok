import { OpenSearchIndex } from '@hexok/opensearch';
import { openTestSearch } from '@hexok/opensearch/testing';
import { expect, it } from 'vitest';
import { CatchUp, type ChangedRow, changedRows } from './index.js';
import { MemoryCheckpoints } from './memory-checkpoints.js';
import { removeLeftovers } from './remove-leftovers.js';

const url = process.env.OPENSEARCH_URL;
if (process.env.CI && url === undefined) {
  throw new Error('OPENSEARCH_URL is required when CI is set');
}

it.skipIf(url === undefined)(
  'fills, repairs, and refills an index of @hexok/opensearch',
  async () => {
    const search = openTestSearch(url as string);
    try {
      const index = new OpenSearchIndex<{ id: string; title: string }>({
        connection: search.connection,
        family: `${search.prefix}posts`,
        shape: { properties: { title: { type: 'text' } } },
      });
      const rows = new Map<string, ChangedRow & { title: string }>();
      const write = (id: string, title: string) =>
        rows.set(id, { id, title, updatedAt: new Date() });
      const apply = async (ids: readonly string[]) => {
        const { unsettled } = await index.sync(ids, async (some) =>
          some.flatMap((id) => {
            const row = rows.get(id);
            return row ? [{ id, title: row.title }] : [];
          }),
        );
        return unsettled;
      };
      const catchUp = new CatchUp({ checkpoints: new MemoryCheckpoints() });
      const run = async () => {
        const key = await index.prepare();
        const result = await catchUp.run({
          key,
          apply,
          changes: changedRows(async (since, { after }) =>
            after ? [] : [...rows.values()].filter((r) => r.updatedAt >= since),
          ),
        });
        if (result.isComplete) await index.markFilled(key);
      };
      const found = async (title: string) => {
        const { hits } = await index.search({ query: { match: { title } } });
        return hits.hits.map(({ _id }) => _id);
      };

      write('a', 'first');
      write('b', 'second');
      await run();
      expect(await found('first')).toEqual(['a']);

      write('a', 'changed');
      rows.delete('b');
      await run();
      expect(await found('changed')).toEqual(['a']);
      await removeLeftovers({
        list: (page) => index.listIds(page),
        existing: async (ids) => ids.filter((id) => rows.has(id)),
        apply,
      });
      await index.refresh();
      expect(await found('second')).toEqual([]);

      await search.connection.ask((client) =>
        client.indices.delete({ index: index.name }),
      );
      await run();
      expect(await found('changed')).toEqual(['a']);
    } finally {
      await search.stop();
    }
  },
);
