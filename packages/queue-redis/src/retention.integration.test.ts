import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type CleanTopicReport,
  cleanTopic,
  encodeRetention,
  type KeepUnfinishedFor,
  type TopicKeys,
} from './retention.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const targets = [
  ['REDIS_URL', process.env.REDIS_URL],
  ['REDIS62_URL', process.env.REDIS62_URL],
] as const;

describe.each(targets)('cleanTopic on %s', (_name, url) => {
  let redis: Redis;
  let keys: TopicKeys;

  beforeEach(() => {
    if (!url) return;
    redis = new Redis(url);
    const prefix = `hexok:queue:it:${randomUUID()}:`;
    keys = {
      stream: `${prefix}jobs`,
      delayed: `${prefix}delayed:jobs`,
      settings: prefix,
    };
  });

  afterEach(async () => {
    if (!url) return;
    await redis.del(keys.stream, keys.delayed, keys.settings);
    await redis.quit();
  });

  interface Run {
    readonly startedMsAgo?: number;
    readonly maxLen?: number;
    readonly history?: { readonly ms: number; readonly count: number };
  }

  /** A cleanup run by a publisher with this choice. */
  function publisher(
    keep: KeepUnfinishedFor,
    run: Run = {},
  ): Promise<CleanTopicReport> {
    return cleanTopic(
      redis,
      keys,
      {
        topic: 'jobs',
        publisher: {
          retention: encodeRetention(keep, run.maxLen),
          startedMsAgo: run.startedMsAgo ?? 0,
        },
        subscribed: false,
      },
      run.history,
    );
  }

  /** A cleanup run by a process that only subscribes. */
  function subscriber(idleConsumerMs?: number): Promise<CleanTopicReport> {
    return cleanTopic(
      redis,
      keys,
      { topic: 'jobs', subscribed: true },
      undefined,
      idleConsumerMs,
    );
  }

  /** Adds `count` entries whose ids start `ageMs` ago on the Redis clock, `stepMs` apart. */
  async function seed(count: number, ageMs: number, stepMs = 0) {
    const [seconds] = await redis.time();
    const start = Number(seconds) * 1000 - ageMs;
    const pipe = redis.pipeline();
    for (let i = 0; i < count; i += 1) {
      pipe.xadd(
        keys.stream,
        `${start + Math.floor(i * stepMs)}-${i + 1}`,
        'payload',
        '{}',
      );
    }
    await pipe.exec();
  }

  const group = (name: string, from = '0') =>
    redis.xgroup('CREATE', keys.stream, name, from, 'MKSTREAM');

  async function read(name: string, count: number): Promise<string[]> {
    const rows = (await redis.xreadgroup(
      'GROUP',
      name,
      'hexok:test',
      'COUNT',
      count,
      'STREAMS',
      keys.stream,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;
    return rows?.[0]?.[1].map(([id]) => id) ?? [];
  }

  /** Reads and acks `count` entries for the group. */
  async function finish(name: string, count: number): Promise<void> {
    const ids = await read(name, count);
    if (ids.length > 0) await redis.xack(keys.stream, name, ...ids);
  }

  const idsOf = async () =>
    (await redis.xrange(keys.stream, '-', '+')).map(([id]) => id);

  it.skipIf(!url)(
    'removes nothing from a topic with no saved choice',
    async () => {
      await seed(20, 30 * DAY_MS);
      await redis.zadd(keys.delayed, 1, 'old');
      expect(await subscriber()).toMatchObject({ lost: 0, lostDelayed: 0 });
      expect(await redis.xlen(keys.stream)).toBe(20);
      expect(await redis.zcard(keys.delayed)).toBe(1);
      expect(await redis.exists(keys.settings)).toBe(0);
    },
  );

  it.skipIf(!url)(
    'removes unfinished entries past the limit exactly, on a topic with no group, and a subscriber follows the saved choice',
    async () => {
      // Both ages share one stream node.
      await seed(5, 2 * HOUR_MS);
      await seed(3, HOUR_MS / 2);
      expect(await publisher('forever')).toMatchObject({ lost: 0, waiting: 8 });
      await publisher({ hours: 3 });
      expect(await redis.xlen(keys.stream)).toBe(8);
      await redis.hset(keys.settings, 'jobs', `${HOUR_MS}:0:1`);
      expect(await subscriber()).toMatchObject({
        lost: 5,
        waiting: 3,
        slowest: undefined,
        behind: [],
      });
      expect(await redis.xlen(keys.stream)).toBe(3);
    },
  );

  it.skipIf(!url)(
    'names the groups that were behind, and does not count what every group finished as lost',
    async () => {
      await seed(10, 2 * HOUR_MS);
      await group('fast');
      await group('slow');
      await finish('fast', 10);
      await finish('slow', 4);
      expect(await publisher({ hours: 1 })).toMatchObject({
        lost: 6,
        behind: ['slow'],
        slowest: 'slow',
      });
      expect(await idsOf()).toEqual([]);

      await seed(10, 1.5 * HOUR_MS);
      await finish('fast', 10);
      await finish('slow', 10);
      expect(await publisher({ hours: 1 })).toMatchObject({
        lost: 0,
        behind: [],
        waiting: 0,
      });
      expect(await idsOf()).toEqual([]);
    },
  );

  it.skipIf(!url)(
    'keeps an entry that is pending, and everything after it',
    async () => {
      await seed(10, 3 * DAY_MS, 1000);
      await group('workers');
      await finish('workers', 4);
      const [stuck] = await read('workers', 1);
      await finish('workers', 5);
      await publisher('forever');
      const left = await idsOf();
      expect(left).toHaveLength(6);
      expect(left[0]).toBe(stuck);
    },
  );

  it.skipIf(!url)(
    'keeps finished entries for a day, and about the newest by count',
    async () => {
      await seed(300, 25 * HOUR_MS);
      await seed(300, HOUR_MS);
      await group('workers');
      await finish('workers', 600);
      await publisher('forever');
      expect(await redis.xlen(keys.stream)).toBe(300);

      await redis.del(keys.stream);
      // One old entry, then a burst. The old one must not hide how dense the burst is.
      await seed(1, 20 * HOUR_MS);
      await seed(5000, 60_000, 10);
      await group('workers');
      await finish('workers', 4951);
      const report = await publisher('forever', {
        history: { ms: DAY_MS, count: 1000 },
      });
      const left = await redis.xlen(keys.stream);
      expect(left).toBeGreaterThan(900);
      expect(left).toBeLessThan(1300);
      expect(report.lost).toBe(0);
      expect(await read('workers', 100)).toHaveLength(50);
    },
  );

  it.skipIf(!url)(
    'removes a delayed entry once its due time passed the limit, and no earlier',
    async () => {
      const now = Date.now();
      await redis.zadd(
        keys.delayed,
        now - 2 * HOUR_MS,
        'expired',
        now - HOUR_MS / 2,
        'due',
        now + DAY_MS,
        'future',
      );
      expect(await publisher({ hours: 1 })).toMatchObject({
        lost: 0,
        lostDelayed: 1,
      });
      expect(await redis.zrange(keys.delayed, 0, -1)).toEqual([
        'due',
        'future',
      ]);
    },
  );

  it.skipIf(!url)(
    'the most recently started publisher wins, and an older one cannot undo it',
    async () => {
      const old = { startedMsAgo: 60_000 };
      const recent = { startedMsAgo: 1000 };
      expect((await publisher({ days: 1 }, old)).replaced).toBeUndefined();
      expect((await publisher({ days: 7 }, recent)).replaced).toBe(
        `${DAY_MS}:0`,
      );
      expect((await publisher({ days: 1 }, old)).replaced).toBeUndefined();
      expect((await publisher({ days: 7 }, recent)).replaced).toBeUndefined();
      expect(await redis.hget(keys.settings, 'jobs')).toMatch(
        new RegExp(`^${7 * DAY_MS}:0:\\d+$`),
      );
    },
  );

  it.skipIf(!url)(
    'reports a full topic only while its oldest entry is unfinished',
    async () => {
      await seed(200, HOUR_MS);
      await group('workers');
      const full = await publisher('forever', { maxLen: 200 });
      expect(full).toMatchObject({
        capped: true,
        waiting: 200,
        slowest: 'workers',
      });
      await finish('workers', 150);
      // Finished entries in front keep at most half of maxLen.
      const after = await publisher('forever', { maxLen: 200 });
      expect(after).toMatchObject({ capped: false });
      expect(await read('workers', 100)).toHaveLength(50);
    },
  );

  it.skipIf(!url)(
    'a subscriber removes its idle consumers that own nothing, and a publisher removes none',
    async () => {
      await group('workers');
      await seed(1, 1000);
      await read('workers', 1);
      for (const name of ['hexok:gone', 'someone-else']) {
        await redis.xgroup('CREATECONSUMER', keys.stream, 'workers', name);
      }
      const names = async () =>
        (
          (await redis.xinfo(
            'CONSUMERS',
            keys.stream,
            'workers',
          )) as unknown[][]
        )
          .map((row) => row[1])
          .sort();
      await publisher('forever');
      expect(await names()).toHaveLength(3);
      await subscriber(0);
      // `hexok:test` owns a pending entry, and the other name is not this package's.
      expect(await names()).toEqual(['hexok:test', 'someone-else']);
    },
  );

  it.skipIf(!url)(
    'never removes an unfinished entry early, with random work and cleanups from several connections at once',
    async () => {
      let seedValue = 11;
      const random = () => {
        seedValue = (seedValue * 1_103_515_245 + 12_345) & 0x7fffffff;
        return seedValue / 0x7fffffff;
      };
      const others = [new Redis(url ?? ''), new Redis(url ?? '')];
      let removedFinished = 0;
      try {
        for (let round = 0; round < 25; round += 1) {
          await redis.del(keys.stream, keys.settings);
          const keep = round % 3 === 0 ? { hours: 1 } : ('forever' as const);
          const finished = new Map<string, Set<string>>();
          let next = Date.now() - 2 * HOUR_MS;
          for (let step = 0; step < 120; step += 1) {
            const roll = random();
            const names = [...finished.keys()];
            const name = names[Math.floor(random() * names.length)];
            if (roll < 0.4) {
              next += Math.floor(random() * 120_000);
              if (next < Date.now()) {
                await redis.xadd(
                  keys.stream,
                  `${next}-${step + 1}`,
                  'payload',
                  '{}',
                );
              }
            } else if (roll < 0.43 && names.length < 3) {
              await group(`g${names.length}`);
              finished.set(`g${names.length}`, new Set());
            } else if (roll < 0.6 && name !== undefined) {
              await read(name, 5);
            } else if (roll < 0.88 && name !== undefined) {
              const rows = (await redis.xpending(
                keys.stream,
                name,
                '-',
                '+',
                10,
              )) as Array<[string]>;
              // Now and then the oldest stays pending, as behind a stuck handler.
              for (const [id] of random() < 0.9 ? rows : rows.slice(1)) {
                await redis.xack(keys.stream, name, id);
                finished.get(name)?.add(id);
              }
            } else {
              const before = await idsOf();
              const limit =
                keep === 'forever' ? 0 : Date.now() - HOUR_MS + 1000;
              await Promise.all(
                [redis, ...others].map((client) =>
                  cleanTopic(
                    client,
                    keys,
                    {
                      topic: 'jobs',
                      publisher: {
                        retention: encodeRetention(keep, undefined),
                        startedMsAgo: 0,
                      },
                      subscribed: true,
                    },
                    { ms: HOUR_MS, count: 5 },
                  ),
                ),
              );
              const after = new Set(await idsOf());
              for (const id of before.filter((each) => !after.has(each))) {
                const done =
                  finished.size > 0 &&
                  [...finished.values()].every((ids) => ids.has(id));
                if (done) removedFinished += 1;
                else expect(Number(id.split('-')[0])).toBeLessThan(limit);
              }
            }
          }
        }
        // Guards the test itself: it must reach the path that removes finished entries.
        expect(removedFinished).toBeGreaterThan(100);
      } finally {
        await Promise.all(others.map((client) => client.quit()));
      }
    },
    60_000,
  );
});
