import { describe, expect, it } from 'vitest';
import { removeLeftovers } from './remove-leftovers.js';

function setUp(copies: number, gone: number) {
  const ids = Array.from({ length: copies }, (_, n) =>
    String(n).padStart(4, '0'),
  );
  const missing = new Set(ids.slice(0, gone));
  const removed: string[] = [];
  return {
    removed,
    options: {
      pageSize: 7,
      list: async ({
        after,
        limit,
      }: {
        after: string | undefined;
        limit: number;
      }) =>
        ids.filter((id) => after === undefined || id > after).slice(0, limit),
      existing: async (some: readonly string[]) =>
        some.filter((id) => !missing.has(id)),
      apply: async (some: readonly string[]) => {
        removed.push(...some);
        return [];
      },
    },
  };
}

describe('removeLeftovers', () => {
  it('removes the copies without a row, over many pages', async () => {
    const { options, removed } = setUp(30, 10);
    expect(await removeLeftovers(options)).toMatchObject({
      copies: 30,
      isTooMany: false,
      unsettled: [],
    });
    expect(removed).toHaveLength(10);
  });

  it('removes none when there are too many, unless forced', async () => {
    const { options, removed } = setUp(100, 21);
    expect(await removeLeftovers(options)).toMatchObject({ isTooMany: true });
    expect(removed).toEqual([]);
    await removeLeftovers({ ...options, force: true });
    expect(removed).toHaveLength(21);
  });

  it('removes a small share of many', async () => {
    const { options, removed } = setUp(300, 30);
    await removeLeftovers(options);
    expect(removed).toHaveLength(30);
  });

  it('only counts on a dry run', async () => {
    const { options, removed } = setUp(30, 10);
    const { leftovers } = await removeLeftovers({ ...options, dryRun: true });
    expect(leftovers).toHaveLength(10);
    expect(removed).toEqual([]);
  });
});
