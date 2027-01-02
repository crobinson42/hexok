import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenSearchError } from './errors.js';
import type { IndexShape } from './index-shape.js';
import { OpenSearchConnection } from './open-search-connection.js';
import { OpenSearchIndex } from './open-search-index.js';
import { openTestSearch, type TestSearch } from './testing/index.js';

type Post = { id: string; title: string; likes?: number };

const shape: IndexShape = {
  properties: {
    title: { type: 'text' },
    likes: { type: 'integer' },
  },
};

// 2.19 and 3, when both are set.
const servers = Object.entries({
  OPENSEARCH_URL: process.env.OPENSEARCH_URL,
  OPENSEARCH2_URL: process.env.OPENSEARCH2_URL,
}).map(([name, url]) => ({ name, url }));
if (process.env.CI && servers.some(({ url }) => url === undefined)) {
  throw new Error(
    'OPENSEARCH_URL and OPENSEARCH2_URL are required when CI is set',
  );
}

describe.each(servers)('OpenSearchIndex on $name', ({ url }) => {
  describe.skipIf(url === undefined)('with a server', () => {
    let search: TestSearch;
    let made = 0;

    beforeAll(() => {
      search = openTestSearch(url as string);
    });
    afterAll(async () => {
      await search.stop();
    });

    const indexOf = (family: string, of: IndexShape = shape) =>
      new OpenSearchIndex<Post>({
        connection: search.connection,
        family: `${search.prefix}${family}`,
        shape: of,
      });
    const prepared = async () => {
      made += 1;
      const index = indexOf(`posts${made}`);
      return { index, madeAs: await index.prepare() };
    };
    /** Rows, and a `read` of them as they are at that moment. */
    const rowsOf = (...posts: Post[]) => {
      const rows = new Map(posts.map((post) => [post.id, post]));
      return {
        rows,
        read: async (ids: readonly string[]) =>
          ids.flatMap((id) => rows.get(id) ?? []),
      };
    };
    const stored = (index: OpenSearchIndex<Post>, id: string) =>
      search.connection
        .ask((client) => client.get({ index: index.name, id }))
        .then(({ _source }) => _source);

    it('saves, leaves alone, and removes what the rows say', async () => {
      const { index } = await prepared();
      const { rows, read } = rowsOf(
        { id: 'a', title: 'one' },
        { id: 'b', title: 'two' },
      );
      expect(await index.sync(['a', 'b', 'a', 'gone'], read)).toEqual({
        saved: ['a', 'b'],
        unchanged: ['gone'],
        removed: [],
        unsettled: [],
      });
      rows.set('a', { id: 'a', title: 'changed' });
      rows.delete('b');
      expect(await index.sync(['a', 'b'], read)).toMatchObject({
        saved: ['a'],
        removed: ['b'],
      });
      expect(await index.sync(['a', 'b'], read)).toMatchObject({
        unchanged: ['a', 'b'],
      });
      await index.refresh();
      expect(await index.count()).toBe(1);
      expect(await stored(index, 'a')).toEqual({ id: 'a', title: 'changed' });
    });

    it('copies more rows than one batch', async () => {
      const { index } = await prepared();
      const posts = Array.from({ length: 130 }, (_, at) => ({
        id: `p${String(at).padStart(3, '0')}`,
        title: 'post',
      }));
      const { read } = rowsOf(...posts);
      const ids = posts.map(({ id }) => id);
      expect((await index.sync(ids, read)).saved).toHaveLength(130);
      await index.refresh();
      const first = await index.listIds({ limit: 100 });
      expect(first).toEqual(ids.slice(0, 100));
      expect(await index.listIds({ after: first.at(-1), limit: 100 })).toEqual(
        ids.slice(100),
      );
    });

    it('holds several kinds, and lists one of them by its ids', async () => {
      const { index } = await prepared();
      const ids = ['chat:1', 'plan:1', 'poll:1', 'poll:2'];
      const { read } = rowsOf(...ids.map((id) => ({ id, title: 'same' })));
      expect((await index.sync(ids, read)).saved).toEqual(ids);
      await index.refresh();
      expect(await index.listIds({ after: 'poll:', limit: 10 })).toEqual([
        'poll:1',
        'poll:2',
      ]);
    });

    it('splits what is too large for one request', async () => {
      const { index } = await prepared();
      const title = 'word '.repeat(600_000);
      const { read } = rowsOf(
        ...['a', 'b', 'c', 'd'].map((id) => ({ id, title })),
      );
      expect((await index.sync(['a', 'b', 'c', 'd'], read)).saved).toEqual([
        'a',
        'b',
        'c',
        'd',
      ]);
    });

    it('never leaves an older row when two write at once', async () => {
      const { index } = await prepared();
      const { rows, read } = rowsOf({ id: 'a', title: 'old' });
      let isFirst = true;
      const slow = await index.sync(['a'], async (ids) => {
        const before = await read(ids);
        if (isFirst) {
          isFirst = false;
          rows.set('a', { id: 'a', title: 'new' });
          await index.sync(['a'], read);
        }
        return before;
      });
      expect(slow.unchanged).toEqual(['a']);
      expect(await stored(index, 'a')).toMatchObject({ title: 'new' });
    });

    it('does not bring back what was removed meanwhile', async () => {
      const { index } = await prepared();
      const { rows, read } = rowsOf({ id: 'a', title: 'old' });
      await index.sync(['a'], read);
      let isFirst = true;
      await index.sync(['a'], async (ids) => {
        if (!isFirst) return read(ids);
        isFirst = false;
        rows.delete('a');
        await index.sync(['a'], read);
        return [{ id: 'a', title: 'changed' }];
      });
      await index.refresh();
      expect(await index.count()).toBe(0);
    });

    it('gives up on a document that keeps changing', async () => {
      const { index } = await prepared();
      let likes = 0;
      const read = async () => {
        likes += 1;
        return [{ id: 'a', title: 'busy', likes }];
      };
      const result = await index.sync(['a'], async () => {
        await index.sync(['a'], read);
        return [{ id: 'a', title: 'slow' }];
      });
      expect(result.saved).toEqual([]);
      expect(result.unsettled.map(({ id }) => id)).toEqual(['a']);
    });

    it('copies the others when one is refused, and quotes nothing', async () => {
      const { index } = await prepared();
      const { read } = rowsOf(
        { id: 'a', title: 'one' },
        { id: 'bad', title: 'secret', likes: 'a secret' as never },
      );
      const result = await index.sync(['a', 'bad'], read);
      expect(result.saved).toEqual(['a']);
      const [left] = result.unsettled;
      expect(left?.id).toBe('bad');
      expect(OpenSearchError.is(left?.error)).toBe(true);
      expect(String(left?.error)).not.toContain('secret');
    });

    it('copies the others when one row can not be read', async () => {
      const { index } = await prepared();
      const { read } = rowsOf(
        { id: 'a', title: 'one' },
        { id: 'c', title: 'two' },
      );
      const broken = new Error('broken row');
      const result = await index.sync(['a', 'b', 'c'], async (ids) => {
        if (ids.includes('b')) throw broken;
        return read(ids);
      });
      expect(result.saved).toEqual(['a', 'c']);
      expect(result.unsettled).toEqual([{ id: 'b', error: broken }]);
    });

    it('gives `read` what the index holds', async () => {
      const { index } = await prepared();
      const { read } = rowsOf({ id: 'a', title: 'one' });
      await index.sync(['a'], read);
      const seen = vi.fn(async () => []);
      await index.sync(['a', 'b'], seen, { dryRun: true });
      expect(seen).toHaveBeenCalledWith(
        ['a', 'b'],
        new Map([['a', { id: 'a', title: 'one' }]]),
      );
    });

    it('writes nothing on a dry run', async () => {
      const { index } = await prepared();
      const { read } = rowsOf({ id: 'a', title: 'one' });
      expect(await index.sync(['a'], read, { dryRun: true })).toMatchObject({
        saved: ['a'],
      });
      await index.refresh();
      expect(await index.count()).toBe(0);
    });

    it('does not search before it is filled', async () => {
      const { index, madeAs } = await prepared();
      const { read } = rowsOf({ id: 'a', title: 'one' });
      await index.sync(['a'], read);
      const query = { query: { match: { title: 'one' } } };
      expect(await index.isFilled()).toBe(false);
      await expect(index.search(query)).rejects.toMatchObject({
        code: 'NotFilled',
      });
      await index.markFilled(madeAs);
      expect(await index.isFilled()).toBe(true);
      const { hits } = await index.search(query);
      expect(hits.hits.map(({ _id }) => _id)).toEqual(['a']);
    });

    it('is empty and not filled when it was deleted and made again', async () => {
      const { index, madeAs } = await prepared();
      const { read } = rowsOf({ id: 'a', title: 'one' });
      await index.sync(['a'], read);
      await index.markFilled(madeAs);
      await search.connection.ask((client) =>
        client.indices.delete({ index: index.name }),
      );
      await expect(index.sync(['a'], read)).rejects.toMatchObject({
        code: 'MissingIndex',
      });
      await expect(index.search({})).rejects.toMatchObject({
        code: 'NotFilled',
      });
      const again = await index.prepare();
      expect(again).not.toBe(madeAs);
      await expect(index.markFilled(madeAs)).rejects.toMatchObject({
        code: 'MissingIndex',
      });
      expect(await index.isFilled()).toBe(false);
    });

    it('never makes the index by writing', async () => {
      const { index } = await prepared();
      await expect(
        index.sync(['a'], async () => {
          await search.connection.ask((client) =>
            client.indices.delete({ index: index.name }),
          );
          return [{ id: 'a', title: 'one' }];
        }),
      ).rejects.toMatchObject({ code: 'MissingIndex' });
      expect(
        await search.connection.ask((client) =>
          client.indices.exists({ index: index.name }),
        ),
      ).toBe(false);
    });

    it('is made once by many at the same time', async () => {
      const ids = await Promise.all(
        Array.from({ length: 5 }, () => indexOf('race').prepare()),
      );
      expect(new Set(ids).size).toBe(1);
    });

    it('removes old shapes but the last, and no other family', async () => {
      const shapes = [1, 2, 3].map((revision) =>
        indexOf('family', { ...shape, revision }),
      );
      const other = indexOf('family-archive');
      await other.prepare();
      for (const each of shapes) {
        await each.prepare();
        // They are ordered by the millisecond they were made in.
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(await shapes[2]?.removeOld()).toEqual([shapes[0]?.name]);
      expect(await shapes[2]?.removeOld()).toEqual([]);
      expect(await other.count()).toBe(0);
    });

    it('says what was wrong with a search, and not what was asked', async () => {
      const { index, madeAs } = await prepared();
      await index.markFilled(madeAs);
      const error = await index
        .search({ query: { secret: {} } } as never)
        .catch((thrown: unknown) => thrown);
      expect(error).toMatchObject({ code: 'Refused' });
      expect(JSON.stringify(error) + String(error)).not.toContain('secret');
    });

    it('checks the server', async () => {
      await expect(search.connection.check()).resolves.toBeUndefined();
    });
  });
});

describe('a server that is away', () => {
  it('is Unavailable, without the URL', async () => {
    const connection = new OpenSearchConnection({
      url: 'http://someone:hidden@127.0.0.1:9',
    });
    const error = await connection.check().catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: 'Unavailable' });
    expect(JSON.stringify(error) + String(error)).not.toContain('hidden');
    await connection.stop();
  });
});
