import { describe, expect, it, vi } from 'vitest';
import { CatchUp, type CatchUpConfig, type Changes } from './catch-up.js';
import { type ChangedRow, changedRows } from './changed-rows.js';
import { MemoryCheckpoints } from './memory-checkpoints.js';

const minute = 60_000;
const at = (minutes: number) => new Date(minutes * minute);

/** A table of rows, and a copy of it that a catch-up keeps. */
function setUp(config: Partial<CatchUpConfig> = {}) {
  const rows = new Map<string, ChangedRow>();
  const checkpoints = new MemoryCheckpoints();
  const copied: string[] = [];
  const bad = new Set<string>();
  let now = at(1000);
  const catchUp = new CatchUp({ checkpoints, now: () => now, ...config });
  const changes: Changes = changedRows(
    async (since, { after, limit }) =>
      [...rows.values()]
        .filter((row) => row.updatedAt >= since)
        .sort(
          (a, b) =>
            a.updatedAt.getTime() - b.updatedAt.getTime() ||
            a.id.localeCompare(b.id),
        )
        .filter(
          (row) =>
            after === undefined ||
            row.updatedAt > after.updatedAt ||
            (row.updatedAt.getTime() === after.updatedAt.getTime() &&
              row.id > after.id),
        )
        .slice(0, limit),
    { pageSize: 2 },
  );
  return {
    checkpoints,
    copied,
    bad,
    catchUp,
    setNow: (time: Date) => {
      now = time;
    },
    change: (id: string, minutes: number) =>
      rows.set(id, { id, updatedAt: at(minutes) }),
    run: {
      key: 'posts',
      changes,
      apply: async (ids: readonly string[]) => {
        copied.push(...ids.filter((id) => !bad.has(id)));
        return ids.filter((id) => bad.has(id)).map((id) => ({ id }));
      },
    },
  };
}

describe('CatchUp', () => {
  it('fills a new copy from the beginning, over many pages', async () => {
    const { catchUp, change, run, copied, checkpoints } = setUp();
    // Some change in the same moment, across the end of a page.
    for (const id of ['a', 'b', 'c', 'd', 'e']) change(id, 5);
    expect(await catchUp.run(run)).toEqual({
      isComplete: true,
      applied: 5,
      unsettled: [],
    });
    expect(copied).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(await checkpoints.get('posts')).toEqual({
      since: at(1000),
      unsettled: [],
    });
  });

  it('reads only what changed since, less the overlap', async () => {
    const { catchUp, change, run, copied, setNow } = setUp();
    change('old', 5);
    await catchUp.run(run);
    copied.length = 0;
    change('late', 991);
    change('new', 1001);
    setNow(at(1005));
    await catchUp.run(run);
    expect(copied).toEqual(['late', 'new']);
  });

  it('sets aside what fails, copies the rest, and tries it again', async () => {
    const { catchUp, change, run, copied, bad, setNow, checkpoints } = setUp();
    for (const id of ['a', 'b', 'c']) change(id, 5);
    bad.add('b');
    expect(await catchUp.run(run)).toMatchObject({
      isComplete: true,
      unsettled: ['b'],
    });
    setNow(at(2000));
    expect(await catchUp.run(run)).toMatchObject({ unsettled: ['b'] });
    bad.clear();
    setNow(at(3000));
    expect(await catchUp.run(run)).toMatchObject({ unsettled: [] });
    expect(copied).toEqual(['a', 'c', 'b']);
    expect((await checkpoints.get('posts'))?.unsettled).toEqual([]);
  });

  it('holds the checkpoint when too much fails', async () => {
    const { catchUp, change, run, bad, checkpoints } = setUp({
      maxUnsettled: 1,
    });
    for (const id of ['a', 'b', 'c']) {
      change(id, 5);
      bad.add(id);
    }
    expect(await catchUp.run(run)).toMatchObject({ isComplete: false });
    expect(await checkpoints.get('posts')).toBeNull();
  });

  it('goes on from its last page after an outage', async () => {
    const { catchUp, change, run, copied, checkpoints } = setUp();
    change('a', 100);
    change('b', 200);
    change('c', 300);
    const outage = new Error('away');
    const apply = async (ids: readonly string[]) => {
      if (ids.includes('c')) throw outage;
      return run.apply(ids);
    };
    await expect(catchUp.run({ ...run, apply })).rejects.toBe(outage);
    expect((await checkpoints.get('posts'))?.since).toEqual(at(200));
    await catchUp.run(run);
    // `b` is in the overlap.
    expect(copied).toEqual(['a', 'b', 'b', 'c']);
  });

  it('stops between pages, and the next run goes on', async () => {
    const { catchUp, change, run, copied } = setUp();
    change('a', 100);
    change('b', 200);
    change('c', 300);
    const stop = new AbortController();
    const apply = async (ids: readonly string[]) => {
      stop.abort();
      return run.apply(ids);
    };
    expect(
      await catchUp.run({ ...run, apply, signal: stop.signal }),
    ).toMatchObject({ isComplete: false, applied: 2 });
    expect(copied).toEqual(['a', 'b']);
    expect(await catchUp.run(run)).toMatchObject({ isComplete: true });
    expect(copied).toContain('c');
  });

  it('starts over on a restart, and for a new key', async () => {
    const { catchUp, change, run, copied } = setUp();
    change('a', 5);
    await catchUp.run(run);
    await catchUp.run(run);
    expect(copied).toEqual(['a']);
    await catchUp.run({ ...run, restart: true });
    await catchUp.run({ ...run, key: 'made-again' });
    expect(copied).toEqual(['a', 'a', 'a']);
  });

  it('keeps no checkpoint on a dry run', async () => {
    const { catchUp, change, run, checkpoints } = setUp();
    change('a', 5);
    expect(
      await catchUp.run({ ...run, restart: true, dryRun: true }),
    ).toMatchObject({ applied: 1 });
    expect(await checkpoints.get('posts')).toBeNull();
  });

  it('never goes past its own start, whatever a row says', async () => {
    const { catchUp, change, run, checkpoints } = setUp();
    change('ahead', 9999);
    await catchUp.run(run);
    expect((await checkpoints.get('posts'))?.since).toEqual(at(1000));
  });

  it('moves only at the end when the pages have no order', async () => {
    const { catchUp, run, checkpoints } = setUp();
    const save = vi.spyOn(checkpoints, 'save');
    await catchUp.run({
      ...run,
      changes: async function* () {
        yield { ids: ['a'] };
        yield { ids: ['b'] };
      },
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('misses nothing when two runs cross', async () => {
    const { catchUp, change, run, copied, setNow } = setUp();
    change('a', 100);
    let isFirst = true;
    await catchUp.run({
      ...run,
      apply: async (ids) => {
        if (isFirst) {
          isFirst = false;
          setNow(at(1100));
          await catchUp.run(run);
          // After the run that began later, and before this one ends.
          change('b', 1101);
        }
        return run.apply(ids);
      },
    });
    setNow(at(1200));
    await catchUp.run(run);
    expect(copied).toContain('b');
  });
});
